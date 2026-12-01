import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const read = path => fs.readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const readData = async file => JSON.parse(await read(`assets/highlands-data/${file}`));
const html = await read('index.html');
const embedded = html.match(/id="shorelysafe-verified-first-floors">([^<]+)<\/script>/)[1];
const hook = html.match(/id="shorelysafe-verified-first-floor-popup">([\s\S]*?)<\/script>/)[1];
const catalog = await readData('certified-first-floors.json');
const projections = await readData('flood-projections.json');
const structures = await readData('structures.geojson');
const parcels = await readData('parcels.geojson');
const runtime = await read('assets/mapper-ui/patches/raster-note/runtime-b254b05a9cd490cf.js');
const style = runtime.match(/function getNsiStructureImpactStyle\([^]*?(?=\n    function formatNsiImpactStatus)/)[0];
assert.deepEqual(JSON.parse(embedded), catalog);
assert.doesNotMatch(html, /highlandsCertificateInventoryLink/);

const datasets = new Map([['structures', structures], ['parcels', parcels]]);
const historyPane = async () => {};
const elements = { 'shorelysafe-verified-first-floors': { textContent: embedded } };
let rendered;
const context = vm.createContext({
  document: { getElementById: id => elements[id] },
  fetchJson: async url => datasets.get(url),
  NSI_STRUCTURES_URL: 'structures',
  PARCELS_URL: 'parcels',
  getNsiFirstOccupiedFloorNavd88: p => p?.modeledFirstFloorNavd88Ft ?? null,
  findProjectionElevationIndex: p => p.properties.modelElevationIndex,
  renderFloodHistoryProjection: (feature, data) => {
    rendered = { feature, index: context.findProjectionElevationIndex(feature, data) };
  },
  openFloodHistoryPane: historyPane,
  buildNsiStructurePopup: feature => '<summary aria-label="About the first-floor estimate">?</summary>' +
    '<p>This compares the selected water level with the estimated occupied floor.</p>' +
    '<span class="house-alert-kicker">Estimated First-Floor Flooding</span>' +
    '<span>Occupied First-Floor Elevation</span>' +
    `<strong>${context.getNsiFirstOccupiedFloorNavd88(feature.properties)} ft NAVD88</strong>` +
    '<div class="house-alert-note">Estimate</div>',
});
vm.runInContext(`${style}\n${hook}`, context);
await context.fetchJson('structures');
await context.fetchJson('parcels');

for (const [footprint, certificate] of Object.entries(catalog.buildings)) {
  const structure = structures.features.filter(f => f.properties.footprintId === footprint);
  const parcel = parcels.features.filter(f => f.properties.footprintId === footprint && f.properties.parcelId === certificate.parcelId);
  assert.equal(structure.length, 1);
  assert.equal(parcel.length, 1);
  assert.deepEqual(structure[0].geometry.coordinates, certificate.structurePoint);
  assert.equal(parcel[0].properties.nsi2026FootprintId, footprint);
  for (const feature of [structure[0], parcel[0]]) {
    assert.equal(context.getNsiFirstOccupiedFloorNavd88(feature.properties), certificate.firstFloorNavd88Ft);
  }
}

const bayId = '34025_103292';
const structure = structures.features.find(f => f.properties.footprintId === bayId);
const parcel = parcels.features.find(f => f.properties.footprintId === bayId);
assert.equal(context.getNsiStructureImpactStyle(structure.properties, 15).fillColor, '#fbbf24');
assert.equal(context.getNsiStructureImpactStyle(structure.properties, 16).fillColor, '#fb7185');
const originalPopup = context.buildNsiStructurePopup(structure);
assert.match(originalPopup, /Verified First Floor Elevation/);
assert.match(originalPopup, /Estimated First-Floor Flooding/);
assert.match(originalPopup, /class="house-alert-note">Estimate/);
assert.doesNotMatch(originalPopup, /<a\s/);
const previouslyCertified = structures.features.find(f => f.properties.footprintId === '34025_103288');
const sharedCertifiedPopup = context.buildNsiStructurePopup(previouslyCertified);
assert.match(sharedCertifiedPopup, /Certified First-Floor Elevation/);
assert.match(sharedCertifiedPopup, /certified first-floor elevation/);
assert.match(sharedCertifiedPopup, /class="house-alert-note">Elevation certificate/);
assert.doesNotMatch(sharedCertifiedPopup, /<a\s/);
assert.equal(context.openFloodHistoryPane, historyPane);
context.renderFloodHistoryProjection(parcel, projections);
assert.equal(projections.elevationGridFtNavd88[rendered.index], 15.3);
assert.equal(rendered.feature.properties.nsi2026HistoricFirstFloorExceedanceCount, 0);

// A newer archive cannot reuse the old exact count for an off-grid elevation.
const north = parcels.features.find(f => f.properties.footprintId === '34025_159294');
context.renderFloodHistoryProjection(north, { ...projections, generatedUtc: 'new archive' });
assert.equal(rendered.feature.properties.nsi2026HistoricFirstFloorExceedanceCount, undefined);
assert.equal(projections.elevationGridFtNavd88[rendered.index], 14.6);

// Another structure point or parcel cannot inherit a certificate by footprint alone.
const wrongPoint = structuredClone(structure);
wrongPoint.geometry.coordinates[0] += 0.01;
const wrongParcel = structuredClone(parcel);
wrongParcel.properties.parcelId = 'different parcel';
datasets.set('structures', { features: [wrongPoint] });
datasets.set('parcels', { features: [wrongParcel] });
await context.fetchJson('structures');
await context.fetchJson('parcels');
assert.equal(context.getNsiFirstOccupiedFloorNavd88(wrongPoint.properties), wrongPoint.properties.modeledFirstFloorNavd88Ft);
assert.equal(context.getNsiFirstOccupiedFloorNavd88(wrongParcel.properties), wrongParcel.properties.modeledFirstFloorNavd88Ft);
assert.match(context.buildNsiStructurePopup(wrongPoint), /Estimate/);
console.log(`Verified certificates drive popups, structural impacts and projection thresholds for ${Object.keys(catalog.buildings).length} structures.`);
