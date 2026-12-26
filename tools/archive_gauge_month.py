"""Archive Sandy Hook NOAA CO-OPS measurements by New York calendar month."""
import argparse
import gzip
import json
import math
import os
import tempfile
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

LOCAL = ZoneInfo('America/New_York')
SERVICE = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter'
STATION = '8531680'
PARAMETER = 'water_level'
OFFSET_HUNDREDTHS = 282


def month_bounds(month):
    first = date.fromisoformat(month + '-01')
    following = (first + timedelta(days=32)).replace(day=1)
    return [datetime(d.year, d.month, 1, tzinfo=LOCAL) for d in (first, following)]


def checked_data(series, site):
    if site != STATION or series.get('metadata', {}).get('id') != site:
        raise ValueError('Expected NOAA Sandy Hook observations')
    if series.get('error') or not isinstance(series.get('data'), list):
        raise ValueError('Invalid NOAA observation payload')
    return series['data']


def fetch_month(month, site, through=None):
    if site != STATION:
        raise ValueError('Unexpected NOAA station')
    start, end = (t.astimezone(timezone.utc) for t in month_bounds(month))
    if through is not None:
        end = min(end, through.astimezone(timezone.utc))
    if end > datetime.now(timezone.utc):
        raise ValueError('Only completed local calendar months can be archived')
    result = {'metadata': {'id': site}, 'data': []}
    # A New York month can span 32 different UTC dates. Stay under NOAA's limit.
    while start < end:
        stop = min(start + timedelta(days=30), end)
        params = dict(station=site, product=PARAMETER, datum='MLLW', units='english',
                      time_zone='gmt', format='json', application='ShorelySafe',
                      begin_date=start.strftime('%Y%m%d %H:%M'),
                      end_date=(stop - timedelta(microseconds=1)).strftime('%Y%m%d %H:%M'))
        req = Request(SERVICE + '?' + urlencode(params), headers={'Accept-Encoding': 'gzip',
                      'User-Agent': 'ShorelySafe-Floodmapper-Gauge-History/1.0'})
        for attempt in range(4):
            try:
                with urlopen(req, timeout=90) as response:
                    raw = response.read()
                    if response.headers.get('Content-Encoding') == 'gzip':
                        raw = gzip.decompress(raw)
                series = json.loads(raw)
                if 'No data was found' not in str(series.get('error', '')):
                    result['data'].extend(checked_data(series, site))
                break
            except (OSError, EOFError, ValueError, KeyError):
                if attempt == 3:
                    raise
                time.sleep(2 ** (attempt + 1))
        start = stop
    return result


def matches(payload, site):
    return (payload.get('site') == site == STATION and payload.get('agency') == 'NOAA'
            and payload.get('parameterCd') == PARAMETER and payload.get('datum') == 'NAVD88'
            and payload.get('unit') == 'ft' and payload.get('scale') == 100)


def archive_month(root, site, month, series, through=None):
    """Convert NOAA water_level data (GMT, feet MLLW) to a compact NAVD88 shard."""
    start, end = month_bounds(month)
    first, last = start.timestamp(), end.timestamp()
    readings = {}
    for row in checked_data(series, site):
        try:
            value = float(row['v'])
        except (TypeError, ValueError, KeyError):
            continue
        if not math.isfinite(value) or abs(value) >= 100:
            continue
        t = datetime.fromisoformat(row['t']).replace(tzinfo=timezone.utc)
        sec = int(t.timestamp())
        if sec < first or sec >= last or (through is not None and t > through):
            continue
        # Match the mapper's MLLW rounding before subtracting its 2.82 ft offset.
        level = math.floor(value * 100 + 0.5 + 1e-7) - OFFSET_HUNDREDTHS
        if abs(level) < 10000:
            readings[sec] = level if readings.get(sec, level) == level else None
    days = {}
    for stamp, value in sorted(readings.items()):
        if value is not None:
            key = datetime.fromtimestamp(stamp, LOCAL).date().isoformat()
            days.setdefault(key, []).append([stamp, value])
    dest = Path(root) / 'data' / 'gauge-history' / (month + '.json')
    if not days:
        if dest.exists():
            raise ValueError(f'Empty NOAA response for existing archive {dest}')
        return 0
    payload = dict(site=site, agency='NOAA', parameterCd=PARAMETER, datum='NAVD88',
                   unit='ft', scale=100, days=days)
    if through:
        payload['partialThroughUtc'] = through.astimezone(timezone.utc).isoformat()
        if dest.exists():
            previous = json.loads(dest.read_text())
            if matches(previous, site):
                cutoff = previous.get('partialThroughUtc')
                if cutoff and datetime.fromisoformat(cutoff.replace('Z', '+00:00')) > through:
                    return sum(map(len, previous['days'].values()))
                for day, prior in previous['days'].items():
                    combined = dict(prior)
                    combined.update(days.get(day, []))
                    days[day] = sorted(combined.items())
    dest.parent.mkdir(parents=True, exist_ok=True)
    content = json.dumps(payload, separators=(',', ':')) + '\n'
    with tempfile.NamedTemporaryFile('w', dir=dest.parent, delete=False) as output:
        output.write(content)
    os.replace(output.name, dest)
    return sum(map(len, days.values()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--month', help='YYYY-MM, default last completed calendar month')
    parser.add_argument('--if-missing', action='store_true', help='Skip an already archived month')
    parser.add_argument('--current', action='store_true', help='Refresh this month through the current time')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    config = json.loads((root / 'tools/app/town-profile.json').read_text())['config']
    site = config['site']['noaaGaugeId']
    if site != STATION or config['observed']['usgsParameterCd'] != PARAMETER:
        raise ValueError('Unexpected NOAA site or parameter in mapper configuration')
    now = datetime.now(LOCAL)
    month = now.strftime('%Y-%m') if args.current else (args.month or (now.date().replace(day=1) - timedelta(days=1)).strftime('%Y-%m'))
    dest = root / 'data/gauge-history' / (month + '.json')
    if args.if_missing and dest.is_file():
        previous = json.loads(dest.read_text())
        if matches(previous, site) and 'partialThroughUtc' not in previous:
            return
    through = now if args.current else None
    count = archive_month(root, site, month, fetch_month(month, site, through), through)
    print(f'{site} {month}: {count} measurements')


if __name__ == '__main__':
    main()
