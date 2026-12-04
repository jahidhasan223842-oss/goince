// Checkout admin controls (feat/checkout-admin-controls).
//
//   (a) Every new setting: default = today's behaviour; each
//       toggle actually changes the rendered checkout (hidden
//       field absent, optional field not required client+server,
//       hidden section absent) and the server validation follows.
//   (b) Guest-checkout OFF redirects guests to login; COD global
//       OFF hides COD even when products allow it; min-order
//       blocks a below-minimum order at load and at POST; order
//       notes save when ON and are absent when OFF.
//   (c) The must-stay-required fields (customer_name, phone,
//       district, delivery_area, payment_method, transaction_id)
//       have NO toggle anywhere — not in the lib, not in the
//       admin form, not in the save path.
//
// No live MySQL needed: lib unit checks + direct EJS renders +
// the REAL public/js/checkout.js (Node require + a minimal fake
// DOM for validateForm) + the REAL shop routes on a stubbed DB
// (express, like test-checkout.js section 9).
//
// Run:  node scripts/test-checkout-admin-controls.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const http = require('http');
const express = require('express');

const renderFile = util.promisify(ejs.renderFile);
const checkoutPath = path.join(__dirname, '..', 'views', 'checkout.ejs');
const settingsPath = path.join(__dirname, '..', 'views', 'admin', 'settings.ejs');
const orderDetailsPath = path.join(__dirname, '..', 'views', 'admin', 'order-details.ejs');
const shopRoutes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'shop.js'), 'utf8');
const adminRoutes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
const adminSettingsEjs = fs.readFileSync(settingsPath, 'utf8');
const orderDetailsEjs = fs.readFileSync(orderDetailsPath, 'utf8');
const checkoutEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'checkout.ejs'), 'utf8');
const checkoutJsSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'checkout.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const checkoutSettingsSql = fs.readFileSync(path.join(__dirname, '..', 'sql', 'checkout_admin_controls.sql'), 'utf8');

