/* Road Impacts uses each mapper's own committed flood image and depth sampler. */
function installRoadImpacts(config) {
 'use strict';
 if(window.SHORELYSAFE_ROAD_IMPACTS)return;
 const toggle=document.getElementById('roadImpactsToggle');if(!toggle)return;
 const EMPTY={type:'FeatureCollection',features:[]},MIN_DEPTH_FT=.5;
 let enabled=false,revision=0,version=0,roadsPromise=null,roads=null,data=EMPTY,leafletLayer=null,glInstance=null,glVersion=-1;
 const status=message=>{const e=document.getElementById('roadImpactsStatus');if(e)e.textContent=message;};
 function densify(coordinates){
  const output=[coordinates[0]];
  for(let i=1;i<coordinates.length;i++){
   const a=coordinates[i-1],b=coordinates[i],meters=Math.hypot((b[0]-a[0])*Math.cos((a[1]+b[1])*Math.PI/360),b[1]-a[1])*111320,steps=Math.max(1,Math.ceil(meters/5));
   for(let j=1;j<steps;j++){const t=j/steps;output.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}
   output.push(b);
  }
  return output;
 }
 // Split the centerline at the edges of the actual hydraulic cells. A five-metre
 // midpoint can jump across several street cells at the edge of a shallow pool.
 function splitAtRasterCells(coordinates, size) {
  const output = [coordinates[0]];
  const project = ([lng,lat]) => latLngToWorldFileUv(lat,lng);
  let start = project(coordinates[0]);
  for (let i = 1; i < coordinates.length; i++) {
   const a = coordinates[i-1], b = coordinates[i], end = project(b);
   if (!start || !end) return densify(coordinates);
   const crossings = [];
   function cross(from, to) {
    const high = Math.max(from,to);
    for (let edge = Math.floor(Math.min(from,to)) + 1; edge < high; edge++) {
     crossings.push((edge-from)/(to-from));
    }
   }
   cross(start.u*size.width,end.u*size.width);
   cross(start.v*size.height,end.v*size.height);
   crossings.sort((x,y) => x-y);
   const mercator = L.CRS.EPSG3857;
   const pa = mercator.project(L.latLng(a[1],a[0])), pb = mercator.project(L.latLng(b[1],b[0]));
   let last = 0;
   for (const t of crossings) {
    if (t-last < 1e-9 || 1-t < 1e-9) continue;
    const ll = mercator.unproject(L.point(pa.x+(pb.x-pa.x)*t,pa.y+(pb.y-pa.y)*t));
    output.push([ll.lng,ll.lat]);
    last = t;
   }
   output.push(b);
   start = end;
  }
  return output;
 }
 async function loadRoads(){
  if(roads)return roads;
  if(!roadsPromise)roadsPromise=fetchJson(new URL(config.assets?.roadImpactsPath || './assets/road-impacts-data.geojson',APP_BASE).href,{cache:'force-cache',timeoutMs:20000}).then(payload=>{
   if(!payload.features?.length)throw Error('Road geometry is empty.');
   const size = typeof getConfiguredWorldFileCornersLatLng === 'function' &&
     getConfiguredWorldFileCornersLatLng() && getWorldFileRasterSize();
   roads=payload.features.flatMap(feature=>{
    const geometry=feature.geometry;
    const lines=geometry?.type==='LineString'?[geometry.coordinates]:geometry?.type==='MultiLineString'?geometry.coordinates:[];
    return lines.filter(line=>line.length>1).map(line=>({
     properties:feature.properties, vertices:new Set(line),
     coordinates:size?splitAtRasterCells(line,size):densify(line)
    }));
   });
   return roads;
  }).catch(error=>{roadsPromise=null;throw error;});
  return roadsPromise;
 }
 // Only the wet/dry classification is needed here. A bit per cell keeps
 // the road overlay and exported road geometry on the same small mask.
 function roadFloodMask(image,uncertainty){
  const width=image.naturalWidth,height=image.naturalHeight;
  const bits=new Uint8Array(Math.ceil(width*height/8));
  readFloodBands(image,width,height,(pixels,y)=>{
   for(let i=0,cell=y*width;i<pixels.length;i+=4,cell++){
    if(pixels[i+3]&&isWetRasterPixel(pixels,i,uncertainty))bits[cell>>>3]|=1<<(cell&7);
   }
  });
  return {width,height,wet:cell=>Boolean(bits[cell>>>3]&(1<<(cell&7)))};
 }
 function rasterPixel(coordinate,bounds,width,height){return{x:Math.floor((coordinate[0]-bounds.getWest())/(bounds.getEast()-bounds.getWest())*width),y:Math.floor((bounds.getNorth()-coordinate[1])/(bounds.getNorth()-bounds.getSouth())*height)};}
 function visibleSampler(image,layer){
  const uncertainty=typeof getUncertaintyRasterColor==='function'?getUncertaintyRasterColor():undefined;
  const raster=roadFloodMask(image,uncertainty),bounds=layer.getBounds?.()||floodLatLngBounds;
  return coordinate=>{
   const point=layer._worldFileAffine?latLngToWorldFilePixel(coordinate[1],coordinate[0],raster.width,raster.height):rasterPixel(coordinate,bounds,raster.width,raster.height);
   if(!point||point.x<0||point.y<0||point.x>=raster.width||point.y>=raster.height)return false;
   return raster.wet(point.y*raster.width+point.x);
  };
 }
 function segmentCenter(a,b){return [(a[0]+b[0])/2,(a[1]+b[1])/2];}

 async function retainedRoadDepthSampler(entry, lines, visible, current) {
  const grid = await getDepthQueryGrid();
  if (!grid) throw Error('The street depth grid could not load.');
  const cells = new Map();
  function cellIndex(coordinate) {
   const point = latLngToDepthQueryPixel(coordinate[1], coordinate[0], grid.width, grid.height);
   return point ? point.y * grid.width + point.x : -1;
  }
  for (const {coordinates} of lines) {
   for (let i = 1; i < coordinates.length; i++) {
    const center = segmentCenter(coordinates[i-1], coordinates[i]);
    if (!visible(center)) continue;
    const index = cellIndex(center);
    if (index >= 0 && !cells.has(index)) cells.set(index, new Map());
   }
  }
  // Read the crest footprints once per frame. Road samples need only one bit of
  // evidence per crest and cell, even when several road segments fall in a cell.
  for (const crest of entry.streetRetention) {
   if (!current() || !cells.size) break;
   const image = await loadStreetCrestImage(crest);
   if (image.naturalWidth !== grid.width || image.naturalHeight !== grid.height) {
    throw Error('Street and flood crest grids do not align.');
   }
   const mask = roadFloodMask(image);
   for (const [index, masks] of cells) masks.set(crest.key, mask.wet(index));
  }
  const depths = new Map();
  return async coordinate => {
   const index = cellIndex(coordinate);
   if (!cells.has(index)) return false;
   if (!depths.has(index)) {
    const sample = await sampleDepthModel(coordinate[1], coordinate[0], true);
    const depth = sample && getPointDepthForHydraulicEntry(
     {...sample, streetCrestMasks:cells.get(index)}, entry, {flooded:true}
    );
    depths.set(index, Number.isFinite(depth) && depth >= MIN_DEPTH_FT - 1e-9);
   }
   return depths.get(index);
  };
 }
 async function depthSampler(entry,stage,phase,layer,lines,visible,current){
  // Use the query matrix for this particular frame, even when the live
  // selection is a different hour, scenario, overlay or model run.
  if(entry?.streetRetention?.length && layer._worldFileAffine && typeof loadStreetCrestImage==="function"){
   return retainedRoadDepthSampler(entry, lines, visible, current);
  }
  const provider=window.floodDepthProvider;
  if(!provider?.cellDepthReader)throw Error("The road depth grid could not load.");
  const valueAt=await provider.cellDepthReader({entry,stage,phase});
  return ([lng,lat])=>{
   const point=latLngToWorldFilePixel(lat,lng,provider.width,provider.height);
   if(!point)return false;
   const value=valueAt(point.y*provider.width+point.x);
   const depth=typeof value==="number"?value:value?.model;
   return Number.isFinite(depth)&&depth>=MIN_DEPTH_FT;
  };
 }
 function restoreRoadStyle(){glVersion=-1;requestAnimationFrame(syncLayers);}
 function syncLayers(){
  const gl=window.NORTH_WILDWOOD_3D?.getMap?.(),useGl=!!gl&&document.body.classList.contains('map-3d-ready'),showLeaflet=!!map&&enabled&&!useGl&&data.features.length>0;
  if(map&&leafletLayer&&!showLeaflet&&map.hasLayer(leafletLayer))map.removeLayer(leafletLayer);
  if(showLeaflet){
   if(!map.getPane('roadImpactsPane')){map.createPane('roadImpactsPane');map.getPane('roadImpactsPane').style.zIndex='705';map.getPane('roadImpactsPane').style.pointerEvents='none';}
   if(!leafletLayer)leafletLayer=L.geoJSON(data,{pane:'roadImpactsPane',interactive:false,renderer:L.canvas({pane:'roadImpactsPane',padding:.5}),style:{color:'#ef4444',weight:4,opacity:1,lineCap:'round',lineJoin:'round'}});
   if(!map.hasLayer(leafletLayer))leafletLayer.addTo(map);
  }
  if(!useGl)return;
  if(glInstance!==gl){
   glInstance?.off('style.load',restoreRoadStyle);
   glInstance=gl;glVersion=-1;
   gl.on('style.load',restoreRoadStyle);
  }
  if(!gl.getSource('nw-road-impacts-source')){
   if(!enabled)return;
   // A ready map can still be downloading terrain or imagery. Its existing
   // style accepts a road layer without waiting for every unrelated tile.
   if(!gl.getLayer('nw-satellite')&&!gl.isStyleLoaded())return;
   gl.addSource('nw-road-impacts-source',{type:'geojson',data});const before=gl.getLayer('nw-boundary-mask')?'nw-boundary-mask':undefined;
   for(const[id,color,width]of[['nw-road-impacts-halo','#ffffff',6],['nw-road-impacts','#ef4444',4]])gl.addLayer({id,type:'line',source:'nw-road-impacts-source',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':color,'line-width':['interpolate',['linear'],['zoom'],11,width/3,16,width,20,width+3]}},before);
  }
  if(glVersion!==version){gl.getSource('nw-road-impacts-source').setData(data);glVersion=version;}
  for(const id of['nw-road-impacts','nw-road-impacts-halo'])if(gl.getLayoutProperty(id,'visibility')!==(enabled?'visible':'none'))gl.setLayoutProperty(id,'visibility',enabled?'visible':'none');
 }
 function publish(collection){data=collection;version++;if(leafletLayer){leafletLayer.clearLayers();leafletLayer.addData(data);}document.body.dataset.roadImpactsSections=String(data.features.length);syncLayers();}
  // Both renderers use the same committed image, threshold and town-specific
  // depth model. Only the interactive renderer publishes to the live map.
  async function computeRoadSections(entry, stage, phase, image, layer, current) {
    const lines = await loadRoads();
    if (!current()) return null;
    const visible = visibleSampler(image, layer);
    const deep = await depthSampler(entry, stage, phase, layer, lines, visible, current);
    if (!current()) return null;
    const features = [];
    let checkpoint = performance.now();
    for (const road of lines) {
      if (performance.now() - checkpoint >= 16) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (!current()) return null;
        checkpoint = performance.now();
      }
      let run = [];
      const finish = () => {
        if (run.length > 1) features.push({
          type: "Feature", properties: road.properties,
          geometry: { type: "LineString", coordinates: run }
        });
        run = [];
      };
      for (let i = 1; i < road.coordinates.length; i++) {
        const a = road.coordinates[i - 1], b = road.coordinates[i];
        const midpoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const pixel = visible(midpoint);
        const result = pixel && deep(midpoint, pixel);
        if (!result || (result !== true && !await result)) {
          finish();
          continue;
        }
        if (!run.length) run.push(a, b);
        else if (!road.vertices || road.vertices.has(a)) run.push(b);
        else run[run.length - 1] = b;
      }
      finish();
    }
    return current() ? { type: "FeatureCollection", features } : null;
  }

  async function getExportData(item, image, layer) {
    const current = () => { throwIfExportCancelled(); return true; };
    const stage = getStageValue(item.entry);
    if (!Number.isFinite(stage) || !image?.complete || !image.naturalWidth || !layer) {
      throw new Error("The road depth image is unavailable for the selected time.");
    }
    const phase = getHydraulicPhaseForEntry(item.entry, item.index, item.series);
    return computeRoadSections(item.entry, stage, phase, image, layer, current);
  }

 async function refresh(){
  if(!enabled)return;const request=++revision,token=lastRenderToken,layer=currentFloodLayer,image=layer?.getElement?.(),frame=layer?._floodmapperFrame||layer?._highlandsFrame,entry=frame?.entry||currentSeriesHours[currentHourIndex],stage=frame?.stage??getSelectedStageNavd88(),phase=frame?.phase||getHydraulicPhaseForEntry(entry,currentHourIndex,currentSeriesHours);
  if(!image?.complete||!image.naturalWidth){publish(EMPTY);document.body.dataset.roadImpactsState='unavailable';status('No flood image is available for this time.');return;}
  const current=()=>enabled&&request===revision&&token===lastRenderToken&&layer===currentFloodLayer;
  status('Updating road impacts…');document.body.dataset.roadImpactsState='loading';publish(EMPTY);
  try{
   const result = await computeRoadSections(entry, stage, phase, image, layer, current);
   if (!result || !current()) return;
   const { features } = result;
   publish(result);
   document.body.dataset.roadImpactsState='ready';status(features.length?'Modeled road water depth ≥ 6 in':'No road sections reach 6 inches at this time.');
  }catch(error){if(!current())return;publish(EMPTY);document.body.dataset.roadImpactsState='failed';status('Road impacts could not load. Toggle off/on to retry.');console.warn('Road Impacts:',error);}
 }
 function setEnabled(value){enabled=!!value;revision++;toggle.classList.toggle('on',enabled);toggle.setAttribute('aria-checked',String(enabled));document.body.dataset.roadImpactsEnabled=String(enabled);const key=document.getElementById('roadImpactsKey');if(key)key.hidden=!enabled;if(!enabled){publish(EMPTY);document.body.dataset.roadImpactsState='disabled';}else return refresh();}
 toggle.addEventListener('click',()=>setEnabled(!enabled));toggle.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();if(!event.repeat)setEnabled(!enabled);}});
 const clear=clearFloodLayer;clearFloodLayer=function(){revision++;publish(EMPTY);return clear.apply(this,arguments);};
 const render=renderHour;
 renderHour=async function(){
  const pending=render.apply(this,arguments);
  const token=lastRenderToken;
  const result=await pending;
  if(enabled && token===lastRenderToken && floodFrameState==="ready")await refresh();
  return result;
 };
 new MutationObserver(syncLayers).observe(document.body,{attributes:true,attributeFilter:['class']});
 setEnabled(false);window.SHORELYSAFE_ROAD_IMPACTS={setEnabled,refresh,getExportData,state:()=>({enabled,sections:data.features.length,data})};
 window.NORTH_WILDWOOD_ROAD_IMPACTS=window.SHORELYSAFE_ROAD_IMPACTS;
}
// Full profiles install the adapter as part of their setup code. Embedded profiles
// have already finished setup when this file loads.
if (typeof TOWN_CONFIG !== "undefined" && TOWN_CONFIG) installRoadImpacts(TOWN_CONFIG);
