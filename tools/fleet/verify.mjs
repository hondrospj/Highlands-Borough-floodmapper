// Verify both the reviewed files and the exact classic scripts the browser executes.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { Script } from "node:vm";

const root = new URL("../../", import.meta.url);
const read = name => readFileSync(new URL(name, root));
const hash = (b, encoding = "hex") => createHash("sha256").update(b).digest(encoding);
const release = JSON.parse(read("tools/fleet/release.json"));
const page = read("index.html");
const html = page.toString("utf8");
assert.equal(hash(page), release.indexSha256, "Unexpected entry-point change");
assert.equal(release.version, 1);
const files = new Map();
for (const [name, expected] of Object.entries(release.files)) {
  assert.match(name, /^assets\/fleet\/[a-zA-Z0-9_@./-]+$/);
  assert(!name.includes(".."));
  const bytes = read(name);
  assert.equal(hash(bytes), expected, "Unexpected asset change in " + name);
  files.set(name, bytes);
}

const siteContext = {window:{}};
new Script(files.get("assets/fleet/site.js").toString("utf8")).runInNewContext(siteContext);
const config = siteContext.window.floodMapperSite;
assert.equal(config.name,release.site);
// Compare the copy with the controls shipped in this build, including the
// elevation layer inserted from its template once the map has loaded.
const layerNames = [...html.matchAll(/<div class="layer-name">([^<]+)<\/div>/g)].map(m => m[1].trim());
const describedLayers = [...config.help.layers.body.matchAll(/<dt>([^<]+)<\/dt>/g)].map(m => m[1].trim());
assert.equal(layerNames.length,8,"Expected all eight layer controls");
assert.deepEqual(describedLayers,layerNames,"Map Layers help differs from the controls");
const rangeHeading = html.match(/id="forecastScenarioCard"[^>]*>[\s\S]*?<h2>([^<]+)<\/h2>/)?.[1];
assert.equal(config.help.forecastType.title,rangeHeading,"Forecast help heading differs from the control");
const helpDigest = hash(JSON.stringify([config.help.forecastType,config.help.overlay,config.help.layers]));
console.log("Shared control help SHA-256",helpDigest);
assert.match(config.boundaryFile,/^Boundaries\/[\w -]+\.geojson$/);
const boundary = JSON.parse(read(config.boundaryFile));
const feature = boundary.type === "FeatureCollection" ? boundary.features[0] : boundary;
assert.deepEqual(JSON.parse(JSON.stringify(config.boundary)),feature.geometry || feature,
  "Opening geometry differs from the official municipal outline");
