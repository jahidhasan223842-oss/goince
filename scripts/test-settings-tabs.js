// Admin Settings tabs (fix/settings-organized-tabs + fix/settings-save-simplify
// + fix/settings-tabs-separate-again): the Admin > Settings page is
// ONE form split into seven tab panels — Shop, Payments, Checkout,
// Customers, Delivery, Messages, System — one panel visible at a
// time. (PR #137 merged Checkout + Delivery into Payments and added a
// sticky save bar at the top; donal asked for both reversed, so
// Checkout and Delivery are their own tabs again and the sticky bar
// is gone from Settings — Add / Edit Product keeps its own.) A Save
// button sits at the bottom of every panel, and saving returns to
// the SAME tab (hidden settings_tab field + server-side active tab).
// The Change Password form is still separate below it.
//
// Checks: EJS renders (full + old locals), the field-name snapshot
// (every input/select/textarea name that existed before the change
// still renders with the same name — none lost, none renamed, plus the
// one new hidden settings_tab field), all 7 tabs + their one-line
// descriptions, each section's
// content inside its correct panel, ONE form, the no-JS fallback
// (panels visible without JS; hiding is JS-only), the password form
// NOT nested inside the main form, CSS (existing admin palette only,
// reduced-motion, mobile wrap), and the REAL
// public/js/admin-settings-tabs.js IIFE in a stubbed DOM (vm sandbox
// — no jsdom in node_modules, same pattern as
// scripts/test-my-account-modal.js): click switching, hash select on
// load, unknown hash falls back to Shop, hashchange follows the
// back/forward buttons, no throw when the markup or history is
// missing.
//
// Run:  node scripts/test-settings-tabs.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const vm = require('vm');

