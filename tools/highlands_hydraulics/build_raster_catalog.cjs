// Build with Node, sharp and pngjs. The display PNG is the source for every WebP.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const sharp = require("sharp");
const { PNG } = require("pngjs");
const model = require("./model.cjs");
const root = path.resolve(__dirname, "../..");
const source = path.join(root, "assets/highlands-hydraulics");
const out = process.argv[2] || path.join(root, "assets/highlands-rasters");
const forecastFile = process.argv[3];
const config = require("../app/town-profile.json").config;
const { width, height } = config.overlays.worldFileRasterSize;
const cells = width * height;
const min = -50,
  max = 200; // tenths of a foot NAVD88
const ebbDrops = [0.2, 0.6, 1.2, 2.4];
const phases = ["rising", "crest", ...ebbDrops.map(drop => "ebb-" + Math.round(10*drop)), "peak"];
const breaks = [0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];
const colors = [
  [0, 0, 0, 0],
  [99, 212, 113, 205],
  ...[
    [125, 249, 255],
    [93, 231, 255],
    [56, 211, 255],
    [27, 183, 245],
    [22, 140, 235],
    [21, 107, 224],
    [24, 83, 198],
    [23, 62, 168],
    [19, 47, 132],
    [11, 30, 91],
    [5, 14, 51],
    [244, 167, 66],
    [231, 76, 60],
    [125, 60, 152],
  ].map((rgb) => [...rgb, 225]),
];
const thresholds = config.thresholds.navd88;
const stageBreaks = [thresholds.moderate, thresholds.major];
const fileHash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 24);
const crc32 = zlib.crc32;
function chunk(name, bytes) {
  const tag = Buffer.from(name);
  const buf = Buffer.allocUnsafe(12 + bytes.length);
  buf.writeUInt32BE(bytes.length);
  tag.copy(buf, 4);
  bytes.copy(buf, 8);
  buf.writeUInt32BE(crc32(bytes, crc32(tag)), buf.length - 4);
  return buf;
}
const header = Buffer.alloc(13);
header.writeUInt32BE(width);
header.writeUInt32BE(height, 4);
header[8] = 8;
header[9] = 3;
const pngHeader = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", header),
  chunk("PLTE", Buffer.from(colors.flatMap((c) => c.slice(0, 3)))),
  chunk("tRNS", Buffer.from(colors.map((c) => c[3]))),
]);
const end = chunk("IEND", Buffer.alloc(0));
const encoded = new Map(),
  checks = { variants: 0, unique: 0 };
