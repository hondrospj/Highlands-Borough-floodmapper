// Additional layers use the selected export frame and its own projection.
// The capture never moves the interactive map or repaints its live impacts.
(() => {
  "use strict";
  const on = id => document.getElementById(id)?.classList.contains("on") || false;
  const active = () => on("contoursToggle") || on("roadImpactsToggle") ||
    on("nsiStructuresToggle") || on("webcamsToggle");
  const lineWidths = [["#ffffff", .78, 3.5, 2.4], ["#765025", .92, 1.7, .85]];
  const roadSource = "nw-road-impacts-source";
  const contourSource = "highlands-contours-source";
  const halo = "highlands-contours-halo", strokes = "highlands-contours-lines";
  const roadHalo = "nw-road-impacts-halo", roads = "nw-road-impacts";

  async function optionalLayers(perspective) {
    const contours = on("contoursToggle");
    const structures = on("nsiStructuresToggle");
    const cameras = on("webcamsToggle")
      ? JSON.parse(document.getElementById("shorelysafeWebcamConfig")?.textContent || "{}").cameras || [] : [];
    const [lines] = await awaitRasterRequest(Promise.all([
      contours ? window.HIGHLANDS_CONTOURS?.getExportData?.() : null,
      structures ? ensureNsiStructureAssets() : null,
      perspective && on("parcelsToggle") ? ensureParcelAssets() : null
    ]));
    throwIfExportCancelled();
    if (contours && !lines?.data?.features?.length) throw new Error("Elevation contours could not load for export.");
    if (structures && !nsiStructureFeatures.length) throw new Error("Structural impacts could not load for export.");
    return { lines, structures, cameras, roadImpacts: on("roadImpactsToggle") };
  }

  async function roadSections(item, image, layer) {
    const api = window.SHORELYSAFE_ROAD_IMPACTS || window.NORTH_WILDWOOD_ROAD_IMPACTS;
    if (!api?.getExportData) throw new Error("The road-impacts renderer could not load.");
    // The private MapLibre scene and fast GIF compositor use a decoded raster,
    // not a Leaflet layer. Recover the geometry of that exact raster only.
    if (!layer || layer.getElement?.() !== image) {
      const physics = currentOverlayMode === "depth" && getPhysicsAssetForEntry(item.entry);
      const extent = physics && getActivePhysicsManifest()?.boundsWgs84;
      const bounds = Array.isArray(extent) && extent.length === 2
        ? L.latLngBounds(extent[0], extent[1]) : floodLatLngBounds;
      layer = { getBounds: () => bounds, _worldFileAffine: !physics && Boolean(getConfiguredWorldFileCornersLatLng()) };
    }
    const result = await awaitRasterRequest(api.getExportData(item, image, layer));
    throwIfExportCancelled();
    if (!Array.isArray(result?.features)) throw new Error("Road impacts could not be resolved for this time.");
    return result;
  }

  function clip(ctx, rect, fn) {
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.width, rect.height);
      ctx.clip();
      ctx.lineCap = ctx.lineJoin = "round";
      fn();
    } finally { ctx.restore(); }
  }

  function pathFor(lines, project) {
    const path = new Path2D();
    for (const line of lines) {
      let first = true;
      for (const position of line.geometry.coordinates) {
        const p = project(position);
        if (first) path.moveTo(p.x, p.y);
        else path.lineTo(p.x, p.y);
        first = false;
      }
    }
    return path;
  }

  function outline(ctx, path, color, alpha, width) {
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width;
    ctx.stroke(path);
    ctx.globalAlpha = 1;
  }

  // Index labels use the same elevation, proximity and collision tests as the
  // on-screen contour layer. Their positions depend on the exported extent.
  function labels(ctx, features, project, rect, unit, zoom) {
    const middle = L.point(rect.width / 2, rect.height / 2);
    const placed = [];
    const counts = new Map();
    const fits = p => p && p.x > 30 * unit && p.x < rect.width - 30 * unit &&
      p.y > 16 * unit && p.y < rect.height - 16 * unit;
    if (zoom >= 12 && features.lines) {
      for (const { elevationFt, points } of features.lines.indexLines) {
        if (counts.get(elevationFt) >= 2) continue;
        let best, distance = Infinity;
        const stride = Math.max(1, Math.floor(points.length / 30));
        for (let i = 0; i < points.length; i += stride) {
          const p = project([points[i][1], points[i][0]]);
          if (!fits(p) || placed.some(q => Math.abs(q.x - p.x) < 88 * unit && Math.abs(q.y - p.y) < 30 * unit)) continue;
          const d = middle.distanceTo(p);
          if (d < distance) { distance = d; best = p; }
        }
        if (!best) continue;
        placed.push(best);
        counts.set(elevationFt, (counts.get(elevationFt) || 0) + 1);
        ctx.save();
        ctx.translate(best.x, best.y);
        ctx.scale(unit, unit);
        ctx.font = '700 14px Inter, system-ui, sans-serif';
        const caption = elevationFt + " ft";
        const w = ctx.measureText(caption).width + 12;
        ctx.beginPath();
        ctx.roundRect(-w / 2, -11, w, 22, 4);
        ctx.fillStyle = "rgba(255,255,255,.94)";
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(99,66,30,.38)";
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#63421e";
        ctx.fillText(caption, 0, 0);
        ctx.restore();
        if (placed.length >= 24) break;
      }
    }
    // Camera locations belong on the map. Feeds and popovers never enter
    // the canvas, so external video cannot taint or block a download.
    for (const camera of features.cameras) {
      if (!Number.isFinite(camera.lng) || !Number.isFinite(camera.lat)) continue;
      const p = project([camera.lng, camera.lat]);
      if (!p || p.x < 0 || p.x > rect.width || p.y < 0 || p.y > rect.height) continue;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(unit, unit);
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, Math.PI * 2);
      ctx.fillStyle = "#174eac";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath(); ctx.roundRect(-10, -10, 20, 15, 4); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, -2.5, 4.25, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, 5); ctx.lineTo(0, 10); ctx.moveTo(-5, 10); ctx.lineTo(5, 10); ctx.stroke();
      ctx.restore();
    }
  }

  let lastContours;
  async function prepareFlat(item, image, layer) {
    if (!active()) return null;
    const extras = await optionalLayers(false);
    const floodRoads = extras.roadImpacts ? await roadSections(item, image, layer) : null;
    const map = exportMap, size = map.getSize(), zoom = map.getZoom();
    const rect = { x: 0, y: 0, width: size.x, height: size.y };
    const unit = Math.max(.55, Math.min(size.x, size.y) / 900);
    const project = point => map.latLngToContainerPoint([point[1], point[0]]);
    const stage = getStageValue(item.entry);
    let contours;
    if (extras.lines) {
      const key = [map.getBounds().toBBoxString(), zoom, size.x, size.y].join("/");
      if (!lastContours || lastContours.key !== key || lastContours.data !== extras.lines.data) {
        const data = extras.lines.data;
        lastContours = { key, data, paths: [true, false].map(index =>
          pathFor(data.features.filter(f => f.properties.isIndex === index), project)) };
      }
      contours = lastContours.paths;
    }
    const flooded = floodRoads?.features.length ? pathFor(floodRoads.features, project) : null;
    return ctx => clip(ctx, rect, () => {
      if (contours) {
        for (const [color, alpha, major, minor] of lineWidths) {
          outline(ctx, contours[0], color, alpha, major * unit);
          outline(ctx, contours[1], color, alpha, minor * unit);
        }
      }
      if (extras.structures) {
        for (const feature of nsiStructureFeatures) {
          const p = project(feature.geometry.coordinates);
          if (p.x < -12 || p.x > size.x + 12 || p.y < -12 || p.y > size.y + 12) continue;
          const s = getNsiStructureImpactStyle(feature.properties, stage);
          ctx.beginPath(); ctx.arc(p.x, p.y, s.radius * unit, 0, 2 * Math.PI);
          ctx.fillStyle = s.fillColor; ctx.globalAlpha = s.fillOpacity; ctx.fill();
          ctx.strokeStyle = s.color; ctx.globalAlpha = s.opacity; ctx.lineWidth = s.weight * unit; ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      if (flooded) {
        outline(ctx, flooded, "#ffffff", .9, 6 * unit);
        outline(ctx, flooded, "#ef4444", 1, 4 * unit);
      }
      labels(ctx, extras, project, rect, unit, zoom);
    });
  }

  function sceneLayers(style, extras, add) {
    // A live style can contain contours, but never a frame-independent
    // copy of the road highlights or HTML elevation labels.
    const sources = style.sources;
    delete sources[contourSource];
    style.layers = style.layers.filter(entry => entry.source !== contourSource);
    const layer = (id, source, color, opacity, width) => add({
      id, source, type: "line", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": color, "line-opacity": opacity, "line-width": width }
    });
    if (extras.lines) {
      sources[contourSource] = { type: "geojson", data: extras.lines.data };
      lineWidths.forEach(([color, opacity, major, minor], i) =>
        layer(i ? strokes : halo, contourSource, color, opacity, ["case", ["get", "isIndex"], major, minor]));
    }
    if (extras.roadImpacts) {
      sources[roadSource] = { type: "geojson", data: { type: "FeatureCollection", features: [] } };
      for (const [id, color, w] of [[roadHalo, "#ffffff", 6], [roads, "#ef4444", 4]]) {
        layer(id, roadSource, color, 1, ["interpolate", ["linear"], ["zoom"], 11, w / 3, 16, w, 20, w + 3]);
      }
    }
  }

  function placeAboveWater(scene) {
    const before = scene.getLayer("nw-boundary-mask") ? "nw-boundary-mask" : undefined;
    for (const id of [halo, strokes, "nw-nsi-points", roadHalo, roads]) {
      if (scene.getLayer(id)) scene.moveLayer(id, before);
    }
  }

  function sceneLabels(scene, extras, ctx, rect) {
    if (!extras.lines && !extras.cameras.length) return;
    const canvas = scene.getCanvas();
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const factor = Math.max(rect.width / w, rect.height / h);
    const project = coordinate => {
      const p = scene.project(coordinate);
      return L.point((p.x - w / 2) * factor + rect.width / 2, (p.y - h / 2) * factor + rect.height / 2);
    };
    const unit = Math.max(.55, Math.min(rect.width, rect.height) / 900);
    clip(ctx, rect, () => labels(ctx, extras, project, rect, unit, scene.getZoom()));
  }

  function note() {
    return (on("contoursToggle") ? " · Contours: ft NAVD88" : "") +
      (on("roadImpactsToggle") ? " · Red roads: ≥6 in" : "") +
      (on("nsiStructuresToggle") ? " · Structures: USACE NSI" : "");
  }

  window.FLOODMAPPER_EXPORT_LAYERS = Object.freeze({
    active, prepareFlat, optionalLayers, roadSections, sceneLayers, placeAboveWater, sceneLabels, note
  });
})();

