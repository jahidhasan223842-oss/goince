// Village picker LIVE failure — regression test (fix/village-picker-live).
//
//   The live failure (deploy check 2026-11-29 16:33–16:40, PR #104):
//   on https://goince.com/checkout, District Chuadanga + Area Chuadanga
//   Sadar selected normally, the Village box enabled with the new
//   placeholder — but typing "Beg" / "Akun" / "A" NEVER opened a
//   suggestion list, even after fresh + hard reloads. Free-text typing
//   worked. The backend was fine live (GET /api/villages returned the
//   6 Begampur villages), and the stubbed-DOM picker tests all passed.
//
//   ROOT CAUSE (proved, not guessed):
//   lib/assets.js versioned assets ONLY from a hardcoded ASSETS list,
//   and `js/checkout.js` was NOT in it — so assetUrl('/js/checkout.js')
//   always returned '/js/checkout.js?v=1', a URL that never changes
//   when the file changes. public/sw.js serves /js/* stale-while-
//   revalidate with an EXACT-URL match, so a returning visitor's
//   browser served the cached PRE-#104 checkout.js (no VillagePicker
//   at all) on the first load after deploy and only updated the cache
//   in the background for a later load. The symptom matches that old
//   file exactly: the EJS placeholder is new (server-rendered, fresh),
//   District/Area pickers work (they were in the old file too, PR
//   #102), but no VillagePicker exists to open a list. The origin
//   itself was correct — a live fetch of /js/checkout.js?v=1 during
//   this fix returned the NEW file containing VillagePicker.
//
//   fix/checkout-merge-address-village: the Village picker is
//   RETIRED (donal's decision) — so section 5 no longer replays
//   a picker opening a list. Sections 1–4 are UNCHANGED: the
//   freshness chain they pin (content-hash ?v=, SW v5, on-demand
//   versioning) is still true and still protects every other
//   checkout.js change. Section 5 now replays the MERGED field
//   through the REAL boot path: boot the real checkout.js in a
//   stubbed DOM, pick Chuadanga → Chuadanga Sadar through the
//   real init wiring, type village text into the merged address
//   box — and NO /api/villages fetch is ever made, the text
//   validates ✓, and a district change never clears it.
//
//   This test would have caught it, and FAILS on the pre-fix code:
//   (1) assetUrl('/js/checkout.js') must carry the file's real mtime
//       version, never the constant '?v=1';
//   (2) the version must CHANGE when the file's mtime changes
//       (a deploy must produce a new URL, or the SW exact-match
//       cache serves the old file forever);
//   (3) EVERY file referenced through assetUrl() in the views must
//       get a real mtime version — no more silent '?v=1' stragglers;
//   (4) the SW cache version is bumped (v3) so activate() purges the
//       stale v2 caches holding the pre-#104 checkout.js;
//   (5) the MERGED flow replayed through the REAL boot path (see
//       above): the picker is gone, so the list-open assertions
//       are replaced by no-fetch + validates-✓ + never-cleared
//       assertions. On pre-fix code the no-fetch assertion fails
//       (the picker DID fetch /api/villages on typing).
//
// No live MySQL needed: source checks + the real lib/assets.js +
// the real lib/villages.js search + the real public/js/checkout.js
// in a stubbed DOM (vm sandbox).
//
// Run:  node scripts/test-village-picker-live-cache.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');

const { createAssetUrl, assetVersion, ASSETS } = require('../lib/assets');
const { DISTRICTS, AREAS } = require('../lib/bd-districts');
const vil = require('../lib/villages');

const checkoutJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'checkout.js'), 'utf8');
const swJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const assetsJs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'assets.js'), 'utf8');
const publicDir = path.join(__dirname, '..', 'public');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

