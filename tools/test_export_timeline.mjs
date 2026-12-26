// Run from a checkout with node tools/test_export_timeline.mjs.
// MAPPER_TEST_INDEX can target an assembled release in a separate folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';

const index = process.env.MAPPER_TEST_INDEX
  ? pathToFileURL(process.env.MAPPER_TEST_INDEX) : new URL('../index.html', import.meta.url);
const runtime = fs.readFileSync(new URL('assets/fleet/runtime.js', index), 'utf8');
const scenarios = ['assets/town-features/return-intervals.json',
  'assets/highlands-data/return-intervals.json', 'return_intervals.json']
  .map(file => new URL(file, index)).find(file => fs.existsSync(file));
assert(scenarios, 'Missing municipal return-interval series');
const data = JSON.parse(fs.readFileSync(scenarios, 'utf8'));
const ctx = vm.createContext({
  TOWN_CONFIG:{exportSlug:'client-map'},getDownloadAspectValue:()=> '1:1',currentOverlayMode:'depth',
  Date, currentDataMode: 'return-interval', returnIntervalData: data,
  MINOR_FLOOD_FT: 3, MODERATE_FLOOD_FT: 4, MAJOR_FLOOD_FT: 6,
  selectedObservedDate: '', format: 'gif', minutes: 60,
  getTimelineIntervalMinutes: () => ctx.minutes,
  getDownloadFormatValue: () => ctx.format,
  getDownloadIntervalValue: () => ({15:'15min', 60:'hourly', 1440:'daily'})[ctx.minutes],
  getDownloadScopeValue: () => 'range',
  getDownloadRangeRequest: () => ctx.range
});
const definitions = runtime.match(/const MONTH_NAMES = [^\n]+;[\s\S]*?const NY_PARTS_FORMATTER = [\s\S]*?\n    \}\);/);
assert(definitions, 'Missing New York clock format');
vm.runInContext(definitions[0], ctx);
const labels = runtime.match(/const FORECAST_SCENARIOS = \{[\s\S]*?\n    \};/);
assert(labels,'Missing forecast scenarios');
vm.runInContext(labels[0],ctx);
const limits = runtime.match(/const EXPORT_RANGE_MAX_HOURS = [\s\S]*?const EXPORT_INTERVALS = \{[\s\S]*?\n    \};/);
assert(limits, 'Missing per-file export limits');
vm.runInContext(limits[0],ctx);
for (const name of [
  'getForecastScenarioConfig','getForecastScenarioLabel','getExportBaseName',
  'getDownloadIntervalConfig','getDownloadFrameLimit','getForecastScenarioHours','getActiveForecastHours',
  'getForecastExportEntries','getCurrentForecastExportRange','getDownloadArchiveBounds','validateDownloadRangeForExport',
  'getObservedRangeExportEntries','getObservedExportDayIndex','getExportAvailabilityDayMap','getExportDayKeyFromDate',
  'getExportAvailabilityBounds','getExportAvailabilityMonthMap','getExportAvailabilityBoundsForDays',
  'formatFixedESTFromUtc','buildForecastDisplaySeries','buildForecastCanonicalSeries','sampleCanonicalHydraulicSeries',
  'makeInterpolatedTimelineEntry','makeMissingTimelineEntry','buildDailyMaximumSeries','getExportMonthKey',
  'pad2','getNyParts','formatNyLocalIso','getLocalNyDateCandidates',
  'parseStoredLocalNyToDate','parseStoredESTToDate','getEntryESTDate','entryTimeMs','getTimelineDisplayDate',
  'normalizeStageValue','getRawStageValue','getStageValue','findClosestEntryIndex',
  'getHydraulicFrameMinutes','findHydraulicCrestIndex','getHydraulicElapsedMinutes',
  'inferHydraulicPhaseForIndex','annotateHydraulicSeries','getReturnIntervalStormLabel',
  'formatReturnStormOffset','getCurrentExportSourceMode','getReturnIntervalExportEntries',
  'getCurrentSelectionExportRange','getDownloadCurrentEntry','getDownloadSourceEntries',
  'getDownloadFrameItemFromEntry','getDownloadFrameItems','getDownloadRangeSummaryFrameCount',
  'stormDayIndex','buildReturnIntervalDisplaySeries','buildReturnIntervalDailyMaximumSeries',
  'setTimelineSlotFields','detectSeriesResolutionMinutes','buildQuarterHourTimelineSeries',
  'getQuarterHourExportEntries','findClosestExportEntryForSlot','isModeledExportHour',
  'buildHourlyRangeFrameItems','buildQuarterHourRangeFrameItems','buildDailyMaximumRangeFrameItems',
  'buildExportRangeFrameItems','getSafeFrameStamp','getExportFrameDateTimeText','formatSelectedObservedDate',
  'formatTopTideDateLabelFromDateKey','formatTopTideDateLabelFromEntry'
]) {
  const match = runtime.match(new RegExp('^ *(?:async )?function '+name+'\\([\\s\\S]*?\\n    }', 'm'));
  assert(match, 'Missing '+name);
  vm.runInContext(match[0], ctx, {filename: 'runtime.js#'+name});
}

