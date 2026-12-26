// Verify flat exports from a tilted map and the dedicated perspective renderer.
import {loadMapperTestSource} from './mapper_test_source.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const {source,html:page,scripts}=await loadMapperTestSource();
const extract=name=>{const match=source.match(new RegExp('^    (?:async )?function '+name+'\\([\\s\\S]+?\\n    }','m'));assert(match,`Missing shipped ${name}`);return match[0];};
const captures=[],water=[],waits=[],map={invalidateSize(){}},stage={id:'exportStageFrame'},roadPane={};
let fits=0,legends=0,liveReads=0,cancelled=false;
const c=vm.createContext({document:{body:{classList:{contains:()=>true}},getElementById:id=>id==='exportStageFrame'?stage:null},window:{NORTH_WILDWOOD_3D:{getMap(){liveReads++;throw Error('Live 3D map must not be mutated by 2D export');}}},ensureExportMunicipalBoundary:async()=>{},prepareExportRoadNames:async()=>{},applyExportStageAspect(){},getDownloadAspectValue:()=> 'viewport',ensureExportMap:()=>map,exportFrameViewPrimed:false,updateExportLegend(){legends++;},updateExportBoundaryVisibility(){},updateExportParcelsLayer:async()=>{},fitExportMapToSelectedExtent(target){assert.equal(target,map);fits++;},updateExportTimestampLabel(){},updateExportRoadLayerAppearance(){},getStageValue:e=>e.stage,getOverlayStage:s=>s,getHydraulicPhaseForEntry:e=>e.phase,currentOverlayMode:'depth',currentSeriesHours:[],currentRawSeriesHours:[],setExportFloodLayer:async(...args)=>water.push(args),waitForExportMapReady:async delay=>waits.push(delay),waitForStableRender:async()=>{},html2canvas(){},waitForExportRoadLabelsReady:async()=>{},waitForExportChromeReady:async()=>{},throwIfExportCancelled(){if(cancelled)throw Error('cancelled');},getExportCaptureScale:()=>2,exportMap:{getPane:()=>roadPane},isOutsideExportStage:()=>false,captureExportElement:async(...args)=>{captures.push(args);return {width:2160,height:2160};}});
for(const name of ['prepareExportFrame','captureExportCanvas'])vm.runInContext(extract(name),c);
const series=[{stage:6,phase:'filling'},{stage:5,phase:'draining'}];
await c.prepareExportFrame({entry:series[0],index:0,series},{isFirstFrame:true});
await c.prepareExportFrame({entry:series[1],index:1,series});
assert.equal(fits,1);assert.equal(legends,1);assert.deepEqual(waits,[70,10]);assert.equal(water.length,2);assert.equal(water[0][1],6);assert.equal(water[1][1],5);assert.equal(water[0][2],'filling');assert.equal(water[1][2],'draining');assert.equal(water[1][4],series);assert.equal(liveReads,0);
const result=await c.captureExportCanvas({scale:3,omitRoadLabels:true});assert.equal(result.width,2160);assert.equal(captures[0][0],stage);assert.equal(captures[0][1].scale,2);assert.equal(captures[0][1].useCORS,true);assert.equal(captures[0][1].allowTaint,false);assert.equal(captures[0][1].ignoreElements(roadPane),true);
cancelled=true;await assert.rejects(c.captureExportCanvas(),/cancelled/);cancelled=false;c.getOverlayStage=()=>null;await assert.rejects(c.prepareExportFrame({entry:{stage:null},index:0}),/not numeric/);assert.equal(water.length,2);c.html2canvas=null;await assert.rejects(c.captureExportCanvas(),/html2canvas did not load/);
console.log('PASS canonical export from 3D view: dedicated 2D map, live-map isolation, immutable source series, per-frame stage/phase, one-time fitting, capture scale/roads and failure guards.');