(async () => {
  // ---------- 1. checkout.js gets a REAL mtime version, never '?v=1' ----------
  const assetUrl = createAssetUrl(publicDir);
  const checkoutUrl = assetUrl('/js/checkout.js');
  const expectedVersion = assetVersion(publicDir, 'js/checkout.js');
  check('cache-bust (1): assetUrl(/js/checkout.js) is NOT the constant ?v=1 — it carries the file content-hash version',
    checkoutUrl === '/js/checkout.js?v=' + expectedVersion && expectedVersion !== '1',
    'got ' + checkoutUrl);
  check('cache-bust (1): js/checkout.js is in the ASSETS list (the omission that caused the live failure)',
    ASSETS.includes('js/checkout.js'));

  // ---------- 2. The version CHANGES when the file changes (deploy = new URL) ----------
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-asset-'));
    try {
      const rel = 'js/checkout.js';
      fs.mkdirSync(path.join(tmp, 'js'));
      fs.writeFileSync(path.join(tmp, rel), '// v1');
      const before = createAssetUrl(tmp)('/js/checkout.js');
      // New content + a clearly different mtime (a deploy's file has one).
      const later = new Date(Date.now() + 60000);
      fs.writeFileSync(path.join(tmp, rel), '// v2 — VillagePicker added');
      fs.utimesSync(path.join(tmp, rel), later, later);
      const after = createAssetUrl(tmp)('/js/checkout.js');
      check('cache-bust (2): changing the file (new mtime) changes the assetUrl — a deploy produces a NEW URL the SW cannot confuse with the old cached file',
        before !== after && after !== '/js/checkout.js?v=1',
        'before ' + before + ', after ' + after);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ---------- 3. NO assetUrl-referenced view file is left on '?v=1' ----------
  {
    const viewFiles = [];
    (function walk(dir) {
      fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ejs')) viewFiles.push(p);
      });
    })(path.join(__dirname, '..', 'views'));
    const referenced = new Set();
    viewFiles.forEach((f) => {
      const src = fs.readFileSync(f, 'utf8');
      const re = /assetUrl\(['"](\/[^'"]+)['"]\)/g;
      let m;
      while ((m = re.exec(src)) !== null) referenced.add(m[1]);
    });
    const bad = [];
    referenced.forEach((rel) => {
      const url = assetUrl(rel);
      const exists = fs.existsSync(path.join(publicDir, rel.replace(/^\//, '')));
      if (!exists || url.endsWith('?v=1')) bad.push(rel + ' -> ' + url + (exists ? '' : ' (MISSING FILE)'));
    });
    check('cache-bust (3): every file referenced via assetUrl() in the views gets a real content-hash version (none left on the constant ?v=1, none missing)',
      bad.length === 0 && referenced.size > 0,
      bad.length ? bad.join('; ') : 'referenced ' + referenced.size + ' files');
    check('cache-bust (3): the files the live failure touched are all versioned — checkout.js, account-modal.js, shop-pwa.js, customer-push.js, compare.js, load-more.js, scroll-reveal.js',
      ['js/checkout.js', 'js/account-modal.js', 'js/shop-pwa.js', 'js/customer-push.js', 'js/compare.js', 'js/load-more.js', 'js/scroll-reveal.js']
        .every((rel) => ASSETS.includes(rel)));
  }

  // ---------- 4. SW cache bumped to v3 — stale v2 caches are purged ----------
  // HONEST UPDATE (fix/village-picker-live-2): the SW cache is now v4 —
  // v3 never activated in the deploy browser (the /sw.js script itself
  // was HTTP-cached), so the version was bumped again and /sw.js is
  // now served no-cache/no-store (lib/static.js). The purge still
  // covers every older goince-* cache.
  check('cache-bust (4): SW cache version is v5 (bumped by fix/chat-show-flip-minimize so activate() purges the stale v4 caches)',
    swJs.includes("GOINCE_CACHE_VERSION = 'goince-shop-v5'") && !swJs.includes('goince-shop-v4') && !swJs.includes('goince-shop-v3'));
  check('cache-bust (4): SW activate still deletes every non-current goince-* cache (so the v2 purge actually happens)',
    swJs.includes("key.indexOf('goince-') === 0") && swJs.includes('key !== GOINCE_STATIC_CACHE') && swJs.includes('key !== GOINCE_IMAGE_CACHE'));
  check('cache-bust (4): lib/assets.js no longer versions ONLY from a hardcoded list — an unlisted public file still gets its content-hash version (on-demand)',
    assetsJs.includes('cache[clean] = {') && assetsJs.includes('assetVersion(publicDir, clean)'));

  function makeStubEl(tag) {
    const el = {
      _tag: tag || 'div', _classes: new Set(), _attrs: {}, _listeners: {},
      textContent: '', innerHTML: '', value: '', disabled: false, selectedIndex: 0,
      options: [], dataset: {}, style: {}, name: '', focused: false, parentNode: null, nextSibling: null,
      classList: {
        add(c) { el._classes.add(c); },
        remove(c) { el._classes.delete(c); },
        contains(c) { return el._classes.has(c); },
      },
      setAttribute(k, v) { el._attrs[k] = String(v); },
      getAttribute(k) { return el._attrs[k] === undefined ? null : el._attrs[k]; },
      addEventListener(type, fn) { (el._listeners[type] = el._listeners[type] || []).push(fn); },
      fire(type, ev) { (el._listeners[type] || []).forEach((fn) => fn(ev || {})); },
      focus() { el.focused = true; },
    };
    return el;
  }
  const form = makeStubEl('form');
  form.addEventListener = form.addEventListener.bind(form);
  const byId = {};
  ['customer_name', 'email', 'phone', 'address_line', 'txn-input', 'place-order-hint'].forEach((id) => {
    byId[id] = makeStubEl('input');
    byId[id].id = id;
  });
  byId['address_line-msg'] = makeStubEl('span');
  const districtEl = makeStubEl('select'); districtEl.id = 'district';
  const areaEl = makeStubEl('select'); areaEl.id = 'area';
  const paymentEl = makeStubEl('select'); paymentEl.id = 'payment_method';
  paymentEl.options = [{ dataset: {} }]; paymentEl.selectedIndex = 0;
  const zoneEl = makeStubEl('select'); zoneEl.id = 'delivery_area';
  byId.district = districtEl; byId.area = areaEl;
  byId.payment_method = paymentEl; byId.delivery_area = zoneEl;
  const btn = makeStubEl('button'); btn.disabled = true;
  const doc = {
    readyState: 'complete',
    getElementById: (id) => byId[id] || null,
    querySelector: (sel) => (sel === '.checkout-form' ? form : (sel === '.btn-place-order' ? btn : null)),
    addEventListener() {},
    createElement(tag) { return makeStubEl(tag); },
  };
  const fetchCalls = [];
  function stubFetch(url) {
    fetchCalls.push(url);
    const u = new URL(url, 'http://127.0.0.1');
    const data = vil.searchVillages({
      district: u.searchParams.get('district'),
      area: u.searchParams.get('area'),
      q: u.searchParams.get('q'),
      limit: u.searchParams.get('limit'),
    });
    return Promise.resolve({ json: () => Promise.resolve(data) });
  }
  const sandbox = {
    document: doc, setTimeout, clearTimeout, fetch: stubFetch,
    BD_DISTRICTS: { districts: DISTRICTS, areas: AREAS },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(checkoutJs, sandbox);
  const GC = sandbox.GoinceCheckout;
  const tick = (ms) => new Promise((r) => setTimeout(r, ms || 300));

  // ---------- 5. MERGED replay through the REAL boot path ----------
  check('live replay (5): the served checkout.js boots through the REAL boot path and exposes GoinceCheckout WITHOUT VillagePicker',
    !!GC && typeof GC.boot === 'function' && GC.VillagePicker === undefined);
  const booted = GC.boot(doc);
  check('live replay (5): boot() builds district + area pickers only (no village picker on the instance)',
    !!(booted && booted.pickers && booted.pickers.district && booted.pickers.area) && booted.pickers.village === undefined);
  // The deploy check's exact steps, minus the picker: pick Chuadanga, then Chuadanga Sadar.
  districtEl.value = 'Chuadanga';
  districtEl.fire('change');
  check('live replay (5): choosing Chuadanga populates the Area select with Chuadanga Sadar (district → area wiring from init)',
    areaEl.innerHTML.includes('Chuadanga Sadar'));
  areaEl.value = 'Chuadanga Sadar';
  areaEl.fire('change');
  // Type village text into the merged box exactly as a customer would now.
  byId.address_line.value = 'House 12, Road 5, Begampur Bagulapara';
  byId.address_line.fire('input');
  await tick(350);
  check('live replay (5): typing village text into the merged address line makes NO /api/villages fetch (the retired picker fetched on every keystroke)',
    fetchCalls.length === 0,
    'calls: ' + fetchCalls.join(' | '));
  check('live replay (5): the merged address line validates ✓ and keeps the typed village text (there is no list left to fail to open)',
    byId['address_line-msg'].textContent === '✓'
    && byId.address_line.value === 'House 12, Road 5, Begampur Bagulapara');
  // A district change must NOT clear the merged text (the old
  // picker reset cleared a picked village on this event).
  districtEl.value = 'Dhaka';
  districtEl.fire('change');
  check('live replay (5): changing district does NOT clear the merged address text (the village text stays in the box)',
    byId.address_line.value === 'House 12, Road 5, Begampur Bagulapara'
    && areaEl.innerHTML.includes('Dhanmondi'));

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(`  - ${f}`)); }
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH:', e && e.stack || e);
  process.exit(1);
});
