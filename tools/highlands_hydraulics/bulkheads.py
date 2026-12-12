"""Condition surface spill paths on the mapped Highlands waterfront.

All returned heights are in feet NAVD88. Never use the returned heights as the
land-surface elevation for reported depths or as a barrier in a storm pipe.
"""

import json
import math
from pathlib import Path

import numpy as np
from rasterio.warp import transform


INVENTORY = Path(__file__).parent / "inputs" / "bulkheads.geojson"
SOURCE_PIXEL_FT = 1.0 / 0.304800609601219  # native 1 m lidar DEM support
SANDY_HOOK_MHHW_NAVD88_FT = 7.74 - 5.33  # NOAA 8531680, station datum feet


def _sample(ground, x, y, geo):
    col = np.floor((x - geo[0]) / geo[1]).astype(int)
    row = np.floor((y - geo[3]) / geo[5]).astype(int)
    inside = (row >= 0) & (col >= 0) & (row < ground.shape[0]) & (col < ground.shape[1])
    heights = np.full(x.shape, np.nan, dtype=np.float32)
    heights[inside] = ground[row[inside], col[inside]]
    return heights, row, col


def _side_height(ground, x, y, nx, ny, geo):
    # Require two distinct, finite samples. Median of two or three avoids
    # transferring a single high return at a dock or a building edge.
    samples = np.stack([
        _sample(ground, x + nx * distance, y + ny * distance, geo)[0]
        for distance in SOURCE_PIXEL_FT * np.arange(1, 4)
    ])
    counts = np.isfinite(samples).sum(axis=0)
    supported = counts >= 2
    heights = np.full(x.shape, np.nan, dtype=np.float32)
    if supported.any():
        heights[supported] = np.nanmedian(samples[:, supported], axis=0)
    return heights