// Exercise the actual controller. Use a fake WebGL boundary so this is
// deterministic in Node and never needs the interactive map to move.
const setup = source.match(/^function installPerspectiveExport\(\) \{[\s\S]*?^}/m);
assert(setup, 'Missing perspective export controller');
function node(id) {
  return {id,dataset:{},children:[],classList:{toggle(){}},setAttribute(){},prepend(){},
    addEventListener(type,cb){this[type]=cb;}};
}
const dom = new Map(['downloadModal','exportBasicFields','exportPreviewCanvas'].map(id=>[id,node(id)]));
let open=false, bearing=-31, pitch=55, center={lng:-74.9,lat:39.1};
const canvasRect = {width:900,height:600};
const glMap = {getCenter:()=>center,getPitch:()=>pitch,getBearing:()=>bearing,getZoom:()=>15,
  getCanvas:()=>({getBoundingClientRect:()=>canvasRect})};
const scenes=[],draws=[],stamps=[],gifs=[],released=[];
const view = vm.createContext({
  AbortController,queueMicrotask,clearTimeout,setTimeout,glMap,glStyleReady:true,
  document:{
    body:{classList:{contains:()=>true}},head:{appendChild(){}},getElementById:id=>dom.get(id),
    createElement(tag) {
      if (tag === 'canvas') return {getContext:()=>({drawImage(){}})};
      const element = node(tag);
      if (tag === 'div') dom.set('exportViewControl',element);
      return element;
    }
  },
  window:{FLOODMAPPER_EXPORT_LAYERS:{active:()=>true}},
  setDownloadModalOpen(value){open=value;},isDownloadModalOpen:()=>open,setDownloadBusy(){},
  getDownloadExtentValue:()=> 'town',getExportAspectConfig:()=>({width:1080,height:1080}),
  getDownloadAspectValue:()=> 'viewport',getExportViewportLongEdge:()=>1800,
  getExportViewportConfigForRatio:(ratio,width)=>({width,height:Math.round(width/ratio)}),
  getExportBaseName:()=> 'map',prepareExportFrame(){throw Error('3D frame used flat renderer');},
  captureExportCanvas(){throw Error('3D capture used flat map');},addFastCompositeGifFrames(){throw Error('3D GIF used flat renderer');},
  getStageValue:e=>e.stage,getExportFrameImage:async item=>({url:item.entry.utc}),
  getDownloadFormatValue:()=> 'gif',getGifFrameDelayMs:()=>500,
  getExportFooterLayout:()=>({map:{x:0,y:0,width:1800,height:900}}),
  drawExportTimestampOnCanvas:(_,canvas,e)=>stamps.push([e.utc,canvas.width,canvas.height]),
  updateExportLegend(){},currentOverlayMode:'depth',applyExportStageAspect(){},
  captureExportChromeCanvas:async()=>({width:1800,height:300}),
  throwIfExportCancelled(){},awaitRasterRequest:x=>x,makeExportCancelledError:()=>Error('cancelled'),
  exportInProgress:false,THREE_D_PITCH:55,
  async createExportScene(camera,signal) {
    scenes.push(camera);
    signal.addEventListener('abort',()=>released.push(camera));
    return {draw(image,stage,ctx,rect,item) {
      assert.equal(image.url,item.entry.utc);
      draws.push([image.url,stage,rect.width,rect.height]);
    }};
  },
  async withExportFrames(items,encode) {
    for (const item of items) {
      await view.prepareExportFrame(item,{isFirstFrame:item===items[0]});
      await encode({canvas:await view.captureExportCanvas()});
    }
  }
});
vm.runInContext(setup[0]+'\ninstallPerspectiveExport();',view);
view.setDownloadModalOpen(true);
assert.equal(view.getDownloadExtentValue(),'perspective');
assert.equal(view.getExportBaseName([]),'map-3d');
const pose=JSON.parse(dom.get('exportViewControl').dataset.pose);
assert.deepEqual(pose.center,[center.lng,center.lat]);
assert.deepEqual([pose.pitch,pose.bearing,pose.width,pose.height,pose.zoom],[55,-31,900,600,15]);
bearing=8; pitch=40; center={lng:0,lat:0};
const items=[{entry:{utc:10,stage:4}},{entry:{utc:11,stage:3}}];
await view.addFastCompositeGifFrames({addFrame(canvas,options){gifs.push([canvas.width,canvas.height,options.delay]);}},items);
assert.equal(scenes.length,1);
assert.equal(scenes[0].bearing,-31,'Camera changed while capturing an animation');
assert.deepEqual(draws,[[10,4,1800,900],[11,3,1800,900]]);
assert.deepEqual(gifs,[[1800,1200,500],[1800,1200,500]]);
assert.deepEqual(stamps,[[10,1800,1200],[11,1800,1200]]);
view.setDownloadBusy(false);
assert.equal(released.length,1,'The renderer did not release its GL scene');
await assert.rejects(view.captureExportCanvas(),/not ready/);
console.log('PASS perspective camera, aspect ratio, per-frame stage, timestamp, GIF delay and scene cleanup.');