const read = (p) => fs.readFileSync(p, 'utf8');
const renderFile = util.promisify(ejs.renderFile);
const settingsEjs = read(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'));
const tabsJs = read(path.join(__dirname, '..', 'public', 'js', 'admin-settings-tabs.js'));
const css = read(path.join(__dirname, '..', 'public', 'css', 'style.css'));
const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// ---------- Field-name snapshot ----------
// Snapshot of EVERY name="…" in views/admin/settings.ejs BEFORE this
// change (taken with grep on the pre-change file, base 11f50bf). The
// reorganization must not lose, add or rename a single one.
// feat/chat-login-admin-control: the 3 chat_login_* names are the
// Chat Login card on the Messages tab (its own form, pointed at by
// form="..." from inside the panel — see settings.ejs).
// fix/settings-clear-professional: checkout_village_mode is GONE on
// purpose — the village field no longer exists on the checkout page
// since the address merge (PR #108), so its dead mode row was removed
// from settings.ejs. The snapshot below is the pre-change list minus
// that one name, PLUS the 10 product_delivery_* names added by
// fix/product-delivery-controls, PLUS the hidden settings_tab field
// added by fix/settings-save-simplify (the tab a save returns to);
// every other name must still render.
const EXPECTED_NAMES = [
  'abandoned_cart_cooldown_hours',
  'abandoned_cart_email_enabled',
  'announcement_text',
  'back_in_stock_enabled',
  'backup_retention_days',
  'campaign_max_recipients',
  'campaigns_enabled',
  'checkout_address_line_mode',
  'checkout_area_mode',
  'checkout_cod_allowed',
  'checkout_email_mode',
  'checkout_guest_allowed',
  'checkout_loyalty_visible',
  'checkout_min_order_amount',
  'checkout_order_notes_enabled',
  'checkout_show_order_summary',
  'checkout_show_prefill_note',
  'checkout_show_reassurance',
  'chat_login_email',
  'chat_login_password',
  'chat_login_password_confirm',
  'checkout_show_review',
  'confirm_password',
  'courier_enabled',
  'courier_mode',
  'courier_provider',
  'current_password',
  'delivery_charge_inside',
  'delivery_charge_outside',
  'facebook_url',
  'favicon_file',
  'favicon_url',
  'footer_about',
  'footer_hours',
  'gateway_enabled',
  'gateway_mode',
  'gateway_provider',
  'gateway_store_id',
  'gateway_store_password',
  'hero_product_id',
  'hero_subtitle',
  'hero_title',
  'instagram_url',
  'logo_file',
  'logo_url',
  'messages_card',
  'loyalty_earn_per',
  'loyalty_enabled',
  'loyalty_max_redeem_taka',
  'loyalty_redeem_points',
  'loyalty_redeem_taka',
  'new_password',
  'og_file',
  'og_image_url',
  'order_status_email_enabled',
  'pathao_client_id',
  'pathao_client_secret',
  'pathao_password',
  'pathao_store_id',
  'pathao_username',
  'payment_mode',
  'price_drop_enabled',
  // fix/product-delivery-controls: the 10 product-page delivery
  // controls (Admin > Settings > Delivery, "Product Page Delivery
  // Info") — days, cut-off hour and show/hide flags.
  'product_delivery_cutoff_hour',
  'product_delivery_inside_max',
  'product_delivery_inside_min',
  'product_delivery_outside_max',
  'product_delivery_outside_min',
  'product_delivery_show_box',
  'product_delivery_show_charge',
  'product_delivery_show_countdown',
  'product_delivery_show_estimate',
  'product_delivery_show_picker',
  'push_enabled',
  'referral_enabled',
  'referral_reward_points',
  'settings_tab',
  'shop_address',
  'shop_email',
  'shop_phone',
  'sms_api_key',
  'sms_enabled',
  'sms_endpoint',
  'sms_order_status_enabled',
  'sms_provider',
  'sms_sender_id',
  'steadfast_api_key',
  'steadfast_secret_key',
  'vapid_private_key',
  'vapid_public_key',
  'whatsapp_access_token',
  'whatsapp_phone_number_id',
  'whatsapp_template_name', 'whatsapp_number', 'whatsapp_float_enabled',
  'live_chat_enabled', 'control_source', 'chat_service_url', 'chat_service_secret',
  'winback_days',
  'winback_discount_percent',
  'winback_enabled',
  'youtube_url',
  // All messaging keys (Admin > Settings > Messages cards).
  'chat_alert_email',
  'chat_telegram_bot_token',
  'chat_telegram_chat_id',
  'chat_turn_api_token',
  'chat_turn_enabled',
  'chat_turn_key_id',
  'chat_widget_api_secret',
  'clear_chat_telegram_bot_token',
  'clear_chat_turn_api_token',
  'clear_chat_widget_api_secret',
  'clear_email_pass',
  'clear_instagram_access_token',
  'clear_messenger_access_token',
  'clear_sms_api_key',
  'clear_vapid_private_key',
  'clear_whatsapp_access_token',
  'email_pass',
  'email_smtp_host',
  'email_smtp_port',
  'email_user',
  'instagram_access_token',
  'instagram_username',
  'line_id',
  'messenger_access_token',
  'messenger_page_id',
];

const TABS = [
  { id: 'shop', label: 'Shop', desc: 'Logo, shop details and homepage hero.' },
  { id: 'payments', label: 'Payments', desc: 'How customers pay: Cash on Delivery, mobile banking numbers, and the online gateway.' },
  { id: 'checkout', label: 'Checkout', desc: 'What the checkout page shows, asks for and requires.' },
  { id: 'customers', label: 'Customers', desc: 'Loyalty points, referrals, win-back offers and customer emails.' },
  { id: 'delivery', label: 'Delivery', desc: 'Delivery charges, courier booking and the product page delivery box.' },
  { id: 'messages', label: 'Messages', desc: 'Live chat, WhatsApp button, SMS and WhatsApp invoices. Each card saves only itself.' },
  { id: 'system', label: 'System', desc: 'Database backups and the server process.' },
];

// Distinctive markers that must sit inside the named panel.
const PANEL_MARKERS = {
  shop: ['name="logo_file"', 'name="shop_phone"', 'name="hero_title"', 'Shop Information'],
  // Payments holds the gateway only now — checkout controls and the
  // delivery sections are their own tabs again.
  payments: ['name="payment_mode"', 'name="gateway_store_id"', 'Mobile Banking Numbers', '/admin/payment-methods'],
  checkout: ['name="checkout_email_mode"', 'name="checkout_min_order_amount"', 'Checkout Fields',
    'name="checkout_show_order_summary"', 'name="checkout_cod_allowed"'],
  customers: ['name="loyalty_enabled"', 'name="winback_days"', 'Loyalty, Referrals'],
  delivery: ['name="delivery_charge_inside"', 'name="delivery_charge_outside"', 'name="courier_provider"',
    'name="steadfast_api_key"', '/admin/delivery-zones', 'Courier API', 'Product Page Delivery Info',
    'name="product_delivery_inside_min"', 'name="product_delivery_show_picker"'],
  messages: ['name="sms_provider"', 'name="whatsapp_phone_number_id"', 'SMS Notifications', 'WhatsApp Invoice Sending', 'name="vapid_public_key"', 'name="chat_turn_key_id"', 'name="email_pass"'],
  system: ['name="backup_retention_days"', 'Database Backups'],
};

const adminBaseLocals = {
  siteName: 'Goince', siteSettings: {}, theme: 'light', csrfToken: 'test-csrf',
  adminEmail: 'admin@goince.com', adminRole: 'Owner', adminPermissions: null,
  adminNotifications: { pendingOrders: 1, phoneQueue: 2, unreadMessages: 0, pendingReviews: 0, openOrders: 2, unreadChats: 3, pendingReturns: 1, total: 7 },
  adminCurrentPath: '/admin/dashboard', searchQuery: '',
};
const settingsLocals = {
  shopPhone: '+8801814697896', deliveryChargeInside: 60, deliveryChargeOutside: 120,
  heroTitle: '', heroSubtitle: '', announcementText: '', shopAddress: '', facebookUrl: '',
  heroProductId: '', footerAbout: '', shopEmail: '', footerHours: '', youtubeUrl: '', instagramUrl: '',
  paymentMode: 'manual', gatewayProvider: 'none', gatewayEnabled: '0', gatewayStoreId: '',
  gatewayMode: 'sandbox', gatewayPasswordSet: false,
  courierProvider: 'none', courierEnabled: '0', courierMode: 'sandbox',
  courierSteadfastKeySet: false, courierPathaoSecretSet: false, courierPathaoPasswordSet: false,
  pathaoClientId: '', pathaoUsername: '', pathaoStoreId: '',
  whatsappPhoneNumberId: '', whatsappTokenSet: false, whatsappTemplateName: 'invoice_pdf',
  logoUrl: '/icons/icon-192.png', faviconUrl: '/icons/icon-192.png', ogImageUrl: '/icons/icon-512.png',
  retention: { loyalty_enabled: '1', loyalty_earn_per: '100', loyalty_redeem_points: '100', loyalty_redeem_taka: '10', loyalty_max_redeem_taka: '500', referral_enabled: '1', referral_reward_points: '200', winback_enabled: '1', winback_days: '60', winback_discount_percent: '10', order_status_email_enabled: '1', back_in_stock_enabled: '1', price_drop_enabled: '1', abandoned_cart_email_enabled: '1', abandoned_cart_cooldown_hours: '24', campaigns_enabled: '0', campaign_max_recipients: '200', push_enabled: '0', vapid_public_key: '', vapidPrivateKeySet: false },
  products: [], message: null, pwMessage: null,
};

function namesInSource(src) {
  const out = new Set();
  const re = /name="([^"]+)"/g;
  let m;
  while ((m = re.exec(src)) !== null) out.add(m[1]);
  return Array.from(out).sort();
}

