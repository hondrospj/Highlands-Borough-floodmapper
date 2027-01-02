// Run from any directory with node tools/verify-coast.mjs. No network, DOM,
// renderer or installed dependencies are required.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { gunzipSync } from 'node:zlib';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const sha = (bytes, encoding = 'hex') => createHash('sha256').update(bytes).digest(encoding);
const page = read('index.html').toString();
const prefix = 'assets/fleet/';
const data = file => read(prefix+file);
const context = { window: {} };

// Verify both script layouts. Loading optional details must never remove
// the renderer readiness transition or stall a flat map.
const controller = page.includes('/mapper-export-3d.js?')
  ? prefix+'mapper-export-3d.js' : 'assets/mapper-ui/3d/north-wildwood-3d.js';
const controllerBytes = read(controller);
const controllerSource = controllerBytes.toString();
new Script(controllerSource,{filename:controller});
const startup = controllerSource.slice(controllerSource.indexOf('async function ensure3dMap('),
  controllerSource.indexOf('function waitFor3dMapIdle('));
assert(startup.includes('document.body.classList.add("map-3d-ready")'));
assert(startup.includes('document.body.dataset.map3d = "ready"'));
assert(!startup.includes('await syncBuildings3d('),'optional buildings must not block terrain');
assert(startup.includes('if (!prepareRoofs) requestBuildingLayer()'));
// Hold the first renderer open, just as on a slow phone. A second choice
// must take precedence, including over an open depth card.
{
  const selection = controllerSource.slice(controllerSource.indexOf('focusLandmark = async function'),
    controllerSource.indexOf('function flushQueuedViewpoint()'));
  const moves = [], modes = [];
  let ready = false, release;
  const busy = new Promise(resolve => { release = resolve; });
  const env = {
    townAddressSearchGeneration:1, glStyleReady:true, glMapPromise:busy,
    map3dReady:()=>ready, actual3dMode:()=>ready, layerVisible:()=>true,
    setMapClickMode:mode=>modes.push(mode), glMap:{jumpTo:v=>moves.push(v)},
    checkRoofDetail(){}, MAP_MAX_ZOOM:20, THREE_D_PITCH:60
  };
  new Script(selection).runInNewContext(env);
  const first = env.focusLandmark(-74,39,35,17);
  env.townAddressSearchGeneration++;
  const last = env.focusLandmark(-75,40,95,18,45);
  ready = true;
  release();
  assert.equal(await first,false);
  assert.equal(await last,true);
  assert.deepEqual(modes,['building']);
  assert.equal(moves.length,1);
  assert.deepEqual([...moves[0].center],[-75,40]);
  assert.equal(env.pendingBearing,95);
  assert.equal(moves[0].pitch,45);
  ready = false;
  const cleared = env.focusLandmark(-76,39,20,17);
  env.townAddressSearchGeneration++;
  ready = true;
  assert.equal(await cleared,false);
  assert.equal(moves.length,1);
}
const geoPath = prefix+'vendor/geotiff@2.1.3/geotiff.js';
const geo = read(geoPath);
const runtime = controller.startsWith(prefix) ? data('runtime.js').toString() : page;
assert(runtime.includes('./'+geoPath+'?v='+sha(geo).slice(0,16)));
assert(runtime.includes('sha256-'+sha(geo,'base64')));
assert(!page.includes('<script src="./'+geoPath),'GeoTIFF should only load on demand');

for (const leaf of ['coast-data.js','coast-controls.js','coast-streets.js','coast-layout.css',
                   'point-depth-forecast.js','point-depth-forecast.css']) {
  const tags = [...page.matchAll(/<(script|link)\b[^>]*>/g)].map(t=>t[0])
    .filter(t=>t.includes('/'+leaf+'?v=') && !t.includes('rel="preload"'));
  assert.equal(tags.length,1,leaf+' inclusion');
  const bytes = data(leaf), tag = tags[0];
  assert(tag.includes('./'+prefix+leaf+'?v='+sha(bytes).slice(0,16)+'"'),leaf+' version');
  assert(tag.includes('integrity="sha256-'+sha(bytes,'base64')+'"'),leaf+' integrity');
  if (leaf.endsWith('.js')) {
    const script = new Script(bytes.toString(),{filename:leaf});
    if (['coast-data.js','coast-streets.js'].includes(leaf)) script.runInNewContext(context);
  }
}
assert(page.indexOf('/coast-streets.js?') < page.indexOf('/point-depth-forecast.js?'));
assert.doesNotMatch(page,/<(?:script|link)[^>]+coast-(?:3d|decode|footprints|surfaces)\./,
  '3D payload must be fetched only on demand');