const tags = [...html.matchAll(/<(script|link)\b([^>]+)>/g)];
let count = 0;
for (const [, element, tag] of tags) {
  const a = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
  const url = a.src || a.href;
  if (!url || !url.startsWith("./assets/fleet/")) continue;
  const [name, query] = url.slice(2).split("?");
  const bytes = files.get(name);
  assert(bytes, "Asset absent from review manifest " + name);
  assert.equal(query, "v=" + hash(bytes).slice(0,16), name);
  if (element === "script" || a.integrity) {
    assert.equal("sha256-" + hash(bytes,"base64"), a.integrity, name);
    assert.equal(a.crossorigin, "anonymous", name);
  }
  if (element === "script" && a.type !== "module") new Script(bytes.toString("utf8"), {filename:name});
  count++;
}
assert(count > 12);
for (const file of ["runtime.js","road-impacts.js","elevation-contours.js","point-depth-forecast.js",
  "export-controls.js","export-area.js","export-preview.js","export-date-time-picker.js",
  "mapper-export-3d.js","site.js","coast-data.js","coast-controls.js","coast-streets.js"]) {
  assert.equal(html.split('src="./assets/fleet/' + file + "?").length - 1,1,file);
}
const local = config.coastal;
if (local) {
  const contour = JSON.parse(files.get("assets/fleet/ground-contours.json"));
  assert.equal(contour.source.town,local.town);
  assert.equal(contour.source.width,local.width);
  assert.equal(contour.source.height,local.height);
  assert.equal(contour.verticalDatum,"NAVD88");
  assert.equal(contour.source.sha256,hash(read("tools/coastal/grid/routes.gz")));
  assert(contour.lines.length && contour.lines.every(line => line.elevationFt % 5 === 0 &&
    line.coordinates.length >= 2 && line.coordinates.every(([lng,lat]) => lng > -76 && lng < -73 && lat > 38 && lat < 41)));
  assert.equal(local.gauge,release.gauge);
} else {
  assert.equal(release.site,"highlands");
  assert.equal(release.gauge,"8531680");
}
for (const m of html.matchAll(/(?:src|href)="(?:\.\/)?(assets\/[^"?#]+)(?:[?#][^"]*)?"/g)) {
  assert(statSync(new URL(m[1],root)).isFile(),m[1]);
}
// The worker, high-resolution renderer and 3D libraries load after the
// initial render. No stale lazy URLs or integrity attributes may survive.
const members = new Map([
  ["runtime.js",["gif.worker.js","html2canvas-1.4.1.min.js","vendor/geotiff@2.1.3/geotiff.js"]],
  ["mapper-export-3d.js",["maplibre-gl-5.24.0.js","maplibre-gl-5.24.0.css"]],
  ["coast-data.js",["coast-3d.js","coast-decode.js","coast-footprints.bin","coast-surfaces.bin"]],
  ["site.js",local?["ground-contours.json"]:[]]
]);
for (const [source,deps] of members) {
  const code = files.get("assets/fleet/"+source).toString("utf8");
  for (const dep of deps) {
    const ref = "assets/fleet/"+dep;
    const bytes = files.get(ref);
    assert(bytes, "Missing dependency " + ref);
    assert(code.includes("./"+ref+"?v="+hash(bytes).slice(0,16)), "Unexpected version of "+ref);
    if(!ref.endsWith(".json")) assert(code.includes("sha256-"+hash(bytes,"base64")), "Missing integrity for "+ref);
  }
}
for (const m of html.matchAll(/(assets\/fleet\/[A-Za-z0-9@._/-]+)\?v=([a-f0-9]{16})/g)) {
  assert.equal(m[2],release.files[m[1]]?.slice(0,16), "Incorrect asset revision " + m[1]);
}
if (release.site==="avalon") {
  // The public stage bands differ from the original hydraulic calibration.
  assert.equal(local.hydraulicUpperKnotFt,5.22);
  const ranges = "assets/fleet/avalon-avln4-ranges.json";
  const reader = files.get("assets/fleet/coastal-reader.js").toString("utf8");
  assert(reader.includes(ranges+"?v="+hash(files.get(ranges)).slice(0,16)));
  assert(reader.includes("sha256-"+hash(files.get(ranges),"base64")));
  const script = "assets/avalon-foreground.js";
  assert(html.includes(script+"?v="+hash(read(script)).slice(0,16)), "Stale startup task queue");
}
if (release.site==="stone-harbor") {
  const approved = JSON.parse(read("tools/coastal/reader.json"));
  assert(Object.values(approved).length>0 && Object.values(approved).every(d=>d===release.indexSha256),
    "Stone Harbor atlas gate disagrees with the reviewed entry");
}

console.log(release.site, files.size, "reviewed mapper assets,", count, "links and scripts verified.");


const external = new Map([...html.matchAll(/(?:src|href)="(?:\.\/)?(assets\/mapper-ui\/releases\/[^"?#]+)/g)]
  .map(([,file]) => [file,hash(read(file))]));
assert(external.size >= 20, "Shared controls, styles or fonts are missing");
const shared = new Map([...files].map(([name,bytes]) => [name,hash(bytes)]));
for (const [name,sha] of external) shared.set(name,sha);
const localOnly = /^assets\/fleet\/(?:site\.js|ground-contours\.json|avalon-avln4-ranges\.json|coast-(?:data\.js|streets\.js|landmarks\.json|footprints\.bin|surfaces\.bin))$/;
const optional = /^assets\/fleet\/(?:app\/(?:town-config|raster-readers|hydraulic-catalog)\.js|coastal-reader\.js|native-feature-data\.js|highlands-rasters\.js|observed-gauge-replay\.js|vendor\/proj4@.+)$/;
// The calibrated Avalon reader has an additional range table. Compare
// readers across the other coastal towns, including when Avalon is the base.
if (release.site === "avalon") shared.delete("assets/fleet/coastal-reader.js");
for (const name of shared.keys()) if (localOnly.test(name)) shared.delete(name);
const core = [...shared].filter(([name]) => !optional.test(name)).sort(([a],[b]) => a<b?-1:a>b?1:0);
console.log("Shared mapper",core.length,"files, SHA-256",hash(JSON.stringify(core)));

if (process.argv.length > 2) {
  assert.equal(process.argv[2],"--compare","Usage: node tools/fleet/verify.mjs --compare ../another-mapper …");
  assert(process.argv.length > 3);
  const {resolve,join}=await import("node:path");
  const {execFileSync}=await import("node:child_process");
  for (const dir of process.argv.slice(3)) {
    const base = resolve(dir);
    const target = join(base,"tools/fleet/verify.mjs");
    assert.equal(hash(readFileSync(target)),hash(readFileSync(new URL(import.meta.url))),"Verifier differs in "+dir);
    const result = execFileSync(process.execPath,[target],{encoding:"utf8"});
    assert(result.includes("Shared control help SHA-256 "+helpDigest),"Control help differs in "+dir);
    assert(result.includes("SHA-256 "+hash(JSON.stringify(core))),"Core mapper files differ in "+dir);
    const other = JSON.parse(readFileSync(join(base,"tools/fleet/release.json"),"utf8"));
    for (const [name,sha] of Object.entries(other.files)) {
      if (localOnly.test(name) || (other.site === "avalon" && name === "assets/fleet/coastal-reader.js")) continue;
      if (shared.has(name)) assert.equal(sha,shared.get(name),dir+" "+name);
      else {
        assert(optional.test(name),dir+" has unexpected file "+name);
        shared.set(name,sha);
      }
    }
    process.stdout.write(result);
  }
}
