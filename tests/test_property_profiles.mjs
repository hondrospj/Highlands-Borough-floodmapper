// Offline tests for the exact shipped property code. Run node tests/test_property_profiles.mjs.
// MAPPER_TEST_INDEX can select a separate assembled entry during packaging.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';

const index = process.env.MAPPER_TEST_INDEX
  ? pathToFileURL(process.env.MAPPER_TEST_INDEX) : new URL('../index.html',import.meta.url);
const html = await readFile(index,'utf8');
async function asset(name) {
  const file = './assets/fleet/' + name + '.js';
  const tag = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)].find(m=>m[1].split('?')[0]===file);
  assert.ok(tag,'Missing ' + file);
  const bytes = await readFile(new URL(file,index));
  const hash = createHash('sha256').update(bytes).digest('base64');
  assert.ok(tag[0].includes('integrity="sha256-' + hash + '"'),'Incorrect integrity ' + file);
  return bytes.toString('utf8');
}
const runtime = await asset('runtime');
const view = await asset('mapper-export-3d');
function block(start,end,script=runtime) {
  const from = script.indexOf(start), to = script.indexOf(end,from+1);
  assert.ok(from>=0&&to>from,'Missing application section ' + start);
  return script.slice(from,to);
}
const inline = id => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .find(m=>m[1].includes('id="'+id+'"'))?.[2] || '';
const raw = inline('shorelysafe-verified-first-floors') || '{}';
const registry = JSON.parse(raw);
const certificates = Object.entries(registry.buildings || registry)
  .filter(([,e])=>Number.isFinite(e?.firstFloorNavd88Ft)&&Array.isArray(e.structurePoint));
const nodes = new Map();
function node(id) {
  if(!nodes.has(id))nodes.set(id,{
    textContent:'',innerHTML:'',style:{setProperty(){}},focus(){},setAttribute(){},
    addEventListener(){},querySelector(){return null;}
  });
  return nodes.get(id);
}
node('shorelysafe-verified-first-floors').textContent=raw;
const grid = Array.from({length:421},(_,i)=>(i-20)/10);
const band = grid.map((_,i)=>[421-i,422-i]);
const data = {
  elevationGridFtNavd88:grid, historicFloodEventCountByElevation:grid.map((_,i)=>421-i),
  years:[2026,2050],scenarioOrder:['intermediate'],floodDefinition:{minimumDepthFt:0.1},
  annualFloodEventCount:{intermediate:{estimate:band,lower95:band,upper95:band}},
  observedArchive:{startDate:'2010-01-01',endDate:'2026-01-01'},generatedUtc:registry.historicBaselineGeneratedUtc
};
const parcels=[], structures=[];
const context=vm.createContext({
  document:{getElementById:node,body:{classList:{add(){},remove(){}}}},
  TOWN_CONFIG:{site:{name:'Sample'}},NSI_STRUCTURES_URL:'structures',PARCELS_URL:'parcels',
  fetchJson:async url=>({features:url==='structures'?structures:parcels}),
  nsiStructureFeatures:structures,ensureNsiStructureAssets:async()=>{},
  ensureFloodProjectionData:async()=>data,selectedParcelFeature:null,PARCEL_AREA_STAGES_URL:'',
  getParcelProjectionOptions:async()=>[{share:25,stage:5.1,elevationIndex:70}],
  getSelectedStageNavd88:()=>5.4,buildPointDepthActionHtml:()=>'',formatWaterDepth:n=>n+' ft',
  escapeTownAddressHtml:String,formatSelectedObservedDate:String,sampleDepthModel:async()=>null
});
vm.runInContext([
  block('function pointInRing(','function getParcelRasterRows('),
  block('function normalizeStageValue(','function convertStageForDisplay('),
  block('function formatExpectedFloodCount(','function openPersistentFloodPopup('),
  block('function buildHouseAlertPopup(','function openParcelFloodPrompt('),
  block('function closeFloodHistoryPane(','function hasValidParcelProjectionData('),
  block('function findProjectionElevationIndex(','function wireFloodHistoryPane('),
  block('const verifiedFloorFeatures =','function openNsiStructurePopup('),
  block('function buildParcelAreaPopup(','function openParcelAreaPopup('),
  block('function resolvedFloorFeatures(','function syncNsi3d(',view),
  inline('shorelysafe-verified-first-floor-popup')
].join('\n'),context);
const c=context, body=()=>node('floodHistoryBody').innerHTML;
const square=(x,y,w)=>[[x,y],[x+w,y],[x+w,y+w],[x,y+w],[x,y]];
const parcel=(props={})=>({
  properties:{centroidLon:4,centroidLat:4,elevationNavd88Ft:3.23,...props},
  geometry:{type:'Polygon',coordinates:[square(0,0,8)]}
});
const mixed=parcel({localGroundNavd88Ft:4.8,foundationHeightFt:0.5,modelElevationIndex:73,
  historicFloodEventCount:2,nsi2026HistoricFirstFloorExceedanceCount:1});
