// Refresh versioned URLs and integrity attributes after a reviewed change.
// Only replace files present in the current release. Keep the town's own
// geometry, observations, thresholds, brand, index structure and providers.
import {readFileSync, writeFileSync, existsSync, realpathSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {join, sep} from "node:path";
import {createHash} from "node:crypto";
import {Script} from "node:vm";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";

const {values} = parseArgs({options: {
  write:{type:"boolean"}, from:{type:"string"}, "reviewed-index":{type:"string"}
}});
const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const source = values.from && realpathSync(values.from);
const pathFor = (dir, name) => {
  const file = join(dir, name);
  assert(file.startsWith(dir + sep) && realpathSync(file) === file, "Unexpected file " + name);
  return file;
};
const read = (file, dir = root) => readFileSync(pathFor(dir, file));
const sha = b => createHash("sha256").update(b).digest("hex");
const sri = h => "sha256-" + Buffer.from(h, "hex").toString("base64");
const manifest = "tools/fleet/release.json";
const release = JSON.parse(read(manifest));
assert.equal(release.version, 1);
const peer = source && JSON.parse(read(manifest, source));
if (peer) {
  assert.equal(peer.version, release.version);
  assert.equal(sha(read("index.html",source)), peer.indexSha256, "Verify the source checkout first");
}
const planned = new Map();
const original = new Map();
const stage = (name,data) => {
  const bytes = Buffer.from(data);
  const existing = read(name);
  if (!bytes.equals(existing)) {
    original.set(name,existing);
    planned.set(name,bytes);
  }
};
const selected = new Map();
const own = /\/(?:site\.js|ground-contours\.json|avalon-avln4-ranges\.json|coast-(?:data\.js|streets\.js|landmarks\.json|footprints\.bin|surfaces\.bin))$/;
for (const [file,old] of Object.entries(release.files)) {
  assert.match(file,/^assets\/fleet\/[A-Za-z0-9@_./-]+$/);
  assert(!file.includes(".."));
  const local = read(file);
  // Avalon translates older stage bands in its own coastal image reader.
  const regionalReader = file === "assets/fleet/coastal-reader.js" &&
    (release.site === "avalon" || peer?.site === "avalon");
  if (peer && !regionalReader && !own.test(file) && Object.hasOwn(peer.files,file)) {
    const bytes = read(file, source);
    assert.equal(sha(bytes),peer.files[file], "Unverified peer file " + file);
    assert(sha(local)===old || local.equals(bytes), "Local edits in " + file);
    selected.set(file,bytes);
  } else selected.set(file,local);
}
const versions = /(\.\/)?(assets\/fleet\/[A-Za-z0-9@_./-]+)\?v=([a-f0-9]{16})/g;
function refresh(text) {
  const digests = new Map();
  text = text.replace(versions, (match,prefix,ref,short) => {
    const bytes = selected.get(ref);
    assert(bytes,"Unregistered dependency " + ref);
    const old = release.files[ref], now = sha(bytes);
    assert([old.slice(0,16),now.slice(0,16)].includes(short), "Unreviewed version " + ref);
    if(old!==now) {
      const key = sri(old);
      assert(!digests.has(key) || digests.get(key)===sri(now), "Ambiguous digest " + ref);
      digests.set(key,sri(now));
    }
    return (prefix || "") + ref + "?v=" + now.slice(0,16);
  });
  if (text.includes('data-ui-sha256="')) {
    const control = "assets/fleet/coast-controls.js";
    text = text.replace(/<script [^>]*src="\.\/assets\/fleet\/coast-controls\.js\?[^>]+>/g,
      tag => tag.replace(/data-ui-sha256="[0-9a-f]{64}"/,'data-ui-sha256="'+sha(selected.get(control))+'"'));
  }
  return text.replace(/sha256-[A-Za-z0-9+/]{43}=/g,m=>digests.get(m) || m);
}
// Rehash leaves first, then dependent scripts, then HTML. There are no
// dependencies between the script entry points.
for (const file of ["runtime.js","mapper-export-3d.js","site.js","coast-data.js","coastal-reader.js"]) {
  const name = "assets/fleet/"+file;
  if (!selected.has(name)) continue;
  let source = refresh(selected.get(name).toString("utf8"));
  if (file === "coast-data.js") {
    // Update byte limits together with the integrity digests. Rebuilding
    // town geometry still requires regenerating the complete place index.
    const prefix = "window.coastalDistrict = Object.freeze(";
    assert(source.startsWith(prefix) && source.endsWith(");\n"));
    const data = JSON.parse(source.slice(prefix.length, -3));
    for (const member of ["renderer","decoder","footprints","surfaces"]) {
      const ref = data[member].url.split("?")[0].slice(2);
      data[member].bytes = selected.get(ref).length;
    }
    source = prefix + JSON.stringify(data) + ");\n";
  }
  selected.set(name,Buffer.from(source));
}
const index = Buffer.from(refresh(read("index.html").toString("utf8")));
const template = "tools/app/index.template.html";
if (existsSync(join(root,template))) stage(template,refresh(read(template).toString("utf8")));
stage("index.html",index);
for (const [file,bytes] of selected) {
  if (file.endsWith(".js")) new Script(bytes.toString("utf8"),{filename:file});
  stage(file,bytes);
  release.files[file] = sha(bytes);
}
const digest = sha(index);
if (release.site === "stone-harbor" && release.indexSha256 !== digest) {
  const approval = "tools/coastal/reader.json";
  const approved = JSON.parse(read(approval));
  // Retain only the existing atlas inputs. A NEW template needs separate review.
  assert(Object.values(approved).every(v=>v===release.indexSha256));
  if (values.write) assert.equal(values["reviewed-index"],digest,
    "Review this Stone Harbor index and pass --reviewed-index with its exact SHA-256");
  for (const key of Object.keys(approved)) approved[key] = digest;
  approved[digest] = digest;
  stage(approval,JSON.stringify(approved,null,2)+"\n");
}
release.indexSha256 = digest;
stage(manifest,JSON.stringify(release,null,2)+"\n");
console.log(release.site, "index SHA-256", digest);
for(const name of planned.keys()) console.log(values.write?"Updating":"Would update",name);
if (values.write) {
  try {
    for(const [name,bytes] of planned) writeFileSync(pathFor(root,name),bytes);
    const run = (...args)=>execFileSync(process.execPath,args,{cwd:root,stdio:"inherit"});
    if(existsSync(join(root,template)))run("tools/build_north_wildwood_app.mjs","--check");
    run("tools/fleet/verify.mjs");
  } catch (error) {
    for(const [name,bytes] of original)writeFileSync(pathFor(root,name),bytes);
    throw error;
  }
} else if (planned.size) console.log("Dry run. Review these changes before using --write.");
else console.log("Already current.");