// Slice of the rendered HTML for one tab panel: from its <section> to
// the next panel's <section> (or the main form's </form> for the last).
function panelSlice(html, tabId) {
  const starts = [];
  const re = /<section class="settings-panel[^>]*data-settings-panel="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) starts.push({ id: m[1], at: m.index });
  const me = starts.find((s) => s.id === tabId);
  if (!me) return '';
  const after = starts.filter((s) => s.at > me.at);
  const end = after.length ? after[0].at : html.indexOf('</form>', me.at);
  return html.slice(me.at, end);
}

function mainFormSlice(html) {
  const start = html.indexOf('<form action="/admin/settings');
  const end = html.indexOf('</form>', start);
  return start < 0 || end < 0 ? '' : html.slice(start, end);
}

// ---------- Stub DOM (same shape as test-my-account-modal.js) ----------
function makeStubEl(name) {
  const el = {
    _name: name,
    _classes: new Set(),
    _attrs: {},
    _handlers: {},
    _focused: false,
    textContent: '',
    classList: {
      add(c) { el._classes.add(c); },
      remove(c) { el._classes.delete(c); },
      toggle(c, f) {
        if (f === undefined) { if (el._classes.has(c)) { el._classes.delete(c); return false; } el._classes.add(c); return true; }
        if (f) el._classes.add(c); else el._classes.delete(c);
        return !!f;
      },
      contains(c) { return el._classes.has(c); },
    },
    setAttribute(k, v) { el._attrs[k] = String(v); },
    getAttribute(k) { return el._attrs[k] === undefined ? null : el._attrs[k]; },
    addEventListener(type, fn) { (el._handlers[type] = el._handlers[type] || []).push(fn); },
    fire(type, ev) { (el._handlers[type] || []).forEach((fn) => fn(ev || {})); },
    focus() { el._focused = true; },
  };
  return el;
}

