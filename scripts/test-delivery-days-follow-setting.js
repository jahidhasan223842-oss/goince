// Delivery days follow the setting (fix/delivery-days-follow-setting).
//
// DONAL'S ASK: he sets the delivery days in Admin > Settings >
// Delivery > "Product Page Delivery Info" (Inside / Outside fastest +
// slowest days, order cut-off hour, show/hide toggles). Whatever days
// he selects there, EVERYWHERE delivery days are mentioned on the
// site must change to match. The setting is the single source of
// truth for delivery-day text.
//
// THE FIX: lib/product-delivery-settings.js gains deliveryDaysShort()
// ("1–2 days inside Dhaka, 3–5 days outside Dhaka"),
// deliveryZoneWindow(settings, slug) (one zone's bare window, null
// for a custom zone) and cutoffLabel() ("5pm"). server.js loads the
// 10 product_delivery_* keys into res.locals.siteSettings (they were
// missing from SITE_SETTING_KEYS, so no template could see them) and
// derives deliveryDaysText / deliveryDaysShort /
// deliveryInsideWindow / deliveryOutsideWindow /
// deliveryWindowLabels / deliveryCutoffLabel /
// defaultMetaDescription on EVERY request. The two shipped free-text
// defaults that mention the days (hero subtitle, footer "About")
// follow the setting ONLY while they still hold the shipped default
// wording — text the admin wrote himself is never rewritten.
// routes/shop.js: getDeliveryZones() shows the settings window for
// the two Dhaka zones (a custom zone keeps its own stored time);
// the cart's estimated-delivery dates + label come from the
// settings; the homepage meta description uses deliveryDaysShort;
// the product route passes deliveryDaysText + deliveryCutoffLabel
// for the FAQ. Templates (checkout, homepage Why Shop, about,
// shipping policy, contact, product FAQ, header meta fallback,
// footer About fallback) read those locals with a typeof guard +
// the old text as fallback, so direct renders keep working.
// routes/admin.js: the zones list shows the settings window for
// the Dhaka zones; editing a zone no longer wipes its stored
// delivery time when the form stops sending one; the Delivery
// Zones form no longer has a delivery-time input (days live in
// Settings > Delivery now).
//
// LEFT OUT ON PURPOSE:
//   * Per-product delivery_time (Add / Edit Product) still wins for
//     that product's Estimated Delivery line — it is a deliberate
//     per-product override, and the settings hint says so.
//   * A custom delivery zone's own stored delivery_time still shows
//     for that zone — the setting only covers Inside/Outside Dhaka.
//   * Delivery CHARGES are untouched (still Admin > Delivery Zones).
//   * Order emails / success / track-order pages never mention
//     delivery days, so there is nothing to wire there.
//
// No live MySQL needed: config/db is stubbed in the require cache
// with in-memory settings/zones/products stores, the real server.js
// + routers + EJS render over real HTTP on a throwaway port.
// Checks:
//   Unit: the three new helpers with distinctive settings (Inside
//     2–4 / Outside 4–7, cut-off 21); the legacy substitution in
//     server.js is guarded by an exact-equality test (custom text
//     is never rewritten).
//   HTTP (phase A — distinctive settings, shipped-default hero /
//     footer text): homepage Why Shop + hero subtitle + footer
//     About + meta description; /about; /shipping-policy;
//     /contact; /product/3 FAQ (new days + "9pm" cut-off) +
//     delivery-box estimate line + picker labels; /product/4
//     (per-product "Same day Dhaka" still wins the estimate line);
//     /cart label + dates (today+2 to today+7); /checkout
//     reassurance + zone options (Dhaka zones show the settings
//     windows, Chittagong keeps its stored "9–9 days").
//   HTTP (phase B — same server, store mutated: custom hero /
//     footer text + show_estimate off): the custom hero subtitle
//     and footer text are kept verbatim, and the product page
//     hides ONLY the Estimated Delivery line (charge line + FAQ
//     still show).
//   EJS: every edited template still compiles.
//
// Run:  node scripts/test-delivery-days-follow-setting.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const ejs = require('ejs');

const PORT = process.env.TEST_PORT || '3468';
process.env.PORT = PORT;
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

const pd = require('../lib/product-delivery-settings');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(html, needle) { return html.includes(needle); }

