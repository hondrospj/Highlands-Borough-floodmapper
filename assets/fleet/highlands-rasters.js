// Highlands serves finished flood images and reads precomputed depths for queries.
(() => {
  "use strict";
  const pipeNote =
    "Map colors include possible backup at 114 grates with a mapped route to tidal water. Select a location to compare with surface flow alone. A closed valve can trap runoff. Tide entering through that valve requires leakage or failure. The map assumes pressure can reach connected grates and does not measure valve condition or runoff.";
  const baselineNote =
    "The baseline routes the tide across a one-foot elevation grid that includes documented wall heights at Marine Place, Veterans Park and North Street. The map displays five-foot cells. Some mapped wall heights are estimated from nearby terrain, and others remain unresolved. Unmapped structures and unknown pump or valve operation can change local flood depths.";
  const planeNote =
    "3D places all map colors at the gauge tide level. Select a location for the local depth and any alternative pipe or gate depths.";
  const drainageNote =
    "Forecast images follow each scenario’s tide history through time. Past images use representative rising, crest and falling tides. The falling image depends on the drop from the preceding crest. The model assumes travel at 120 feet per minute along mapped at-grade streets and 30 feet per minute across other land. Overland inflow can raise water by up to 12 feet per hour on a street and 3 elsewhere. The grate scenario assumes up to 0.6 feet per hour, limited by the head above the ground. When the falling tide drops below a basin outlet, trapped water drains over 12 hours. Half of that stored depth remains after six hours. A later tide can refill a basin if it reaches it. Timing is estimated. Peak-only records show the potential extent at the recorded level.";

  let archiveEbbDrops = [];
  function frameKey(level, phase, entry) {
    if (!Number.isFinite(level)) return null;
    if (entry?.highlandsForecastRun) {
      return "forecast/"+entry.highlandsForecastRun+"/"+entry.highlandsScenario+"/"+entryTimeMs(entry)/1000;
    }
    const tenths = Math.max(-50, Math.min(200, Math.floor(level * 10 + 0.5 + 1e-9)));
    const peakOnly =
      entry?.isDailyPeakOnly ||
      entry?.isHistoricalCrestOnly ||
      entry?.observationInterval === "crest" ||
      (entry?.isOfficialCrestFrame && !entry?.timeUtc);
    let family = peakOnly ? "peak" : phase === "filling" ? "rising" : "crest";
    if (!peakOnly && phase?.startsWith("draining") && Number.isFinite(entry?.hydraulicCrestStageFt)) {
      const drop = Math.max(0,entry.hydraulicCrestStageFt - level);
      let closest = 0;
      for (const candidate of archiveEbbDrops) {
        if (Math.abs(candidate-drop) < Math.abs(closest-drop)) closest = candidate;
      }
      if (closest) family = "ebb-" + Math.round(10*closest);
    }
    return family + "/" + tenths;
  }

  const originalFactory = createHydraulicCatalogAdapter;
  createHydraulicCatalogAdapter = function (format, palette) {
    if (format !== "highlands-static-v1") return originalFactory(format, palette);
    const shared = originalFactory("phase-v1", palette);
    const { width, height } = TOWN_CONFIG.overlays.worldFileRasterSize;
    const manifestPath = TOWN_CONFIG.overlays.rasterCatalogPath;
    const base = manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1);
    function url(name) {
      const asset = new URL(name, APP_BASE);
      const cdn = window.SHORELYSAFE_BUNNY_ASSETS;
      const object = cdn?.files?.[decodeURIComponent(asset.pathname.slice(APP_BASE.pathname.length))];
      return object ? cdn.base + object : asset.href;
    }
    let catalogPromise, terrainPromise;
    function loadCatalog() {
      if (!catalogPromise)
        catalogPromise = fetchJson(url(manifestPath), { cache: "force-cache", timeoutMs: 15000 })
          .then((data) => {
            if (data.version !== 2 || !Array.isArray(data.ebbDrops) || data.width !== width || data.height !== height)
              throw Error("Highlands raster catalog has the wrong grid.");
            archiveEbbDrops = data.ebbDrops;
            return data;
          })
          .catch((error) => {
            catalogPromise = null;
            throw error;
          });
      return catalogPromise;
    }

    async function readPng(name, w, h, channels = 0) {
      const img = await getDrainageRasterImage(url(name), w, h, channels !== 0);
      if (img?.naturalWidth !== w || img.naturalHeight !== h)
        throw Error("Highlands query image is missing or has the wrong size.");
      if (channels) return readFloodPlane(img, w, h, channels);
      const table = new Uint8Array(w*h*4);
      readFloodBands(img, w, h, (pixels, y) => table.set(pixels, y*w*4));
      return table;
    }

    function terrain() {
      if (!terrainPromise)
        terrainPromise = Promise.all([
          readPng(base + "groups.png" + new URL(url(manifestPath)).search, width, height, 3),
          readPng(base + "ground.png" + new URL(url(manifestPath)).search, width, height, 2),
        ])
          .then(([groups, values]) => ({ groups, values, width, height, storage:"packed-rows" }))
          .catch((error) => {
            terrainPromise = null;
            throw error;
          });
      return terrainPromise;
    }
    function activeKey() {
      const frame = currentFloodLayer?._floodmapperFrame;
      return frame && frameKey(frame.stage, frame.phase, frame.entry);
    }
    const forecastBase = "./assets/highlands-forecast/";
    async function lookup(key) {
      if (key.startsWith("forecast/")) {
        const [, run, scenario, seconds] = key.split("/");
        const cat = window.highlandsForecastRuns?.get(run);
        return {cat, record: cat?.frames[scenario+"/"+seconds], directory:cat?.forecastBase || forecastBase};
      }
      const cat = await loadCatalog();
      return {cat, record:cat.frames[key], directory:base};
    }
    const tables = new Map();
    async function loadTable(key) {
      if (!key) return null;
      const {cat, record, directory} = await lookup(key);
      if (!record) throw Error("Highlands depth lookup unavailable for this frame.");
      let saved = tables.get(key);
      if (!saved) {
        saved = {};
        tables.set(key, saved);
        saved.ready = readPng(directory + "files/" + record.query + ".png", cat.queryWidth, cat.queryHeight)
          .then((pixels) => (saved.pixels = pixels))
          .catch((error) => {
            if (tables.get(key) === saved) tables.delete(key);
            throw error;
          });
        for (const k of tables.keys()) {
          if (tables.size <= 3) break;
          if (k !== key && k !== activeKey()) tables.delete(k);
        }
      }
      return saved.ready;
    }
    // Each group occupies three RGB pixels. Alpha is always opaque in the query PNG.
    function resultFor(group, table) {
      if (!group || !table) return null;
      const i = group * 12;
      if (!Number.isInteger(group) || i < 0 || i + 10 >= table.length) throw Error("Invalid depth index");
      return {
        model: (table[i] * 256 + table[i + 1]) / 1000,
        surface: (table[i + 2] * 256 + table[i + 4]) / 1000,
        possible: (table[i + 5] * 256 + table[i + 6]) / 1000,
        gateOpen: (table[i + 8] * 256 + table[i + 9]) / 1000,
        uncertain: !!table[i + 10],
      };
    }

    async function overlay(mode, stage, phase, entry, series, isCurrent) {
      if (!entry?.highlandsForecastRun) await loadCatalog();
      const key = frameKey((entry && getStageValue(entry)) ?? stage, phase, entry);
      if (!key) return null;
      const {record,directory} = await lookup(key);
      if (!record?.[mode]) throw Error("No published Highlands raster for " + key + ".");
      if (isCurrent && !isCurrent()) return null;
      const stem = directory + "files/" + record[mode];
      // Decode a published raster before committing the time, with its original PNG as fallback.
      for (const ext of [".webp", ".png"]) {
        const src = url(stem + ext);
        const img = await getDrainageRasterImage(src, width, height);
        if (isCurrent && !isCurrent()) return null;
        if (img?.naturalWidth === width && img.naturalHeight === height)
          return {
            url: img.currentSrc || img.src || src,
            filename: record[mode] + ext,
            image: img,
            modelStageFt: entry?.highlandsForecastRun ? getStageValue(entry) : Number(key.split("/")[1]) / 10,
          };
      }
      throw Error("The Highlands raster for this time could not load.");
    }

    getDepthQueryGrid = async function () {
      const key = activeKey();
      const [grid, query] = await Promise.all([terrain(), loadTable(key)]);
      return { ...grid, query };
    };
    async function sample(lat, lon) {
      const xy = latLngToWorldFilePixel(lat, lon, width, height);
      if (!xy || xy.x < 0 || xy.x >= width || xy.y < 0 || xy.y >= height) return null;
      const grid = await getDepthQueryGrid();
      const cell = xy.y * width + xy.x;
      const group = grid.groups.at(cell);
      return group ? { cell, group, elevation: (grid.values.at(cell) - 32768) / 10 } : null;
    }
    const originalPointDepth = readDisplayedPointDepth;
    readDisplayedPointDepth = function (latlng, point, options) {
      const key = activeKey();
      if (key && point?.group && floodFrameState === "ready" && map?.hasLayer(currentFloodLayer)) {
        const table = tables.get(key)?.pixels;
        if (!table) {
          loadTable(key)
            .then(() => {
              if (activeKey() === key) updatePersistentDepthQueryPopup();
            })
            .catch(() => {});
          return null;
        }
        const result = resultFor(point.group, table);
        return result?.uncertain ? result : result?.model ?? null;
      }
      return originalPointDepth(latlng, point, options);
    };
    window.floodDepthProvider = {
      width, height,
      async chartCell(point, entry, phase, stage) {
        if (!entry?.highlandsForecastRun) await loadCatalog();
        const key = frameKey(stage, phase, entry);
        const {cat, record, directory} = await lookup(key);
        if (!record || !point?.group) throw Error("Unavailable point depth cell");
        if (tables.has(key)) return {value:resultFor(point.group, await loadTable(key))?.model};
        return {url:url(directory + "files/" + record.query + ".png"),
          width:cat.queryWidth, height:cat.queryHeight, index:point.group*3};
      },
      async pointDepth(point, entry, phase, stage) {
        if (!entry?.highlandsForecastRun) await loadCatalog();
        const table = await loadTable(frameKey(stage, phase, entry));
        return resultFor(point?.group, table)?.model ?? null;
      },
      async cellDepthReader(frame) {
        if (!frame.entry?.highlandsForecastRun) await loadCatalog();
        const key = frameKey(frame.stage, frame.phase, frame.entry);
        const [grid, table] = await Promise.all([terrain(), loadTable(key)]);
        return cell => resultFor(grid.groups.at(cell), table);
      },
      async measureParcel(footprint, frame) {
        return measureParcelValues(footprint, width, await window.floodDepthProvider.cellDepthReader(frame));
      }
    };
    const originalPopup = buildDepthQueryPopupHtml;
    buildDepthQueryPopupHtml = function (result) {
      if (!result?.uncertain) return originalPopup(result);
      return (
        '<div class="depth-query-popup" role="status"><h3>Modeled Water Depths</h3>' +
        "<dl><dt>Mapped depth including possible grate backup</dt><dd>" +
        formatWaterDepth(result.model) +
        "</dd><dt>Surface flow alone</dt><dd>" +
        formatWaterDepth(result.surface) +
        "</dd><dt>Directional pipe scenario</dt><dd>" +
        formatWaterDepth(result.possible) +
        "</dd><dt>Directional pipes with Jones Creek gate stuck open</dt><dd>" +
        formatWaterDepth(result.gateOpen) +
        "</dd></dl>" + buildPointDepthActionHtml() + "</div>"
      );
    };

    const parcelPopup = buildParcelAreaPopup;
    buildParcelAreaPopup = function (feature, metrics, wait) {
      const html = parcelPopup(feature, metrics, wait);
      if (!metrics?.uncertain || !metrics.covered) return html;
      const percentage = ((100 * metrics.uncertain) / metrics.covered).toFixed(1);
      return html.replace(
        '<button class="house-alert-cta"',
        "<p>Pipe or gate conditions affect depth on " +
          percentage +
          '% of the modeled parcel area.</p><button class="house-alert-cta"',
      );
    };

    const legend = document.getElementById("legendBody");
    if (legend) {
      const viewNote = document.createElement("p");
      viewNote.className = "highlands-plane-note";
      viewNote.textContent = planeNote;
      const style = document.createElement("style");
      style.textContent =
        ".highlands-plane-note{margin:.35rem 0;display:none;font-size:.78rem;line-height:1.3}body[data-map-view-mode='3d'] .highlands-plane-note{display:block}";
      document.head.append(style);
      legend.append(viewNote);
    }
    const gaugeStatus = formatNsiImpactStatus;
    formatNsiImpactStatus = (properties, stage) =>
      gaugeStatus(properties, stage).replace("Current water is", "The gauge level is");
    const structureKey = document.querySelector("#structuralImpactsKey > span");
    if (structureKey)
      structureKey.textContent =
        "Markers compare the gauge level with floor elevations. Close means 6 in below to 1.2 in above the floor.";
    HELP_COPY.layers.body +=
      "<p>Structural markers compare the gauge level with floor elevations. Use Flood Depth for local routing and ponding.</p>";
    HELP_COPY.depthLegend.body =
      "<p>Blue shows modeled water depth above ground. Darker blue means deeper water.</p><p>" +
      pipeNote +
      "</p><p>" +
      baselineNote +
      "</p><p>" +
      drainageNote +
      "</p><p>" +
      planeNote +
      "</p>";
    const inventoryLink =
      '<p><a href="https://github.com/hondrospj/Highlands-Borough-floodmapper/blob/main/docs/storm-grate-study.md" target="_blank" rel="noopener">View the townwide grate study and inventory map</a></p>';
    const bathtubHelp =
      "<p>Green means uncertain. It appears on land where the selected tide is at least 0.25 ft above the ground and the routed model shows zero depth. This comparison uses elevation alone.</p>";
    HELP_COPY.depthLegend.body += bathtubHelp + inventoryLink;
    HELP_COPY.stageLegend.body =
      "<p>Stage colors classify each wet cell by the tide needed to reach it through a connected path. A basin can remain wet below that tide during ebb.</p><p>" +
      pipeNote +
      "</p><p>" +
      baselineNote +
      "</p><p>" +
      planeNote +
      "</p>";
    HELP_COPY.stageLegend.body += bathtubHelp + inventoryLink;
    HELP_COPY.overlay.body += bathtubHelp + "<p>" + drainageNote + "</p><p>" + planeNote + "</p>";

    buildNotes = (raw) =>
      raw > 20 ? "The highest raster is 20 ft NAVD88." : raw < -5 ? "The lowest raster is −5 ft NAVD88." : "";
    return {
      ...shared,
      getHydraulicOverlayRecord: overlay,
      getHydraulicQueryGrid: getDepthQueryGrid,
      sample,
      getOverlayStage: (stage) => (Number.isFinite(stage) ? Math.min(20, Math.max(-5, stage)) : null),
      townDepth: (point) => resultFor(point?.group, tables.get(activeKey())?.pixels)?.model ?? null,
    };
  };
})();
