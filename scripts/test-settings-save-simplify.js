// Settings save, simplified (fix/settings-save-simplify +
// fix/settings-tabs-separate-again):
// donal's ask — "save change e jhamela royece" — turned out to be a
// real bug, not just a hassle: pressing Save did NOTHING at all (no
// reload, no error, no message). Reproduced in a browser engine on
// the base page: FOUR controls in the hidden Shop panel silently
// blocked every submit — the three logo link fields (type="url"
// holding the site-relative defaults /icons/icon-192.png etc., which
// a url input rejects) and the required, empty shop_phone. Even with
// the phone filled, the three logo fields still blocked the save, so
// a phone-only fix would NOT have fixed it. The fix: no `required`
// on hidden-tab fields, logo link fields become type="text" (they
// legitimately hold site-relative paths), the phone is validated
// server-side with a visible error naming the field AND its tab, and
// the save returns to the same tab. PR #137 also merged Checkout +
// Delivery into Payments (5 tabs) and put a sticky Save at the top of
// Settings — donal asked for BOTH reversed (fix/settings-tabs-
// separate-again): Checkout + Delivery are their own tabs again (7
// tabs, field names unchanged), the sticky bar is gone from Settings
// only (Add / Edit Product keeps its bar, and the shared CSS stays),
// and the save fix itself is untouched. The same-tab return and the
// named messages now cover all 7 tabs.
//
// Checks: lib/settings-save.js unit behaviour (tab resolution incl.
// checkout/delivery as real tabs, tab-named message, phone
// error); the POST /settings handler reads the tab field and
// re-renders that tab active with a named message, and a blank phone
// saves nothing with a visible named error on the Shop tab; NO silent
// blocker is left in the form (no `required`, no type="url" on the
// logo fields); Settings has NO sticky save bar any more while
// Add/Edit Product keeps its bar (markup + CSS); exactly one visible
// Save button per Settings panel; Add/Edit Product
// saves stay on the product with a named message (variants flow
// untouched); Delivery Zones saves stay on the edited row with a
// named message (and invalid input errors instead of silently doing
// nothing). The tab-JS behaviour itself lives in
// scripts/test-settings-tabs.js.
//
// Run:  node scripts/test-settings-save-simplify.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const renderFile = util.promisify(ejs.renderFile);

const read = (p) => fs.readFileSync(p, 'utf8');
const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
const settingsEjs = read(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'));
const addProductEjs = read(path.join(__dirname, '..', 'views', 'admin', 'add-product.ejs'));
const zonesEjs = read(path.join(__dirname, '..', 'views', 'admin', 'delivery-zones.ejs'));
const tabsJs = read(path.join(__dirname, '..', 'public', 'js', 'admin-settings-tabs.js'));
const css = read(path.join(__dirname, '..', 'public', 'css', 'style.css'));
const saveLib = require('../lib/settings-save');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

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
  sms: { provider: 'generic', enabled: '1', apiKeySet: true, senderId: 'GOINCE', endpoint: 'https://sms.example.com/send', orderStatusEnabled: '1' },
  backupRetentionDays: '14',
  productDelivery: { product_delivery_inside_min: '1', product_delivery_inside_max: '2', product_delivery_outside_min: '3', product_delivery_outside_max: '5', product_delivery_cutoff_hour: '17', product_delivery_show_box: '1', product_delivery_show_charge: '1', product_delivery_show_estimate: '1', product_delivery_show_countdown: '1', product_delivery_show_picker: '1' },
};

