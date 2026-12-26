import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from refresh_contract import validate


class ActualObservationTimeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.now = datetime(2026, 10, 28, 18, tzinfo=timezone.utc)
        self.forecast = {
            "stationId": "8531680", "noaaGaugeId": "8531680", "usgsGaugeId": "8531680",
            "gaugeAgency": "NOAA", "observedSource": "noaa",
            "sourceMember": "petss.20261028/t06z.csv/8531680.csv",
            "sourceDatum": "MLLW", "mapDatum": "NAVD88", "navd88OffsetFromMllwFt": -2.82,
            "operationalForecastStatistic": "ensemble_mean",
            "issuedUtc": "2026-10-28T18:00:00Z", "petssCycleUtc": "2026-10-28T06:00:00Z",
            "forecastEndUtc": "2026-11-01T06:00:00Z",
        }
        self.observed = {
            "site": "8531680", "datum": "NAVD88", "navd88OffsetFromMllwFt": -2.82,
            "sourceType": "NOAA_COOPS_water_level_hourly_max_MLLW_converted_to_NAVD88",
            "lastProcessedISO": "2026-10-28T18:00:00Z",
            "days": [{"hours": [{"timeUtc": "2026-10-28T17:00:00Z", "navd88StageFt": 1.2}]}],
        }

    def check(self):
        (self.root / "forecast.json").write_text(json.dumps(self.forecast))
        (self.root / "observed.json").write_text(json.dumps(self.observed))
        return validate(self.root, "mapper", self.now)

    def test_mapper_records_sandy_hook_for_both_sources(self):
        status = self.check()
        self.assertEqual(status["station"], "8531680")
        self.assertEqual(status["observationStation"], "8531680")
        self.assertEqual(status["latestObservationUtc"], "2026-10-28T17:00:00Z")

    def test_fresh_processing_timestamp_cannot_disguise_stale_observations(self):
        self.observed["days"][0]["hours"][0]["timeUtc"] = "2026-10-28T10:00:00Z"
        with self.assertRaisesRegex(AssertionError, "Stale"):
            self.check()

    def test_mapper_rejects_mixed_gauges_or_datums(self):
        for record, key, value in (
            (self.forecast, "stationId", "8531804"),
            (self.forecast, "sourceMember", "petss.20261028/t06z.csv/8531804.csv"),
            (self.forecast, "gaugeAgency", "USGS"),
            (self.forecast, "navd88OffsetFromMllwFt", -2.13),
            (self.observed, "site", "01407600"),
            (self.observed, "sourceType", "USGS_NWIS_instantaneous_values_hourly_max"),
            (self.observed, "datum", "MLLW"),
            (self.observed, "navd88OffsetFromMllwFt", -2.13),
        ):
            with self.subTest(field=key, value=value):
                old = record[key]
                record[key] = value
                try:
                    with self.assertRaisesRegex(AssertionError, "Mapper"):
                        self.check()
                finally:
                    record[key] = old