// The distinctive settings used by every HTTP check: nothing in the
// shipped defaults looks like this, so any "2–4" / "4–7" / "9pm" in
// a page proves it came from the setting, not a hardcoded string.
const DISTINCTIVE = {
  product_delivery_inside_min: '2',
  product_delivery_inside_max: '4',
  product_delivery_outside_min: '4',
  product_delivery_outside_max: '7',
  product_delivery_cutoff_hour: '21',
  product_delivery_show_box: '1',
  product_delivery_show_charge: '1',
  product_delivery_show_estimate: '1',
  product_delivery_show_countdown: '1',
  product_delivery_show_picker: '1',
};

// ---------- unit: the three new helpers ----------
console.log('Unit (delivery-days helpers)');
function callHelper(name, fn) {
  if (typeof pd[name] !== 'function') return 'MISSING';
  try { return fn(pd[name]); } catch (e) { return 'THREW: ' + e.message; }
}
check('deliveryDaysShort builds "2–4 days inside Dhaka, 4–7 days outside Dhaka"',
  callHelper('deliveryDaysShort', (f) => f(DISTINCTIVE)) === '2–4 days inside Dhaka, 4–7 days outside Dhaka',
  String(callHelper('deliveryDaysShort', (f) => f(DISTINCTIVE))));
check('deliveryZoneWindow returns the inside window for inside_dhaka',
  callHelper('deliveryZoneWindow', (f) => f(DISTINCTIVE, 'inside_dhaka')) === '2–4 days',
  String(callHelper('deliveryZoneWindow', (f) => f(DISTINCTIVE, 'inside_dhaka'))));
check('deliveryZoneWindow returns the outside window for outside_dhaka',
  callHelper('deliveryZoneWindow', (f) => f(DISTINCTIVE, 'outside_dhaka')) === '4–7 days',
  String(callHelper('deliveryZoneWindow', (f) => f(DISTINCTIVE, 'outside_dhaka'))));
check('deliveryZoneWindow returns null for a custom zone (its own stored time survives)',
  callHelper('deliveryZoneWindow', (f) => f(DISTINCTIVE, 'chittagong')) === null,
  String(callHelper('deliveryZoneWindow', (f) => f(DISTINCTIVE, 'chittagong'))));
check('cutoffLabel turns 21 into "9pm"',
  callHelper('cutoffLabel', (f) => f(DISTINCTIVE)) === '9pm',
  String(callHelper('cutoffLabel', (f) => f(DISTINCTIVE))));
check('cutoffLabel keeps the shipped default 17 as "5pm"',
  callHelper('cutoffLabel', (f) => f({})) === '5pm',
  String(callHelper('cutoffLabel', (f) => f({}))));
check('cutoffLabel handles 9am / 12am / 12pm',
  callHelper('cutoffLabel', (f) => f({ product_delivery_cutoff_hour: '9' })) === '9am'
  && callHelper('cutoffLabel', (f) => f({ product_delivery_cutoff_hour: '0' })) === '12am'
  && callHelper('cutoffLabel', (f) => f({ product_delivery_cutoff_hour: '12' })) === '12pm');
check('deliveryDaysShort falls back to the shipped 1–2 / 3–5 with no settings',
  callHelper('deliveryDaysShort', (f) => f({})) === '1–2 days inside Dhaka, 3–5 days outside Dhaka',
  String(callHelper('deliveryDaysShort', (f) => f({}))));

// ---------- unit: the legacy substitution is guarded ----------
console.log('Unit (legacy free-text substitution guard)');
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
check('server.js substitutes hero_subtitle ONLY when it still equals the shipped default',
  /siteSettings\.hero_subtitle === SITE_SETTING_DEFAULTS\.hero_subtitle/.test(serverSrc));
check('server.js substitutes footer_about ONLY when it still equals the shipped default',
  /siteSettings\.footer_about === SITE_SETTING_DEFAULTS\.footer_about/.test(serverSrc));
check('server.js derives deliveryDaysShort into res.locals on every request',
  /res\.locals\.deliveryDaysShort = pd\.deliveryDaysShort/.test(serverSrc));
