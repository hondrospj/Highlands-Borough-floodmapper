"""Pack NOAA Sandy Hook GMT high/low MLLW predictions from datagetter JSON files."""
import argparse
from datetime import UTC, datetime
from decimal import Decimal
import json
from pathlib import Path

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    extrema = {}
    for file in args.files:
        for row in json.loads(file.read_text())["predictions"]:
            minute = int(datetime.strptime(row["t"], "%Y-%m-%d %H:%M").replace(tzinfo=UTC).timestamp()) // 60
            level = round(Decimal(row["v"]) * 1000)
            if row["type"] not in ("H", "L"):
                raise ValueError(f"Unexpected extremum in {file}")
            item = [minute, level, int(row["type"] == "H")]
            if minute in extrema and extrema[minute] != item:
                raise ValueError(f"Conflicting predictions at {minute}")
            extrema[minute] = item
    ordered = [extrema[t] for t in sorted(extrema)]
    if not ordered or any(b[0] - a[0] > 24*60 for a,b in zip(ordered, ordered[1:])):
        raise ValueError("Missing NOAA prediction coverage")
    result = {"station":"8531680", "datum":"MLLW", "source":"https://tidesandcurrents.noaa.gov/noaatidepredictions.html?id=8531680",
              "fields":["UTC epoch minute", "thousandths of a foot", "high tide flag"], "extrema":ordered}
    args.output.write_text(json.dumps(result,separators=(",",":"))+"\n")