function selectRange(firstDate, lastDate) {
  ctx.range = {startMs:+firstDate,endMs:+lastDate,startDate:firstDate,endDate:lastDate,durationMs:lastDate-firstDate};
}
function selectDefault() {
  const {firstDate,lastDate} = ctx.getCurrentSelectionExportRange();
  selectRange(firstDate, lastDate);
  return ctx.getDownloadFrameItems();
}

assert.equal(data.windowHours, 24);
assert(data.intervals.length);
let frames = 0;
for (const event of data.intervals) {
  ctx.currentReturnIntervalYears = event.years;
  ctx.currentRawSeriesHours = event.series15min;
  assert.equal(ctx.currentRawSeriesHours.length,97);
  for (const [minutes,n] of [[60,25],[15,97],[1440,1]]) {
    ctx.minutes = minutes;
    ctx.currentSeriesHours = ctx.buildReturnIntervalDisplaySeries();
    ctx.currentHourIndex = Math.floor(n / 2);
    ctx.format = 'gif';
    const items = selectDefault();
    assert.equal(ctx.currentSeriesHours.length,n);
    assert.equal(items.length,n);
    assert.equal(ctx.getDownloadRangeSummaryFrameCount(ctx.range),n);
    const stamps = new Set();
    for (const [i,item] of items.entries()) {
      const entry = item.entry;
      const displayed = ctx.currentSeriesHours[i];
      assert.equal(item.mode, 'return-interval');
      assert.equal(entry.returnIntervalYears, event.years);
      assert.equal(ctx.entryTimeMs(entry),ctx.entryTimeMs(displayed));
      assert.equal(ctx.getStageValue(entry),ctx.getStageValue(displayed));
      assert.equal(entry.offsetHours,(i-Math.floor(n/2))*minutes/60);
      assert.equal(entry.hydraulicPhase, displayed.hydraulicPhase);
      assert.equal(ctx.stormDayIndex(entry.offsetHours,data.windowHours/2),0);
      assert.equal(item.series.length,97);
      assert.equal(ctx.entryTimeMs(item.series[item.index]),ctx.entryTimeMs(entry));
      const caption = ctx.getExportFrameDateTimeText(entry);
      assert.match(caption, /-Year Storm · /);
      assert.doesNotMatch(caption, /(?:19|20)\d\d-/);
      stamps.add(ctx.getSafeFrameStamp(entry,i));
      frames++;
    }
    assert.equal(stamps.size,n);
    const peak = items[Math.floor(n/2)].entry;
    assert.match(ctx.getExportFrameDateTimeText(peak),/Storm peak/);
    if (minutes === 1440) {
      assert.equal(peak.syntheticStormDay,1);
      assert.equal(ctx.getStageValue(peak),Math.max(...event.series15min.map(ctx.getStageValue)));
    }
    // A still retains the exact displayed entry, including a daily composite.
    ctx.format = 'png';
    const still = selectDefault();
    assert.equal(still.length,1);
    assert.equal(still[0].entry.offsetHours,0);
    assert.equal(still[0].entry.isDailyMaximum,peak.isDailyMaximum);
    assert.equal(ctx.getDownloadRangeSummaryFrameCount(ctx.range),1);
  }
  // Hourly selection after editing off-hour endpoints uses whole storm offsets.
  ctx.minutes = 60;
  ctx.format = 'gif';
  selectRange(...[41,55].map(i => ctx.getEntryESTDate(event.series15min[i])));
  assert.deepEqual(Array.from(ctx.getDownloadFrameItems(),x=>x.entry.offsetHours),[-1,0,1]);
  assert.equal(ctx.getDownloadRangeSummaryFrameCount(ctx.range),3);
}
const repeated = Array.from(ctx.getLocalNyDateCandidates('2026-11-01T01:00'),d=>({timeUtc:d.toISOString()}));
assert.equal(repeated.length,2);
assert.equal(ctx.getLocalNyDateCandidates('2026-03-08T02:00').length,0);
assert.match(ctx.getExportFrameDateTimeText(repeated[0]),/1 AM EDT/);
assert.match(ctx.getExportFrameDateTimeText(repeated[1]),/1 AM EST/);
assert.notEqual(ctx.getSafeFrameStamp(repeated[0],0),ctx.getSafeFrameStamp(repeated[1],1));
const observed = {timeUtc:'2026-10-01T09:00:00Z',observationTimeUtc:'2026-10-01T09:06:00Z'};
assert.match(ctx.getExportFrameDateTimeText(observed),/5:06 AM/);
assert.equal(ctx.getSafeFrameStamp(observed,0),'2026-10-01t09-06-00z');
assert.equal(ctx.getSafeFrameStamp({...observed,isInterpolatedTimelineFrame:true},0),'2026-10-01t09-00-00z');
const dateOnly = {observedDate:'1962-03-07',timeUtc:'1962-03-07T17:00:00Z'};
assert.equal(ctx.getSafeFrameStamp({...dateOnly,isDailyPeakOnly:true},0),'1962-03-07');
assert.equal(ctx.getExportFrameDateTimeText({...dateOnly,isDailyPeakOnly:true}),'Mar 7, 1962 · Peak time unknown');
assert.equal(ctx.getExportFrameDateTimeText({...dateOnly,topTideDateOnly:true}),'Mar 7, 1962');
console.log('PASS',data.intervals.length,'modeled storms with',frames,
  'timed export frames, exact stills, edited ranges, measured peaks and New York clock changes.');

