const test = require("node:test");
const assert = require("node:assert/strict");
const { selectForecast, validateForecastWindow } = require("../tools/highlands_hydraulics/forecast_source.cjs");
const { needsRefresh } = require("../tools/highlands_hydraulics/check_published_cycle.cjs");
const { config } = require("../tools/app/town-profile.json");

const hour = 3600000;
const midnight = Date.parse("2026-12-22T00:00:00Z");
const iso = offset => new Date(midnight + offset * hour).toISOString();
const gauge = {
  stationId: "8531680", noaaGaugeId: "8531680", usgsGaugeId: "8531680",
  gaugeAgency: "NOAA", gaugeName: "Sandy Hook", navd88OffsetFromMllwFt: -2.82,
  sourceDatum: "MLLW", mapDatum: "NAVD88"
};

function fixture(offset, geps) {
  const model_time_utc = iso(offset);
  const family_paths = { ifs: 1, aifs: 1, eps: 50, aifs_ens: 51, geps: 21 };
  const perFamily = value => Object.fromEntries(Object.keys(family_paths).map(name => [name, value]));
  return {
    schema_version: 1, source: "ShorelySafe v41", model_version: "v41", model_time_utc, generated_utc: iso(offset + 8),
    datum: "MLLW", units: "ft", forecast_statistic: "ensemble_mean",
    physical_paths:103, eps_control:"ifs:00",
    family_weights:{ifs:.25, eps:.25, aifs:.25, aifs_ens:.25},
    family_paths:{ifs:1, eps:50, aifs:1, aifs_ens:51},
    family_issues_utc:{ifs:model_time_utc, eps:model_time_utc, aifs:model_time_utc, aifs_ens:model_time_utc},
    ...(geps ? {
      variant: "geps20", replay: false, physical_paths: 124, geps_cycle_policy: "same_cycle",
      family_paths, family_weights: perFamily(0.2), family_issues_utc: perFamily(model_time_utc)
    } : {}),
    stations: {
      "8531680": {
        station_id: "8531680", gauge_id: "8531680", gauge_agency: "NOAA",
        datum: "MLLW", navd88_to_mllw_ft: 2.82, model_time_utc,
        forecast_hours: 144, physical_paths: geps ? 124 : 103, through_utc: iso(offset + 144),
        forecast_receipt_sha256: "a".repeat(64),
        points: Array.from({length: 144}, (_, i) => ({
          t: iso(offset + i + 1), fcst: 4, tide: 3, source_twl10p: 3.5, source_twl90p: 4.5
        }))
      }
    }
  };
}

async function read(primary) {
  let requests=0;
  const data = await selectForecast(config, () => assert.fail("Unexpected fallback"), async url=>{
    assert.equal(new URL(url).pathname,"/statewide-service/data/v41_forecasts_mllw.json");
    requests++;
    return {ok:true, json:async()=>primary};
  });
  assert.equal(requests,1);
  return data;
}

for (const primaryHour of [0, 6, 12, 18]) {
  test("uses exactly one 144-hour European release at " + primaryHour + "Z", async t => {
    t.mock.method(Date, "now", () => midnight + (primaryHour+9)*hour);
    const data = await read(fixture(primaryHour, false));
    validateForecastWindow(data);
    for (const [key, value] of Object.entries(gauge)) assert.equal(data[key], value, key);
    assert.equal(data.hours[0].navd88StageFt, 1.18);
    assert.equal(data.scenarioForecasts.lowEnd.hours[0].navd88StageFt, 0.68);
    assert.equal(data.scenarioForecasts.highEnd.hours[0].navd88StageFt, 1.68);
    assert.equal(data.hours[0].tideMllwFt, 3);
    assert.equal(data.weatherPaths,103);
    assert.equal(data.sourceCycleUtc,iso(primaryHour));
    assert.equal(Date.parse(data.forecastStartUtc),Date.parse(iso(primaryHour+1)));
    assert.equal(Date.parse(data.forecastEndUtc),Date.parse(iso(primaryHour+144)));
    assert.equal(data.hours.length,144);
    await assert.rejects(read(fixture(primaryHour,true)));
  });
}

test("replace a truncated or five-family run even at the same issue and reject rollbacks", async t => {
  t.mock.method(Date,"now",()=>midnight+15*hour);
  const source=await read(fixture(6,false));
  assert.equal(needsRefresh(source,{...gauge,sourceCycleUtc:iso(0),issuedUtc:iso(16)}),true);
  assert.equal(needsRefresh(source,{...gauge,petssCycleUtc:iso(0)}),true);
  assert.equal(needsRefresh(source,{...source,weatherPaths:124}),true);
  assert.equal(needsRefresh(source,{...source,hours:source.hours.slice(0,85)}),true);
  assert.equal(needsRefresh(source,{...source,issuedUtc:iso(13)}),true);
  assert.equal(needsRefresh(source,{...source}),false);
  assert.equal(needsRefresh(source,{...gauge,sourceCycleUtc:iso(12)}),false);
  assert.throws(()=>needsRefresh(source,gauge),/invalid model cycle/);
  for (const mismatch of [
    {stationId:"8531804"},{usgsGaugeId:"01407600"},{noaaGaugeId:"8531804"},
    {gaugeAgency:"USGS"},{navd88OffsetFromMllwFt:-2.13},{mapDatum:"MLLW"}
  ]){
    assert.throws(()=>needsRefresh(source,{...source,...mismatch}),/Sandy Hook/);
    assert.throws(()=>needsRefresh({...source,...mismatch},source),/Sandy Hook/);
  }
});

test("reject held crests, mixed families, invalid grids and stale forecasts", async t=>{
  t.mock.method(Date,"now",()=>midnight+9*hour);
  for(const mutate of [
    f=>f.stations["8531680"].issued_crest_hold=true,
    f=>delete f.family_paths,
    f=>delete f.family_issues_utc,
    f=>delete f.family_weights,
    f=>f.stations["8531680"].variant="geps20",
    f=>f.stations["8531680"].v41_family_weights={geps:1},
    f=>f.stations["8531680"].replay=true,
    f=>f.family_weights={ifs:0.4,eps:0.2,aifs:0.2,aifs_ens:0.2},
    f=>f.stations["8531680"].points.pop(),
    f=>f.family_issues_utc={ifs:iso(0),eps:iso(-6),aifs:iso(0),aifs_ens:iso(0)},
    f=>f.variant="geps20", f=>f.replay=true
  ]){
    const primary=fixture(0,false);
    mutate(primary);
    await assert.rejects(read(primary));
  }
  await assert.rejects(read(fixture(-12,false)));
});

test("mixed gauge configuration fails before selecting guidance or a fallback", async () => {
  const wrong = structuredClone(config);
  wrong.site.noaaGaugeId = "8531804";
  await assert.rejects(selectForecast(wrong, () => null, () => assert.fail("Unexpected request")), /Sandy Hook/);
});

test("late-cycle check can decline PETSS when V41 is unavailable", async () => {
  await assert.rejects(selectForecast(config, () => assert.fail("Unexpected fallback"), async () => ({ok:false,status:503})), /503/);
});
