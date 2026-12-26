import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Read the same application and scripts even from a renamed ZIP checkout.
// Forecast data, imagery and public geocoders keep their ordinary URLs.
export function localSite(root) {
  const config = fs.readFileSync(path.join(root, 'assets/fleet/site.js'), 'utf8');
  const town = config.match(/"name"\s*:\s*"([^"]+)"/)?.[1];
  const municipalities = {
    'avalon': ['Avalon-Borough-floodmapper', '3100 Dune Drive'],
    'cape-may': ['Cape-May-floodmapper', '643 Washington Street'],
    'highlands': ['Highlands-Borough-floodmapper', '42 Shore Drive']
  };
  assert.ok(Object.hasOwn(municipalities, town), `Unknown municipality: ${town}`);
  const [repo, address] = municipalities[town];
  const url = `https://hondrospj.github.io/${repo}/`;
  return {repo, address, url, root};
}

export async function routeLocalAssets(page, root, origin) {
  const directory = path.resolve(root instanceof URL ? fileURLToPath(root) : root);
  const prefix = new URL(origin).pathname;
  await page.route(`${origin}assets/**`, route => {
    const relative = decodeURIComponent(new URL(route.request().url()).pathname.slice(prefix.length));
    const file = path.resolve(directory, relative);
    if (file.startsWith(path.join(directory, 'assets') + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return route.fulfill({path: file});
    }
    return route.continue();
  });
}

export async function loadMapper(page, {root, url}) {
  await page.route(url, route => route.fulfill({path: path.join(root, 'index.html'), contentType: 'text/html'}));
  await routeLocalAssets(page, root, url);
  await page.route('https://api.weather.gov/alerts/**', route => route.fulfill({json: {features: []}}));
  await page.goto(url, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() =>
    document.body.dataset.unifiedUiReady && document.getElementById('nwwMobileLegendToggle') &&
    typeof currentSeriesHours !== 'undefined' && currentSeriesHours.length && floodFrameState === 'ready' &&
    !document.body.classList.contains('nw-app-loading'), null, {timeout: 90000});
  await page.evaluate(async () => { await document.fonts.ready; });
}

export async function drawerSection(page, name) {
  if (!await page.locator('body').evaluate(body => body.classList.contains('mobile-controls-open'))) {
    await page.locator('#mobileControlsToggle').click();
  }
  const tab = page.locator(`#nwwMobileControlHeader [role=tab][data-group="${name}"]`);
  await tab.click();
  assert.equal(await tab.getAttribute('aria-selected'), 'true', `Selected drawer tab ${name}`);
  assert.equal(await page.locator('#leftPanel').getAttribute('data-nww-section'), name);
}