check('server.js derives deliveryInsideWindow / deliveryOutsideWindow into res.locals',
  /res\.locals\.deliveryInsideWindow = pd\.deliveryZoneWindow/.test(serverSrc)
  && /res\.locals\.deliveryOutsideWindow = pd\.deliveryZoneWindow/.test(serverSrc));
check('SITE_SETTING_KEYS now includes the 10 product_delivery_* keys',
  ['product_delivery_inside_min', 'product_delivery_inside_max', 'product_delivery_outside_min',
   'product_delivery_outside_max', 'product_delivery_cutoff_hour', 'product_delivery_show_box',
   'product_delivery_show_charge', 'product_delivery_show_estimate', 'product_delivery_show_countdown',
   'product_delivery_show_picker'].every((k) => serverSrc.includes(`'${k}'`)));

// ---------- unit: every edited template still compiles ----------
console.log('Unit (edited templates compile)');
const editedTemplates = [
  'views/checkout.ejs', 'views/index.ejs', 'views/about.ejs', 'views/shipping-policy.ejs',
  'views/contact.ejs', 'views/product.ejs', 'views/partials/header.ejs', 'views/partials/footer.ejs',
  'views/admin/settings.ejs', 'views/admin/delivery-zones.ejs',
];
for (const tpl of editedTemplates) {
  let ok = false;
  let detail = '';
  try { ejs.compile(fs.readFileSync(path.join(__dirname, '..', tpl), 'utf8')); ok = true; }
  catch (e) { detail = e.message; }
  check(`EJS compiles: ${tpl}`, ok, detail);
}

// ---------- fixture stores (HTTP) ----------
const settingsStore = {
  shop_phone: '01814697896',
  delivery_charge_inside: '60',
  delivery_charge_outside: '120',
  // Shipped defaults, word for word (server.js SITE_SETTING_DEFAULTS)
  // — so the legacy substitution applies in phase A.
  hero_title: 'সেরা পণ্য, ক্যাশ অন ডেলিভারি',
  hero_subtitle: 'Delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka. Every order is confirmed by phone before dispatch.',
  footer_about: 'Online shop in Bangladesh — Cash on Delivery, delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka.',
  hero_product_id: '3',
  payment_mode: 'manual',
  gateway_provider: 'none',
  gateway_enabled: '0',
  ...DISTINCTIVE,
};
// The Dhaka zones deliberately store a WRONG day text ("9–9 days"):
// on the fixed code the checkout / zones list must show the settings
// windows instead; on base it shows "9–9 days".
const zonesStore = [
  { id: 1, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: 60, delivery_time: '9–9 days', is_active: 1, sort_order: 1 },
  { id: 2, name: 'Outside Dhaka', slug: 'outside_dhaka', charge: 120, delivery_time: '9–9 days', is_active: 1, sort_order: 2 },
  { id: 3, name: 'Chittagong', slug: 'chittagong', charge: 150, delivery_time: '9–9 days', is_active: 1, sort_order: 3 },
];
const productsStore = [
  { id: 3, name: 'BINBOND 2521 Luxury Quartz Watch', price: 990, regular_price: 1250, stock: 15, image: 'watch.jpg', category_id: 1, description: 'A watch.', delivery_time: null, free_shipping: 0, cod_allowed: 1, weight_kg: 0.5, low_stock_threshold: 5, is_active: 1 },
  { id: 4, name: '4-in-1 Food Chopper', price: 999, regular_price: 1299, stock: 24, image: 'chopper.jpg', category_id: 1, description: 'A chopper.', delivery_time: 'Same day Dhaka', free_shipping: 0, cod_allowed: 1, weight_kg: 1, low_stock_threshold: 5, is_active: 1 },
];
function productById(id) { return productsStore.find((p) => String(p.id) === String(id)); }