// The picker must expose the entire published forecast. The limit applies
// only to the wire format for a single file, including both endpoints.
const hour=3600000;
const reading=new Date('1990-01-01T12:00:00Z');
ctx.currentDataMode='forecast';
ctx.getObservedDays=()=>[];
ctx.getObservedArchiveDateBounds=()=>({firstDate:reading,lastDate:reading});
ctx.physicsForecastApplies=()=>false;
let checked=0;
for (const [cycle,total] of [
  ['2026-12-26T13:00:00Z',85], ['2026-12-26T13:00:00Z',144],
  ['2026-03-05T15:00:00Z',144], ['2026-10-29T14:00:00Z',144]
]) {
  const origin=Date.parse(cycle);
  const at=h=>new Date(origin+h*hour);
  const end=at(total-1);
  const scenarioForecasts={};
  for (const [scenario,adjust] of [['mean',0],['lowEnd',-1],['highEnd',1]]) {
    const hours=Array.from({length:total},(_,i)=>({
      timeUtc:at(i).toISOString(),navd88StageFt:adjust+Number((4*Math.sin(i*Math.PI/6)).toFixed(4))
    }));
    scenarioForecasts[scenario]={hours};
  }
  ctx.forecastData={scenarioForecasts,hours:scenarioForecasts.mean.hours};
  for(const scenario of Object.keys(scenarioForecasts)) {
    ctx.currentForecastScenario=scenario;
    ctx.currentRawSeriesHours=ctx.getActiveForecastHours();
    ctx.exportAvailabilityDayMapCache=ctx.exportAvailabilityBoundsCache=null;
    ctx.exportAvailabilityMonthMapCache=ctx.observedExportDayIndexCache=null;
    const calendar=ctx.getExportAvailabilityDayMap();
    const finalDate=ctx.getExportDayKeyFromDate(end);
    assert.equal(calendar.get(finalDate)?.forecast,true,'Missing end of '+cycle);
    assert.equal([...calendar.values()].reduce((a,m)=>a+m.count,0),total);
    assert(ctx.getExportAvailabilityMonthMap().has(finalDate.slice(0,7)));
    assert(+ctx.getExportAvailabilityBounds().lastDate>=+end);
    assert.equal(+ctx.getDownloadArchiveBounds().lastDate,+end);
    assert.equal(+ctx.getCurrentForecastExportRange().lastDate,+at(84));
    for (const [minutes,limit] of [[60,85],[15,337],[1440,5]]) {
      ctx.minutes=minutes;
      ctx.currentSeriesHours=ctx.buildForecastDisplaySeries();
      assert.equal(ctx.getDownloadFrameLimit(),limit);
      const daily=minutes===1440;
      if(!daily)assert.equal(ctx.currentSeriesHours.length,(total-1)*60/minutes+1);
      ctx.currentHourIndex=0;
      ctx.format='gif';
      const seeded=selectDefault();
      assert(ctx.range.durationMs<=84*hour);
      if(!daily)assert.equal(seeded.length,limit);
      assert.equal(ctx.validateDownloadRangeForExport().ok,true);
      if(total>85) {
        selectRange(at(0),end);
        const invalid=ctx.validateDownloadRangeForExport();
        assert.equal(invalid.reason,'range-too-long');
        assert.match(invalid.message,/84 hours.*[Ss]plit/);
        selectRange(at(total-85.25),end);
        assert.equal(ctx.validateDownloadRangeForExport().reason,'range-too-long');
      }
      selectRange(at(total-2),at(total));
      assert.equal(ctx.validateDownloadRangeForExport().reason,'outside-data');
      selectRange(at(total-1),at(total-2));
      assert.equal(ctx.validateDownloadRangeForExport().reason,'invalid-order');
      for(const format of ['png','gif']) {
        ctx.format=format;
        selectRange(at(total-85),end);
        assert.equal(ctx.validateDownloadRangeForExport().ok,true);
        const items=ctx.getDownloadFrameItems();
        assert(items.length<=limit);
        const label={lowEnd:'Best Case',mean:'Likely',highEnd:'Worst Case'}[scenario];
        assert(items.every(item=>item.entry.exportForecastLabel===label));
        const stem=ctx.getExportBaseName(items);
        assert(stem.includes('forecast-'+label.toLowerCase().replace(' ','-')+'-flood-depth-'));
        const startStamp=ctx.getSafeFrameStamp(items[0].entry,0);
        const endStamp=ctx.getSafeFrameStamp(items.at(-1).entry,items.length-1);
        assert(stem.endsWith('-'+startStamp+'-to-'+endStamp));
        if(!daily)assert.match(stem,/-\d{4}-\d\d-\d\dt\d\d-\d\d-\d\dz$/);
        assert.notEqual(stem,ctx.getExportBaseName(items.slice(1)));
        assert.equal(ctx.getExportBaseName(items.slice(0,1)).endsWith(startStamp),format==='gif');
        assert.equal(items.length,ctx.getDownloadRangeSummaryFrameCount(ctx.range));
        if(!daily)assert.equal(items.length,limit);
        const stamps=new Set();
        for(const [i,item] of items.entries()) {
          const time=ctx.entryTimeMs(item.entry);
          assert.equal(item.mode,'forecast');
          assert(time>=ctx.range.startMs&&time<=ctx.range.endMs);
          if(!daily)assert.equal(time,ctx.range.startMs+i*minutes*60000);
          else assert(item.entry.isDailyMaximum);
          assert.equal(ctx.getStageValue(item.entry),ctx.getStageValue(item.series[item.index]));
          assert.equal(ctx.entryTimeMs(item.series[item.index]),time);
          stamps.add(ctx.getSafeFrameStamp(item.entry,i));
          checked++;
        }
        assert.equal(stamps.size,items.length);
        if(!daily){
          assert.equal(ctx.entryTimeMs(items.at(-1).entry),+end);
          assert.equal(ctx.getStageValue(items.at(-1).entry),ctx.getStageValue(ctx.currentRawSeriesHours.at(-1)));
        }
      }
      ctx.currentHourIndex=ctx.currentSeriesHours.length-1;
      ctx.format='png';
      const still=selectDefault();
      assert.equal(still.length,1);
      assert.equal(ctx.entryTimeMs(still[0].entry),ctx.entryTimeMs(ctx.currentSeriesHours.at(-1)));
      assert.equal(ctx.getStageValue(still[0].entry),ctx.getStageValue(ctx.currentSeriesHours.at(-1)));
    }
  }
}
console.log('PASS',checked,'forecast frames across 85- and 144-hour calendars, late ranges, daily peaks, three scenarios, DST and New Year.');
