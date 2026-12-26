const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const template = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const runtimePath = template.match(/data-nww-script="script-004" src="(\.\/[^"?]+\.js)/)[1];
const runtime = fs.readFileSync(path.join(root, runtimePath), 'utf8');
const adapter = fs.readFileSync(path.join(root, 'assets/observed-gauge-replay.js'), 'utf8');
const realFunctions = ['normalizeStageValue', 'normalizeUsgsIvObservedDays', 'buildQuarterHourTimelineSeries',
  'makeMissingTimelineEntry', 'makeInterpolatedTimelineEntry', 'setTimelineSlotFields'];
const local = new Intl.DateTimeFormat('sv-SE', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const localIso = date => local.format(date).replace(' ', 'T');
const shift = (date, days) => new Date(Date.parse(date + 'T12:00Z') + days * 86400000).toISOString().slice(0, 10);
const site = '8531680';
const parameter = 'water_level';
function archive(rows, station = site) {
  return {site: station, agency: 'NOAA', parameterCd: parameter, unit: 'ft', datum: 'NAVD88', scale: 100, days: rows};
}
function pair(utc, feet) { return [Date.parse(utc) / 1000, Math.round(feet * 100)]; }
function harness(fetchJson, canonical = false) {
  const day = date => ({date, hours: [{navd88StageFt: 7, source: 'hourly-max'}]});
  const ctx = vm.createContext({Date, URL, URLSearchParams, console: {warn() {}}, fetchJson,
    fetchRecentUsgsObservedDays() { throw new Error('old endpoint called'); },
    installDailyObservationReader() {}, ensureObservedArchiveForDate: async () => true,
    ensureObservedArchiveRange: async () => true, getObservedDayRecord: day,
    getObservedSourceHoursForDay: row => row.hours,
    buildObservedCanonicalSeries: (row, date) => ctx.getObservedSourceHoursForDay(row),
    getQuarterHourExportEntries: date => ctx.buildObservedCanonicalSeries(day(date), date),
    getDownloadFrameItems: date => ctx.getObservedSourceHoursForDay(day(date)),
    getUsgsObservedSiteId: () => site, getUsgsObservedParameterCd: () => parameter,
    getTodayNyDateKey: () => '2026-12-11', getDownloadScopeValue: () => 'range', currentDataMode: 'observed',
    annotateHydraulicSeries: rows => rows, detectSeriesResolutionMinutes: () => 15,
    formatTimelineBubbleText: () => '6 PM', getDownloadIntervalValue: () => '15min', getExportDayKeyFromDate: value => localIso(value).slice(0, 10),
    observedData: {archiveStartDate: '2020-01-01'}, getStageValue: row => row?.navd88StageFt,
    formatNyLocalIso: localIso, classifyFloodEntries: () => 'none', addDaysToDateKey: shift,
    applyObservedCrestToSource: (_, entries) => entries, clearExportAvailabilityCache() {},
    APP_BASE: 'https://example.test/map/', archiveGeneration: 1, currentTimelineIntervalMinutes: 15,
    getTimelineIntervalMinutes: () => ctx.currentTimelineIntervalMinutes, entryTimeMs: row => Date.parse(row.timeUtc),
    parseStoredLocalNyToDate(iso) {
      for (const offset of ['-04:00', '-05:00']) {
        const instant = new Date(iso + offset);
        if (localIso(instant) === iso) return instant;
      }
    }
  });
  const run = canonical ? [...realFunctions, 'buildObservedCanonicalSeries', 'getQuarterHourExportEntries'] : realFunctions;
  for (const name of run) {
    const start = runtime.indexOf(`    function ${name}(`);
    assert.notEqual(start, -1, name);
    vm.runInContext(runtime.slice(start, runtime.indexOf('\n    }', start) + 6), ctx);
  }
  vm.runInContext(adapter, ctx);
  ctx.installDailyObservationReader();
  return ctx;
}
function series(ctx, date) { return ctx.buildObservedCanonicalSeries(ctx.getObservedDayRecord(date), date); }

test('historical replay preserves exact levels, bounded interpolation, hourly and export cadence across DST', async () => {
  const date = '2026-11-01';
  const compact = archive({[date]: [pair('2026-11-01T05:30Z', 1), pair('2026-11-01T06:12Z', 2),
    pair('2026-11-01T06:18Z', 2.6), pair('2026-11-01T06:30Z', 3)]});
  const ctx = harness(async url => url.includes('/gauge-history/') ? compact : {metadata: {id: site}, data: []});
  await ctx.ensureObservedArchiveForDate(date);
  const frames = series(ctx, date);
  const at = iso => frames.find(row => row.timeUtc === iso);
  assert.equal(at('2026-11-01T05:30:00.000Z').navd88StageFt, 1);
  assert.equal(at('2026-11-01T06:30:00.000Z').navd88StageFt, 3);
  assert.equal(at('2026-11-01T06:15:00.000Z').navd88StageFt, 2.3);
  assert.equal(at('2026-11-01T06:15:00.000Z').observationQuality, 'I');
  assert.equal(at('2026-11-01T05:45:00.000Z'), undefined);
  ctx.currentTimelineIntervalMinutes = 60;
  assert.equal(series(ctx, date)[0].source, 'hourly-max');
  assert.equal(ctx.getQuarterHourExportEntries(date)[0].navd88StageFt, 1);
  ctx.currentTimelineIntervalMinutes = 1440;
  assert.equal(series(ctx, date)[0].source, 'hourly-max');
});

test('a mismatched shard falls back to NOAA Sandy Hook once per requested date', async () => {
  const date = '2026-07-01';
  const calls = [];
  const ctx = harness(async url => {
    if (url.includes('/gauge-history/')) return archive({[date]: [pair('2026-07-02T03:30Z', 9)]}, 'foreign-site');
    calls.push(new URL(url));
    return {metadata: {id: site}, data: [{v: '5.475', t: '2026-07-02 03:30'}]};
  });
  await Promise.all([ctx.ensureObservedArchiveForDate(date), ctx.ensureObservedArchiveForDate(date)]);
  const rows = series(ctx, date);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].hostname, 'api.tidesandcurrents.noaa.gov');
  const params = calls[1].searchParams;
  assert.equal(params.get('begin_date'), '20260701 04:00');
  assert.equal(params.get('end_date'), '20260702 03:59');
  assert.equal(params.get('station'), site);
  assert.equal(params.get('time_zone'), 'gmt');
  assert.equal(params.get('units'), 'english');
  assert.equal(params.get('datum'), 'MLLW');
  assert.equal(params.get('product'), 'water_level');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].navd88StageFt, 2.66);
  assert.equal(rows[0].displayTimeEST, '2026-07-01T23:30');
});

