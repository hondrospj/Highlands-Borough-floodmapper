"""Build auditable one-foot surface and directed gravity-pipe controls for Highlands."""
import argparse
import gzip
import json
from pathlib import Path
import subprocess
from shutil import copyfile

import numpy as np
from osgeo import gdal, ogr, osr
from affine import Affine
from rasterio.features import rasterize
from rasterio.warp import transform_geom
from scipy.ndimage import binary_propagation

import terrain as t

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
MISSING, UNREACHED = -32768, 32767
MAX_STAGE = 200
LAYERS = ["fill", "outlet", "possiblePipeFill", "possiblePipeOutlet", "openGateFill", "openGateOutlet"]
HEAD_KEY = {"outlet": "outletStage", "openGateFill": "failedGateFill", "openGateOutlet": "failedGateOutlet"}


def as_tenths(a, *, ceil=False):
    out = np.full(a.shape, MISSING, np.int16)
    ok = np.isfinite(a)
    values = np.rint(a[ok].astype(np.float64) * 100) / 10
    out[ok] = np.clip(np.ceil(values) if ceil else np.rint(values), -32767, 32766)
    return out


def traversal_tenths(routing, valid, raised):
    # A freely draining slope must use identical terrain and depth quantization.
    physical = as_tenths(np.where(valid, routing, np.nan))
    physical[raised] = as_tenths(routing[raised], ceil=True)
    return physical


def solve(work, name, endpoints, terrain_path=None, boundary_path=None):
    entries = work / (name + ".txt")
    entries.write_text("".join(f"{i} {int(sill)}\n" for i, sill in sorted(endpoints.items())))
    path = work / (name + ".i16")
    subprocess.run([str(work / "spill"), str(t.SHAPE[1]), str(t.SHAPE[0]), str(terrain_path or work / "terrain.i16"),
                    str(boundary_path or work / "boundary.u8"), str(entries), str(path)], check=True)
    return np.memmap(path, dtype="<i2", mode="r", shape=t.SHAPE)


def locate(coords):
    x, y, _ = TO_GRID.TransformPoint(*coords[:2])
    row, col = int(np.floor((t.GRID[3] - y) / t.CELL_FT)), int(np.floor((x - t.GRID[0]) / t.CELL_FT))
    if 0 <= row < t.SHAPE[0] and 0 <= col < t.SHAPE[1]:
        return row, col
    return None


TO_GRID = osr.CoordinateTransformation(t.srs(4326), t.srs(6527))


def pipe_seeds(records, ground, surface):
    """Route each verified or conditional path to the receiving tidal head.

    A possible free-flow connection uses the local inlet rim proxy, and requires
    a reachable coastal terminal. Landward beach/bank outlets must first have
    sufficient external head to reach that endpoint. No excavated channel is
    inserted along a pipe alignment.
    """
    seeds = {key: {} for key in LAYERS}
    skipped, used = [], {key: 0 for key in LAYERS}
    for record in records:
        inlet = locate(record["inlet"])
        outlet = locate(record["outlet"])
        if inlet is None or outlet is None or not np.isfinite(ground[inlet]):
            skipped.append([record["id"], "outside valid grid"])
            continue
        received = int(surface[outlet])
        if record["outletClass"] == "beach_bank" and received == UNREACHED:
            skipped.append([record["id"], "terminal not reachable by modelled tide"])
            continue
        for key in LAYERS:
            threshold = record.get(HEAD_KEY.get(key, key))
            if threshold is None:
                continue
            # Inlet rim is always a lower bound for water emerging at the surface.
            sill = int(np.rint(float(ground[inlet]) * 10))
            if threshold != "rim_proxy":
                sill = max(sill, int(np.ceil(10 * float(threshold))))
            if record["outletClass"] == "beach_bank":
                sill = max(sill, received)
            idx = int(inlet[0] * t.SHAPE[1] + inlet[1])
            seeds[key][idx] = min(seeds[key].get(idx, UNREACHED), sill)
            used[key] += 1
    # Possible pipes supplement established paths in each direction.
    for known, possible in [("fill", "possiblePipeFill"), ("outlet", "possiblePipeOutlet"),
                            ("possiblePipeFill", "openGateFill"), ("possiblePipeOutlet", "openGateOutlet")]:
        for idx, sill in seeds[known].items():
            seeds[possible][idx] = min(seeds[possible].get(idx, UNREACHED), sill)
    return seeds, {"records": len(records), "includedByDirection": used, "skipped": skipped}


