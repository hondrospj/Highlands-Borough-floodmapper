import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const config = JSON.parse(index.match(/<template id="floodmapperTownData">([\s\S]+?)<\/template>/)[1]);
const script = id => index.match(new RegExp('<script id="' + id + '">([\\s\\S]+?)</script>'))[1];
const startup = script('floodmapper-early-forecast');
const producer = fs.readFileSync(new URL('./highlands_hydraulics/forecast_source.cjs',import.meta.url),'utf8');
const reload = script('floodmapper-v41-reload');
const issue = Date.parse('2026-11-24T06:00:00Z');
const hour = 3600000;
const formatTime = time => new Date(time).toISOString();
const v41Url = 'https://hondrospj.github.io/statewide-service/data/v41_forecasts_mllw.json';
const petssUrl = 'https://fixture.example/highlands/forecast.json';
const localPetss = JSON.parse(fs.readFileSync(new URL('../forecast.json', import.meta.url), 'utf8'));

assert.equal(config.site.petssGaugeId, '8531680');
assert.equal(config.site.noaaGaugeId, '8531680');
assert.equal(config.site.usgsGaugeId, '8531680');
assert.equal(config.site.gaugeAgency, 'NOAA');
assert.equal(config.site.gaugeName, 'Sandy Hook');
assert.equal(config.datums.navd88OffsetFromMllwFt, -2.82);
assert.deepEqual(config.thresholds.mllw, {minor: 6.7, moderate: 7.7, major: 8.7});
assert.deepEqual(config.thresholds.navd88, {minor: 3.88, moderate: 4.88, major: 5.88});

const sandyHook = {
  station_id: '8531680',
  gauge_id: '8531680',
  gauge_agency: 'NOAA',
  navd88_to_mllw_ft: 2.82,
  datum: 'MLLW',
  model_time_utc: formatTime(issue),
  forecast_hours: 144,
  physical_paths: 103,
  through_utc: formatTime(issue + 144 * hour),
  forecast_receipt_sha256: 'a'.repeat(64),
  points: Array.from({length: 144}, (_, index) => ({
    t: formatTime(issue + (index + 1) * hour),
    fcst: 6.4084,
    tide: 5.3,
    source_twl10p: 6.0757,
    source_twl90p: 6.6641,
  })),
};
const originalFeed = {
  source: "ShorelySafe v41",
  physical_paths:103, eps_control:"ifs:00",
  family_weights:{ifs:.25, eps:.25, aifs:.25, aifs_ens:.25},
  family_paths:{ifs:1, eps:50, aifs:1, aifs_ens:51},
  family_issues_utc:{ifs:formatTime(issue), eps:formatTime(issue), aifs:formatTime(issue), aifs_ens:formatTime(issue)},
  schema_version: 1,
  model_version: 'v41',
  model_time_utc: formatTime(issue),
  generated_utc: formatTime(issue + 8 * hour),
  datum: 'MLLW',
  units: 'ft',
  forecast_statistic: 'ensemble_mean',
  stations: {
    '8531680': sandyHook,
    '8531804': {...sandyHook, station_id: '8531804', gauge_id: '01407600',
      gauge_agency: 'USGS', navd88_to_mllw_ft: 2.13},
  },
};

async function start({ mutate, now = issue + 8.5 * hour, outage = false, petss = localPetss } = {}) {
  const feed = structuredClone(originalFeed);
  mutate?.(feed);
  const window = {location: {href:'https://fixture.example/highlands/'}, setTimeout, clearTimeout};
  const requests = [];
  class TestDate extends Date {
    static now() { return now; }
  }
  const ctx = vm.createContext({
    window, URL, AbortController, AbortSignal, setTimeout, clearTimeout, Date: TestDate, module:{exports:{}},require:{},
    document: {getElementById: () => ({content: {textContent: JSON.stringify(config)}})},
    console: {warn() {}},
    fetch: async url => {
      const requested = new URL(url);
      assert.equal(requested.origin+requested.pathname, v41Url);
      assert.ok(requested.searchParams.has("v"));
      requests.push(v41Url);
      return {ok: url === petssUrl || !outage, status: 503,
        json: async () => url === petssUrl ? petss : feed};
    },
  });
  vm.runInContext(producer,ctx);
  const data = await ctx.module.exports.selectForecast(config, async () => {
    requests.push(petssUrl);
    return petss;
  },ctx.fetch);
  if (data !== petss) {
    const initialization = Object.fromEntries(Object.keys(data.scenarioForecasts)
      .map(name => [name, {stationId: '8531680'}]));
    const pack = {version:1,run:'a'.repeat(24),frames:{},forecast:data,initialization,
      ...config.overlays.worldFileRasterSize, queryWidth:768,queryHeight:1004};
    for(const scenario of ["mean","lowEnd","highEnd"]) for(let n=0;n<573;n++){
      const hash="e".repeat(24);
      pack.frames[scenario+"/"+((issue+hour)/1000+n*900)]={depth:hash,dynamic:hash,query:hash};
    }
    ctx.fetch = async input => {
      assert.equal(new URL(input).pathname,'/highlands/assets/highlands-forecast/current.json');
      return {ok:true,json:async()=>structuredClone(pack)};
    };
    vm.runInContext(startup,ctx);
    const result = await window.floodmapperStartupForecast.request;
    assert.ifError(result.error);
    assert.equal(result.data.scenarioForecasts.mean.hours[0].highlandsForecastRun,pack.run);
    for (const [key,value] of [['variant','geps20'],['weatherPaths',124],['replay',true],['issued_crest_hold',{}]]) {
      const original=pack.forecast;
      pack.forecast={...original,[key]:value};
      await assert.rejects(window.floodmapperLoadTownForecast(),/144/);
      pack.forecast=original;
    }
    const last=Object.keys(pack.frames).at(-1);
    const expected=pack.frames[last];
    delete pack.frames[last];
    await assert.rejects(window.floodmapperLoadTownForecast(),/144/);
    pack.frames[last]={...expected,query:'bad'};
    await assert.rejects(window.floodmapperLoadTownForecast(),/Missing/);
    pack.frames[last]=expected;
    pack.width++;
    await assert.rejects(window.floodmapperLoadTownForecast(),/incompatible/);
    pack.width--;
  }
  return {ctx,data,petss,requests};
}

