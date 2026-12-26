import {loadMapperTestSource} from './mapper_test_source.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const {source: html} = await loadMapperTestSource();
const extract = name => {
  const match = html.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n    }`));
  assert.ok(match, `Missing ${name}`);
  return match[0];
};
const workers = [];
class TestWorker {
  constructor() { workers.push(this); this.requests = []; }
  postMessage(task, transfer) {
    this.requests.push(structuredClone(task, {transfer}));
    assert.equal(task.data.byteLength, 0, 'RGBA ownership transfers to the worker');
  }
  terminate() { this.terminated = true; }
  complete(bytes = [71, 73, 70]) {
    const task = this.requests.at(-1);
    this.onmessage({data:{index:task.index, data:[new Uint8Array([...bytes, 0, 0])], cursor:bytes.length, globalPalette:[0, 0, 0]}});
  }
}
const ctx = vm.createContext({Worker:TestWorker, Blob, setTimeout, clearTimeout, throwIfExportCancelled:()=>{}});
vm.runInContext(extract('createStreamingGifEncoder'), ctx);
const options = {width:2, height:2, quality:1, dither:false, globalPalette:[0,0,0], workerScript:'gif.worker.js'};
const canvas = {getContext:()=>({getImageData:()=>({data:new Uint8ClampedArray(16)})})};
const encoder = ctx.createStreamingGifEncoder(options, 337);
const worker = workers.at(-1);
for (let index = 0; index < 337; index++) {
  let settled = false;
  const encoding = encoder.addFrame(canvas, {delay:500}).then(()=>{settled=true;});
  await Promise.resolve();
  assert.equal(settled, false, 'Compositing waits for the current frame to finish encoding');
  assert.equal(worker.requests.length, index + 1);
  assert.equal(worker.requests.at(-1).index, index);
  assert.equal(worker.requests.at(-1).last, index === 336);
  assert.equal(worker.requests.at(-1).delay, 500);
  await assert.rejects(encoder.addFrame(canvas, {delay:500}), /not ready/);
  worker.complete([index % 256]);
  await encoding;
  // The test harness must not retain transferred pixel buffers either.
  delete worker.requests.at(-1).data;
}
const blob = encoder.finish();
assert.equal(blob.type, 'image/gif');
assert.equal(blob.size, 337, 'Do not append worker page padding');
assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], Array.from({length:337}, (_,i)=>i%256));
encoder.dispose();
assert.ok(worker.terminated);
assert.equal(blob.size, 337, 'Disposing the worker preserves the downloadable Blob');

for (const failure of ['cancel', 'worker-error', 'message-error']) {
  const attempt = ctx.createStreamingGifEncoder(options, 2);
  const instance = workers.at(-1);
  const encoding = attempt.addFrame(canvas, {delay:1000});
  if (failure === 'cancel') attempt.abort();
  if (failure === 'worker-error') instance.onerror({preventDefault(){}});
  if (failure === 'message-error') instance.onmessageerror();
  await assert.rejects(encoding, /aborted|failed|Could not read/);
  assert.ok(instance.terminated);
  assert.throws(()=>attempt.finish(), /incomplete/);
  await assert.rejects(attempt.addFrame(canvas, {delay:1000}), /not ready/);
}

// Release every capture on both a failed composite and the affine-map fallback.
for (const fallback of [false, true]) {
  const captures = Array.from({length:5},()=>({width:100,height:200,getContext:()=>({drawImage(){}})}));
  const composite = vm.createContext({
    document:{createElement:()=>captures[4]}, getConfiguredWorldFileCornersLatLng:()=>null,
    captureFastGifBaseCanvas:async()=>({baseCanvas:captures[0],mapForegroundCanvas:captures[1],roadLabelsCanvas:captures[2],chromeCanvas:captures[3],overlayRect:fallback?null:{x:0,y:0,width:100,height:200}}),
    throwIfExportCancelled(){}, setDownloadStatus(){}, setExportProgress(){},
    EXPORT_PROGRESS_UPDATE_EVERY:8, overlayOpacity:0.75,
    getExportFrameImage:async()=>{throw Error('image failed');},
    withExportFrames:async()=>{},
  });
  vm.runInContext(extract('addFastCompositeGifFrames'), composite);
  const result = composite.addFastCompositeGifFrames({}, [{entry:{}}]);
  if (fallback) await result;
  else await assert.rejects(result, /image failed/);
  assert.ok(captures.every(c=>c.width===1&&c.height===1), 'Release all large canvases on every exit');
}

console.log('PASS bounded GIF encoding: 337 frames, transfer, order, failures and canvas cleanup.');

// A phase-based atlas may have different rasters at the same water level.
const requests=[];
const imageContext=vm.createContext({
 currentOverlayMode:'depth',getStageValue:e=>e.stage,getOverlayStage:s=>Math.floor(s*10)/10,
 getHydraulicPhaseForEntry:e=>e.phase,
 getPhysicsAssetForEntry:()=>null,getPhysicsDisplayRecord:()=>null,
 getOverlayRecord:async(mode,stage,phase)=>({url:`${stage}:${phase}`}),
 getHydraulicOverlayRecord:async(mode,stage,phase)=>({url:`${stage}:${phase}`}),
 getExportImageElement:async url=>{requests.push(url);return {src:url};},throwIfExportCancelled(){},
});
vm.runInContext(extract('getExportFrameImage'),imageContext);
await imageContext.getExportFrameImage({entry:{stage:3.31,phase:'filling'},series:[]});
await imageContext.getExportFrameImage({entry:{stage:3.31,phase:'draining'},series:[]});
assert.notEqual(requests[0],requests[1],'Resolve the raster independently for rising and falling tides');
imageContext.getExportImageElement=async()=>null;
await assert.rejects(imageContext.getExportFrameImage({entry:{stage:3.31,phase:'filling'},series:[]}),/flood image could not load/);
console.log('PASS frame raster identity and missing-image rejection.');

// Adjacent water levels and distinct physics frames must resolve independently.
const requested = [];
const images = vm.createContext({
  currentOverlayMode:'depth', getStageValue:e=>e.stage, getOverlayStage:()=>3.3,
  getHydraulicPhaseForEntry:()=> 'filling', getPhysicsAssetForEntry:e=>e.physics,
  getPhysicsDisplayRecord:a=>a, throwIfExportCancelled(){},
  getHydraulicOverlayRecord:async(mode,stage,phase,entry)=>({url:`stage-${entry.stage}`}),
  getExportImageElement:async url=>{requested.push(url);return{src:url};},
});
vm.runInContext(extract('getExportFrameImage'), images);
await images.getExportFrameImage({entry:{stage:3.31}});
await images.getExportFrameImage({entry:{stage:3.39}});
await images.getExportFrameImage({entry:{stage:3.31,physics:{url:'physics-specific-frame'}}});
assert.deepEqual(requested, ['stage-3.31','stage-3.39','physics-specific-frame']);

// A later image may use the preceding map's affine transform only while
// the projection, map and raster dimensions still match. A failed direct
// copy must prepare that frame again before doing a standard capture.
for (const variant of ['stable','axis','detached','moved','resized','physics','capture-fallback','cancel','missing']) {
  const corners=[{lat:40,lng:-75},{lat:40.01,lng:-74},{lat:39.01,lng:-74},{lat:39,lng:-75}];
  const prepared=[],direct=[],delivered=[],rasters=[],canvases=[];
  const rows=[0,1,2].map(id=>({entry:{id}}));
  const map={};
  const state=vm.createContext({
    exportMap:map,exportFloodLayer:null,exportFrameViewPrimed:true,
    getConfiguredWorldFileCornersLatLng:()=>corners,
    getWorldFileRasterSize:()=>({width:900,height:800}),
    getPhysicsAssetForEntry:e=>e.id===1&&variant==='physics'?{}:null,
    getGifFrameDelayMs:()=>500,
    captureFastGifBaseCanvas(){assert.fail('Affine map entered the axis-aligned compositor');},
    setDownloadStatus(){},setExportProgress(){},
    throwIfExportCancelled(){if(state.cancelled)throw Error('cancelled');},
    async prepareExportFrame(item){
      prepared.push(item.entry.id);
      state.exportFloodLayer={
        id:item.entry.id,_map:map,_pixelWidth:900,_pixelHeight:800,
        _worldFileCorners:corners.map(point=>({...point}))
      };
    },
    async getExportFrameImage(item){
      rasters.push(item.entry.id);
      if(variant==='cancel')state.cancelled=true;
      if(variant==='missing')throw Error('missing image');
      return {id:item.entry.id};
    },
    async captureExportCanvas({projected}={}){
      if(projected) {
        assert.equal(projected.image.id,projected.item.entry.id);
        assert.equal(projected.projection,state.exportFloodLayer);
        direct.push(projected.image.id);
        if(variant==='capture-fallback'&&projected.image.id===1)return null;
      }
      const canvas={id:projected?.image.id??state.exportFloodLayer.id,width:900,height:800,_exportProjection:variant!=='axis'};
      canvases.push(canvas);
      return canvas;
    }
  });
  const gif={async addFrame(canvas,options){
    assert.equal(options.delay,500);
    delivered.push(canvas.id);
    if (canvas.id!==0)return;
    if(variant==='detached')state.exportFloodLayer._map=null;
    if(variant==='moved')state.exportFloodLayer._worldFileCorners[0].lat+=.02;
    if(variant==='resized')state.exportFloodLayer._pixelHeight++;
  }};
  vm.runInContext(extract('withExportFrames')+'\n'+extract('addFastCompositeGifFrames'),state);
  const operation=state.addFastCompositeGifFrames(gif,rows,5,95);
  if(variant==='cancel'||variant==='missing'){
    await assert.rejects(operation,variant==='cancel'?/cancelled/:/missing image/);
    assert.deepEqual(delivered,[0]);
  }else{
    await operation;
    assert.deepEqual(delivered,[0,1,2]);
    const expected=variant==='stable'?[0]:variant==='axis'?[0,1,2]:[0,1];
    assert.deepEqual(prepared,expected);
    assert.deepEqual(direct,variant==='axis'?[]:['stable','capture-fallback'].includes(variant)?[1,2]:[2]);
    assert.deepEqual(rasters,direct);
  }
  for(const canvas of canvases)assert.equal(canvas.width*canvas.height,1);
}

// The data source changes, while opacity, rotation, shear and origin remain
// those of Leaflet's current world-file image. Preserve all four edge pixels.
const drawing=html.match(/^  function paintPane\([\s\S]*?^  }/m);
assert(drawing,'Missing offscreen pane capture');
const source={name:'next frame'};
const pane={parentElement:null,querySelectorAll:()=>[mounted]};
class Image{
  constructor(){this.complete=true;this.naturalWidth=100;this.parentElement=pane;}
  getBoundingClientRect(){return {left:120,right:141,top:54,bottom:66,width:21,height:12};}
}
const mounted=new Image();
const style={mixBlendMode:'normal',visibility:'visible',opacity:'1',filter:'none',clipPath:'none',transform:'matrix',width:'100px',height:'50px'};
const paint=vm.createContext({
 HTMLCanvasElement:class{},HTMLImageElement:Image,
 DOMMatrixReadOnly:class{is2D=true;a=.2;b=-.02;c=.02;d=.2;},
 getComputedStyle:el=>el===mounted?{...style,opacity:'0.75'}:style
});
vm.runInContext(drawing[0],paint);
const origin={left:100,right:500,top:50,bottom:350};
for (const replacement of [false,true]){
 const calls=[];
 const ctx={save(){},restore(){},transform(...coords){calls.push(coords);},drawImage(image,...coords){calls.push([image,...coords]);}};
 const projected=replacement?{projection:{getElement:()=>mounted},image:source}:null;
 assert.equal(paint.paintPane(ctx,pane,origin,projected),true);
 assert.equal(ctx.globalAlpha,.75);
 assert.deepEqual(calls,[[.2,-.02,.02,.2,20,6],[replacement?source:mounted,0,0,100,50]]);
}
console.log('PASS affine PNG/GIF reuse, exact geometry, per-frame images, fresh fallback, cancellation and cleanup.');

// One maintenance page returned with 200 OK must not poison every later
// GIF in the session. Check both the released bytes and the fallback for
// engines which do not enforce fetch integrity.
const indexUrl=process.env.MAPPER_TEST_INDEX ? pathToFileURL(process.env.MAPPER_TEST_INDEX) : new URL('../index.html',import.meta.url);
const workerBytes=await readFile(new URL('./assets/fleet/gif.worker.js',indexUrl));
const expected='sha256-'+createHash('sha256').update(workerBytes).digest('base64');
const fetched=[],created=[];
const effects=vm.createContext({
  gifWorkerUrlPromise:null,gifWorkerLoadRequest:null,GIF_WORKER_URL:'gif.worker.js',
  setTimeout,clearTimeout,AbortController,Blob,
  URL:{createObjectURL(blob){created.push(blob);return 'blob:gif';},revokeObjectURL(){}},
  makeExportCancelledError:()=>Error('cancelled'),
  async fetch(url, options){
    assert.equal(url,'gif.worker.js');
    assert.equal(options.integrity,expected);
    assert.equal(options.cache,'no-cache');
    assert(options.signal instanceof AbortSignal);
    fetched.push(url);
    if(fetched.length===1)throw TypeError('integrity failure');
    if(fetched.length===2)return {ok:false,status:503};
    if(fetched.length===3)return {ok:true,status:200,text:async()=>'  <html>maintenance</html>'};
    if(fetched.length===4)return {ok:true,status:200,text:async()=>' '};
    return {ok:true,status:200,text:async()=>workerBytes.toString('utf8')};
  }
});
vm.runInContext(extract('getSameOriginWorkerUrl')+'\n'+extract('getGifWorkerUrl'),effects);
for (let attempt=1;attempt<=4;attempt++) {
  await assert.rejects(effects.getGifWorkerUrl(),attempt===1?/integrity/:/GIF encoder/);
  assert.equal(fetched.length,attempt);
  assert.equal(created.length,0);
  assert.equal(effects.gifWorkerUrlPromise,null);
  assert.equal(effects.gifWorkerLoadRequest,null);
}
assert.deepEqual(await Promise.all([effects.getGifWorkerUrl(),effects.getGifWorkerUrl()]),['blob:gif','blob:gif']);
assert.equal(await effects.getGifWorkerUrl(),'blob:gif');
assert.equal(fetched.length,5);
assert.equal(created.length,1);
assert.deepEqual(Buffer.from(await created[0].arrayBuffer()),workerBytes);
console.log('PASS GIF worker integrity, HTTP and HTML failures, retries and deduplication.');
