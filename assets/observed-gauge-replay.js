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
    if (site !== '8531680' || parameter !== 'water_level') return;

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
      if (file?.partialThroughUtc && request.expires === Infinity) request.expires = Date.now() + 15*60000;
      if (file?.agency !== 'NOAA' || file.site !== site || file.parameterCd !== parameter || file.datum !== 'NAVD88' ||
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
      const utc = ms => new Date(ms).toISOString().slice(0, 16).replace(/-/g, '').replace('T', ' ');
      const samples = new Map();
      const stop = Math.min(endMs, Date.now() + 1);
      // Keep every request within the CO-OPS water_level product's date limit.
      for (let start = startMs; start < stop; start += 30 * 86400000) {
        const until = Math.min(start + 30 * 86400000, stop);
        const url = new URL('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter');
        url.search = new URLSearchParams({format: 'json', station: site, product: parameter,
          datum: 'MLLW', units: 'english', time_zone: 'gmt', application: 'ShorelySafe',
          begin_date: utc(start), end_date: utc(until - 1)});
        const data = await fetchJson(url.href, {timeoutMs: 15000});
        if (data?.metadata?.id !== site || !Array.isArray(data.data) || data.error) continue;
        for (const row of data.data) {
          if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(row?.t)) continue;
          const time = Date.parse(row.t.replace(' ', 'T') + ':00Z');
          const mllw = normalizeStageValue(row.v);
          if (!(time >= start && time < until) || !Number.isFinite(mllw) || Math.abs(mllw) >= 100) continue;
          // Round in MLLW first, as in the hourly and monthly ingestion paths.
          const value = (Math.round(mllw * 100 + 1e-7) - 282) / 100;
          if (Math.abs(value) >= 100) continue;
          samples.set(time, samples.has(time) && samples.get(time) !== value ? null : value);
        }
      }
      return [...samples].filter(([, value]) => value !== null)
        .map(([time, value]) => ({dateTime: new Date(time).toISOString(), value}));
    }

    function normalizeReadings(samples) {
      // Keep the existing spike screening, six-minute metadata and gap policy.
      const groups = normalizeUsgsIvObservedDays({value: {timeSeries: [{sourceInfo: {siteCode: [{value: site}]},
        variable: {variableCode: [{value: parameter}], noDataValue: -999999}, values: [{value: samples}]}]}});
      for (const day of groups) {
        day.source = 'noaa-coops-water-level';
        for (const row of day.hours) row.source = day.source;
      }
      return groups;
    }

    if (typeof fetchRecentUsgsObservedDays === 'function') {
      fetchRecentUsgsObservedDays = async (startDate, endDate) => {
        if (!startDate || !endDate || startDate > endDate) return [];
        const start = parseStoredLocalNyToDate(startDate + 'T00:00');
        const end = parseStoredLocalNyToDate(addDaysToDateKey(endDate, 1) + 'T00:00');
        if (!start || !end) return [];
        return normalizeReadings(await officialRows(start.getTime(), end.getTime()));
      };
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
        entry.expires = archived && date < getTodayNyDateKey() ? Infinity : Date.now() + (rows.length ? 900000 : 60000);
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
      if (date < getTodayNyDateKey() && cache.series.has(date)) return cache.series.get(date);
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
      const raw = normalizeReadings(samples).flatMap(group => group.hours);
      // The native reader can already have today's provisional readings in memory.
      const provisional = (day.timelineRawHours || day.hours || []).filter(hour => hour.isLiveObservedBackfill);
      if (provisional.length) {
        const merged = new Map(raw.concat(provisional).map(row => [entryTimeMs(row), row]));
        raw.splice(0, raw.length, ...[...merged.values()].sort((a,b) => entryTimeMs(a)-entryTimeMs(b)));
      }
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
