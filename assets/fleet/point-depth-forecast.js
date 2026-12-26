// Build a point-depth chart from the tide series that drives the selected map frame.
(() => {
  "use strict";
  const hour = 3600000;
  const tickDate = new Intl.DateTimeFormat("en-US", { timeZone:"America/New_York", month:"short", day:"numeric" });
  const tickTime = new Intl.DateTimeFormat("en-US", { timeZone:"America/New_York", hour:"numeric", minute:"2-digit" });
  const dateOnly = new Intl.DateTimeFormat("en-US", { timeZone:"UTC", year:"numeric", month:"short", day:"numeric" });

  function selectedMode() {
    return currentFloodLayer?._floodmapperFrame?.dataMode || currentDataMode;
  }

  window.crestPointDepthTitle = function (mode = selectedMode()) {
    if (mode === "observed") return "Depth Reanalysis";
    if (mode === "return-interval") return "Modeled Depth";
    return "Depth Forecast";
  };

  function snapshotSelection() {
    const frame = currentFloodLayer?._floodmapperFrame;
    const entry = frame?.entry || currentSeriesHours[currentHourIndex];
    const mode = selectedMode();
    return {
      mode, entry, hasDisplayedSeries: Array.isArray(frame?.series),
      date: entry?.observedDate || selectedObservedDate,
      entries: frame?.series || currentRawSeriesHours || [],
      forecast: forecastData,
      scenario: currentForecastScenario
    };
  }

  function isCrest(entry) {
    return entry?.isDailyPeakOnly || entry?.observationInterval === "crest" || entry?.topTideDateOnly;
  }

  function chartTime(entry, mode) {
    if (!entry) return null;
    if (mode === "return-interval") return Number.isFinite(entry.offsetHours) ? entry.offsetHours * hour : null;
    if (mode === "observed" && isCrest(entry) && !entry.peakTimeKnown && !entry.crestTimeKnown) return null;
    return entryTimeMs(entry);
  }

  async function getChartEntries(selection) {
    const {mode, date, entries, entry} = selection;
    if (mode === "return-interval") return entries.filter(row => Number.isFinite(row.offsetHours));

    if (mode === "observed") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return [];
      // A month-wide daily-maximum slider can select a different day after opening the calendar.
      // Use that day's USGS record, Lewes backup or single local crest, in the mapper's source order.
      await ensureObservedArchiveForDate(date).catch(() => false);
      const day = getObservedDayRecord(date);
      if (day) {
        const archive = buildObservedCanonicalSeries(day, date);
        if (archive.some(row => Number.isFinite(getStageValue(row)))) return archive;
      }
      // During a mode change the last raw series can still belong to a forecast.
      const sameDay = entries.filter(row => row.observedDate === date && (
        selection.hasDisplayedSeries || row.sourceStationId || row.observationQuality || isCrest(row)
      ));
      if (sameDay.length) return sameDay;
      return entry?.observedDate === date && isCrest(entry) ? [entry] : [];
    }

    // Prefer the committed issuance and scenario, including its earlier forecast hours.
    // Fetch only when the map has not yet supplied any forecast samples.
    if (entries.length) return entries;
    const cached = selection.forecast;
    const data = cached && !getForecastFreshness(cached).state
      ? cached : await fetchJson(FORECAST_URL, {cache:"no-cache"});
    return buildForecastCanonicalSeries(getForecastScenarioHours(data, selection.scenario));
  }

  function axisTime(value, mode, longSpan) {
    if (mode === "return-interval") {
      const h = value / hour;
      return h === 0 ? "Peak" : `${Math.abs(h)} h ${h < 0 ? "before" : "after"}`;
    }
    return (longSpan ? tickDate : tickTime).format(value);
  }

  function writeReading(host, row, mode) {
    const value = Number.isFinite(row.depth) ? formatWaterDepth(row.depth) : "Unavailable";
    host.querySelector("strong").textContent = value;
    const stamp = host.closest("dialog").querySelector("header time");
    if (Number.isFinite(row.time) && mode !== "return-interval") {
      stamp.dateTime = new Date(row.time).toISOString();
      const label = formatFixedESTFromUtc(stamp.dateTime, mode === "observed");
      const [date, clock] = label.split(/ (?=\d{1,2}:)/);
      stamp.textContent = date;
      if (clock) {
        const timeOfDay = document.createElement("span");
        timeOfDay.textContent = clock;
        stamp.append(" ", timeOfDay);
      }
    } else if (mode === "return-interval") {
      stamp.removeAttribute("datetime");
      stamp.textContent = row.time === 0 ? "At storm peak" : axisTime(row.time, mode) + " peak";
    } else {
      stamp.dateTime = row.date;
      stamp.textContent = dateOnly.format(new Date(row.date + "T00:00:00Z"));
    }
    return stamp.textContent + ", " + value;
  }

  function renderSingle(host, row, mode) {
    host.innerHTML = '<div class="point-forecast-reading"><strong></strong></div><small class="point-forecast-note"></small>';
    writeReading(host, row, mode);
    const description = row.peak ? row.peakLabel : "One available reading";
    host.querySelector("small").textContent = Number.isFinite(row.time) ? description : description + " · time unknown";
  }

  // Shape-preserving cubic Hermite interpolation (PCHIP) on one uninterrupted run.
  function depthCurvePath(run, x, y) {
    const point = row => `${x(row.time)} ${y(row.depth)}`;
    const commands = ["M" + point(run[0])];
    if (run.length === 1) return commands[0];
    if (run.length === 2) return commands[0] + " L" + point(run[1]);

    const spans = [], slopes = [], tangents = [];
    for (let i = 1; i < run.length; i++) {
      const span = run[i].time - run[i - 1].time;
      spans.push(span);
      slopes.push((run[i].depth - run[i - 1].depth) / span);
    }
    function endTangent(span, nextSpan, slope, nextSlope) {
      const tangent = ((2 * span + nextSpan) * slope - span * nextSlope) / (span + nextSpan);
      if (Math.sign(tangent) !== Math.sign(slope)) return 0;
      if (Math.sign(slope) !== Math.sign(nextSlope) && Math.abs(tangent) > 3 * Math.abs(slope)) return 3 * slope;
      return tangent;
    }
    const last = slopes.length - 1;
    tangents.push(endTangent(spans[0], spans[1], slopes[0], slopes[1]));
    for (let i = 1; i <= last; i++) {
      const before = slopes[i - 1], after = slopes[i];
      // Horizontal tangents keep crests, troughs and flat dry intervals at the sampled depth.
      if (before === 0 || after === 0 || Math.sign(before) !== Math.sign(after)) {
        tangents.push(0);
      } else {
        const w1 = 2 * spans[i] + spans[i - 1], w2 = spans[i] + 2 * spans[i - 1];
        tangents.push((w1 + w2) / (w1 / before + w2 / after));
      }
    }
    tangents.push(endTangent(spans[last], spans[last - 1], slopes[last], slopes[last - 1]));
    for (let i = 0; i <= last; i++) {
      const a = run[i], b = run[i + 1], third = spans[i] / 3;
      const x1 = x(a.time) + (x(b.time) - x(a.time)) / 3;
      const x2 = x(b.time) - (x(b.time) - x(a.time)) / 3;
      commands.push(`C${x1} ${y(a.depth + third * tangents[i])} ${x2} ${y(b.depth - third * tangents[i + 1])} ${point(b)}`);
    }
    return commands.join(" ");
  }

  function plotPointDepths(host, rows, selectedTime, mode) {
    const valid = rows.filter(row => Number.isFinite(row.depth));
    if (!valid.length) {
      host.textContent = "Depth unavailable.";
      return;
    }
    if (valid.length === 1) {
      renderSingle(host, valid[0], mode);
      return;
    }
    const width = Math.max(240, Math.min(520, Math.round(host.clientWidth) || 430));
    const height = width < 400 ? 178 : 168;
    // Leave room for the widest two-digit half-foot tick and its unit.
    const left = 50, right = width-10, bottom = height-29;
    const top = Math.max(0.5, Math.ceil(valid.reduce((maximum, row) => Math.max(maximum,row.depth),0)*2)/2);
    const start = rows[0].time, end = rows[rows.length-1].time;
    const x = value => left + (value-start) / Math.max(1,end-start) * (right-left);
    const y = value => bottom - (bottom-12) * value / top;
    const runs = [];
    let run = [];
    for (const row of rows) {
      if (!Number.isFinite(row.depth)) {
        run = [];
        continue;
      }
      const previous = run[run.length - 1];
      if (!previous || row.peak || previous.peak || row.time <= previous.time ||
          row.time - previous.time > Math.min(row.interval, previous.interval) * 60000) {
        run = [];
        runs.push(run);
      }
      run.push(row);
    }
    const path = runs.map(segment => depthCurvePath(segment, x, y)).join(" ");
    const singletons = runs.filter(segment => segment.length === 1).map(segment => segment[0]);
    const tick = time => axisTime(time,mode,end-start>=24*hour);
    const timeLabel = mode === "observed" ? "Reanalysis time" : mode === "return-interval" ? "Storm time" : "Forecast time";
    host.innerHTML = `<div class="point-forecast-reading"><strong></strong></div>
      <div class="point-forecast-plot" style="--plot-left:${100*left/width}%;--plot-width:${100*(right-left)/width}%;--plot-aspect:${width/height}">
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Estimated ground-level water depth in feet over time">
        ${[0,top/2,top].map(depth => `<line x1="${left}" x2="${right}" y1="${y(depth)}" y2="${y(depth)}" class="point-forecast-grid"/><text x="${left-5}" y="${y(depth)+4}" text-anchor="end">${Number(depth.toFixed(2))}${depth === top ? " ft" : ""}</text>`).join("")}
        <path class="point-forecast-line" d="${path}"/>
        ${singletons.map(row => `<circle class="point-forecast-dot" cx="${x(row.time)}" cy="${y(row.depth)}" r="2"/>`).join("")}
        <line class="point-forecast-guide" y1="12" y2="${bottom}"/><circle class="point-forecast-dot point-forecast-marker" r="4"/>
        <text x="${left}" y="${height-6}">${tick(start)}</text><text x="${right}" y="${height-6}" text-anchor="end">${tick(end)}</text>
      </svg><input type="range" min="0" max="${rows.length-1}" step="any" aria-label="${timeLabel}"></div><small class="point-forecast-note"></small>`;
    const slider = host.querySelector("input"), marker = host.querySelector(".point-forecast-marker"), guide = host.querySelector(".point-forecast-guide");
    const note = host.querySelector(".point-forecast-note");
    // Keep space for the longest provenance label while scrubbing past it.
    note.dataset.reserve = rows.reduce((longest,row) => row.note.length > longest.length ? row.note : longest, "");
    note.hidden = !note.dataset.reserve;
    const noteText = document.createElement("span");
    note.append(noteText);
    let selectedIndex = -1;
    function select(index) {
      const row = rows[index];
      slider.value = end > start ? (rows.length-1) * (row.time-start)/(end-start) : index;
      if (index === selectedIndex) return;
      selectedIndex = index;
      slider.dataset.chartTime = String(row.time);
      const label = writeReading(host,row,mode);
      noteText.textContent = row.note;
      slider.setAttribute("aria-valuetext", [label,row.note].filter(Boolean).join(", "));
      guide.setAttribute("x1",x(row.time));
      guide.setAttribute("x2",x(row.time));
      marker.style.display = Number.isFinite(row.depth) ? "" : "none";
      if (Number.isFinite(row.depth)) {
        marker.setAttribute("cx",x(row.time));
        marker.setAttribute("cy",y(row.depth));
      }
    }
    const nearest = time => rows.reduce((best,row,i) =>
      Math.abs(row.time-time) < Math.abs(rows[best].time-time) ? i : best, 0);
    slider.addEventListener("input", () => select(end > start
      ? nearest(start + (end-start) * slider.valueAsNumber/(rows.length-1))
      : Math.round(slider.valueAsNumber)));
    slider.addEventListener("keydown", event => {
      const offsets = {ArrowLeft:-1, ArrowDown:-1, ArrowRight:1, ArrowUp:1, PageDown:-10, PageUp:10};
      const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length-1 : selectedIndex + offsets[event.key];
      if (!Number.isFinite(next)) return;
      event.preventDefault();
      select(Math.max(0, Math.min(rows.length-1, next)));
    });
    const svg = host.querySelector("svg");
    function selectAt(event) {
      const transform = svg.getScreenCTM();
      if (!transform) return;
      const point = new DOMPoint(event.clientX,event.clientY).matrixTransform(transform.inverse());
      select(nearest(start + Math.max(0,Math.min(1,(point.x-left)/(right-left))) * (end-start)));
    }
    svg.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0) return;
      svg.setPointerCapture(event.pointerId);
      selectAt(event);
    });
    svg.addEventListener("pointermove", event => { if (svg.hasPointerCapture(event.pointerId)) selectAt(event); });
    select(Number.isFinite(selectedTime) ? nearest(selectedTime) : 0);
  }

  function observationNote(entry) {
    if (entry.isMissingTimelineFrame || entry.isMissingObservedHour) return "Gauge data unavailable";
    if (entry.sourceStationId === surrogateStationId()) {
      return entry.sourceResolutionMinutes === 60 ? "Lewes hourly backup" : "Lewes backup";
    }
    return "";
  }

  async function openPointChart(trigger) {
    const popup = persistentFloodPopup;
    const element = trigger.closest(".leaflet-popup,.maplibregl-popup");
    if (!popup || !element || (element.classList.contains("leaflet-popup")
      ? element !== popup.getElement() : element._shorelyForecastPopup !== popup)) return;
    const location = popup.getLatLng(), selection = snapshotSelection(), mode = selection.mode;
    document.querySelector("dialog.point-forecast-dialog")?.close();
    const dialog = document.createElement("dialog");
    dialog.className = "point-forecast-dialog";
    dialog.setAttribute("aria-modal","true");
    dialog.setAttribute("aria-labelledby","point-forecast-title");
    dialog.innerHTML = '<header><h2 id="point-forecast-title"></h2><time></time><button class="centered-close-control" type="button" autofocus aria-label="Close chart">×</button></header><div class="point-forecast-body" role="status">Loading…</div>';
    dialog.querySelector("h2").textContent = window.crestPointDepthTitle(mode);
    const host = dialog.querySelector(".point-forecast-body");
    (document.fullscreenElement || document.body).appendChild(dialog);
    dialog.querySelector("button").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), {once:true});
    dialog.showModal();
    const open = () => dialog.open && dialog.isConnected;
    try {
      const entries = await getChartEntries(selection);
      if (!open()) return;
      if (!entries.length) { host.textContent = "No data for this selection."; return; }
      const sample = await sampleDepthModel(location.lat, location.lng, true);
      if (!open()) return;
      if (!sample) { host.textContent = "Outside modeled coverage."; return; }
      const controller = new AbortController();
      dialog.addEventListener("close", () => controller.abort(), {once:true});
      const selectedTime = chartTime(selection.entry, mode);
      const reading = (entry, depths) => ({
        time:chartTime(entry,mode), date:entry.observedDate || selection.date, peak:isCrest(entry),
        peakLabel:entry.observationInterval === "crest" || entry.observationQuality === "C" || entry.isHistoricalTopTide
          ? "Crest only" : "Daily maximum only",
        interval:entry.timelineIntervalMinutes === 60 || entry.observationInterval === "1hour" ? 60 : 15,
        depth:depths.get(entry) ?? null, note:mode === "observed" ? observationNote(entry) : ""
      });
      const preferred = Number.isFinite(selectedTime)
        ? entries.findIndex(entry => chartTime(entry, mode) === selectedTime) : -1;
      // Prioritize the selected instant and real hourly samples, keeping every
      // original entry and its neighbors in place for the hydraulic lookup.
      const overview = new Set();
      if (mode === "forecast" && entries.length > 96) {
        const start = chartTime(entries[0], mode);
        entries.forEach((entry, i) => {
          const time = chartTime(entry,mode);
          if (Number.isFinite(time) && ((time - start) % hour === 0 || i === preferred || i === entries.length-1))
            overview.add(i);
        });
        if (overview.size >= entries.length / 2) overview.clear();
      }
      const status = document.createElement("p");
      status.setAttribute("role","status");
      status.setAttribute("aria-live","off");
      host.replaceChildren(status);
      host.removeAttribute("role");
      let hourly = false;
      const progress = (done,count) => {
        status.textContent = (hourly ? "Hourly overview · Loading 15-minute detail" : "Loading depth samples") +
          "… " + done + " of " + count;
      };
      progress(0, entries.length);
      const started = performance.now();
      const preview = {
        preferred, overview,
        selected(depths) {
          if (hourly || !depths.has(entries[preferred])) return;
          renderSingle(host,reading(entries[preferred],depths),mode);
          host.querySelector("small").hidden = true;
          host.append(status);
          host.dataset.status = "reading";
        },
        hourly(depths) {
          if (performance.now() - started < 90) return;
          const rows = Array.from(overview, i => ({...reading(entries[i],depths), interval:60}));
          if (rows.filter(row => Number.isFinite(row.depth)).length < 2) return;
          plotPointDepths(host, rows, selectedTime, mode);
          host.append(status);
          hourly = true;
          host.dataset.status = "hourly";
        }
      };
      const { depths, failures } = await loadPointDepthSeries(sample, location, entries, open, progress, controller.signal, preview);
      if (!open()) return;
      const rows = entries.map(entry => reading(entry,depths));
      const timed = rows.filter(row => Number.isFinite(row.time));
      const dateOnlyPeak = rows.find(row => row.peak && row.date && !Number.isFinite(row.time) && Number.isFinite(row.depth));
      const slider = host.querySelector("input");
      const keepFocus = slider && document.activeElement === slider;
      const time = slider ? Number(slider.dataset.chartTime) : selectedTime;
      if (!timed.length && dateOnlyPeak) renderSingle(host,dateOnlyPeak,mode);
      else plotPointDepths(host,timed,time,mode);
      if (keepFocus) host.querySelector("input")?.focus({preventScroll:true});
      host.dataset.status = "ready";
      if (failures) {
        const note = document.createElement("p");
        note.setAttribute("role", "status");
        note.textContent = "Some depth samples could not load. Gaps indicate unavailable data.";
        host.appendChild(note);
      }
    } catch (error) {
      if (open()) host.textContent = "Depth unavailable. Try again.";
      console.warn("Point-depth chart could not be loaded.",error);
    }
  }

  document.addEventListener("click", event => {
    const trigger = event.target.closest?.("button.point-forecast-action");
    if (!trigger || !trigger.closest(".leaflet-popup,.maplibregl-popup")) return;
    event.stopPropagation();
    openPointChart(trigger);
  }, true);
})();
