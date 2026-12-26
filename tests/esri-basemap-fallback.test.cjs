const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const runtimePath = html.match(/src="(\.\/assets\/fleet\/runtime\.js)\?/)[1];
const runtime = fs.readFileSync(path.join(root, runtimePath), 'utf8');

function functionSource(name) {
  const start = runtime.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  return runtime.slice(start, runtime.indexOf('\n    }', start) + 6);
}

test('vector basemap, buildings and road labels require both Esri libraries', () => {
  for (const core of [true, false]) for (const vector of [true, false]) {
    const L = {esri: {}};
    if (core) L.esri.request = () => {};
    if (vector) L.esri.Vector = {vectorTileLayer() {
      assert.ok(core, 'Partial extension must never start a vector request');
      return {};
    }};
    const sandbox = vm.createContext({guardedEsriClients:new WeakSet(),vectorRendererUnavailable:false,window: {L, ShorelyRoadLabels: {createLayer() {}}}, L,
      ESRI_API_KEY: '', ESRI_OSM_VECTOR_TILE_URL: 'tiles', styleEsriBuildingBasemap() {}, styleEsriBuildingForeground() {}});
    for (const name of ['hasEsriVectorSupport', 'guardVectorRenderer', 'makeEsriBuildingBasemapLayer', 'makeEsriBuildingForegroundLayer', 'hasRoadLabelRenderer']) {
      vm.runInContext(functionSource(name), sandbox);
    }
    const available = core && vector;
    assert.equal(Boolean(sandbox.makeEsriBuildingBasemapLayer()), available);
    assert.equal(Boolean(sandbox.makeEsriBuildingForegroundLayer()), available);
    assert.equal(sandbox.hasRoadLabelRenderer(), available);
  }
});

test('invalid style metadata never reaches the vector renderer, unrelated requests pass through',()=>{
  const esri={Vector:{vectorTileLayer(){}},request(url,params,callback){callback(null,params.value);}};
  const context = vm.createContext({guardedEsriClients:new WeakSet(),vectorRendererUnavailable:false,
    window:{L:{esri}},setTimeout,clearTimeout,ESRI_OSM_VECTOR_TILE_URL:'https://test.invalid/VectorTileServer'});
  vm.runInContext(functionSource('hasEsriVectorSupport'),context);
  assert.ok(context.hasEsriVectorSupport());
  const once=esri.request;
  assert.ok(context.hasEsriVectorSupport());
  assert.equal(esri.request,once);
  for(const [path,value,accepted] of [
    ['',{},false],['',{defaultStyles:'styles'},false],
    ['',{defaultStyles:'styles',tiles:['/t'],tileInfo:{spatialReference:{wkid:3857}}},true],
    ['/resources/styles/root.json',{sources:{}},false],
    ['/resources/styles/root.json',{layers:[{}],sources:{esri:{url:'t'}}},true],
    ['/unrelated',{value:0},true]
  ]) {
    let calls=0;
    esri.request(context.ESRI_OSM_VECTOR_TILE_URL+path,{value},(err,result)=>{
      calls++;
      assert.equal(!err,accepted);
      if (accepted) assert.equal(result,value);
    });
    assert.equal(calls,1);
  }
});

test('GL creation failures remove orphaned listeners and disable only the affected renderer',()=>{
  for (const primary of [false,true]) {
    let removed=0,failed=0;
    const target={hasLayer:()=>true,removeLayer(inner){removed++;inner.onRemove();}};
    const layer={_map:target,_maplibreGL:{},_asyncAdd(){throw Error("No graphics context");},
      fire(name){assert.equal(name,"error");failed++;}};
    const context=vm.createContext({vectorRendererUnavailable:false,basemapColorLayer:primary?layer:{}});
    vm.runInContext(functionSource('guardVectorRenderer'),context);
    context.guardVectorRenderer(layer)._asyncAdd();
    assert.equal(removed,1);
    assert.equal(failed,1);
    assert.equal(context.vectorRendererUnavailable,primary);
  }
});
