// Highlands' routed flood frames and point queries use the same municipal terrain grid.
(() => {
  "use strict";
  const MISSING = -32768;
  const UNREACHABLE = 32767;
  const FIELDS = 7;
  const pipeNote = "Green marks locations where the pipe and gate assumptions change flood depth. Select a green location to compare surface flow, possible storm-drain connections, and those same connections with the Jones Creek tide gate stuck open.";
  const baselineNote = "The baseline routes the tide over terrain and bulkheads. Some mapped wall heights are estimated from nearby terrain, and others remain unresolved. Green shows sensitivity to mapped pipes and the Jones Creek gate. Unmapped structures and unknown pump or valve operation can change flooding outside the green areas.";
  const planeNote = "3D places all map colors at the gauge tide level. Green shows uncertain flooding. Select a location for the local depth of ponded water.";
  const drainageNote = "A low area fills only when the tide reaches its entry elevation. On the ebb it can retain water above the tide until it drains to its outlet elevation. The model starts dry, uses up to 25 hours of continuous readings or forecasts in the selected series, and starts over after a gap. Ponding shows potential storage. Pipe capacities, pump schedules, and emptying times are unknown.";

  const HISTORY_HOURS = 25;

  // During any monotone interval, the endpoint produces the same storage as all
  // intermediate heads. On a falling limb its starting crest is retained as well.
  function compactLevels(chronological) {
    const turns = [];
    for (const head of chronological) {
      const n = turns.length;
      if (head === turns[n - 1]) continue;
      if (n > 1 && (turns[n - 1] - turns[n - 2]) * (head - turns[n - 1]) > 0) turns[n - 1] = head;
      else turns.push(head);
    }
    return turns;
  }

  // Each routed threshold pair shares a hydraulic head across its grid cells.
  // Heights and tide levels are expressed in tenths of a foot until presentation.
  function storageHistory(levels) {
    const turns = compactLevels(levels);
    const peak = Math.max(...turns), stage = turns[turns.length - 1], cache = new Map();
    function surface(fill, outlet) {
      if (fill === MISSING || fill === UNREACHABLE || fill > peak) return -Infinity;
      if (stage >= fill && outlet <= fill) return stage;
      const key = (fill + 32768) * 65536 + outlet + 32768;
      if (cache.has(key)) return cache.get(key);
      let water = -Infinity;
      for (const tide of turns) {
        if (tide >= fill && water < tide) water = tide;
        if (tide < water && outlet !== UNREACHABLE && outlet !== MISSING) {
          water = Math.min(water, Math.max(tide, outlet));
        }
      }
      cache.set(key, water);
      return water;
    }
    return {stage, peak, turns, surface};
  }

  function hourlyLimit(row) {
    const minutes = Number(row?.timelineIntervalMinutes);
    if (minutes > 0 && minutes <= 60) return minutes;
    return row?.observationInterval === "15min" ? 15 : 60;
  }

  function missing(row) {
    return !row || row.isDailyPeakOnly || row.isMissingObservedHour || row.isMissingTimelineFrame;
  }

  function eventHistory(entry, series, stage, levelOf, timeOf) {
    if (missing(entry) || !Array.isArray(series) || !series.length) return [stage];
    const time = timeOf(entry);
    if (!Number.isFinite(time)) return [stage];
    let index = series.indexOf(entry);
    if (index < 0) index = series.findIndex(row => timeOf(row) === time && levelOf(row) === stage);
    if (index < 0 || missing(series[index])) return [stage];
    const levels = [stage];
    let later = series[index], laterTime = time;
    for (let i = index - 1; i >= 0; --i) {
      const row = series[i];
      if (missing(row)) break;
      const water = levelOf(row), date = timeOf(row);
      if (!Number.isFinite(water) || !Number.isFinite(date) || time - date > HISTORY_HOURS * 3600000) break;
      const gap = laterTime - date;
      if (gap <= 0 || gap > Math.max(hourlyLimit(row), hourlyLimit(later)) * 60000 + 1000) break;
      if (later.sourceStationId && row.sourceStationId && later.sourceStationId !== row.sourceStationId) break;
      if (later.observationEventId && row.observationEventId && later.observationEventId !== row.observationEventId) break;
      levels.push(water);
      later = row;
      laterTime = date;
    }
    return levels.reverse();
  }

  function evaluate(fields, offset, water) {
    const ground = fields[offset];
    if (ground === MISSING) return null;
    const model = Math.max(0, water.surface(fields[offset + 1], fields[offset + 2]) - ground);
    const possible = Math.max(0, water.surface(fields[offset + 3], fields[offset + 4]) - ground);
    const gateOpen = Math.max(0, water.surface(fields[offset + 5], fields[offset + 6]) - ground);
    return {model: model / 10, possible: possible / 10, gateOpen: gateOpen / 10,
      uncertain: Math.abs(model - possible) > 1e-6 || Math.abs(model - gateOpen) > 1e-6};
  }

  function band(depthFt, thresholds) {
    let i = 0;
    while (i < thresholds.length && depthFt >= thresholds[i] - 1e-8) ++i;
    return i;
  }

  function paint(fields, rgba, water, mode, palette) {
    const {depthColors, depthBreaks, stageColors, thresholds, uncertain} = palette;
    for (let i = 0, p = 0; i < fields.length; i += FIELDS, p += 4) {
      const ground = fields[i];
      if (ground === MISSING) continue;
      const model = Math.max(0, water.surface(fields[i + 1], fields[i + 2]) - ground);
      const possible = Math.max(0, water.surface(fields[i + 3], fields[i + 4]) - ground);
      const gateOpen = Math.max(0, water.surface(fields[i + 5], fields[i + 6]) - ground);
      let color;
      if (Math.abs(model - possible) > 1e-6 || Math.abs(model - gateOpen) > 1e-6) color = uncertain;
      else if (model <= 1e-6) continue;
      else if (mode === "depth") color = depthColors[band(model / 10, depthBreaks)];
      else color = stageColors[band(fields[i + 1] / 10, thresholds)];
      rgba[p] = color[0];
      rgba[p + 1] = color[1];
      rgba[p + 2] = color[2];
      rgba[p + 3] = 225;
    }
  }

  async function decodeGrid(response, count) {
    if (!response.ok) throw new Error("Highlands flood controls are unavailable (HTTP " + response.status + ").");
    let data = await response.arrayBuffer();
    const header = new Uint8Array(data, 0, Math.min(2, data.byteLength));
    // Some hosts already apply Content-Encoding: gzip to the stored .gz file.
    if (header[0] === 0x1f && header[1] === 0x8b) {
      const inflated = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
      data = await new Response(inflated).arrayBuffer();
    }
    if (data.byteLength !== count * FIELDS * 2) throw new Error("Highlands flood-control grid dimensions do not match the map.");
    if (new Uint8Array(new Uint16Array([1]).buffer)[0] === 1) return new Int16Array(data);
    const fields = new Int16Array(count * FIELDS), view = new DataView(data);
    for (let i = 0; i < fields.length; ++i) fields[i] = view.getInt16(i * 2, true);
    return fields;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {storageHistory, eventHistory, evaluate, paint, decodeGrid};
    return;
  }

  const originalFactory = createHydraulicCatalogAdapter;
  createHydraulicCatalogAdapter = function (format, palette) {
    if (format !== "highlands-controls-v1") return originalFactory(format, palette);
    const shared = originalFactory("phase-v1", palette);
    const {width, height} = TOWN_CONFIG.overlays.worldFileRasterSize;
    const colors = {
      depthColors: DRAINAGE_DEPTH_COLORS, depthBreaks: DRAINAGE_DEPTH_BREAKS_FT,
      stageColors: DRAINAGE_STAGE_COLORS,
      thresholds: [TOWN_CONFIG.thresholds.navd88.moderate, TOWN_CONFIG.thresholds.navd88.major],
      uncertain: [99, 212, 113]
    };
    let loading, fields, query;
    function load() {
      if (!loading) {
        loading = fetch(new URL(TOWN_CONFIG.overlays.hydraulicControlsPath, APP_BASE), {cache: "no-cache"})
          .then(response => decodeGrid(response, width * height))
          .then(values => (fields = values))
          .catch(error => { loading = null; throw error; });
      }
      return loading;
    }

    // Use only the values in this scenario's source series. Daily maxima and timeline
    // downsampling are presentation choices and never supply a new antecedent crest.
    function waterLevels(stage, entry, series) {
      const exact = getStageValue(entry) ?? stage;
      if (!Number.isFinite(exact)) return null;
      const levels = eventHistory(entry, series, exact, getStageValue, entryTimeMs);
      return storageHistory(levels.map(level => Math.min(MAX_STAGE, level) * 10));
    }
    const cache = new Map();
    let queue = Promise.resolve();
    async function overlay(mode, stage, phase, entry, series, isCurrent) {
      const water = waterLevels(stage, entry, series);
      if (!water) return null;
      await load();
      if (isCurrent && !isCurrent()) return null;
      const key = mode + "|" + water.turns.join(",");
      if (cache.has(key)) {
        const hit = cache.get(key);
        cache.delete(key);
        cache.set(key, hit);
        return hit;
      }
      const render = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        try {
          const ctx = canvas.getContext("2d");
          const raster = ctx.createImageData(width, height);
          paint(fields, raster.data, water, mode, colors);
          ctx.putImageData(raster, 0, 0);
          const url = await canvasToDrainageObjectUrl(canvas);
          return {url, filename: "Highlands-" + mode + ".png", modelStageFt: water.stage / 10, reachedPeakFt: water.peak / 10};
        } finally {
          canvas.width = canvas.height = 0;
        }
      };
      const result = queue.then(render);
      queue = result.catch(() => {});
      cache.set(key, result);
      while (cache.size > 8) {
        const first = cache.keys().next().value;
        cache.get(first).then(record => retireRasterObjectUrl(record.url), () => {});
        cache.delete(first);
      }
      try { return await result; }
      catch (error) {
        if (cache.get(key) === result) cache.delete(key);
        throw error;
      }
    }

    async function sample(lat, lon) {
      const point = latLngToWorldFilePixel(lat, lon, width, height);
      if (!point) return null;
      await load();
      const offset = (point.y * width + point.x) * FIELDS;
      return fields[offset] === MISSING ? null : {offset, elevation: fields[offset] / 10};
    }

    const frameWaters = new WeakMap();
    function frameDepth(point) {
      const frame = currentFloodLayer?._floodmapperFrame;
      if (!frame || !Number.isInteger(point?.offset) || !fields) return null;
      if (!frameWaters.has(frame)) frameWaters.set(frame, waterLevels(frame.stage, frame.entry, frame.series));
      const water = frameWaters.get(frame);
      return water && evaluate(fields, point.offset, water);
    }

    // The shared road and parcel tools also use the coverage/ground channels of the point grid.
    getDepthQueryGrid = async function () {
      if (!query) {
        await load();
        const values = new Uint8Array(width * height * 4);
        for (let i = 0, p = 0; i < fields.length; i += FIELDS, p += 4) {
          if (fields[i] === MISSING) continue;
          const encoded = fields[i] + 32768;
          values[p] = encoded >> 8;
          values[p + 1] = encoded & 255;
          values[p + 3] = 255;
        }
        query = {values, width, height};
      }
      return query;
    };

    const originalPointDepth = readDisplayedPointDepth;
    readDisplayedPointDepth = function (latlng, point, options) {
      const value = originalPointDepth(latlng, point, options);
      const result = frameDepth(point);
      if (floodFrameState === "ready" && map?.hasLayer(currentFloodLayer) && result?.uncertain) return result;
      return value;
    };
    const originalPopup = buildDepthQueryPopupHtml;
    buildDepthQueryPopupHtml = function (result) {
      if (!result?.uncertain) return originalPopup(result);
      return '<div class="depth-query-popup" role="status"><h3>Uncertain Water Depth</h3>' +
        '<dl><dt>Surface routing</dt><dd>' + formatWaterDepth(result.model) +
        '</dd><dt>With possible pipe flow</dt><dd>' + formatWaterDepth(result.possible) +
        '</dd><dt>With possible pipes and Jones Creek gate stuck open</dt><dd>' + formatWaterDepth(result.gateOpen) + '</dd></dl></div>';
    };

    const measure = measureParcelFloodPixels;
    measureParcelFloodPixels = function (footprint, grid, context) {
      const metrics = measure(footprint, grid, context);
      const frame = currentFloodLayer?._floodmapperFrame;
      if (!frame || !fields) return metrics;
      const water = waterLevels(frame.stage, frame.entry, frame.series);
      let uncertain = 0;
      for (const [y, spans] of footprint.rows) for (const [start, end] of spans) {
        for (let x = start; x < end; ++x) {
          const value = evaluate(fields, (y * width + x) * FIELDS, water);
          if (value?.uncertain) ++uncertain;
        }
      }
      return {...metrics, uncertain};
    };
    const parcelPopup = buildParcelAreaPopup;
    buildParcelAreaPopup = function (feature, metrics, wait) {
      const html = parcelPopup(feature, metrics, wait);
      if (!metrics?.uncertain || !metrics.covered) return html;
      const percentage = (100 * metrics.uncertain / metrics.covered).toFixed(1);
      return html.replace("Flooded Area", "Flooded Area With Agreed Depth")
        .replace("Maximum Flood Depth", "Maximum Depth Outside Uncertain Areas")
        .replace('<button class="house-alert-cta"', '<p>Pipe or gate conditions affect depth on ' + percentage + '% of the modeled parcel area.</p><button class="house-alert-cta"');
    };

    const legend = document.getElementById("legendBody");
    if (legend) {
      const details = document.createElement("details");
      details.className = "highlands-hydraulic-info";
      const summary = document.createElement("summary");
      summary.textContent = "Bulkheads, drains and map limits";
      const info = document.createElement("p");
      info.textContent = baselineNote + " " + planeNote;
      details.append(summary, info);
      const viewNote = document.createElement("p");
      viewNote.className = "highlands-plane-note";
      viewNote.textContent = planeNote;
      const style = document.createElement("style");
      style.textContent = ".highlands-hydraulic-info{font-size:.78rem;line-height:1.3;margin:.3rem 0}.highlands-hydraulic-info summary{cursor:pointer}.highlands-hydraulic-info p,.highlands-plane-note{margin:.35rem 0}.highlands-plane-note{display:none;font-size:.78rem;line-height:1.3}body[data-map-view-mode='3d'] .highlands-plane-note{display:block}";
      document.head.append(style);
      legend.append(details, viewNote);
    }
    const gaugeStatus = formatNsiImpactStatus;
    formatNsiImpactStatus = (properties, stage) => gaugeStatus(properties, stage).replace("Current water is", "The gauge level is");
    const structureKey = document.querySelector("#structuralImpactsKey > span");
    if (structureKey) structureKey.textContent = "Markers compare the gauge level with floor elevations. Close means 6 in below to 1.2 in above the floor.";
    HELP_COPY.layers.body += "<p>Structural markers compare the gauge level with floor elevations. Use Flood Depth for local routing and ponding.</p>";
    HELP_COPY.depthLegend.body = "<p>Blue shows modeled water depth above ground. Darker blue means deeper water.</p><p>" + pipeNote + "</p><p>" + baselineNote + "</p><p>" + drainageNote + "</p>";
    HELP_COPY.stageLegend.body = "<p>Stage colors classify each wet cell by the tide needed to reach it through a connected path. A basin can remain wet below that tide during ebb.</p><p>" + pipeNote + "</p><p>" + baselineNote + "</p>";
    HELP_COPY.overlay.body += "<p>" + drainageNote + "</p><p>" + planeNote + "</p>";
    buildNotes = raw => raw > MAX_STAGE ? "The hydraulic model is limited to " + MAX_STAGE + " ft NAVD88." : "";
    return {...shared, getHydraulicOverlayRecord: overlay, getHydraulicQueryGrid: getDepthQueryGrid, sample,
      getOverlayStage: stage => Number.isFinite(stage) ? Math.min(MAX_STAGE, stage) : null,
      townDepth: point => {
        const result = frameDepth(point);
        return result && !result.uncertain ? result.model : null;
      }
    };
  };
})();
