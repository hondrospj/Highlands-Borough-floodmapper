# Maintaining the flood mapper

The production entry point is `index.html`. Serve the repository over HTTP for local use. In the repository root, run `python3 -m http.server 8080 --bind 127.0.0.1` and load [the mapper](http://127.0.0.1:8080/). The site fetches live data, tiles, geocoding and some model assets. A source checkout does not contain the external services or private deployment credentials.

## Where changes belong

- `assets/fleet/runtime.js` is the shared map application. The other scripts and styles under `assets/fleet` implement the numerical readers, timeline, labels, layers, point and parcel views, and exports. The current entry point also links the pinned user interface in `assets/mapper-ui/releases`. Follow the links in `index.html` when selecting files to change. Earlier snapshots support archived data, historical tests or earlier releases.
- `assets/fleet/site.js` and the town profile hold local inputs. Preserve the site boundary, source gauge, datum offsets, thresholds, assets, archive and routing information. The coastal towns use their published group and ground grids. Highlands uses its own forecast and raster catalog. Some towns have additional replay and observation adapters.
- On sites that have `tools/app/index.template.html`, put shell changes in the template, then run `node tools/build_north_wildwood_app.mjs`. The build preserves local station and model inputs. On other sites edit the entry point directly. Changes to the page structure need to be applied to each relevant shell.
- For a new coastal ground grid, review the model and regenerate `ground-contours.json` with `python3 tools/fleet/build_contours.py` from the mapper root. This optional build requires GDAL and NumPy. Check the contour elevations, source digest, coverage and registration against the matching town before release.

## Updating the shared application

From a mapper root, use Node to verify the working files. The verifier checks the entry point, lazy dependencies, integrity metadata, local scripts, official boundary and grid identity. Run it on each participating checkout.

```sh
node tools/fleet/verify.mjs
node tools/fleet/verify.mjs --compare ../another-mapper ../third-mapper
```

The comparison checks the actual common file bytes and every optional module shared by two or more checkouts. Local site configuration and local ground contours are expected to differ.

1. Review the diff in the source checkout. Run `node tools/fleet/refresh.mjs` to preview updated version URLs, integrity values and release fingerprints. Use `--write` to apply them, then run the tests below.
2. In each target checkout, preview with `node tools/fleet/refresh.mjs --from ../reviewed-mapper`. If the proposed changes are correct, repeat with `--write`. The command checks hashes and updates only known shared modules. It preserves local configurations and rejects a conflicting local edit. To add a dependency or replace a pinned UI release, review the new files, references, licenses and manifest explicitly.
3. Stone Harbor has a separate checkout of the approved atlas template. Review the new index digest before using `--reviewed-index` with the full SHA-256 shown in the preview. A new template revision needs independent review. The staging command `python3 tools/coastal/assemble.py path/to/staged/index.html` verifies both inputs and copies the reviewed assets alongside the staged entry point.
4. Review the final diff. Verify all mapper checkouts together again and test the packaged site. Publish the complete matching asset tree and its entry point together. An index-only upload can leave the browser pointing at missing scripts. Keep the existing data freshness gates in effect.

## Regression checks

Run the following from the repository root. These use Node's built-in modules.

```sh
node tools/fleet/verify.mjs
node tests/test_raster_packing.mjs
node tests/test_property_profiles.mjs
node tools/test_export_3d.mjs
node tools/test_export_timeline.mjs
node tools/test_export_zip.mjs
node tools/test_export_streaming.mjs
node tools/test_export_frame_recovery.mjs
node tools/test_export_recovery.mjs
```

The town-specific regression workflows cover its other readers and data formats. For full published raster comparisons, use an isolated Playwright installation and set `MAPPER_VALIDATE_GRID=1` when running the packing test. `UI_BROWSER=webkit` selects WebKit. `PLAYWRIGHT_MODULE` may identify the installed Playwright module. This test requires network access. The ZIP and image tests should be supplemented by opening real downloads after changes to the map renderer or data providers.

## Expected behavior

- The displayed water level, timestamp, query and painted layer move together. A failed replacement keeps the previous usable frame. A gap in observations or a change of gauge interrupts inferred historical flood phases.
- The map shows coastal watches as a quiet status. Warnings and advisories remain dismissible. A new alert can appear after an earlier one was dismissed. An unavailable alert service has its own state.
- Flood depth at ground level and estimated water relative to a building floor are different quantities. Missing site coverage and missing floor information are reported separately. Missing data must never be displayed as a measured zero.
- The export interval uses elapsed time. A single file can span up to 84 hours, including both endpoints. Longer periods can be split across files. The range available for selection depends on the issued forecast and historical data.
- Forecast exports identify Best Case, Likely or Worst Case on each forecast frame and in the filename. Files with multiple frames use the first and last frame stamps. Timed frames use UTC in filenames and Eastern time on the image. Modeled storms use offsets from peak. An observation in a mixed export has no forecast label.
- Two-dimensional maps can use imagery and local street names without WebGL. Three-dimensional exports require their terrain, style and tile sources. If a required source fails, the dialog should keep the selection for a retry.