const {ctx, data, petss, requests} = await start();
assert.equal(data.sourceType, 'SHORELYSAFE_V41_WEIGHTED_ECMWF_103_PATHS');
assert.equal(data.sourceCycleUtc, formatTime(issue));
assert.equal(data.usgsGaugeId, '8531680');
assert.equal(data.noaaGaugeId, '8531680');
assert.equal(data.stationId, '8531680');
assert.equal(data.gaugeAgency, 'NOAA');
assert.equal(data.gaugeName, 'Sandy Hook');
assert.equal(data.weatherPaths, 103);
assert.equal(data.forecastStartUtc, formatTime(issue + 1 * hour));
assert.equal(data.forecastEndUtc, formatTime(issue + 144 * hour));
for (const [scenario, navd, mllw] of [
  ['mean', 3.5884, 6.4084], ['lowEnd', 3.2557, 6.0757], ['highEnd', 3.8441, 6.6641],
]) {
  const rows = data.scenarioForecasts[scenario].hours;
  assert.equal(rows.length, 144);
  const thursday = rows.find(row => row.timeUtc === '2026-11-26T15:00:00.000Z');
  assert.equal(thursday.navd88StageFt, navd);
  assert.equal(thursday.mllwStageFt, mllw);
}
assert.deepEqual(requests, [v41Url]);
const { validateForecastWindow } = ctx.module.exports;
validateForecastWindow(data);
const incomplete = structuredClone(data);
incomplete.scenarioForecasts.lowEnd.hours.pop();
assert.throws(() => validateForecastWindow(incomplete), /lowEnd/);
const shifted = structuredClone(data);
shifted.scenarioForecasts.highEnd.hours[24].timeUtc = shifted.scenarioForecasts.highEnd.hours[23].timeUtc;
assert.throws(() => validateForecastWindow(shifted), /highEnd/);
const wrongDatum = structuredClone(data);
wrongDatum.scenarioForecasts.mean.hours[0].navd88StageFt += 0.69;
assert.throws(() => validateForecastWindow(wrongDatum), /mean/);
assert.throws(() => validateForecastWindow({...data, forecastEndUtc:formatTime(issue + 105 * hour)}), /144/);

ctx.FORECAST_URL = petssUrl;
ctx.forecastData = data;
const localSite = vm.runInNewContext(
  fs.readFileSync(new URL('../assets/fleet/site.js', import.meta.url), 'utf8') + '\nwindow.floodMapperSite;',
  {window: {}}
);
assert.equal(localSite.name, 'highlands');
assert.equal(localSite.maxForecastAgeHours, 18);
ctx.HELP_COPY = localSite.help;
ctx.physicsManifestMatchesForecastCycle = () => true;
ctx.fetchJson = async url => url === petssUrl ? data : petss;
delete ctx.window.floodmapperStartupForecast;
vm.runInContext(reload, ctx);
assert.equal(ctx.physicsManifestMatchesForecastCycle({}), false);
assert.match(ctx.HELP_COPY.forecastType.body, /ShorelySafe V41/);
assert.equal((await ctx.fetchJson(petssUrl, {cache: 'no-cache'})).sourceCycleUtc, formatTime(issue));
assert.deepEqual(requests, [v41Url]);
ctx.forecastData = petss;
assert.equal(ctx.physicsManifestMatchesForecastCycle({}), true);
// Loading a historical test object must not advertise an alternate forecast provider.
assert.doesNotMatch(ctx.HELP_COPY.forecastType.body, /PETSS|GEPS/i);
assert.match(ctx.HELP_COPY.forecastType.body, /IFS, EPS, AIFS and AIFS ENS 25% each/);
assert.match(ctx.HELP_COPY.forecastType.body, /144 hours/);

for (const failed of [
  {mutate: feed => delete feed.stations['8531680']},
  {mutate: feed => { feed.stations['8531680'] = feed.stations['8531804']; }},
  {mutate: feed => { feed.stations['8531680'].gauge_id = '01407600'; }},
  {mutate: feed => { feed.stations['8531680'].gauge_agency = 'USGS'; }},
  {mutate: feed => { feed.stations['8531680'].navd88_to_mllw_ft = 2.13; }},
  {mutate: feed => { feed.stations['8531680'].points[15].t = formatTime(issue + 15 * hour); }},
  {mutate: feed => { feed.stations['8531680'].points[15].source_twl10p = 8; }},
  {now: issue + 18 * hour + 1},
  {outage: true},
]) {
  await assert.rejects(start(failed));
}

for (const mismatch of [
  {stationId: '8531804'}, {noaaGaugeId: '8531804'}, {usgsGaugeId: '01407600'},
  {gaugeAgency: 'USGS'}, {gaugeName: 'Sea Bright'}, {navd88OffsetFromMllwFt: -2.13},
  {sourceType:'other'}, {weatherPaths:124}, {forecastReceiptSha256:''},
]) {
  assert.throws(() => validateForecastWindow({...data,...mismatch}));
}

console.log('Highlands Sandy Hook V41 station, datum, three scenarios, reload and fail-closed forecast verified.');
