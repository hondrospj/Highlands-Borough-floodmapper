// Run node tests/test_raster_packing.mjs for offline cases.
// Set MAPPER_VALIDATE_GRID=1 with Playwright installed to compare every published
// cell. UI_BROWSER=webkit selects WebKit. PLAYWRIGHT_MODULE may locate an install.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import {resolve,sep,isAbsolute} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import vm from 'node:vm';

const index=process.env.MAPPER_TEST_INDEX ? pathToFileURL(process.env.MAPPER_TEST_INDEX) : new URL('../index.html',import.meta.url);
const html=await readFile(index,'utf8');
async function asset(name){
  const file='./assets/fleet/'+name+'.js';
  const tag=[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)].find(m=>m[1].split('?')[0]===file);
  assert.ok(tag,'Missing '+file);
  const data=await readFile(new URL(file,index));
  assert.ok(tag[0].includes('integrity="sha256-'+createHash('sha256').update(data).digest('base64')+'"'),'Incorrect integrity '+file);
  return data.toString('utf8');
}
const runtime=await asset('runtime'),roads=await asset('road-impacts'),site=await asset('site');
const town=site.match(/"name"\s*:\s*"([^"]+)"/)?.[1];
const provider=await asset(town==='highlands'?'highlands-rasters':'coastal-reader');
assert.ok(provider.includes('storage:"packed-rows"'),'Numeric provider is not using packed rows');
function section(s,begin,end){
  const start=s.indexOf(begin),stop=s.indexOf(end,start+begin.length);
  assert.ok(start>=0&&stop>start,'Missing reader '+begin);
  return s.slice(start,stop);
}
const canvases=[];
let reads=0,maximumRows=0;
const context=vm.createContext({
  document:{
    createElement(name){
      assert.equal(name,'canvas');
      const canvas={
        getContext(kind){
          assert.equal(kind,'2d');
          return {
            drawImage(image,x,y,w,h,left,top,width,height){
              assert.deepEqual([x,w,left,top,width,height],[0,image.naturalWidth,0,0,w,h]);
              this.image=image;
              this.y=y;
              this.height=h;
            },
            getImageData(x,y,w,h){
              assert.deepEqual([x,y,w,h],[0,0,this.image.naturalWidth,this.height]);
              assert.ok(h<=64&&h<=canvas.height);
              if(this.image.fail&&this.y>=64)throw Error('Simulated decoder failure');
              reads++;
              maximumRows=Math.max(maximumRows,h);
              return {data:this.image.rgba.slice(4*this.y*w,4*(this.y+h)*w)};
            }
          };
        }
      };
      canvases.push(canvas);
      return canvas;
    }
  }
});
vm.runInContext([
  section(runtime,'function readFloodBands(','function readFloodPlane('),
  section(runtime,'function readFloodPlane(','\n    }\n')+'\n    }',
  section(runtime,'function isDisconnectedRasterPixel(','function getDrainageDepthColor('),
  section(roads,'function roadFloodMask(','function rasterPixel(')
].join('\n'),context);

// Check constant rows, uneven bands, nonzero backgrounds, a disconnected
// road color, uint24 limits, clipped edges and every possible bit alignment.
let cells=0;
for(const [width,height] of [[1,1],[2,64],[7,65],[13,131],[257,197]]){
  const count=width*height,groups=new Uint32Array(count),ground=new Uint16Array(count),wet=new Uint8Array(count);
  const image=()=>({naturalWidth:width,naturalHeight:height,rgba:new Uint8ClampedArray(count*4)});
  const ids=image(),terrain=image(),overlay=image();
  for(let i=0;i<count;i++){
    const x=i%width,y=Math.floor(i/width);
    groups[i]=y%4===0?0xffffff:y%4===1?0:x===0||x===width-1?0x80ff0e:(Math.imul(i,791981)&0xffffff);
    ground[i]=y%4===2?0x8000:x===0||x===width-1?65535:Math.imul(i,5987)&65535;
    ids.rgba.set([groups[i]>>16,(groups[i]>>8)&255,groups[i]&255,255],4*i);
    terrain.rgba.set([ground[i]>>8,ground[i]&255,123,255],4*i);
    const visible=i%3!==1,disconnected=i%5===1;
    overlay.rgba.set(disconnected?[99,212,113,255]:[13,141,190,visible?255:0],4*i);
    wet[i]=visible&&!disconnected?1:0;
  }
  const groupPlane=context.readFloodPlane(ids,width,height,3);
  const groundPlane=context.readFloodPlane(terrain,width,height,2);
  const mask=context.roadFloodMask(overlay);
  assert.ok(groupPlane.byteLength+groundPlane.byteLength<=count*5);
  for(let i=0;i<count;i++){
    assert.equal(groupPlane.at(i),groups[i]);
    assert.equal(groundPlane.at(i),ground[i]);
    assert.equal(mask.wet(i),!!wet[i]);
  }
  for(const i of [-1,count,NaN,Infinity,0.5]){
    assert.equal(groupPlane.at(i),null);
    assert.equal(groundPlane.at(i),null);
  }
  assert.throws(()=>context.readFloodPlane(ids,width+1,height,3),/dimensions/);
  assert.throws(()=>context.readFloodPlane(ids,width,height,4),/channels/);
  if(height>64)assert.throws(()=>context.readFloodPlane({...terrain,fail:true},width,height,2),/decoder failure/);
  cells+=count;
}
assert.equal(maximumRows,64);
assert.ok(canvases.every(c=>c.width===0&&c.height===0),'Scratch canvases must be released after success and failure');
console.log('Packed terrain, hydraulic groups and road masks passed',JSON.stringify({town,cells,reads,maximumRows}));

