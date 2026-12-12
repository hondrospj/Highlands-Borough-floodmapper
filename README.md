# Highlands Borough Floodmapper

Generated from the Avalon template using town-specific gauges, datum offsets, thresholds, overlay roots, and the hard-coded municipal boundary from Towns.shp.

## Tidal filling and drainage

The Highlands mapper computes flood frames from the local elevation, entry and outlet grids in `assets/highlands-hydraulics/`. The terrain combines the 2022 and 2014 one-metre bare-earth surveys, with valid 2022 observations taking priority. The calculation grid uses one-foot spacing in New Jersey State Plane coordinates. Flood depths and controlling crests are in feet NAVD88. Interpolation preserves the original survey resolution. The earlier static phase catalog remains available for comparisons.

Water enters at the edge of the buffered calculation domain through the interior of named tidal waterbodies. A four-neighbour search finds the lowest available route over the conditioned terrain. Wall endpoints, openings and documented damage can provide alternate routes. The separate conditioned GeoTIFF records surface barriers. Depth above ground uses the bare-earth grid. For each five-foot display and depth-query pixel the mapper retains a single one-foot sample with the lowest surface entry threshold, breaking ties by lowest ground.

The mapper compares three sets of pathways.

- **Surface flow** uses topography and supported bulkhead or seawall crests.
- **Possible storm-drain flow** includes traced subsurface paths under conditional gravity flow. Mapped check valves allow outward release in this scenario. Reverse flow is tested on routes whose control status remains unknown.
- **Jones Creek gate open** also tests reverse flow through the existing Jones Creek control. Borough records document past sticking during storms.

Highlands uses Avalon's tide-phase rules with the Sea Bright thresholds and the Highlands developed-land mask. During filling and slack water, developed cells use a quadratic local water-level reduction. The reduction is 1 ft at minor flooding (3.07 ft NAVD88), 0.25 ft at moderate (4.07 ft) and zero at major (5.07 ft). It is zero below minor flooding. The unadjusted tide still has to reach the local entry sill. Over the first 30 minutes of the ebb, partial release reduces the admission adjustment in two steps. Fully admitted early-ebb cells use the actual water level for depth.

On the ebb, a confirmed preceding crest starts a smooth drainage adjustment. It builds toward a maximum of 0.75 ft after a moderate crest or 1.50 ft after a major crest at six hours, then drops to zero at eight hours. As in Avalon, the same clock continues into the next rise while the current water level and the qualifying crest both exceed the predicted tide. The issued forecast tide takes precedence over an explicit surge value. For historical local gauge readings the model requires a 0.5-foot residual against Sea Bright NOAA station 8531804, interpolating its bracketing high and low predictions with a half-cosine. Missing prediction coverage disables this timed addition. [Avalon reference revision](https://github.com/hondrospj/Avalon-Borough-floodmapper/commit/c6ffe31611ac44b39762411bf868512576c5580b) · [NOAA Sea Bright predictions](https://tidesandcurrents.noaa.gov/noaatidepredictions.html?id=8531804) It applies only where the local route was reached and is capped by the local head at that crest. Ordinary tidal water in a depression is bounded by the routed outlet head and the lowest tide since the path last admitted water. Only the timed surge adjustment can raise the modeled head above the current tide. Where the entry is closed, this adjustment also respects water already released through the modeled outlet. A sub-sill tidal rebound alone cannot refill a depression.

The calculation begins dry with up to 25 hours of continuous data. Where available, the observed calculation uses native Sea Bright measurements between timeline frames. It resets at gaps or station changes, and daily maximum frames use the selected crest alone. Map, export and point queries use the same adjusted depths. Flood Depth and Flood Stages map the surface-routing scenario. Selecting a location, including an unshaded cell, shows all three depths wherever the possible pipe or open-gate scenarios differ. The timing and developed-land reductions are transferred assumptions without Highlands drawdown calibration.

The source inventories in `tools/highlands_hydraulics/inputs` distinguish reported crests, terrain-based estimates and unresolved reaches. The pipe records distinguish documented valves, direction and unknown condition. Pump discharge, infiltration, rainfall, pipe capacity and travel time are unresolved. The output describes potential tidal inundation and storage. The calculated flood extent and the time a street takes to drain require independent event observations for calibration.

### Rebuild and check

Use Python with NumPy, SciPy, rasterio, GDAL Python bindings, Pillow and a C++17 compiler. Download the six TIFFs listed in `tools/highlands_hydraulics/inputs/lidar_sources.json` using their `downloadUrl` and local `file` names. The build checks each SHA-256 before it uses the source. The clipped NJDEP tidal-water geometry and original display mask are included.

```sh
python3 tools/highlands_hydraulics/build.py --sources /path/to/lidar --work /path/to/build
python3 tools/highlands_hydraulics/validate.py --work /path/to/build
python3 tools/highlands_hydraulics/test_spill.py
node --test tests/highlands-hydraulics.test.cjs
python3 tools/highlands_hydraulics/export_review.py --work /path/to/build --output /path/to/review.html
```

The build publishes the [one-foot conditioned DEM](https://hondrospj.github.io/Highlands-Borough-floodmapper/assets/highlands-hydraulics/highlands_conditioned_navd88_ft.tif) and [aligned wall evidence raster](https://hondrospj.github.io/Highlands-Borough-floodmapper/assets/highlands-hydraulics/bulkhead_status_1ft.tif). Both use NJ State Plane US survey feet, EPSG:6527. DEM values are absolute elevations in feet NAVD88, stored to 0.01 foot. Wall codes are 0 for background, 1 for unresolved, 2 for terrain estimates, 3 for a reported nominal crest, 4 for existing survey profiles and 5 for approximate plan elevations. [Survey and registration notes](tools/highlands_hydraulics/inputs/bulkhead-sources.md) The self-contained HTML review uses the topographic and pipe storage controls. The live mapper reads the lossless indexed `controls.index.gz` from its assets directory and applies the tide-phase adjustments. The accompanying `manifest.json` records input treatment, grid registration, encoding, checksums and affected cells. The `validation.json` report compares land flooding with the old catalog, checks the rising tide at every 0.1-foot step through 20 feet, and evaluates Hurricane Sandy wet locations at two USGS sites.

The astronomical prediction table covers 2006–2027. To rebuild it, download NOAA CO-OPS station 8531804 predictions with `product=predictions`, `interval=hilo`, `datum=MLLW`, `time_zone=gmt`, `units=english` and `format=json` for each calendar year. Pass the downloaded files to `tools/highlands_hydraulics/tide_predictions.py --output assets/highlands-hydraulics/sea-bright-tides.json`. After rebuilding the model or table, update the content hashes in `tools/app/town-profile.json` and regenerate the page with `node tools/build_north_wildwood_app.mjs`.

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

Past replay reads monthly files in `data/gauge-history/`. Each file contains USGS tidal elevations for the configured station and parameter 72279 in feet NAVD88. The archive stores each measurement as a UTC Unix timestamp in seconds and an integer elevation in hundredths of a foot, grouped by date in America/New_York. The UTC timestamps distinguish the two occurrences of 1 a.m. when daylight saving time ends.

At each quarter hour, the mapper uses the reading at that instant when available. For a time between two readings, it interpolates only if the readings from that gauge are at most 30 minutes apart. Longer gaps remain blank. The mapper can fetch a missing date directly from USGS. The existing observation workflow caches the last completed month. To rebuild a particular month from the source, run `python3 tools/archive_gauge_month.py --month YYYY-MM`.
