const test = require("node:test");
const assert = require("node:assert/strict");
const { selectForecast, validateForecastWindow } = require("../tools/highlands_hydraulics/forecast_source.cjs");
const { needsRefresh } = require("../tools/highlands_hydraulics/check_published_cycle.cjs");
const { config } = require("../tools/app/town-profile.json");

const hour = 3600000;
const midnight = Date.parse("2026-12-22T00:00:00Z");
const iso = offset => new Date(midnight + offset * hour).toISOString();

test("catch-up only renders when the source cycle is newer than the public map", () => {
  const gauge = { stationId: "8531804", usgsGaugeId: "01407600" };
  const source = {...gauge, sourceCycleUtc: iso(6)};
  assert.equal(needsRefresh(source, {...gauge, sourceCycleUtc: iso(0), issuedUtc: iso(12)}), true);
  assert.equal(needsRefresh(source, {...gauge, petssCycleUtc: iso(0)}), true);
  assert.equal(needsRefresh(source, {...gauge, petssCycleUtc: iso(6)}), false);
  assert.equal(needsRefresh(source, {...source}), false);
  assert.equal(needsRefresh(source, {...gauge, sourceCycleUtc: iso(12)}), false);
  assert.throws(() => needsRefresh(source, gauge), /invalid model cycle/);
  assert.throws(() => needsRefresh(source, {...source, stationId: "8531680"}), /different gauges/);
});

function fixture(offset, geps) {
  const model_time_utc = iso(offset);
  const family_paths = { ifs: 1, aifs: 1, eps: 50, aifs_ens: 51, geps: 21 };
  const perFamily = value => Object.fromEntries(Object.keys(family_paths).map(name => [name, value]));
  return {
    schema_version: 1, model_version: "v41", model_time_utc, generated_utc: iso(offset + 8),
    datum: "MLLW", units: "ft", forecast_statistic: "ensemble_mean",
    ...(geps ? {
      variant: "geps20", replay: false, physical_paths: 124, geps_cycle_policy: "same_cycle",
      family_paths, family_weights: perFamily(0.2), family_issues_utc: perFamily(model_time_utc)
    } : {}),
    stations: {
      "8531680": {station_id: "8531680", model_time_utc},
      "8531804": {
        station_id: "8531804", gauge_id: "01407600", gauge_agency: "USGS",
        datum: "MLLW", navd88_to_mllw_ft: 2.13, model_time_utc,
        forecast_hours: 144, physical_paths: geps ? 124 : 103, through_utc: iso(offset + 144),
        forecast_receipt_sha256: "a".repeat(64),
        points: Array.from({length: 144}, (_, i) => ({
          t: iso(offset + i + 1), fcst: 4, tide: 3, source_twl10p: 3.5, source_twl90p: 4.5
        }))
      }
    }
  };
}

for (const [label, primaryHour, blendHour, expectedPaths, invalid] of [
  ["an older GEPS issue cannot replace the latest 06Z run", 6, -12, 103],
  ["the 124-path blend wins a same-cycle tie", 0, 0, 124],
  ["a newer valid blend wins", -6, 0, 124],
  ["a newer mixed-cycle blend is rejected", -6, 0, 103, true]
]) {
  test(label, async t => {
    t.mock.method(Date, "now", () => midnight + (primaryHour === 6 ? 15 : 9) * hour);
    const primary = fixture(primaryHour, false);
    const blend = fixture(blendHour, true);
    if (invalid) blend.family_issues_utc.geps = iso(-12);
    const fetcher = async url => ({ok: true, json: async () => url.includes("geps20") ? blend : primary});
    const data = await selectForecast(config, () => assert.fail("Unexpected fallback"), fetcher);
    validateForecastWindow(data);
    assert.equal(data.weatherPaths, expectedPaths);
    assert.equal(data.sourceCycleUtc, iso(expectedPaths === 124 ? blendHour : primaryHour));
  });
}