function rowsFor(sql, params) {
  const s = String(sql).replace(/\s+/g, ' ');
  const p = params || [];
  // --- global middleware (server.js) ---
  if (s.includes("setting_key = 'shop_phone'")) return [{ setting_value: settingsStore.shop_phone || '' }];
  if (s.includes('FROM settings WHERE setting_key IN')) {
    return Object.entries(settingsStore).map(([k, v]) => ({ setting_key: k, setting_value: v }));
  }
  if (s.includes("SELECT setting_value FROM settings WHERE setting_key = '")) {
    const key = (s.match(/setting_key = '([^']+)'/) || [])[1];
    return settingsStore[key] !== undefined ? [{ setting_value: settingsStore[key] }] : [];
  }
  if (s.includes('COUNT(products.id) AS product_count')) return [];
  // --- startup content fixes ---
  if (s.startsWith('UPDATE settings SET setting_value') || s.startsWith('UPDATE products SET name')) return [{ affectedRows: 0 }];
  // --- startup: delivery zones seed check ---
  if (s.includes('zoneCount')) return [{ zoneCount: 1 }];
  if (s === 'SELECT COUNT(*) AS cnt FROM admins') return [{ cnt: 1 }];
  // --- startup: custom roles table ---
  if (s.includes("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS") && s.includes("TABLE_NAME = 'admins'")) {
    return [{ COLUMN_NAME: 'role' }, { COLUMN_NAME: 'role_id' }];
  }
  if (s.startsWith('CREATE TABLE IF NOT EXISTS roles') || s.startsWith('ALTER TABLE admins ADD COLUMN role_id')) return [];
  // --- delivery zones (checkout + admin list) ---
  if (s.includes('FROM delivery_zones WHERE is_active = 1')) return zonesStore.filter((z) => z.is_active === 1).map((z) => ({ ...z }));
  if (s.includes('FROM delivery_zones ORDER BY')) return zonesStore.map((z) => ({ ...z }));
  // --- products ---
  if (s.includes('SELECT * FROM products WHERE id = ?')) {
    const row = productById(p[0]);
    return row ? [{ ...row }] : [];
  }
  if (s.includes('SELECT id, stock FROM products WHERE id = ?')) {
    const row = productById(p[0]);
    return row ? [{ id: row.id, stock: row.stock }] : [];
  }
  if (s.includes('SELECT allow_backorder FROM products WHERE id = ?')) return [{ allow_backorder: 0 }];
  if (s.includes('SELECT id, weight_kg FROM products WHERE id IN')) {
    return (p || []).map((id) => productById(id)).filter(Boolean).map((r) => ({ id: r.id, weight_kg: r.weight_kg }));
  }
  if (s.includes('SELECT * FROM products WHERE id IN')) {
    return (p || []).map((id) => productById(id)).filter(Boolean).map((r) => ({ ...r }));
  }
  // --- product page aggregates ---
  if (s.includes('SELECT COALESCE(SUM(quantity), 0) AS sold FROM order_items')) return [{ sold: 23 }];
  if (s.includes('SELECT AVG(rating) AS avgRating')) return [{ avgRating: 5, reviewCount: 2 }];
  if (s.includes('SELECT COUNT(DISTINCT session_key) AS c FROM product_views')) return [{ c: 0 }];
  // --- homepage product count ---
  if (s.includes('SELECT COUNT(*) AS total FROM (SELECT products.id')) return [{ total: 0 }];
  // --- settings page ---
  if (s.includes('SELECT id, name FROM products ORDER BY created_at DESC')) return [];
  // --- anything else: empty result (safe default) ---
  return [];
}

const stubDb = {
  query: async (sql, params) => [rowsFor(sql, params)],
  execute: async (sql, params) => [rowsFor(sql, params)],
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (typeof request === 'string' && /(^|\/)config\/db$/.test(request.replace(/\\/g, '/'))) {
    return stubDb;
  }
  return originalLoad.apply(this, arguments);
};

// The real server (listens on PORT as a side effect of being required).
require('../server.js');

class Jar {
  constructor() { this.jar = {}; }
  storeCookies(res) {
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookie) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) this.jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  }
  cookieHeader() {
    return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async get(pathname) {
    const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
      headers: this.cookieHeader() ? { Cookie: this.cookieHeader() } : {},
      redirect: 'manual',
    });
    this.storeCookies(res);
    return { status: res.status, headers: res.headers, text: await res.text() };
  }
  async postForm(pathname, fields) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) {
      if (Array.isArray(v)) v.forEach((x) => body.append(k, x));
      else if (v !== undefined) body.append(k, v);
    }
    const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(this.cookieHeader() ? { Cookie: this.cookieHeader() } : {}),
      },
      body: body.toString(),
      redirect: 'manual',
    });
    this.storeCookies(res);
    return { status: res.status, headers: res.headers, text: await res.text() };
  }
  async csrfFrom(pathname) {
    const page = await this.get(pathname);
    return (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  }
}

