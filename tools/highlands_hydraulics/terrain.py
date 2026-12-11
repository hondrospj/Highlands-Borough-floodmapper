"""Prepare buffered, half-foot NJ State Plane terrain and an independent tidal boundary."""
from hashlib import sha256
import json
from pathlib import Path

import numpy as np
from osgeo import gdal, ogr, osr
from scipy.ndimage import minimum_filter, maximum_filter
from rasterio.features import rasterize
from affine import Affine

INPUTS = Path(__file__).resolve().parent / "inputs"
NO_DATA = -9999.
# The display grid is fixed by the mapper. Allow routes around the town line.
WIDTH, HEIGHT, BUFFER = 1476, 1638, 300
CELL_FT = 0.5
SIDE = int(5 / CELL_FT)
PAD = int(BUFFER / CELL_FT)
GRID = (629945. - BUFFER, CELL_FT, 0., 575195. + BUFFER, 0., -CELL_FT)
SHAPE = (HEIGHT * SIDE + 2 * PAD, WIDTH * SIDE + 2 * PAD)
WATER_SOURCE = "https://mapsdep.nj.gov/arcgis/rest/services/Features/Hydrography/MapServer/33"


def srs(code):
    osr.UseExceptions()
    osr.SetPROJEnableNetwork(False)
    sr = osr.SpatialReference()
    sr.ImportFromEPSG(code)
    sr.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return sr


def digest(path):
    with Path(path).open("rb") as stream:
        h = sha256()
        for block in iter(lambda: stream.read(1048576), b""):
            h.update(block)
        return h.hexdigest()


def write_tif(path, a, grid=GRID, dtype=gdal.GDT_Float32, nodata=NO_DATA):
    ds = gdal.GetDriverByName("GTiff").Create(str(path), a.shape[1], a.shape[0], 1, dtype,
        options=["TILED=YES", "COMPRESS=DEFLATE", "PREDICTOR=3" if dtype == gdal.GDT_Float32 else "PREDICTOR=2"])
    ds.SetGeoTransform(grid)
    ds.SetProjection(srs(6527).ExportToWkt())
    band = ds.GetRasterBand(1)
    band.SetNoDataValue(nodata)
    if dtype == gdal.GDT_Float32:
        band.SetUnitType("ft")
    band.WriteArray(a)
    ds.FlushCache()
    ds = None


def make_terrain(folder, work):
    """Horizontal-only warp. Preserve source elevation datum and bound cubic ringing."""
    gdal.UseExceptions()
    osr.SetPROJEnableNetwork(False)
    records = json.loads((INPUTS / "lidar_sources.json").read_text())
    wkt = srs(6527).ExportToWkt()
    step = 3937 / 1200   # one metre, expressed in US survey feet
    # Align to the historical Highlands one-metre mosaic.
    extra = int(np.ceil(BUFFER / step)) + 3
    left, top = 629945. - extra * step, 575195. + extra * step
    w = int(np.ceil(WIDTH * 5 / step)) + 2 * extra
    h = int(np.ceil(HEIGHT * 5 / step)) + 2 * extra
    native_grid = (left, step, 0, top, 0, -step)
    bounds = (left, top - h * step, left + w * step, top)
    merged = np.full((h, w), NO_DATA, np.float32)
    for record in sorted(records, key=lambda v: v["surveyYear"]):
        path = folder / record["file"]
        if digest(path) != record["sha256"]:
            raise ValueError(f"Source checksum mismatch: {path}")
        ds = gdal.Open(str(path))
        horizontal = ds.GetSpatialRef()
        horizontal.StripVertical()
        warped = gdal.Warp("", ds, format="MEM", srcSRS=horizontal.ExportToWkt(), dstSRS=wkt,
            outputBounds=bounds, width=w, height=h, resampleAlg="bilinear", errorThreshold=0, dstNodata=NO_DATA)
        a = warped.ReadAsArray()
        good = np.isfinite(a) & (a != NO_DATA)
        merged[good] = a[good] / np.float32(0.3048)
    valid = merged != NO_DATA
    fine_bounds = (GRID[0], GRID[3] - SHAPE[0] * CELL_FT, GRID[0] + SHAPE[1] * CELL_FT, GRID[3])
    # Warp in bounded strips so the cubic interpolation and its source-range
    # limits do not allocate several full-resolution grids concurrently.
    target = np.empty(SHAPE, np.float32)
    def source_grid(array):
        ds = gdal.GetDriverByName("MEM").Create("", w, h, 1, gdal.GDT_Float32)
        ds.SetGeoTransform(native_grid)
        ds.SetProjection(wkt)
        band = ds.GetRasterBand(1)
        band.SetNoDataValue(NO_DATA)
        band.WriteArray(array)
        return ds
    sources = [source_grid(merged)]
    for filt, missing in [(minimum_filter, np.inf), (maximum_filter, -np.inf)]:
        sources.append(source_grid(filt(np.where(valid, merged, missing), size=5, mode="nearest")))
    for start in range(0, SHAPE[0], 128):
        end = min(start + 128, SHAPE[0])
        options = dict(format="MEM", outputBounds=(GRID[0], GRID[3]-end*CELL_FT, fine_bounds[2], GRID[3]-start*CELL_FT),
                       width=SHAPE[1], height=end-start, errorThreshold=0, multithread=False)
        tile = gdal.Warp("", sources[0], resampleAlg="cubic", **options).ReadAsArray()
        good = np.isfinite(tile) & (tile != NO_DATA)
        for ds, fn in zip(sources[1:], (np.maximum, np.minimum)):
            limit = gdal.Warp("", ds, resampleAlg="near", **options).ReadAsArray()
            fn(tile, limit, out=tile, where=good & np.isfinite(limit) & (limit != NO_DATA))
        tile[~good] = NO_DATA
        target[start:end] = tile
    write_tif(work / "bare_earth_navd88_ft.tif", target)
    return target


def water_masks():
    """Use the interior of the joined, named tidal water polygons to impose tidal head."""
    tr = osr.CoordinateTransformation(srs(4326), srs(6527))
    water = ogr.Geometry(ogr.wkbMultiPolygon)
    for feature in json.loads((INPUTS / "tidal_water.geojson").read_text())["features"]:
        geom = ogr.CreateGeometryFromJson(json.dumps(feature["geometry"]))
        geom.Transform(tr)
        if geom.GetGeometryName() == "POLYGON":
            water.AddGeometry(geom)
        else:
            for part in geom:
                water.AddGeometry(part)
    union = water.UnionCascaded()
    def mask(g):
        return rasterize([json.loads(g.ExportToJson())], out_shape=SHAPE,
                         transform=Affine.from_gdal(*GRID), dtype="uint8").astype(bool)
    return mask(union), mask(union.Buffer(-75))
