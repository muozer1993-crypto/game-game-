import { test, assert } from './runner.js';
import { APP_VERSION } from '../js/version.js';

test('sürüm: js/version.js ile sw.js aynı sürümü taşır', async () => {
  assert.ok(/^v\d+$/.test(APP_VERSION));
  if (typeof process === 'undefined' || !process.versions || !process.versions.node) return; // browser: nothing to read
  const fs = await import('node:fs');
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const m = sw.match(/const VERSION = '([^']+)'/);
  assert.equal(m && m[1], APP_VERSION, 'bump both on every deploy');
});

test('çevrimdışı: uygulamanın her dosyası sw.js önbellek listesinde', async () => {
  if (typeof process === 'undefined' || !process.versions || !process.versions.node) return; // browser: nothing to read
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = new URL('..', import.meta.url).pathname;
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const shell = new Set([...sw.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]));
  const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((d) => (d.isDirectory() ? walk(`${dir}/${d.name}`) : [`${dir}/${d.name}`]));
  // a game, a word list or a picture missing from the list loads online but not offline
  // (the tests too: the "Testler" page from the menu runs offline)
  const files = ['js', 'games', 'css', 'img', 'icons', 'data', 'vendor', 'tests'].filter((d) => fs.existsSync(path.join(root, d)))
    .flatMap(walk).filter((f) => !/(LICENSE|README)[^/]*$/i.test(f));
  const missing = files.filter((f) => !shell.has(f));
  assert.equal(missing.join(', '), '', 'add these to SHELL in sw.js');
  for (const f of shell) if (f) assert.ok(fs.existsSync(path.join(root, f)), `sw.js lists a missing file: ${f}`);
});

test('tema: "sistem karanlık" kuralları yalnızca karanlık medya sorgusunun içinde', async () => {
  if (typeof process === 'undefined' || !process.versions || !process.versions.node) return; // browser: nothing to read
  const fs = await import('node:fs');
  // :root:not([data-theme="light"]) also matches a light phone on the default "Sistem" theme, so a rule
  // with it outside @media (prefers-color-scheme: dark) paints dark colours in light mode
  const css = fs.readFileSync(new URL('../css/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const stack = []; let start = 0; const leaks = [];
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') {
      const head = css.slice(start, i).trim();
      if (head.includes(':root:not([data-theme="light"])') && !stack.some((h) => /prefers-color-scheme:\s*dark/.test(h))) leaks.push(head.slice(0, 80));
      stack.push(head); start = i + 1;
    } else if (css[i] === '}') { stack.pop(); start = i + 1; } else if (css[i] === ';' && !stack.length) start = i + 1;
  }
  assert.deepEqual(leaks, []);
});

// sw.js run against small stand-ins for the worker's globals: what an install leaves behind.
async function installSw({ failPath = null, sameVersion = false } = {}) {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  // the previous version's cache, or (sw.js edited without a VERSION bump) the active worker's cache of the same name
  const oldName = sameVersion ? `oyun-gecesi-${src.match(/const VERSION = '([^']+)'/)[1]}` : 'oyun-gecesi-v1';
  const stores = new Map([[oldName, new Map([['./index.html', 'old']])]]);
  const cacheOf = (m) => ({ put: async (k, v) => { m.set(String(k), v); }, match: async (k) => m.get(String(k)), keys: async () => [...m.keys()] });
  const caches = {
    open: async (name) => { if (!stores.has(name)) stores.set(name, new Map()); return cacheOf(stores.get(name)); },
    delete: async (name) => stores.delete(name),
    has: async (name) => stores.has(name),
    keys: async () => [...stores.keys()],
  };
  const handlers = {}; const fetched = []; let skipped = false;
  const self = { addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting: async () => { skipped = true; }, clients: { claim: async () => {} } };
  class Request { constructor(url, init = {}) { this.url = url; this.cache = init.cache; } }
  const fetch = async (req) => {
    fetched.push([req.url, req.cache]);
    const ok = !failPath || req.url.split('?')[0] !== failPath;
    return { ok, status: ok ? 200 : 503, body: req.url };
  };
  const sw = new Function('self', 'caches', 'fetch', 'Request', 'location', `${src}\nreturn { SHELL, VERSION, CACHE };`)(self, caches, fetch, Request, { origin: 'https://example.test' });
  let pending = null;
  handlers.install({ waitUntil: (p) => { pending = p; } });
  const outcome = await pending.then(() => 'ok', (err) => `failed: ${err.message}`);
  return { ...sw, outcome, skipped, stores, fetched, oldName };
}

test('çevrimdışı: yeni sürüm her dosyasını indirince kurulur (CDN kopyası değil: ?v=, adres sorgusuz saklanır)', async () => {
  if (typeof process === 'undefined' || !process.versions || !process.versions.node) return; // browser: nothing to read
  const r = await installSw();
  assert.equal(r.outcome, 'ok');
  assert.ok(r.skipped, 'the new version takes over');
  assert.equal(r.fetched.length, r.SHELL.length);
  for (const [url, mode] of r.fetched) {
    assert.ok(url.endsWith(`?v=${r.VERSION}`), url);
    assert.equal(mode, 'reload', 'past the browser cache');
  }
  assert.deepEqual([...r.stores.get(r.CACHE).keys()], r.SHELL, 'stored under the plain URLs the app asks for');
});

test('çevrimdışı: bir dosya inmezse kurulum başarısız olur, eski sürüm ve önbelleği kalır', async () => {
  if (typeof process === 'undefined' || !process.versions || !process.versions.node) return; // browser: nothing to read
  const r = await installSw({ failPath: './data/words-tr.txt' });
  assert.ok(r.outcome.startsWith('failed'), r.outcome);
  assert.ok(r.outcome.includes('words-tr.txt'), 'the error names the file');
  assert.ok(!r.skipped, 'the old worker stays in charge');
  assert.ok(!r.stores.has(r.CACHE), 'the half-filled cache is dropped (the next load tries again)');
  assert.equal(r.stores.get('oyun-gecesi-v1').get('./index.html'), 'old', 'the old cache is untouched');
  // sw.js edited without a VERSION bump: the cache of that name is the active worker's, it is not dropped
  const same = await installSw({ failPath: './data/words-tr.txt', sameVersion: true });
  assert.ok(same.outcome.startsWith('failed') && !same.skipped);
  assert.equal(same.oldName, same.CACHE);
  assert.ok(same.stores.has(same.CACHE) && same.stores.get(same.CACHE).has('./index.html'), 'the active cache stays');
});