async function waitForServer(tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { redirect: 'manual' });
      await res.text();
      return true;
    } catch (e) { await new Promise((r) => setTimeout(r, 200)); }
  }
  return false;
}

(async () => {
  console.log('HTTP (stubbed DB, real server)');
  if (!(await waitForServer())) {
    console.log('FAIL  server did not start');
    process.exit(1);
  }

  const jar = new Jar();
  const OLD_DAYS = ['1–2 days', '3–5 days'];

  // ---------- phase A: distinctive settings, shipped-default hero/footer ----------
  const home = await jar.get('/');
  check('(A) homepage loads (200)', home.status === 200, 'got ' + home.status);
  check('(A) homepage Why Shop shows the settings windows (2–4 / 4–7)',
    has(home.text, '2–4 days in Dhaka, 4–7 days outside'));
  check('(A) homepage hero subtitle follows the setting (shipped default rewritten)',
    has(home.text, 'Delivery in 2–4 days inside Dhaka, 4–7 days outside Dhaka. Every order is confirmed by phone before dispatch.'));
  check('(A) homepage footer About follows the setting',
    has(home.text, 'Online shop in Bangladesh — Cash on Delivery, delivery in 2–4 days inside Dhaka, 4–7 days outside Dhaka.'));
  check('(A) homepage meta description follows the setting',
    has(home.text, 'Cash on Delivery, delivery in 2–4 days inside Dhaka, 4–7 days outside Dhaka.'));
  check('(A) homepage shows NO old day ranges anywhere',
    !OLD_DAYS.some((d) => has(home.text, d)),
    OLD_DAYS.filter((d) => has(home.text, d)).join(', ') || '');

  const about = await jar.get('/about');
  check('(A) about page loads (200)', about.status === 200, 'got ' + about.status);
  check('(A) about page fast-delivery line follows the setting',
    has(about.text, '2–4 days inside Dhaka, 4–7 days outside Dhaka'));
  check('(A) about page shows no old day ranges', !OLD_DAYS.some((d) => has(about.text, d)));

  const shipping = await jar.get('/shipping-policy');
  check('(A) shipping policy loads (200)', shipping.status === 200, 'got ' + shipping.status);
  check('(A) shipping policy shows "2–4 business days" inside Dhaka',
    has(shipping.text, '2–4 days') && has(shipping.text, 'business days'));
  check('(A) shipping policy shows "4–7 business days" outside Dhaka',
    has(shipping.text, '4–7 days'));
  check('(A) shipping policy shows no old day ranges', !OLD_DAYS.some((d) => has(shipping.text, d)));

  const contact = await jar.get('/contact');
  check('(A) contact page loads (200)', contact.status === 200, 'got ' + contact.status);
  check('(A) contact page delivery-time line follows the setting',
    has(contact.text, '2–4 days inside Dhaka, 4–7 days outside Dhaka'));
  check('(A) contact page shows no old day ranges', !OLD_DAYS.some((d) => has(contact.text, d)));

  const product = await jar.get('/product/3');
  check('(A) product page loads (200)', product.status === 200, 'got ' + product.status);
  check('(A) product FAQ answers with the settings days',
    has(product.text, 'Inside Dhaka 2–4 days, Outside Dhaka 4–7 days'));
  check('(A) product FAQ cut-off follows the setting ("Order before 9pm")',
    has(product.text, 'Order before 9pm'));
  check('(A) product delivery box estimate line follows the setting',
    has(product.text, 'Estimated Delivery: Inside Dhaka 2–4 days, Outside Dhaka 4–7 days'));
  check('(A) product delivery picker labels follow the setting',
    has(product.text, 'Inside Dhaka (2–4 days)') && has(product.text, 'Outside Dhaka (4–7 days)'));
  check('(A) product page shows no old day ranges', !OLD_DAYS.some((d) => has(product.text, d)));

  // Per-product override: product 4 has its own delivery time.
  const product4 = await jar.get('/product/4');
  check('(A) per-product page loads (200)', product4.status === 200, 'got ' + product4.status);
  check('(A) per-product delivery time still wins the estimate line ("Same day Dhaka")',
    has(product4.text, 'Same day Dhaka'));
  check('(A) per-product page estimate line does NOT use the settings days',
    !has(product4.text, 'Estimated Delivery: Inside Dhaka 2–4 days'));
  check('(A) per-product page FAQ still uses the settings days (it is generic, not per-product)',
    has(product4.text, 'Inside Dhaka 2–4 days, Outside Dhaka 4–7 days'));

  // Cart: add product 3, then the estimate label + dates must follow the setting.
  const csrf = await jar.csrfFrom('/product/3');
  check('(A) a CSRF token is available from the product page', !!csrf);
  const added = await jar.postForm('/cart/add/3', { _csrf: csrf, quantity: '1' });
  check('(A) add to cart succeeds (302 to /cart)', added.status === 302,
    `got ${added.status} -> ${added.headers.get('location')}`);
  const cart = await jar.get('/cart');
  check('(A) cart loads (200)', cart.status === 200, 'got ' + cart.status);
  const fmt = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const now = new Date();
  const from = new Date(now); from.setDate(now.getDate() + 2);
  const to = new Date(now); to.setDate(now.getDate() + 7);
  const expectedCart = `${fmt(from)} - ${fmt(to)} (2–4 days inside Dhaka, 4–7 days outside Dhaka)`;
  check('(A) cart estimate label follows the setting',
    has(cart.text, '2–4 days inside Dhaka, 4–7 days outside Dhaka'));
  check('(A) cart estimate dates run today+2 to today+7 (not the old +1 to +5)',
    has(cart.text, expectedCart), `expected "${expectedCart}"`);
  check('(A) cart shows no old day ranges', !OLD_DAYS.some((d) => has(cart.text, d)));

  const checkout = await jar.get('/checkout');
  check('(A) checkout loads (200)', checkout.status === 200, 'got ' + checkout.status);
  check('(A) checkout reassurance line follows the setting',
    has(checkout.text, 'Fast delivery — 2–4 days inside Dhaka, 4–7 days outside'));
  check('(A) checkout Inside Dhaka zone shows the settings window, not its stored "9–9 days"',
    has(checkout.text, 'Inside Dhaka (৳60 · 2–4 days)'));
  check('(A) checkout Outside Dhaka zone shows the settings window, not its stored "9–9 days"',
    has(checkout.text, 'Outside Dhaka (৳120 · 4–7 days)'));
  check('(A) checkout custom zone (Chittagong) keeps its own stored time',
    has(checkout.text, 'Chittagong (৳150 · 9–9 days)'));
  check('(A) checkout shows no old day ranges', !OLD_DAYS.some((d) => has(checkout.text, d)));

  // ---------- phase B: custom hero/footer text + estimate line hidden ----------
  settingsStore.hero_subtitle = 'My own words — no days here.';
  settingsStore.footer_about = 'Custom footer text, written by the shop owner.';
  settingsStore.product_delivery_show_estimate = '0';

  const homeB = await jar.get('/');
  check('(B) custom hero subtitle is kept verbatim (never rewritten)',
    has(homeB.text, 'My own words — no days here.'));
  check('(B) custom hero subtitle does NOT get the settings days',
    !has(homeB.text, 'Delivery in 2–4 days inside Dhaka'));
  check('(B) custom footer About is kept verbatim (never rewritten)',
    has(homeB.text, 'Custom footer text, written by the shop owner.'));
  check('(B) homepage meta description still follows the setting',
    has(homeB.text, 'Cash on Delivery, delivery in 2–4 days inside Dhaka, 4–7 days outside Dhaka.'));

  const productB = await jar.get('/product/3');
  check('(B) product page still loads with the estimate line hidden (200)',
    productB.status === 200, 'got ' + productB.status);
  check('(B) estimate line is hidden when the toggle is off',
    !has(productB.text, 'Estimated Delivery:'));
  check('(B) the delivery box itself still shows (only the line is hidden)',
    has(productB.text, 'Delivery Charge:'));
  check('(B) the FAQ still shows the settings days when the estimate line is hidden',
    has(productB.text, 'Inside Dhaka 2–4 days, Outside Dhaka 4–7 days'));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error('SUITE CRASHED:', e);
  process.exit(1);
});
