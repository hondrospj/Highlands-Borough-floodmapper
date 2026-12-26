// UI regression checks use local HTML with the municipality's public map/data assets.
// Set PLAYWRIGHT_MODULE to the installed Playwright module; UI_BROWSER=webkit is optional.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {localSite, loadMapper, drawerSection} from './local_site.mjs';
const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const site=localSite(root);
const {repo,address}=site, engine=process.env.UI_BROWSER||'chromium';
const browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{executablePath:process.env.CHROME_PATH,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}:{})});
const page=await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true});
page.setDefaultTimeout(20000);
const errors=[],results=[];
if(process.env.UI_ARTIFACTS) fs.mkdirSync(process.env.UI_ARTIFACTS,{recursive:true});
page.on('pageerror',e=>errors.push({after:results.at(-1)||'initial load',message:e.message,stack:e.stack}));
const state=()=>page.evaluate(()=>({mode:currentDataMode,view:currentViewType,scenario:currentForecastScenario,overlay:currentOverlayMode,datum:currentDatum,hour:currentHourIndex,playing:!!playTimer,date:selectedObservedDate,busy:exportInProgress,
 frame:floodFrameState,focus:document.activeElement?.id,
 exportStatus:document.getElementById('downloadStatus').textContent,
 warning:document.getElementById('exportOrderModalBody').textContent,
 road:roadsLayer?._roadError?.message,body:document.body.className}));
const pause=()=>page.waitForTimeout(300);
const ready=()=>page.waitForFunction(()=>floodFrameState==='ready'&&currentSeriesHours[currentHourIndex],null,{timeout:45000});
const openExport=async()=>{await page.locator('#openDownloadModalBtn').click();await page.waitForFunction(()=>document.querySelector('#downloadModal.open'));};
async function date(id,text){const input=page.locator('#'+id);await input.focus();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.type(text);await page.keyboard.press('Tab');}
async function review(keyboard=false){
 assert.equal(await page.locator('#downloadModal').getAttribute('data-export-step'),'area');
 if(keyboard) await page.locator('#downloadBtn').press('Enter');
 else await page.locator('#downloadBtn').click();
 await page.locator('#exportReviewFields').waitFor();
 assert.equal(await page.locator('#downloadModal').getAttribute('data-export-step'),'review');
 assert.equal(await page.locator('#exportBasicFields').isVisible(),false);
 assert.equal((await state()).busy,false,'Review step must never start a download');
 assert.ok(await page.evaluate(()=>document.querySelector('#exportReviewFields').contains(document.activeElement)),'Review receives focus');
}
async function reopenExport(){
 await page.keyboard.press('Escape');
 await page.locator('#downloadModal').waitFor({state:'hidden'});
 await openExport();
}
async function chooseTime(prefix, value) {
 const trigger=page.locator(`#download${prefix}TimeButton`);
 await trigger.click();
 const choices=page.locator('.nww-time-option[role=option]:enabled');
 await choices.first().waitFor();
 const option=value==='last'?choices.last():value==='first'?choices.first():page.locator(`.nww-time-option[role=option][data-value="${value}"]:enabled`);
 const chosen=await option.getAttribute('data-value');
 await option.click();
 assert.equal(await page.locator(`#download${prefix}TimeSelect`).inputValue(),chosen,`${prefix} time selection`);
 return chosen;
}
async function setFrameRange(hours){
 // Use the selected model hour, including a local-day or DST transition.
 const start=await page.locator('#downloadStartInput').getAttribute('data-time-utc');
 const end=Date.parse(start)+hours*3600000;
 assert.ok(Number.isFinite(end),'A selected forecast time is required');
 const et=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'2-digit',day:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const parts=Object.fromEntries(et.formatToParts(end).map(p=>[p.type,p.value]));
 await date('downloadEndDateText',parts.month+parts.day+parts.year);
 const clock=parts.hour+':'+parts.minute;
 const exact=clock+'|'+end;
 const disambiguated=await page.locator(`#downloadEndTimeSelect option[value="${exact}"]`).count();
 await chooseTime('End',disambiguated?exact:clock);
 assert.equal(Date.parse(await page.locator('#downloadEndInput').getAttribute('data-time-utc')),end);
}

