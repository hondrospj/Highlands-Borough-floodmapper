// Use the full issue-relative hourly grid. Lead one is the first model value.
const FORECAST_HOURS = 144;
const HOUR_MS = 3600000;
const V41_SOURCE = "SHORELYSAFE_V41_WEIGHTED_ECMWF_103_PATHS";
const SANDY_HOOK = "8531680";
const NAVD_OFFSET_FT = -2.82;
// usgsGaugeId is the shared mapper's legacy field name, including for NOAA gauges.
function validateGauge(site, stationId, navdOffset) {
  if (stationId !== SANDY_HOOK || site?.noaaGaugeId !== SANDY_HOOK ||
      site.usgsGaugeId !== SANDY_HOOK || site.gaugeAgency !== "NOAA" ||
      site.gaugeName !== "Sandy Hook" || navdOffset !== NAVD_OFFSET_FT) {
    throw Error("Highlands requires NOAA Sandy Hook 8531680 with the -2.82 ft NAVD88 offset.");
  }
}

function validateForecastGauge(forecast) {
  validateGauge(forecast, forecast?.stationId, forecast?.navd88OffsetFromMllwFt);
  if (forecast.sourceDatum !== "MLLW" || forecast.mapDatum !== "NAVD88")
    throw Error("Expected Sandy Hook MLLW guidance and NAVD88 map levels.");
}


function validateForecastWindow(forecast) {
  validateForecastGauge(forecast);
  const issue = Date.parse(forecast.sourceCycleUtc);
  const start = Date.parse(forecast.forecastStartUtc);
  const end = Date.parse(forecast.forecastEndUtc);
  const issued = Date.parse(forecast.issuedUtc);
  const receipt = forecast.forecastReceiptSha256;
  const offset = forecast.navd88OffsetFromMllwFt;
  if (forecast.sourceType !== V41_SOURCE || forecast.weatherPaths !== 103 ||
      forecast.stationId !== "8531680" || forecast.usgsGaugeId !== "8531680" ||
      forecast.sourceDatum !== "MLLW" || forecast.mapDatum !== "NAVD88" || offset !== -2.82 ||
      !/^[0-9a-f]{64}$/.test(receipt) || !Number.isFinite(issue) || issue % (6 * HOUR_MS) !== 0 ||
      !(issued >= issue) || start !== issue + HOUR_MS || end !== issue + FORECAST_HOURS * HOUR_MS) {
    throw Error("Expected a verified four-product V41 release through hour 144");
  }
  const scenarios = forecast.scenarioForecasts;
  for (const name of ["mean", "lowEnd", "highEnd"]) {
    const rows = scenarios?.[name]?.hours;
    if (!Array.isArray(rows) || rows.length !== FORECAST_HOURS ||
        !rows.every((row, i) => Date.parse(row?.timeUtc) === start + i * HOUR_MS &&
          Number.isFinite(row.navd88StageFt) && Number.isFinite(row.mllwStageFt) &&
          Math.abs(row.navd88StageFt) < 50 &&
          Math.abs(row.mllwStageFt + offset - row.navd88StageFt) <= 0.000001)) {
      throw Error("Incomplete hourly forecast coverage for " + name);
    }
  }
  if (!Array.isArray(forecast.hours) || forecast.hours.length !== FORECAST_HOURS ||
      forecast.hours.some((row, i) => row?.timeUtc !== scenarios.mean.hours[i].timeUtc ||
        row.navd88StageFt !== scenarios.mean.hours[i].navd88StageFt ||
        row.mllwStageFt !== scenarios.mean.hours[i].mllwStageFt ||
        scenarios.lowEnd.hours[i].navd88StageFt > scenarios.highEnd.hours[i].navd88StageFt)) {
    throw Error("Inconsistent V41 stages or bounds");
  }
}

// The standard feed is already weighted. The IFS control also participates in EPS.
// Require the issue time, member counts and equal weight for all four products.
function isEuropeanV41(feed, station) {
  const families = ["ifs", "eps", "aifs", "aifs_ens"];
  const counts = [1, 50, 1, 51];
  const exact = (obj, test) => obj != null && typeof obj === "object" &&
    !Array.isArray(obj) && Object.keys(obj).length === families.length &&
    families.every((key, i) => Object.hasOwn(obj, key) && test(obj[key], i));
  const complete = feed?.physical_paths === 103 && feed.eps_control === "ifs:00" &&
    feed.family_weights != null && feed.family_paths != null && feed.family_issues_utc != null;
  if (!complete) return false;
  if (feed?.source !== "ShorelySafe v41" || station?.physical_paths !== 103 ||
      station.model_time_utc !== feed.model_time_utc) return false;
  // A station can repeat the release metadata, but it cannot override any part of it.
  return [feed, station].every(record =>
    record.variant == null && record.issued_crest_hold == null && record.geps_cycle_policy == null &&
    (record.replay == null || record.replay === false) &&
    [record.weather_paths, record.weatherPaths].every(n => n == null || n === 103) &&
    (record.eps_control == null || record.eps_control === "ifs:00") &&
    [record.family_weights, record.v41_family_weights].every(weights =>
      weights === undefined || exact(weights, value => value === 0.25)) &&
    (record.family_paths === undefined || exact(record.family_paths, (n, i) => n === counts[i])) &&
    (record.family_issues_utc === undefined || exact(record.family_issues_utc, value =>
      typeof value === "string" && Date.parse(value) === Date.parse(feed.model_time_utc))));
}

