'use strict';
/* Run with the exact pinned Chromium revision on macOS and Windows. No browser profile is reused. */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const assert = require('node:assert/strict');
const {chromium} = require(process.env.MAPPER_PLAYWRIGHT_MODULE || 'playwright-core');
const root = fs.realpathSync(path.resolve(__dirname, '..','..'));
const types={html:'text/html;charset=utf-8',js:'application/javascript',mjs:'application/javascript',json:'application/json',
  geojson:'application/geo+json',css:'text/css',png:'image/png',webp:'image/webp',svg:'image/svg+xml',gif:'image/gif',jpg:'image/jpeg',woff2:'font/woff2'};
function localSite(req,res) {
  try {
    const relative = decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname).slice(1) || 'index.html';
    if (!['GET','HEAD'].includes(req.method) || /[\\:\0]/.test(relative) || relative.split('/').some(s=>s.startsWith('.')) ||
        !/^(?:assets\/|data\/|Boundaries\/|observed_archive\/|index\.html$|[\w .-]+\.json$)/.test(relative)) throw Error();
    const file=fs.realpathSync(path.join(root,relative));
    if (!file.startsWith(root+path.sep)||!fs.statSync(file).isFile()) throw Error();
    res.writeHead(200,{'Content-Type':types[path.extname(file).slice(1)]||'application/octet-stream','Cache-Control':'no-cache'});
    if(req.method==='HEAD') return res.end();
    fs.createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  } catch { res.writeHead(404).end(); }
}

function measure() {
  const boxes={};
  for (const id of ['mapTitleBadge','map','timelineDock','timelineDayTabs','hourSlider','timelineBubble','stageText',
    'timelinePlayBtn','leftPanel','rightRail','mapCredits','mobileControlsToggle','mobileLegendToggle','openDownloadModalBtn']) {
    const el=document.getElementById(id);
    if (!el || el.getClientRects().length===0 || getComputedStyle(el).visibility!=='visible') continue;
    const b=el.getBoundingClientRect();
    boxes[id]=[b.x,b.y,b.width,b.height].map(Math.round);
  }
  const bounds=getBoundaryDrivenOverlayBounds();
  const tl=map.latLngToContainerPoint(bounds.getNorthWest());
  const br=map.latLngToContainerPoint(bounds.getSouthEast());
  return {town:TOWN_CONFIG.site.name,engine:'chromium',width:innerWidth,height:innerHeight,
    scale:devicePixelRatio,pageWidth:document.documentElement.scrollWidth,boxes,boundary:[tl.x,tl.y,br.x,br.y]};
}