function gifFrameCount(data){
 // Count image descriptors, skipping palette and compressed blocks. An
 // arbitrary byte search would also count separators inside image data.
 assert.match(data.subarray(0,6).toString(),/^GIF8[79]a$/);
 const tableSize=flags=>(flags&0x80)?3*(2<<(flags&7)):0;
 let index=13+tableSize(data[10]),frames=0;
 while(index<data.length){
  const marker=data[index++];
  if(marker===0x3b)return frames;
  if(marker===0x21)index++; // extension label
  else {
   assert.equal(marker,0x2c,'GIF image descriptor');
   index+=9+tableSize(data[index+8])+1; // descriptor, local palette and LZW code size
   frames++;
  }
  while(index<data.length && data[index])index+=1+data[index];
  index++;
 }
 assert.fail('Truncated GIF stream');
}
async function check(name,fn){await fn();results.push(name);console.log('PASS',name);}
async function download(format){
 const [file]=await Promise.all([
  page.waitForEvent('download',{timeout:120000}),
  page.locator('#downloadBtn').click()
 ]);
 assert.equal(await file.failure(),null);
 const data=fs.readFileSync(await file.path());
 if(format==='png'){
  assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(data.readUInt32BE(16),data.readUInt32BE(20),'Square PNG dimensions');
  assert.equal(data.subarray(-8,-4).toString(),'IEND','Complete PNG stream');
 }else assert.equal(gifFrameCount(data),2,'Two hourly snapshots in the short GIF');
 assert.ok(data.length>1000);
 console.log('DOWNLOAD',format,data.length,file.suggestedFilename());
 if(process.env.UI_ARTIFACTS){fs.mkdirSync(process.env.UI_ARTIFACTS,{recursive:true});await file.saveAs(path.join(process.env.UI_ARTIFACTS,file.suggestedFilename()));}
 await page.waitForFunction(()=>!exportInProgress,null,{timeout:20000});
}
try{
 await loadMapper(page,site);
 await check('Forecast scenarios, overlays, datum and opacity',async()=>{
  for(const [id,key] of [['forecastHighBtn','highEnd'],['forecastLowBtn','lowEnd'],['forecastMeanBtn','mean']]){await page.locator('#'+id).click();await ready();assert.equal((await state()).scenario,key);}
  for(const [id,key] of [['dynamicModeBtn','dynamic'],['depthModeBtn','depth']]){await page.locator('#'+id).click();await ready();assert.equal((await state()).overlay,key);}
  for(const [id,key] of [['datumNavd88Btn','navd88'],['datumMllwBtn','mllw']]){await page.locator('#'+id).click();await ready();assert.equal((await state()).datum,key);}
  await page.locator('#opacitySlider').focus();await page.keyboard.press('Home');assert.equal(await page.evaluate(()=>overlayOpacity),0.01);await page.keyboard.press('End');assert.equal(await page.evaluate(()=>overlayOpacity),1);
 });
 await check('Map zoom, pan and depth popup',async()=>{
  // With all parcel layers off, a normal map click already queries depth.
  if(await page.locator('#mapClickDepthBtn').isVisible()){
   await page.locator('#mapClickDepthBtn').click();
   assert.equal(await page.locator('#mapClickDepthBtn').getAttribute('aria-pressed'),'true');
  }else assert.equal(await page.evaluate(()=>parcelInfoInteractionEnabled()),false);
  const zoom=await page.evaluate(()=>map.getZoom());
  // The unified desktop UI hides Leaflet's optional +/- links.
  await page.mouse.move(720,450);
  await page.mouse.wheel(0,-60);
  await page.waitForFunction(old=>map.getZoom()>old&&!map._animatingZoom,zoom);
  await page.mouse.wheel(0,60);
  await page.waitForFunction(old=>map.getZoom()===old&&!map._animatingZoom,zoom);
  const center=await page.evaluate(()=>map.getCenter());
  await page.mouse.move(720,450);
  await page.mouse.down();
  await page.mouse.move(770,490,{steps:8});
  // Hold the new position before release to keep this a drag, not an inertial flick.
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForFunction(()=>!map._panAnim?._inProgress);
  const distance=await page.evaluate(c=>map.latLngToContainerPoint(c).distanceTo(map.latLngToContainerPoint(map.getCenter())),center);
  assert.ok(distance>=60 && distance<=70,`Unexpected pan displacement ${distance}px`);
  await ready();
  await page.mouse.click(720,450);
  await page.locator('.depth-query-popup').waitFor({timeout:45000});
  assert.match(await page.locator('.depth-query-popup h3').innerText(),/Water Depth/i);
  const depth=await page.locator('.depth-query-value').innerText();
  assert.match(depth,/^(?:[\d.]+(?:–[\d.]+)?\s*(?:in|ft)|N\/A)$/);
  await page.locator('.shorely-depth-popup .leaflet-popup-close-button').click();
  await page.locator('.depth-query-popup').waitFor({state:'detached'});
 });
 await check('Layer switches work by keyboard and pointer',async()=>{
  // Municipal boundaries are now always on. Verify this independently of both switches.
  await page.waitForFunction(()=>cityBoundaryOutline && map.hasLayer(cityBoundaryOutline));
  for(const [id,initial] of [['satelliteToggle',false],['roadsToggle',true]]){
   const el=page.locator('#'+id);
   assert.equal(await el.getAttribute('aria-checked'),String(initial));
   await el.focus();await page.keyboard.press('Space');
   assert.equal(await el.getAttribute('aria-checked'),String(!initial));
   assert.ok(await page.evaluate(()=>map.hasLayer(cityBoundaryOutline)),'Boundary stays visible');
   await el.click();
   assert.equal(await el.getAttribute('aria-checked'),String(initial));
  }
  await page.waitForFunction(()=>roadsLayer?.getContainer?.()?.querySelector('canvas,img.leaflet-tile-loaded'),null,{timeout:45000});
  const labelStyle=await page.evaluate(()=>{
    const target=roadsLayer.getContainer().querySelector('canvas,img.leaflet-tile-loaded');
    const style=getComputedStyle(target);
    return {filter:style.filter,blend:style.mixBlendMode,width:target.width,height:target.height};
  });
  assert.ok(labelStyle.width>0 && labelStyle.height>0, JSON.stringify(labelStyle));
  assert.equal(labelStyle.filter,'none','Do not darken the native label halo');
  // Leaflet 1.9.4 itself applies plus-lighter to tiles for a Chromium rendering
  // workaround. Accept that library default, but never our old multiply blend.
  assert.ok(['normal','plus-lighter'].includes(labelStyle.blend),JSON.stringify(labelStyle));
 });
 await check('Timeline scrub, held clicks, keyboard playback and export pause',async()=>{
  await page.locator('#hourSlider').focus();await page.keyboard.press('Home');
  // The committed index now advances with decoded pixels, not the input event.
  await page.waitForFunction(()=>currentHourIndex===0&&floodFrameState==='ready');
  assert.equal((await state()).hour,0);
  await page.locator('#playBtn').click({delay:500});assert.equal((await state()).playing,true);
  await pause();await page.locator('#playBtn').click({delay:500});assert.equal((await state()).playing,false);
  await page.locator('#playBtn').focus();await page.keyboard.press('Space');assert.equal((await state()).playing,true);
  await page.keyboard.press('Enter');assert.equal((await state()).playing,false);
  await page.keyboard.press('Enter');
  await page.locator('#openDownloadModalBtn').focus();await page.keyboard.press('Enter');await pause();
  assert.equal((await state()).playing,false);
  assert.match(await page.locator('#downloadStartDateText').inputValue(),/^\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'downloadStartDateText');
 });
 await check('Invalid export dates stay editable and block download',async()=>{
  await date('downloadStartDateText','02312026');
  assert.equal(await page.locator('#downloadStartDateText').inputValue(),'02/31/2026');
  assert.equal(await page.locator('#downloadStartDateText').getAttribute('aria-invalid'),'true');
  await page.locator('#exportFormatPngBtn').click();
  assert.equal(await page.locator('#downloadStartDateText').inputValue(),'02/31/2026');
  await page.locator('#downloadBtn').click();assert.equal((await state()).busy,false);
  assert.equal(await page.locator('#exportReviewFields').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'downloadStartDateText');
  await page.keyboard.press('Home');await page.keyboard.press('Delete');await page.keyboard.type('1');
  assert.equal(await page.locator('#downloadStartDateText').inputValue(),'12/31/2026','Editing one digit preserves the rest of the date');
  await reopenExport();
  await page.locator('#downloadStartDateText').focus();await page.keyboard.press('Home');await page.keyboard.press('Delete');await page.keyboard.press('Tab');
  const incomplete=await page.locator('#downloadStartDateText').inputValue();
  await page.locator('#exportFormatGifBtn').click();
  assert.equal(await page.locator('#downloadStartDateText').inputValue(),incomplete,'Format changes preserve an incomplete date');
  await reopenExport();
 });
 await check('Reversed range warning and nested Escape preserve export',async()=>{
  const day=await page.locator('#downloadStartDateText').inputValue();
  await date('downloadEndDateText',day.replaceAll('/',''));
  const start=await chooseTime('Start','last');
  const end=await chooseTime('End','first');
  assert.notEqual(start,end,'Select a strictly reversed interval');
  await page.locator('#downloadBtn').click();await page.waitForFunction(()=>document.querySelector('#exportOrderModal.open'));
  await page.keyboard.press('Escape');assert.equal(await page.locator('#downloadModal').evaluate(e=>e.classList.contains('open')),true);
  assert.equal(await page.locator('#exportOrderModal').evaluate(e=>e.hidden),true);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'downloadBtn');
  await reopenExport();
  // A stale warning used to disappear on blur, moving Continue between
  // pointerdown and pointerup. The first click must reach the review step.
  assert.equal((await state()).exportStatus,'');
  await review();
  await page.locator('#exportReviewBackBtn').click();
  await page.locator('#exportBasicFields').waitFor();
 });
 if(process.env.UI_DOWNLOADS!=='0'){
  await check('Actual square PNG download',async()=>{
   await page.locator('#exportFormatPngBtn').click();
   await setFrameRange(0);await review();
   await page.locator('#exportAspectSquareBtn').click();await download('png');
  });
  await check('Actual short GIF download',async()=>{
   await openExport();
   await page.locator('#exportFormatGifBtn').click();await setFrameRange(1);await review();
   await page.locator('#exportSpeedFastBtn').click();await download('gif');
  });
  await openExport();
 }
 await check('Export cancellation recovers without uncaught errors',async()=>{
  await review();
  await page.locator('#exportReviewBackBtn').click();
  await page.locator('#exportBasicFields').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'exportFormatGifBtn');
  await review(true);
  await page.locator('#downloadResetBtn').click();
  await page.locator('#exportBasicFields').waitFor();
  assert.equal(await page.locator('#exportFormatGifBtn').getAttribute('aria-pressed'),'true');
  await review();await page.locator('#downloadBtn').click();
  await page.locator('#exportProgressCloseBtn').click();await page.waitForFunction(()=>!exportInProgress,null,{timeout:45000});
  assert.match(await page.locator('#downloadStatus').textContent(),/cancelled/i);
 });
 await check('Invalid observed dates do not roll into another month',async()=>{
  await page.locator('#observedDataBtn').click();
  await page.waitForFunction(()=>currentDataMode==='observed'&&currentViewType==='observed-day'&&selectedObservedDate,null,{timeout:45000});
  await ready();
  const before=(await state()).date;
  for(const value of ['February 31, 2026','02/31/2026','2026-02-31']){await page.locator('#observedDateInput').fill(value);await page.keyboard.press('Enter');assert.equal((await state()).date,before);}
  assert.equal(await page.evaluate(()=>parseTypedObservedDate('Feb 29, 2024')),'2024-02-29');
  assert.equal(await page.evaluate(()=>parseTypedObservedDate('Feb 29, 2025')),null);
  await page.locator('#prevDayBtn').click();await page.waitForFunction(old=>selectedObservedDate!==old,before);
 });
 await check('Dialogs isolate arrow keys; calendar selection and top flood selection work',async()=>{
  await page.locator('#dataSourceHelpBtn').click();const before=(await state()).hour;await page.keyboard.press('ArrowRight');assert.equal((await state()).hour,before);await page.keyboard.press('Escape');
  await page.locator('#observedCalendarOpenBtn').click();
  await page.locator('#calendarTitleBtn').click();await page.locator('#calendarGoBtn').click();await page.waitForFunction(()=>!document.querySelector('#calendarPopover.open'));
  await page.locator('#observedCalendarCloseBtn').click();
  await page.locator('#topTideList .top-tide-more-btn').click();await page.locator('#topTidesModalList button').nth(4).click();await page.waitForFunction(()=>currentViewType==='top-tide',null,{timeout:45000});await ready();
 });
 await check('Live address lookup and Clear',async()=>{
  await page.locator('#townAddressInput').fill(address);await page.locator('#townAddressSearchBtn').click();
  await page.waitForFunction(()=>!document.getElementById('townAddressSearchBtn').disabled,null,{timeout:45000});
  assert.match(await page.locator('#townAddressStatus').innerText(),/Closest match:|Building flood profile found:/);
  assert.ok(await page.evaluate(()=>townAddressPopup && map.hasLayer(townAddressPopup)),'Found address opens its popup');
  await page.locator('#townAddressClearBtn').click();
  await page.waitForFunction(()=>!townAddressPopup && !townAddressMarker);
  assert.equal(await page.locator('#townAddressInput').inputValue(),'');
  await page.locator('.town-address-popup').waitFor({state:'detached'});
 });
 await check('Clear cancels delayed address responses',async()=>{
  // A delayed response makes the race deterministic; prior step exercised live geocoders.
  await page.route('**/findAddressCandidates?**',async route=>{await new Promise(r=>setTimeout(r,800));await route.fulfill({json:{candidates:[]}}).catch(()=>{});});
  await page.route('**/search?**',async route=>{await new Promise(r=>setTimeout(r,800));await route.fulfill({json:[]}).catch(()=>{});});
  await page.locator('#townAddressInput').fill(address);await page.locator('#townAddressSearchBtn').click();await page.locator('#townAddressClearBtn').click();await page.waitForTimeout(1200);
  assert.equal(await page.locator('#townAddressStatus').innerText(),'');assert.equal(await page.locator('#townAddressSearchBtn').isEnabled(),true);assert.equal(await page.locator('.town-address-popup').count(),0);
 });
 await check('Mobile portrait and landscape: map, legend, top tides, export and drawer',async()=>{
  await page.locator('#forecastDataBtn').click();await page.waitForFunction(()=>currentViewType==='forecast');await ready();
  for(const [width,height] of [[390,844],[844,390],[320,568]]){
   await page.setViewportSize({width,height});await pause();
   await page.locator('#nwwMobileLegendToggle').click();await pause();
   assert.equal(await page.locator('#legendDock').isVisible(),true);
   await page.keyboard.press('Escape');
   await drawerSection(page,'map');
   await page.locator('#topTideList .top-tide-more-btn').click();
   await page.locator('#topTidesModal').waitFor();await page.keyboard.press('Escape');
   await drawerSection(page,'tools');
   await openExport();await review(true);await page.locator('#exportAspectPortraitBtn').click();await page.keyboard.press('Escape');
   if(process.env.UI_ARTIFACTS) await page.screenshot({path:path.join(process.env.UI_ARTIFACTS,`controls-${width}x${height}.png`)});
   await page.locator('#mobileControlsClose').click();
   await page.locator('#playBtn').click({delay:500});assert.equal((await state()).playing,true);await page.locator('#playBtn').click({delay:500});assert.equal((await state()).playing,false);
  }
 });
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({repo,engine,passed:true,checks:results,errors}));
}catch(error){
 console.error(JSON.stringify({repo,engine,passed:false,message:error.message,stack:error.stack,checks:results,state:await state().catch(()=>null),errors}));
 if(process.env.UI_ARTIFACTS){fs.mkdirSync(process.env.UI_ARTIFACTS,{recursive:true});await page.screenshot({path:path.join(process.env.UI_ARTIFACTS,'failure.png')}).catch(()=>{});}
 process.exitCode=1;
}finally{await browser.close();}