const { DISTRICTS, AREAS } = require('../lib/bd-districts');
const co = require('../lib/checkout');
const cs = require('../lib/checkout-settings');
const cj = require('../public/js/checkout');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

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
    { method_name: 'Nagad', number: '01814697896', payment_type: 'send_money', instructions: '' },
    { method_name: 'Rocket', number: '01814697896', payment_type: 'send_money', instructions: '' },
  ],
  gateway: { enabled: false, mode: 'manual', configured: false },
  allFreeShipping: false, codAllowed: true, error: null,
  bdDistricts: { districts: DISTRICTS, areas: AREAS },
};
const validBody = { customer_name: 'Rohim', email: 'rohim@example.com', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi', address_line: 'House 12, Road 5', village: 'Rampura Village' };
const guestForm = { customer_name: '', email: '', phone: '', district: '', area: '', address_line: '', village: '', order_notes: '' };

async function renderCheckout(overrides, settingsOverride) {
  const settings = cs.viewModel(Object.assign({}, cs.CHECKOUT_DEFAULTS, settingsOverride || {}));
  return renderFile(checkoutPath, Object.assign({}, baseLocals, checkoutLocals, {
    form: Object.assign({}, guestForm), prefill: null, isLoggedIn: false,
    pointsBalance: 0, pointsValue: 0, pointsDiscount: 0, loyaltyEnabled: true,
    pointsRedeemPoints: 100, pointsRedeemTaka: 10, pointsMaxRedeem: 500,
    checkoutSettings: settings,
  }, overrides || {}));
}

(async () => {
  // ---------- 1. lib/checkout-settings.js — defaults + normalize ----------
  check('lib: 13 setting keys, all prefixed checkout_ (no other namespace)',
    cs.CHECKOUT_SETTING_KEYS.length === 13
    && cs.CHECKOUT_SETTING_KEYS.every((k) => k.startsWith('checkout_')));
  check('lib: defaults = today\'s behaviour (email optional, village mode stored but inert, area/address_line required, all sections shown, guest + COD on, min 0, notes off)',
    cs.CHECKOUT_DEFAULTS.checkout_email_mode === 'optional'
    && cs.CHECKOUT_DEFAULTS.checkout_village_mode === 'optional'
    && cs.CHECKOUT_DEFAULTS.checkout_area_mode === 'required'
    && cs.CHECKOUT_DEFAULTS.checkout_address_line_mode === 'required'
    && cs.CHECKOUT_DEFAULTS.checkout_loyalty_visible === '1'
    && cs.CHECKOUT_DEFAULTS.checkout_show_order_summary === '1'
    && cs.CHECKOUT_DEFAULTS.checkout_show_reassurance === '1'
    && cs.CHECKOUT_DEFAULTS.checkout_show_review === '1'
    && cs.CHECKOUT_DEFAULTS.checkout_show_prefill_note === '1'
    && cs.CHECKOUT_DEFAULTS.checkout_guest_allowed === '1'
    && cs.CHECKOUT_DEFAULTS.checkout_cod_allowed === '1'
    && cs.CHECKOUT_DEFAULTS.checkout_min_order_amount === '0'
    && cs.CHECKOUT_DEFAULTS.checkout_order_notes_enabled === '0');
  check('lib: normalize fills missing keys with defaults, drops unknown keys, rejects bad modes, clamps the minimum to 0..1000000',
    (() => {
      const n = cs.normalizeCheckoutSettings({ checkout_email_mode: 'HIDDEN', checkout_min_order_amount: '99999999', checkout_area_mode: 'bogus', forged_key: '1' });
      return n.checkout_email_mode === 'hidden' && n.checkout_min_order_amount === '1000000'
        && n.checkout_area_mode === 'required' && n.checkout_village_mode === 'optional'
        && !('forged_key' in n);
    })());
  check('lib: viewModel turns raw settings into the view contract (modes as words, toggles as booleans, minimum as a number)',
    (() => {
      const vm = cs.viewModel({ checkout_email_mode: 'hidden', checkout_cod_allowed: '0', checkout_min_order_amount: '500' });
      return vm.emailMode === 'hidden' && vm.codAllowed === false && vm.minOrderAmount === 500
        && vm.villageMode === 'optional' && vm.guestAllowed === true && vm.orderNotesEnabled === false;
    })());
  check('lib: meetsMinOrder — 0 means no minimum; otherwise subtotal (before discount/delivery) must reach it, shortBy is the gap',
    cs.meetsMinOrder(990, {}).ok === true
    && cs.meetsMinOrder(990, { checkout_min_order_amount: '500' }).ok === true
    && cs.meetsMinOrder(990, { checkout_min_order_amount: '1000' }).ok === false
    && cs.meetsMinOrder(990, { checkout_min_order_amount: '1000' }).shortBy === 10);
  check('lib: cleanOrderNotes drops the note when disabled (even if posted), trims + caps at 500 chars when enabled',
    cs.cleanOrderNotes('  hello  ', {}) === ''
    && cs.cleanOrderNotes('  hello  ', { checkout_order_notes_enabled: '1' }) === 'hello'
    && cs.cleanOrderNotes('x'.repeat(600), { checkout_order_notes_enabled: '1' }).length === 500);
  check('lib: sanitizeCheckoutSettingsForm saves exactly the 13 keys, validates modes, clamps the minimum, checkboxes are 1 only when checked',
    (() => {
      const pairs = cs.sanitizeCheckoutSettingsForm({ checkout_email_mode: 'required', checkout_min_order_amount: 'abc', checkout_cod_allowed: '1' });
      const map = Object.fromEntries(pairs);
      return pairs.length === 13 && map.checkout_email_mode === 'required'
        && map.checkout_min_order_amount === '0' && map.checkout_cod_allowed === '1'
        && map.checkout_guest_allowed === '0' && map.checkout_order_notes_enabled === '0';
    })());

  // ---------- 2. Must-stay-required: NO toggle anywhere ----------
  check('must-required: fieldMode answers required for all six, whatever settings are passed (even a forged hidden mode)',
    cs.MUST_REQUIRED_FIELDS.length === 6
    && cs.MUST_REQUIRED_FIELDS.every((f) => cs.fieldMode({ [`checkout_${f}_mode`]: 'hidden' }, f) === 'required'));
  check('must-required: no checkout setting key mentions customer_name, phone, district, delivery_area, payment_method or transaction_id',
    cs.MUST_REQUIRED_FIELDS.every((f) => !cs.CHECKOUT_SETTING_KEYS.some((k) => k.includes(f))));
  check('must-required: the admin form has no input/select for any of those six fields',
    cs.MUST_REQUIRED_FIELDS.every((f) => !adminSettingsEjs.includes(`checkout_${f}_mode`) && !adminSettingsEjs.includes(`name="checkout_${f}`)));
  check('must-required: lib/checkout.js never reads a mode for them (validateCheckoutFields has no fieldMode call with those names)',
    !/fieldMode\(settings, '(customer_name|phone|district|delivery_area|payment_method|transaction_id)'\)/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'checkout.js'), 'utf8')));

  // ---------- 3. lib/checkout.js validateCheckoutFields — settings matrix ----------
  const bodyNoEmail = Object.assign({}, validBody, { email: '' });
  const bodyNoVillage = Object.assign({}, validBody, { village: '' });
  const bodyNoArea = Object.assign({}, validBody, { area: '' });
  const bodyNoLine = Object.assign({}, validBody, { address_line: '' });
  check('server: no settings = today\'s behaviour (valid body passes; empty area with a district fails — the client already required it)',
    co.validateCheckoutFields(validBody).ok === true
    && co.validateCheckoutFields(bodyNoArea).ok === false
    && co.validateCheckoutFields(bodyNoArea).errors.area === 'Choose your area / thana.');
  check('server: email hidden -> never validated (bad email passes); email required -> empty fails; email optional -> bad format fails, empty passes',
    co.validateCheckoutFields(Object.assign({}, validBody, { email: 'not-an-email' }), { checkout_email_mode: 'hidden' }).ok === true
    && co.validateCheckoutFields(bodyNoEmail, { checkout_email_mode: 'required' }).ok === false
    && co.validateCheckoutFields(bodyNoEmail, { checkout_email_mode: 'required' }).errors.email === 'Enter your email address.'
    && co.validateCheckoutFields(Object.assign({}, validBody, { email: 'bad' }), { checkout_email_mode: 'optional' }).ok === false
    && co.validateCheckoutFields(bodyNoEmail, { checkout_email_mode: 'optional' }).ok === true);
  // fix/checkout-merge-address-village: the village mode is
  // INERT — it never fails a form any more. Only the
  // address_line mode governs the merged field (last line:
  // village Required + address_line Required + empty line
  // still fails — via the address_line rule, not village).
  check('server: the village mode is INERT — village required/hidden/optional never fail a form; only the address_line mode governs the merged field',
    co.validateCheckoutFields(bodyNoVillage, { checkout_village_mode: 'required' }).ok === true
    && co.validateCheckoutFields(bodyNoVillage, { checkout_village_mode: 'hidden' }).ok === true
    && co.validateCheckoutFields(bodyNoVillage, { checkout_village_mode: 'optional' }).ok === true
    && co.validateCheckoutFields(validBody, { checkout_village_mode: 'required' }).ok === true
    && co.validateCheckoutFields(bodyNoLine, { checkout_village_mode: 'required', checkout_address_line_mode: 'required' }).ok === false);
  check('server: area optional/hidden -> empty area passes with a district; address_line optional/hidden -> empty line passes',
    co.validateCheckoutFields(bodyNoArea, { checkout_area_mode: 'optional' }).ok === true
    && co.validateCheckoutFields(bodyNoArea, { checkout_area_mode: 'hidden' }).ok === true
    && co.validateCheckoutFields(bodyNoLine, { checkout_address_line_mode: 'optional' }).ok === true
    && co.validateCheckoutFields(bodyNoLine, { checkout_address_line_mode: 'hidden' }).ok === true);
  check('server: name + phone + district can never be relaxed — empty name / bad phone / unknown district still fail under every mode',
    co.validateCheckoutFields(Object.assign({}, validBody, { customer_name: '' }), { checkout_email_mode: 'hidden', checkout_area_mode: 'hidden', checkout_address_line_mode: 'hidden' }).ok === false
    && co.validateCheckoutFields(Object.assign({}, validBody, { phone: 'bad' }), { checkout_email_mode: 'hidden' }).ok === false
    && co.validateCheckoutFields(Object.assign({}, validBody, { district: 'Nowhere' }), { checkout_area_mode: 'hidden' }).ok === false);

  // ---------- 4. EJS renders — each toggle changes the checkout ----------
  const defHtml = await renderCheckout();
  check('render defaults: email + area + merged house-line all present, NO village field, summary + reassurance + review present, no notes field, Place Order enabled',
    defHtml.includes('id="email" name="email"') && !defHtml.includes('id="village" name="village"')
    && defHtml.includes('<select name="area" id="area"') && defHtml.includes('id="address_line"')
    && defHtml.includes('House / Road / Landmark & Village')
    && defHtml.includes('class="checkout-summary"') && defHtml.includes('checkout-reassure')
    && defHtml.includes('id="checkout-section-review"') && !defHtml.includes('checkout-section-notes')
    && !defHtml.includes('Minimum order amount is') && defHtml.includes('class="btn-primary btn-place-order">Place Order'));
  const hiddenHtml = await renderCheckout({}, {
    checkout_email_mode: 'hidden', checkout_village_mode: 'hidden',
    checkout_area_mode: 'hidden', checkout_address_line_mode: 'hidden',
  });
  check('render hidden: email + area + house-line inputs are ALL absent from the checkout form (no hidden inputs left behind); the village field is absent in every mode',
    (() => {
      const formBlock = (hiddenHtml.match(/<form action="\/checkout"[\s\S]*?<\/form>/) || [''])[0];
      return !formBlock.includes('id="email"') && !formBlock.includes('id="village"')
        && !formBlock.includes('id="area"') && !formBlock.includes('id="address_line"')
        && !formBlock.includes('name="email"') && !formBlock.includes('name="village"')
        && !formBlock.includes('name="area"') && !formBlock.includes('name="address_line"');
    })());
  const villageHiddenOnlyHtml = await renderCheckout({}, { checkout_village_mode: 'hidden' });
  check('render village-hidden alone: the merged address field is STILL there (the village mode no longer changes checkout rendering)',
    villageHiddenOnlyHtml.includes('id="address_line"') && villageHiddenOnlyHtml.includes('House / Road / Landmark & Village')
    && !villageHiddenOnlyHtml.includes('id="village"'));
  const reqHtml = await renderCheckout({}, { checkout_email_mode: 'required', checkout_village_mode: 'required' });
  check('render required: email carries the required attribute; the village mode adds NO village field and NO required village — house-line is required by default',
    /id="email"[^>]*required/.test(reqHtml) && !reqHtml.includes('id="village"')
    && /id="address_line"[^>]*required/.test(defHtml));
  const optHtml = await renderCheckout({}, { checkout_address_line_mode: 'optional', checkout_area_mode: 'optional' });
  check('render optional: house-line + area lose required and gain the (optional) label',
    !/id="address_line"[^>]*required/.test(optHtml)
    && optHtml.includes('House / Road / Landmark & Village <span class="field-optional">(optional)</span>')
    && optHtml.includes('Area / Thana <span class="field-optional">(optional)</span>'));
  const noSectionsHtml = await renderCheckout({}, {
    checkout_show_order_summary: '0', checkout_show_reassurance: '0', checkout_show_review: '0',
  });
  check('render sections off: Order Summary box + reassurance + Review section are ALL absent',
    !noSectionsHtml.includes('class="checkout-summary"') && !noSectionsHtml.includes('checkout-reassure')
    && !noSectionsHtml.includes('id="checkout-section-review"'));
  const noPrefillHtml = await renderCheckout({
    form: Object.assign({}, guestForm, { customer_name: 'Rohim Uddin' }),
    prefill: { name: 'Rohim Uddin' }, isLoggedIn: true,
  }, { checkout_show_prefill_note: '0' });
  check('render prefill note off: "Signed in as" is absent even for a logged-in customer with a prefill',
    !noPrefillHtml.includes('checkout-prefill-note') && !noPrefillHtml.includes('Signed in as'));
  const prefillOnHtml = await renderCheckout({
    form: Object.assign({}, guestForm, { customer_name: 'Rohim Uddin' }),
    prefill: { name: 'Rohim Uddin' }, isLoggedIn: true,
  }, {});
  check('render prefill note on (default): "Signed in as" shows for a logged-in customer',
    prefillOnHtml.includes('Signed in as <strong>Rohim Uddin</strong>'));
  const loyaltyOffHtml = await renderCheckout({
    isLoggedIn: true, pointsBalance: 250, pointsValue: 20,
  }, { checkout_loyalty_visible: '0' });
  check('render loyalty hidden: the points redeem box is absent even with a 250-point balance',
    !loyaltyOffHtml.includes('id="checkout-section-points"'));
  const loyaltyOnHtml = await renderCheckout({
    isLoggedIn: true, pointsBalance: 250, pointsValue: 20,
  }, {});
  check('render loyalty shown (default): the points redeem box shows with a balance',
    loyaltyOnHtml.includes('id="checkout-section-points"') && loyaltyOnHtml.includes('id="redeem_points"'));
  const notesHtml = await renderCheckout({}, { checkout_order_notes_enabled: '1' });
  check('render notes on: optional Order Notes textarea renders (maxlength 500) before Place Order',
    notesHtml.includes('id="checkout-section-notes"') && notesHtml.includes('name="order_notes"')
    && notesHtml.includes('maxlength="500"')
    && notesHtml.indexOf('checkout-section-notes') < notesHtml.indexOf('btn-place-order'));
  const minHtml = await renderCheckout({}, { checkout_min_order_amount: '2000' });
  check('render min-order (subtotal 990 < 2000): notice shows the gap (add ৳1,010 more) and Place Order is disabled',
    minHtml.includes('Minimum order amount is ৳2,000') && minHtml.includes('add ৳1,010 more')
    && /class="btn-primary btn-place-order" disabled>Place Order/.test(minHtml));
  const minOkHtml = await renderCheckout({}, { checkout_min_order_amount: '500' });
  check('render min-order met (subtotal 990 >= 500): no notice, Place Order enabled',
    !minOkHtml.includes('Minimum order amount is') && minOkHtml.includes('class="btn-primary btn-place-order">Place Order'));
  check('render: checkout inlines window.CHECKOUT_SETTINGS with the modes + minimum + subtotal for the client JS',
    defHtml.includes('window.CHECKOUT_SETTINGS = {"emailMode":"optional","areaMode":"required","addressLineMode":"required","minOrderAmount":0,"subtotal":990}')
    && minHtml.includes('"minOrderAmount":2000'));

  // ---------- 5. public/js/checkout.js — client mirrors the server ----------
  const get = (values) => (name) => (values[name] === undefined ? '' : values[name]);
  const full = { customer_name: 'Rohim', email: 'rohim@example.com', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi', address_line: 'House 12, Road 5', village: 'Rampura Village', payment_method: 'Cash on Delivery' };
  cj.configureCheckoutSettings({});
  check('js: defaults (no settings) — valid form validates, empty area with a district errors, empty village never errors (no village rule any more)',
    cj.validateField('area', get(Object.assign({}, full, { area: '' }))) === 'Choose your area / thana.'
    && cj.validateField('village', get(Object.assign({}, full, { village: '' }))) === ''
    && cj.validateField('email', get(Object.assign({}, full, { email: '' }))) === '');
  cj.configureCheckoutSettings({ emailMode: 'hidden', villageMode: 'required', areaMode: 'hidden', addressLineMode: 'optional' });
  check('js: modes applied — hidden email never errors (even bad), required village mode errors NOTHING (inert), hidden area never errors, optional house-line never errors',
    cj.validateField('email', get(Object.assign({}, full, { email: 'bad' }))) === ''
    && cj.validateField('village', get(Object.assign({}, full, { village: '' }))) === ''
    && cj.validateField('area', get(Object.assign({}, full, { area: '' }))) === ''
    && cj.validateField('address_line', get(Object.assign({}, full, { address_line: '' }))) === '');
  cj.configureCheckoutSettings({ emailMode: 'required' });
  check('js: required email errors when empty, passes when valid',
    cj.validateField('email', get(Object.assign({}, full, { email: '' }))) === 'Enter your email address.'
    && cj.validateField('email', get(full)) === '');
  cj.configureCheckoutSettings({});
  check('js: name/phone/district/transaction_id have no mode — bad phone and COD-without-Txn-ID still error after configure',
    cj.validateField('phone', get(Object.assign({}, full, { phone: 'bad' }))) !== ''
    && cj.validateField('transaction_id', get(Object.assign({}, full, { payment_method: 'bKash', transaction_id: '' }))) !== '');
  check('js: exposes configureCheckoutSettings on window.GoinceCheckout and in module.exports',
    /configureCheckoutSettings: configureCheckoutSettings,/.test(checkoutJsSrc)
    && typeof cj.configureCheckoutSettings === 'function');
  // validateForm + min-order with a minimal fake DOM, run through
  // a vm sandbox exactly like test-checkout.js section 10 (the
  // module-level `doc` is only defined in a browser/vm context —
  // a plain Node require leaves it undefined and init() crashes
  // building the pickers).
  const vm = require('vm');
  function fakeEl() {
    const el = {
      value: '', textContent: '', innerHTML: '', disabled: false, style: {}, dataset: {},
      options: [], selectedIndex: 0, _attrs: {}, _listeners: {}, _classes: new Set(),
      classList: {
        add(c) { el._classes.add(c); },
        remove(c) { el._classes.delete(c); },
        contains(c) { return el._classes.has(c); },
      },
      setAttribute(k, v) { el._attrs[k] = String(v); },
      getAttribute(k) { return el._attrs[k] === undefined ? null : el._attrs[k]; },
      addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
      fire(t, ev) { (el._listeners[t] || []).forEach((fn) => fn(ev || {})); },
      focus() {},
    };
    return el;
  }
  function fakeDocWith(values) {
    const els = {};
    ['customer_name', 'email', 'phone', 'district', 'area', 'address_line', 'txn-input', 'delivery_area', 'payment_method', 'place-order-hint'].forEach((id) => { els[id] = fakeEl(); });
    ['customer_name-msg', 'email-msg', 'phone-msg', 'district-msg', 'area-msg', 'address_line-msg', 'transaction_id-msg'].forEach((id) => { els[id] = fakeEl(); });
    const form = fakeEl(); const btn = fakeEl();
    Object.entries(values).forEach(([k, v]) => { if (els[k]) els[k].value = v; });
    els.area.setAttribute('data-selected', values.area || '');
    els.payment_method.options = [{ value: 'Cash on Delivery', dataset: {} }];
    els.payment_method.selectedIndex = 0;
    els.delivery_area.options = [{ value: 'inside_dhaka', dataset: { charge: '60' } }];
    els.delivery_area.selectedIndex = 0;
    els.delivery_area.value = 'inside_dhaka';
    return {
      els, form, btn, readyState: 'complete',
      querySelector(sel) { return sel === '.checkout-form' ? form : sel === '.btn-place-order' ? btn : null; },
      querySelectorAll() { return []; },
      getElementById(id) { return els[id] || null; },
      createElement() { return fakeEl(); },
      addEventListener() {},
    };
  }
  function bootInSandbox(doc, settings) {
    const sandbox = {
      BD_DISTRICTS: { districts: DISTRICTS, areas: AREAS },
      CHECKOUT_SETTINGS: settings,
      document: doc,
      updateTotal() {},
    };
    sandbox.window = sandbox;
    vm.runInNewContext(checkoutJsSrc, sandbox);
    return sandbox.GoinceCheckout;
  }
  const minDoc = fakeDocWith(full);
  const minGC = bootInSandbox(minDoc, { emailMode: 'optional', areaMode: 'required', addressLineMode: 'required', minOrderAmount: 2000, subtotal: 990 });
  const minInst = minGC.booted;
  const minResult = minInst.validateForm(true);
  check('js dom: below-minimum subtotal keeps Place Order disabled with the minimum hint, even with every field valid',
    minResult.valid === false && minResult.errors.min_order === 'Minimum order amount is ৳2000 — add ৳1010 more to place this order.'
    && minDoc.btn.disabled === true && minDoc.els['place-order-hint'].textContent.includes('Minimum order amount'));
  const okDoc = fakeDocWith(full);
  const okGC = bootInSandbox(okDoc, { emailMode: 'optional', areaMode: 'required', addressLineMode: 'required', minOrderAmount: 500, subtotal: 990 });
  const okInst = okGC.booted;
  check('js dom: minimum met (990 >= 500) — the same valid form validates and Place Order enables',
    okInst.validateForm(true).valid === true && okDoc.btn.disabled === false);
  cj.configureCheckoutSettings({});

  // ---------- 6. Admin panel — settings form + save path (source) ----------
  check('admin ejs: the Checkout section exists with English labels (fields, sections, rules)',
    adminSettingsEjs.includes('🛒 Checkout — Fields, Sections &amp; Rules')
    && adminSettingsEjs.includes('Checkout Fields — Required / Optional / Hidden')
    && adminSettingsEjs.includes('Checkout Sections — Show / Hide')
    && adminSettingsEjs.includes('Checkout Rules'));
  // fix/settings-clear-professional: the village select is GONE from the
  // admin form on purpose — the checkout page has ONE merged address field
  // since PR #108, governed by the address_line mode; the village mode key
  // is stored but inert in lib/checkout-settings.js. Three selects remain.
  check('admin ejs: the three remaining field-mode selects exist (email, area, house-line) with Required/Optional/Hidden options generated by the _copt helper — and the dead village select is gone',
    ['checkout_email_mode', 'checkout_area_mode', 'checkout_address_line_mode']
      .every((k) => adminSettingsEjs.includes(`name="${k}"`))
    && !adminSettingsEjs.includes('name="checkout_village_mode"')
    && adminSettingsEjs.includes("['required', 'optional', 'hidden'].map((m) =>"));
  check('admin ejs: all eight show/hide + rule controls exist (summary, reassurance, review, prefill note, loyalty, guest, COD, min amount, notes)',
    ['checkout_show_order_summary', 'checkout_show_reassurance', 'checkout_show_review', 'checkout_show_prefill_note', 'checkout_loyalty_visible', 'checkout_guest_allowed', 'checkout_cod_allowed', 'checkout_min_order_amount', 'checkout_order_notes_enabled']
      .every((k) => adminSettingsEjs.includes(`name="${k}"`)));
  check('admin ejs: the always-required fields are named in the hint (no toggle is offered for them)',
    adminSettingsEjs.includes('Full Name, Phone Number, District, Delivery Area, Payment Method and Transaction ID are always required'));
  // (fix/product-delivery-controls): the 13 checkout keys are still
  // read as one contiguous run — now followed by the 10
  // product_delivery_* keys in the same IN list — and the render
  // passes checkout, then productDelivery (the old adminOps
  // lockout local is gone — see fix/customer-login-progressive-lockout).
  check('admin routes: GET /settings reads all 13 checkout keys and passes a checkout object to the view',
    adminRoutes.includes("'checkout_email_mode', 'checkout_village_mode', 'checkout_area_mode', 'checkout_address_line_mode', 'checkout_loyalty_visible', 'checkout_show_order_summary', 'checkout_show_reassurance', 'checkout_show_review', 'checkout_show_prefill_note', 'checkout_guest_allowed', 'checkout_cod_allowed', 'checkout_min_order_amount', 'checkout_order_notes_enabled'")
    && adminRoutes.includes('for (const k of cs.CHECKOUT_SETTING_KEYS)')
    // The old Admin Ops lockout local (adminOps) is gone with the
    // fixed scheme — the checkout object now sits next to
    // productDelivery in the render locals (see
    // fix/customer-login-progressive-lockout).
    && /checkout,\n    productDelivery,\n/.test(adminRoutes)
    && !adminRoutes.includes('adminOps'));
  check('admin routes: POST /settings saves the checkout keys through sanitizeCheckoutSettingsForm and re-reads them for the re-render',
    adminRoutes.includes('...cs.sanitizeCheckoutSettingsForm(req.body)')
    && adminRoutes.includes('const checkout = await cs.getCheckoutSettings(db);'));
  check('admin routes: lib/checkout-settings.js is required in routes/admin.js',
    adminRoutes.includes("const cs = require('../lib/checkout-settings');"));

  // ---------- 7. Wiring — shop routes, boot column, sql, order page ----------
  check('shop routes: GET /checkout loads the checkout settings, redirects guests to /login when guest checkout is off, and passes checkoutSettings to the view',
    shopRoutes.includes("checkoutSettings = await cs.getCheckoutSettings(db)")
    && shopRoutes.includes("if (!cs.isOn(checkoutSettings, 'checkout_guest_allowed') && !req.session.userId)")
    && shopRoutes.includes("checkoutSettings: cs.viewModel(checkoutSettings)"));
  check('shop routes: COD is the global switch AND the per-product flag combined (view + error render)',
    shopRoutes.includes('flags.codAllowed && cs.isOn(checkoutSettings, \'checkout_cod_allowed\')')
    && shopRoutes.includes('Cash on Delivery is currently turned off'));
  check('shop routes: min-order is enforced at POST time (not only on the page) and the field modes reach validateCheckoutFields',
    shopRoutes.includes('const minCheck = cs.meetsMinOrder(subtotal, checkoutSettings);')
    && shopRoutes.includes('validateCheckoutFields({ customer_name, email, phone, district, area, address_line, village, address: fullAddress }, checkoutSettings)'));
  check('shop routes: order notes are cleaned through the settings and stored as orders.customer_notes (never when disabled)',
    shopRoutes.includes('const orderNotes = cs.cleanOrderNotes(req.body.order_notes, checkoutSettings);')
    && shopRoutes.includes('points_discount, customer_notes'));
  check('shop routes: updateTotal in the view guards total-display (the summary box can be hidden now)',
    checkoutEjs.includes("const totalEl = document.getElementById('total-display');\n    if (totalEl) totalEl.textContent = fmtTk(total);"));
  check('boot: server.js auto-creates orders.customer_notes on boot (no manual ALTER)',
    serverSrc.includes("['customer_notes', 'TEXT DEFAULT NULL']"));
  check('sql: sql/checkout_admin_controls.sql documents the column + all 13 keys with their defaults',
    checkoutSettingsSql.includes('ALTER TABLE orders ADD COLUMN customer_notes TEXT DEFAULT NULL')
    && checkoutSettingsSql.includes('checkout_min_order_amount')
    && checkoutSettingsSql.includes('There is deliberately NO key for customer_name'));
  check('admin order page: the stored note shows on the admin order details (Billed To) when present',
    orderDetailsEjs.includes("<% if (order.customer_notes) { %><p><span>Order Notes</span><%= order.customer_notes %></p><% } %>"));

  // ---------- 8. Route E2E: real shop routes on a stubbed DB ----------
  const dbPath = require.resolve('../config/db');
  const CSRF_TOKEN = 'test-csrf-token-checkout-controls';
  const testSession = { cart: [], csrfToken: CSRF_TOKEN };
  const products = {
    3: { id: 3, name: 'BINBOND 2521 Watch', price: 990, image: 'watch.jpg', stock: 15, free_shipping: 1, category_id: 2 },
    5: { id: 5, name: 'MLSM-202 Sewing Machine', price: 1250, image: 'sew.jpg', stock: 16, free_shipping: 0, category_id: 2 },
  };
  const orderInserts = [];
  let checkoutRows = [];
  function setCheckoutSettings(obj) {
    checkoutRows = Object.entries(obj || {}).map(([k, v]) => ({ setting_key: k, setting_value: String(v) }));
  }
  const dbStub = {
    query: async (sql, params) => {
      if (/allow_backorder/.test(sql)) return [[{ allow_backorder: 0 }]];
      if (/SELECT stock FROM products WHERE id = \?/.test(sql)) {
        const p = products[params[0]];
        return [[{ stock: p ? p.stock : 0 }]];
      }
      if (/SELECT DISTINCT category_id FROM products WHERE id IN/.test(sql)) return [[{ category_id: 2 }]];
      if (/FROM products p WHERE p\.category_id IN/.test(sql)) return [[Object.assign({}, products[5])]];
      if (/FROM products WHERE stock > 0/.test(sql)) return [[Object.assign({}, products[3])]];
      if (/FROM products WHERE id = \?/.test(sql)) {
        const p = products[params[0]];
        return [p ? [p] : []];
      }
      if (/FROM product_variants WHERE id = \? AND product_id = \?/.test(sql)) return [[]];
      if (/product_variant_attributes/.test(sql)) return [[]];
      if (/FROM product_options WHERE id = \? AND product_id = \?/.test(sql)) return [[]];
      if (/SELECT DISTINCT product_id FROM product_variants WHERE product_id IN/.test(sql)) return [[]];
      if (/SELECT DISTINCT product_id FROM product_options WHERE product_id IN/.test(sql)) return [[]];
      if (/free_shipping, cod_allowed/.test(sql)) {
        const rows = (params || []).map((id) => products[id]).filter(Boolean)
          .map((p) => ({ id: p.id, free_shipping: p.free_shipping, cod_allowed: 1 }));
        return [rows];
      }
      if (/FROM users WHERE id = \?/.test(sql)) {
        return [[{ name: 'Rohim Uddin', email: 'rohim@example.com', phone: '01814697896', address: 'House 12, Road 5, Rampura Village, Dhanmondi, Dhaka' }]];
      }
      if (/FROM users WHERE email = \?/.test(sql)) return [[]];
      if (/FROM orders WHERE id = \?/.test(sql)) {
        return [[{ id: 42, user_id: null, customer_name: 'Rohim Uddin', email: 'rohim@example.com', phone: '01814697896', address: 'House 12, Road 5, Dhanmondi, Dhaka', total_amount: 1990 }]];
      }
      if (/FROM order_items WHERE order_id = \?/.test(sql)) {
        return [[{ product_id: 3, product_name: 'BINBOND 2521 Watch', price: 990, quantity: 1 }]];
      }
      if (/FROM settings/.test(sql)) {
        if ((params || []).includes('checkout_email_mode')) return [checkoutRows];
        if ((params || []).includes('loyalty_enabled')) return [[]];
        if (/delivery_charge_inside/.test(sql)) {
          return [[
            { setting_key: 'delivery_charge_inside', setting_value: '60' },
            { setting_key: 'delivery_charge_outside', setting_value: '120' },
          ]];
        }
        return [[]];
      }
      if (/FROM delivery_zones/.test(sql)) return [[]];
      if (/FROM payment_methods/.test(sql)) {
        return [[
          { method_name: 'bKash', number: '01814697896', payment_type: 'send_money', instructions: '' },
          { method_name: 'Nagad', number: '01814697896', payment_type: 'send_money', instructions: '' },
          { method_name: 'Rocket', number: '01814697896', payment_type: 'send_money', instructions: '' },
        ]];
      }
      return [[]];
    },
    getConnection: async () => ({
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
      query: async (sql, params) => {
        if (/INSERT INTO orders/.test(sql)) { orderInserts.push(params); return [{ insertId: 42 }]; }
        if (/INSERT INTO order_items/.test(sql)) return [{}];
        if (/UPDATE products SET stock/.test(sql)) return [{}];
        if (/UPDATE product_variants SET stock/.test(sql)) return [{}];
        if (/SELECT stock FROM products WHERE id/.test(sql)) return [[{ stock: 10 }]];
        if (/SELECT stock FROM product_variants WHERE id/.test(sql)) return [[{ stock: 5 }]];
        if (/INSERT INTO stock_history/.test(sql)) return [{}];
        return [[]];
      },
    }),
  };
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: dbStub };
  const { csrfProtection } = require('../lib/csrf');
  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = testSession;
    res.locals.userName = null; res.locals.userPhotoUrl = null; res.locals.cartCount = (testSession.cart || []).reduce((s, it) => s + it.quantity, 0);
    res.locals.siteSettings = {}; res.locals.shopPhone = '+8801814697896'; res.locals.paymentMethods = [];
    res.locals.assetUrl = (p) => p; res.locals.menuCategories = []; res.locals.menuById = {};
    res.locals.miniCart = testSession.cart || [];
    res.locals.miniCartSubtotal = res.locals.miniCart.reduce((s, it) => s + (Number(it.price) || 0) * it.quantity, 0);
    res.locals.miniCartDeliveryInside = 60; res.locals.miniCartDeliveryOutside = 120;
    res.locals.csrfToken = CSRF_TOKEN; res.locals.siteUrl = 'http://127.0.0.1';
    res.locals.siteLogoAbs = ''; res.locals.siteFaviconAbs = ''; res.locals.siteOgImageAbs = '';
    next();
  });
  app.use(csrfProtection);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use('/', require('../routes/shop'));
  function reqRaw(port, method, pathUrl, body) {
    return new Promise((resolve, reject) => {
      const headers = {};
      if (body !== null) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['Content-Length'] = Buffer.byteLength(body); }
      const req = http.request({ method, host: '127.0.0.1', port, path: pathUrl, headers }, (res) => {
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }));
      });
      req.on('error', reject);
      if (body !== null) req.write(body);
      req.end();
    });
  }
  const enc = (o) => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const freeItem = { cartKey: '3', id: 3, name: 'BINBOND 2521 Watch', price: 990, image: 'watch.jpg', quantity: 1, variantId: null, variantLabel: null, freeDelivery: true };
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  const goodPost = {
    _csrf: CSRF_TOKEN, customer_name: 'Rohim', email: 'rohim@example.com', phone: '01814697896',
    district: 'Dhaka', area: 'Dhanmondi', address_line: 'House 12, Road 5', village: 'Rampura Village',
    payment_method: 'Cash on Delivery', delivery_area: 'inside_dhaka',
  };
  try {
    // --- 8a. Guest checkout ON (default): guest sees the form.
    setCheckoutSettings({});
    delete testSession.userId;
    testSession.cart = [Object.assign({}, freeItem)];
    const guestOn = await reqRaw(port, 'GET', '/checkout', null);
    check('e2e guest ON (default): guest gets the checkout page (200, form renders)',
      guestOn.status === 200 && guestOn.body.includes('id="checkout-form"'));
    // --- 8b. Guest checkout OFF: guest GET -> login, guest POST -> login, no order.
    setCheckoutSettings({ checkout_guest_allowed: '0' });
    const guestOffGet = await reqRaw(port, 'GET', '/checkout', null);
    check('e2e guest OFF: guest GET /checkout redirects to /login (302)',
      guestOffGet.status === 302 && guestOffGet.headers.location === '/login');
    orderInserts.length = 0;
    const guestOffPost = await reqRaw(port, 'POST', '/checkout', enc(goodPost));
    check('e2e guest OFF: guest POST /checkout redirects to /login, no order is created',
      guestOffPost.status === 302 && guestOffPost.headers.location === '/login' && orderInserts.length === 0);
    // --- 8c. Guest OFF does not block logged-in customers.
    testSession.userId = 7;
    const loggedInOff = await reqRaw(port, 'GET', '/checkout', null);
    check('e2e guest OFF: a logged-in customer still gets the checkout page',
      loggedInOff.status === 200 && loggedInOff.body.includes('id="checkout-form"'));
    delete testSession.userId;
    // --- 8d. COD global OFF: no COD option on the page, COD POST is refused.
    setCheckoutSettings({ checkout_cod_allowed: '0' });
    const codOffGet = await reqRaw(port, 'GET', '/checkout', null);
    check('e2e COD OFF: the page shows NO Cash on Delivery option even though the products allow it',
      codOffGet.status === 200 && !codOffGet.body.includes('<option value="Cash on Delivery">Cash on Delivery</option>'));
    orderInserts.length = 0;
    const codOffPost = await reqRaw(port, 'POST', '/checkout', enc(goodPost));
    check('e2e COD OFF: a COD POST is refused with the error (no order created)',
      codOffPost.status === 200 && codOffPost.body.includes('Cash on Delivery is currently turned off') && orderInserts.length === 0);
    // --- 8e. Min order: below-minimum GET shows the notice + disabled button; POST is refused.
    setCheckoutSettings({ checkout_min_order_amount: '2000' });
    const minGet = await reqRaw(port, 'GET', '/checkout', null);
    check('e2e min-order: below-minimum GET shows the notice (add ৳1,010 more) and a disabled Place Order',
      minGet.status === 200 && minGet.body.includes('Minimum order amount is ৳2,000')
      && /class="btn-primary btn-place-order" disabled>Place Order/.test(minGet.body));
    orderInserts.length = 0;
    const minPost = await reqRaw(port, 'POST', '/checkout', enc(goodPost));
    check('e2e min-order: below-minimum POST is refused with the error (no order created)',
      minPost.status === 200 && minPost.body.includes('Minimum order amount is ৳2000') && orderInserts.length === 0);
    // --- 8f. Min order met: the order goes through.
    setCheckoutSettings({ checkout_min_order_amount: '500' });
    orderInserts.length = 0;
    const minOkPost = await reqRaw(port, 'POST', '/checkout', enc(goodPost));
    check('e2e min-order met (990 >= 500): the order is placed (order-success page, one insert)',
      minOkPost.status === 200 && orderInserts.length === 1 && minOkPost.body.includes('Order Placed Successfully!'));
    // --- 8g. Order notes ON: the note is stored with the order (15th insert param).
    setCheckoutSettings({ checkout_order_notes_enabled: '1' });
    testSession.cart = [Object.assign({}, freeItem)];
    orderInserts.length = 0;
    const notesOnPost = await reqRaw(port, 'POST', '/checkout', enc(Object.assign({}, goodPost, { order_notes: 'Leave with the guard' })));
    check('e2e notes ON: the note is stored with the order (customer_notes = "Leave with the guard")',
      notesOnPost.status === 200 && orderInserts.length === 1 && orderInserts[0][14] === 'Leave with the guard');
    // --- 8h. Order notes OFF: a posted note is dropped, never stored.
    setCheckoutSettings({});
    testSession.cart = [Object.assign({}, freeItem)];
    orderInserts.length = 0;
    const notesOffPost = await reqRaw(port, 'POST', '/checkout', enc(Object.assign({}, goodPost, { order_notes: 'Leave with the guard' })));
    check('e2e notes OFF: a posted note is dropped (customer_notes is null) and the order still places',
      notesOffPost.status === 200 && orderInserts.length === 1 && orderInserts[0][14] === null);
    // --- 8i. Hidden email + hidden area: the order still places (server never requires what is hidden).
    setCheckoutSettings({ checkout_email_mode: 'hidden', checkout_area_mode: 'hidden' });
    testSession.cart = [Object.assign({}, freeItem)];
    orderInserts.length = 0;
    const hiddenPost = await reqRaw(port, 'POST', '/checkout', enc({
      _csrf: CSRF_TOKEN, customer_name: 'Rohim', phone: '01814697896',
      district: 'Dhaka', address_line: 'House 12, Road 5',
      payment_method: 'Cash on Delivery', delivery_area: 'inside_dhaka',
    }));
    check('e2e hidden email + hidden area: the order places without email or area (address = house-line + district)',
      hiddenPost.status === 200 && orderInserts.length === 1 && orderInserts[0][4] === 'House 12, Road 5, Dhaka');
    // --- 8j. Required email: a POST without it is refused.
    setCheckoutSettings({ checkout_email_mode: 'required' });
    testSession.cart = [Object.assign({}, freeItem)];
    orderInserts.length = 0;
    const reqEmailPost = await reqRaw(port, 'POST', '/checkout', enc(Object.assign({}, goodPost, { email: '' })));
    check('e2e email required: a POST without an email is refused with the form error (no order created)',
      reqEmailPost.status === 200 && reqEmailPost.body.includes('Enter your correct name, address and a valid Bangladeshi mobile number') && orderInserts.length === 0);
    // --- 8k. Defaults again: a normal guest COD order places, note column is null.
    setCheckoutSettings({});
    testSession.cart = [Object.assign({}, freeItem)];
    orderInserts.length = 0;
    const defPost = await reqRaw(port, 'POST', '/checkout', enc(goodPost));
    check('e2e defaults: a normal guest COD order places exactly as before (total ৳990, customer_notes null)',
      defPost.status === 200 && orderInserts.length === 1 && orderInserts[0][11] === 990 && orderInserts[0][14] === null);
    check('e2e defaults: the stale separate village field in that POST is ignored — the stored address has no village segment',
      defPost.status === 200 && orderInserts.length === 1 && orderInserts[0][4] === 'House 12, Road 5, Dhanmondi, Dhaka');
  } finally {
    server.close();
    delete require.cache[dbPath];
    delete require.cache[require.resolve('../routes/shop')];
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) {
    console.log('Failures:');
    failures.forEach((f) => console.log(`  - ${f}`));
    process.exit(1);
  }
})().catch((err) => {
  console.error('TEST CRASH:', err);
  process.exit(1);
});