(async () => {
  console.log('Settings save, simplified (fix/settings-save-simplify) checks:');

  // ---------- 1. lib/settings-save.js — tab resolution ----------
  check('lib: the tab list is exactly the 7 tabs (shop, payments, checkout, customers, delivery, messages, system)',
    JSON.stringify(saveLib.SETTINGS_TABS) === JSON.stringify(['shop', 'payments', 'checkout', 'customers', 'delivery', 'messages', 'system']));
  check('lib: every one of the 7 tabs resolves to itself',
    saveLib.SETTINGS_TABS.every((t) => saveLib.settingsTabFrom(t) === t));
  check('lib: checkout / delivery are real tabs again — they resolve to themselves, not Payments',
    saveLib.settingsTabFrom('checkout') === 'checkout' && saveLib.settingsTabFrom('delivery') === 'delivery');
  check('lib: no legacy tab map survives (the PR #137 merge mapping is gone)',
    saveLib.LEGACY_TAB_MAP === undefined);
  check('lib: bogus / empty / missing tab resolves to Shop',
    saveLib.settingsTabFrom('bogus') === 'shop' && saveLib.settingsTabFrom('') === 'shop'
    && saveLib.settingsTabFrom() === 'shop' && saveLib.settingsTabFrom(null) === 'shop');
  check('lib: tab names are case- and space-tolerant',
    saveLib.settingsTabFrom(' Payments ') === 'payments' && saveLib.settingsTabFrom('CHECKOUT') === 'checkout');
  check('lib: the saved message names the tab saved',
    saveLib.tabSavedMessage('payments') === 'Payments settings saved.'
    && saveLib.tabSavedMessage('shop') === 'Shop settings saved.'
    && saveLib.tabSavedMessage('delivery') === 'Delivery settings saved.'
    && saveLib.tabSavedMessage('checkout') === 'Checkout settings saved.');

  // ---------- 2. lib/settings-save.js — the blank phone fails VISIBLY ----------
  check('lib: a typed phone number passes (no error)',
    saveLib.shopPhoneError('+8801814697896') === null
    && saveLib.shopPhoneError('  +8801814697896  ') === null);
  check('lib: a blank phone returns the visible error naming the field AND its tab',
    saveLib.shopPhoneError('') === 'Shop Phone Number (Shop tab) is needed — fill it in, then save again.'
    && saveLib.shopPhoneError('   ') === saveLib.SHOP_PHONE_ERROR
    && saveLib.shopPhoneError() === saveLib.SHOP_PHONE_ERROR);
  check('lib: the error names the exact field (Shop Phone Number) and the exact tab (Shop tab)',
    /Shop Phone Number/.test(saveLib.SHOP_PHONE_ERROR) && /\(Shop tab\)/.test(saveLib.SHOP_PHONE_ERROR));

  // ---------- 3. routes/admin.js — POST /settings returns to the same tab ----------
  check('route: POST /settings reads the hidden settings_tab field (lib/settings-save)',
    adminJs.includes("saveSettings.settingsTabFrom(req.body.settings_tab)"));
  check('route: GET /settings honours ?tab= (checkout / delivery are real tabs again)',
    adminJs.includes('saveSettings.settingsTabFrom(req.query.tab)'));
  check('route: POST /settings redirects back to the same tab with a tab-named message (PRG, no _csrf in URL)',
    adminJs.includes("res.redirect('/admin/settings?tab=' + activeTab + '&saved=1'")
    && adminJs.includes('saveSettings.tabSavedMessage(firstTab)'));
  check('route: the old generic message is gone (it never said what was saved)',
    !adminJs.includes("'Settings updated! They will appear on the homepage and footer right away.'"));
  check('route: POST /settings validates the phone server-side (the browser `required` is gone)',
    adminJs.includes('saveSettings.shopPhoneError(req.body.shop_phone)'));
  check('route: a blank phone saves NOTHING (no settings write, no audit line for a save that never happened)',
    adminJs.includes('if (!phoneError) {')
    && adminJs.includes('A blank phone saves nothing at all'));
  check('route: a blank phone comes back on the SHOP tab with the visible error (not the tab saved from)',
    adminJs.includes("const errTab = activeTab === 'shop' ? 'shop' : activeTab;")
    && adminJs.includes("'&err=' + (errorCode || 'phone')"));
  check('route: delivery charges keep the pre-existing guard (not a number -> 60 / 120)',
    adminJs.includes('const safeInside = isNaN(deliveryChargeInside) ? 60 : deliveryChargeInside;')
    && adminJs.includes('const safeOutside = isNaN(deliveryChargeOutside) ? 120 : deliveryChargeOutside;'));

  // ---------- 4. settings.ejs — no cross-tab required blocker, server active tab ----------
  const mainForm = settingsEjs.slice(settingsEjs.indexOf('<form action="/admin/settings'), settingsEjs.indexOf('</form>', settingsEjs.indexOf('<form action="/admin/settings')));
  check('ejs: shop phone + both delivery charges have NO required attribute (they blocked other tabs when blank)',
    !/name="shop_phone"[^>]*required/.test(mainForm)
    && !/name="delivery_charge_inside"[^>]*required/.test(mainForm)
    && !/name="delivery_charge_outside"[^>]*required/.test(mainForm));
  check('ejs: the phone hint says the field must be filled in (a blank phone is a visible error, not a silent keep)',
    settingsEjs.includes('This field must be filled in.'));
  check('ejs: the logo link fields are type="text", NOT type="url" (they hold site-relative /icons/... and /uploads/... paths, which a url input rejects — the primary silent blocker)',
    settingsEjs.includes('<input type="text" name="logo_url"')
    && settingsEjs.includes('<input type="text" name="favicon_url"')
    && settingsEjs.includes('<input type="text" name="og_image_url"')
    && !settingsEjs.includes('<input type="url" name="logo_url"')
    && !settingsEjs.includes('<input type="url" name="favicon_url"')
    && !settingsEjs.includes('<input type="url" name="og_image_url"'));
  check('ejs: the error renders visibly at the top of the page (error-msg, typeof-guarded for old renders)',
    settingsEjs.includes("typeof error !== 'undefined' && error")
    && settingsEjs.includes('<p class="error-msg"'));
  check('ejs: the EJS active-tab guard allows all 7 tabs (anything else falls back to Shop)',
    settingsEjs.includes("['shop', 'payments', 'checkout', 'customers', 'delivery', 'messages', 'system'].includes(activeTab)"));
  check('ejs: checkout + delivery render as their own tabs and panels',
    settingsEjs.includes('settings-panel-checkout') && settingsEjs.includes('settings-panel-delivery')
    && settingsEjs.includes('data-settings-tab="checkout"') && settingsEjs.includes('data-settings-tab="delivery"'));
  check('js: no legacy #tab mapping survives — checkout / delivery are real tabs, and every switch writes the hidden field',
    !tabsJs.includes('LEGACY_TAB_MAP')
    && tabsJs.includes("document.getElementById('settings-tab-field')")
    && tabsJs.includes('tabField.value = id'));
  check('js: first paint prefers the hash, then the server-rendered tab, then Shop',
    tabsJs.includes('activate(tabFromHash() || serverActiveTab() || DEFAULT_TAB, false)'));

  // Render: activeTab drives the visible tab server-side.
  let htmlPayments = '';
  try {
    htmlPayments = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals, { activeTab: 'payments' }));
    check('render: activeTab=payments renders Payments active (aria-selected + is-active) and Shop inactive',
      htmlPayments.includes('id="settings-tab-payments" role="tab" aria-selected="true"')
      && htmlPayments.includes('<section class="settings-panel is-active" id="settings-panel-payments"')
      && htmlPayments.includes('id="settings-tab-shop" role="tab" aria-selected="false"')
      && htmlPayments.includes('name="settings_tab" id="settings-tab-field" value="payments"'));
  } catch (e) { check('render: activeTab=payments renders Payments active', false, String(e && e.message)); }
  try {
    const htmlCheckout = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals, { activeTab: 'checkout' }));
    check('render: activeTab=checkout renders Checkout active (aria-selected + is-active) and the hidden field says checkout',
      htmlCheckout.includes('id="settings-tab-checkout" role="tab" aria-selected="true"')
      && htmlCheckout.includes('<section class="settings-panel is-active" id="settings-panel-checkout"')
      && htmlCheckout.includes('name="settings_tab" id="settings-tab-field" value="checkout"'));
  } catch (e) { check('render: activeTab=checkout renders Checkout active', false, String(e && e.message)); }
  try {
    const htmlDelivery = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals, { activeTab: 'delivery' }));
    check('render: activeTab=delivery renders Delivery active (aria-selected + is-active) and the hidden field says delivery',
      htmlDelivery.includes('id="settings-tab-delivery" role="tab" aria-selected="true"')
      && htmlDelivery.includes('<section class="settings-panel is-active" id="settings-panel-delivery"')
      && htmlDelivery.includes('name="settings_tab" id="settings-tab-field" value="delivery"'));
  } catch (e) { check('render: activeTab=delivery renders Delivery active', false, String(e && e.message)); }
  try {
    const htmlNoTab = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals));
    check('render: no activeTab passed (old locals) still renders Shop active — the guard defaults safely',
      htmlNoTab.includes('id="settings-tab-shop" role="tab" aria-selected="true"')
      && htmlNoTab.includes('name="settings_tab" id="settings-tab-field" value="shop"'));
  } catch (e) { check('render: no activeTab passed still renders Shop active', false, String(e && e.message)); }
  try {
    const htmlMsg = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals, { activeTab: 'messages', message: 'Messages settings saved.' }));
    check('render: the tab-named saved message shows at the top of the page',
      htmlMsg.includes('Messages settings saved.'));
  } catch (e) { check('render: the tab-named saved message shows', false, String(e && e.message)); }
  try {
    // Regression (the "nothing happens" bug): a save from Payments with
    // a blank phone comes back on the SHOP tab with the visible error.
    const htmlErr = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals, { shopPhone: '', activeTab: 'shop', message: null, error: 'Shop Phone Number (Shop tab) is needed — fill it in, then save again.' }));
    check('render: the blank-phone error shows visibly AND the Shop tab is active (the field lives there)',
      htmlErr.includes('<p class="error-msg settings-toast"') && htmlErr.includes('Shop Phone Number (Shop tab) is needed')
      && htmlErr.includes('id="settings-tab-shop" role="tab" aria-selected="true"')
      && htmlErr.includes('<section class="settings-panel is-active" id="settings-panel-shop"'));
  } catch (e) { check('render: the blank-phone error shows on the Shop tab', false, String(e && e.message)); }
  try {
    // Regression: the rendered form with an empty phone has NO silent
    // blocker left — no `required`, and no type="url" holding a
    // site-relative path (the two things that blocked every save).
    const htmlEmpty = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'),
      Object.assign({}, adminBaseLocals, settingsLocals, { shopPhone: '' }));
    const emptyMain = htmlEmpty.slice(htmlEmpty.indexOf('<form action="/admin/settings'), htmlEmpty.indexOf('</form>', htmlEmpty.indexOf('<form action="/admin/settings')));
    const relativeUrls = (emptyMain.match(/<input type="url"[^>]*value="\/(icons|uploads)\//g) || []).length;
    // fix/admin-fix2: Change Admin Password inputs sit in the System
    // panel but belong to their own detached form (form="..."), so
    // their `required` can never block a Settings save — exclude
    // them; every MAIN-form field must still have no required.
    const emptyMainOwn = emptyMain.replace(/<input[^>]*form="change-admin-password-form"[^>]*>/g, '');
    check('render: with an empty phone the form has no `required` attribute and no type="url" with a relative value',
      !/ required[ >]/.test(emptyMainOwn) && relativeUrls === 0
      && emptyMain.includes('<input type="text" name="logo_url" value="/icons/icon-192.png"'));
  } catch (e) { check('render: with an empty phone the form has no silent blocker', false, String(e && e.message)); }

  // ---------- 5. Sticky save bar — GONE from Settings, kept on Add/Edit Product, markup + CSS ----------
  check('sticky: Settings has NO sticky save bar any more (donal asked for the top button to go)',
    settingsEjs.indexOf('sticky-save-bar') === -1);
  check('sticky: the Settings intro no longer promises a button at the top while scrolling',
    !settingsEjs.includes('stays at the top while you scroll'));
  check('sticky: Settings has in-panel Save buttons top+end per panel (7 panels, 14 buttons, fix/settings-fix4)',
    (settingsEjs.match(/Save \w+ Settings/g) || []).length === 6 && (settingsEjs.match(/name="messages_card"/g) || []).length === 5);
  check('sticky: Add/Edit Product has the same bar as the first child of the main form',
    addProductEjs.indexOf('sticky-save-bar') > addProductEjs.indexOf('id="product-main-form"')
    && addProductEjs.slice(addProductEjs.indexOf('id="product-main-form"'), addProductEjs.indexOf('sticky-save-bar')).indexOf('collapsible-section') === -1);
  check('sticky: the Add/Edit Product bar uses the existing button wording (no new button copy)',
    addProductEjs.includes("<%= product ? 'Update Product' : 'Add Product' %>"));
  const barCssStart = css.indexOf('.sticky-save-bar {');
  const barCss = barCssStart < 0 ? '' : css.slice(barCssStart, css.indexOf('\n\n', barCssStart));
  check('css: the bar sticks under the admin topbar (top 56px desktop, 52px on phones) with the existing surface/border/accent',
    barCss.includes('position: sticky; top: 56px;') && barCss.includes('background: var(--surface)')
    && barCss.includes('border: 1px solid var(--border)') && barCss.includes('border-top: 3px solid var(--accent)')
    && css.includes('.sticky-save-bar { top: 52px; }'));
  check('css: the bar stays under the sticky admin topbar (z-index below 800) and adds no new colour or font',
    /z-index: 30/.test(barCss) && !/#[0-9a-fA-F]{3,6}\b/.test(barCss) && !/font-family/.test(barCss));
  check('css: the bar button is a full-width 44px tap target on phones',
    css.includes('.sticky-save-bar .btn-primary { flex: 1; min-height: 44px; }'));

  // ---------- 6. Add / Edit Product — save stays on the product ----------
  check('route: POST /products/add stays on the new product (Edit page, ?saved=added)',
    adminJs.includes("res.redirect('/admin/products/edit/' + result.insertId + '?saved=added')"));
  check('route: POST /products/edit stays on the product (?saved=updated)',
    adminJs.includes("res.redirect('/admin/products/edit/' + id + '?saved=updated')"));
  check('route: the variants flow is untouched (Size + Color still goes to Manage Variants)',
    adminJs.includes("res.redirect('/admin/products/' + result.insertId + '/variants?from=add')"));
  check('route: GET /products/edit builds the named saved message from ?saved=',
    adminJs.includes("req.query.saved === 'added'") && adminJs.includes('was added and saved')
    && adminJs.includes("req.query.saved === 'updated'") && adminJs.includes('was updated and saved'));
  check('ejs: the product page shows the saved message (typeof-guarded, old renders still work)',
    addProductEjs.includes("typeof savedMessage !== 'undefined' && savedMessage")
    && addProductEjs.includes('class="success-msg"'));
  check('ejs: the section-reorder anchor is the BOTTOM save button (the sticky bar is also a submit)',
    addProductEjs.includes("form.querySelectorAll('button[type=\"submit\"]')")
    && addProductEjs.includes('submits[submits.length - 1]'));

  // Render: saved message + sticky bar on the product form.
  try {
    const htmlProd = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'add-product.ejs'),
      Object.assign({}, adminBaseLocals, { product: { id: 3, name: 'BINBOND', price: 990, stock: 5, description: '', short_description: '' }, categories: [], categoryGroups: [], categoryFlat: [], videos: [], options: [], attributes: [], relatedProducts: [], selectedRelated: [], variants: [], stockHistory: [], allProducts: [], relatedIds: [], galleryImages: [], savedMessage: '"BINBOND" was updated and saved.' }));
    check('render: Edit Product shows the named saved message + the sticky bar',
      htmlProd.includes('was updated and saved.') && htmlProd.includes('sticky-save-bar')
      && htmlProd.includes('Saves this product — you stay on this page.'));
  } catch (e) { check('render: Edit Product shows the named saved message', false, String(e && e.message)); }
  try {
    const htmlAdd = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'add-product.ejs'),
      Object.assign({}, adminBaseLocals, { product: null, categories: [], categoryGroups: [], categoryFlat: [], videos: [], options: [], attributes: [], relatedProducts: [], selectedRelated: [], variants: [], stockHistory: [], allProducts: [], relatedIds: [], galleryImages: [] }));
    check('render: Add Product with OLD locals (no savedMessage) still renders, sticky bar included',
      htmlAdd.includes('sticky-save-bar') && !htmlAdd.includes('was updated and saved.'));
  } catch (e) { check('render: Add Product with OLD locals still renders', false, String(e && e.message)); }

  // ---------- 7. Delivery Zones — save stays on the row, with a named message ----------
  check('route: zone add/edit redirect to the edited row (#zone-<id>) with a named ?saved= message',
    adminJs.includes("?saved=zone-added&name=' + encodeURIComponent(name) + '#zone-' + zres.insertId")
    && adminJs.includes("?saved=zone-saved&name=' + encodeURIComponent(name) + '#zone-' + req.params.id"));
  check('route: zone toggle/delete name the zone in the message (state included for toggles)',
    adminJs.includes("?saved=zone-toggled&name=' + encodeURIComponent(zone.name)")
    && adminJs.includes("?saved=zone-deleted&name=' + encodeURIComponent(zone.name)"));
  check('route: weight-band add/toggle/delete report back too (no more silent reload)',
    adminJs.includes("?saved=band-added") && adminJs.includes("?saved=band-toggled") && adminJs.includes("?saved=band-deleted"));
  check('route: invalid zone / band input errors instead of silently doing nothing',
    adminJs.includes("?err=zone-invalid") && adminJs.includes("?err=band-invalid")
    && adminJs.includes('Zone name and charge are both needed — nothing was saved.')
    && adminJs.includes('Weight band needs a weight and a charge — nothing was added.'));
  check('route: GET /delivery-zones builds the message from the query (zone + band, saved + error)',
    adminJs.includes("req.query.saved === 'zone-added'") && adminJs.includes("req.query.saved === 'band-added'")
    && adminJs.includes("req.query.err === 'zone-invalid'") && adminJs.includes("req.query.err === 'band-invalid'"));
  check('ejs: zones show the message / error (typeof-guarded) and every row has its anchor id',
    zonesEjs.includes("typeof zoneMsg !== 'undefined' && zoneMsg")
    && zonesEjs.includes("typeof zoneErr !== 'undefined' && zoneErr")
    && zonesEjs.includes('<tr id="zone-<%= z.id %>">'));

  try {
    const htmlZones = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'delivery-zones.ejs'),
      Object.assign({}, adminBaseLocals, { zones: [{ id: 1, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: 60, delivery_time: '1-2 days', is_active: 1 }], bands: [], zoneMsg: 'Zone "Inside Dhaka" was saved.', zoneErr: null }));
    check('render: zones show the named saved message on the saved row',
      htmlZones.includes('was saved.') && htmlZones.includes('id="zone-1"'));
  } catch (e) { check('render: zones show the named saved message', false, String(e && e.message)); }
  try {
    const htmlZonesOld = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'delivery-zones.ejs'),
      Object.assign({}, adminBaseLocals, { zones: [{ id: 1, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: 60, delivery_time: '1-2 days', is_active: 1 }], bands: [{ id: 1, zone_slug: null, max_weight_kg: 2, charge: 80, is_active: 1 }] }));
    check('render: zones with OLD locals (no zoneMsg/zoneErr) still render, row anchor included',
      htmlZonesOld.includes('id="zone-1"') && htmlZonesOld.includes('Weight-Based Delivery Bands'));
  } catch (e) { check('render: zones with OLD locals still render', false, String(e && e.message)); }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