test('recent backfill requests NOAA in UTC and uses identical rounding, clipping and spike rules', async () => {
  const calls = [];
  const ctx = harness(async url => {
    calls.push(new URL(url));
    return {metadata: {id: site}, data: [
      {t: '2026-11-01 03:54', v: '5.00'},
      {t: '2026-11-01 05:30', v: '2.815'},
      {t: '2026-11-01 06:30', v: '2.666'},
      {t: '2026-11-01 06:36', v: '9.70'},
      {t: '2026-11-01 06:42', v: '2.55'},
      {t: '2026-11-01 06:48', v: ''},
      {t: '2026-11-01 06:54', v: '-999999'},
      {t: '2026-11-01 07:00', v: '2.50'},
      {t: '2026-11-01 07:00', v: '3.50'},
      {t: '2026-11-02 05:00', v: '6.20'}
    ]};
  });
  const days = await ctx.fetchRecentUsgsObservedDays('2026-11-01', '2026-11-01');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.get('begin_date'), '20261101 04:00');
  assert.equal(calls[0].searchParams.get('end_date'), '20261102 04:59');
  assert.equal(days.length, 1);
  assert.equal(days[0].source, 'noaa-coops-water-level');
  assert.deepEqual(Array.from(days[0].hours, r => r.navd88StageFt), [0, -0.15, -0.27]);
  assert.ok(days[0].hours.every(row => row.source === days[0].source && row.sourceStationId === site));
  assert.equal(days[0].rejectedLiveSampleTimes.length, 1);
});

test('live backfill rejects a different NOAA gauge', async () => {
  const ctx = harness(async () => ({metadata: {id: '8531804'}, data: [{t: '2026-07-01 12:00', v: '5'}]}));
  assert.equal((await ctx.fetchRecentUsgsObservedDays('2026-07-01', '2026-07-01')).length, 0);
});

test('an unavailable gauge leaves the quarter-hour empty and retains the archived hourly maximum', async () => {
  const ctx = harness(async () => {throw new Error('Network unavailable');});
  await ctx.ensureObservedArchiveForDate('2026-07-01');
  assert.equal(series(ctx, '2026-07-01').length, 0);
  ctx.currentTimelineIntervalMinutes = 60;
  assert.equal(series(ctx, '2026-07-01')[0].navd88StageFt, 7);
});


test('the canonical second pass and export preserve a 36-minute gauge outage', async () => {
  const date = '2026-11-26';
  const compact = archive({[date]: ['23:00', '23:06', '23:42', '23:48'].map((t, i) =>
    pair(`${date}T${t}Z`, 1 + i / 4))});
  const ctx = harness(async url => url.includes('/gauge-history/') ? compact : {metadata: {id: site}, data: []}, true);
  await ctx.ensureObservedArchiveForDate(date);
  const frames = series(ctx, date);
  const at = minute => frames.find(row => row.timeUtc === `${date}T23:${minute}:00.000Z`);
  assert.equal(at('00').observationQuality, 'M');
  assert.equal(at('15').isMissingTimelineFrame, true);
  assert.equal(at('30').isMissingTimelineFrame, true);
  assert.equal(at('45').observationQuality, 'I');
  assert.equal(at('45').navd88StageFt, 1.625);
  assert.doesNotMatch(ctx.formatTimelineBubbleText(at('45')), /Interpolated/);
  assert.doesNotMatch(ctx.formatTimelineBubbleText(at('00')), /Interpolated/);
  const range = {startMs: Date.parse(`${date}T23:00Z`), endMs: Date.parse(`${date}T23:45Z`)};
  const rows = ctx.getQuarterHourExportEntries([{observedDate: date, exportSourceMode: 'observed'}], range);
  assert.deepEqual(Array.from(rows, row => row.timeUtc.slice(11, 16)), ['23:00', '23:45']);
});