async function selectForecast(config, _unused, fetcher = fetch) {
  if (config?.site?.petssGaugeId !== "8531680" || config.site.usgsGaugeId !== "8531680" ||
      config.datums?.navd88OffsetFromMllwFt !== -2.82) {
    throw Error("Unexpected forecast station, gauge or vertical datum");
  }
  const v41Url = "https://hondrospj.github.io/statewide-service/data/v41_forecasts_mllw.json";
  const hour = HOUR_MS;
  const stationId = config.site.petssGaugeId;
  const gaugeId = config.site.noaaGaugeId;
  const navdOffset = config.datums.navd88OffsetFromMllwFt;
  validateGauge(config.site, stationId, navdOffset);
  const sourceType = V41_SOURCE;

  async function getJson(url, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetcher(url, {
        cache: "no-store",
        headers: { Accept: "application/geo+json, application/json" },
        signal: controller.signal,
        priority: "high"
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function toTownForecast(feed, now) {
    const station = feed?.stations?.[stationId];
    const issue = Date.parse(feed?.model_time_utc);
    const generated = Date.parse(feed?.generated_utc);
    const sourceOffset = station?.navd88_to_mllw_ft;
    const rows = station?.points;
    if (feed?.schema_version !== 1 || feed.model_version !== "v41" ||
        feed.datum !== "MLLW" || feed.units !== "ft" || feed.forecast_statistic !== "ensemble_mean" ||
        station?.station_id !== stationId || station.gauge_id !== gaugeId || station.gauge_agency !== "NOAA" ||
        station.datum !== "MLLW" || station.model_time_utc !== feed.model_time_utc ||
        !isEuropeanV41(feed, station) || station.forecast_hours !== FORECAST_HOURS ||
        !/^[0-9a-f]{64}$/.test(station.forecast_receipt_sha256) ||
        sourceOffset !== 2.82 ||
        !Number.isFinite(issue) || issue % (6 * hour) !== 0 || issue > now ||
        now - issue > 18 * hour ||
        !Number.isFinite(generated) || generated < issue || generated > now + 5 * 60000 ||
        !Array.isArray(rows) || rows.length !== station.forecast_hours ||
        Date.parse(station.through_utc) !== issue + rows.length * hour) {
      throw new Error("No current V41 forecast for this gauge");
    }
    const start = issue + hour;
    const end = issue + FORECAST_HOURS * hour;
    const scenarios = {
      mean: { label: "Weighted mean", product: "mean", hours: [] },
      lowEnd: { label: "10th percentile", product: "p10", hours: [] },
      highEnd: { label: "90th percentile", product: "p90", hours: [] }
    };
    rows.forEach((row, index) => {
      const valid = Date.parse(row?.t);
      if (valid !== issue + (index + 1) * hour ||
          ![row.fcst, row.tide, row.source_twl10p, row.source_twl90p].every(Number.isFinite) ||
          row.source_twl10p > row.source_twl90p) {
        throw new Error("Invalid V41 forecast hour");
      }
      if (valid < start || valid > end) return;
      // Preserve the issued mean and percentiles in NAVD88, then use the mapper's MLLW datum.
      const values = { mean: row.fcst, lowEnd: row.source_twl10p, highEnd: row.source_twl90p };
      for (const [name, level] of Object.entries(values)) {
        const navd88StageFt = Number((level - sourceOffset).toFixed(4));
        scenarios[name].hours.push({
          timeUtc: row.t,
          tideMllwFt: Number((row.tide - sourceOffset - navdOffset).toFixed(4)),
          navd88StageFt,
          mllwStageFt: Number((navd88StageFt - navdOffset).toFixed(4))
        });
      }
    });
    if (scenarios.mean.hours.length !== FORECAST_HOURS) throw new Error("V41 coverage is incomplete");
    return {
      schema: "shorelysafe-v41-town-map-forecast-v1",
      sourceType,
      sourceUrl: v41Url,
      forecastReceiptSha256: station.forecast_receipt_sha256,
      experimental: true,
      gaugeName: config.site.gaugeName,
      gaugeAgency: config.site.gaugeAgency,
      stationId,
      noaaGaugeId: gaugeId,
      usgsGaugeId: gaugeId,
      weatherPaths: station.physical_paths,
      sourceCycleUtc: feed.model_time_utc,
      petssCycleUtc: feed.model_time_utc, // Compatibility key for the mapper's freshness checks.
      issuedUtc: feed.generated_utc,
      forecastStartUtc: new Date(start).toISOString(),
      forecastEndUtc: new Date(end).toISOString(),
      sourceDatum: "MLLW",
      mapDatum: "NAVD88",
      navd88OffsetFromMllwFt: navdOffset,
      scenarioForecasts: scenarios,
      hours: scenarios.mean.hours
    };
  }

  const feed = await getJson(v41Url + "?v=" + Date.now(), 12000);
  const data = toTownForecast(feed, Date.now());
  validateForecastWindow(data);
  return data;
}

module.exports = { selectForecast, validateForecastGauge, validateForecastWindow };

if (require.main === module) {
  const fs = require("node:fs");
  const config = require("../app/town-profile.json").config;
  selectForecast(config).then(data => {
    if (Date.parse(data.forecastEndUtc) <= Date.now()) throw Error("The forecast expired");
    fs.writeFileSync(process.argv[2], JSON.stringify(data));
    console.log(data.sourceType, data.sourceCycleUtc, data.forecastEndUtc);
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