const {coastalDistrict:district,coastalStreets:roads} = context.window;
const catalog = JSON.parse(data('coast-landmarks.json'));
const {buildings:sites} = catalog;
assert.equal(district.town,catalog.town);
assert.equal(JSON.stringify(district.anchor),JSON.stringify(roads.anchor));
assert(roads.blocks.length && roads.names.length>1 && roads.sx>0 && roads.sy>0);
for (const block of roads.blocks) {
  assert(roads.names[block[0]] && block.length>=9 && block.length%2===1,'street block');
  assert(block.every(Number.isFinite));
}
const packed = {};
for (const [key,leaf] of Object.entries({
  decoder:'coast-decode.js', renderer:'coast-3d.js',
  footprints:'coast-footprints.bin', surfaces:'coast-surfaces.bin'
})) {
  const asset=district[key], bytes=data(leaf);
  assert.equal(asset.url,'./'+prefix+leaf+'?v='+sha(bytes).slice(0,16));
  assert.equal(asset.integrity,'sha256-'+sha(bytes,'base64'));
  assert.equal(bytes.length,asset.bytes);
  if (leaf.endsWith('.js')) new Script(bytes.toString(),{filename:leaf});
  else packed[key]=gunzipSync(bytes,{maxOutputLength:35000000});
}
const {rows,signs,town,version,anchor} = JSON.parse(packed.footprints);
assert.equal(version,1);
assert.equal(town,district.town);
assert.equal(JSON.stringify(anchor),JSON.stringify(district.anchor));
assert.equal(rows.length,district.count);
assert.equal(new Set(rows.map(r=>r[0])).size,rows.length);
assert.equal(sites.length,50);
assert.equal(signs.length,50);
assert.equal(district.places.length,50);
assert.equal(new Set(sites.map(s=>s.name)).size,50);
assert.equal(new Set(sites.map(s=>s.id)).size,50);
const buffer=packed.surfaces;
assert.equal(buffer.length,district.surfaces.raw);
assert.equal(buffer.toString('ascii',0,4),'B3D1');
assert.equal(buffer.readUInt32LE(4),rows.length);
const landmarks = new Set(), associations = new Set();
let offset=16,totalV=0,totalI=0;
for (const [index,row] of rows.entries()) {
  const [id,lon,lat,rings,height,grade,floors,slot,nsi]=row;
  assert(Number.isSafeInteger(lon) && Number.isSafeInteger(lat));
  assert(Math.abs(lon/1e7-anchor[0])<.2 && Math.abs(lat/1e7-anchor[1])<.2);
  assert(height>0 && floors>0 && Number.isInteger(grade) && rings.length,id);
  for(const ring of rings)assert(ring.length>=6 && !(ring.length%2) && ring.every(Number.isSafeInteger));
  if(nsi!=null) {
    assert(!associations.has(nsi),'duplicate NSI match '+nsi);
    associations.add(nsi);
  }
  const x=buffer.readInt32LE(offset),y=buffer.readInt32LE(offset+4);
  const base=buffer.readInt16LE(offset+8), nv=buffer.readUInt16LE(offset+10), ni=buffer.readUInt32LE(offset+12);
  assert(nv>=3 && ni>=3 && ni%3===0 && Math.abs(x)<1800000 && Math.abs(y)<1800000,id);
  assert(Math.abs(base-grade)<=4,'inconsistent ground '+id);
  offset+=16;
  let top=-Infinity;
  for(let j=0;j<nv;j++)top=Math.max(top,buffer.readInt16LE(offset+4*nv+2*j));
  assert(top>base,id);
  if(slot!=null) {
    assert(Number.isInteger(slot) && slot>=0 && slot<50 && !landmarks.has(slot),id);
    landmarks.add(slot);
    const mark=sites[slot];
    assert.equal(mark.id,id);
    assert.equal(signs[slot][0],mark.name);
    assert.equal(mark.vertexCount,nv);
    assert.equal(mark.triangles,ni/3);
    assert.equal(mark.levels,floors);
    assert(mark.elements.length>=3 && mark.area>0);
    if(mark.heightEstimated) {
      assert.equal(mark.returns,0);
      assert(mark.year===2025 && mark.exteriorSources?.length>0 && mark.method?.length>30);
    } else assert(mark.returns>0);
    assert(Math.abs((top-base)/100-mark.topM)<.12, mark.name);
    assert.deepEqual(mark.coordinates,[lon/1e7,lat/1e7]);
    // Coordinates in the rings are integer offsets from the selected point.
    // At the origin the parity rule must find the shell and exclude every hole.
    for (const [n,ring] of rings.entries()) {
      let inside=false;
      for(let j=0,k=ring.length-2;j<ring.length;k=j,j+=2) {
        const x=ring[j],y=ring[j+1],dx=ring[k]-x,dy=ring[k+1]-y;
        if ((y>0)!==(ring[k+1]>0) && x-y*dx/dy>0) inside=!inside;
      }
      assert.equal(inside,n===0,'Landmark anchor outside occupied area '+mark.name);
    }
    const place=district.places.find(p=>p[0]===mark.name);
    assert(place && place[1]===lon/1e7 && place[2]===lat/1e7 && place.slice(1,8).every(Number.isFinite));
    assert(mark.street && mark.street===row[13] && place[8]===mark.street,mark.name);
    assert(place[4]>0 && place[5]>0 && place[6]>0 && place[7]>=25 && place[7]<=60,mark.name);
  }
  const end=offset+18*nv;
  const pos=(k,j)=>buffer.readInt16LE(offset+2*(j+nv*k));
  for(let j=end;j<end+2*ni;j+=6){
    const a=buffer.readUInt16LE(j),b=buffer.readUInt16LE(j+2),c=buffer.readUInt16LE(j+4);
    assert(Math.max(a,b,c)<nv,id);
    const vx=pos(0,b)-pos(0,a),vy=pos(1,b)-pos(1,a),vz=pos(2,b)-pos(2,a);
    const wx=pos(0,c)-pos(0,a),wy=pos(1,c)-pos(1,a),wz=pos(2,c)-pos(2,a);
    assert(vx*wy!==vy*wx || vy*wz!==vz*wy || vz*wx!==vx*wz,'degenerate triangle '+index);
  }
  totalV+=nv;
  totalI+=ni;
  offset=end+2*ni;
}
assert.equal(landmarks.size,50);
assert.equal(offset,buffer.length);
assert.equal(totalV,buffer.readUInt32LE(8));
assert.equal(totalI,buffer.readUInt32LE(12));
console.log(JSON.stringify({town,features:rows.length,landmarks:landmarks.size,triangles:totalI/3,
  matchedStructures:associations.size,meshBytes:district.surfaces.bytes,overviewBytes:district.footprints.bytes}));
