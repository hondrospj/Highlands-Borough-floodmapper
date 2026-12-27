"""Start the existing render as soon as the new forecast is public.

This step has no storage credentials. It only checks when to start. The
renderers still verify the source, station, datum, cycles, and entire series.
If either source is delayed, give all available towns their normal run by
the previous 25-minute mark. The separate late check remains in place.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import sys
import time
from urllib.request import Request, urlopen

UTC = timezone.utc
SHORE = "https://hondrospj.github.io/"
URLS = {
    "statewide": SHORE + "statewide-service/data/v41_forecasts_mllw.json",
    "stone": SHORE + "North-Wildwood-floodmapper/data/v41/latest.json",
}


def slot(now):
    ref = now.astimezone(UTC) - timedelta(hours=8)
    return ref.replace(hour=ref.hour // 6 * 6, minute=0, second=0, microsecond=0)


def utc(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.utcoffset() != timedelta(0):
        raise ValueError("Not an issue in UTC")
    return t


def arrived(name, document, target):
    try:
        if (not isinstance(document, dict) or document.get("variant") is not None
                or document.get("replay", False) is not False):
            return False
        if name == "stone":
            preview = document["mapForecast"]
            return (document["status"] == "passed" and document["weather_paths"] == 103
                    and utc(document["issue_utc"]) == target
                    and utc(preview["sourceCycleUtc"]) == target
                    and preview["weatherPaths"] == 103
                    and len(preview["hours"]) == 144)
        return (name == "statewide" and document["source"] == "ShorelySafe v41"
                and utc(document["model_time_utc"]) == target
                and document["physical_paths"] == 103
                and document["eps_control"] == "ifs:00"
                and document["family_weights"] == dict.fromkeys(("ifs", "eps", "aifs", "aifs_ens"), 0.25)
                and document["family_paths"] == {"ifs": 1, "eps": 50, "aifs": 1, "aifs_ens": 51}
                and document["family_issues_utc"] == dict.fromkeys(document["family_weights"], document["model_time_utc"]))
    except (KeyError, TypeError, AttributeError, ValueError, OverflowError):
        return False


def check(name, target):
    url = URLS[name] + "?delivery=" + str(time.time_ns())
    try:
        with urlopen(Request(url, headers={"Cache-Control": "no-cache"}), timeout=10) as stream:
            if stream.geturl() != url or stream.status != 200:
                return False
            return arrived(name, json.loads(stream.read(4000000)), target)
    except Exception as exc:
        print("Forecast check will retry", name, type(exc).__name__, flush=True)
        return False


def wait(names, clock=lambda: datetime.now(UTC), sleep=time.sleep, poll=check):
    current = clock()
    target = slot(current)
    cutoff = target + timedelta(hours=8, minutes=25)
    missing = set(names)
    assert missing and missing <= URLS.keys()
    print("Waiting for", sorted(missing), target.isoformat(), "until", cutoff.isoformat(), flush=True)
    with ThreadPoolExecutor(max_workers=len(missing)) as pool:
        for _ in range(35):
            if clock() >= cutoff:
                break
            jobs = {k: pool.submit(poll, k, target) for k in missing}
            missing = {k for k, job in jobs.items() if not job.result()}
            if not missing:
                break
            seconds = (cutoff - clock()).total_seconds()
            if seconds <= 0:
                break
            sleep(min(45, seconds))
    if missing:
        print("Proceeding to normal source checks. Unconfirmed here:", sorted(missing))
    else:
        print("Current issue detected. Starting normal source checks.")
    return missing


if __name__ == "__main__":
    wait(sys.argv[1:])