function runScenario(opts) {
  const o = opts || {};
  // Server-rendered active tab (what a POST re-render marks after a
  // save): the tab with aria-selected=true / panel is-active.
  const serverActive = o.serverActive || 'shop';
  const container = makeStubEl('settings-tabs');
  const tabs = TABS.map((t) => {
    const el = makeStubEl('tab-' + t.id);
    el.setAttribute('data-settings-tab', t.id);
    el.setAttribute('aria-selected', t.id === serverActive ? 'true' : 'false');
    return el;
  });
  const panels = TABS.map((t) => {
    const el = makeStubEl('panel-' + t.id);
    el.setAttribute('data-settings-panel', t.id);
    if (t.id === serverActive) el.classList.add('is-active');
    return el;
  });
  // The hidden settings_tab field the form posts (starts at the
  // server-rendered tab; the JS rewrites it on every tab switch).
  const tabField = { value: serverActive };
  container.querySelectorAll = (sel) => {
    if (String(sel).indexOf('data-settings-tab') >= 0) return tabs;
    if (String(sel).indexOf('data-settings-panel') >= 0) return panels;
    return [];
  };
  const replaceCalls = [];
  const location = { hash: o.hash || '' };
  const winHandlers = {};
  const sandbox = {
    document: {
      getElementById(id) {
        if (id === 'settings-tabs') return container;
        if (id === 'settings-tab-field') return tabField;
        return null;
      },
    },
    window: {
      location,
      addEventListener(type, fn) { (winHandlers[type] = winHandlers[type] || []).push(fn); },
    },
  };
  if (o.withHistory !== false) {
    sandbox.window.history = {
      replaceState(state, title, url) { replaceCalls.push(url); location.hash = url; },
    };
  }
  vm.runInNewContext(tabsJs, sandbox);
  const tabById = (id) => tabs.find((t) => t.getAttribute('data-settings-tab') === id);
  const panelById = (id) => panels.find((p) => p.getAttribute('data-settings-panel') === id);
  return {
    container, tabs, panels, replaceCalls, tabField,
    activeTab() { const t = tabs.find((el) => el.getAttribute('aria-selected') === 'true'); return t ? t.getAttribute('data-settings-tab') : null; },
    activePanel() { const p = panels.find((el) => el.classList.contains('is-active')); return p ? p.getAttribute('data-settings-panel') : null; },
    click(id) { tabById(id).fire('click', {}); },
    keydown(id, key) {
      const ev = { key, prevented: false, preventDefault() { ev.prevented = true; } };
      tabById(id).fire('keydown', ev);
      return ev;
    },
    fireHashchange(hash) {
      location.hash = hash;
      (winHandlers.hashchange || []).forEach((fn) => fn({}));
    },
    tabEl: tabById,
    panelEl: panelById,
  };
}

