const assert = require("node:assert/strict");
const { test } = require("node:test");
const { gzipSync } = require("node:zlib");
const { evaluate, timedHistory, routedWater, fillingPenalty, storageHistory, paint, decodeGrid, NATIVE_HISTORY, CANONICAL_HISTORY } = require("../tools/highlands_hydraulics/model.cjs");
const fields = Int16Array.from([
  10, 50, 35, 50, 35, 50, 35,           // Basin behind a wall, spill at 3.5 ft.
  10, 50, 35, 15, 15, 15, 15,           // An open pipe would change entry and drainage.
  10, 32767, 32767, 32767, 32767, 32767, 32767,
  -32768, -32768, -32768, -32768, -32768, -32768, -32768
]);
const palette = {
  depthColors: [[1,2,3],[4,5,6]], depthBreaks: [1],
  stageColors: [[10,20,30],[40,50,60],[70,80,90]], thresholds: [3,4]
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
test("surface flooding keeps its depth or stage color when the pipe changes drainage", () => {
  assert.deepEqual(evaluate(fields, 7, storageHistory([20,20])), { model: 0, possible: 1, gateOpen: 1, uncertain: true });
  assert.deepEqual(evaluate(fields, 7, storageHistory([50,10])), { model: 2.5, possible: 0.5, gateOpen: 0.5, uncertain: true });
  for (const mode of ["dynamic","depth"]) {
    const rgba = new Uint8Array(16);
    paint(fields, rgba, storageHistory([50,20]), mode, palette);
    assert.deepEqual(Array.from(rgba.slice(0,4)), mode === "depth" ? [4,5,6,225] : [70,80,90,225]);
    assert.deepEqual(Array.from(rgba.slice(4,8)), Array.from(rgba.slice(0,4)));
    const conditional = new Uint8Array(16);
    paint(fields, conditional, storageHistory([20]), mode, palette);
    assert.deepEqual(Array.from(conditional.slice(4,8)), [0,0,0,0]);
    assert.deepEqual(Array.from(conditional.slice(0,4)), [0,0,0,0]);
    assert.deepEqual(Array.from(rgba.slice(8)), new Array(8).fill(0));
  }
});
function peak(stages, index, mutate = () => {}) {
  const rows = stages.map((level,i) => ({level, time: i * 900000, timelineIntervalMinutes: 15}));
  mutate(rows);
  return Math.max(...timedHistory({...rows[index]}, rows, rows[index].level, r => r.level, r => r.time).map(sample => sample.level));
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
  assert.equal(Math.max(...timedHistory(rows.at(-1), rows, 2, r => r.level, r => r.time).map(sample => sample.level)),2);
});

test("Jones Creek stuck-open sensitivity is independent of the normal-gate pipe case", () => {
  const gate = Int16Array.from([10, 55, 35, 55, 35, 20, 20]);
  const water = storageHistory([30,30]);
  assert.deepEqual(evaluate(gate,0,water), {model:0, possible:0, gateOpen:2, uncertain:true});
  const rgba = new Uint8Array(4);
  paint(gate,rgba,water,"depth",palette);
  assert.deepEqual([...rgba],[0,0,0,0]);
});

test("the published class grid preserves all seven fields, point depths and both palettes", async () => {
  const {readFileSync} = require("node:fs");
  const {join} = require("node:path");
  const {decodeIndexedGrid, paintIndexed} = require("../tools/highlands_hydraulics/model.cjs");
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

const floodThresholds = {minor: 3.07, moderate: 4.07, major: 5.07};
const historyAtHours = (pairs, surgeFt = 1) => pairs.map(([hours, level]) => ({time: hours * 3600000, level, row: {surgeFt}}));
const waterAt = pairs => routedWater(historyAtHours(pairs), floodThresholds, 20);
function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `Expected ${expected}, got ${actual}`);
}

