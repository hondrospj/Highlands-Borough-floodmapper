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
    if (entry.sourceStationId && entry.sourceStationId === surrogateStationId()) {
      return surrogateStationShort() + (entry.sourceResolutionMinutes === 60 ? " hourly backup" : " backup");
    }
    return "";
  }

  const streets = window.coastalStreets;
  const {names:streetNames, blocks:streetBlocks} = streets;
  window.getPointDepthChartTitle = function (mode = selectedMode()) {
    if (mode === "return-interval") return "Modeled Depth";
    return "Visualize flood";
  };

  // Some archives use midnight or noon solely to sort date-only records.
  // A timestamp on such a row is not a measured time.
  function dateOnlyPeak(entry) {
    if (entry.isDailyPeakOnly) return entry.peakTimeKnown !== true;
    return (entry.topTideDateOnly || entry.observationInterval === "crest") &&
      !entry.peakTimeKnown && !entry.crestTimeKnown;
  }

  function streetAt({lat,lng}, includeNearby = false) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const x = (lng-streets.anchor[0])*streets.sx, y = (lat-streets.anchor[1])*streets.sy;
    let best, closest = Infinity;
    for (const block of streetBlocks) {
      const name = streetNames[block[0]];
      // A narrow corridor avoids assigning adjacent yards and water to a
      // street. Central Avenue has two carriageways about 14 m apart.
      const corridor = name === "Central Avenue" ? 72 : /Boardwalk$/i.test(name) ? 42 : 60;
      const radius = includeNearby ? 400 : corridor;
      for (let i=7; i<block.length; i+=2) {
        const ax = block[i-2], ay = block[i-1], bx = block[i], by = block[i+1];
        if (x < Math.min(ax,bx)-radius || x > Math.max(ax,bx)+radius ||
            y < Math.min(ay,by)-radius || y > Math.max(ay,by)+radius) continue;
        const dx = bx-ax, dy = by-ay;
        const fraction = Math.min(1,Math.max(0, ((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy)));
        const distance = Math.hypot(x-ax-fraction*dx,y-ay-fraction*dy);
        // Break ties between streets within the grid precision. Around a
        // bend on one block, always keep the closest projection.
        const tolerance = best?.block === block ? 0 : .75;
        if (distance > radius || distance >= closest-tolerance) continue;
        closest = distance;
        best = {block,i,fraction,name,corridor};
      }
    }
    if (!best) return null;
    const {block,i,fraction,name} = best;
    const street = name;
    if (closest > best.corridor) return "Near " + street;
    let left = block[1] ? block[3] : Infinity, right = block[2] ? block[4] : Infinity;
    for (let k=7; k<block.length; k+=2) {
      const length = Math.hypot(block[k]-block[k-2],block[k+1]-block[k-1]);
      if (k <= i) left += k === i ? length*fraction : length;
      if (k >= i) right += k === i ? length*(1-fraction) : length;
    }
    const distance = Math.min(left,right);
    // The index stores decimetres. Include the offset from the centerline
    // so the corner label ends within 12 m of a connected intersection.
    const cross = streetNames[left <= right ? block[1] : block[2]];
    if (!cross || Math.hypot(distance, closest) > 120) return street;

    // Keep the same wording on either approach, with numbered avenues first.
    const short = road => road.replace(/^(?:East|West) /, "")
      .replace(/ (?:Avenue|Boulevard|Court|Circle|Drive|Road|Street)$/, "");
    const a = short(name), b = short(cross);
    if (a === b) return street;
    const numbered = label => /^\d/.test(label);
    const first = numbered(a) !== numbered(b) ? numbered(a) : a < b;
    return first ? a + " and " + b : b + " and " + a;
  }

  window.buildPointDepthStreetHtml = function (location) {
    const road = location && streetAt(location);
    if (!road) return "";
    // The 2D road renderer uses 512 px tiles, one zoom below Leaflet.
    const gl = document.body?.classList.contains("map-3d-ready") && window.NORTH_WILDWOOD_3D?.getMap?.();
    const zoom = gl ? gl.getZoom() : typeof map !== "undefined" ? map?.getZoom?.() - 1 : NaN;
    const size = window.ShorelyRoadLabels?.streetNameSize?.(zoom);
    const scale = Number.isFinite(size) ? ' style="--street-label-size:' + size + 'px"' : "";
    return '<div class="point-street"' + scale + '><b>' + escapeTownAddressHtml(road) + '</b></div>';
  };

  function addressedStreet(heading) {
    if (!heading) return "";
    // Municipal addresses include half numbers, ranges and condo units.
    const address = heading.textContent.split(/[#,]|\s+(?:apt|unit|suite|rear|front)\b/i, 1)[0].trim();
    const road = address.replace(/^\d+(?:\.\d+)?[a-z]?(?:\s*[-–]\s*\d+[a-z]?)*\s+/i, "");
    if (road === address && !/\b(?:ave|avenue|st|street|dr|drive|ct|court|way|boardwalk)$/i.test(road)) return "";
    // Reuse the map's spelling for known roads without dropping a direction.
    const expanded = road.toUpperCase().replace(/^E /, "EAST ").replace(/^W /, "WEST ")
      .replace(/ AVE$/, " AVENUE").replace(/ DR$/, " DRIVE").replace(/ CT$/, " COURT");
    return streetNames.find(name => name.toUpperCase() === expanded) || road;
  }

  function visualizationStreet(trigger, location) {
    const label = trigger.closest(".depth-query-popup")?.querySelector(".point-street");
    if (label) return label.cloneNode(true);
    // On corner lots the addressed street can differ from the nearest road.
    const heading = trigger.closest(".building-info-card,.nsi-structure-popup")?.querySelector("h3");
    const road = trigger.closest(".building-info-card")?.dataset.street || addressedStreet(heading) || streetAt(location, true);
    if (!road) return null;
    const line = document.createElement("div");
    line.className = "point-street";
    line.appendChild(document.createElement("b")).textContent = road;
    return line;
  }

  // Fixed side elevation in inches at three SVG units per inch. The sedan
  // uses a 195.7 × 57.1 inch body, 111.4 inch wheelbase and 5.3 inch clearance.
  // https://automobiles.honda.com/2026/accord-sedan/specs-features-trim-comparison
  // Both the car and the six-foot person stand on the same ground at y=216.
  function floodScene(depth) {
    const height = 36*depth, surface = 216-height;
    const top = Math.min(0,surface)-12;
    return `<div class="point-scene" role="img"
        aria-label="Water depth beside a sedan in side view, 4 feet 9 inches tall, and a six-foot person">
      <svg class="point-elevation" viewBox="0 ${top} 736 ${228-top}" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="point-paint" x2="0" y2="1">
            <stop stop-color="#f3fbff"/><stop offset=".19" stop-color="#89b5dc"/>
            <stop offset=".37" stop-color="#d1eaff"/><stop offset=".45" stop-color="#91bad9"/>
            <stop offset=".59" stop-color="#6d99bf"/><stop offset=".82" stop-color="#93b9da"/>
            <stop offset=".94" stop-color="#497298"/><stop offset="1" stop-color="#244969"/>
          </linearGradient>
          <linearGradient id="point-windows" x1=".3" x2=".67" y2="1">
            <stop stop-color="#456580"/><stop offset=".52" stop-color="#1e3b54"/><stop offset="1" stop-color="#0b1c31"/>
          </linearGradient>
          <linearGradient id="point-alloy" x1="0" x2="1" y2="1">
            <stop stop-color="#fdffff"/><stop offset=".42" stop-color="#9db5cc"/><stop offset=".7" stop-color="#e3efff"/><stop offset="1" stop-color="#6182a6"/>
          </linearGradient>
          <linearGradient id="point-water-fill" x2="0" y2="1">
            <stop stop-color="#2ed6f6" stop-opacity=".52"/><stop offset="1" stop-color="#087edd" stop-opacity=".74"/>
          </linearGradient>
          <g id="point-spoke" fill="url(#point-alloy)">
            <path d="M-3-4L-5-24L-1-26L0-10L3-26L6-24L3-4Z"/>
          </g>
          <g id="point-wheel">
            <circle r="39.75" fill="#09101a"/>
            <circle r="36.5" stroke="#333e4d" fill="#1b2637"/>
            <circle r="29" fill="url(#point-alloy)"/>
            <circle r="25.5" fill="#22344a"/>
            <circle r="18" fill="#4c6076" stroke="#16273b" stroke-width="2"/>
            <use href="#point-spoke"/><use href="#point-spoke" transform="rotate(45)"/>
            <use href="#point-spoke" transform="rotate(90)"/><use href="#point-spoke" transform="rotate(135)"/>
            <use href="#point-spoke" transform="rotate(180)"/><use href="#point-spoke" transform="rotate(225)"/>
            <use href="#point-spoke" transform="rotate(270)"/><use href="#point-spoke" transform="rotate(315)"/>
            <circle r="7" fill="url(#point-alloy)" stroke="#6a849e" stroke-width="1.5"/>
            <circle r="3.6" fill="#364e69"/>
          </g>
        </defs>
        <path d="M0 216H736" stroke="#98b0ce" stroke-opacity=".55"/>
        <ellipse cx="300" cy="216" rx="283" ry="6" fill="#050e1c" opacity=".6"/>
        <ellipse cx="681" cy="216" rx="42" ry="5" fill="#050e1c" opacity=".6"/>
        <g class="point-car" transform="translate(16 0)">
          <path d="M49 153L139 116H475L554 145V189L510 196H75L41 190Z" fill="#071322"/>
          <path fill="url(#point-paint)" d="M0 182L4 152L9 147L12 131Q23 117 73 109L161 96
            C198 74 249 44.7 306 44.7H334C392 44.7 432 62 474 79L504 91L566 94L577 91L582 98L578 104
            L582 133L587.1 143V169L579 178L511 192V173A42 42 0 0 0 427 173L424 200.1H180L177 173
            A42 42 0 0 0 93 173L90 196L8 194Z"/>
          <path fill="#182c40" d="M157 98Q230 51 300 49L344 49Q409 51 502 94L467 99L177 106Z"/>
          <path fill="url(#point-windows)" d="M178 98Q241 55 299 54H315L308 99L183 102ZM330 54Q383 53 431 73L454 94L331 98ZM441 77L486 93L462 94Z"/>
          <path fill="#def4ff" opacity=".19" d="M206 98Q246 69 281 64L252 99ZM346 57L380 61L352 97H335ZM390 63L401 66L382 96H370Z"/>
          <path fill="none" stroke="#d7eeff" stroke-width="2.6" d="M164 97Q234 48 306 48H334Q401 48 499 94M180 105L460 98L500 94"/>
          <path fill="#9abbd6" d="M11 130L147 105L258 106L552 98L577 102L493 112L186 118L92 120Z"/>
          <path fill="none" stroke="#416385" stroke-width="1.8" d="M194 105L184 129L189 185L196 192H400L414 185L425 148L451 122L458 99M317 101L316 123L317 191M466 101L455 116L447 118"/>
          <path fill="none" stroke="#d3edff" stroke-width="2" d="M26 130Q78 119 155 120L483 110L563 103M191 180L416 175"/>
          <path fill="#d4ebfa" opacity=".5" d="M195 171L418 163L412 173L198 178Z"/>
          <path fill="#2b4c6b" d="M181 192L423 189L422 199H181ZM512 185L582 168L579 178L512 193ZM0 181L88 187V196L7 194Z"/>
          <path fill="none" stroke="#3e6686" stroke-width="2.4" d="M90 187V173A45 45 0 0 1 180 173L181 191M424 189V173A45 45 0 0 1 514 173V184"/>
          <path fill="#152b3d" d="M10 132L94 120L67 138L9 144ZM5 151L49 154L30 181L0 177Z"/>
          <path fill="#effdff" d="M14 133L82 124L65 132L16 140Z"/>
          <path fill="#ffb454" d="M66 134L84 124L70 137Z"/>
          <path fill="#6d1931" d="M512 106L579 101L581 126L555 123Z"/>
          <path fill="#f45552" d="M520 107L578 104L577 118L562 117L556 111Z"/>
          <path fill="#ffad8a" d="M535 107H578V110Z"/>
          <path fill="#162b41" d="M180 104L201 93H222L225 100L213 106Z"/>
          <path fill="url(#point-paint)" stroke="#314d69" d="M188 94Q195 85 211 86L217 92L215 97H188Z"/>
          <path fill="none" stroke="#355674" stroke-width="5" stroke-linecap="round" d="M279 120H300M402 116H423"/>
          <path fill="none" stroke="#e0f3ff" stroke-width="2" stroke-linecap="round" d="M279 118H300M402 114H423"/>
          <use href="#point-wheel" x="135" y="176.25"/>
          <use href="#point-wheel" x="469.2" y="176.25"/>
        </g>
        <g class="point-person" transform="translate(681 0)">
          <path fill="#e9f1fb" d="M-19 201H-7L-6 213Q-6 216-9 216H-28Q-30 212-26 210L-20 206ZM7 201H19L20 206L26 210Q30 212 28 216H9Q6 216 6 213Z"/>
          <path fill="#91a7c5" d="M-28 214H-6V216H-28ZM6 214H28V216H6Z"/>
          <path fill="#6d86aa" d="M-21 98H21L22 123L20 158L20 181L19 205H6L4 163L0 125L-4 163L-6 205H-19L-20 181L-20 158L-22 123Z"/>
          <path fill="#435c80" d="M-21 98H21V113L5 112L13 160L10 205H6L4 163L0 125L-4 163L-6 205H-12L-10 163L-14 156L-10 156L-6 119L-21 112Z"/>
          <path fill="#ecb08a" d="M-33 102H-24L-23 110L-21 116Q-21 120-24 118L-26 115L-26 126Q-31 128-33 120L-34 114ZM33 102H24L23 110L21 116Q21 120 24 118L26 115V126Q31 128 33 120L34 114Z"/>
          <path fill="#db8e62" d="M-7 21H7L8 34L0 42L-8 34Z"/>
          <path fill="#efb48e" d="M-10 11Q-11 3 0 3T10 11V15Q14 13 11 20L9 21Q6 29 0 29T-9 21L-11 20Q-14 13-10 15Z"/>
          <path fill="#422f32" d="M-10 16L-12 9Q-13 0 0 0Q12 0 11 10L10 16L7 9Q1 12-7 9Z"/>
          <path d="M-5.5 15H-4M4 15H5.5M-2 23Q0 24 2 23" stroke="#633c35" stroke-width="1.3" stroke-linecap="round" fill="none"/>
          <path fill="#ffc166" d="M-8 31Q0 38 8 31L23 37Q28 39 29 47L33 76L34 106H24L21 81L18 62L19 84L22 106Q0 110-22 106L-19 84L-18 62L-21 81L-24 106H-34L-33 76L-29 47Q-28 39-23 37Z"/>
          <path fill="#d77936" d="M-18 54L-12 82L-16 100Q0 102 21 97L22 106Q0 110-22 106L-19 84ZM20 49L23 81L28 102L34 101V106H24L21 81L18 62Z"/>
          <path d="M-9 32Q0 42 9 32M0 38V106M-9 78L-16 86M9 78L16 86" stroke="#a65b30" stroke-width="1.8" fill="none"/>
          <path d="M-34 104H-24M24 104H34" stroke="#f29b4d" stroke-width="4"/>
        </g>
        <rect class="point-water" fill="url(#point-water-fill)" x="0" y="${surface}" width="736" height="${height}"/>
        <line class="point-waterline" x1="0" x2="736" y1="${surface}" y2="${surface}" stroke="#7af6ff" stroke-width="2.5" opacity="${height > 0 ? 1 : 0}"/>
      </svg>
    </div>`;
  }

  function writeTimestamp(stamp, time, includeYear = false) {
    stamp.dateTime = new Date(time).toISOString();
    const label = formatFixedESTFromUtc(stamp.dateTime, includeYear);
    const [date, clock] = label.split(/ (?=\d{1,2}:)/);
    stamp.textContent = date;
    if (clock) {
      const timeOfDay = document.createElement("span");
      timeOfDay.textContent = clock;
      stamp.append(" ", timeOfDay);
    }
  }

  async function showSelectedDepth(host, trigger, location, entry, mode, frame) {
    const observed = mode === "observed";
    const reading = trigger.querySelector(".point-depth-inline");
    const header = host.closest("dialog").querySelector("header");
    const stamp = header.querySelector("time");
    const onlyDate = observed && entry && dateOnlyPeak(entry);
    const time = entry && !onlyDate ? entryTimeMs(entry) : null;
    const unavailable = observed ? "This reanalysis time is unavailable." : "This forecast time is unavailable.";
    if (!entry || entry.isMissingTimelineFrame || entry.isMissingObservedHour ||
        !frame?.entry || !Number.isFinite(getStageValue(entry)) ||
        (onlyDate ? !/^\d{4}-\d{2}-\d{2}$/.test(entry.observedDate) : !Number.isFinite(time)) ||
        (reading?.hasAttribute("data-depth-frame") && Number(reading.dataset.depthFrame) !== lastRenderToken)) {
      host.textContent = unavailable + " Choose another time on the map.";
      return;
    }
    if (onlyDate) {
      stamp.dateTime = entry.observedDate;
      stamp.textContent = formatSelectedObservedDate(entry.observedDate) + " · time unknown";
    } else {
      writeTimestamp(stamp, time, observed);
    }
    // A depth popup already owns an unrounded reading. Only location-only
    // popups need a sample, and then only for the selected frame.
    let depth;
    if (reading) {
      depth = reading.dataset.depthFt ? Number(reading.dataset.depthFt) : null;
    } else if (entry?.physicsFrame || entry?.isPhysicsForecast || entry?.physicsDailyMaximum) {
      const asset = getPhysicsAssetForEntry(entry);
      const selected = asset && await samplePhysicsDepth(asset,location.lat,location.lng);
      if (!host.isConnected) return;
      if (currentFloodLayer?._floodmapperFrame !== frame || floodFrameState !== "ready") {
        host.textContent = "The map time changed. Close and select the point again.";
        return;
      }
      depth = !selected || (selected.wet && !Number.isFinite(selected.depthM)) ? null : selected.wet ? selected.depthM / 0.3048 : 0;
    } else {
      const sample = await sampleDepthModel(location.lat, location.lng, true);
      if (!host.isConnected) return;
      if (!sample) {
        host.textContent = "This point is outside modeled coverage.";
        return;
      }
      if (currentFloodLayer?._floodmapperFrame !== frame || floodFrameState !== "ready") {
        host.textContent = "The map time changed. Close and select the point again.";
        return;
      }
      // Use the mapper's active provider. Connected basins, delayed drainage
      // and an unmeasured cell have different meanings in each local model.
      const selected = readDisplayedPointDepth(location, sample);
      depth = selected?.uncertain ? selected.model : selected;
    }
    if (!Number.isFinite(depth) || depth < 0) {
      host.textContent = "Depth at this point is unavailable.";
      return;
    }
    const value = formatDepthQueryValue(depth);
    header.querySelector("strong").textContent = value;
    host.innerHTML = floodScene(depth);
    const scene = host.querySelector(".point-scene");
    scene.setAttribute("aria-label", value + " · " + stamp.textContent + ". " + scene.getAttribute("aria-label"));
  }

  function currentPopup(trigger) {
    const popup = persistentFloodPopup;
    const element = trigger.closest(".leaflet-popup,.maplibregl-popup");
    if (!popup || !element) return null;
    const current = element.classList.contains("leaflet-popup")
      ? element === popup.getElement() : element._shorelyForecastPopup === popup;
    return current ? popup : null;
  }

  async function visualize(trigger) {
    const popup = currentPopup(trigger);
    if (!popup) return;
    const location = popup.getLatLng();
    const frame = currentFloodLayer?._floodmapperFrame;
    const {entry,mode} = snapshotSelection();
    if (mode !== "forecast" && mode !== "observed") return openPointChart(trigger);
    const previous = document.querySelector("dialog.point-forecast-dialog");
    previous?.close();
    previous?.remove();
    const dialog = document.createElement("dialog");
    dialog.className = "point-forecast-dialog point-outlook";
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", window.getPointDepthChartTitle(mode));
    dialog.innerHTML =  `<header><strong></strong><time></time>
      <button class="point-series" type="button" aria-haspopup="dialog">
        <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 3v17h18M6 14l5-5 4 3 6-7"/></svg></button>
      <button class="centered-close-control" type="button" autofocus aria-label="Close visualization">×</button></header>
      <div class="point-forecast-body" role="status">Loading depth…</div>`;
    const street = visualizationStreet(trigger, location);
    if (street) {
      street.id = "point-forecast-location";
      dialog.setAttribute("aria-describedby", street.id);
      dialog.querySelector("header").after(street);
    }
    const host = dialog.querySelector(".point-forecast-body");
    const graph = dialog.querySelector(".point-series");
    graph.title = window.crestPointDepthTitle(mode);
    graph.setAttribute("aria-label", graph.title);
    graph.addEventListener("click", () => {
      if (frame !== currentFloodLayer?._floodmapperFrame) {
        host.textContent = "The map time changed. Close and select the point again.";
        return;
      }
      dialog.close();
      dialog.remove();
      openPointChart(trigger);
    });
    (document.fullscreenElement || document.body).appendChild(dialog);
    dialog.querySelector(".centered-close-control").addEventListener("click", () => { dialog.close(); dialog.remove(); });
    dialog.addEventListener("close", () => dialog.remove(), {once:true});
    trigger.focus({preventScroll:true});
    dialog.showModal();
    try {
      graph.hidden = Boolean(entry?.physicsFrame || entry?.isPhysicsForecast || entry?.physicsDailyMaximum);
      const freshness = mode === "forecast" && getForecastFreshness(frame?.forecastSource || forecastData).state;
      if (freshness || !frame || floodFrameState !== "ready") {
        graph.hidden = true;
        host.textContent = freshness === "expired"
          ? "This forecast has ended. Choose Past to explore recorded tides."
          : freshness === "stale"
            ? "This forecast is out of date. Select Forecast to check for an update."
            : "Depth unavailable for this time. Select another time on the map.";
        return;
      }
      await showSelectedDepth(host,trigger,location,entry,mode,frame);
    } catch (error) {
      if (dialog.open) host.textContent = "Depth unavailable. Close and try again.";
      console.warn("The selected point depth could not be read.", error);
    }
  }

  async function openPointChart(trigger) {
    const popup = currentPopup(trigger);
    if (!popup) return;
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
    dialog.querySelector("button").addEventListener("click", () => { dialog.close(); dialog.remove(); });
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
    visualize(trigger);
  }, true);
})();