for(const missing of [false,true,null,'',' ',NaN,Infinity,[],{}])assert.equal(c.finiteStructureNumber(missing),null);
assert.equal(c.finiteStructureNumber('0'),0);
assert.match(c.buildHouseAlertPopup(parcel({foundationHeightFt:null,nsi2026FoundationHeightFt:null})),/Not available/);
assert.equal(c.getNsiFirstOccupiedFloorNavd88({...mixed.properties,foundationHeightFt:0}),4.8);
assert.equal(c.getNsiFirstOccupiedFloorNavd88({...mixed.properties,foundationHeightFt:-1,modeledFirstFloorNavd88Ft:7.1}),7.1);
assert.match(c.formatNsiImpactStatus(mixed.properties,5.4),/at the occupied/);
assert.match(c.formatNsiImpactStatus(mixed.properties,5.41),/above/);
assert.equal(c.getNsiStructureImpactStyle(mixed.properties,5.4).fillColor,'#fbbf24');
assert.equal(c.getNsiStructureImpactStyle(mixed.properties,5.41).fillColor,'#fb7185');
assert.equal(c.formatSiteElevation(3.2),'3.2');
assert.equal(c.formatSiteElevation(3.23),'3.23');
const ground=await c.parcelGroundProfile(mixed,data);
assert.equal(ground.properties.modelElevationIndex,52);
assert.equal(ground.properties.historicFloodEventCount,data.historicFloodEventCountByElevation[52]);
assert.equal(c.getNsiFirstOccupiedFloorNavd88(ground.properties),null);
assert.equal(c.findProjectionElevationIndex(mixed,data),73);
assert.equal(c.findProjectionElevationIndex(parcel({elevationNavd88Ft:50,modelElevationIndex:420}),data),-1);
const high=await c.parcelGroundProfile(parcel({elevationNavd88Ft:19.4,modelElevationIndex:160}),data);
assert.equal(high.properties.modelElevationIndex,214);
const native=await c.parcelGroundProfile(parcel({elevationSampleMethod:'highest-intersecting-original-five-foot-cell',
  historicFloodEventCount:75,minimumFloodDepthFt:0.1,modelElevationIndex:52}),data);
assert.equal(native.properties.historicFloodEventCount,75);

// A recorded building height must never be mistaken for a parcel-area threshold.
await c.openFloodHistoryPane(mixed,'parcel');
assert.match(body(),/Ground-Reference Estimate/);
assert.match(body(),/3\.23 <small>ft NAVD88/);
assert.match(node('floodHistoryHelpText').textContent,/ground-reference estimate/);
assert.match(node('floodHistoryHelpText').textContent,/3\.3 ft NAVD88/);
assert.doesNotMatch(body(),/floodProjectionAreaSelect|NaN|undefined/);
assert.match(c.buildParcelAreaPopup(mixed,null,false),/Ground History/);
await c.openFloodHistoryPane(mixed,'building');
assert.match(body(),/Estimated Occupied Floor/);
assert.match(body(),/5\.3 <small>ft NAVD88/);
c.PARCEL_AREA_STAGES_URL='area';
await c.openFloodHistoryPane(mixed,'parcel');
assert.match(body(),/floodProjectionAreaSelect/);
assert.match(body(),/Estimated Area Threshold/);
assert.doesNotMatch(body(),/Ground-Reference Estimate/);
c.PARCEL_AREA_STAGES_URL='';

// A hole invalidates the recorded point even when a numeric elevation exists.
const donut=parcel();donut.geometry.coordinates.push(square(3,3,2));
const multi=parcel();multi.geometry={type:'MultiPolygon',coordinates:[[square(-10,-4,2)],donut.geometry.coordinates]};
for(const feature of [donut,multi,parcel({elevationNavd88Ft:null})]) {
  let calls=0;
  c.sampleDepthModel=async(lat,lon,exact)=>{
    calls++;assert.equal(exact,true);assert.ok(c.pointInParcelFeature(feature,lat,lon));return {elevation:0};
  };
  const result=await c.parcelGroundProfile(feature,data);
  assert.equal(calls,1);assert.equal(result.properties.elevationNavd88Ft,0);
  for(const missing of [null,'',false,NaN,Infinity]){
    c.sampleDepthModel=async()=>({elevation:missing});
    await c.openFloodHistoryPane(feature,'parcel');
    assert.match(body(),/Ground elevation is unavailable/);
    assert.doesNotMatch(body(),/floodProjectionYearSlider/);
  }
}
await c.openFloodHistoryPane(parcel({elevationNavd88Ft:48.8}),'parcel');
assert.match(body(),/48\.8 ft NAVD88/);
assert.doesNotMatch(body(),/floodProjectionYearSlider/);


