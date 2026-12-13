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
    "The map selects prebuilt images by tide height and phase. Each image uses representative filling and drainage timing. The model assumes travel at 120 feet per minute along mapped at-grade streets and 30 feet per minute across other land. Overland inflow can raise water by up to 12 feet per hour on a street and 3 elsewhere. The grate scenario assumes up to 0.6 feet per hour, limited by the head above the ground. Water drains from the depth that actually arrived, at up to 1.2 feet per hour above the outlet and 0.8 feet per hour below it. Timing is estimated. Peak-only records show the potential extent at the recorded level.";

  function frameKey(level, phase, entry) {
    if (!Number.isFinite(level)) return null;
    const tenths = Math.max(-50, Math.min(200, Math.floor(level * 10 + 0.5 + 1e-9)));
    const peakOnly =
      entry?.isDailyPeakOnly ||
      entry?.isHistoricalCrestOnly ||
      entry?.observationInterval === "crest" ||
      (entry?.isOfficialCrestFrame && !entry?.timeUtc);
    const family = peakOnly
      ? "peak"
      : phase === "filling"
        ? "rising"
        : phase?.startsWith("draining")
          ? "falling"
          : "crest";
    return family + "/" + tenths;
  }

  const originalFactory = createHydraulicCatalogAdapter;
  createHydraulicCatalogAdapter = function (format, palette) {
    if (format !== "highlands-static-v1") return originalFactory(format, palette);
    const shared = originalFactory("phase-v1", palette);
    const bathtubToggle = document.getElementById("bathtubUncertaintyToggle");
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
        catalogPromise = fetchJson(url(manifestPath), { timeoutMs: 15000 })
          .then((data) => {
            if (data.version !== 1 || data.width !== width || data.height !== height)
              throw Error("Highlands raster catalog has the wrong grid.");
            return data;
          })
          .catch((error) => {
            catalogPromise = null;
            throw error;
          });
      return catalogPromise;
    }

    async function readPng(name, w, h) {
      const img = await getDrainageRasterImage(url(base + name));
      if (img?.naturalWidth !== w || img.naturalHeight !== h)
        throw Error("Highlands query image is missing or has the wrong size.");
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      try {
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, w, h).data;
      } finally {
        canvas.width = canvas.height = 0;
      }
    }

    function terrain() {
      if (!terrainPromise)
        terrainPromise = Promise.all([
          readPng("groups.png" + new URL(url(manifestPath)).search, width, height),
          readPng("ground.png" + new URL(url(manifestPath)).search, width, height),
        ])
          .then(([groups, values]) => ({ groups, values, width, height }))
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
    const tables = new Map();
    async function loadTable(key) {
      if (!key) return null;
      const cat = await loadCatalog();
      const record = cat.frames[key];
      if (!record) throw Error("Highlands depth lookup unavailable for this frame.");
      let saved = tables.get(key);
      if (!saved) {
        saved = {};
        tables.set(key, saved);
        saved.ready = readPng("files/" + record.query + ".png", cat.queryWidth, cat.queryHeight)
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
    function groupAt(grid, cell) {
      const i = cell * 4,
        a = grid.groups;
      return (a[i] * 256 + a[i + 1]) * 256 + a[i + 2];
    }
    function resultFor(group, table) {
      if (!group || !table) return null;
      const i = group * 12;
      return {
        model: (table[i] * 256 + table[i + 1]) / 1000,
        surface: (table[i + 2] * 256 + table[i + 4]) / 1000,
        possible: (table[i + 5] * 256 + table[i + 6]) / 1000,
        gateOpen: (table[i + 8] * 256 + table[i + 9]) / 1000,
        uncertain: !!table[i + 10],
      };
    }

    async function overlay(mode, stage, phase, entry, series, isCurrent) {
      const key = frameKey((entry && getStageValue(entry)) ?? stage, phase, entry);
      if (!key) return null;
      const show = bathtubToggle.checked;
      const cat = await loadCatalog();
      const record = cat.frames[key];
      if (!record?.[mode]) throw Error("No published Highlands raster for " + key + ".");
      if (isCurrent && !isCurrent()) return null;
      const stem = base + "files/" + record[mode][Number(show)];
      // Decode a published raster before committing the time, with its original PNG as fallback.
      for (const ext of [".webp", ".png"]) {
        const src = url(stem + ext);
        const img = await getDrainageRasterImage(src);
        if (isCurrent && !isCurrent()) return null;
        if (img?.naturalWidth === width && img.naturalHeight === height)
          return {
            url: src,
            filename: record[mode][Number(show)] + ext,
            modelStageFt: Number(key.split("/")[1]) / 10,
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
      if (!xy) return null;
      const grid = await getDepthQueryGrid();
      const cell = xy.y * width + xy.x,
        i = cell * 4,
        group = groupAt(grid, cell);
      return group ? { cell, group, elevation: (grid.values[i] * 256 + grid.values[i + 1] - 32768) / 10 } : null;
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
        if (result.uncertain) return result;
      }
      return originalPointDepth(latlng, point, options);
    };
    const measure = measureParcelFloodPixels;
    measureParcelFloodPixels = function (footprint, grid, context) {
      const metrics = measure(footprint, grid, context);
      let uncertain = 0;
      if (grid.query)
        for (const [y, spans] of footprint.rows)
          for (const [start, end] of spans) {
            for (let x = start; x < end; x++) {
              const id = groupAt(grid, y * width + x);
              if (id && grid.query[id * 12 + 10]) uncertain++;
            }
          }
      return { ...metrics, uncertain };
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
        "</dd></dl></div>"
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

    function surfaceLegend(root) {
      if (!root) return;
      const stage = root.querySelector(".stage-legend-scale");
      const scale = root.querySelector(".depth-legend-scale, .export-depth-key-scale");
      if ((stage || scale) && !root.querySelector(".highlands-grate-note")) {
        const note = document.createElement("small");
        note.className = "highlands-grate-note";
        note.textContent = "Includes possible storm-grate backup.";
        root.append(note);
      }
      // The shared legend already has the North Wildwood green key by default.
      if (bathtubToggle.checked) return;
      if (stage) {
        stage.querySelector(".stage-legend-uncertainty")?.remove();
        stage.setAttribute("aria-label", "Flood stages from minor through moderate to major");
        stage.style.setProperty("grid-template-columns", "1fr", "important");
      }
      if (!scale) return;
      const labels = scale.querySelector(".depth-legend-labels, .export-depth-key-ends");
      if (labels?.firstElementChild?.textContent === "Uncertain") labels.firstElementChild.remove();
      labels?.classList.remove("export-depth-key-ends-three");
      labels?.style.setProperty("display", "flex", "important");
      labels?.style.setProperty("justify-content", "space-between", "important");
      scale.setAttribute(
        "aria-label",
        "Modeled flood depth from shallow to deep, including possible storm-grate backup",
      );
      const gradient = scale.querySelector(".depth-legend-gradient, .export-depth-key-gradient");
      gradient?.style.setProperty(
        "background",
        "linear-gradient(90deg," +
          DRAINAGE_DEPTH_COLORS.map((rgb) => "rgb(" + rgb.join(",") + ")").join(",") +
          ")",
        "important",
      );
    }
    const renderSharedLegend = renderLegend;
    renderLegend = function (...args) {
      renderSharedLegend(...args);
      surfaceLegend(document.getElementById("legendList"));
    };
    const renderSharedExportLegend = updateExportLegend;
    updateExportLegend = function (...args) {
      renderSharedExportLegend(...args);
      surfaceLegend(document.getElementById("exportLegendDock"));
    };
    surfaceLegend(document.getElementById("legendList"));

    let pendingComparisonRefresh;
    bathtubToggle.addEventListener("change", () => {
      stopPlayback();
      interruptDateWarmup();
      if (dateWarmup) {
        for (const saved of dateWarmup.records.values()) saved.release();
        dateWarmup = null;
      }
      discardNextPlaybackRaster();
      delete document.getElementById("legendList").dataset.renderedLegendKey;
      renderLegend();
      updateExportLegend();
      pendingComparisonRefresh?.disconnect();
      // Let an in-flight date or scenario selection commit before repainting it.
      const refresh = () => {
        if (floodFrameState === "loading") return;
        pendingComparisonRefresh?.disconnect();
        pendingComparisonRefresh = null;
        if (floodFrameState === "ready" && currentFloodLayer) {
          renderHour(getTimelineNavigationIndex()).catch((error) => toast(error.message));
        }
      };
      pendingComparisonRefresh = new MutationObserver(refresh);
      pendingComparisonRefresh.observe(document.body, { attributes: true, attributeFilter: ["data-flood-frame"] });
      refresh();
    });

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
