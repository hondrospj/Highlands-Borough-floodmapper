// Offline alert regression. Run with node tools/test_alert_messages.mjs.
// MAPPER_TEST_INDEX may point to an assembled mapper in a separate folder.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';

const index = process.env.MAPPER_TEST_INDEX
  ? pathToFileURL(process.env.MAPPER_TEST_INDEX) : new URL('../index.html', import.meta.url);
const runtime = readFileSync(new URL('assets/fleet/runtime.js', index), 'utf8');
function section(start, end) {
  const i = runtime.indexOf(start), j = runtime.indexOf(end, i);
  assert(i >= 0 && j > i, 'Missing runtime section ' + start);
  return runtime.slice(i, j);
}

// A controlled clock runs expiry callbacks without sleeping or polling.
let now = Date.parse('2026-10-01T00:00:00Z'), serial = 0;
const stamp = ms => new Date(now + ms).toISOString();
const timers = new Map();
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
}
function schedule(fn, delay) {
  timers.set(++serial, {fn, at: now + Number(delay)});
  return serial;
}
async function advance(ms) {
  const until = now + ms;
  for (let i = 0; ; i++) {
    const [id, next] = [...timers].sort((a,b) => a[1].at - b[1].at)[0] || [];
    if (!next || next.at > until) break;
    assert(i < 20 && next.at >= now, 'Invalid alert timer or repeated immediate refresh');
    now = next.at;
    timers.delete(id);
    await next.fn();
  }
  now = until;
}

const elements = new Map();
function element(id) {
  const el = {
    id, dataset: {}, hidden: true, textContent: '',
    setAttribute(key, value) { this[key] = String(value); },
    classList: {remove() {}, toggle() {}},
    after(node) { elements.set(node.id, node); }
  };
  if (id) elements.set(id, el);
  return el;
}
const banner = element('topBanner'), title = element('bannerTitle');
const meta = element('bannerMeta'), count = element('bannerCount');
const document = {body: element('body'), createElement: () => element(), getElementById: id => elements.get(id)};
const zones = ['NJZ024', 'NJC009'];
const config = {alerts: {zoneCodes: zones}};
let feeds, point, requests = 0;
async function fetchJson(url) {
  requests++;
  if (url === ctx.NWS_POINT_URL) return point;
  const value = feeds[zones.indexOf(new URL(url).searchParams.get('zone'))];
  if (value === null) throw new Error('Simulated zone outage');
  return {features: structuredClone(value)};
}
const ctx = vm.createContext({
  TOWN_CONFIG: config, NWS_POINT_URL: '', document, fetchJson, Date: Clock,
  setTimeout: schedule, clearTimeout: id => timers.delete(id),
  // Keep the exact instant visible independently of the computer's time zone.
  formatFixedESTFromUtc: iso => iso
});
ctx.window = ctx;
vm.runInContext([
  'let nwsAlertExpiryTimer = null, nwsAlertPromise = null, lastSuccessfulNwsAlerts = null;',
  section('let floodBannerDismissed', 'async function fetchJson('),
  section('function formatLocalBannerTime(', 'function startNwsAlertRefresh(')
].join('\n'), ctx);

function feature(id, fields = {}) {
  const url = 'https://api.weather.gov/alerts/' + id;
  return {id: url, properties: {
    id, '@id': url, status: 'Actual', messageType: 'Alert', event: 'Coastal Flood Warning',
    severity: 'Severe', sent: stamp(-1000), expires: stamp(3600000), ends: stamp(7200000), ...fields
  }};
}
const ids = () => Array.from(vm.runInContext('lastSuccessfulNwsAlerts?.features || []', ctx),
  alert => alert.properties.id).sort();
let checks = 0;
async function poll(left, right, expected) {
  feeds = [left, right];
  const state = await ctx.checkNwsAlerts();
  assert.equal(state, document.body.dataset.nwsAlertState);
  assert.deepEqual(ids(), [...expected].sort(), 'Unexpected alerts after poll ' + (checks + 1));
  if (!expected.length) assert(banner.hidden, 'Empty alert set must not display an active warning');
  checks++;
  return state;
}

