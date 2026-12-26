const FORECAST_HOURS = 84;
const HOUR_MS = 3600000;
const SANDY_HOOK = "8531680";
const NAVD_OFFSET_FT = -2.82;
const PETSS_SOURCE = "NOMADS_PETSS_FORECAST_ONLY_station_csv_TWL_TWL10p_TWL90p";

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
  const start = Date.parse(forecast.forecastStartUtc);
  const end = Date.parse(forecast.forecastEndUtc);
  if (!Number.isFinite(start) || end !== start + FORECAST_HOURS * HOUR_MS)
    throw Error("Highlands requires an 84-hour forecast before replacing the published cycle.");
  // PETSS rounds the two reported stages independently to hundredths of a foot.
  const tolerance = forecast.sourceType === PETSS_SOURCE ? 0.010001 : 0.000001;
  for (const name of ["mean", "lowEnd", "highEnd"]) {
    const rows = forecast.scenarioForecasts?.[name]?.hours;
    if (!Array.isArray(rows) || rows.length !== FORECAST_HOURS + 1 ||
        !rows.every((row, i) => Date.parse(row?.timeUtc) === start + i * HOUR_MS &&
          Number.isFinite(row.navd88StageFt) && Number.isFinite(row.mllwStageFt) &&
          Math.abs(row.mllwStageFt + NAVD_OFFSET_FT - row.navd88StageFt) <= tolerance)) {
      throw Error("Incomplete hourly forecast coverage for " + name);
    }
  }
}

// Select the same validated statewide guidance used by the Highlands mapper.
async function selectForecast(config, fallback, fetcher = fetch) {
  const v41Url = "https://hondrospj.github.io/statewide-service/data/v41_forecasts_mllw.json";
  const hour = HOUR_MS;
  const stationId = config.site.petssGaugeId;
  const gaugeId = config.site.noaaGaugeId;
  const navdOffset = config.datums.navd88OffsetFromMllwFt;
  validateGauge(config.site, stationId, navdOffset);
  const sourceType = "SHORELYSAFE_V41_WEIGHTED_ECMWF_103_PATHS";
  const geps20SourceType = "SHORELYSAFE_V41_WEIGHTED_ECMWF_GEPS20_124_PATHS";
  const geps20Url = new URL("v41_geps20_forecasts_mllw.json", v41Url).href;
  const holdRelease = Date.parse("2026-11-26T05:00:00Z");
  const firstReplacementIssue = Date.parse("2026-11-26T00:00:00Z");
  const geps20Paths = { ifs: 1, aifs: 1, eps: 50, aifs_ens: 51, geps: 21 };

  async function getJson(url, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetcher(url, {
        cache: "no-cache",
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

  function isGeps20(feed, issue) {
    if (feed?.variant !== "geps20" || feed.replay !== false ||
        feed.physical_paths !== 124 || feed.geps_cycle_policy !== "same_cycle" ||
        issue % (12 * hour) !== 0 || issue < firstReplacementIssue) return false;
    const families = Object.keys(geps20Paths);
    if ([feed.family_weights, feed.family_paths, feed.family_issues_utc]
        .some(value => !value || Object.keys(value).length !== families.length)) return false;
    return families.every(family => feed.family_weights[family] === 0.2 &&
      feed.family_paths[family] === geps20Paths[family] &&
      Date.parse(feed.family_issues_utc[family]) === issue);
  }

  function canLoadGeps20(feed, now) {
    const heldStation = feed.stations?.[stationId];
    return now >= holdRelease && Date.parse(feed.model_time_utc) >= firstReplacementIssue &&
      heldStation?.station_id === stationId &&
      heldStation.model_time_utc === feed.model_time_utc &&
      !Object.hasOwn(heldStation, "issued_crest_hold");
  }

  function toTownForecast(feed, now, geps20 = false) {
    const station = feed?.stations?.[stationId];
    const issue = Date.parse(feed?.model_time_utc);
    const generated = Date.parse(feed?.generated_utc);
    const sourceOffset = station?.navd88_to_mllw_ft;
    const rows = station?.points;
    if (feed?.schema_version !== 1 || feed.model_version !== "v41" ||
        feed.datum !== "MLLW" || feed.units !== "ft" || feed.forecast_statistic !== "ensemble_mean" ||
        station?.station_id !== stationId || station.gauge_id !== gaugeId || station.gauge_agency !== "NOAA" ||
        station.datum !== "MLLW" || station.model_time_utc !== feed.model_time_utc ||
        station.physical_paths !== (geps20 ? 124 : 103) ||
        !/^[0-9a-f]{64}$/.test(station.forecast_receipt_sha256) ||
        (geps20 && (!isGeps20(feed, issue) || station.forecast_hours < 144 ||
          Object.hasOwn(station, "issued_crest_hold"))) ||
        sourceOffset !== -navdOffset ||
        !Number.isFinite(issue) || issue % (6 * hour) !== 0 || issue > now ||
        now - issue > (geps20 ? 30 : 18) * hour ||
        !Number.isFinite(generated) || generated < issue || generated > now + 5 * 60000 ||
        !Array.isArray(rows) || rows.length !== station.forecast_hours ||
        Date.parse(station.through_utc) !== issue + rows.length * hour) {
      throw new Error("No current V41 forecast for this gauge");
    }
    const start = Math.max(issue + hour, Math.ceil(now / hour) * hour);
    const end = start + FORECAST_HOURS * hour;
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
    if (scenarios.mean.hours.length !== FORECAST_HOURS + 1) throw new Error("V41 coverage is shorter than 84 hours");
    return {
      schema: "shorelysafe-v41-town-map-forecast-v1",
      sourceType: geps20 ? geps20SourceType : sourceType,
      sourceUrl: geps20 ? geps20Url : v41Url,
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

  async function chooseForecast() {
    try {
      const feed = await getJson(v41Url, 4500);
      const now = Date.now();
      const baseline = toTownForecast(feed, now);
      if (canLoadGeps20(feed, now)) {
        try {
          const blend = toTownForecast(await getJson(geps20Url, 4500), Date.now(), true);
          // GEPS runs twice daily. Compare model cycles, not file generation or map start times.
          return Date.parse(blend.sourceCycleUtc) >= Date.parse(baseline.sourceCycleUtc) ? blend : baseline;
        } catch {
          return baseline;
        }
      }
      return baseline;
    } catch (error) {
      const petss = await fallback();
      if (petss === null) return null; // Late-cycle checks compare V41 only.
      if (petss?.sourceType !== PETSS_SOURCE || !/(?:^|\/)8531680\.csv$/i.test(petss.sourceMember))
        throw Error("Expected NOAA PETSS guidance from the Sandy Hook station CSV.");
      validateForecastWindow(petss);
      console.warn("V41 forecast unavailable; using NOAA Sandy Hook PETSS guidance.", error);
      return petss;
    }
  }
  return chooseForecast();
}
module.exports = { selectForecast, validateForecastGauge, validateForecastWindow };

if (require.main === module) {
  const fs = require("node:fs");
  const root = require("node:path").resolve(__dirname, "../..");
  const config = require(root + "/tools/app/town-profile.json").config;
  selectForecast(config, () => require(root + "/forecast.json")).then(data => {
    validateForecastWindow(data);
    if (Date.parse(data.forecastEndUtc) <= Date.now())
      throw Error("No forecast with remaining coverage. Keeping the existing deployment.");
    fs.writeFileSync(process.argv[2], JSON.stringify(data));
    console.log(data.sourceType, data.issuedUtc, data.forecastEndUtc);
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
