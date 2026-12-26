# Highlands Borough Floodmapper

Generated from the Avalon template using town-specific gauges, datum offsets, thresholds, overlay roots, and the hard-coded municipal boundary from Towns.shp.

## Tidal filling and drainage

The offline raster build computes flood frames from the local elevation, entry and outlet grids in `assets/highlands-hydraulics/`. GitHub Pages serves forecast-specific images from `assets/highlands-forecast/` and historical images from `assets/highlands-rasters/`. Each display image is written as a PNG, encoded as lossless WebP, and checked for identical decoded pixels. The browser requests the WebP and falls back to its PNG if needed. The terrain combines the 2022 and 2014 one-metre bare-earth surveys, with valid 2022 observations taking priority. The calculation grid uses one-foot spacing in New Jersey State Plane coordinates. Flood depths and controlling crests are in feet NAVD88. Interpolation preserves the original survey resolution. The earlier static phase catalog remains available for comparisons.

Water enters at the edge of the buffered calculation domain through the interior of named tidal waterbodies. A four-neighbour search finds the lowest available route over the conditioned terrain. Wall endpoints, openings and documented damage can provide alternate routes. The separate conditioned GeoTIFF records surface barriers. Depth above ground uses the bare-earth grid. For each five-foot display and depth-query pixel the mapper retains a single one-foot sample with the lowest surface entry threshold, breaking ties by lowest ground.

The mapped depth combines surface flow with possible backup from 114 physically connected storm grates. The borough-wide review accounts for 478 published inlet symbols. In the offline phase simulations, backup begins gradually once the outside level exceeds the local rim and any higher receiving or terrain control. The 0.6 ft/hour supply limit is a screening assumption. The mapper takes the greater modeled depth where surface and grate flooding overlap. [Townwide grate study and inventory map](docs/storm-grate-study.md)

Point queries also compare these pathways.

- **Surface flow** uses topography and supported bulkhead or seawall crests.
- **Possible storm-drain flow** includes traced subsurface paths under conditional gravity flow. Mapped check valves allow outward release in this scenario. Reverse flow is tested on routes whose control status remains unknown.
- **Jones Creek gate open** also tests reverse flow through the existing Jones Creek control. Borough records document past sticking during storms.

For timed floods, a four-neighbour search on the one-foot grid finds the fastest travel time along routes that preserve the lowest entry sill. The starting points are connected tidal water and, in the grate and alternative pipe scenarios, eligible inlets. The five-foot display uses the route and elevations from the same one-foot sample. Each one-foot step uses its two endpoint speeds. The mapper assumes 120 ft/min on at-grade roads and 30 ft/min on other land. It doubles the reference grid’s travel times before rounding. Scaling both surface speeds equally preserves the fastest connected route. A road can shorten travel on any route that uses it, including a route ending in a nearby yard. The road footprint extends 12 ft on either side of the state's NG911 centerlines for segments with both endpoints at grade. This width is an approximation. Elevated segments are excluded. The mapper rounds route times up to 15 seconds. Pipe alternatives begin at the inlet once their controlling head is reached. Pipe capacity and underground transit time are unknown.