const objects = path.join(out, "files");
fs.mkdirSync(objects, { recursive: true });
async function saveDisplay(plane) {
  // plane includes the leading PNG filter byte on each scanline (filter None).
  const digest = fileHash(plane);
  if (encoded.has(digest)) return encoded.get(digest);
  const work = (async () => {
    const png = Buffer.concat([pngHeader, chunk("IDAT", zlib.deflateSync(plane, { level: 5 })), end]);
    const id = fileHash(png),
      base = path.join(objects, id);
    const webp = await sharp(png).webp({ lossless: true, effort: 1 }).toBuffer();
    const [a, b] = await Promise.all([png, webp].map((bytes) => sharp(bytes).ensureAlpha().raw().toBuffer()));
    if (!a.equals(b)) throw Error("WebP differs from its PNG: " + id);
    fs.writeFileSync(base + ".png", png);
    fs.writeFileSync(base + ".webp", webp);
    checks.unique++;
    return id;
  })();
  encoded.set(digest, work);
  return work;
}
function pngRgb(bytes, w, h) {
  return sharp(bytes, { raw: { width: w, height: h, channels: 3 } })
    .png({ compressionLevel: 6 })
    .toBuffer();
}
function buildHistory(stage, phase) {
  if (phase === "peak") return [{ time: NaN, level: stage, row: { isHistoricalCrestOnly: true } }];
  const rise = 0.77, fall = 0.75; // ft/hour, median Sandy Hook hourly changes
  const drop = phase.startsWith("ebb-") ? Number(phase.slice(4))/10 : 0;
  const crest = Math.min(20, stage + drop);
  const rows = [];
  for (let i = -24; i <= 0; i++) rows.push({ level: crest + rise*i/4, time: i*900000 });
  if (phase !== "rising") rows.push({ level: crest, time: 900000 });
  // Follow one continuous rise, crest and recession. Short first-ebb frames
  // include only the storage that could have arrived since that nearby crest.
  const duration = (crest - stage) / fall * 3600000;
  const steps = Math.ceil(duration / 900000);
  for (let i = 1; i <= steps; i++) rows.push({
    level: crest + (stage - crest)*i/steps, time: 900000 + duration*i/steps,
  });
  return rows.map(point => ({...point, row: {timelineIntervalMinutes: 15}}));
}
function band(value, edges) {
  let i = 0;
  while (i < edges.length && value >= edges[i] - 1e-8) i++;
  return i;
}
async function build() {
  const fieldsFile = fs.readFileSync(path.join(source, "controls.index.gz"));
  const { fields, indices } = await model.decodeIndexedGrid(new Response(fieldsFile), cells);
  const i16 = (name) => {
    const b = zlib.gunzipSync(fs.readFileSync(path.join(source, name)));
    return new Int16Array(b.buffer, b.byteOffset, b.length / 2);
  };
  const times = i16("travel-seconds-road.i16.gz"),
    grates = i16("grate-surcharge.i16.gz");
  const mask = PNG.sync.read(
    fs.readFileSync(path.join(root, "assets/hydraulic-penalty/HighlandsDevelopedMask5ft.png")),
  );
  const landRuns = require(path.join(source, "bathtub-land.json")).landRuns;
  const land = new Uint8Array(cells);
  for (let i = 0; i < landRuns.length; i += 2) land.fill(1, landRuns[i], landRuns[i + 1]);
  // Land use represents neighborhood resistance. Average a 45-foot window of
  // valid terrain only. Sills, ground, roads and grate connectivity stay on
  // their own original cells. Never smooth water or route across a wall.
  const resistance = new Uint8Array(cells);
  const stride = width + 1;
  const coverage = new Uint32Array(stride * (height + 1));
  const developed = new Uint32Array(coverage.length);
  for (let y=0; y<height; y++) {
    let valid=0, urban=0;
    for (let x=0; x<width; x++) {
      const c=y*width+x, i=(y+1)*stride+x+1;
      if (fields[indices[c]*7] !== -32768) {
        valid++;
        urban += Number(mask.data[c*4+2] >= 128);
      }
      coverage[i]=coverage[i-stride]+valid;
      developed[i]=developed[i-stride]+urban;
    }
  }
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const top=Math.max(0,y-4)*stride, bottom=Math.min(height,y+5)*stride;
    const left=Math.max(0,x-4), right=Math.min(width,x+5);
    const sum = a => a[bottom+right]-a[top+right]-a[bottom+left]+a[top+left];
    const count=sum(coverage);
    if (count) resistance[y*width+x]=Math.round(8*sum(developed)/count);
  }
  const ids = new Uint32Array(cells),
    reps = [-1],
    classes = new Map();
  const idPixels = Buffer.alloc(cells * 3),
    elevPixels = Buffer.alloc(cells * 3);
  for (let c = 0; c < cells; c++) {
    const off = indices[c] * 7,
      g = fields[off];
    if (g === -32768) continue;
    const t = 4 * c;
    const k = [
      indices[c],
      times[t + 3],
      resistance[c],
      grates[2 * c],
      model.travelMinutes(times[t]),
      model.travelMinutes(times[t + 1]),
      model.travelMinutes(times[t + 2]),
      model.travelMinutes(grates[2 * c + 1]),
    ].join("/");
    let id = classes.get(k);
    if (!id) {
      id = reps.length;
      reps.push(c);
      classes.set(k, id);
    }
    ids[c] = id;

    elevPixels.writeUInt16BE(g + 32768, 3 * c);
  }
  // Neighboring lookup pixels with similar controls compress well in the query PNGs.
  const ordered = [...classes.keys()].sort(),
    remap = new Uint32Array(reps.length),
    sorted = [-1];
  for (const k of ordered) {
    const id = classes.get(k);
    remap[id] = sorted.length;
    sorted.push(reps[id]);
  }
  for (let id = 0; id < reps.length; id++) reps[id] = sorted[id];
  for (let c = 0; c < cells; c++) {
    ids[c] = remap[ids[c]];
    idPixels.writeUIntBE(ids[c], 3 * c, 3);
  }
  classes.clear();
  const groups = await pngRgb(idPixels, width, height);
  if (!forecastFile) {
    fs.writeFileSync(path.join(out, "groups.png"), groups);
    fs.writeFileSync(path.join(out, "ground.png"), await pngRgb(elevPixels, width, height));
  } else {
    // PNG compression can vary by platform; compare the decoded grid identities.
    const sharedGroups = PNG.sync.read(fs.readFileSync(process.argv[4] || path.join(root, "assets/highlands-rasters/groups.png")));
    for (let c=0; c<cells; c++) {
      if (sharedGroups.data.readUIntBE(c*4,3) !== ids[c])
        throw Error("Forecast query groups do not match the published terrain.");
    }
  }
  const queryWidth = 768, queryHeight = Math.ceil((reps.length * 3) / queryWidth);
  console.log("Query groups:", reps.length, "height:", queryHeight);
  const frames = {}, initialization = {};
  const forecast = forecastFile && JSON.parse(fs.readFileSync(forecastFile));
  function* archiveFrames() {
    for (const phase of phases) for (let level=min; level<=max; level++) {
      const stage=level/10;
      yield {key:phase+"/"+level,stage,water:model.travelWater(buildHistory(stage, phase), thresholds, 20)};
    }
  }
  const sequence = forecast ? require("./forecast_frames.cjs").forecastFrames(forecast,root,thresholds,initialization) : archiveFrames();
  const start = Date.now();
  for (const {key,stage,water} of sequence) {
    const depth = new Uint8Array(reps.length),
      severity = new Uint8Array(reps.length);
    const queries = Buffer.alloc(queryWidth * queryHeight * 3);
    for (let id = 1; id < reps.length; id++) {
      const c = reps[id],
        off = indices[c] * 7;
      const d = model.travelPoint(fields, off, times, c, water, resistance[c]/8, grates);
      if (d.model > 1e-8) {
        depth[id] = 2 + band(d.model, breaks);
        severity[id] = 13 + band((d.backup > d.surface ? grates[2 * c] : fields[off + 1]) / 10, stageBreaks);
      }
      const q = 9 * id;
      [d.model, d.surface, d.possible, d.gateOpen].forEach((ft, i) => {
        let n = Math.round(ft * 1000);
        if (ft > 1e-8) n = Math.max(1, n);
        if (ft > 0.5 + 1e-9) n = Math.max(501, n);
        queries.writeUInt16BE(n, q + i * 2);
      });
      queries[q + 8] = Number(d.uncertain);
    }
    const planeBytes = (width + 1) * height;
    const depthPlane = Buffer.alloc(planeBytes),
      stagePlane = Buffer.alloc(planeBytes);
    for (let c = 0; c < cells; c++) {
      const id = ids[c],
        p = c + 1 + Math.floor(c / width);
      if (depth[id]) {
        depthPlane[p] = depth[id];
        stagePlane[p] = severity[id];
      } else if (id && land[c] && fields[indices[c] * 7] <= (stage - 0.25) * 10 + 1e-8) {
        depthPlane[p] = stagePlane[p] = 1;
      }
    }
    const [depthId, stageId] = await Promise.all([saveDisplay(depthPlane), saveDisplay(stagePlane)]);
    const query = await pngRgb(queries, queryWidth, queryHeight),
      queryId = fileHash(query);
    const queryFile = path.join(objects, queryId + ".png");
    if (!fs.existsSync(queryFile)) fs.writeFileSync(queryFile, query);
    frames[key] = {
      depth: depthId,
      dynamic: stageId,
      query: queryId,
    };
    checks.variants += 2;
    if (checks.variants % 100 === 0) console.log(key, checks, Math.round((Date.now() - start) / 1000) + "s");
  }
  if (forecast) {
    const run = fileHash(Buffer.from(JSON.stringify([forecast.sourceType, forecast.issuedUtc, frames])));
    const pack = {version:1, run, width, height, queryWidth, queryHeight, initialization, forecast, frames};
    fs.writeFileSync(path.join(out,"current.json"),JSON.stringify(pack));
    console.log("Packaged forecast",run,Object.keys(frames).length,"frames",initialization);
    return;
  }
  fs.writeFileSync(
    path.join(out, "catalog.json"),
    JSON.stringify({ version: 2, ebbDrops, width, height, min, max, queryWidth, queryHeight, phases, frames }) + "\n",
  );
}
build().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