def condition_bulkheads(ground_ft, geotransform, crs="EPSG:6527", status_out=None):
    """Return (crest grid, evidence audit) on a north-up State Plane foot grid.

    Ground must contain feet NAVD88 with NaN nodata. NaN in the returned array
    means there is no supported additional crest at that cell. The calling
    surface solver should take fmax(ground, crest), preserving terrain nodata.
    Optional uint8 status_out receives 0 for background/nodata, 1 for unresolved
    mapped cells, 2 for a terrain proxy, 3 for the nominal USACE state wall, 4 for an existing survey profile,
    and 5 for an approximate existing-condition plan callout.
    """
    geo = geotransform
    if len(geo) != 6 or geo[1] <= 0 or geo[5] >= 0 or geo[2] or geo[4]:
        raise ValueError("Expected a north-up GDAL geotransform")
    if max(geo[1], -geo[5]) > SOURCE_PIXEL_FT:
        raise ValueError("Wall conditioning needs cell spacing at or below native 1 m")
    ground = np.asarray(ground_ft)
    crest = np.full(ground.shape, np.nan, dtype=np.float32)
    profiles = json.loads(INVENTORY.with_name("crest-profiles.geojson").read_text())["features"]
    inventory = json.loads(INVENTORY.read_text())["features"] + profiles
    # Reduce repeat samples within a cell to the lowest supported crest.
    # A separately documented crest takes priority at a shared endpoint.
    candidates = {"localTerrain": {}, "gateAbutments": {}, "reportedStateWall": {},
                  "planCallout": {}, "surveyProfile": {}}
    mapped = set()
    prior_review = []
    for feature in inventory:
        info = feature["properties"]
        role = info["role"]
        if role in {"historical-comparison", "superseded-alignment", "bridge-foundation"}:
            continue
        vertex = np.asarray(feature["geometry"]["coordinates"])
        xs, ys = transform("EPSG:4326", crs, vertex[:, 0], vertex[:, 1])
        supported_cells = set()
        feature_cells = set()
        station = 0.0
        for j, (x1, y1, x2, y2) in enumerate(zip(xs, ys, xs[1:], ys[1:])):
            dx, dy = x2 - x1, y2 - y1
            length = math.hypot(dx, dy)
            if length <= 0:
                continue
            # Sample the actual line only. On a shared-side graph a diagonal
            # chain seals a crossing without thickening or extending its ends.
            count = max(2, math.ceil(4 * length / min(geo[1], -geo[5])) + 1)
            x, y = np.linspace(x1, x2, count), np.linspace(y1, y2, count)
            floor, row, col = _sample(ground, x, y, geo)
            valid = np.isfinite(floor)
            if info.get("replacedIntervalsFt"):
                along = station + np.linspace(0, length, count)
                for start, end in info["replacedIntervalsFt"]:
                    valid &= (along < start) | (along > end)
            station += length
            cells = row * ground.shape[1] + col
            feature_cells.update(cells[valid].tolist())
            if role == "cove-critical":
                continue
            if role == "existing-profile":
                elevations = info["crestFtNAVD88"]
                if len(elevations) != len(xs) or not np.all(np.isfinite(elevations)):
                    raise ValueError(f"Invalid crest profile for {feature['id']}")
                heights = np.linspace(elevations[j], elevations[j + 1], count)
                mode = "surveyProfile" if info["evidence"] == "survey-profile" else "planCallout"
            elif role == "usace-state":
                heights = np.full(count, info["crestNavd88Ft"], dtype=np.float32)
                mode = "reportedStateWall"
            elif role == "gated-headwall":
                # The existing physical steel wall crosses the water. A normal
                # section at midspan samples its pipe channel, not its top.
                # Use the lower of the two local abutment grades, sampled one
                # to three native pixels beyond each mapped end along the wall.
                steps = np.arange(1, 4) * SOURCE_PIXEL_FT
                ax, ay = steps * dx / length, steps * dy / length
                end_a = _sample(ground, x1 - ax, y1 - ay, geo)[0]
                end_b = _sample(ground, x2 + ax, y2 + ay, geo)[0]
                ends_supported = all(np.isfinite(end).sum() >= 2 for end in (end_a, end_b))
                level = min(np.nanmedian(end_a), np.nanmedian(end_b)) if ends_supported else np.nan
                valid &= np.isfinite(level) & (level > SANDY_HOOK_MHHW_NAVD88_FT)
                heights = np.full(count, level, dtype=np.float32)
                mode = "gateAbutments"
            else:
                left = _side_height(ground, x, y, -dy / length, dx / length, geo)
                right = _side_height(ground, x, y, dy / length, -dx / length, geo)
                heights = np.maximum(left, right)
                low = np.minimum(left, right)
                # Require a near-shore rise in this very cross section, not a
                # distant maximum or an interpolated height along the polyline.
                if role == "ortho-reviewed":
                    # These verified faces continue landward of the beach. A
                    # two-sided rise >= 0.2 m screens out level sand or pavement.
                    valid &= (heights - low >= 0.2 * SOURCE_PIXEL_FT)
                else:
                    valid &= (low <= SANDY_HOOK_MHHW_NAVD88_FT) & (heights > SANDY_HOOK_MHHW_NAVD88_FT)
                mode = "localTerrain"
            for key, level in zip(cells[valid].tolist(), heights[valid].tolist()):
                supported_cells.add(key)
                candidates[mode][key] = min(level, candidates[mode].get(key, math.inf))
        mapped.update(feature_cells)
        prior_review.append({
            "id": feature["id"], "treatment": role, "mappedFiniteCells": len(feature_cells),
            "supportedCells": len(supported_cells), "unsupportedCells": len(feature_cells - supported_cells)
        })
    for values in candidates.values():
        if values:
            crest.flat[np.fromiter(values, dtype=np.intp)] = np.fromiter(values.values(), dtype=np.float32)
    accepted = set().union(*candidates.values())
    if status_out is not None:
        if status_out.dtype != np.uint8 or status_out.shape != ground.shape:
            raise ValueError("status_out must be a uint8 array with the terrain shape")
        status_out.fill(0)
        for indices, code in [(mapped, 1), (accepted, 2), (candidates["reportedStateWall"], 3),
                              (candidates["planCallout"], 5), (candidates["surveyProfile"], 4)]:
            status_out.flat[np.fromiter(indices, dtype=np.intp)] = code
    raised = sum(float(crest.flat[i]) > float(ground.flat[i]) for i in accepted)
    report = {
        "nativeLidarSupportM": 1, "shoreTestMhhwNavd88Ft": round(SANDY_HOOK_MHHW_NAVD88_FT, 2),
        "noaaSourceFeatures": len({f["properties"]["originalFid"] for f in inventory if f["properties"]["source"] == "NOAA CUSP"}),
        "njdepHistoricalSourceFeatures": len({f["properties"]["originalFid"] for f in inventory if f["properties"]["source"] == "NJDEP Shore Type"}),
        "mappedFiniteCells": len(mapped), "supportedCrestCells": len(accepted), "raisedSurfaceCells": raised,
        "reportedStateWallCells": len(candidates["reportedStateWall"]),
        "terrainProxyOnlyCells": len(accepted.difference(candidates["reportedStateWall"], candidates["planCallout"], candidates["surveyProfile"])),
        "surveyProfileCells": len(candidates["surveyProfile"]), "approximatePlanCrestCells": len(candidates["planCallout"]),
        "gateAbutmentProxyCells": len(candidates["gateAbutments"]),
        "gateAbutmentProxyNavd88Ft": round(min(candidates["gateAbutments"].values()), 3) if candidates["gateAbutments"] else None,
        "orthoReviewedAdditionalOrUpdatedFeatures": sum(f["properties"]["source"] == "NJOGIS 2025 review" for f in inventory),
        "unresolvedMappedFiniteCells": len(mapped - accepted), "mappedEngineeringProfiles": len(profiles),
        "features": prior_review,
    }
    return crest, report