test("Avalon's developed-land curve uses Highlands' exact thresholds and local entry elevations", () => {
  const knots = [[3.0699, 0], [3.07, 1], [4.07, .25], [5.07, 0]];
  const connected = Int16Array.of(10, 20, 20, 20, 20, 20, 20);
  for (const [stage, deduction] of knots) {
    near(fillingPenalty(stage, floodThresholds), deduction);
    const rising = waterAt([[-1, 1], [0, stage]]);
    near(evaluate(connected, 0, rising, true).model, stage - 1 - deduction);
    near(evaluate(connected, 0, rising, false).model, stage - 1);
  }
  const walled = Int16Array.of(12, 45, 45, 45, 45, 45, 45);
  near(evaluate(walled, 0, waterAt([[-1, 2], [0, 4.49]]), true).model, 0);
  assert.ok(evaluate(walled, 0, waterAt([[-1, 2], [0, 4.5]]), true).model > 0);
});

test("15- and 30-minute releases admit developed land in steps", () => {
  const street = Int16Array.of(28, 28, 28, 28, 28, 28, 28);
  const at = hours => waterAt([[-1, 3], [0, 3.8], [hours, 3.19]]);
  near(evaluate(street, 0, at(.25), true).model, 0);
  near(evaluate(street, 0, at(.5), true).model, .39);
  near(evaluate(street, 0, at(.75), true).model, .39);
  near(evaluate(street, 0, at(.25), false).model, .39);
});

test("surge drainage peaks at six hours, carries through the next rise and expires at eight", () => {
  const direct = Int16Array.of(10, 30, 30, 30, 30, 30, 30);
  const at = (crest, age, stage = 3.4) => waterAt([[-1, 3], [0, crest], [age, stage]]);
  for (const [crest, age, addition] of [[4.069,6,0], [4.07,3,.375], [4.07,6,.75],
      [5.069,6,.75], [5.07,6,1.5], [5.07,7,.75], [5.07,8,0]]) {
    near((at(crest, age).lag?.addition || 0), addition);
  }
  near(evaluate(direct, 0, at(5.07, 6), true).model, 3.9);
  // A later rising limb does not restart the previous crest's release.
  const rising = waterAt([[-1, 3], [0, 5.07], [5, 3.2], [6, 3.4]]);
  assert.equal(rising.ebb, null);
  near(evaluate(direct, 0, rising).model, 3.9);
  assert.equal(waterAt([[0, 5.1], [6, 3.4]]).lag, null, "No clock for a crest at the edge of history");
});

test("delayed water is limited by the crest, can stay behind a wall and cannot wet an unreached path", () => {
  const split = Int16Array.of(10, 51, 45, 55, 45, 55, 45);
  const ebb = waterAt([[-1, 3], [0, 5.2], [6, 4.8]]);
  const depths = evaluate(split, 0, ebb, true);
  near(depths.model, 3.8);
  near(depths.possible, 0);
  assert.equal(depths.uncertain, true);
  near(evaluate(split, 0, waterAt([[-1, 3], [0, 5.2], [9, 3]])).model, 2);
  const developed = Int16Array.of(15, 42, 25, 42, 25, 42, 25);
  const moderate = waterAt([[-1, 3], [0, 4.22], [6, 4.1]]);
  near(evaluate(developed, 0, moderate, true).model, 4.22 - fillingPenalty(4.22, floodThresholds) - 1.5);
  near(evaluate(developed, 0, moderate, false).model, 4.1 - 1.5);
});

test("a lower pipe outlet can release stored water before the next surge-affected rise", () => {
  const basin = Int16Array.of(10, 50, 48, 50, 21, 50, 21);
  const rebound = waterAt([[-1, 3], [0, 5.5], [5, 1.7], [6, 2.5]]);
  const depths = evaluate(basin, 0, rebound);
  near(depths.model, 3);
  near(depths.possible, 1.1);
  near(depths.gateOpen, 1.1);
});

test("a disconnected depression drains through the ebb and stays dry on a sub-sill rebound", () => {
  const basin = Int16Array.of(23, 46, 46, 40, 30, 36, 30);
  const levels = [[0, 2], [1, 5], [2, 3], [3, 1.8], [4, 2.7], [5, 4.2]];
  const at = end => routedWater(historyAtHours(levels.slice(0, end), 0), floodThresholds, 20);
  near(evaluate(basin, 0, at(3)).model, .7);
  for (const i of [4,5,6]) near(evaluate(basin, 0, at(i)).model, 0);
  near(evaluate(basin, 0, at(6)).possible, 1.9);
});

