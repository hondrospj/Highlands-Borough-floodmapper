import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { loadMapperTestSource } from "../tools/mapper_test_source.mjs";
const {runtime} = await loadMapperTestSource();
const loader = runtime.match(/async function loadPointDepthSeries\([\s\S]+?\n    \}/);
assert(loader, "Shared depth chart loader");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_PATH});
try {
  const page = await browser.newPage({viewport:{width:375,height:700}});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<div class="leaflet-popup"><div class="building-info-card" data-street="Ocean Avenue"><button class="point-forecast-action">Visualize flood</button></div></div>');
  await page.addStyleTag({path:fileURLToPath(new URL("../assets/fleet/point-depth-forecast.css",import.meta.url))});
  await page.evaluate(() => {
    const start = Date.parse("2026-11-26T14:00:00Z");
    const rows = values => values.map((depth,index) => ({
      timeUtc:new Date(start + index*900000).toISOString(), observedDate:"2026-11-26", depth,
      timelineIntervalMinutes:15, isMissingTimelineFrame:depth == null
    }));
    const mapRows = rows([0,0.5,null,1,0,0.25]);
    // No row at all during this outage. The final point must stand alone.
    mapRows[5].timeUtc = new Date(start + 120*60000).toISOString();
    const recorded = rows([2,1,null,0.4,0.1]);
    recorded[1].observationQuality = "I";
    Object.assign(recorded[3], {isInterpolatedTimelineFrame:true, sourceStationId:"8557380", sourceResolutionMinutes:60});
    Object.assign(window, {
      rows, recorded,
      currentFloodLayer:{_floodmapperFrame:{dataMode:"forecast",series:mapRows,entry:mapRows[1]}},
      currentSeriesHours:mapRows,currentRawSeriesHours:mapRows,currentHourIndex:1,
      currentDataMode:"forecast", currentForecastScenario:"mean", forecastData:null,selectedObservedDate:"2012-10-29",
      persistentFloodPopup:{getElement:()=>document.querySelector(".leaflet-popup"),getLatLng:()=>({lat:38.97,lng:-74.84})},
      entryTimeMs:entry=>entry?.timeUtc ? Date.parse(entry.timeUtc) : null,
      formatWaterDepth:value=>value.toFixed(2)+" ft",
      formatFixedESTFromUtc:(time,includeYear)=>{
        const options={timeZone:"America/New_York"}, date=new Date(time);
        return date.toLocaleDateString("en-US",{...options,month:"short",day:"numeric",year:includeYear?"numeric":undefined})
          + ", " + date.toLocaleTimeString("en-US",{...options,hour:"numeric",minute:"2-digit",timeZoneName:"short"});
      },
      surrogateStationId:()=>"8557380",surrogateStationShort:()=>"Lewes",
      floodFrameState:"ready",getForecastFreshness:()=>({state:""}),
      formatDepthQueryValue:v=>v.toFixed(2)+" ft",
      formatSelectedObservedDate:d=>d,
      readDisplayedPointDepth:()=>window.currentFloodLayer._floodmapperFrame.entry.depth,
      forecastRequests:0, archiveDates:[],
      fetchJson:()=>{window.forecastRequests++; throw new Error("Unexpected fresh issuance");},
      ensureObservedArchiveForDate:async date=>{window.archiveDates.push(date);},
      getObservedDayRecord:date=>({date}),buildObservedCanonicalSeries:()=>window.recorded,
      getStageValue:entry=>entry.depth, sampleDepthModel:async()=>({}), getHydraulicPhaseForEntry:()=>"rising",
      floodDepthProvider:{pointDepth: async (point,entry)=>entry.depth}
    });
  });
  const asset = fileURLToPath(new URL("../assets/fleet/point-depth-forecast.js",import.meta.url));
  await page.addScriptTag({content:loader[0]});
  await page.addScriptTag({path:fileURLToPath(new URL("../assets/fleet/coast-streets.js",import.meta.url))});
  await page.addScriptTag({path:asset});
  async function open() {
    const mode = await page.evaluate(()=>currentFloodLayer._floodmapperFrame.dataMode);
    await page.locator(".point-forecast-action").click();
    if (mode === "return-interval") return;
    const dialog = page.getByRole("dialog",{name:"Visualize flood"});
    await dialog.locator(".point-scene").waitFor();
    assert.equal(await dialog.locator(".point-street").textContent(),"Ocean Avenue");
    assert.equal(await dialog.locator("strong").textContent(),
      await page.evaluate(()=>formatDepthQueryValue(currentFloodLayer._floodmapperFrame.entry.depth)));
    const series = dialog.getByRole("button",{name:mode==="observed"?"Depth Reanalysis":"Depth Forecast"});
    await series.click();
    await page.locator("dialog.point-forecast-dialog:not(.point-outlook)[open]").waitFor();
  }
  const close = () => page.keyboard.press("Escape");
  const dialog = page.getByRole("dialog");

  await open();
  await dialog.locator("svg").waitFor();
  assert.equal(await dialog.locator("h2").textContent(),"Depth Forecast");
  assert.equal(await dialog.locator("strong").textContent(),"0.50 ft");
  assert.equal((await dialog.locator("path").getAttribute("d")).match(/M/g).length,3);
  assert.equal(await dialog.locator(".point-forecast-dot:not(.point-forecast-marker)").count(),1);
  assert.equal(await dialog.locator("header time").count(),1);
  assert.doesNotMatch(await dialog.innerText(),/Dry throughout|Highest available|Mean|38\.97/);
  await close();

  // A month-wide selector can point at a day other than selectedObservedDate.
  await page.evaluate(() => {window.currentFloodLayer._floodmapperFrame.dataMode="observed";});
  await open();
  await dialog.locator("svg").waitFor();
  assert.equal(await dialog.locator("h2").textContent(),"Depth Reanalysis");
  assert.equal(await dialog.locator("strong").textContent(),"1.00 ft");
  assert.deepEqual(await page.evaluate(()=>window.archiveDates),["2026-11-26"]);
  for (const width of [320,375,1280]) {
    await page.setViewportSize({width,height:700});
    const stamp = dialog.locator("header time");
    const box = await stamp.boundingBox();
    const closeButton = await dialog.getByRole("button",{name:"Close chart"}).boundingBox();
    assert.ok(await stamp.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)) >= 20);
    const clock = stamp.locator("span");
    assert.match(await clock.textContent(),/9:15\sAM\sEST/);
    assert.equal(await clock.evaluate(el=>getComputedStyle(el).whiteSpace),"nowrap");
    assert.equal(await clock.evaluate(el=>getComputedStyle(el).display === "block"),width === 320);
    assert.ok(box.y >= closeButton.y + closeButton.height && box.x >= 0 && box.x + box.width <= width,
      "The enlarged timestamp fits below the close button");
  }
  await page.setViewportSize({width:375,height:700});
  const slider = dialog.getByRole("slider",{name:"Reanalysis time"});
  assert.equal(await dialog.locator("small").textContent(),"");
  assert.doesNotMatch(await slider.getAttribute("aria-valuetext"),/interpolated/i);
  const chartBounds = async () => Promise.all([dialog,dialog.locator("h2"),dialog.locator("svg"),slider].map(el => el.boundingBox()));
  const boundsBefore = await chartBounds();
  await slider.press("ArrowRight");
  assert.equal(await dialog.locator("strong").textContent(),"Unavailable");
  assert.equal(await dialog.locator("small").textContent(),"Gauge data unavailable");
  assert.deepEqual(await chartBounds(),boundsBefore, "The dialog, title, curve and slider stay still when the note appears");
  await slider.press("ArrowRight");
  assert.equal(await dialog.locator("small").textContent(),"Lewes hourly backup");
  assert.deepEqual(await chartBounds(),boundsBefore, "Changing back to a depth keeps the same chart geometry");
  await close();

  // The backup label follows the local station even when a shared reader
  // serves a different municipality.
  await page.evaluate(()=>{
    window.surrogateStationId=()=>"8531680";
    window.surrogateStationShort=()=>"Sandy Hook";
    window.recorded[1].sourceStationId="8531680";
    window.recorded[1].sourceResolutionMinutes=60;
  });
  await open();
  await dialog.locator("svg").waitFor();
  assert.equal(await dialog.locator("small").textContent(),"Sandy Hook hourly backup");
  await close();

  // The ordering anchors used by the calendar must never be reported as observed peak times.
  await page.evaluate(() => {
    window.recorded=[{observedDate:"1962-03-06", depth:3, sourceStationId:"01411382",
      isDailyPeakOnly:true, peakTimeKnown:false, observationInterval:"crest", timeUtc:"1962-03-06T17:00:00Z"}];
    window.currentFloodLayer._floodmapperFrame.entry=window.recorded[0];
  });
  await open();
  await dialog.locator("strong").waitFor();
  assert.equal(await dialog.locator("time").getAttribute("datetime"),"1962-03-06");
  assert.equal(await dialog.locator("small").textContent(),"Crest only · time unknown");
  assert.equal(await dialog.locator("svg,input").count(),0);
  await close();

  await page.evaluate(() => {
    const entries=[{depth:0,offsetHours:-1},{depth:1.2,offsetHours:0},{depth:0,offsetHours:1}];
    for(const e of entries)e.timelineIntervalMinutes=60;
    window.currentFloodLayer._floodmapperFrame={dataMode:"return-interval",series:entries,entry:entries[1]};
  });
  await open();
  await dialog.locator("svg").waitFor();
  assert.equal(await dialog.locator("h2").textContent(),"Modeled Depth");
  assert.equal(await dialog.locator("time").textContent(),"At storm peak");
  assert.equal(await dialog.locator("time").getAttribute("datetime"),null);
  assert.equal((await dialog.locator("path").getAttribute("d")).match(/M/g).length,1);
  await close();

  const tide = {minutes:[0,8,21,28,43,51,61,73,83,96], depths:[0,0,0.2,0.9,1.7,1.4,1.4,0.2,0,0]};
  await page.evaluate(({minutes,depths}) => {
    const entries = window.rows(depths);
    const start = Date.parse(entries[0].timeUtc);
    entries.forEach((entry,i) => { entry.timeUtc = new Date(start + minutes[i]*60000).toISOString(); });
    window.currentFloodLayer._floodmapperFrame = {dataMode:"forecast",series:entries,entry:entries[4]};
  },tide);
  await open();
  await dialog.locator("svg").waitFor();
  assert.equal(await dialog.locator("strong").textContent(),"1.70 ft");
  const geometry = await dialog.evaluate((root,minutes) => {
    const slider = root.querySelector("input");
    const marker = root.querySelector(".point-forecast-marker");
    const line = root.querySelector(".point-forecast-line");
    const fullLength = line.getTotalLength();
    function yAt(x) {
      let low = 0, high = fullLength;
      for (let i = 0; i < 24; i++) {
        const middle = (low + high)/2;
        if (line.getPointAtLength(middle).x < x) low = middle;
        else high = middle;
      }
      return line.getPointAtLength((low + high)/2).y;
    }
    const marks = [];
    for (let i = 0; i < minutes.length; i++) {
      slider.value = Number(slider.max)*minutes[i]/minutes.at(-1);
      slider.dispatchEvent(new Event("input"));
      const x = Number(marker.getAttribute("cx"));
      marks.push({x,y:Number(marker.getAttribute("cy")),curveY:yAt(x),
        stamp:root.querySelector("time").dateTime, label:root.querySelector("strong").textContent});
    }
    const between = marks.slice(1).map((end,i) => Array.from({length:17},(_,j) =>
      yAt(marks[i].x + j/16*(end.x - marks[i].x))));
    return {marks,between};
  },tide.minutes);
  const {marks,between} = geometry;
  const first = marks[0], last = marks.at(-1);
  const tolerance = 0.08; // SVG user units, including path-coordinate rounding.
  let largestBend = 0;
  assert.equal(marks.length,tide.depths.length);
  marks.forEach((mark,i) => {
    const timing = tide.minutes[i]/tide.minutes.at(-1);
    assert.ok(Math.abs(mark.x - (first.x + timing*(last.x - first.x))) < tolerance,"Elapsed-time axis");
    assert.equal(Date.parse(mark.stamp) - Date.parse(first.stamp),tide.minutes[i]*60000);
    assert.equal(mark.label,tide.depths[i].toFixed(2) + " ft");
    assert.ok(Math.abs(mark.curveY - mark.y) < tolerance,`Curve missed sample ${i}`);
  });
  between.forEach((samples,i) => {
    const from = marks[i].y, to = marks[i+1].y;
    samples.forEach((value,j) => {
      assert.ok(value >= Math.min(from,to) - tolerance && value <= Math.max(from,to) + tolerance,
        `Overshoot or sloped plateau in interval ${i}`);
      if (j) assert.ok((value - samples[j-1])*Math.sign(to-from) >= -tolerance,`Reversal in interval ${i}`);
      largestBend = Math.max(largestBend,Math.abs(value - (from + (to-from)*j/16)));
    });
  });
  assert.ok(largestBend > 1,"All intervals still use straight lines");
  // Immediately on either side of the high tide, the curve eases toward a horizontal tangent.
  assert.ok(Math.abs(between[3][15] - marks[4].y) < Math.abs(marks[3].y - marks[4].y)/32);
  assert.ok(Math.abs(between[4][1] - marks[4].y) < Math.abs(marks[5].y - marks[4].y)/32);
  await dialog.getByRole("slider").press("Home");
  for (let i=1; i<tide.minutes.length; i++) {
    await dialog.getByRole("slider").press("ArrowRight");
    assert.equal(await dialog.locator("time").getAttribute("datetime"),marks[i].stamp);
  }
  const plot = await dialog.locator("svg").boundingBox();
  await page.mouse.move(plot.x + plot.width/2,plot.y + plot.height/2);
  await page.mouse.down();
  await page.mouse.move(plot.x - 15, plot.y - 10);
  assert.equal(await dialog.locator("time").getAttribute("datetime"),first.stamp, "A drag beyond the plot lands on the first reading");
  await page.mouse.move(plot.x + plot.width + 15, plot.y - 10);
  assert.equal(await dialog.locator("time").getAttribute("datetime"),last.stamp, "Dragging back beyond the right edge reaches the final reading");
  await page.mouse.up();
  await dialog.getByRole("button",{name:"Close chart"}).click();
  assert.equal(await dialog.count(),0);
  // Delay fine-resolution samples. The hourly line must allow scrubbing and
  // keep the same time and focus when the fine-resolution data replaces it.
  await page.evaluate(()=>{
    const entries = rows(Array.from({length:145},(_,i)=>i/10));
    currentFloodLayer._floodmapperFrame = {dataMode:"forecast",series:entries,entry:entries[13]};
    const wait = new Promise(resolve=>{window.finishDetail=resolve;});
    floodDepthProvider.pointDepth = async (point,entry)=>{
      const i=entries.indexOf(entry);
      if (i===8) await new Promise(resolve=>setTimeout(resolve,180));
      if (i!==13 && i%4!==0) await wait;
      if (i===9) throw Error("grid missing");
      return entry.depth;
    };
  });
  await open();
  await dialog.locator('[data-status="hourly"]').waitFor();
  assert.equal(await dialog.locator("strong").textContent(),"1.30 ft");
  const range=dialog.getByRole("slider");
  await range.focus();
  await range.press("End");
  await range.press("ArrowLeft");
  const stamp=await dialog.locator("time").getAttribute("datetime");
  await page.evaluate(()=>finishDetail());
  await dialog.locator('[data-status="ready"]').waitFor();
  assert.equal(await range.getAttribute("max"),"144");
  assert.equal(await dialog.locator("time").getAttribute("datetime"),stamp);
  assert.equal(await range.evaluate(el=>el===document.activeElement),true);
  assert.match(await dialog.getByRole("status").textContent(), /Gaps indicate unavailable/);
  await range.press("Home");
  assert.equal(await dialog.locator("strong").textContent(),"0.00 ft");
  for(let n=0;n<9;n++)await range.press("ArrowRight");
  assert.equal(await dialog.locator("strong").textContent(),"Unavailable");
  await close();
  assert.equal(await page.evaluate(()=>window.forecastRequests),0);
  assert.deepEqual(errors,[]);
  console.log("Passed point chart scenarios, irregular time spacing, original readings, smooth bounded rises and falls, dry and wet plateaus, gaps, and popup controls.");
} finally {
  await browser.close();
}
