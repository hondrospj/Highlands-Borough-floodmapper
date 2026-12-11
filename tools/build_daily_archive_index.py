"""Index the published native daily archive by date and byte range."""
import json
import re
from pathlib import Path


def build(source, target):
    raw = source.read_bytes()
    # The publisher serializes the archive with json.dumps(indent=2). Decode
    # the actual bytes between day boundaries to retain offsets even with UTF-8.
    header = re.search(rb'"days"\s*:\s*\[\s*(?=\{)', raw)
    if not header:
        raise ValueError("Expected a daily archive with at least one record")
    starts = [header.end()]
    starts.extend(m.start(1) for m in re.finditer(rb'\n    (\{)\s*\n      "date":', raw) if m.start(1) > starts[0])
    end = re.search(rb'\n    \}\s*\n  \]', raw[starts[-1]:])
    if not end:
        raise ValueError("Could not identify the end of the final day")
    last = starts[-1] + end.start() + len(b"\n    }")
    metadata = json.loads(raw[: starts[0]] + raw[last:])
    del metadata["days"]
    dates = []
    for idx, start in enumerate(starts):
        stop = raw.rfind(b",", start, starts[idx + 1]) if idx + 1 < len(starts) else last
        row = json.loads(raw[start:stop])
        date = row["date"]
        if dates and date <= dates[-1][0]:
            raise ValueError(f"Expected unique dates in chronological order at {date}")
        dates.append([date, row.get("peakNAVD88"), row.get("classification"), start, stop - start])
    index = {"version": 1, "sourceBytes": len(raw), "metadata": metadata, "days": dates}
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(index, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    build(Path("observed.json"), Path("data/observed-range-index.json"))