// Resolve certificates against original object identity before serializing to
// GeoJSON, and require parcel matching to survive both municipal ID schemas.
const linked = new WeakMap();
const props = Object.freeze({footprintId:'f1',modeledFirstFloorNavd88Ft:4});
linked.set(props,12.5);
const square=(min,max)=>({type:'Polygon',coordinates:[[[min,min],[min,max],[max,max],[max,min],[min,min]]]});
const house={properties:props,geometry:square(1,2)};
const ns=vm.createContext({
  nsiStructureFeatures:[house,{properties:{resolvedFirstOccupiedFloorNavd88Ft:80}}],
  buildingData:{features:[house]},parcelFeatures:[],ensureParcelAssets:async()=>{},
  getNsiFirstOccupiedFloorNavd88:p=>linked.get(p)??p.modeledFirstFloorNavd88Ft,
  getSelectedStageNavd88:()=>5,escapeTownAddressHtml:String,
  formatWaterDepth:value=>String(value)+' ft',TOWN_CONFIG:{site:{name:'Municipality'}}
});
for (const fn of [
  'nsiImpactPaint','resolvedFloorFeatures','resolveClickedBuildingParcel3d','buildingGeometryPolygons3d',
  'buildingGeometrySegments3d','buildingPointOnSegment3d','buildingGeometryContainsPoint3d',
  'buildingInteriorPoint3d','buildingSegmentParts3d','buildingFootprintFitsParcel3d',
  'pointInsideRing','pointInsideMunicipalGeometry','finiteBuildingNumber','buildBuildingPopupHtml'
]) {
  const body=source.match(new RegExp('^  (?:async )?function '+fn+'\\([\\s\\S]*?\\n  }','m'));
  assert(body,'Missing '+fn);
  vm.runInContext(body[0],ns);
}
const floors=ns.resolvedFloorFeatures();
assert.equal(floors[0].properties.resolvedFirstOccupiedFloorNavd88Ft,12.5);
assert.notEqual(floors[0].properties,props);
assert(!Object.hasOwn(props,'resolvedFirstOccupiedFloorNavd88Ft'));
assert(!Object.hasOwn(floors[1].properties,'resolvedFirstOccupiedFloorNavd88Ft'));
const rendered = {properties:{footprintId:'f1'},geometry:square(8,9)};
for (const field of ['footprintId','nsi2026FootprintId']) {
  const target = {properties:{[field]:'f1'},geometry:square(0,3)};
  const other = {properties:{[field]:'f2'},geometry:square(0,3)};
  ns.parcelFeatures=[other,target];
  const found=await ns.resolveClickedBuildingParcel3d(rendered);
  assert.equal(found.feature,house);
  assert.equal(found.parcel,target);
  assert.deepEqual(Array.from(found.point),[1.5,1.5]);
  ns.parcelFeatures=[target,{...target}];
  assert.equal((await ns.resolveClickedBuildingParcel3d(rendered)).parcel,null);
  ns.parcelFeatures=[{...target,geometry:square(7,10)}];
  assert.equal((await ns.resolveClickedBuildingParcel3d(rendered)).parcel,null);
}
const popup = ns.buildBuildingPopupHtml({modeledFirstFloorNavd88Ft:4,foundationHeightFt:2});
assert.match(popup,/Foundation height.*2 ft/);
assert.match(popup,/selected gauge level.*1 ft above/);
assert.doesNotMatch(ns.buildBuildingPopupHtml({foundationHeightFt:-5}),/-5 ft/);
ns.getSelectedStageNavd88=()=>5.4;
assert.match(ns.buildBuildingPopupHtml({modeledFirstFloorNavd88Ft:5.3}),/is at the estimated occupied floor/);
assert.match(ns.buildBuildingPopupHtml({modeledFirstFloorNavd88Ft:5.29999}),/above the estimated occupied floor/);
ns.getSelectedStageNavd88=()=>null;
assert.match(ns.buildBuildingPopupHtml({modeledFirstFloorNavd88Ft:5.3}),/Choose a water level/);
function expression(x, floor) {
  if (!Array.isArray(x)) return x;
  const [op,...args]=x;
  const evalArg=i=>expression(args[i],floor);
  switch(op) {
    case 'has': return floor!==null;
    case 'get': return floor;
    case 'number': return Number.isFinite(evalArg(0))?evalArg(0):evalArg(1);
    case '-': return evalArg(0)-evalArg(1);
    case '>': return evalArg(0)>evalArg(1);
    case '>=': return evalArg(0)>=evalArg(1);
    case 'case':
      for(let i=0;i+1<args.length;i+=2)if(evalArg(i))return evalArg(i+1);
      return evalArg(args.length-1);
    default: assert.fail('Unexpected map expression '+op);
  }
}
for(const [gauge,floor,expected] of [
  [5.4,5.3,'#fbbf24'],[5.4,5.29999,'#fb7185'],
  [5.4,5.9,'#fbbf24'],[5.4,5.90001,'#22d3ee'],
  [NaN,5.3,'#64748b'],[5.4,null,'#64748b']
]) assert.equal(expression(ns.nsiImpactPaint(gauge).color,floor),expected);
console.log('PASS certified floors, original feature identity, explicit parcel IDs, ambiguity and foundation labels.');