def pool(ground, grids, mask):
    """Select a real co-located one-foot sample within each five-foot display pixel.

    Earliest base activation wins, then lowest ground. Never splice a low point
    on one side of a wall to a spill threshold on the other. Upland ground is
    retained even above the catalog's maximum stage.
    """
    h, w = mask.shape
    out = np.full((h, w, len(grids) + 1), MISSING, np.int16)
    step, pad = t.SIDE, t.PAD
    for oy in range(step):
        for ox in range(step):
            rc = np.s_[pad + oy:pad + h*step:step, pad + ox:pad + w*step:step]
            g = ground[rc]
            z = as_tenths(g)
            fill = grids[0][rc]
            take = mask & (z != MISSING) & ((out[:,:,0] == MISSING) | (fill < out[:,:,1])
                       | ((fill == out[:,:,1]) & (z < out[:,:,0])))
            out[:,:,0][take] = z[take]
            for i, layer in enumerate(grids, 1):
                out[:,:,i][take] = layer[rc][take]
    return out


ROAD_CENTERLINES = ROOT / "assets/highlands-data/roads.geojson"
ROAD_HALF_WIDTH_FT = 12


def road_mask(features, shape, grid):
    """Approximate pavement only on mapped segments with both ends at street grade."""
    project = osr.CoordinateTransformation(t.srs(4326), t.srs(6527))
    footprints = []
    for feature in features:
        properties = feature["properties"]
        if properties.get("ELEVTYP_F") != 0 or properties.get("ELEVTYP_T") != 0:
            continue
        line = ogr.CreateGeometryFromJson(json.dumps(feature["geometry"]))
        line.Transform(project)
        footprints.append(json.loads(line.Buffer(ROAD_HALF_WIDTH_FT).ExportToJson()))
    if not footprints:
        return np.zeros(shape, dtype=np.uint8)
    return rasterize(footprints, out_shape=shape, transform=Affine.from_gdal(*grid), dtype="uint8")


def route_times(work, fills, coastal, roads):
    """Travel seconds along the fastest eligible route using road and land speeds."""
    coast_path = work / "travel_coast.u8"
    road_path = work / "travel_roads.u8"
    coastal.tofile(coast_path)
    roads.tofile(road_path)
    program = work / "travel"
    subprocess.run(["c++", "-std=c++17", "-O3", str(HERE / "travel.cpp"), "-o", str(program)], check=True)
    result = []
    for fill in fills:
        path = Path(fill.filename)
        seconds = path.with_suffix(".seconds.i16")
        subprocess.run([str(program), str(t.SHAPE[1]), str(t.SHAPE[0]), str(path),
                        str(coast_path), str(road_path), str(path.with_suffix(".txt")), str(seconds)], check=True)
        result.append(np.memmap(seconds, dtype="<i2", mode="r", shape=t.SHAPE))
    return result


def indexed_controls(controls):
    # The display model depends only on these seven co-located signed fields.
    # Write one lossless row per distinct tuple and one class id per grid cell.
    rows = np.ascontiguousarray(controls.reshape(-1, 7), dtype="<i2")
    unique, inverse = np.unique(rows.view("V14").reshape(-1), return_inverse=True)
    if len(unique) > 65536:
        raise ValueError("Too many distinct hydraulic controls for 16-bit class ids")
    dimensions = np.array([len(rows), len(unique)], dtype="<u4")
    return b"HCI1" + dimensions.tobytes() + unique.tobytes() + inverse.astype("<u2").tobytes()


def write_controls(controls, dest):
    # Fixed timestamp and empty header filename for reproducible compressed bytes.
    with dest.open("wb") as raw, gzip.GzipFile(fileobj=raw, filename="", mtime=0, mode="wb", compresslevel=6) as stream:
        stream.write(controls if isinstance(controls, bytes) else controls.astype("<i2", copy=False).tobytes())


def write_bathtub_land_mask(out):
    """Encode land runs on the display grid, excluding mapped tidal water at cell centers."""
    ds = gdal.Open(str(t.INPUTS / "display_mask.tif"))
    coverage = ds.ReadAsArray() > 0
    water = json.loads((t.INPUTS / "tidal_water.geojson").read_text())["features"]
    polygons = [transform_geom("EPSG:4326", ds.GetProjection(), f["geometry"]) for f in water]
    wet = rasterize(polygons, out_shape=coverage.shape, transform=Affine.from_gdal(*ds.GetGeoTransform()),
                    fill=0, default_value=1, dtype="uint8")
    land = (coverage & (wet == 0)).ravel()
    # Store alternating start and exclusive end offsets of contiguous land runs.
    edges = np.flatnonzero(np.diff(land, prepend=False, append=False))
    height, width = coverage.shape
    data = {"width": width, "height": height, "landRuns": edges.tolist()}
    (out / "bathtub-land.json").write_text(json.dumps(data, separators=(",", ":")) + "\n")