// Simulate a CDN returning a decodable but wrong-sized image. Both clients
// awaiting one request must reject it. A good image must stay reusable.
{
  const requests=[];
  const cache=new Map();
  let released=0;
  class FakeImage{
    set src(url){
      this.url=url;
      requests.push(url);
      this.naturalWidth=requests.length<=2?1:2;
      this.naturalHeight=requests.length<=2?1:3;
      queueMicrotask(()=>this.onload());
    }
  }
  const reader=vm.createContext({
    window:{setTimeout,clearTimeout},Image:FakeImage,URL,
    DRAINAGE_RASTER_IMAGE_CACHE_LIMIT:4,drainageRasterImageCache:cache,
    retainRasterObjectUrl:()=>()=>{released++;},awaitRasterRequest:request=>request
  });
  vm.runInContext(section(runtime,'const rejectedRasterRetries =','function canvasToDrainageObjectUrl('),reader);
  const image=reader.getDrainageRasterImage;
  const url='https://example.test/depth.png?revision=4';
  const missing=await Promise.all([image(url,2,3),image(url,2,3)]);
  assert.deepEqual(missing,[null,null]);
  assert.equal(requests.length,1);
  assert.equal(await image(url,2,3),null);
  const good=await image(url,2,3);
  assert.equal(good.naturalWidth,2);
  assert.equal(await image(url,2,3),good);
  assert.equal(requests.length,3);
  assert.equal(new Set(requests).size,3);
  assert.equal(requests[0],url);
  assert.ok(requests.every(value=>new URL(value).searchParams.get('revision')==='4'));
  await image('https://example.test/ground.png',2,3,true);
  assert.equal(cache.size,1,'Packed terrain must release the original full image');
  assert.equal(released,4);
}

if(town!=='highlands'){
  const policies=[];
  let closed=0;
  const reader=vm.createContext({
    document:context.document,AbortSignal,URL,
    async fetch(url,{cache}){
      policies.push(cache);
      const w=policies.length<=2?1:2;
      return {ok:true,blob:()=>({naturalWidth:w,naturalHeight:1,
        rgba:new Uint8ClampedArray([1,44,0,255,2,88,0,255])})};
    },
    async createImageBitmap(image){return {...image,close(){closed++;}};}
  });
  vm.runInContext([
    section(runtime,'function readFloodBands(','function readFloodPlane('),
    section(provider,'const rejectedDepthUrls=','function terrain()')
  ].join('\n'),reader);
  const query=()=>reader.pixels('https://example.test/depth.png',2,1);
  await assert.rejects(query,/dimensions/);
  await assert.rejects(query,/dimensions/);
  assert.deepEqual([...await query()],[300,600]);
  assert.deepEqual([...await query()],[300,600]);
  assert.deepEqual(policies,['default','reload','reload','default']);
  assert.equal(closed,4);
}
console.log('Cached invalid raster recovery passed',town);