const warning = feature('warning');
const watch = feature('watch', {event: 'Coastal Flood Watch'});
const advisory = feature('advisory', {event: 'Coastal Flood Advisory'});
const cancel = feature('cancel', {messageType: 'Cancel', references: [{identifier: 'warning'}]});
const update = feature('update', {messageType: 'Update', references: [{'@id': warning.id}]});
assert.equal(await poll([], [], []), 'none');
await poll([watch], [watch], ['watch']);
assert(banner.hidden && !elements.get('nwsMapStatus').hidden, 'Coastal watches are passive');
await poll([watch], [advisory], ['watch', 'advisory']);
assert.equal(title.textContent, advisory.properties.event);
await poll([watch, warning], [advisory, warning], ['warning', 'watch', 'advisory']);
assert(!banner.hidden && elements.get('nwsMapStatus').hidden);
assert.equal(title.textContent, warning.properties.event);
assert.equal(count.textContent, '3 active');
assert(meta.textContent.includes('Ends ' + warning.properties.ends), meta.textContent);
assert(!meta.textContent.includes(warning.properties.expires));
ctx.clearTopBanner();
await poll([watch, warning], [advisory, warning], ['warning', 'watch', 'advisory']);
assert(banner.hidden, 'A dismissed warning must stay dismissed');
await poll([warning], [update], ['update']);
assert(!banner.hidden, 'A replacement warning must reappear');

for (const ends of [null, 'bad date']) {
  await poll([feature('bulletin', {ends})], [], ['bulletin']);
  assert(meta.textContent.includes('Message expires ' + stamp(3600000)), meta.textContent);
}
for (const status of ['Test', 'Exercise', 'Draft', 'System']) {
  await poll([feature('practice', {status})], [], []);
}
await poll([feature('other', {event: 'Winter Storm Warning'}), feature('ack', {messageType: 'Ack'})], [], []);
await poll([feature('old', {ends: stamp(-1)})], [feature('expired', {expires: stamp(-1)})], []);
await poll([warning], [cancel], []);
await poll([warning], [feature('test-cancel', {messageType: 'Cancel', status: 'Test',
  references: [{identifier: 'warning'}]})], ['warning']);
const older = feature('older', {event: 'Flash Flood Warning', sent: stamp(-2000)});
await poll([older], [warning], ['older', 'warning']);
assert.equal(title.textContent, warning.properties.event, 'Prefer the newest warning');
const legacy = {properties: {id: 'legacy', event: 'Flood Warning'}};
await poll([legacy], [], ['legacy']);
assert.equal(title.textContent, legacy.properties.event);

// A successful zone may withdraw a bulletin still cached by a failed zone.
await poll([warning], [watch], ['warning', 'watch']);
assert.equal(await poll([], null, ['watch']), 'stale');
await poll([warning], [warning], ['warning']);
assert.equal(await poll(null, [cancel], []), 'stale');
assert.equal(await poll(null, [], []), 'stale');
await poll([warning], [warning], ['warning']);
await poll([update], null, ['update']);
await poll([], null, []);
await poll([feature('undated', {ends: null, expires: null})], [], ['undated']);
await poll(null, [], []);

// Missing point metadata must not erase previously discovered zones.
config.alerts.zoneCodes = [];
ctx.NWS_POINT_URL = 'https://api.weather.gov/points/39,-74';
point = {properties: {forecastZone: '/forecast/' + zones[0], county: '/county/' + zones[1]}};
await poll([watch], [warning], ['warning', 'watch']);
point = {properties: {}};
assert.equal(await poll(null, null, ['warning', 'watch']), 'stale');
ctx.NWS_POINT_URL = '';
config.alerts.zoneCodes = zones;

// Cut messages off at whichever deadline comes first. Promote the remaining
// alert without waiting for the five-minute network refresh.
const short = feature('short', {ends: stamp(1000)});
const backup = feature('backup', {event: 'Coastal Flood Advisory', expires: stamp(2000)});
await poll([short], [backup], ['short', 'backup']);
const before = requests;
await advance(999);
assert.equal(title.textContent, short.properties.event);
await advance(1);
assert.equal(count.textContent, '1 active');
assert.equal(title.textContent, backup.properties.event);
await advance(1000);
assert.equal(document.body.dataset.nwsAlertState, 'none');
assert(banner.hidden);
assert.equal(requests, before, 'Expiry should re-render locally');
assert.equal(timers.size, 0);
await poll([feature('cached', {expires: stamp(1000)})], [], ['cached']);
assert.equal(await poll(null, null, ['cached']), 'stale');
assert.match(meta.textContent, /unavailable|last checked|last reported/i);
await advance(1000);
assert.equal(document.body.dataset.nwsAlertState, 'stale');
assert(banner.hidden);
assert(!elements.get('nwsMapStatus').hidden, 'An outage is distinct from a confirmed all-clear');
await poll([], [], []);
assert(elements.get('nwsMapStatus').hidden);

await poll([warning], [], ['warning']);
const previous = requests;
config.alerts.enabled = false;
assert.equal(await ctx.checkNwsAlerts(), 'disabled');
assert.equal(requests, previous);
assert.equal(timers.size, 0);
assert(banner.hidden && elements.get('nwsMapStatus').hidden);

console.log('Alert message checks passed for ' + checks + ' polls and both expiration deadlines.');
