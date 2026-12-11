import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from archive_gauge_month import archive_month


class GaugeMonthTest(unittest.TestCase):
    def test_keeps_local_month_both_fall_back_readings_and_true_zero(self):
        readings = [
            ('2026-11-01T03:54:00Z', '1.50'),  # October in New York
            ('2026-11-01T05:30:00Z', '0.00'),  # first 1:30
            ('2026-11-01T06:30:00Z', '-0.15'),  # second 1:30
            ('2026-11-01T06:36:00Z', '-999999'),
            ('2026-11-01T06:42:00Z', '1.50'),
            ('2026-11-01T06:42:00Z', '1.70'),  # conflicting sensor values
            ('2026-12-01T04:54:00Z', '1.21'),  # November in New York
            ('2026-12-01T05:00:00Z', '1.33'),
        ]
        def series(site, values):
            return {'sourceInfo': {'siteCode': [{'value': site, 'agencyCode': 'USGS'}]},
                    'variable': {'variableCode': [{'value': '72279'}], 'variableName': 'Tidal elevation NAVD88',
                                 'noDataValue': -999999, 'unit': {'unitCode': 'ft'}},
                    'values': [{'value': [{'value': v, 'dateTime': t} for t, v in values]}]}
        with TemporaryDirectory() as temp:
            root = Path(temp)
            count = archive_month(root, '01407600', '2026-11', [series('01407600', readings),
                                  series('01411355', [('2026-11-01T07:30:00Z', '5')])])
            self.assertEqual(count, 3)
            days = json.loads((root / 'data/gauge-history/2026-11.json').read_text())['days']
            self.assertEqual(set(days), {'2026-11-01', '2026-11-30'})
            first, second = days['2026-11-01']
            self.assertEqual(second[0] - first[0], 3600)
            self.assertEqual([first[1], second[1], days['2026-11-30'][0][1]], [0, -15, 121])
