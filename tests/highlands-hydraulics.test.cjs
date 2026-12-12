const assert = require("node:assert/strict");
const { test } = require("node:test");
const { gzipSync } = require("node:zlib");
const { evaluate, eventHistory, storageHistory, paint, decodeGrid } = require("../assets/highlands-hydraulics.js");
const fields = Int16Array.from([
  10, 50, 35, 50, 35, 50, 35,           // Basin behind a wall, spill at 3.5 ft.
  10, 50, 35, 15, 15, 15, 15,           // An open pipe would change entry and drainage.
  10, 32767, 32767, 32767, 32767, 32767, 32767,
  -32768, -32768, -32768, -32768, -32768, -32768, -32768
]);
const palette = {
  depthColors: [[1,2,3],[4,5,6]], depthBreaks: [1],
  stageColors: [[10,20,30],[40,50,60],[70,80,90]], thresholds: [3,4],
  uncertain: [99,212,113]
};

test("tide below the crest only fills the isolated basin when a preceding peak reached it", () => {
  assert.equal(evaluate(fields, 0, storageHistory([49,20])).model, 0);
  assert.equal(evaluate(fields, 0, storageHistory([50,20])).model, 2.5);
  assert.equal(evaluate(fields, 0, storageHistory([50,40])).model, 3);
  assert.equal(evaluate(fields, 0, storageHistory([50,50])).model, 4);
  assert.equal(evaluate(fields, 0, storageHistory([50,5])).model, 2.5);
  assert.equal(evaluate(fields, 0, storageHistory([10,10])).model, 0);
  assert.equal(evaluate(fields, 14, storageHistory([200,200])).model, 0);
  assert.equal(evaluate(fields, 21, storageHistory([50,20])), null);
});
test("the possible pipe can admit or drain water and both overlays flag the same cells", () => {
  assert.deepEqual(evaluate(fields, 7, storageHistory([20,20])), { model: 0, possible: 1, gateOpen: 1, uncertain: true });
  assert.deepEqual(evaluate(fields, 7, storageHistory([50,10])), { model: 2.5, possible: 0.5, gateOpen: 0.5, uncertain: true });
  for (const mode of ["dynamic","depth"]) {
    const rgba = new Uint8Array(16);
    paint(fields, rgba, storageHistory([50,20]), mode, palette);
    assert.deepEqual(Array.from(rgba.slice(0,4)), mode === "depth" ? [4,5,6,225] : [70,80,90,225]);
    assert.deepEqual(Array.from(rgba.slice(4,8)), [99,212,113,225]);
    assert.deepEqual(Array.from(rgba.slice(8)), new Array(8).fill(0));
  }
});
function peak(stages, index, mutate = () => {}) {
  const rows = stages.map((level,i) => ({level, time: i * 900000, timelineIntervalMinutes: 15}));
  mutate(rows);
  return Math.max(...eventHistory({...rows[index]}, rows, rows[index].level, r => r.level, r => r.time));
}
test("only the continuous history that precedes the selected sample can supply a peak", () => {
  assert.equal(peak([7,2,4,4,3,2], 5), 7);
  assert.equal(peak([4,2,4,4,7,2], 2), 4);
  assert.equal(peak([0,6,3,1], 2, rows => rows[2].time += 900000), 3);
  assert.equal(peak([8,6,3,1], 2, rows => rows[1].isMissingTimelineFrame = true), 3);
  assert.equal(peak([8,6,3,1], 2, rows => { rows[2].sourceStationId = "B"; rows[1].sourceStationId = "A"; }), 3);
  assert.equal(peak([8,6,3,1], 2, rows => rows[2].isDailyPeakOnly = true), 3);
});
test("controls work with stored gzip bytes and HTTP-decoded bytes, rejecting truncated grids", async () => {
  for (const digest of [gzipSync(Buffer.from(fields.buffer)), Buffer.from(fields.buffer)]) {
    assert.deepEqual(await decodeGrid(new Response(digest), 4), fields);
  }
  await assert.rejects(decodeGrid(new Response(Buffer.alloc(2)), 4), /dimensions/);
});

test("outbound-only pipe never refills a basin during a sub-crest tide or small rebound", () => {
  const basin = Int16Array.from([0, 50, 10, 50, 10, 50, 10]);
  assert.equal(evaluate(basin,0,storageHistory([20,60,30,30.1])).model,3);
  assert.equal(evaluate(basin,0,storageHistory([60,5,20,40])).model,1);
  assert.equal(evaluate(basin,0,storageHistory([60,20,40])).model,2);
  assert.equal(evaluate(basin,0,storageHistory([60,5,20,55])).model,5.5);
  assert.equal(evaluate(basin,0,storageHistory([20,42,30,42])).model,0);
});
test("earlier storms outside the 25-hour history cannot wet a basin", () => {
  const rows=Array.from({length:28}, (_,i)=>({level:i===0 ? 8 : 2,time:i * 3600000,timelineIntervalMinutes:60}));
  assert.equal(Math.max(...eventHistory(rows.at(-1),rows,2,r=>r.level,r=>r.time)),2);
});

test("Jones Creek stuck-open sensitivity is independent of the normal-gate pipe case", () => {
  const gate = Int16Array.from([10, 55, 35, 55, 35, 20, 20]);
  const water = storageHistory([30,30]);
  assert.deepEqual(evaluate(gate,0,water), {model:0, possible:0, gateOpen:2, uncertain:true});
  const rgba = new Uint8Array(4);
  paint(gate,rgba,water,"depth",palette);
  assert.deepEqual([...rgba],[99,212,113,225]);
});

test("the published class grid preserves all seven fields, point depths and both palettes", async () => {
  const {readFileSync} = require("node:fs");
  const {join} = require("node:path");
  const {decodeIndexedGrid, paintIndexed} = require("../assets/highlands-hydraulics.js");
  const dir = join(__dirname, "../assets/highlands-hydraulics");
  const {columns, rows} = JSON.parse(readFileSync(join(dir, "manifest.json")));
  const cells = columns * rows;
  const raw = await decodeGrid(new Response(readFileSync(join(dir, "controls.i16.gz"))), cells);
  const indexed = await decodeIndexedGrid(new Response(readFileSync(join(dir, "controls.index.gz"))), cells);
  for (let i = 0; i < cells; ++i) {
    const offset = indexed.indices[i] * 7;
    for (let f = 0; f < 7; ++f) {
      if (raw[i * 7 + f] !== indexed.fields[offset + f]) assert.fail("Changed control at cell " + i);
    }
  }
  for (const mode of ["depth", "dynamic"]) {
    const original = new Uint8Array(cells * 4), result = new Uint8Array(cells * 4);
    const water = storageHistory([5, 50, 40, 60, 20]);
    paint(raw, original, water, mode, palette);
    paintIndexed(indexed.fields, indexed.indices, result, water, mode, palette);
    assert.deepEqual(result, original);
  }
});