if(process.env.MAPPER_VALIDATE_GRID==='1'||(process.env.PLAYWRIGHT_MODULE&&process.env.MAPPER_VALIDATE_GRID!=='0')){
  const modulePath=process.env.PLAYWRIGHT_MODULE;
  const playwright=modulePath&&isAbsolute(modulePath)&&!modulePath.endsWith('.mjs')
    ? createRequire(import.meta.url)(modulePath)
    : await import(modulePath&&isAbsolute(modulePath)?pathToFileURL(modulePath).href:modulePath||'playwright');
  const engine=process.env.UI_BROWSER||'chromium';
  assert.ok(['chromium','webkit'].includes(engine));
  const browser=await playwright[engine].launch({headless:true,...(engine==='chromium'?{executablePath:process.env.CHROME_PATH||process.env.HEADLESS_SHELL}:{})});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:3});
    const repo={'avalon':'Avalon-Borough-floodmapper','cape-may':'Cape-May-floodmapper','highlands':'Highlands-Borough-floodmapper','stone-harbor':'Stone-Harbor-Borough-floodmapper','wildwood-crest':'Wildwood-Crest-Borough-floodmapper'}[town];
    assert.ok(repo);
    const origin='https://hondrospj.github.io/'+repo+'/';
    const root=fileURLToPath(new URL('./',index));
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('crash',()=>errors.push('Page crashed'));
    await page.route(origin+'**',async route=>{
      const relative=decodeURIComponent(new URL(route.request().url()).pathname.slice(new URL(origin).pathname.length));
      if(!relative||relative==='index.html')return route.fulfill({contentType:'text/html',body:html});
      const path=resolve(root,relative);
      if(!path.startsWith(resolve(root)+sep))return route.fulfill({status:404});
      if(!(await stat(path).catch(()=>null))?.isFile()){
        // Highlands publishes the current run on the Pages branch.
        if(town==='highlands'&&relative.startsWith('assets/highlands-forecast/'))return route.continue();
        return route.fulfill({status:404});
      }
      return route.fulfill({path});
    });
    await page.route('https://api.weather.gov/alerts/**',r=>r.fulfill({json:{features:[]}}));
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.body.dataset.initialFloodFrame==='ready'&&floodFrameState==='ready'&&currentFloodLayer,
      null,{timeout:90000});
    const result=await page.evaluate(verifyAllCells);
    assert.deepEqual(errors,[]);
    console.log('Published PNG equivalence passed',JSON.stringify({town,engine,...result}));
  }finally{await browser.close();}
}

