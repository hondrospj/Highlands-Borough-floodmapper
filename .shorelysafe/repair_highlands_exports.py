"""One-time repair for the affected Highlands Cup A Joe map only.

Retain the old hashed asset for cached pages. Rebuild the two reviewed files
from the host's exact previous bytes. Never substitute the GitHub Pages UI.
"""
import base64
import json
import os
from pathlib import Path
import subprocess
from urllib.request import Request, urlopen

from publish_reviewed_index import (
    SITE, overlay, read_public_index, request, sha256, upload_index, validated_files,
)

APP = "floodmapper--highlands"
REPO = "hondrospj/Highlands-Borough-floodmapper"
ROOTS = ("/shorelysafe/floodmapper/highlands/", "/highlands/floodmapper/")
OLD_INDEX = "bb0c1c7bb1be67a73f618283dbcedcfd8c4818af068897a18bcefc5bab4b6348"
NEW_INDEX = "a2570d1768241b35aa7095e4207257b113330014e79f13e062a54f07da270ac7"
OLD_JS = "9c3b3696e0234c1c372ec97e2f0cd8f9dd838dfce7d3ca01b3a895509647fe38"
NEW_JS = "1c50cb7b1631dd714fe7dab7fce985b815025c5f689dca88120554809a57f166"


def asset(digest):
    return f"assets/mapper-ui/patches/calendar-loading/runtime-{digest[:16]}.js"


def tag(digest):
    integrity = base64.b64encode(bytes.fromhex(digest)).decode("ascii")
    return f'src="./{asset(digest)}" integrity="sha256-{integrity}"'.encode()


def repair(index, runtime):
    if sha256(index) != OLD_INDEX or sha256(runtime) != OLD_JS:
        raise ValueError("Unexpected input version")
    start = runtime.index(b"      // New York uses UTC-4/UTC-5 throughout")
    end = runtime.index(b"        const parts = getNyParts(date);", start)
    # Same round-trip conversion as Highlands Pages commit d990278459e2.
    runtime = runtime[:start] + b"""      // Early storm crests may precede standard time. Allow New York local
      // mean time (04:56:02 west of UTC) only when the zone round-trips it.
      // Folds retain both instants and spring-forward gaps retain neither.
      const secondsWest = Number(y) <= 1883 ? [14400, 17762, 18000] : [14400, 18000];
      return secondsWest.map(seconds => new Date(targetLocalMs + seconds * 1000)).filter(date => {
""" + runtime[end:]
    index = index.replace(tag(OLD_JS), tag(NEW_JS))
    if sha256(index) != NEW_INDEX or sha256(runtime) != NEW_JS:
        raise ValueError("Generated files differ from the tested release")
    return index, runtime


def read_runtime(root, digest):
    req = Request(SITE + root + asset(digest), headers={"Cache-Control": "no-cache"})
    with urlopen(req, timeout=60) as response:
        content = response.read(1024 * 1024)
    if sha256(content) != digest:
        raise RuntimeError("Public Highlands runtime differs from the expected version")
    return content


def publish(token, revision):
    def api(endpoint, *args):
        return request(SITE, APP, token, endpoint, *args)

    state = api("state?manifest=1")
    before = validated_files(state)
    if before["index.html"]["sha256"] != OLD_INDEX:
        print("Active Highlands map is not the affected version. No change.")
        return
    if before.get(asset(OLD_JS), {}).get("sha256") != OLD_JS or asset(NEW_JS) in before:
        raise RuntimeError("Unexpected runtime manifest. No change.")
    index, runtime = repair(read_public_index(ROOTS[0], before["index.html"]),
                            read_runtime(ROOTS[0], OLD_JS))
    after, payloads, _ = overlay(before, index, OLD_INDEX, NEW_INDEX)
    after[asset(NEW_JS)] = {"sha256": NEW_JS, "size": len(runtime)}
    payloads[NEW_JS] = runtime
    manifest = {"commit": revision, "files": [
        {"path": name, **info} for name, info in sorted(after.items())
    ]}
    plan = api("plan", "POST", manifest)
    deployment = upload_index(APP, token, plan, payloads)
    if api("state").get("deployment") != state["deployment"]:
        raise RuntimeError("Highlands changed during upload. No switch made.")
    result = api("commit", "POST", {"deployment": deployment})
    current = api("state?manifest=1")
    if (not result.get("published") or current.get("deployment") != deployment
            or validated_files(current) != after):
        raise RuntimeError("Highlands manifest verification failed")
    for root in ROOTS:
        read_public_index(root, after["index.html"])
        read_runtime(root, NEW_JS)
    print("Verified Highlands index and runtime on both URLs. Retained all previous assets.")


def main():
    if os.environ.get("GITHUB_REPOSITORY") != REPO or os.environ.get("GITHUB_REF") != "refs/heads/main":
        raise RuntimeError("Only the Highlands main branch can publish this repair")
    # After normal data updates the receipt lets us skip all host calls once fixed.
    receipt = Path("data-overlay-publication-receipt.json")
    if receipt.exists():
        data = json.loads(receipt.read_text())
        if data.get("app") != APP:
            raise RuntimeError("Unexpected app")
        if data.get("index_sha256_after") != OLD_INDEX:
            print("No affected Highlands release in the data receipt.")
            return
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    publish(os.environ["SHORELYSAFE_TOKEN"], revision)


if __name__ == "__main__":
    main()
