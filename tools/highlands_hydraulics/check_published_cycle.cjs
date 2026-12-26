const fs = require("node:fs");
const { config } = require("../app/town-profile.json");
const { selectForecast, validateForecastGauge, validateForecastWindow } = require("./forecast_source.cjs");
const url = "https://hondrospj.github.io/Highlands-Borough-floodmapper/assets/highlands-forecast/current.json";

function needsRefresh(source, live) {
  validateForecastWindow(source);
  validateForecastGauge(live);
  const latest = Date.parse(source.sourceCycleUtc);
  const current = Date.parse(live.sourceCycleUtc ?? live.petssCycleUtc);
  if (![latest, current].every(Number.isFinite)) throw Error("Missing or invalid model cycle");
  if (latest !== current) return latest > current;
  // The issue may be unchanged when replacing a truncated release.
  try { validateForecastWindow(live); } catch { return true; }
  return Date.parse(source.issuedUtc) > Date.parse(live.issuedUtc);
}

async function check() {
  const source = await selectForecast(config);
  if (!source) throw Error("No valid statewide V41 forecast for Highlands");
  const response = await fetch(url + "?check=" + Date.now(), {
    cache: "no-cache", signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw Error("Highlands map returned HTTP " + response.status);
  const { forecast } = await response.json();
  const rebuild = needsRefresh(source, forecast);
  console.log("Latest V41", source.sourceCycleUtc, "Published", forecast.sourceCycleUtc ?? forecast.petssCycleUtc, "Rebuild", rebuild);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "rebuild=" + rebuild + "\n");
}

module.exports = { needsRefresh };
if (require.main === module) check().catch(err => { console.error(err); process.exitCode = 1; });
