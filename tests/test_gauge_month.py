from datetime import datetime, timezone
from io import BytesIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from archive_gauge_month import archive_month, fetch_month

SITE = '8531680'


def noaa(rows, site=SITE):
    return {'metadata': {'id': site, 'name': 'Sandy Hook'},
            'data': [{'v': v, 't': t} for t, v in rows]}


class GaugeMonthTest(unittest.TestCase):
    def test_keeps_local_month_both_fall_back_readings_and_true_zero(self):
        readings = [
            ('2026-11-01 03:54', '1.50'),  # October in New York
            ('2026-11-01 05:30', '2.815'),  # first 1:30, rounded before conversion
            ('2026-11-01 06:30', '2.666'),  # second 1:30
            ('2026-11-01 06:36', '-999999'),
            ('2026-11-01 06:42', '1.50'),
            ('2026-11-01 06:42', '1.70'),  # conflicting values
            ('2026-11-01 06:48', ''),
            ('2026-11-01 06:54', None),
            ('2026-11-01 07:00', 'NaN'),
            ('2026-12-01 04:54', '4.03'),  # November in New York
            ('2026-12-01 05:00', '1.33'),
        ]
        with TemporaryDirectory() as temp:
            root = Path(temp)
            count = archive_month(root, SITE, '2026-11', noaa(readings))
            self.assertEqual(count, 3)
            payload = json.loads((root / 'data/gauge-history/2026-11.json').read_text())
            self.assertEqual({k: v for k, v in payload.items() if k != 'days'},
                             dict(site=SITE, agency='NOAA', parameterCd='water_level',
                                  unit='ft', scale=100, datum='NAVD88'))
            days = payload['days']
            self.assertEqual(set(days), {'2026-11-01', '2026-11-30'})
            first, second = days['2026-11-01']
            self.assertEqual(second[0] - first[0], 3600)
            self.assertEqual([first[1], second[1], days['2026-11-30'][0][1]], [0, -15, 121])

    def test_wrong_station_and_empty_response_cannot_replace_archive(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            readings = [('2026-11-01 05:30', '-0.125')]
            archive_month(root, SITE, '2026-11', noaa(readings))
            dest = root / 'data/gauge-history/2026-11.json'
            original = dest.read_bytes()
            self.assertEqual(json.loads(original)['days']['2026-11-01'][0][1], -294)
            for invalid in (noaa(readings, '8531804'), {'error': {'message': 'error'}}, noaa([])):
                with self.assertRaises(ValueError):
                    archive_month(root, SITE, '2026-11', invalid)
                self.assertEqual(dest.read_bytes(), original)

    def test_partial_merge_excludes_foreign_history_and_respects_cutoff(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            dest = root / 'data/gauge-history/2026-11.json'
            dest.parent.mkdir(parents=True)
            dest.write_text(json.dumps({'site': '01407600', 'parameterCd': '72279',
                                        'days': {'2026-11-01': [[1793512800, 811]]}}))
            now = datetime(2026, 11, 1, 7, tzinfo=timezone.utc)
            data = noaa([('2026-11-01 06:54', '2.82'), ('2026-11-01 07:06', '7')])
            self.assertEqual(archive_month(root, SITE, '2026-11', data, now), 1)
            data = noaa([('2026-11-01 07:00', '2.90')])
            self.assertEqual(archive_month(root, SITE, '2026-11', data, now), 2)
            values = json.loads(dest.read_text())['days']['2026-11-01']
            self.assertEqual([v for _, v in values], [0, 8])

    def test_requests_utc_slices_and_correct_product(self):
        queries = []
        def respond(req, timeout):
            query = parse_qs(urlsplit(req.full_url).query)
            queries.append({k: v[0] for k, v in query.items()})
            stream = BytesIO(json.dumps(noaa([('2026-10-01 05:00', '3')])).encode())
            stream.headers = {}
            return stream
        with patch('archive_gauge_month.urlopen', side_effect=respond):
            result = fetch_month('2026-10', SITE)
        self.assertEqual(result['metadata']['id'], SITE)
        self.assertEqual([(q['begin_date'], q['end_date']) for q in queries],
                         [('20261001 04:00', '20261031 03:59'), ('20261031 04:00', '20261101 03:59')])
        for q in queries:
            self.assertEqual((q['station'], q['product'], q['datum'], q['time_zone'], q['units']),
                             (SITE, 'water_level', 'MLLW', 'gmt', 'english'))