(async () => {
  console.log('Admin Settings tabs (fix/settings-organized-tabs) checks:');

  // ---------- 1. Field-name snapshot (source) ----------
  const sourceNames = namesInSource(settingsEjs);
  const missing = EXPECTED_NAMES.filter((n) => !sourceNames.includes(n));
  const extra = sourceNames.filter((n) => !EXPECTED_NAMES.includes(n));
  check(`field names: all ${EXPECTED_NAMES.length} snapshot names still in settings.ejs (none lost)`,
    missing.length === 0, missing.length ? 'missing: ' + missing.join(', ') : '');
  check('field names: no name added or renamed in settings.ejs',
    extra.length === 0, extra.length ? 'extra: ' + extra.join(', ') : '');

  // ---------- 2. Render ----------
  let html = '';
  try {
    html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals, {
        sms: { provider: 'generic', enabled: '1', apiKeySet: true, senderId: 'GOINCE', endpoint: 'https://sms.example.com/send', orderStatusEnabled: '1' },
        backupRetentionDays: '14',
        productDelivery: { product_delivery_inside_min: '1', product_delivery_inside_max: '2', product_delivery_outside_min: '3', product_delivery_outside_max: '5', product_delivery_cutoff_hour: '17', product_delivery_show_box: '1', product_delivery_show_charge: '1', product_delivery_show_estimate: '1', product_delivery_show_countdown: '1', product_delivery_show_picker: '1' },
      }));
    check('render: settings page renders with full locals', true);
  } catch (e) { check('render: settings page renders with full locals', false, String(e && e.message)); }

  let htmlOld = '';
  try {
    htmlOld = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals));
    check('render: settings page still renders with OLD locals (no sms / backup keys — typeof guards intact)',
      htmlOld.includes('SMS Notifications') && htmlOld.includes('name="sms_provider"')
      && htmlOld.includes('Database Backups') && htmlOld.includes('name="backup_retention_days"'));
  } catch (e) { check('render: settings page still renders with OLD locals', false, String(e && e.message)); }

  if (html) {
    const renderedNames = namesInSource(mainFormSlice(html)).concat(namesInSource(html.slice(html.indexOf('change-password'))));
    // clear_* remove ticks render only when a secret is saved.
    check('render: every snapshot name renders in the page (main form + password form)',
      EXPECTED_NAMES.filter((n) => !n.startsWith('clear_')).every((n) => renderedNames.includes(n)),
      'missing in render: ' + EXPECTED_NAMES.filter((n) => !n.startsWith('clear_') && !renderedNames.includes(n)).join(', '));
    check('render: CSRF hidden field still renders in the main form',
      mainFormSlice(html).includes('name="_csrf" value="test-csrf"'));
    check('render: main form keeps its action, POST + multipart (logo uploads) untouched',
      html.includes('<form action="/admin/settings?_csrf=test-csrf" method="POST"')
      && mainFormSlice(html).includes('enctype="multipart/form-data"'));

    // ---------- 3. Tabs render ----------
    check('tabs: all 7 tab buttons render with role=tab, aria-selected and aria-controls',
      TABS.every((t) => html.includes(`role="tab" aria-selected="`)
        && html.includes(`data-settings-tab="${t.id}"`)
        && html.includes(`aria-controls="settings-panel-${t.id}"`)));
    check('tabs: all 7 tab labels render (emoji + plain English name)',
      TABS.every((t) => html.includes(`>${t.label}</button>`)));
    check('tabs: the tabs render in donal\u2019s order — Shop, Payments, Checkout, Customers, Delivery, Messages, System',
      ['shop', 'payments', 'checkout', 'customers', 'delivery', 'messages', 'system'].every((id, i, arr) =>
        i === 0 || html.indexOf(`data-settings-tab="${arr[i - 1]}"`) < html.indexOf(`data-settings-tab="${id}"`)));
    check('tabs: the tablist has role=tablist and an accessible label',
      html.includes('<div class="settings-tablist" role="tablist" aria-label="Settings groups">'));
    check('tabs: every panel renders with role=tabpanel, labelled by its tab',
      TABS.every((t) => html.includes(`role="tabpanel" aria-labelledby="settings-tab-${t.id}" data-settings-panel="${t.id}"`)));
    check('tabs: every panel has its heading + one-line description under it',
      TABS.every((t) => {
        const slice = panelSlice(html, t.id);
        return slice.includes(`<h2 class="settings-panel-title">${t.label}</h2>`)
          && slice.includes(`<p class="settings-panel-desc">${t.desc}</p>`);
      }));
    check('tabs: Shop is the default active tab in the static HTML (aria-selected true, panel is-active)',
      html.includes('id="settings-tab-shop" role="tab" aria-selected="true"')
      && html.includes('<section class="settings-panel is-active" id="settings-panel-shop"'));

    // ---------- 4. Sections in the right panel ----------
    for (const t of TABS) {
      const slice = panelSlice(html, t.id);
      check(`panel ${t.id}: its sections sit inside it (${PANEL_MARKERS[t.id].slice(0, 2).join(', ')})`,
        slice.length > 0 && PANEL_MARKERS[t.id].every((m) => slice.includes(m)));
    }
    check('panel shop: no payment / checkout / courier fields leak into Shop (delivery charges live on Delivery)',
      !panelSlice(html, 'shop').includes('name="payment_mode"')
      && !panelSlice(html, 'shop').includes('name="courier_provider"')
      && !panelSlice(html, 'shop').includes('name="checkout_email_mode"')
      && !panelSlice(html, 'shop').includes('name="delivery_charge_inside"'));
    check('panel payments: no shop / checkout / delivery fields leak into Payments (gateway only now)',
      !panelSlice(html, 'payments').includes('name="logo_file"')
      && !panelSlice(html, 'payments').includes('name="hero_title"')
      && !panelSlice(html, 'payments').includes('name="checkout_email_mode"')
      && !panelSlice(html, 'payments').includes('name="delivery_charge_inside"')
      && !panelSlice(html, 'payments').includes('name="courier_provider"'));
    check('panel checkout: no payment / delivery fields leak into Checkout',
      !panelSlice(html, 'checkout').includes('name="payment_mode"')
      && !panelSlice(html, 'checkout').includes('name="delivery_charge_inside"')
      && !panelSlice(html, 'checkout').includes('name="courier_provider"'));
    check('panel delivery: no checkout / payment fields leak into Delivery',
      !panelSlice(html, 'delivery').includes('name="checkout_email_mode"')
      && !panelSlice(html, 'delivery').includes('name="payment_mode"'));
    check('panel delivery: Delivery Zones link sits in Delivery (one home for charges, fix/admin-fix2)',
      panelSlice(html, 'delivery').includes('<a href="/admin/delivery-zones">Open Delivery Zones')
      && panelSlice(html, 'delivery').includes('one place that decides the charge'));
    check('panel payments: Mobile Banking stays a link card to the Payment Methods page',
      panelSlice(html, 'payments').includes('settings-link-card')
      && panelSlice(html, 'payments').includes('<a href="/admin/payment-methods">Payment Methods page</a>'));

    // ---------- 5. NO sticky save bar on Settings + hidden tab field + server active tab ----------
    const mainFormHtml = mainFormSlice(html);
    check('sticky: NO save bar; in-panel saves top+end per tab (fix/settings-fix4)',
      !settingsEjs.includes('settings-save-bar') && (mainFormHtml.match(/data-settings-save=/g) || []).length === 6 && (mainFormHtml.match(/name="messages_card"/g) || []).length === 11);
    check('sticky: the "stays at the top while you scroll" wording is gone from the page intro',
      !html.includes('stays at the top while you scroll'));
    check('sticky: the hidden settings_tab field renders first in the form (default shop)',
      mainFormHtml.includes('<input type="hidden" name="settings_tab" id="settings-tab-field" value="shop">'));
    check('sticky: Checkout + Delivery render as their own tabs and panels (not merged into Payments)',
      html.includes('settings-panel-checkout') && html.includes('settings-panel-delivery')
      && html.includes('data-settings-tab="checkout"') && html.includes('data-settings-tab="delivery"'));

    // ---------- 5. ONE form, Save button per panel ----------
    const mainForm = mainFormSlice(html);
    const mainClose = html.indexOf('</form>', html.indexOf('<form action="/admin/settings'));
    const pwOpen = html.indexOf('action="/admin/settings/change-password"');
    check('one form: exactly one settings form, and all 7 panels sit inside it',
      (html.match(/<form action="\/admin\/settings[?"]/g) || []).length === 1
      && TABS.every((t) => mainForm.includes(`data-settings-panel="${t.id}"`)));
    check('one form: no save bar; each panel hard-coded own label x2 (fix/settings-fix4)',
      !html.includes('settings-save-bar') && TABS.filter((t) => t.id !== 'messages').every((t) =>
        (panelSlice(html, t.id).match(new RegExp('data-settings-save="' + t.id + '"', 'g')) || []).length === 1)
        && (panelSlice(html, 'messages').match(/name="messages_card"/g) || []).length === 11);
    check('one form: tab buttons are type="button" (clicking a tab never submits)',
      (html.match(/<button type="button" class="settings-tab"/g) || []).length === 7);

    // ---------- 6. No-JS fallback ----------
    check('no-JS: rendered HTML has no inline display:none anywhere',
      !/display:\s*none/.test(html));
    check('no-JS: non-active panels render hidden, noscript unhides all (fix/settings-sticky-save)',
      (html.match(/<section class="settings-panel[^>]* hidden>/g) || []).length === 6
      && html.includes('<noscript><style>.settings-panel[hidden]{display:block!important}'));
    check('no-JS: the EJS source has no display:none in the tab markup either',
      !/display:\s*none/.test(settingsEjs));
    check('no-JS: hiding is JS-only — CSS hides panels ONLY under .settings-tabs--js',
      css.includes('.settings-tabs--js .settings-panel { display: none; }')
      && css.includes('.settings-tabs--js .settings-panel.is-active { display: block; }')
      && !/(^|\n)\.settings-panel \{[^}]*display:\s*none/.test(css));
    check('no-JS: the tab script is included from settings.ejs with the repo assetUrl pattern',
      settingsEjs.includes("assetUrl('/js/admin-settings-tabs.js')"));

    // ---------- 7. Change Password: card in System panel, form detached ----------
    check('password: the Change Password form starts AFTER the main </form> (never nested)',
      mainClose > 0 && pwOpen > mainClose);
    check('password: exactly one change-password form, with the same action + fields + CSRF',
      (html.match(/action="\/admin\/settings\/change-password"/g) || []).length === 1
      && html.includes('name="current_password"') && html.includes('name="new_password"')
      && html.includes('name="confirm_password"')
      && html.slice(pwOpen).includes('name="_csrf" value="test-csrf"'));
    check('password: the password card renders ONLY inside the System panel (fix/admin-fix2)',
      panelSlice(html, 'system').includes('Change Admin Password')
      && !panelSlice(html, 'shop').includes('Change Admin Password')
      && html.indexOf('Change Admin Password') < mainClose);

    // ---------- 8. Nothing else changed (source guards) ----------
    check('routes: POST /admin/settings + change-password handlers still exist (this PR changes the settings handler on purpose — same-tab return)',
      adminJs.includes("router.post('/settings'") && adminJs.includes("router.post('/settings/change-password'"));
    check('unchanged: settings.ejs still has no Bangla letters (admin copy stays English; the ৳ sign is not Bangla text)',
      !/[\u0985-\u09E5]/.test(settingsEjs));
    check('unchanged: tab JS never reads or writes localStorage (the hash remembers the tab)',
      !/localStorage\s*(\.| \[)/.test(tabsJs));
    check('unchanged: tab JS never touches the settings lib files or routes (pure presentation)',
      !/retention|checkout-settings|admin-ops|routes\/admin/.test(tabsJs));
  }

  // ---------- 9. CSS ----------
  const settingsCssStart = css.indexOf('/* Settings tabs (fix/settings-organized-tabs)');
  const settingsCss = settingsCssStart < 0 ? '' : css.slice(settingsCssStart, css.indexOf('/*', settingsCssStart + 10) < 0 ? undefined : css.indexOf('/*', settingsCssStart + 10));
  check('css: tablist uses flex + wrap (tabs wrap on phones instead of breaking the layout)',
    css.includes('.settings-tablist { display: flex; gap: 8px; flex-wrap: wrap;'));
  check('css: active tab reuses the existing admin active state (accent background, navy text)',
    /\.settings-tab\[aria-selected="true"\] \{ background: var\(--accent\); color: var\(--navy\);/.test(css));
  check('css: tab styles use the existing admin variables only — no new colours or fonts',
    settingsCss.length > 0 && !/#[0-9a-fA-F]{3,6}\b/.test(settingsCss) && !/font-family/.test(settingsCss));
  check('css: tabs get a visible keyboard focus outline (existing accent)',
    css.includes('.settings-tab:focus-visible { outline: 2px solid var(--accent);'));
  check('css: mobile touch sizing for tabs (min-height 44px at ≤768px)',
    /@media \(max-width: 768px\) \{\s*\n\s*\.settings-tab \{ min-height: 44px;/.test(css));
  check('css: reduced-motion makes tab switching instant (no transition / animation on tabs or panels)',
    /@media \(prefers-reduced-motion: reduce\) \{\s*\n\s*\.settings-tab, \.settings-panel \{ transition: none; animation: none; \}\s*\n\}/.test(css));
  check('css: link cards reuse the existing surface / border card look',
    css.includes('.settings-link-card { background: var(--surface); border: 1px solid var(--border);'));

  // ---------- 10. Tab JS behaviour (real code, stubbed DOM) ----------
  check('js: IIFE, defensive (never throws — try/catch present, guards missing markup)',
    tabsJs.includes('(function () {') && tabsJs.includes("} catch (e) {")
    && tabsJs.includes("if (!container) return;"));
  check('js: reads the tab from the URL hash (#tab=…) and defaults to shop',
    tabsJs.includes("match(/#tab=([A-Za-z0-9_-]+)/") && tabsJs.includes("DEFAULT_TAB = 'shop'"));
  check('js: hash updates use history.replaceState (no page scroll, no new history entry)',
    tabsJs.includes('history.replaceState') && !tabsJs.includes('location.hash ='));

  let sc = runScenario();
  check('behaviour: JS adds the settings-tabs--js class (only then does CSS hide panels)',
    sc.container.classList.contains('settings-tabs--js'));
  check('behaviour: first visit (no hash) shows Shop',
    sc.activeTab() === 'shop' && sc.activePanel() === 'shop');
  sc.click('payments');
  check('behaviour: clicking Payments switches tab + panel and flips aria-selected',
    sc.activeTab() === 'payments' && sc.activePanel() === 'payments'
    && sc.tabEl('shop').getAttribute('aria-selected') === 'false'
    && sc.tabEl('payments').getAttribute('aria-selected') === 'true');
  check('behaviour: clicking a tab writes #tab=… via replaceState (no scroll, no reload)',
    sc.replaceCalls.length === 1 && sc.replaceCalls[0] === '#tab=payments');
  sc.click('system');
  check('behaviour: clicking System switches again and writes the new hash',
    sc.activeTab() === 'system' && sc.activePanel() === 'system'
    && sc.replaceCalls[sc.replaceCalls.length - 1] === '#tab=system');
  sc.click('shop');
  check('behaviour: clicking back to Shop re-activates it (only one panel active at a time)',
    sc.activeTab() === 'shop' && sc.activePanel() === 'shop'
    && sc.panels.filter((p) => p.classList.contains('is-active')).length === 1);
  sc.keydown('shop', 'ArrowRight');
  check('behaviour: ArrowRight moves to the next tab (Payments) and focuses it',
    sc.activeTab() === 'payments' && sc.tabEl('payments')._focused);
  sc.keydown('payments', 'ArrowLeft');
  check('behaviour: ArrowLeft moves back to Shop',
    sc.activeTab() === 'shop' && sc.tabEl('shop')._focused);
  sc.fireHashchange('#tab=checkout');
  check('behaviour: hashchange to #tab=checkout opens the Checkout tab (its own tab again)',
    sc.activeTab() === 'checkout' && sc.activePanel() === 'checkout');

  sc = runScenario({ hash: '#tab=payments' });
  check('behaviour: load with #tab=payments activates Payments',
    sc.activeTab() === 'payments' && sc.activePanel() === 'payments');

  sc = runScenario({ hash: '#tab=delivery' });
  check('behaviour: load with #tab=delivery opens the Delivery tab (its own tab again)',
    sc.activeTab() === 'delivery' && sc.activePanel() === 'delivery');

  sc = runScenario({ hash: '#tab=checkout' });
  check('behaviour: load with #tab=checkout opens the Checkout tab (its own tab again)',
    sc.activeTab() === 'checkout' && sc.activePanel() === 'checkout');

  sc = runScenario({ serverActive: 'payments' });
  check('behaviour: no hash — the server-rendered tab (a save returning to Payments) stays active',
    sc.activeTab() === 'payments' && sc.activePanel() === 'payments');
  check('behaviour: the hidden settings_tab field starts at the server-rendered tab',
    sc.tabField.value === 'payments');

  sc = runScenario({ serverActive: 'delivery' });
  check('behaviour: no hash — a save returning to Delivery keeps Delivery active',
    sc.activeTab() === 'delivery' && sc.activePanel() === 'delivery');
  check('behaviour: the hidden settings_tab field starts at Delivery after a Delivery save',
    sc.tabField.value === 'delivery');

  sc = runScenario({ serverActive: 'checkout' });
  check('behaviour: no hash — a save returning to Checkout keeps Checkout active',
    sc.activeTab() === 'checkout' && sc.activePanel() === 'checkout');

  sc = runScenario({ serverActive: 'payments', hash: '#tab=system' });
  check('behaviour: a hash still wins over the server-rendered tab',
    sc.activeTab() === 'system' && sc.activePanel() === 'system');

  sc = runScenario();
  check('behaviour: the hidden settings_tab field starts at Shop',
    sc.tabField.value === 'shop');
  sc.click('messages');
  check('behaviour: clicking a tab rewrites the hidden settings_tab field (the save returns here)',
    sc.tabField.value === 'messages' && sc.activeTab() === 'messages');

  sc = runScenario({ hash: '#tab=bogus' });
  check('behaviour: load with an unknown hash falls back to Shop',
    sc.activeTab() === 'shop' && sc.activePanel() === 'shop');

  sc = runScenario({ hash: '#tab=' });
  check('behaviour: load with an empty #tab= falls back to Shop',
    sc.activeTab() === 'shop' && sc.activePanel() === 'shop');

  sc = runScenario({ withHistory: false });
  sc.click('messages');
  check('behaviour: no history.replaceState available — clicking still switches, nothing throws',
    sc.activeTab() === 'messages' && sc.activePanel() === 'messages');

  try {
    vm.runInNewContext(tabsJs, { document: { getElementById: () => null }, window: {} });
    check('behaviour: missing settings markup — the script no-ops instead of throwing', true);
  } catch (e) {
    check('behaviour: missing settings markup — the script no-ops instead of throwing', false, String(e && e.message));
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