async function verifyAllCells(){
  const highlands=!!window.highlandsForecastRuns;
  const frame=currentFloodLayer._floodmapperFrame, provider=window.floodDepthProvider;
  const {width,height}=provider;
  const total=width*height;
  let groupUrl,groundUrl,queryUrl,qw,qh;
  if(highlands){
    const siteUrl=name=>{
      const asset=new URL(name,APP_BASE);
      const cdn=window.SHORELYSAFE_BUNNY_ASSETS;
      const object=cdn?.files?.[decodeURIComponent(asset.pathname.slice(APP_BASE.pathname.length))];
      return object ? cdn.base + object : asset.href;
    };
    const manifest=TOWN_CONFIG.overlays.rasterCatalogPath;
    const base=manifest.slice(0,manifest.lastIndexOf('/')+1);
    const version=new URL(siteUrl(manifest)).search;
    groupUrl=siteUrl(base+'groups.png'+version);
    groundUrl=siteUrl(base+'ground.png'+version);
    const entry=frame.entry, cat=window.highlandsForecastRuns.get(entry.highlandsForecastRun);
    const row=cat.frames[entry.highlandsScenario+'/'+entryTimeMs(entry)/1000];
    queryUrl=siteUrl((cat.forecastBase||'./assets/highlands-forecast/')+'files/'+row.query+'.png');
    qw=cat.queryWidth;qh=cat.queryHeight;
  }else{
    const {pack,row}=await window.coastalRasterMap.lookup(frame.entry,frame.phase,frame.stage);
    const root=window.floodMapperSite.coastal.base+pack.folder;
    groupUrl=root+pack.groupId+'.png';
    groundUrl=root+pack.groundId+'.png';
    queryUrl=root+row.query+'.png';
    qw=pack.queryWidth;qh=pack.queryHeight;
  }
  const init=performance.now();
  const read=await provider.cellDepthReader(frame);
  const grid=await getDepthQueryGrid();
  const elapsed=Math.round(performance.now()-init);
  if(grid.storage!=='packed-rows')throw Error('Packed grid missing');
  const payload=grid.groups.byteLength+grid.values.byteLength;
  if(payload>=total*5)throw Error('Unexpectedly inflated representation');
  async function checkPNG(url,w,h,verify){
    const image=new Image();
    image.crossOrigin='anonymous';
    image.src=url;
    const canvas=document.createElement('canvas');
    try{
      await image.decode();
      if(image.naturalWidth!==w||image.naturalHeight!==h)throw Error('Source PNG size mismatch');
      canvas.width=w;
      canvas.height=37;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      for(let y=0;y<h;y+=37){
        const rows=Math.min(37,h-y);
        ctx.clearRect(0,0,w,rows);
        ctx.drawImage(image,0,-y);
        const rgba=ctx.getImageData(0,0,w,rows).data;
        verify(rgba,y*w);
      }
    }finally{
      image.removeAttribute('src');
      canvas.width=canvas.height=0;
    }
  }
  const reference=new Uint8Array(qw*qh*4);
  await checkPNG(queryUrl,qw,qh,(pixels,offset)=>reference.set(pixels,4*offset));
  let assigned=0,uncertain=0,wet=0,terrainCount=0,negativeCount=0,maximum=0,coveredSample=-1;
  await checkPNG(groupUrl,width,height,(pixels,offset)=>{
    for(let i=0,cell=offset;i<pixels.length;i+=4,cell++){
      const raw=(pixels[i]*256+pixels[i+1])*256+pixels[i+2];
      if(raw!==grid.groups.at(cell))throw Error('Group mismatch '+cell);
      const depth=read(cell);
      if(!raw){
        if(depth!==null)throw Error('Background depth '+cell);
        continue;
      }
      assigned++;
      maximum=Math.max(maximum,raw);
      if(coveredSample<0)coveredSample=cell;
      const j=raw*(highlands?12:4);
      if(j>=reference.length)throw Error('Invalid group ID '+raw);
      const model=(reference[j]*256+reference[j+1])/1000;
      if(model>0)wet++;
      if(!highlands){
        if(model!==depth)throw Error('Coastal depth mismatch '+cell);
      }else{
        if(model!==depth?.model ||
          (reference[j+2]*256+reference[j+4])/1000!==depth.surface ||
          (reference[j+5]*256+reference[j+6])/1000!==depth.possible ||
          (reference[j+8]*256+reference[j+9])/1000!==depth.gateOpen ||
          !!reference[j+10]!==depth.uncertain)throw Error('Highlands depth mismatch '+cell);
        if(depth.uncertain)uncertain++;
      }
    }
  });
  await checkPNG(groundUrl,width,height,(pixels,offset)=>{
    for(let i=0,cell=offset;i<pixels.length;i+=4,cell++){
      const raw=pixels[i]*256+pixels[i+1];
      if(raw!==grid.values.at(cell))throw Error('Ground mismatch '+cell);
      if(raw)terrainCount++;
      if(raw&&raw<32768)negativeCount++;
    }
  });
  if(!assigned||!terrainCount)throw Error('No mapped cells');
  for(const cell of [-1,total,1.1,NaN,Infinity]){
    if(read(cell)!==null||grid.groups.at(cell)!==null||grid.values.at(cell)!==null)
      throw Error('Invalid cell yielded numeric data '+cell);
  }
  const begin=performance.now();
  let sum=0;
  for(let i=0;i<1000000;i++){
    const cell=(i*48271)%total;
    const depth=read(cell);
    sum+=(highlands?depth?.model:depth)??0;
    sum+=grid.values.at(cell);
  }
  const hotMs=performance.now()-begin;
  if(!Number.isFinite(sum)||!sum)throw Error('Invalid repeated lookup');
  const single=performance.now();
  const point={group:grid.groups.at(coveredSample),cache:new Map()};
  const expected=read(coveredSample);
  for(let i=0;i<1000;i++){
    const result=await provider.pointDepth(point,frame.entry,frame.phase,frame.stage);
    if(result!==(highlands?expected.model:expected))throw Error('Point result discrepancy');
  }
  return {width,height,total,assigned,wet,uncertain,terrainCount,negativeCount,maximum,elapsed,payload,uncompressed:total*8,
    millionReadsMs:Math.round(hotMs),thousandPointMs:Math.round(performance.now()-single)};
}