// A missing terrain cell can only use a uniquely matched structure's actual ground.
const shared=parcel({parcelId:'lot',footprintId:'building',elevationNavd88Ft:null,localGroundNavd88Ft:2.6});
const point={properties:{parcelId:'lot',footprintId:'building',localGroundNavd88Ft:2.6},geometry:{type:'Point',coordinates:[4,4]}};
c.sampleDepthModel=async()=>null;
structures.push(point);
assert.equal((await c.parcelGroundProfile(shared,data)).properties.elevationNavd88Ft,2.6);
structures.push(point);
assert.ok((await c.parcelGroundProfile(shared,data)).unavailable);
structures.pop();point.properties.parcelId='other';
assert.ok((await c.parcelGroundProfile(shared,data)).unavailable);
point.properties.parcelId='lot';point.geometry.coordinates=[12,12];
assert.ok((await c.parcelGroundProfile(shared,data)).unavailable);
structures.pop();

// A late terrain read must not overwrite a newer property or reopen a dismissed dialog.
for(const dismiss of [false,true]) {
  let finish;
  c.sampleDepthModel=()=>new Promise(resolve=>{finish=resolve});
  const pending=c.openFloodHistoryPane(donut,'parcel');
  await new Promise(resolve=>setImmediate(resolve));
  if(dismiss)c.closeFloodHistoryPane();else await c.openFloodHistoryPane(mixed,'building');
  const before=body();finish({elevation:4.7});await pending;
  assert.equal(body(),before);assert.equal(node('floodHistoryBackdrop').hidden,dismiss);
}

// Exercise each deployed certificate adapter, including both wrong-point and wrong-parcel records.
for(const [id,cert] of certificates) {
  const p={footprintId:id,parcelId:cert.parcelId,localGroundNavd88Ft:3,foundationHeightFt:1};
  structures.push({properties:{...p},geometry:{type:'Point',coordinates:[...cert.structurePoint]}},
    {properties:{...p},geometry:{type:'Point',coordinates:[0,0]}});
  parcels.push(parcel(p),parcel({...p,parcelId:'unrelated'}));
}
await c.fetchJson('structures');await c.fetchJson('parcels');
const floors=c.resolvedFloorFeatures();
for(const [i,[,cert]] of certificates.entries()) {
  const k=i*2, value=cert.firstFloorNavd88Ft;
  const popup=c.buildNsiStructurePopup(structures[k]);
  assert.match(popup,/Verified First Floor Elevation/i);
  assert.ok(popup.includes(c.formatSiteElevation(value)+' ft NAVD88'));
  assert.doesNotMatch(popup,/estimated occupied floor|>Estimate</i);
  assert.doesNotMatch(c.buildNsiStructurePopup(structures[k+1]),/Verified/);
  assert.equal(c.getNsiFirstOccupiedFloorNavd88(parcels[k+1].properties),4);
  // Some adapters deliberately support a popup only. Never promote them to map-wide data.
  if(inline('shorelysafe-verified-first-floor-popup').includes('fetchJson')) {
    assert.equal(c.getNsiFirstOccupiedFloorNavd88(structures[k].properties),value);
    assert.equal(floors[k].properties.resolvedFirstOccupiedFloorNavd88Ft,value);
    assert.equal(c.getNsiFirstOccupiedFloorNavd88(parcels[k].properties),value);
    await c.openFloodHistoryPane(parcels[k],'building');
    assert.match(body(),/Verified Occupied Floor/);
    assert.ok(body().includes(c.formatSiteElevation(value)+' <small>ft NAVD88'));
    await c.openFloodHistoryPane(parcels[k],'parcel');
    assert.match(body(),/Ground-Reference Estimate/);
    assert.doesNotMatch(body(),/Verified Occupied Floor/);
  }
}
// The 2D fallback must honor marker size and parcel identity. An offset tap
// opens the point's true location, even when a closer lot is alongside it.
const mark={geometry:{type:'Point',coordinates:[-73.9998,39]},properties:{localGroundNavd88Ft:3,foundationHeightFt:1}};
const lot=parcel();lot.geometry.coordinates=[square(-74.00002,38.99998,.00004)];
const project=([lat,lon])=>({x:lon*250000,y:lat*250000,distanceTo(q){return Math.hypot(this.x-q.x,this.y-q.y);}});
Object.assign(c,{
  nsiStructureFeatures:[mark],parcelFeatures:[lot],nsiStructureRenderer:{options:{tolerance:7}},
  map:{latLngToContainerPoint:project},L:{latLng:(lat,lng)=>({lat,lng})},
  persistentDepthQueryContext:null,openPersistentFloodPopup:position=>({position})
});
node('buildingsToggle').classList={contains:()=>true};
vm.runInContext(block('function openNsiStructurePopup(','function updateNsiStructureImpactLayer(')+
  block('function findNsiStructureFeatureForLocation(','async function ensureNsiStructureAssets('),c);
assert.equal(c.findNsiStructureFeatureForLocation(39,-74),null);
mark.geometry.coordinates[0]=-73.99997;
assert.equal(c.findNsiStructureFeatureForLocation(39,-74),null);
mark.geometry.coordinates[0]=-73.99999;
assert.equal(c.findNsiStructureFeatureForLocation(39,-74),mark);
assert.equal(c.openNsiStructurePopup(mark,{lat:39,lng:-74}).position.lng,-73.99999);

console.log('PASS parcel, building, marker selection, 3D NSI, coverage, races and',certificates.length,'verified first floors');