test("hourly playback keeps native crest timestamps, respects gaps and skips daily peaks as history", () => {
  const row = (minutes, level, extras = {}) => ({time: minutes * 60000, level,
    timelineIntervalMinutes: 60, sourceStationId: "8531680", ...extras});
  const native = (minutes, level) => row(minutes, level, {observationInterval: "instantaneous"});
  const rows = [row(-60, 4), row(0, 4.8), row(60, 3.7)];
  const end = {...rows[2], [NATIVE_HISTORY]: [native(-6, 4.7), native(12, 5.09), native(24, 4.6), native(42, 4.1)]};
  const read = e => timedHistory(e, rows, e.level, r => r.level, r => r.time);
  assert.deepEqual(read(end).map(r => r.level), [4.7, 5.09, 4.6, 4.1, 3.7]);
  const ebb = routedWater(read(end), floodThresholds, 20).ebb;
  assert.equal(ebb.level, 5.09);
  near(ebb.hours, .8);
  assert.deepEqual(read({...end, [CANONICAL_HISTORY]: [row(45, null, {isMissingTimelineFrame: true})]}).map(r => r.level), [3.7]);
  const placeholder = row(30, null, {isMissingTimelineFrame: true});
  assert.deepEqual(read({...end, [CANONICAL_HISTORY]: [placeholder]}).map(r => r.level), read(end).map(r => r.level));
  const outage = {...end, [NATIVE_HISTORY]: [native(12, 5.09), native(48, 4)]};
  assert.deepEqual(read(outage).map(r => r.level), [4, 3.7]);
  assert.deepEqual(read({...end, isDailyMaximum: true}).map(r => r.level), [3.7]);
  assert.deepEqual(read({...end, sourceStationId: "other"}).map(r => r.level), [3.7]);
});

test("indexed painting preserves developed and undeveloped colors for the same control class", () => {
  const {paintIndexed} = require("../tools/highlands_hydraulics/model.cjs");
  const control = Int16Array.of(25, 25, 25, 25, 25, 25, 25);
  const mask = Uint8Array.of(1, 0);
  const rgba = new Uint8Array(8);
  const water = waterAt([[-1, 2], [0, 3.07]]);
  for (const mode of ["depth", "dynamic"]) {
    rgba.fill(0);
    paintIndexed(control, Uint16Array.of(0, 0), rgba, water, mode, palette, mask);
    assert.deepEqual([...rgba], mode === "depth"
      ? [0,0,0,0,1,2,3,225] : [0,0,0,0,10,20,30,225]);
  }
});

test("surge at both ends of a continuous history is required for delayed drainage", () => {
  const history = historyAtHours([[-1,3],[0,5.2],[3,3.3],[5,3.1],[6,3.4]]);
  const model = () => routedWater(history, floodThresholds, 20);
  near(model().lag.addition, 1.5);
  history[1].row.tideMllwFt = history[1].level + 2.82;
  assert.equal(model().lag, null);
  delete history[1].row.tideMllwFt;
  history.at(-1).row = {};
  assert.equal(model().lag, null);
  const {predictedTideFt} = require("../tools/highlands_hydraulics/model.cjs");
  near(predictedTideFt(3 * 3600000, [[0,0,0],[360,4000,1]]), 2);
  assert.equal(predictedTideFt(3 * 3600000, [[0,0,0],[600,4000,1]]), null);
  const extrema = [[-360,3400,0],[0,6200,1],[360,3000,0]];
  for (const sample of history) sample.row = {sourceStationId:"8531680"};
  assert.equal(routedWater(history, floodThresholds, 20, extrema).lag, null, "forecast lacks an issued surge or tide");
  for (const sample of history) sample.row.source = "noaa-water-level";
  near(routedWater(history, floodThresholds, 20, extrema).lag.addition, 1.5);
  history.at(-1).row.sourceStationId = "other";
  assert.equal(routedWater(history, floodThresholds, 20, extrema).lag, null);
});