// An unsupported 3D request must release its private container and direct
// users to the still-available 2D export, before any map asset requests.
{
  const renderer=source.match(/^  async function createExportScene\([\s\S]*?^  }/m);
  assert(renderer);
  let removed=0;
  const ctx=vm.createContext({
    window:{FLOODMAPPER_EXPORT_LAYERS:{}},
    document:{
      body:{classList:{contains:()=>false}},
      createElement:()=>({style:{},remove:()=>removed++,setAttribute(){}})
    },
    TOWN_CONFIG:{},layerVisible:()=>false,buildingVisibilityPreference:false,glMap:null,
    overlayOpacity:.75,activeFloodCoordinates:()=>[[0,0]],FLOOD_DEPTH_DETAIL_MIN_ZOOM:12,
    vectorRendererUnavailable:true,
    load3dStyle(){assert.fail('No provider should be needed when graphics are disabled');},
    loadMapLibreRuntime(){assert.fail('Do not allocate a second refused renderer');}
  });
  vm.runInContext(renderer[0],ctx);
  const request=ctx.createExportScene({width:512,height:512,zoom:12},new AbortController().signal);
  await assert.rejects(request,{name:'ExportGraphicsUnavailableError',message:/WebGL.*2D/});
  assert.equal(removed,1);
}
console.log('PASS unavailable graphics recovery and 3D container cleanup.');