def build(work, src, out):
    from bulkheads import condition_bulkheads
    from pipes import model_records
    work.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    if src:
        ground = t.make_terrain(src, work)
    else:
        ds = gdal.Open(str(work / "bare_earth_navd88_ft.tif"))
        if ds.GetGeoTransform() != t.GRID or (ds.RasterYSize, ds.RasterXSize) != t.SHAPE or not ds.GetSpatialRef().IsSame(t.srs(6527)):
            raise ValueError("Cached terrain does not match the one-foot model grid")
        ground = ds.ReadAsArray()
    ground[ground == t.NO_DATA] = np.nan
    np.round(ground, 2, out=ground)
    wall_status = np.zeros(t.SHAPE, dtype=np.uint8)
    crest, bulk_audit = condition_bulkheads(ground, t.GRID, "EPSG:6527", status_out=wall_status)
    status_path = work / "bulkhead_status_1ft.tif"
    t.write_tif(status_path, wall_status, dtype=gdal.GDT_Byte, nodata=255)
    status_ds = gdal.Open(str(status_path), gdal.GA_Update)
    status_ds.GetRasterBand(1).SetDescription("0 no mapped wall; 1 mapped, crest unresolved; 2 terrain-estimated crest; 3 documented nominal crest; 4 survey profile; 5 approximate plan callout")
    status_ds = None
    copyfile(status_path, out / status_path.name)
    del wall_status
    if crest.shape != ground.shape:
        raise ValueError("Bulkhead crest and terrain grids differ")
    np.round(crest, 2, out=crest)
    valid = np.isfinite(ground)
    barrier = np.isfinite(crest) & valid
    raised = barrier & (crest > ground)
    routing = np.fmax(ground, crest)
    routing[~valid] = t.NO_DATA
    dem_path = out / "highlands_conditioned_navd88_ft.tif"
    t.write_tif(dem_path, routing)
    with gdal.Open(str(dem_path), gdal.GA_Update) as ds:
        ds.SetMetadataItem("VERTICAL_DATUM", "NAVD88")
        ds.SetMetadataItem("NATIVE_TERRAIN_SPACING", "1 metre")
        ds.SetMetadataItem("MODEL_CELL_SPACING", "1 US survey foot")
        ds.GetRasterBand(1).SetDescription("Ground with supported bulkhead and seawall crests, ft NAVD88")
    physical = np.empty(t.SHAPE, np.int16)
    for start in range(0, t.SHAPE[0], 128):
        tile = slice(start, start + 128)
        physical[tile] = traversal_tenths(routing[tile], valid[tile], raised[tile])
    del routing, crest
    tidal_water, core = t.water_masks()
    # Only use mapped deep-interior tidal water at the open model boundary.
    # Low inland areas, including basins behind walls, never qualify as sources.
    # Permit transit across missing bathymetry only inside that mapped core.
    physical[core & ~valid] = -300
    boundary = np.zeros(t.SHAPE, np.uint8)
    for rc in [np.s_[0,:], np.s_[-1,:], np.s_[:,0], np.s_[:,-1]]:
        boundary[rc] = core[rc] & (physical[rc] <= 0) & ~barrier[rc]
    if not np.any(boundary): raise ValueError("No boundary connected to tidal water")
    physical.astype("<i2", copy=False).tofile(work / "terrain.i16")
    boundary.tofile(work / "boundary.u8")
    subprocess.run(["c++", "-std=c++17", "-O3", str(HERE / "spill.cpp"), "-o", str(work / "spill")], check=True)
    surface = solve(work, "surface", {})
    seeds, pipe_audit = pipe_seeds(model_records(), ground, surface)
    cached, grids = {(): surface}, []
    for key in LAYERS:
        entries = tuple(sorted(seeds[key].items()))
        if entries not in cached:
            cached[entries] = solve(work, key, seeds[key])
        grids.append(cached[entries])
    mask = gdal.Open(str(t.INPUTS / "display_mask.tif")).ReadAsArray() > 0
    coastal = binary_propagation(boundary, mask=tidal_water & (surface <= 0))
    roads = road_mask(json.loads(ROAD_CENTERLINES.read_text())["features"], t.SHAPE, t.GRID)
    seconds = route_times(work, grids[::2], coastal, roads)
    pooled = pool(ground, grids + seconds + [roads], mask)
    controls, travel = pooled[:,:,:7], pooled[:,:,7:]
    for i in range(3):
        if np.any(mask & (controls[:,:,1+2*i] != UNREACHED) & (travel[:,:,i] == UNREACHED)):
            raise ValueError("A reachable display sample has no connected travel path")
    write_controls(travel, out / "travel-seconds-road.i16.gz")
    if np.any((controls[:,:,0] == MISSING) & mask):
        raise ValueError("Missing display terrain")
    if any(np.any(controls[:,:,i] > controls[:,:,i-2]) for i in (3,4,5,6)):
        raise ValueError("Optional pipe paths cannot increase a spill stage")
    write_controls(controls, out / "controls.i16.gz")
    write_controls(indexed_controls(controls), out / "controls.index.gz")
    survey = json.loads((t.INPUTS / "lidar_sources.json").read_text())
    audit = {"schema":"highlands-tidal-controls-v1", "datum":"NAVD88 feet", "columns":t.WIDTH, "rows":t.HEIGHT,
             "geotransform":[629945,5,0,575195,0,-5], "epsg":6527, "domainBufferFt":t.BUFFER, "computationCellSizeFt":t.CELL_FT, "displayCellSizeFt":5, "depthClickCellSizeFt":5,
             "quantization":"Ground and surface terrain use the same nearest 0.1 ft; raised wall crests and explicit pipe sills round upward.",
             "travelTimeFile":"travel-seconds-road.i16.gz", "travelTimeSha256":t.digest(out / "travel-seconds-road.i16.gz"),
             "travelTimeBands":["surfaceSeconds","possiblePipeSeconds","openGateSeconds","atGradeRoad"],
             "travelSpeedFtPerMinute":{"land":60, "road":240}, "roadHalfWidthFt":ROAD_HALF_WIDTH_FT,
             "roadCenterlinesSha256":t.digest(ROAD_CENTERLINES),
             "bands":["ground"] + LAYERS,"noData":MISSING,"unreachableThrough20Ft":UNREACHED,
             "calculationCells":int(valid.sum()),"displayPixels":int(mask.sum()),
             "boundaryCells":int(boundary.sum()),"boundarySource":t.WATER_SOURCE,
             "bulkheadCells":int(barrier.sum()),"raisedCells":int(raised.sum()),"bulkheads":bulk_audit,
             "pipes":pipe_audit,"terrainSourceFiles":[v["originalFilename"] for v in survey],
             "conditionedDemSha256":t.digest(dem_path),
             "conditionedDemFile":dem_path.name, "wallStatusFile":status_path.name,
             "wallStatusSha256":t.digest(status_path), "nativeTerrainResolutionM":1, "demStorageIncrementFt":0.01,
             "indexedControlsSha256":t.digest(out / "controls.index.gz"),
             "controlsSha256":t.digest(out / "controls.i16.gz"),
             "pixelsLoweredByGateScenarioFill":int(np.sum(mask & (controls[:,:,5] < controls[:,:,3]))),
             "pixelsLoweredByGateScenarioOutlet":int(np.sum(mask & (controls[:,:,6] < controls[:,:,4]))),
             "pixelsLoweredByPossiblePipeFill":int(np.sum(mask & (controls[:,:,3] < controls[:,:,1]))),
             "pixelsLoweredByPossiblePipeOutlet":int(np.sum(mask & (controls[:,:,4] < controls[:,:,2])))}
    from surcharge import build as build_surcharge
    audit["grateSurcharge"] = build_surcharge(work, out)
    write_bathtub_land_mask(out)
    (out / "manifest.json").write_text(json.dumps(audit, indent=2, allow_nan=False) + "\n")
    return controls


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", required=True, type=Path)
    parser.add_argument("--sources", type=Path, help="Directory with the six original LiDAR TIFFs. Omit to reuse this build's bare-earth TIFF.")
    parser.add_argument("--out", type=Path, default=ROOT / "assets/highlands-hydraulics")
    args = parser.parse_args()
    build(args.work.resolve(), args.sources, args.out)