test("a pulse must clear the sill and travel the route before an inland cell fills", () => {
  const {travelWater, travelMinutes} = require("../tools/highlands_hydraulics/model.cjs");
  const shape = [[0,2], [10,4], [20,4], [30,2], [40,2], [60,2]];
  const at = index => travelWater(shape.slice(0,index+1).map(([minute,level]) =>
    ({time:minute*60000,level,row:{surgeFt:0}})), floodThresholds, 20);
  const depth = (i,seconds) => at(i).depthAt(10,30,30,false,travelMinutes(seconds));
  near(depth(1,0), 5 * 3/60);
  near(depth(1,300), 0);
  near(depth(2,300), depth(1,0));
  near(depth(2,600), 0);
  assert.ok(depth(3,600) > 0);
  near(at(5).depthAt(10,45,30,false,0), 0);
  near(at(0).depthAt(10,15,15,false,5), 0);
});

test("ponded water survives a smaller reversal without recharging a closed basin", () => {
  const {travelWater} = require("../tools/highlands_hydraulics/model.cjs");
  const history = [[0,0],[10,4],[40,4],[50,0],[65,0],[160,0],[190,2.8],[400,0],[780,0],[800,2.8]];
  const at = n => travelWater(history.slice(0,n).map(([minute,level]) =>
    ({time:minute*60000,level,row:{surgeFt:0}})),floodThresholds,20);
  const d = n => at(n).depthAt(20,30,28,false,0);
  assert.ok(d(4)>d(5) && d(5)>d(6) && d(6)>0);
  near(d(7), .8*(1-(190-43)/720));
  // The first downcrossing of 2.8 ft was at minute 43.
  near(d(8), .8*(1-(400-43)/720));
  near(d(9),0);
  near(d(10),0);
  near(at(8).depthAt(20,50,28,false,0),0);
});

test("Avalon basin storage loses half in six hours and all in twelve from outlet downcrossing", () => {
  const {travelWater} = require("../tools/highlands_hydraulics/model.cjs");
  const history = [[0,4],[60,4],[61,0],[76,0],[181,0],[421,0],[781,0],[800,4],[860,4],[861,0],[1200,0]];
  const water = travelWater(history.map(([minute,level]) =>
    ({time:minute*60000,level,row:{surgeFt:0}})),floodThresholds,20);
  const depth = (minute, stage, outlet=20) => {
    water.selectTime(minute*60000, stage);
    return water.depthAt(10,30,outlet,false,0);
  };
  near(depth(60,4),3);
  near(depth(61,0) - depth(76,0),1.2*15/60);
  // The tide crosses the 2-ft escape sill halfway between minutes 60 and 61.
  near(depth(420.5,0),.5);
  near(depth(780.5,0),0);
  near(depth(420.5,0,10),0);
  assert.ok(depth(1200,0)>.5); // A second admitted tide replenishes the basin.
});

test("a short grate pulse can retain only the depth it delivered before its outlet closed", () => {
  const {travelWater} = require("../tools/highlands_hydraulics/model.cjs");
  const history = [[0,4],[6,4],[7,0],[367,0],[727,0]];
  const water = travelWater(history.map(([minute,level]) =>
    ({time:minute*60000,level,row:{surgeFt:0}})),floodThresholds,20);
  const depth = minute => {
    water.selectTime(minute*60000, 0);
    return water.depthAt(10,30,30,false,0,false,true);
  };
  // The grate delivers .01 ft/min for 6.25 minutes. The outside tide
  // crosses the 3-ft sill at minute 6.25, with just .0625 ft in storage.
  near(depth(366.25), .03125);
  near(depth(726.25), 0);
});

test("a dated first reading after a gap and an isolated crest have distinct semantics", () => {
  const {travelWater}=require("../tools/highlands_hydraulics/model.cjs");
  const frame=row=>travelWater([{row,time:0,level:5}],floodThresholds,20);
  near(frame({}).depthAt(10,30,25,false,15),0);
  near(frame({isDailyPeakOnly:true}).depthAt(10,30,25,false,15),4);
});