// The perspective renderer is a pinned local dependency that should load
// once on demand, with neither script nor stylesheet errors poisoning retry.
{
  const metadata=scripts.find(x=>x.filename.endsWith('/mapper-export-3d.js')).code;
  const loader=metadata.match(/^  function loadMapLibreRuntime\(\) \{[\s\S]*?^  }/m);
  assert(loader);
  const constants=Object.fromEntries([...metadata.matchAll(/^  var (MAPLIBRE_(?:CSS|JS)_(?:URL|INTEGRITY)) = "([^"]+)";$/gm)].map(m=>[m[1],m[2]]));
  assert.equal(Object.keys(constants).length,4);
  const index=process.env.MAPPER_TEST_INDEX ? pathToFileURL(process.env.MAPPER_TEST_INDEX) : new URL('../index.html',import.meta.url);
  const expected={
    css:'ab1e70d59ec40465bae7e7030da2f3ccf28133fd502e62bd598eefbadfd7a732',
    js:'45a9b07a9189ce56054c620a947ccf41e291e58c95e9b61533b740aaa65ee5cb',
  };
  for(const ext of ['css','js']){
    const path='./assets/fleet/maplibre-gl-5.24.0.'+ext;
    assert(!page.includes(path),'The 2D shell should not request the 3D libraries');
    const bytes=await readFile(new URL(path,index));
    const digest=createHash('sha256').update(bytes).digest();
    assert.equal(digest.toString('hex'),expected[ext]);
    const name='MAPLIBRE_'+ext.toUpperCase();
    assert.equal(constants[name+'_URL'],path+'?v='+expected[ext].slice(0,16));
    assert.equal(constants[name+'_INTEGRITY'],'sha256-'+digest.toString('base64'));
  }
  const terms=await readFile(new URL('./assets/fleet/maplibre-gl-5.24.0-LICENSE.txt',index));
  assert.equal(createHash('sha256').update(terms).digest('hex'),'ee5fc05a0677eaf69601d2c7db0d9ecd6cc27c3abc1d0733bc9ed34707cf8ef2');
  for(const failed of ['script','link','neither']){
    const nodes=new Map(),loads={script:0,link:0};
    const browser={setTimeout,clearTimeout};
    const doc={
      getElementById:id=>nodes.get(id),
      createElement:tag=>({tag,dataset:{},remove(){nodes.delete(this.id);}}),
      head:{appendChild(el){
        const key=el.tag==='script'?'MAPLIBRE_JS':'MAPLIBRE_CSS';
        assert.equal(el.src||el.href,constants[key+'_URL']);
        assert.equal(el.integrity,constants[key+'_INTEGRITY']);
        assert.equal(el.crossOrigin,'anonymous');
        nodes.set(el.id,el);
        ++loads[el.tag];
        queueMicrotask(()=>{
          if(el.tag===failed&&loads[el.tag]===1){el.onerror();return;}
          if(el.tag==='script')browser.maplibregl={Map:class{}};
          el.onload();
        });
      }}
    };
    const ctx=vm.createContext({...constants,mapLibreRuntimePromise:null,document:doc,window:browser});
    vm.runInContext(loader[0],ctx);
    const pending=ctx.loadMapLibreRuntime();
    assert.equal(pending,ctx.loadMapLibreRuntime());
    if(failed!=='neither'){
      await assert.rejects(pending,/could not be loaded/);
      assert.equal(ctx.mapLibreRuntimePromise,null);
    }
    assert.equal(await ctx.loadMapLibreRuntime(),browser.maplibregl);
    assert.equal(nodes.size,2);
    for(const tag of ['script','link'])assert.equal(loads[tag],failed===tag?2:1);
  }
}
console.log('PASS pinned same-origin MapLibre 5.24.0, license, lazy loading, deduplication and retry.');

// MapLibre emits idle for some failed terrain and imagery responses. Reject
// those scenes and dispose outside the renderer’s current event dispatch.
{
  const fail=source.match(/^    function sourceFailed\(event\) \{[\s\S]*?^    }/m);
  assert(fail);
  for (const [sourceId,label] of [['nw-terrain','terrain'],['nw-satellite-source','satellite imagery'],['esri','map layer']]){
    let failure;
    const ctx=vm.createContext({queueMicrotask,failure:null,signal:{aborted:false},dispose:e=>failure=e});
    vm.runInContext(fail[0],ctx);
    ctx.sourceFailed({sourceId,error:{name:'AbortError'}});
    await Promise.resolve();assert(!failure);
    ctx.sourceFailed({sourceId,error:Error('HTTP 503')});
    assert(!failure,'Do not remove MapLibre during event dispatch');
    await Promise.resolve();
    assert.equal(failure?.name,'ExportLayerUnavailableError');
    assert(failure?.message.includes('3D '+label));
  }
}
console.log('PASS terrain, satellite and street-map fault reporting before 3D file delivery.');

// The same footer renderer supplies previews, files and the GIF base.
// Test its real text fitting with all optional source labels present.
{
  const controls=scripts.find(s=>s.filename.endsWith('/export-controls.js')).code;
  const {paint}=vm.runInNewContext(`(() => {
    ${controls.match(/^  function text\(ctx,[\s\S]*?^  }/m)[0]}
    ${controls.match(/^  function paint\(ctx, width,[\s\S]*?^  }/m)[0]}
    return {paint};
  })()`,{
    byId:()=>({dataset:{landCover:'NJDEP 2020'},textContent:'Map: Esri, HERE, Garmin, USGS, © OpenStreetMap contributors · Coastal land cover: NJDEP 2020'}),
    getDownloadExtentValue:()=>extent,
    font:'sans-serif',logo:()=>null,legend(){},ink:'#101826',white:'#f5f9ff',
    layers:{note:()=> ' · Contours: ft NAVD88 · Red roads: ≥6 in · Structures: USACE NSI'},
    getExportFooterLayout:(w,h)=>({footerHeight:h*.2,map:{height:h*.8}})
  });
  let extent;
  const marks=[];
  const ctx={save(){}, restore(){},resetTransform(){},translate(){},scale(){},fillRect(){},
    measureText(value){return {width:parseFloat(this.font.split(' ')[1])*value.length*.61};},
    fillText(label,x,y){marks.push({label,x,y,span:this.measureText(label).width});}
  };
  for(extent of ['perspective','town','custom','current']){
    for (const [w,h] of [[2160,1215],[2160,2160],[753,1800]]) {
      marks.length=0;
      paint(ctx,w,h,null,true,true);
      const credits=marks.filter(m=>m.label.startsWith('Map:'));
      assert.equal(credits.length,1);
      const {label,span,x,y}=credits[0];
      for (const source of ['Esri','OpenStreetMap','NJDEP 2020','USACE NSI','NAVD88','≥6 in'])assert(label.includes(source),source);
      assert.equal(label.includes('© Mapterhorn'),extent==='perspective');
      assert.equal(x,300);
      assert(y>0 && y<600*h*.2/w);
      assert(span<570.1);
    }
  }
}
console.log('PASS 2D and perspective source credits across wide, square and mobile outputs.');

// The drawer clones Leaflet's credit container. Replacing the visual layers
// must keep a source visible without retaining stale terrain on a flat map.
{
  const code=scripts.find(s=>s.filename.endsWith('/mapper-export-3d.js')).code;
  const street=code.match(/^  var MAPLIBRE_STREET_CREDIT = .*;$/m);
  const active=code.match(/^  var activeMapCredit = .*;$/m);
  const update=code.match(/^  function syncMapCredits3d\(terrain\) \{[\s\S]*?^  }/m);
  const terrain=code.match(/^  function syncTerrainForView\(pitched\) \{[\s\S]*?^  }/m);
  assert(street&&active&&update&&terrain,'Missing 3D source handoff');
  const counters=new Map();
  let shown=false,ground=null,strip=null;
  const wrap={appendChild(node){assert.equal(strip,null);strip=node;}};
  const view=vm.createContext({
    map:{attributionControl:{
      addAttribution(label){assert(!counters.has(label));counters.set(label,1);},
      removeAttribution(label){assert(counters.delete(label));}
    }},
    document:{body:{dataset:{},classList:{contains:id=>id==='map-3d-ready'&&shown}},
      getElementById:id=>id==='mapWrap'?wrap:id==='map3dCredits'?strip:null,
      createElement:()=>({setAttribute(){},remove(){strip=null;}})},
    glMap:{getTerrain:()=>ground,setTerrain:value=>{ground=value;}},
    glStyleReady:true,TERRAIN_EXAGGERATION:4
  });
  vm.runInContext([street,active,update,terrain].map(m=>m[0]).join('\n'),view);
  view.syncMapCredits3d(true);
  assert.equal(counters.size,0);
  shown=true;
  for (const tilted of [false,true,true,false,false,true]){
    view.syncTerrainForView(tilted);
    assert.equal(counters.size,1);
    const [label]=counters.keys();
    assert.match(label,/OpenStreetMap contributors/);
    assert.match(label,/Esri/);
    assert.equal(strip.id,'map3dCredits');
    assert(strip.innerHTML.includes('https://www.openstreetmap.org/copyright'));
    assert.equal(strip.innerHTML.includes('© Mapterhorn'),tilted);
    assert.equal(Boolean(ground),tilted);
    assert.equal(label.includes('© Mapterhorn'),tilted);
    if (tilted)assert.match(label,/href="https:\/\/mapterhorn\.com\/attribution"/);
  }
  shown=false;
  view.syncMapCredits3d(false);
  assert.equal(counters.size,0);
  assert.equal(strip,null);
  assert.match(code,/classList\.add\("map-3d-ready"\);\s*syncMapCredits3d\(/);
  assert.equal((code.match(/classList\.remove\("map-3d-ready"\);\s*syncMapCredits3d\(false\)/g)||[]).length,2);
}
console.log('PASS 3D and flat attribution handoff, repeated transitions and fallback cleanup.');