;
// The offscreen Leaflet map is already a stack of canvases
// and images. Copy those pixels, including the flood image's world-file
// transform, without cloning the page, decoding its tiles or re-laying it out.
(() => {
  "use strict";
  const fallback = captureExportCanvas;
  const originalEncoder = createStreamingGifEncoder;

  function paintPane(ctx, pane, origin, projected) {
    for (const el of pane.querySelectorAll("canvas, img, svg, video")) {
      let opacity = 1;
      for (let p = el; p && p !== pane.parentElement; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.display === "none" || s.visibility !== "visible") { opacity = 0; break; }
        if (s.filter !== "none" || s.mixBlendMode !== "normal" || s.clipPath !== "none") return false;
        opacity *= Number(s.opacity);
      }
      if (!opacity) continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom < origin.top || rect.top > origin.bottom ||
          rect.right < origin.left || rect.left > origin.right) continue;
      if (!(el instanceof HTMLCanvasElement || el instanceof HTMLImageElement && el.complete && el.naturalWidth)) return false;
      const source = projected && el === projected.projection.getElement()
        ? projected.image : el;
      const css = getComputedStyle(el);
      const m = css.transform === "none" ? null : new DOMMatrixReadOnly(css.transform);
      if (m && !m.is2D) return false;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.imageSmoothingEnabled = css.imageRendering !== "pixelated";
      const x = rect.left - origin.left, y = rect.top - origin.top;
      if (m && (m.b || m.c || m.a < 0 || m.d < 0)) {
        // The bounding rectangle includes the transform origin and any pan
        // offsets on ancestors. Recover the transformed top-left corner.
        const w = parseFloat(css.width), h = parseFloat(css.height);
        if (Math.abs(Math.abs(m.a*w) + Math.abs(m.c*h) - rect.width) > 0.1 ||
            Math.abs(Math.abs(m.b*w) + Math.abs(m.d*h) - rect.height) > 0.1) return false;
        ctx.transform(m.a, m.b, m.c, m.d,
          x - Math.min(0,m.a*w) - Math.min(0,m.c*h),
          y - Math.min(0,m.b*w) - Math.min(0,m.d*h));
        ctx.drawImage(source, 0, 0, w, h);
      } else {
        ctx.drawImage(source, x, y, rect.width, rect.height);
      }
      ctx.restore();
    }
    return true;
  }

  function copyLeaflet(options) {
    const mapEl = exportMap.getContainer();
    const stage = document.getElementById("exportStageFrame");
    const mapRect = mapEl.getBoundingClientRect();
    const frame = stage.getBoundingClientRect();
    const panes = Array.from(exportMap.getPane("mapPane").children)
      .filter(pane => pane.children.length && !options.ignoreElements?.(pane))
      .sort((a, b) => Number(getComputedStyle(a).zIndex) - Number(getComputedStyle(b).zIndex));
    // The raster fallback and satellite layers use nested tile zoom levels
    // with their own stacking and clipping. Let the DOM path handle those.
    if (!mapRect.width || !mapRect.height || !panes.includes(exportMap.getPane("basemapColorPane")) ||
        !mapEl.querySelector(".leaflet-basemapColor-pane canvas") ||
        mapEl.querySelector(".leaflet-tile, .leaflet-marker-icon, svg, .leaflet-tooltip")) return null;
    const projection = exportFloodLayer?._worldFileAffine && exportFloodLayer._map === exportMap &&
      mapEl.contains(exportFloodLayer.getElement()) ? exportFloodLayer : null;
    if (options.projected && options.projected.projection !== projection) return null;
    const canvas = document.createElement("canvas");
    const scale = options.scale || 1;
    canvas.width = Math.round(frame.width * scale);
    canvas.height = Math.round(frame.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    let ok = false;
    try {
      ctx.save();
      ctx.scale(scale, scale);
      ctx.translate(mapRect.left - frame.left, mapRect.top - frame.top);
      ctx.beginPath();
      ctx.rect(0, 0, mapRect.width, mapRect.height);
      ctx.clip();
      ctx.fillStyle = getComputedStyle(mapEl).backgroundColor;
      ctx.fillRect(0, 0, mapRect.width, mapRect.height);
      let drawLayers = options.drawLayers;
      for (const pane of panes) {
        if (drawLayers && pane === exportMap.getPane("roadsPane")) {
          drawLayers(ctx);
          drawLayers = null;
        }
        if (!paintPane(ctx, pane, mapRect, options.projected)) return null;
      }
      drawLayers?.(ctx);
      ctx.restore();
      ok = true;
      if (projection && !options.omitRoadLabels) canvas._exportProjection = true;
      return canvas;
    } finally {
      if (!ok) canvas.width = canvas.height = 1;
    }
  }

  captureExportCanvas = async function (options = {}) {
    const fallbackCapture = async () => {
      const bitmap = await fallback(options);
      if (options.drawLayers) {
        const ctx = bitmap.getContext("2d");
        ctx.save();
        try { ctx.resetTransform(); options.drawLayers(ctx); }
        finally { ctx.restore(); }
      }
      return bitmap;
    };
    if (!exportMap || typeof DOMMatrixReadOnly !== "function") return options.projected ? null : fallbackCapture();
    if (!options.projected) {
      if (!options.preparedRoadLabels) await waitForExportRoadLabelsReady();
      await waitForExportChromeReady();
    }
    throwIfExportCancelled();
    try {
      const canvas = copyLeaflet({
        drawLayers: options.drawLayers,
        projected: options.projected,
        omitRoadLabels: options.omitRoadLabels,
        scale: Math.min(options.scale || 1, getExportCaptureScale()),
        ignoreElements: pane => options.omitRoadLabels && pane === exportMap.getPane("roadsPane")
      });
      if (canvas) return canvas;
    } catch (error) {
      if (isExportCancelledError(error)) throw error;
      console.warn("Using the standard map capture for this layout.", error);
    }
    // The map element still owns the first image. Never use a DOM capture
    // until the caller has mounted the image for this particular frame.
    if (options.projected) return null;
    options = { ...options, preparedRoadLabels: true };
    return fallbackCapture();
  };

  // Only the discarded color-training pass is sampled. All encoded frames
  // keep their original resolution, worker, delay and shared color table.
  createStreamingGifEncoder = function (options, count) {
    const ratio = 640 / Math.max(options.width, options.height);
    if (options.globalPalette !== true || count !== 1 || ratio >= 1) return originalEncoder(options, count);
    const width = Math.round(options.width * ratio), height = Math.round(options.height * ratio);
    const encoder = originalEncoder({...options, width, height}, count);
    const train = encoder.addFrame;
    encoder.addFrame = async (canvas, settings) => {
      const sample = document.createElement("canvas");
      sample.width = width;
      sample.height = height;
      try {
        const ctx = sample.getContext("2d", {willReadFrequently:true});
        // Sample actual pixels to keep thin lines and the exact key colors.
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(canvas, 0, 0, width, height);
        return await train(sample, settings);
      } finally { sample.width = sample.height = 1; }
    };
    return encoder;
  };
})();
;
// Use the same native-canvas key for stills, the first palette sample, GIFs
// and previews. Keep all drawing below the map's original geographic bounds.
(() => {
  "use strict";
  const ink = "#101826", white = "#f5f9ff", muted = "#cedbed";
  let font;
  const byId = id => document.getElementById(id);
  const oldLabel = updateExportTimestampLabel;
  const flatCapture = captureExportCanvas;
  const flatPrepare = prepareExportFrame;
  const layers = window.FLOODMAPPER_EXPORT_LAYERS;
  let flatEntry, flatItem, wordmark;
  prepareExportFrame = async function (item, ...args) {
    await flatPrepare(item, ...args);
    flatItem = item;
  };

  // The supplied mark has two inks on white. Recover coverage from
  // the flat background once, then reverse the lettering for the navy band.
  function logo() {
    if (wordmark) return wordmark;
    const img = byId("exportPartnerLogo");
    if (!img?.naturalWidth) return null;
    const mark = document.createElement("canvas");
    mark.width = img.naturalWidth;
    mark.height = img.naturalHeight;
    // Reading a GPU-backed canvas would stall behind the entire map draw.
    // Convert the logo on the CPU just once, even for a long animation.
    const ctx = mark.getContext("2d", {willReadFrequently: true});
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, mark.width, mark.height);
    const rgba = pixels.data;
    let x0 = mark.width, y0 = mark.height, x1 = 0, y1 = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i], g = rgba[i+1];
      const accent = g - r > 16;
      const a = rgba[i+3] / 255 * Math.max(0, Math.min(1, (247 - r) / (accent ? 173 : 200)));
      rgba[i] = accent ? 115 : 248;
      rgba[i+1] = accent ? 210 : 251;
      rgba[i+2] = 255;
      rgba[i+3] = Math.round(255 * a);
      if (a < 0.4) continue;
      const x = (i / 4) % mark.width, y = Math.floor(i / 4 / mark.width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    if (x1 <= x0 || y1 <= y0) return null;
    ctx.putImageData(pixels, 0, 0);
    wordmark = { mark, x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    return wordmark;
  }

  // Measure in the selected face. Reduce font size uniformly for long
  // historical labels, never distort the glyphs with fillText's maxWidth.
  function text(ctx, value, x, y, max, size, weight, color, align = "left") {
    ctx.font = weight + " " + size + "px " + font;
    const width = ctx.measureText(value).width;
    if (width > max) ctx.font = weight + " " + (size * max / width) + "px " + font;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  }

  function timeLabel(entry) {
    if ((entry?.isDailyPeakOnly && entry.peakTimeKnown !== true) || entry?.returnIntervalYears) {
      return getExportFrameDateTimeText(entry);
    }
    if (entry?.topTideDateOnly) return formatTopTideDateLabelFromEntry(entry);
    const parts = getNyParts(typeof getTimelineDisplayDate === "function" ? getTimelineDisplayDate(entry) : getEntryESTDate(entry));
    if (!parts) return getExportFrameDateTimeText(entry);
    const month = MONTH_NAMES[Number(parts.month) - 1].slice(0, 3);
    const date = month + " " + Number(parts.day) + ", " + parts.year;
    const time = parts.hour + ":" + parts.minute + " " + parts.dayPeriod + " " + (parts.timeZoneName || "ET");
    const scenario = entry.exportForecastLabel ? "  ·  " + entry.exportForecastLabel + " Forecast" : "";
    return date + "   ·   " + time + (entry.isDailyMaximum ? "   ·   Daily Max" : "") + scenario;
  }

  function legend(ctx, x, y, w, h, inline) {
    const depth = currentOverlayMode === "depth";
    const uncertain = !depth || !physicsForecastApplies();
    const title = depth ? "Flood Depth" : "Flood Stage";
    const label = inline ? 15 : Math.min(14, h * 0.234);
    const heading = inline ? 17.5 : Math.min(15.5, h * 0.27);
    const band = inline ? 12 : Math.min(13, h * 0.20);
    const titleY = inline ? y : y - h * 0.282;
    text(ctx, title, x, titleY, inline ? 100 : w * 0.49, heading, 750, white);
    if (uncertain) {
      const start = inline ? x + 113 : x + w * 0.55;
      const side = label * 0.85;
      ctx.fillStyle = "#63d471";
      ctx.fillRect(start, titleY - side / 2, side, side);
      text(ctx, "Uncertain", start + side + 5, titleY, inline ? 76 : w * 0.45 - side - 5, label, 600, white);
    }
    if (inline) { x += 218; w -= 218; }
    const barY = inline ? y : y + h * 0.035;
    const labelsY = inline ? y : y + h * 0.305;
    if (depth) {
      text(ctx, "Shallow", x, labelsY, 66, label, 600, white);
      text(ctx, "Deep", x + w, labelsY, 55, label, 600, white, "right");
      if (inline) { x += 69; w -= 119; }
      // Only the continuous depth scale uses a gradient. Match the map key.
      const ramp = ctx.createLinearGradient(x, 0, x + w, 0);
      const stops = uncertain
        ? [[0,"#18c8ff"], [16/82,"#00a6f2"], [32/82,"#1479df"], [49/82,"#1852bd"], [65/82,"#132f7d"], [1,"#041536"]]
        : [[0,"#7df9ff"], [.22,"#38d3ff"], [.43,"#168ceb"], [.62,"#1853c6"], [.8,"#132f84"], [1,"#050e33"]];
      for (const [offset, color] of stops) ramp.addColorStop(offset, color);
      ctx.beginPath();
      ctx.roundRect(x, barY - band / 2, w, band, band / 2);
      ctx.fillStyle = ramp;
      ctx.fill();
      ctx.strokeStyle = "#8b9fb6";
      ctx.lineWidth = .8;
      ctx.stroke();
    } else {
      const names = ["Minor", "Moderate", "Major"];
      const colors = ["#f4a742", "#e74c3c", "#7d3c98"];
      for (let i = 0; i < 3; i++) {
        const start = x + w / 3 * i;
        ctx.fillStyle = colors[i];
        ctx.fillRect(start, barY - band / 2, inline ? band : w / 3 - 2, band);
        text(ctx, names[i], start + (inline ? band + 6 : w / 6 - 1), labelsY,
          w / 3 - (inline ? band + 10 : 0), label, 600, white, inline ? "left" : "center");
      }
    }
  }

  // Keep the reading in the same position as the animation advances.
  // Render the source value verbatim, including non-numeric and alternate datums.
  function reading(ctx, entry, pad, width, top, stack) {
    const town = decodeHtmlText(TOWN_CONFIG.site.name);
    const level = getExportFrameWaterLevelText(entry);
    const first = top * .325, second = top * .715;
    const badge = stack ? 150 : 114;
    const x = pad + width - badge;
    const height = Math.min(top * .42, stack ? 37 : 33);
    const size = Math.min(top * .34, stack ? 29 : 20);
    text(ctx, town, pad, first, width - badge - 10, size, 850, white);

    ctx.beginPath();
    ctx.roundRect(x, first - height / 2, badge, height, height / 2);
    ctx.fillStyle = "#233858";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#638bb6";
    ctx.stroke();
    const parts = /^([+−-]?\d+(?:\.\d+)?) (.+)$/.exec(level);
    const mid = x + badge / 2;
    if (parts) {
      const value = Math.min(height * .64, stack ? 24 : 19);
      const unit = Math.min(height * .47, stack ? 17 : 14);
      ctx.font = "800 " + value + "px " + font;
      const numberWidth = ctx.measureText(parts[1]).width;
      ctx.font = "650 " + unit + "px " + font;
      const unitsWidth = ctx.measureText(parts[2]).width;
      const fit = Math.min(1, (badge - 16) / (numberWidth + 5 + unitsWidth));
      const start = mid - (numberWidth + 5 + unitsWidth) * fit / 2;
      text(ctx, parts[1], start, first, numberWidth * fit, value, 800, white);
      text(ctx, parts[2], start + (numberWidth + 5) * fit, first + (value - unit) * .3,
        unitsWidth * fit, unit, 650, "#d1e6ff");
    } else {
      text(ctx, level, mid, first, badge - 16, height * .48, 700, white, "center");
    }
    text(ctx, timeLabel(entry), pad, second, width, Math.min(top * .255, stack ? 23 : 17.5), 600, muted);
  }

  function paint(ctx, width, height, entry, footerOnly, fixed) {
    // Resolve once on export, after the shared mapper theme has loaded.
    font ||= getComputedStyle(document.documentElement).getPropertyValue("--nww-ui-font-family").trim()
      || 'Inter, system-ui, "Segoe UI", sans-serif';
    const layout = getExportFooterLayout(width, height);
    // Work in a common 600-unit-wide space so thumbnail, PNG and GIF
    // framing agree even on screens with a different device pixel ratio.
    const scale = width / 600;
    const total = layout.footerHeight / scale;
    const stack = total > 113;
    const credits = Math.min(11, total * .145);
    const h = total - credits;
    const pad = stack ? 18 : 15;
    const top = stack ? h * .64 : h;
    ctx.save();
    try {
      // DOM capture can leave an offscreen page translation on the context.
      // Footer geometry is always expressed in the output bitmap's pixels.
      ctx.resetTransform();
      ctx.translate(0, footerOnly ? 0 : layout.map.height);
      ctx.scale(scale, scale);
      if (fixed) {
        ctx.fillStyle = ink;
        ctx.fillRect(0, 0, 600, total);
        // The native and 3D paths bypass the DOM attribution. Keep source
        // credits on the same footer bitmap for stills and every GIF frame.
        const attribution = byId("exportMapAttribution");
        const land = attribution?.dataset.landCover;
        const mapCredit = getDownloadExtentValue() === "perspective"
          ? "Map: Esri, © OpenStreetMap contributors · Terrain: © Mapterhorn" + (land ? " · Coastal land cover: " + land : "")
          : attribution?.textContent?.trim();
        if (mapCredit) text(ctx, mapCredit + layers.note(), 300, h + credits * .36, 600 - pad * 2, credits * .68, 500, "#adbed5", "center");
        const brand = logo();
        if (brand) {
          const w = Math.min(stack ? 100 : 74, top * 1.36);
          const logoHeight = w * brand.h / brand.w;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(brand.mark, brand.x0, brand.y0, brand.w, brand.h,
            600 - pad - w, (top - logoHeight) / 2, w, logoHeight);
        } else {
          text(ctx, "ShorelySafe", 600 - pad, top / 2, 78, 14, 750, white, "right");
        }
        if (stack) {
          ctx.fillStyle = "#3c4c62";
          ctx.fillRect(pad, top, 600 - 2 * pad, 1);
          legend(ctx, pad, top + (h - top) / 2, 600 - 2 * pad, h - top, true);
        } else {
          ctx.fillStyle = "#3c4c62";
          ctx.fillRect(302, top * .17, 1, top * .66);
          legend(ctx, 315, top / 2, 184, top * .86, false);
        }
      }
      if (entry) reading(ctx, entry, pad, stack ? 398 : 273, top, stack);
    } finally { ctx.restore(); }
  }

  // Paint after either 2D renderer. The fast GIF path intentionally
  // captures its base without a timestamp, then draws each one below.
  updateExportTimestampLabel = function (entry, ...args) {
    flatEntry = entry;
    return oldLabel(entry, ...args);
  };
  captureExportCanvas = async function (...args) {
    const projected = args[0]?.projected;
    const entry = projected ? projected.item.entry : flatEntry;
    const show = byId("exportTimestampLabel").style.visibility !== "hidden";
    if (show && layers.active()) {
      const drawLayers = await layers.prepareFlat(projected?.item || flatItem,
        projected?.image || exportFloodLayer?.getElement(), exportFloodLayer);
      args[0] = { ...args[0], drawLayers };
    }
    const canvas = await flatCapture(...args);
    if (canvas && show) {
      paint(canvas.getContext("2d"), canvas.width, canvas.height, entry, false, true);
    }
    return canvas;
  };
  captureExportChromeCanvas = async function ({footerOnly = false} = {}) {
    await waitForExportChromeReady();
    throwIfExportCancelled();
    const stage = byId("exportStageFrame");
    const width = parseInt(stage.style.width, 10), height = parseInt(stage.style.height, 10);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = footerOnly ? getExportFooterLayout(width, height).footerHeight : height;
    paint(canvas.getContext("2d"), width, height, null, footerOnly, true);
    return canvas;
  };
  drawExportTimestampOnCanvas = function (ctx, canvas, entry) {
    paint(ctx, canvas.width, canvas.height, entry, false, false);
  };
})();
;
// Export-only presentation. Leave all range, layer and map state in the
// existing controllers. Use the selected frame list for the output count.
document.addEventListener("DOMContentLoaded", () => {
  "use strict";
  const byId = id => document.getElementById(id);
  const modal = byId("downloadModal");
  if (!modal || !byId("exportViewControl")) return;
  const find = selector => modal.querySelector(selector);
  const create = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const icons = {
    map: "m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16",
    cube: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10",
    film: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm5 4.5 5 3.5-5 3.5z",
    image: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM3 17l5-5 4 4 4-5 5 6M9 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0",
    next: "M4 12h16m-7-7 7 7-7 7",
    back: "M20 12H4m7-7-7 7 7 7",
    download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
    reset: "M4 5v6h6M4.5 11A8 8 0 1 1 6 17",
    expand: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5",
    shrink: "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5"
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("aria-hidden","true");
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("class","export-symbol export-" + name);
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d",icons[name]);
    svg.append(path);
    return svg;
  }
  byId("downloadResetBtn").prepend(icon("reset"));
  byId("downloadBtn").append(icon("next"));
  byId("downloadBtn").prepend(icon("download"));
  byId("exportReviewBackBtn").prepend(icon("back"));
  const nameGroup = (id,label) => {
    const control = byId(id);
    const wrapper = control.parentElement;
    const field = create("div", "export-field-name", label);
    if (wrapper.classList.contains("download-field")) {
      for (const n of [...wrapper.childNodes]) if (n.nodeType === 3) n.remove();
      wrapper.prepend(field);
    } else {
      const block = create("div", "export-perspective-field download-field");
      control.before(block);
      block.append(field,control);
    }
  };
  nameGroup("exportViewControl","Map View");
  nameGroup("downloadFormatControl","File Format");
  nameGroup("downloadAspectControl","Layout");
  nameGroup("downloadIntervalControl","Frame Interval");
  nameGroup("downloadSpeedControl","Playback Speed");
  nameGroup("downloadExtentControl","Map Area");
  for (const [id, text, glyph] of [
    ["exportView2dBtn","2D Map","map"],["exportView3dBtn","3D View","cube"],
    ["exportFormatGifBtn","Animated GIF","film"],["exportFormatPngBtn","PNG","image"]
  ]) {
    const el = byId(id);
    el.textContent = text;
    el.prepend(icon(glyph));
  }
  for (const [id,text] of [
    ["exportAspectLandscapeBtn","Wide 16:9"],["exportAspectPortraitBtn","Story 9:16"],
    ["exportAspectSquareBtn","Square 1:1"],["exportIntervalDailyBtn","Daily Max"],
    ["exportAspectViewportBtn","Map View"],["exportExtentTownBtn","Whole Town"],
    ["exportExtentCurrentBtn","Current View"],["exportIntervalQuarterBtn","15-Min"]
  ]) byId(id).textContent = text;
  const timeFields = [...modal.querySelectorAll(".export-simple-datetime-field")];
  for (const [index, field] of timeFields.entries()) {
    const title = field.querySelector(":scope > span");
    const trigger = field.querySelector(".nww-time-trigger");
    const level = create("span","export-level");
    const caption = create("div","export-date-heading");
    title.before(caption);
    caption.append(title,level);
    const refresh = () => {
      const chosen = trigger?.querySelector("span");
      if (chosen?.textContent.endsWith(" ▾")) chosen.textContent = chosen.textContent.slice(0,-2);
      const value = trigger?.querySelector("small")?.textContent || "";
      level.textContent = value;
      level.dataset.severity = trigger?.dataset.severity || "";
      title.textContent = (index ? "End" : "Start") + (currentDataMode === "return-interval" ? "" : " (ET)");
    };
    if (trigger) new MutationObserver(refresh).observe(trigger, {childList:true,attributes:true,attributeFilter:["data-severity"]});
    refresh();
    document.addEventListener("nww:modalchange", () => { if (!modal.hidden) refresh(); });
  }

  const area = find(".export-preview-area");
  const hint = create("span","export-pan-hint","Drag to reposition");
  const controls = find(".export-preview-zoom");
  const enlarge = create("button","export-enlarge");
  enlarge.type = "button";
  enlarge.id = "exportExpandBtn";
  enlarge.append(icon("expand"),icon("shrink"));
  const frame = byId("exportPreviewCanvas");
  area.prepend(controls,hint);
  byId("downloadModalCloseBtn").before(enlarge);
  function expand(on) {
    modal.toggleAttribute("data-expanded",on);
    const text = on ? "Return to export settings" : "Enlarge preview";
    enlarge.title = text;
    enlarge.setAttribute("aria-label",text);
    enlarge.setAttribute("aria-expanded",String(on));
    if (!modal.hidden) enlarge.focus({preventScroll:true});
    if (on && frame.querySelector("canvas")) updateDownloadSummary();
  }
  expand(false);
  enlarge.addEventListener("click", () => expand(!modal.hasAttribute("data-expanded")));
  window.addEventListener("keydown", e => {
    if (e.key !== "Escape" || !modal.hasAttribute("data-expanded")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    expand(false);
  }, true);
  new MutationObserver(() => {
    if (modal.hidden && modal.hasAttribute("data-expanded")) expand(false);
  }).observe(modal,{attributes:true,attributeFilter:["hidden"]});
  const output = create("div","export-spec");
  output.setAttribute("aria-live","polite");
  const total = create("span","export-frames");
  const playback = create("span","export-playback");
  output.append(total,playback);
  const actions = find(".download-actions");
  actions.prepend(byId("downloadStatus"), output);

  function spec(count) {
    output.hidden = !count;
    if (!count) return;
    const png = getDownloadFormatValue() === "png";
    const seconds = count * getGifFrameDelayMs() / 1000;
    const duration = seconds >= 60 ? Math.floor(seconds/60) + " min" +
      (seconds%60 ? " " + seconds%60 + " sec" : "") : seconds + " sec";
    total.textContent = count + (count === 1 ? " frame" : " frames");
    playback.textContent = png ? (count > 1 ? "ZIP of PNG files" : "Single PNG") : duration + " animation";
  }
  const getFrames = getDownloadFrameItems;
  getDownloadFrameItems = function (...args) {
    const frames = getFrames(...args);
    if (!modal.hidden && !args.length) spec(frames.length);
    return frames;
  };
  const preview = byId("exportPreview");
  new MutationObserver(() => {
    if (preview.dataset.state === "empty") spec(0);
  }).observe(preview,{attributes:true,attributeFilter:["data-state"]});

  // Start the logo fetch alongside tile loading, only on export intent.
  let warmup;
  const warm = () => {
    if (!warmup && !exportInProgress) warmup = waitForExportChromeReady().catch(() => { warmup = null; });
  };
  const launch = byId("openDownloadModalBtn");
  launch.addEventListener("pointerenter",warm,{passive:true});
  launch.addEventListener("focus",warm);
  launch.addEventListener("click",warm,true);
}, {once:true});
