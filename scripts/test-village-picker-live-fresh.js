// Village picker LIVE failure #2 — freshness regression test
// (fix/village-picker-live-2).
//
//   PR #104 deployed the Village dropdown; its list never opened live.
//   PR #105 "fixed" it (mtime ?v= + SW cache v3) — and the list STILL
//   never opened live, across a restart, hard reloads, new tabs and
//   closing all tabs. The picker code itself is NOT the bug: the
//   origin serves the new checkout.js (VillagePicker present), the
//   SW is v3, the API returns the 6 Begampur villages — and the full
//   live flow replayed in a REAL DOM (jsdom, real EJS render, real
//   boot, real events) opens the list. So the deploy browser executes
//   a STALE checkout.js: the delivery chain had no freshness
//   guarantee, and this suite pins the three holes:
//
//   (1) /sw.js was served with `Cache-Control: public, max-age=0` —
//       a STORABLE response, not no-cache/no-store. The standard rule
//       is that a service-worker script must never be HTTP-cached:
//       the browser's SW update check fetches this file, and any
//       cached copy delays (or blocks) the new SW from ever
//       activating — so a cache-version bump alone cannot heal a
//       browser that keeps running the old SW.
//   (2) lib/assets.js froze every asset version in process memory at
//       startup (eager for the ASSETS list, lazy per path, then never
//       refreshed). A deploy that lands on disk WITHOUT the process
//       being replaced keeps serving the OLD ?v= forever, so the SW
//       keeps serving the old file for that URL.
//   (3) Nothing on the page detected a stale script: the checkout
//       page silently ran the pre-#104 file (District/Area pickers
//       work — they were in the old file too) with no VillagePicker
//       and no way to heal. The page then self-healed: an inline
//       guard after the checkout.js tag unregistered the SW and
//       reloaded once per session when the executed script had no
//       VillagePicker.
//
//   fix/checkout-merge-address-village: the VillagePicker is
//   RETIRED (donal's decision), so the guard is retired WITH it
//   — with no VillagePicker class left, the guard's freshness
//   test (GoinceCheckout.VillagePicker present?) would misfire
//   and reload the page once per session for no reason. Section
//   4 below now asserts the guard is GONE (source + rendered
//   HTML) and that checkout.js defines no VillagePicker for a
//   guard to detect. Sections 1–3 are UNCHANGED: the freshness
//   chain they pin (sw.js no-cache, content-hash assetUrl, SW v5)
//   is still true and still protects every checkout.js change.
//
//   This suite FAILS on the pre-fix code:
//   (1) the real /sw.js response headers from the real static
//       middleware are not no-cache/no-store (pre-fix: public,
//       max-age=0); (2) the SAME assetUrl instance returns the same
//       ?v= after the file changes underneath it (pre-fix: frozen);
//   (3) the SW cache is not v5; (4) the EJS still carries the
//       self-heal guard (pre-fix: present) or checkout.js still
//       defines VillagePicker (pre-fix: present).
//
// No live MySQL needed: a throwaway express server for the headers,
// the real lib/assets.js, the real lib/static.js, the real EJS
// render, and the guard run in a vm sandbox.
//
// Run:  node scripts/test-village-picker-live-fresh.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const util = require('util');
const http = require('http');
const ejs = require('ejs');
const renderFile = util.promisify(ejs.renderFile);

const { createAssetUrl, assetVersion } = require('../lib/assets');
const { DISTRICTS, AREAS } = require('../lib/bd-districts');
const cs = require('../lib/checkout-settings');

const checkoutEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'checkout.ejs'), 'utf8');
const checkoutJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'checkout.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const swJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const publicDir = path.join(__dirname, '..', 'public');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      res.resume();
      res.on('end', () => resolve(res));
    }).on('error', reject);
  });
}