Inland cells start dry at the beginning of the representative rising tide. After overland flow crosses its sill, it can gain up to 12 ft of depth per hour on a mapped road and 3 ft per hour on other land, capped by the available local water level. Free water releases at up to 1.2 ft per hour above the outlet and 0.8 ft per hour below it. A basin with a mapped positive escape sill above its floor also follows [Avalon's 12-hour drawdown](https://github.com/hondrospj/Avalon-Borough-floodmapper/commit/ec556ca). The clock starts when the falling tide first drops below that outlet. The stored component is limited by the water that arrived and the depth below the outlet. Half remains after six hours and the stored component reaches zero after twelve. Water supported by the tide can persist longer. A new flood pulse can recharge the basin. The calculation splits time intervals at sill crossings. A short pulse supplies less water than prolonged overtopping. A disconnected cell can retain and release only the water it received. Its depth cannot rise again until another admitted pulse arrives.

The offline model uses Avalon's developed-land head adjustment with Highlands' local thresholds. The reduction rises from zero one foot below minor stage to one foot at minor stage, then falls to 0.25 ft at moderate and zero at major. The reduction scales with the developed fraction of a 45-foot square neighborhood in eighths, which limits artificial jumps at land-use polygon edges. Route connectivity, sills, road speeds, grates and ground elevations retain their original controls. The same admission curve applies as tides recede. Drainage depends on stored depth and outlet elevation. [Avalon reference revision](https://github.com/hondrospj/Avalon-Borough-floodmapper/commit/c6ffe31611ac44b39762411bf868512576c5580b)

**Gauge.** The mapper uses [NOAA Sandy Hook 8531680](https://tidesandcurrents.noaa.gov/stationhome.html?id=8531680) for forecasts, tide predictions and observations. Subtract 2.82 feet from MLLW to obtain NAVD88. [NWS SDHN4](https://api.water.noaa.gov/nwps/v1/gauges/sdhn4) stage thresholds are 6.7, 7.7 and 8.7 feet MLLW. The shared reader retains legacy field names `usgsGaugeId` and `usgsParameterCd` for the NOAA station and `water_level` product. Monthly files contain only that station’s measurements. The November 2012 NOAA outage remains a gap. The legacy pre-2007 historical crests remain separate. Red Bank annual crests are excluded from Sandy Hook replay.

**Forecast.** The Pages build selects NOAA Sandy Hook (8531680) guidance using the statewide V41 release rules and the existing PETSS fallback. It computes each scenario in time order, using up to 25 hours of contiguous prior NOAA Sandy Hook gauge readings when available. A gap of more than 75 minutes before forecast start initializes inland storage dry. The forecast manifest records the initialization actually used. The model follows forecast water levels, tidal surge when available, local travel delays, and slower drainage throughout the issued series. The published forecast spans exactly 84 hours, with 337 quarter-hour times per scenario including both endpoints. Each 15-minute slot has depth and stage images and a matching depth lookup. Hourly and daily-maximum views select the corresponding forecast time. The forecast and its rasters publish together in a single Pages deployment on the existing six-hour schedule and after a standalone forecast refresh. The browser fetches the selected image on demand.

**Past and modeled events.** The mapper rounds the gauge level to the nearest 0.1 ft NAVD88 from −5 to 20 ft, with exact midpoints rounded upward. A rising frame uses six hours of rise at 0.77 ft/hour. A timed crest adds 15 minutes at high water. On ebb the mapper selects the representative drop nearest the fall from the preceding crest, from 0, 0.2, 0.6, 1.2 and 2.4 ft. The offline build follows each recession at 0.75 ft/hour. These rise and fall rates are medians from the Sandy Hook hourly archive. An isolated historical crest uses a separate equilibrium image. Past dates remain approximations. Street arrival and drainage times have yet to be calibrated against timed observations.

Point queries read saved depths from companion PNGs. The fixed group image identifies cells with identical model controls. Three opaque RGB pixels per group store the four scenario depths and the scenario-difference flag for the selected frame. Depths are recorded to 0.001 ft, preserving the wet/dry and greater-than-six-inch thresholds. Parcel coverage and road impacts use the same map and depth rasters. The build verifies that the forecast and historical query grids use identical cell groups.

The source inventories in `tools/highlands_hydraulics/inputs` distinguish reported crests, terrain-based estimates and unresolved reaches. The pipe records distinguish documented valves, direction and unknown condition. Pump discharge, infiltration, rainfall, pipe capacity and travel time are unresolved. The output describes potential tidal inundation and storage. The calculated flood extent and the time a street takes to drain require independent event observations for calibration.

### Uncertainty

Both map modes always shade mapped land solid green when the current tide is at least 0.25 ft above the display cell’s ground elevation and the routed model shows zero depth. For a dry cell at 3.00 ft NAVD88, green first appears at a tide of 3.25 ft NAVD88. The comparison uses the same NAVD88 elevations as the flood model. It ignores the route, barriers and travel time and excludes mapped tidal water. Both display modes and map exports use the same green. Click depths, flooded-road thresholds and parcel flood areas use the routed model. NOAA also distinguishes low-lying terrain from connected inundation in its Sea Level Rise Viewer. [NOAA mapping methods](https://coast.noaa.gov/data/digitalcoast/pdf/slr-inundation-methods.pdf)

### Rebuild and check

The raster catalog builder uses Node.js 22.15 or newer, sharp and pngjs. For the terrain build use Python with NumPy, SciPy, rasterio, GDAL Python bindings, Pillow and a C++17 compiler. Download the six TIFFs listed in `tools/highlands_hydraulics/inputs/lidar_sources.json` using their `downloadUrl` and local `file` names. The build checks each SHA-256 before it uses the source. The clipped NJDEP tidal-water geometry and original display mask are included.

```sh
python3 tools/highlands_hydraulics/build.py --sources /path/to/lidar --work /path/to/build
python3 tools/highlands_hydraulics/validate.py --work /path/to/build
python3 tools/highlands_hydraulics/test_spill.py
node tools/highlands_hydraulics/build_raster_catalog.cjs
node tools/build_north_wildwood_app.mjs
node --test tests/*.test.cjs
python3 tools/highlands_hydraulics/export_review.py --work /path/to/build --output /path/to/review.html
```

The build publishes the [one-foot conditioned DEM](https://hondrospj.github.io/Highlands-Borough-floodmapper/assets/highlands-hydraulics/highlands_conditioned_navd88_ft.tif) and [aligned wall evidence raster](https://hondrospj.github.io/Highlands-Borough-floodmapper/assets/highlands-hydraulics/bulkhead_status_1ft.tif). Both use NJ State Plane US survey feet, EPSG:6527. DEM values are absolute elevations in feet NAVD88, stored to 0.01 foot. Wall codes are 0 for background, 1 for unresolved, 2 for terrain estimates, 3 for a reported nominal crest, 4 for existing survey profiles and 5 for approximate plan elevations. [Survey and registration notes](tools/highlands_hydraulics/inputs/bulkhead-sources.md) The self-contained HTML review uses the topographic and pipe storage controls. The offline raster builder reads the indexed controls and applies the tide-phase adjustments. The accompanying `manifest.json` records input treatment, grid registration, encoding, checksums and affected cells. The `validation.json` report compares land flooding with the old catalog, checks the rising tide at every 0.1-foot step through 20 feet, and evaluates Hurricane Sandy wet locations at two USGS sites.

The astronomical prediction table covers 2006–2027. To rebuild it, download NOAA CO-OPS station 8531680 predictions with `product=predictions`, `interval=hilo`, `datum=MLLW`, `time_zone=gmt`, `units=english` and `format=json` for each calendar year. Pass the downloaded files to `tools/highlands_hydraulics/tide_predictions.py --output assets/highlands-hydraulics/sandy-hook-tides.json`. After a change to terrain, controls or representative phase histories, rebuild the catalog and regenerate the page. The page build includes the catalog content hash in its URL.

## Modern Highlands controls

The desktop cards and mobile control drawer share Forecast/Past, Lower end/Mean/Upper end, Choose date, opacity with percentage, and discrete flood-stage bands. Hourly and 15-Min replay are joined by Daily Max, which selects the highest available water level per New York day and retains its timestamp and hydraulic phase. Past Daily Max shows the selected day; use date arrows to move between days. Partial days use the available readings only. This is a peak-water-level frame, not a per-cell maximum-depth composite.

Satellite imagery is available in the live map and PNG/GIF exports. The Highlands-specific guided tour supports the mobile drawer, keyboard focus, and Escape. Interval help explains sampling and data gaps.

North Wildwood's modeled return-period floods, road/structural impacts, parcel inspection, and 3D controls are not enabled: Highlands has no corresponding configured local datasets in this repository. They require Highlands data and validation before being exposed in the UI.


## Ground Elevation Contours

The interactive 2D map's Layers card has an off-by-default
**Ground Elevation Contours** switch.
Contours use 5-foot intervals, with labeled 25-foot index contours, in feet
NAVD88. They remain in that land datum when the water-level display changes
to MLLW. Turning the layer off removes both lines and labels; the setting is
not persisted.

The optional layer uses the documented one-foot calculation DEM, created by
bounded cubic resampling of the one-meter 2022/2014 bare-earth LiDAR mosaic.
Valid 2022 measurements take priority; 2014 measurements fill gaps. NoData
is masked. Contour geometry uses a 0.1-foot horizontal simplification tolerance
and a one-foot minimum input-line length, with Leaflet line simplification
disabled. The original measurements remain one-meter resolution; resampling
adds calculation detail without establishing one-foot survey accuracy.
These terrain contours are independent of flood connectivity, depth rasters,
forecast inputs, and the flood model's terrain configuration. The asset records
source links and SHA-256 hashes for both the source and resampled DEMs.
The separate 3D view and PNG/GIF export renderer do not include this layer.

To regenerate with numpy, Pillow, and contourpy installed:

```sh
python3 tools/build_highlands_contours.py \
  --dem /path/to/HighlandsBorough_2022_2014_1m_NAVD88ft.tif \
  --manifest /path/to/SourceResamplingManifest.json \
  --calculation-dem /path/to/highlands_1ft.tif
```

## Six-hour source refresh

Both forecast and observed refreshes run at `25 2,8,14,20 * * *` UTC.
They share a serialized update group; the optional hourly forecast trigger is
omitted so it cannot displace a queued six-hour observation update. Source jobs use `contents: write`, commit only
validated generated data, and call the publisher directly after the commit.
The publisher overlays generated data on the currently hosted manifest and
preserves every deployed UI/terrain blob. Hosting rejections fail publication
without undoing or preventing the source-data commit.

`data/refresh_status.json` records actual gauge, datum, upstream cycle or latest
measured observation, and SHA-256 digests of generated inputs. Fresh processing
times cannot substitute for recent measurements. Publication verifies the
served generated bytes against the manifest. UI, thresholds, gauges and
scientific model settings are not changed by this schedule.

## Historical 15-minute water levels

Past replay reads monthly files in `data/gauge-history/`. Each file contains NOAA CO-OPS water levels from Sandy Hook (8531680) in feet NAVD88. The archive stores each measurement as a UTC Unix timestamp in seconds and an integer elevation in hundredths of a foot, grouped by date in America/New_York. The UTC timestamps distinguish the two occurrences of 1 a.m. when daylight saving time ends.

At each quarter hour, the mapper uses the reading at that instant when available. For a time between two readings, it interpolates only if the readings from that gauge are at most 30 minutes apart. Longer gaps remain blank. The mapper can fetch a missing date directly from NOAA. The existing observation workflow caches the last completed month and refreshes the current partial month. To rebuild a particular month from the source, run `python3 tools/archive_gauge_month.py --month YYYY-MM`.
