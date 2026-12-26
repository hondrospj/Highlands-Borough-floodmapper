// Read the application scripts from the same paths as the browser, with integrity checks.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';

export async function loadMapperTestSource(indexUrl = new URL('../index.html', import.meta.url)) {
  const entry = process.env.MAPPER_TEST_INDEX || indexUrl;
  const pageUrl = entry instanceof URL ? entry : pathToFileURL(entry);
  const html = await readFile(pageUrl,'utf8');
  const scripts = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = Object.fromEntries([...match[1].matchAll(/([\w-]+)\s*=\s*(["'])(.*?)\2/g)].map(m => [m[1].toLowerCase(),m[3]]));
    let code = match[2], filename = 'index.html:' + (attrs.id || scripts.length + 1);
    if (/^application\/(?:ld\+)?json$|^importmap$/i.test(attrs.type || '')) {
      JSON.parse(code);
      continue;
    }
    if (attrs.src) {
      if (!/^(?:\.\/)?assets\//.test(attrs.src)) continue;
      assert(!attrs.src.includes('..'));
      const url = new URL(attrs.src, pageUrl);
      url.search = '';
      filename = attrs.src.split('?')[0];
      if (/\/vendor\//.test(filename)) continue;
      const bytes = await readFile(url);
      if (attrs.integrity || filename.startsWith('./assets/fleet/')) {
        const sri = 'sha256-' + createHash('sha256').update(bytes).digest('base64');
        assert.equal(sri,attrs.integrity,'Unexpected bytes: ' + filename);
      }
      code = bytes.toString('utf8');
    }
    if (!code.trim()) continue;
    if (attrs.type === 'module') {
      const check = spawnSync(process.execPath,['--input-type=module','--check'],{input:code, encoding:'utf8'});
      assert.equal(check.status,0,filename + ' ' + check.stderr);
    } else new vm.Script(code,{filename});
    scripts.push({filename, code});
  }
  assert.equal(scripts.filter(s=>s.filename === './assets/fleet/runtime.js').length,1,'Expected exactly one fleet runtime');
  const rawRuntime = scripts.find(s=>s.filename === './assets/fleet/runtime.js').code;
  const config = scripts.find(s=>s.filename === './assets/fleet/site.js');
  const {name} = vm.runInNewContext(config.code + '\nwindow.floodMapperSite;', {window:{}});
  assert.ok(name);
  // Run the shipped station selector to isolate the same implementation the page uses.
  // This also lets the small function fixtures execute without the browser's other globals.
  const runtime = rawRuntime.replace(/^    var (\w+) =\n      \(MAPPER_SITE\.name === [\s\S]*?^    \};/gm, (statement, key) => {
    const selected = vm.runInNewContext(statement + '\n' + key, {MAPPER_SITE:{name}});
    assert.equal(typeof selected,'function',key);
    const implementation = Function.prototype.toString.call(selected);
    // Ranked selections share state with each town's public priority wrapper.
    // Only the extracted function fixture needs an explicit local binding.
    if (key === 'loadTopTideEvent') {
      assert.match(implementation,/^async function \(/);
      return '    ' + implementation.replace('async function (','async function loadTopTideEvent(');
    }
    assert.equal(selected.name,key);
    return '    ' + implementation;
  });
  assert.doesNotMatch(runtime,/^    var \w+ =\n      \(MAPPER_SITE\.name === /m);
  return {html, scripts, runtime, rawRuntime, source: html + '\n' +
    scripts.map(script=>script.code === rawRuntime ? runtime : script.code).join('\n')};
}