async function exercise(browser,url,width,height,mobile) {
  const context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,
    deviceScaleFactor:mobile?2:1,acceptDownloads:true,timezoneId:'America/New_York',locale:'en-US'});
  const page=await context.newPage();
  page.setDefaultTimeout(60000);
  const failures=[];
  page.on('pageerror',e=>failures.push(e.message));
  try {
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.body.dataset.siteLoader==='complete' &&
      document.body.dataset.floodFrame==='ready' && municipalBoundaryRings.length && currentFloodLayer,
      null,{timeout:105000});
    await page.evaluate(async()=>{await document.fonts.ready;});
    await page.waitForTimeout(1500);
    const result=await page.evaluate(measure);
    console.log('MAPPER_LAYOUT '+JSON.stringify(result));
    assert.equal(result.width,width);
    assert.equal(result.pageWidth,width,'No horizontal page scroll');
    const {boundary:[left,top,right,bottom],boxes}=result;
    assert(left>=0&&top>=0&&right<=width&&bottom<boxes.timelineDock[1],'Town must fit above the timeline');
    for(const id of ['timelineDock','hourSlider','timelineDayTabs']) {
      const [x,y,w,h]=boxes[id];
      assert(w>0&&h>0&&x>=-1&&y>=-1&&x+w<=width+1&&y+h<=height+1,'Clipped control '+id);
    }
    const checked=async mode=>{
      const state=await page.evaluate(()=>{
        const f=currentFloodLayer?._floodmapperFrame;
        const row=currentSeriesHours[currentHourIndex];
        return {selected:currentDataMode,shown:f?.dataMode,visible:!!currentFloodLayer && map.hasLayer(currentFloodLayer),
          input:getStageValue(row),drawn:f?.stage,ready:floodFrameState==='ready',count:currentSeriesHours.length,
          scenario:currentForecastScenario,station:TOWN_CONFIG.site.noaaGaugeId};
      });
      assert.equal(state.selected,mode);assert.equal(state.shown,mode);
      assert(state.visible&&state.ready&&state.count>0,'Missing frame');
      assert(Number.isFinite(state.input)&&Math.abs(state.input-state.drawn)<1e-6,'Stage differs from visible frame');
      return state;
    };
    const initial=await checked('forecast');
    assert.equal(initial.scenario,'mean');
    for(const key of ['lowEnd','highEnd','mean']){
      await page.evaluate(async key=>{await switchForecastScenario(key);},key);
      await page.waitForFunction(key=>floodFrameState==='ready'&&currentForecastScenario===key,key);
      assert.equal((await checked('forecast')).scenario,key);
      const file=await page.evaluate(()=>{
        const items=getDownloadFrameItems('current');
        return {caption:items[0]?.entry.exportForecastLabel,name:getExportBaseName(items)};
      });
      const label={lowEnd:'Best Case',highEnd:'Worst Case',mean:'Likely'}[key];
      assert.equal(file.caption,label);
      assert(file.name.includes('forecast-'+label.toLowerCase().replace(' ','-')+'-'),'Ambiguous forecast filename');
    }
    await page.evaluate(async()=>{await switchDataMode('return-interval');});
    await page.waitForFunction(()=>currentDataMode==='return-interval'&&floodFrameState==='ready');
    await checked('return-interval');
    const click=async id=>page.locator('#'+id).click();
    if (!await page.isVisible('#openDownloadModalBtn') && await page.isVisible('#mobileControlsToggle')) await click('mobileControlsToggle');
    if (!await page.isVisible('#openDownloadModalBtn')) await page.getByText('Tools',{exact:true}).first().click();
    await click('openDownloadModalBtn');
    await page.waitForSelector('#downloadModal.open');
    if(await page.isVisible('#exportReviewBackBtn'))await click('exportReviewBackBtn');
    await click('exportFormatPngBtn');
    await click('downloadBtn');
    await page.waitForSelector('#exportReviewBackBtn');
    await click('exportAspectSquareBtn');
    await click('exportExtentTownBtn');
    await page.waitForTimeout(400);
    await page.waitForSelector('#exportPreview[data-state="ready"]',{timeout:90000});
    const selection=()=>page.evaluate(()=>{
      const {width,height}=getExportAspectConfig();
      const enabled=id=>document.getElementById(id)?.getAttribute('aria-checked');
      return {width,height,extent:getDownloadExtentValue(),aspect:getDownloadAspectValue(),
        format:getDownloadFormatValue(),roads:enabled('roadsToggle'),contours:enabled('contoursToggle'),
        frames:getDownloadFrameItems().map(f=>[f.index,getStageValue(f.entry),getExportFrameDateTimeText(f.entry)])};
    });
    const plan=await selection();
    assert.equal(plan.frames.length,1);
    assert.equal(plan.format,'png');
    const downloads=[];
    page.on('download',file=>downloads.push(file));
    // A late loss of the street tiles brings the user back to review. The
    // progress text remains in the hidden dialog, so check the visible status.
    const exportOnce=async()=>{
      await click('downloadBtn');
      const handle=await page.waitForFunction(()=>{
        if (exportInProgress) return false;
        const status=document.getElementById('downloadStatus');
        if (status.classList.contains('error')) return {error:status.textContent};
        if (isDownloadModalOpen() && !isExportProgressOpen() && status.getClientRects().length &&
            status.textContent.includes('Review the aerial imagery and retry')) return {review:true};
        return status.textContent.includes('Downloaded PNG export.') ? {done:true} : false;
      },null,{timeout:180000,polling:250});
      const state=await handle.jsonValue();
      await handle.dispose();
      assert(!state.error,state.error);
      return state;
    };
    let state=await exportOnce();
    if(state.review){
      assert.equal(downloads.length,0,'An unreviewed background was exported');
      await page.waitForSelector('#exportPreview[data-state="ready"]',{timeout:90000});
      assert.deepEqual(await selection(),plan,'The export selection changed during basemap recovery');
      assert(await page.evaluate(()=>Object.values(exportBasemapColorLayer?._tiles||{})
        .some(tile=>tile.el?.complete && tile.el?.naturalWidth>0)),'Replacement tiles missing');
      console.log('Reviewed replacement imagery and confirmed the original selection');
      state=await exportOnce();
    }
    assert.equal(state.done,true,'Expected one reviewed PNG export');
    if(!downloads.length) await page.waitForEvent('download',{timeout:15000});
    assert.equal(downloads.length,1);
    const [download]=downloads;
    assert.match(download.suggestedFilename(),/\.png$/i);
    assert.equal(await download.failure(),null);
    const bytes=await fs.promises.readFile(await download.path());
    assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16),plan.width);
    assert.equal(bytes.readUInt32BE(20),plan.height);
    assert.equal(bytes.toString('ascii',bytes.length-8,bytes.length-4),'IEND');
    assert(bytes.length>32000);
    await page.waitForFunction(()=>!exportInProgress);
    assert.deepEqual(failures,[]);
    console.log('PASS '+result.town+' '+width+'px, all forecast scenarios, modeled storm and '+plan.width+'x'+plan.height+' PNG');
  } catch (e) {
    console.warn('Check context',await page.evaluate(()=>({frame:document.body?.dataset.floodFrame,loader:document.body?.dataset.siteLoader,
      busy:typeof exportInProgress!=='undefined' && exportInProgress,
      progressOpen:typeof isExportProgressOpen==='function' && isExportProgressOpen(),
      status:document.getElementById('downloadStatus')?.textContent?.slice(0,180),
      preview:document.getElementById('exportPreview')?.dataset.state,
      progress:document.getElementById('exportProgressMessage')?.textContent?.slice(0,180)})).catch(()=>null),failures);
    throw e;
  } finally { await context.close(); }
}

(async()=>{
  await import('../test_gesture_zoom.mjs');
  const server=http.createServer(localSite);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/';
  let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:process.env.MAPPER_BROWSER_EXECUTABLE||undefined,
      args:['--disable-background-networking','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    console.log('Runtime '+process.platform+' '+process.arch+', Chromium '+browser.version());
    for(const [w,h,mobile] of [[1440,900,false],[390,844,true]])await exercise(browser,url,w,h,mobile);
  }finally{
    await browser?.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
