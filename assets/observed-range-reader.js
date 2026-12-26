// Towns with the native hourly archive can read a selected date directly from
// observed.json. The range index and that JSON are committed together.
function installDailyObservationReader() {
  const loadSharedObserved = loadObserved;
  let currentIndex;
  let indexRequest;
  let indexGeneration = -1;
  let fullRequest;
  let rangeRequests;

  function validateGauge(metadata) {
    if (metadata?.site !== TOWN_CONFIG.site.noaaGaugeId ||
        metadata.gaugeAgency !== "NOAA" || metadata.datum !== "NAVD88" ||
        metadata.navd88OffsetFromMllwFt !== TOWN_CONFIG.datums.navd88OffsetFromMllwFt)
      throw new Error("The observations do not match the Highlands gauge.");
  }

  function resetGeneration() {
    if (indexGeneration === archiveGeneration) return;
    indexGeneration = archiveGeneration;
    currentIndex = null;
    indexRequest = null;
    fullRequest = null;
    rangeRequests = new Map();
  }

  async function loadFull(generation, alreadyFetched = null) {
    if (generation !== archiveGeneration) return null;
    if (!fullRequest) {
      const promise = (alreadyFetched || fetchJson(OBSERVED_URL, {cache: "no-cache", timeoutMs: 90000})).then(data => {
        if (generation !== archiveGeneration) return null;
        if (!Array.isArray(data?.days)) throw new Error("The town archive could not be loaded.");
        validateGauge(data);
        observedData = data;
        currentIndex = null;
        observedDaysCache = null;
        clearExportAvailabilityCache();
        // A full response can replace the index mid-selection. Restore the
        // separately published crests before readers look up the chosen day.
        mergeHistoricalCrestsIntoObservedIndex();
        return data;
      }).catch(error => {
        if (fullRequest === promise) fullRequest = null;
        throw error;
      });
      fullRequest = promise;
    }
    return fullRequest;
  }

  async function warmNativeIndex() {
    resetGeneration();
    if (observedData) return observedData;
    if (indexRequest) return indexRequest;
    const generation = archiveGeneration;
    const promise = (async () => {
      const [index, head] = await Promise.all([
        fetchJson(new URL("data/observed-range-index.json", APP_BASE).href, {cache: "no-cache"}),
        fetch(OBSERVED_URL, {headers: {Range: "bytes=0-0"}, signal: AbortSignal.timeout(10000)})
      ]);
      if (generation !== archiveGeneration) return null;
      if (head.status === 200) return loadFull(generation, head.json());
      if (index.version !== 1 || !Array.isArray(index.days) || !index.days.length ||
          head.status !== 206 || head.headers.get("content-range") !== `bytes 0-0/${index.sourceBytes}`) {
        throw new Error("Archive revision differs from its range index");
      }
      validateGauge(index.metadata);
      const dates = new Map();
      const days = index.days.map(([date, peakNAVD88, classification, start, length]) => {
        const day = {date, peakNAVD88, classification, hours: []};
        if (peakNAVD88 != null) day.peakMLLW = peakNAVD88 - Number(index.metadata.navd88OffsetFromMllwFt);
        dates.set(date, {day, start, end: start + length - 1, loaded: false});
        return day;
      });
      currentIndex = {dates, size: index.sourceBytes, generation};
      observedData = {...index.metadata, days};
      observedDaysCache = null;
      clearExportAvailabilityCache();
      return observedData;
    })().catch(() => loadFull(generation)).catch(error => {
      if (indexRequest === promise) indexRequest = null;
      throw error;
    });
    indexRequest = promise;
    return promise;
  }

  async function loadRange(first, last) {
    await warmNativeIndex();
    const index = currentIndex;
    if (!index) return true;
    const dayString = value => typeof value === "string" ? value : getExportDayKeyFromDate(value);
    const a = dayString(first), b = dayString(last);
    if (!a || !b) return false;
    const earlier = a <= b ? a : b, later = a <= b ? b : a;
    const halfLife = TOWN_CONFIG.overlays?.bulkheadScenario?.drainageHalfLifeHours;
    const from = addDaysToDateKey(earlier, Math.ceil(halfLife || 0) * -1 - 1);
    const to = addDaysToDateKey(later, 1);
    const pending = [...index.dates.values()].filter(({day, loaded}) => !loaded && day.date >= from && day.date <= to);
    if (!pending.length) return true;
    const start = pending[0].start, end = pending.at(-1).end;
    const key = start + ":" + end;
    if (rangeRequests.has(key)) return rangeRequests.get(key);
    const active = rangeRequests;
    const request = (async () => {
    try {
      const response = await fetch(OBSERVED_URL, {headers: {Range: `bytes=${start}-${end}`}, signal: AbortSignal.timeout(30000)});
      if (currentIndex !== index) return index.generation === archiveGeneration;
      if (response.status === 200) {
        await loadFull(index.generation, response.json());
        return true;
      }
      if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${start}-${end}/${index.size}`) throw new Error("Archive range changed");
      const values = JSON.parse("[" + await response.text() + "]");
      if (currentIndex !== index) return index.generation === archiveGeneration;
      if (values[0]?.date !== pending[0].day.date || values.at(-1)?.date !== pending.at(-1).day.date ||
          !values.every(row => Array.isArray(row.hours) && index.dates.has(row.date))) throw new Error("Unexpected dates in archive range");
      for (const row of values) {
        const slot = index.dates.get(row.date);
        // The published crest can supersede the hourly maximum.
        Object.assign(slot.day, row, slot.day.officialCrestEntry ? {
          peakNAVD88: slot.day.peakNAVD88, peakMLLW: slot.day.peakMLLW, classification: slot.day.classification
        } : {});
        slot.loaded = true;
      }
      observedDaysCache = null;
      clearExportAvailabilityCache();
    } catch {
      await loadFull(index.generation);
    }
    return true;
    })().finally(() => active.delete(key));
    active.set(key, request);
    return request;
  }

  preloadObservedArchiveIndexText = async () => null;
  ensureObserved15MinuteArchive = async () => null;
  ensureCanonicalDailyArchive = async () => null;
  warmRankedFloodArchive = warmNativeIndex;
  warmBackgroundData = async () => { await loadObserved(); return observedData; };
  loadObserved = async () => {
    const generation = archiveGeneration;
    await warmNativeIndex();
    if (generation !== archiveGeneration) return null;
    // Merge live corrections with the same published hours that the original
    // full-archive reader had in memory before requesting recent observations.
    if (currentIndex && observedData?.archiveEndDate) {
      const end = observedData.archiveEndDate;
      await loadRange(addDaysToDateKey(end, -2), end);
    }
    if (generation !== archiveGeneration) return null;
    return loadSharedObserved();
  };
  ensureObservedArchiveForDate = date => loadRange(date, date);
  ensureObservedArchiveRange = loadRange;
}
