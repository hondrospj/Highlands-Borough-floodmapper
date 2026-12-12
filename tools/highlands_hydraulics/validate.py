"""Validate released controls, check historical wet locations and quantify model differences."""
import argparse
import gzip
import json
from pathlib import Path

import numpy as np
from osgeo import gdal, osr
from PIL import Image

import build as b
import terrain as t


def wet(controls, tide10, band):
    return (controls[:,:,0] != b.MISSING) & (controls[:,:,0] < tide10) & (controls[:,:,band] <= tide10)


def mark_checks(fields):
    marks = json.loads((t.INPUTS / "sandy_marks.json").read_text())["records"]
    tr = osr.CoordinateTransformation(t.srs(4269),t.srs(6527))
    tested = []
    for m in marks:
        x,y,_ = tr.TransformPoint(m["longitude"],m["latitude"])
        row, col = int((575195-y)//5), int((x-629945)//5)
        g,f = fields[row,col,:2]
        surveyed = float(m["elev_ft"])
        # Independent event wet-location check only. Sandy terrain and structures
        # predate the surveys used here, and these marks do not measure ebb flow.
        tested.append({"id":m["hwm_id"],"site":m["site_no"],"observedWaterFt":surveyed,
                       "groundFt":float(g)/10, "fillFt":float(f)/10,
                       "wetAtSeaBrightSandyGaugePeak":bool(g != b.MISSING and g < 95.6 and f <= 95.6),
                       "wetAtLocalHighWaterMark":bool(g != b.MISSING and g < surveyed*10 and f <= surveyed*10)})
    return tested


def validate(out, work):
    manifest = json.loads((out/"manifest.json").read_text())
    assert manifest["computationCellSizeFt"] == 1
    assert t.digest(out/manifest["conditionedDemFile"]) == manifest["conditionedDemSha256"]
    assert t.digest(out/"controls.index.gz") == manifest["indexedControlsSha256"]
    assert t.digest(out/"controls.i16.gz") == manifest["controlsSha256"]
    with gzip.open(out/"controls.i16.gz","rb") as f:
        fields = np.frombuffer(f.read(),dtype="<i2").reshape(t.HEIGHT,t.WIDTH,7)
    mask = gdal.Open(str(t.INPUTS/"display_mask.tif")).ReadAsArray() > 0
    assert np.array_equal(mask, fields[:,:,0] != b.MISSING)
    assert np.all(fields[~mask] == b.MISSING)
    assert all(np.all(fields[:,:,k] <= fields[:,:,k-2]) for k in (3,4,5,6))
    assert all(np.all(fields[:,:,k][mask] >= fields[:,:,0][mask]) for k in range(1,7))
    assert t.digest(b.ROAD_CENTERLINES) == manifest["roadCenterlinesSha256"]
    assert t.digest(out/manifest["travelTimeFile"]) == manifest["travelTimeSha256"]
    with gzip.open(out/manifest["travelTimeFile"], "rb") as f:
        travel = np.frombuffer(f.read(), dtype="<i2").reshape(t.HEIGHT, t.WIDTH, 4)
    assert set(np.unique(travel[:,:,3][mask])) == {0, 1}
    for route in range(3):
        reachable = mask & (fields[:,:,1 + route*2] != b.UNREACHED)
        assert np.all((travel[:,:,route][reachable] >= 0) & (travel[:,:,route][reachable] < b.UNREACHED))
        assert np.all(travel[:,:,route][mask & ~reachable] == b.UNREACHED)
    assert np.all(travel[~mask] == b.MISSING)
    water,_ = t.water_masks()
    # Keep only displayed land for the footprint comparisons below.
    land = mask & ~water[t.PAD+t.SIDE//2:t.PAD+t.HEIGHT*t.SIDE:t.SIDE, t.PAD+t.SIDE//2:t.PAD+t.WIDTH*t.SIDE:t.SIDE]
    previous = np.zeros(mask.shape, bool)
    for stage in range(201):
        now = wet(fields,stage,1)
        assert not np.any(previous & ~now), f"Nonmonotone surface filling at {stage/10} ft"
        assert not np.any(now & ~wet(fields,stage,3)), "Adding possible pipes reduced incoming extent"
        assert not np.any(wet(fields,stage,3) & ~wet(fields,stage,5)), "Adding a gate route reduced incoming extent"
        previous = now
    comparisons = []
    for stage in [30,40,50,60,80,96]:
        current = wet(fields,stage,1) & land
        possible = wet(fields,stage,3) & land
        base = b.ROOT/"assets/hydraulic-connectivity-v1/DepthPNGs/Highlands Borough/filling"
        codes = np.asarray(Image.open(base/f"HighlandsBoroughDepthp{stage:03d}.png"))
        before = land & (codes >= 1) & (codes <= 11)
        comparisons.append({"stageFt":stage/10, "legacyWetLandPixels":int(before.sum()),
            "revisedSurfaceWetLandPixels":int(current.sum()),"additionalPossibleBackflowPixels":int((possible & ~current).sum()),
            "incrementalOpenGateWetLandPixels":int((wet(fields,stage,5) & land & ~possible).sum()),
            "landPixelsLosingFlooding":int((before & ~current).sum()),"landPixelsGainingFlooding":int((current & ~before).sum())})
    stage, peak = 40, 55
    def ebb_wet(fill_i, outlet_i):
        retained_surface = np.maximum(stage, np.minimum(peak, fields[:,:,outlet_i]))
        return land & (fields[:,:,fill_i] <= peak) & (fields[:,:,0] < retained_surface)
    onset = wet(fields,stage,1) & land
    ebb, possible_ebb = ebb_wet(1,2), ebb_wet(3,4)
    example = {"risingStageFt":stage/10, "precedingPeakFt":peak/10, "fallingStageFt":stage/10,
               "wetLandPixelsOnRise":int(onset.sum()), "wetLandPixelsOnEbb":int(ebb.sum()),
               "wetLandPixelsOnEbbWithPossiblePipes":int(possible_ebb.sum()),
               "wetLandPixelsOnEbbWithOpenGate":int(ebb_wet(5,6).sum()),
               "landPixelsWetOnlyOnEbb":int(np.count_nonzero(ebb & ~onset))}
    if np.any(onset & ~ebb):
        raise ValueError("A reached basin cannot be drier on this first falling limb than on the initial rise")
    checks = mark_checks(fields)
    result = {"checkedRisingStages":201, "landDisplayPixels":int(land.sum()), "unitOfAreaSqFt":25,
              "comparisons":comparisons,"illustrativeTide":example,"sandyMarks":checks,"distinctSandySites":len({m['site'] for m in checks}),
              "sandyEvent":"Sea Bright gauge peak 9.56 ft NAVD88 vs local surveyed marks at two sites; checks wet locations, not fitted depths or timing.",
              "sandyGaugeSource":"https://pubs.usgs.gov/sir/2016/5085/sir20165085.pdf",
              "limitations":"No contemporaneous ebb time series or operation log was supplied for individual pipes, pumps or protected basins."}
    # Rerun exactly the same graph with only the supported wall modifications removed.
    status = gdal.Open(str(work/"bulkhead_status_1ft.tif")).ReadAsArray()
    physical = np.fromfile(work/"terrain.i16", dtype="<i2").reshape(t.SHAPE)
    dem = gdal.Open(str(out/manifest["conditionedDemFile"]))
    assert (dem.RasterYSize, dem.RasterXSize) == t.SHAPE and dem.GetGeoTransform() == t.GRID
    assert dem.GetMetadataItem("VERTICAL_DATUM") == "NAVD88"
    assert t.digest(out/manifest["wallStatusFile"]) == manifest["wallStatusSha256"]
    profiles = json.loads((t.INPUTS/"crest-profiles.geojson").read_text())["features"]
    profiles_checked = {}
    for feature in profiles:
        props = feature["properties"]
        points = feature["geometry"]["coordinates"]
        expected = props["crestFtNAVD88"]
        status_code = 4 if props["evidence"] == "survey-profile" else 5
        for xy, z in zip(points, expected, strict=True):
            r, c = b.locate(xy)
            assert status[r,c] == status_code, feature["id"]
            pixel = dem.ReadAsArray(c,r,1,1).item()
            # Each pixel takes the lowest profile sample crossing it. A steep
            # profile can change by a few hundredths inside one horizontal foot.
            assert pixel >= z - 0.12, (feature["id"], z, pixel)
        profiles_checked[feature["id"]] = {"minimumFt":min(expected), "maximumFt":max(expected)}
    result["engineeringProfileChecks"] = profiles_checked
    assert np.all(np.isin(status, [0,1,2,3,4,5]))
    accepted = status >= 2
    ground = gdal.Open(str(work/"bare_earth_navd88_ft.tif")).ReadAsArray()
    physical[accepted] = b.as_tenths(ground[accepted])
    bare_path = work/"validation-bare-terrain.i16"
    physical.tofile(bare_path)
    del physical, ground, accepted, status
    bare = b.solve(work, "validation-bare", {}, bare_path)
    wall = np.memmap(work/"surface.i16",dtype="<i2",mode="r",shape=t.SHAPE)
    if np.any(wall < bare):
        raise ValueError("Adding a crest lowered a surface spill stage")
    result["oneFootCellsWithRaisedSurfaceSpill"] = int(np.count_nonzero(wall > bare))
    gate = json.loads((t.INPUTS/"pipes/sources.json").read_text())["jonesCreek"]
    location = b.locate(gate["landwardSample"])
    result["jonesCreekPoolFillNavd88Ft"] = {
        name: float(np.memmap(work/filename, dtype="<i2", mode="r", shape=t.SHAPE)[location])/10
        for name,filename in [("surface", "surface.i16"), ("possiblePipes", "possiblePipeFill.i16"),
                              ("gateOpen", "openGateFill.i16")]}
    if result["jonesCreekPoolFillNavd88Ft"]["gateOpen"] >= result["jonesCreekPoolFillNavd88Ft"]["surface"]:
        raise ValueError("Expected the documented gate-opening test to provide a lower incoming route at Jones Creek")
    (out/"validation.json").write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps(result,indent=2))


if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out",type=Path,default=b.ROOT/"assets/highlands-hydraulics")
    p.add_argument("--work",type=Path,required=True)
    args=p.parse_args()
    validate(args.out,args.work)