test("street storage fills faster only after admission; road and land keep separate traces and colors", () => {
  const {travelWater, travelPoint, surfaceGroups, paintTravel, travelMinutes} = require("../tools/highlands_hydraulics/model.cjs");
  const data = Int16Array.of(10, 30, 30, 30, 30, 30, 30);
  const travel = Int16Array.of(60,60,60,1, 60,60,60,0);
  const grouping = surfaceGroups(data, Uint16Array.of(0,0), travel, Uint8Array.of(0,0));
  const history = [[0,2],[10,4],[30,4],[40,0],[70,0]];
  const until = n => travelWater(history.slice(0,n).map(([minute,level]) =>
    ({time:minute*60000,level,row:{surgeFt:0}})), floodThresholds, 20);
  const point = (cell, water) => travelPoint(data,0,travel,cell,water,false).model;
  const incoming = until(2);
  near(point(1,incoming), .15);
  near(point(0,incoming), .6);
  near(incoming.depthAt(10,50,30,false,0,true), 0);
  near(travelMinutes(60), 2);
  near(travelMinutes(61), 2.25);
  near(travelMinutes(32767), -1);
  near(travelMinutes(-32768), -1);
  const pixels = new Uint8Array(8);
  paintTravel(data,grouping,pixels,incoming,"depth",{...palette,depthBreaks:[.5]});
  assert.deepEqual([...pixels],[4,5,6,225,1,2,3,225]);
  // Start the ebb at equal depths to compare release rates directly.
  const saturated = [[0,4],[60,4],[120,0]].map(([minute,level]) =>
    ({time:minute*60000,level,row:{surgeFt:0}}));
  const ebb = travelWater(saturated,floodThresholds,20);
  near(point(0,ebb),point(1,ebb));
  assert.ok(point(0,ebb)>0 && point(0,ebb)<3);
});

test("grate backup requires positive head, fills gradually after arrival and releases stored water", () => {
  const {travelWater, travelPoint, surfaceGroups, paintTravel} = require("../tools/highlands_hydraulics/model.cjs");
  const fields = Int16Array.of(20,80,80,80,20,80,20);
  const slow = 300, missing = 32767;
  const grates = Int16Array.of(30,0, 30,slow, 40,0, missing,missing);
  const travel = new Int16Array(16);
  const developed = Uint8Array.of(1,1,1,1);
  const indices = Uint16Array.of(0,0,0,0);
  const groups = surfaceGroups(fields,indices,travel,developed,grates);
  const levels = [[0,2],[10,3],[20,3],[30,3.2],[40,3.2],[50,0],[70,0]];
  const waterAtFrame = n => travelWater(levels.slice(0,n).map(([minute,level]) =>
    ({time:minute*60000,level,row:{surgeFt:0}})),floodThresholds,20);
  const point = (frame,cell) => travelPoint(fields,0,travel,cell,waterAtFrame(frame),true,grates);
  near(point(3,0).model,0);
  near(point(4,0).model,.1);
  near(point(4,1).model,0);
  near(point(5,0).model,.2);
  near(point(5,1).model,.1);
  near(point(5,2).model,0);
  near(point(5,3).model,0);
  near(point(5,0).surface,0);
  assert.ok(point(6,0).model < .2 && point(6,0).model > 0);
  near(point(7,0).model,0);
  for (const mode of ["depth","dynamic"]) {
    const pixels = new Uint8Array(16);
    paintTravel(fields,groups,pixels,waterAtFrame(4),mode,palette);
    assert.deepEqual([pixels[3],pixels[7],pixels[11],pixels[15]],[225,0,0,0]);
  }
  const snapshot = stage => travelWater([{level:stage,time:NaN}],floodThresholds,20);
  near(snapshot(3).depthAt(20,30,20,false,0,false,true),0);
  near(snapshot(3.1).depthAt(20,30,20,false,0,false,true),1.1);
  near(snapshot(3.1).depthAt(20,30,20,false,-1,false,true),0);
});

test("published grate inventory and grid agree on coverage and the four John and Jackson locations", () => {
  const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
  const root = path.join(__dirname,"../assets/highlands-hydraulics");
  const study = JSON.parse(fs.readFileSync(path.join(root,"grate-study.geojson")));
  const manifest = JSON.parse(fs.readFileSync(path.join(root,"manifest.json")));
  assert.deepEqual(study.study,manifest.grateSurcharge);
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(root,"grate-surcharge.i16.gz"))).digest("hex"),study.study.gridSha256);
  assert.equal(study.features.length,478);
  assert.equal(new Set(study.features.map(f=>f.properties.id)).size,478);
  const enabled = study.features.filter(f=>f.properties.activationFtNAVD88 !== null);
  assert.equal(enabled.length,114);
  assert.ok(enabled.every(f=>f.properties.onPipeEndpoint && f.properties.mappedOutfalls.length));
  const corners = enabled.filter(f=>Math.abs(f.geometry.coordinates[0]+73.98452)<.00008 && Math.abs(f.geometry.coordinates[1]-40.40092)<.00006);
  assert.deepEqual(corners.map(f=>f.properties.activationFtNAVD88).sort(),[2.9,3.0,3.2,3.5]);
  assert.ok(corners.every(f=>f.properties.mappedOutfalls[0]==="NJG0147885O0063581"));
});

