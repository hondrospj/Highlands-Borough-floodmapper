const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const root = path.join(__dirname, "..");
const dir = path.join(root, "assets/highlands-rasters");
const text = fs.readFileSync(path.join(dir, "catalog.json"), "utf8");
const catalog = JSON.parse(text);
test("all supported tide levels have paired PNG/WebP overlays and a depth query for each phase", () => {
  assert.deepEqual([catalog.width, catalog.height, catalog.min, catalog.max], [1476, 1638, -50, 200]);
  assert.deepEqual(catalog.phases, ["rising", "crest", "ebb-2", "ebb-6", "ebb-12", "ebb-24", "peak"]);
  const files = new Set(fs.readdirSync(path.join(dir, "files")));
  assert.equal(Object.keys(catalog.frames).length, (catalog.max - catalog.min + 1) * catalog.phases.length);
  for (const phase of catalog.phases)
    for (let n = catalog.min; n <= catalog.max; n++) {
      const rec = catalog.frames[phase + "/" + n];
      for (const mode of ["depth", "dynamic"]) {
        const id = rec[mode];
        assert.match(id, /^[0-9a-f]{24}$/);
        assert.ok(files.has(id + ".webp") && files.has(id + ".png"), id);
      }
      assert.ok(files.has(rec.query + ".png"));
    }
});
test("the generated page uses the static catalog and the published raster selector", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
  assert.ok(html.includes("assets/highlands-rasters/catalog.json?v=" + hash));
  assert.ok(html.includes("assets/highlands-rasters.js?v="));
  assert.ok(html.includes("assets/highlands-forecast/current.json"));
  assert.doesNotMatch(html,/bathtubUncertaintyToggle/);
  assert.doesNotMatch(
    html,
    /assets\/highlands-hydraulics\.js|controls\.index\.gz|grate-surcharge\.i16\.gz|highlandsBathtubLand/,
  );
});