(async () => {
  // ---------- 1. /sw.js is served no-cache/no-store (real headers) ----------
  const staticPath = path.join(__dirname, '..', 'lib', 'static.js');
  check('fresh (1): lib/static.js exists and exports createStaticMiddleware (the static serving lives where it can be tested)',
    fs.existsSync(staticPath) && /createStaticMiddleware/.test(fs.readFileSync(staticPath, 'utf8')));
  check('fresh (1): server.js mounts createStaticMiddleware instead of a bare express.static',
    /createStaticMiddleware\(path\.join\(__dirname, 'public'\)\)/.test(serverJs)
    && !/app\.use\(express\.static\(path\.join\(__dirname, 'public'\)\)\);/.test(serverJs));
  if (fs.existsSync(staticPath)) {
    const { createStaticMiddleware } = require('../lib/static');
    const express = require('express');
    const app = express();
    app.use(createStaticMiddleware(publicDir));
    const server = app.listen(0);
    await new Promise((r) => server.on('listening', r));
    const port = server.address().port;
    try {
      const swRes = await get(`http://127.0.0.1:${port}/sw.js`);
      check('fresh (1): GET /sw.js is served Cache-Control: no-cache, no-store, must-revalidate (a service-worker script must never be HTTP-cached)',
        swRes.headers['cache-control'] === 'no-cache, no-store, must-revalidate',
        'got ' + swRes.headers['cache-control']);
      check('fresh (1): GET /sw.js also carries Pragma: no-cache + Expires: 0 (old proxies)',
        swRes.headers.pragma === 'no-cache' && swRes.headers.expires === '0',
        'pragma=' + swRes.headers.pragma + ' expires=' + swRes.headers.expires);
      const jsRes = await get(`http://127.0.0.1:${port}/js/checkout.js`);
      // Resource fix: unversioned static now caches 1h and
      // ?v=<hash> URLs are immutable — sw.js above stays no-cache.
      check('fresh (1): normal assets cache (resource fix) — /js/checkout.js serves max-age=3600, sw.js alone is no-cache',
        jsRes.headers['cache-control'] === 'public, max-age=3600',
        'got ' + jsRes.headers['cache-control']);
    } finally {
      server.close();
    }
  }

  // ---------- 2. assetUrl() follows a file changed under a live process ----------
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-asset-'));
    try {
      const rel = 'js/checkout.js';
      fs.mkdirSync(path.join(tmp, 'js'));
      fs.writeFileSync(path.join(tmp, rel), '// v1');
      const assetUrl = createAssetUrl(tmp); // ONE instance: a long-running process
      const before = assetUrl('/js/checkout.js');
      // A deploy lands on disk WITHOUT a restart: same process, new file.
      const later = new Date(Date.now() + 60000);
      fs.writeFileSync(path.join(tmp, rel), '// v2 — new code, same process still running');
      fs.utimesSync(path.join(tmp, rel), later, later);
      const after = assetUrl('/js/checkout.js');
      check('fresh (2): the SAME assetUrl instance returns a NEW ?v= when the file changes underneath it (a deploy without a restart must still bust the cache)',
        before !== after && after === '/js/checkout.js?v=' + assetVersion(tmp, rel),
        'before ' + before + ', after ' + after);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  // And the served HTML's script tag carries the live mtime end to end.
  {
    const assetUrl = createAssetUrl(publicDir);
    const expected = '/js/checkout.js?v=' + assetVersion(publicDir, 'js/checkout.js');
    check('fresh (2): assetUrl(/js/checkout.js) is the live content hash (the served checkout HTML points at the current file, not a frozen version)',
      assetUrl('/js/checkout.js') === expected && !expected.endsWith('?v=1'),
      'got ' + assetUrl('/js/checkout.js'));
  }

  // ---------- 3. SW cache bumped to v4 — old caches are purged ----------
  check('fresh (3): SW cache version is v5 (bumped by fix/chat-show-flip-minimize so activate() purges the stale v4 caches)',
    swJs.includes("GOINCE_CACHE_VERSION = 'goince-shop-v5'") && !swJs.includes('goince-shop-v4') && !swJs.includes('goince-shop-v3'));
  check('fresh (3): SW activate still deletes every non-current goince-* cache (so the purge actually happens)',
    swJs.includes("key.indexOf('goince-') === 0") && swJs.includes('key !== GOINCE_STATIC_CACHE') && swJs.includes('key !== GOINCE_IMAGE_CACHE'));

  // ---------- 4. The self-heal guard is GONE (retired with the picker) ----------
  // The guard's whole job was detecting a missing VillagePicker.
  // There is no VillagePicker any more, so the guard would reload
  // the page once per session for no reason — it is deleted, and
  // this section pins its absence (source + rendered HTML) plus
  // the fact that checkout.js defines no VillagePicker left for
  // any guard to detect. Freshness now rests on sections 1–3
  // (no-cache sw.js, content-hash assetUrl, SW v5), which stay.
  check('fresh (4): views/checkout.ejs carries NO stale-script self-heal guard any more (no marker, no retry flag, no reload)',
    !checkoutEjs.includes('STALE-SCRIPT SELF-HEAL')
    && !checkoutEjs.includes('goince-checkout-fresh-retry')
    && !checkoutEjs.includes('location.reload()')
    && !checkoutEjs.includes('VillagePicker'));
  check('fresh (4): the served checkout.js defines NO VillagePicker (nothing is left for a stale-script guard to detect)',
    !/function VillagePicker/.test(checkoutJs)
    && !/new VillagePicker/.test(checkoutJs)
    && !/VillagePicker: VillagePicker/.test(checkoutJs));
  // The rendered page must not carry the guard either.
  const baseLocals = {
    siteName: 'Goince', siteSettings: {}, shopPhone: '+8801814697896', paymentMethods: [],
    assetUrl: (p) => p, userName: null, userPhotoUrl: null, cartCount: 0,
    menuCategories: [], menuById: {}, search: '',
    miniCart: [], miniCartSubtotal: 0, csrfToken: 'tok123',
    siteLogoAbs: '', siteFaviconAbs: '', siteOgImageAbs: '', siteUrl: 'http://127.0.0.1',
  };
  const checkoutLocals = {
    cart: [{ id: 3, name: 'BINBOND 2521 Watch', price: 990, quantity: 1 }],
    subtotal: 990, deliveryCharge: 60, total: 1050, coupon: null, discount: 0,
    deliveryZones: [
      { id: 1, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: 60, delivery_time: '1–2 days' },
      { id: 2, name: 'Outside Dhaka', slug: 'outside_dhaka', charge: 120, delivery_time: '3–5 days' },
    ],
    paymentMethods: [
      { method_name: 'bKash', number: '01814697896', payment_type: 'send_money', instructions: '' },
    ],
    gateway: { enabled: false, mode: 'manual', configured: false },
    allFreeShipping: false, codAllowed: true, error: null,
    bdDistricts: { districts: DISTRICTS, areas: AREAS },
  };
  let rendered = '';
  try {
    rendered = await renderFile(path.join(__dirname, '..', 'views', 'checkout.ejs'),
      Object.assign({}, baseLocals, checkoutLocals, {
        form: { customer_name: '', email: '', phone: '', district: '', area: '', address_line: '' },
        prefill: null, isLoggedIn: false,
        checkoutSettings: cs.viewModel({}),
      }));
  } catch (e) { check('fresh (4): checkout renders (guard-absence check needs the render)', false, String(e && e.message)); }
  if (rendered) {
    check('fresh (4): the rendered checkout HTML contains NO guard script and NO VillagePicker mention (it is really gone from the page)',
      !rendered.includes('STALE-SCRIPT SELF-HEAL')
      && !rendered.includes('goince-checkout-fresh-retry')
      && !rendered.includes('VillagePicker')
      && rendered.includes('House / Road / Landmark & Village'));
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(`  - ${f}`)); }
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH:', e && e.stack || e);
  process.exit(1);
});
