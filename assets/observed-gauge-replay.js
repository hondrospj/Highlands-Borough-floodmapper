// Add measured quarter-hour replay to the native hourly-maximum archive reader.
(() => {
  const installNativeReader = installDailyObservationReader;
  const hydraulicHistory = Symbol.for("highlands.nativeGaugeHistory");
  installDailyObservationReader = function () {
    installNativeReader();
    const nativeDate = ensureObservedArchiveForDate;
    const nativeRange = ensureObservedArchiveRange;
    const nativeSource = getObservedSourceHoursForDay;
    const nativeSeries = buildObservedCanonicalSeries;
    const nativeQuarterExport = getQuarterHourExportEntries;
    const nativeDownload = getDownloadFrameItems;
    const site = getUsgsObservedSiteId();
    const parameter = getUsgsObservedParameterCd();
    if (!site || parameter !== '72279') return;

    const nativeBubbleText = formatTimelineBubbleText;
    formatTimelineBubbleText = entry => {
      const time = nativeBubbleText(entry);
      if (currentDataMode !== 'observed' || getTimelineIntervalMinutes() !== 15 ||
          !(entry?.observationQuality === 'I' || entry?.isInterpolatedTimelineFrame)) return time;
      return time + '<small style="display:block;font-size:10px;line-height:1.1">Interpolated</small>';
    };

    const usesBucketMaxima = typeof buildObservedQuarterHourMaxima === 'function';
    let store;
    function currentStore() {
      if (store?.generation !== archiveGeneration) {
        store = {generation: archiveGeneration, months: new Map(), days: new Map(), series: new Map()};
      }
      return store;
    }

    function needsDetail(date, day = getObservedDayRecord(date)) {
      return Boolean(day && !day.isHistoricalCrestOnly && !day.isLewesSurrogate &&
        date >= observedData.archiveStartDate && date <= getTodayNyDateKey() &&
        !day.quarterHours?.some(hour => Number.isFinite(getStageValue(hour))));
    }

    async function archiveRows(cache, date, startMs, endMs) {
      const month = date.slice(0, 7);
      let request = cache.months.get(month);
      if (!request || Date.now() >= request.expires) {
        const url = new URL(`data/gauge-history/${month}.json`, APP_BASE);
        request = {expires: Infinity};
        request.promise = fetchJson(url.href, {cache: 'default', timeoutMs: 8000}).catch(() => {
          request.expires = Date.now() + 60000;
          return null;
        });
        cache.months.set(month, request);
      }
      const file = await request.promise;
      if (file?.site !== site || file.parameterCd !== parameter || file.datum !== 'NAVD88' ||
          file.unit !== 'ft' || file.scale !== 100 || !Array.isArray(file.days?.[date])) return null;
      const samples = [];
      let lastTime = -Infinity;
      for (const pair of file.days[date]) {
        if (!Array.isArray(pair) || pair.length !== 2) return null;
        const [seconds, hundredths] = pair;
        const time = seconds * 1000;
        if (!Number.isSafeInteger(seconds) || time < startMs || time >= endMs || time <= lastTime ||
            !Number.isInteger(hundredths) || Math.abs(hundredths) >= 10000) return null;
        samples.push({dateTime: new Date(time).toISOString(), value: hundredths / 100});
        lastTime = time;
      }
      return samples.length ? samples : null;
    }

    async function officialRows(startMs, endMs) {
      const url = new URL('https://waterservices.usgs.gov/nwis/iv/');
      const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
      url.search = new URLSearchParams({format: 'json', sites: site, parameterCd: parameter,
        startDT: iso(startMs - 7200000), endDT: iso(Math.min(endMs + 7200000, Date.now())), siteStatus: 'all'});
      const data = await fetchJson(url.href, {timeoutMs: 15000});
      const samples = [];
      for (const series of data?.value?.timeSeries || []) {
        if (!series.sourceInfo?.siteCode?.some(code => code.value === site) ||
            !series.variable?.variableCode?.some(code => code.value === parameter) ||
            series.variable.unit?.unitCode !== 'ft') continue;
        const noData = Number(series.variable.noDataValue);
        for (const group of series.values || []) for (const row of group.value || []) {
          const time = Date.parse(row.dateTime);
          const value = normalizeStageValue(row.value);
          if (Number.isFinite(value) && Math.abs(value) < 100 && value !== noData &&
              /(?:Z|[+-]\d\d:\d\d)$/i.test(row.dateTime) && time >= startMs && time < endMs) samples.push(row);
        }
      }
      return samples;
    }

    function loadDay(cache, date) {
      const previous = cache.days.get(date);
      if (previous && Date.now() < previous.expires) return previous.promise;
      const entry = {expires: Infinity, samples: previous?.samples || []};
      const startMs = parseStoredLocalNyToDate(`${date}T00:00`).getTime();
      const endMs = parseStoredLocalNyToDate(`${addDaysToDateKey(date, 1)}T00:00`).getTime();
      entry.promise = (async () => {
        const archived = await archiveRows(cache, date, startMs, endMs);
        const rows = archived || await officialRows(startMs, endMs);
        entry.samples = rows;
        entry.expires = archived ? Infinity : Date.now() + (rows.length ? 900000 : 60000);
      })().catch(error => {
        entry.expires = Date.now() + 60000;
        console.warn(`Gauge readings could not load for ${date}.`, error);
      }).finally(() => {
        if (cache !== currentStore()) return;
        // Midnight readings can change the previous or next day's interpolation.
        for (const offset of [-1, 0, 1]) cache.series.delete(addDaysToDateKey(date, offset));
        clearExportAvailabilityCache();
      });
      cache.days.set(date, entry);
      return entry.promise;
    }

    async function loadRange(first, last) {
      const dates = new Set();
      for (let date = first; date && date <= last; date = addDaysToDateKey(date, 1)) {
        if (!needsDetail(date)) continue;
        for (const offset of [-1, 0, 1]) {
          const neighbor = addDaysToDateKey(date, offset);
          if (neighbor >= observedData.archiveStartDate && neighbor <= getTodayNyDateKey()) dates.add(neighbor);
        }
      }
      const cache = currentStore();
      await Promise.all(Array.from(dates, date => loadDay(cache, date)));
    }

    ensureObservedArchiveForDate = async function (date) {
      const generation = archiveGeneration;
      const result = await nativeDate(date);
      if (generation === archiveGeneration) {
        await loadRange(date, date);
      }
      return result;
    };
    ensureObservedArchiveRange = async function (start, end) {
      const generation = archiveGeneration;
      const result = await nativeRange(start, end);
      if (generation !== archiveGeneration) return false;
      const [first, last] = [getExportDayKeyFromDate(start), getExportDayKeyFromDate(end)].sort();
      if (first && last) await loadRange(first, last);
      return result;
    };

    function quarterData(day) {
      const date = day.date;
      const cache = currentStore();
      if (cache.series.has(date)) return cache.series.get(date);
      const startMs = parseStoredLocalNyToDate(`${date}T00:00`).getTime();
      const endMs = parseStoredLocalNyToDate(`${addDaysToDateKey(date, 1)}T00:00`).getTime();
      const samples = [];
      for (const offset of [-1, 0, 1]) {
        const rows = cache.days.get(addDaysToDateKey(date, offset))?.samples || [];
        for (const row of rows) {
          const time = Date.parse(row.dateTime);
          if (time >= startMs - 1800000 && time < endMs + 1800000) samples.push(row);
        }
      }
      // Reuse the mapper's spike screening, six-minute measurement metadata, and gap policy.
      const groups = normalizeUsgsIvObservedDays({value: {timeSeries: [{sourceInfo: {siteCode: [{value: site}]},
        variable: {variableCode: [{value: parameter}], noDataValue: -999999}, values: [{value: samples}]}]}});
      const raw = groups.flatMap(group => group.hours);
      // The native reader can already have today's provisional readings in memory.
      if (!raw.length) raw.push(...(day.timelineRawHours || day.hours || []).filter(hour => hour.isLiveObservedBackfill));
      const entries = usesBucketMaxima
        ? buildObservedQuarterHourMaxima([], raw.filter(row => row.observedDate === date), date)
        : buildQuarterHourTimelineSeries(raw, {kind: 'observed', observedDate: date,
        startMs, endMs: endMs - 900000, requireExactSamples: true, sourceResolutionMinutes: 6,
        maxGapMinutes: 30, fillMissingSlots: false});
      const slots = entries.map(row => row.isInterpolatedTimelineFrame ? {...row, observationQuality: 'I'} : row);
      const result = {slots, readings: raw.filter(row => row.observedDate === date)};
      if (samples.length) cache.series.set(date, result);
      return result;
    }

    // Export can request a different interval from the visible timeline. Scope the source
    // choice to synchronous series construction so simultaneous loads never change a selection.
    if (usesBucketMaxima) {
      const nativeHourlyOnly = hasHourlyOnlyObservedSeries;
      hasHourlyOnlyObservedSeries = series => {
        if (!nativeHourlyOnly(series)) return false;
        const date = series.find(row => row.isHourlyOnlyObservedArchive)?.observedDate;
        return !currentStore().days.get(date)?.samples.length;
      };
    }
    let quarter = null;
    function withCadence(value, build) {
      const previous = quarter;
      quarter = value;
      try { return build(); } finally { quarter = previous; }
    }
    function withGaugeHistory(day, rows) {
      if (!day || day.isHistoricalCrestOnly || day.isLewesSurrogate || !rows.length) return rows;
      const previous = getObservedDayRecord(addDaysToDateKey(day.date, -1));
      const native = (previous ? quarterData(previous).readings : []).concat(quarterData(day).readings);
      if (!native.length) return rows;
      return rows.map(row => ({...row, [hydraulicHistory]: native}));
    }
    getObservedSourceHoursForDay = (day, options) => {
      if (!quarter || !day || !needsDetail(day.date, day)) return nativeSource(day, options);
      const {slots, readings} = quarterData(day);
      if (!options?.includeNativeLive) return withGaugeHistory(day, applyObservedCrestToSource(day, slots));
      if (usesBucketMaxima) return withGaugeHistory(day, applyObservedCrestToSource(day, readings));
      const byTime = new Map(slots.map(row => [entryTimeMs(row), row]));
      for (const row of readings) byTime.set(entryTimeMs(row), row);
      const chronological = Array.from(byTime.values()).sort((a, b) => entryTimeMs(a) - entryTimeMs(b));
      return withGaugeHistory(day, applyObservedCrestToSource(day, chronological));
    };
    buildObservedCanonicalSeries = (day, date) => withCadence(quarter ?? (currentTimelineIntervalMinutes === 15),
      () => withGaugeHistory(day, nativeSeries(day, date)));
    getQuarterHourExportEntries = (...args) => withCadence(true, () => nativeQuarterExport(...args));
    getDownloadFrameItems = scope => withCadence((scope || getDownloadScopeValue()) === 'current'
      ? getTimelineIntervalMinutes() === 15 : getDownloadIntervalValue() === '15min', () => nativeDownload(scope));
  };
})();