test("solid uncertainty green starts at a quarter foot of bathtub depth on routed-dry land", () => {
  const {paintBathtub} = require("../tools/highlands_hydraulics/model.cjs");
  const ground = [10, 20, 21, -32768, -5];
  const fields = Int16Array.from(ground.flatMap(g => [g,32767,32767,32767,32767,32767,32767]));
  const indices = Uint16Array.of(0,0,1,2,3,0,4,0,0,0);
  const land = {width:5,height:2,landRuns:[0,5,6,10]};
  const routed = new Uint8ClampedArray(40);
  routed.set([56,211,255,225],4);
  routed.set([19,46,131,225],28);
  const paintAt = stage => {
    const pixels = routed.slice();
    paintBathtub(pixels,fields,indices,land,stage);
    return Array.from({length:10},(_,i)=>[...pixels.slice(4*i,4*i+4)]);
  };
  const at = paintAt(2);
  assert.deepEqual(at[0],[99,212,113,205]); // below the tide, with no connected route
  assert.deepEqual(at[1],[56,211,255,225]); // admitted water retains every channel
  for (const i of [2,3,4,5]) assert.equal(at[i][3],0); // equality, higher land, no-data, open water
  assert.deepEqual(at[6],[99,212,113,205]);
  for (const i of [0,8,9]) {
    assert.equal(paintAt(1.24)[i][3],0);
    assert.deepEqual(paintAt(1.25)[i],[99,212,113,205]);
    assert.deepEqual(paintAt(1.26)[i],[99,212,113,205]);
  }
  assert.equal(paintAt(-.26)[6][3],0);
  assert.deepEqual(paintAt(-.25)[6],[99,212,113,205]);
  assert.deepEqual(paintAt(-.5)[6],[0,0,0,0]); // falling tide, no historical peak in this comparison
  assert.deepEqual(paintAt(-.5)[7],[19,46,131,225]); // retained water still displayed
  assert.deepEqual(paintAt(NaN).flat(),[...routed]);
});

test("offline uncertainty land mask matches the registered display grid", () => {
  const fs = require("node:fs"), path = require("node:path");
  const root = path.join(__dirname,"..");
  const src = JSON.parse(fs.readFileSync(path.join(root,"assets/highlands-hydraulics/bathtub-land.json")));
  const {columns,rows} = JSON.parse(fs.readFileSync(path.join(root,"assets/highlands-hydraulics/manifest.json")));
  assert.equal(src.width,columns); assert.equal(src.height,rows);
  assert.ok(src.landRuns.length > 0 && src.landRuns.length % 2 === 0);
  assert.ok(src.landRuns.every((n,i,a)=>Number.isInteger(n) && n>=0 && n<=rows*columns && (!i || n>a[i-1])));
});

test("selected forecast time has the same storage as routing only the available history", () => {
  const {travelWater} = require("../tools/highlands_hydraulics/model.cjs");
  const thresholds = {minor:3.07, moderate:4.07, major:5.07};
  const levels = [2, 2.8, 3.5, 4.4, 4.1, 3.5, 3.1, 2.6];
  const history = levels.map((level,i)=>({level,time:i*900000,row:{timelineIntervalMinutes:15}}));
  const full = travelWater(history,thresholds,20);
  for (const i of [4,1,6,3,7]) {
    const selected = history[i];
    full.selectTime(selected.time,selected.level);
    const prefix = travelWater(history.slice(0,i+1),thresholds,20);
    for (const terrain of [[20,27,24,0.5,7.5,true],[25,33,30,0,1,false,true],[0,-5,0,0,0,false]]) {
      assert.ok(Math.abs(full.depthAt(...terrain)-prefix.depthAt(...terrain))<1e-8);
    }
  }
});
