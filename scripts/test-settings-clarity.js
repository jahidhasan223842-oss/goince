// Admin Settings clarity + professionalism (fix/settings-clear-professional
// + fix/settings-save-simplify + fix/settings-tabs-separate-again):
// the 7-tab split (PR #107, then Checkout + Delivery merged into
// Payments by PR #137, then separated again at donal's request) grouped
// the page, but the individual settings were still terse, technical
// and unexplained. This PR is a COPY-ONLY pass
// over views/admin/settings.ejs: every field gets a plain-English help line
// under it, every section gets a 1–2 line description, advanced /
// technical fields are marked "Advanced", the page gets a one-line intro,
// and the dead checkout_village_mode row is REMOVED (the checkout page has
// ONE merged address field since PR #108, governed by the address_line
// mode — the village mode key is stored but inert in
// lib/checkout-settings.js, which this PR does not touch).
//
// Checks: (a) the field-name snapshot — every name that existed before
// still renders with the same name EXCEPT checkout_village_mode, which
// must be GONE from source and render; (b) every remaining field has a
// non-empty help-text element tied to it (a <p class="field-hint"> between
// the field and the next field); (c) every section heading has its
// description line before the first field under it, and both link cards
// keep theirs; (d) the page intro line renders and the old misleading
// intro is gone; (e) all 7 tabs still render and the no-JS fallback still
// shows all panels (no inline display:none); (f) the Change Password form
// is still NOT nested in the main form; plus: advanced fields are marked,
// number fields state their unit and what 0 means where it matters, no
// developer jargon (.env / npx / JSON / Bearer) is left in the copy, and
// no new CSS class or <style> block was invented (existing classes only).
//
// The help-text-per-field and village-mode-gone checks are NEW behaviour:
// they FAIL on the pre-fix file (spot-checked on a worktree at f5ece5e —
// see the header note in the run output when the suite is first run).
//
// Run:  node scripts/test-settings-clarity.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const read = (p) => fs.readFileSync(p, 'utf8');
const renderFile = util.promisify(ejs.renderFile);
const settingsEjs = read(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'));

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// Expected field names AFTER this PR: the PR #107 snapshot (84 names)
// minus checkout_village_mode (removed — dead since PR #108), plus the
// 10 product_delivery_* names (fix/product-delivery-controls), plus the
// hidden settings_tab field (fix/settings-save-simplify — the tab a
// save returns to; a hidden field, so it has no help line of its own),
// plus the 3 chat_login_* names (feat/chat-login-admin-control — the
// Chat Login card on Messages, each with its own help line).
const EXPECTED_NAMES = [
  'whatsapp_number',
  'whatsapp_float_enabled',
  'messages_card',
  'control_source',
  'chat_service_url',
  'chat_service_secret',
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
  'whatsapp_template_name',
  'live_chat_enabled',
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

// Fields whose help line must start with "Advanced" — the technical /
// third-party-key fields. Each hint also says the shop works fine
// without it.
const ADVANCED_FIELDS = [
  'gateway_mode', 'gateway_store_id', 'gateway_store_password',
  'courier_provider', 'courier_mode',
  'steadfast_api_key', 'steadfast_secret_key',
  'pathao_client_id', 'pathao_client_secret', 'pathao_username',
  'pathao_password', 'pathao_store_id',
  'sms_provider', 'sms_endpoint', 'sms_api_key',
  'whatsapp_phone_number_id', 'whatsapp_access_token', 'whatsapp_template_name',
  'vapid_public_key', 'vapid_private_key',
  'backup_retention_days',
];

const TABS = ['shop', 'payments', 'checkout', 'customers', 'delivery', 'messages', 'system'];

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

function stripTags(s) {
  return s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<').trim();
}

// All <p class="field-hint" …>…</p> blocks in a slice, with plain text.
function hintsIn(slice) {
  const out = [];
  const re = /<(?:p class="field-hint"|span class="settings-check-note")[^>]*>([\s\S]*?)<\/(?:p|span)>/g;
  let m;
  while ((m = re.exec(slice)) !== null) out.push(stripTags(m[1]));
  return out;
}

// Ordered name="…" occurrences (name, index) in a string.
function namePositions(src) {
  const out = [];
  const re = /name="([^"]+)"/g;
  let m;
  while ((m = re.exec(src)) !== null) out.push({ name: m[1], at: m.index });
  return out;
}

// The help text tied to one field: the first non-empty field-hint in the
// slice from this field's name="…" to the NEXT field's name="…".
// loyalty_redeem_points shares its hint with loyalty_redeem_taka (one
// hint under the pair's shared box), so its window runs past the pair.
function fieldHint(html, field, positions) {
  const i = positions.findIndex((p) => p.name === field);
  if (i < 0) return null;
  let end = i + 1 < positions.length ? positions[i + 1].at : html.length;
  if (field === 'loyalty_redeem_points') {
    const j = positions.findIndex((p) => p.name === 'loyalty_redeem_taka');
    if (j >= 0) end = j + 1 < positions.length ? positions[j + 1].at : html.length;
  }
  const hints = hintsIn(html.slice(positions[i].at, end));
  return hints.length ? hints[0] : null;
}

(async () => {
  console.log('Admin Settings clarity (fix/settings-clear-professional) checks:');

  // ---------- 1. Field-name snapshot + village mode gone (source) ----------
  const sourceNames = namesInSource(settingsEjs);
  const missing = EXPECTED_NAMES.filter((n) => !sourceNames.includes(n));
  const extra = sourceNames.filter((n) => !EXPECTED_NAMES.includes(n));
  check(`field names: all ${EXPECTED_NAMES.length} remaining names still in settings.ejs (none lost)`,
    missing.length === 0, missing.length ? 'missing: ' + missing.join(', ') : '');
  check('field names: no name added or renamed in settings.ejs',
    extra.length === 0, extra.length ? 'extra: ' + extra.join(', ') : '');
  check('village mode: checkout_village_mode is GONE from settings.ejs (dead since PR #108)',
    !settingsEjs.includes('checkout_village_mode'));
  check('village mode: no "Village" field label or "(today: …)" developer note survives in the Checkout panel',
    !/Village \(today/.test(settingsEjs) && !/\(today:/.test(settingsEjs));
  check('village mode: the address label now names the ONE merged field (House / Road / Landmark & Village)',
    settingsEjs.includes('House / Road / Landmark &amp; Village'));
  check('village mode: lib/checkout-settings.js is untouched by this PR (the key stays stored, inert — behaviour file, not copy)',
    read(path.join(__dirname, '..', 'lib', 'checkout-settings.js')).includes("checkout_village_mode: 'optional'"));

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
    check('render: checkout_village_mode does not render either',
      !html.includes('checkout_village_mode'));

    // ---------- 3. Every field has a help line (rendered HTML) ----------
    const positions = namePositions(html).filter((p) => p.name !== '_csrf');
    const renderedNames = positions.map((p) => p.name);
    const missingRendered = EXPECTED_NAMES.filter((n) => !n.startsWith('clear_') && !renderedNames.includes(n)); // clear_* ticks render only when a secret is saved
    check('render: every remaining field name renders in the page',
      missingRendered.length === 0, missingRendered.length ? 'missing: ' + missingRendered.join(', ') : '');
    const noHint = EXPECTED_NAMES.filter((n) => {
      if (n === 'settings_tab' || n === 'control_source' || n === 'messages_card' || n.startsWith('clear_')) return false; // hidden / radio group / save buttons — hint sits after the group
      const h = fieldHint(html, n, positions);
      return h === null || h.length < 10;
    });
    check(`help text: every one of the ${EXPECTED_NAMES.length} fields has a non-empty help line tied to it`,
      noHint.length === 0, noHint.length ? 'no help line: ' + noHint.join(', ') : '');

    // Spot-check the wording of a few hints, so a bare "…" line cannot pass.
    const hintOf = (n) => fieldHint(html, n, positions) || '';
    check('help text: gateway mode explains test vs live money',
      /Test mode.*no real money moves/.test(hintOf('gateway_mode')) && /Live mode.*real payments/.test(hintOf('gateway_mode')));
    check('help text: gateway store ID says paste the key and the shop works without it',
      /Paste it here/.test(hintOf('gateway_store_id')) && /shop works without it/.test(hintOf('gateway_store_id')));
    check('help text: delivery charge states the unit (taka) and the free-delivery skip',
      /taka/.test(hintOf('delivery_charge_inside')) && /Free Delivery/.test(hintOf('delivery_charge_inside')));
    check('help text: minimum order states the unit and what 0 means',
      /taka/.test(hintOf('checkout_min_order_amount')) && /0 means no minimum/.test(hintOf('checkout_min_order_amount')));
    check('help text: win-back days states the unit (days)',
      /days/.test(hintOf('winback_days')));
    check('help text: abandoned-cart cooldown states hours and what 0 means',
      /hours/.test(hintOf('abandoned_cart_cooldown_hours')) && /0 means/.test(hintOf('abandoned_cart_cooldown_hours')));
    check('help text: max points discount states taka and what 0 means',
      /taka/.test(hintOf('loyalty_max_redeem_taka')) && /0 means/.test(hintOf('loyalty_max_redeem_taka')));
    check('help text: loyalty earn rate states taka per point with an example',
      /taka/.test(hintOf('loyalty_earn_per')) && /100 means 1 point for every/.test(hintOf('loyalty_earn_per')));
    check('help text: shop phone tells him the format (country code + example)',
      /country code/.test(hintOf('shop_phone')));
    // (fix/product-delivery-controls): the new delivery fields each
    // have a plain-English help line (the generic check above covers
    // all 10); spot-check the wording that must not be vague.
    check('help text: cut-off hour says 17 means 5pm and orders after it dispatch next day',
      /17 means 5pm/.test(hintOf('product_delivery_cutoff_hour')) && /dispatch the next day/.test(hintOf('product_delivery_cutoff_hour')));
    check('help text: show-box says the whole box disappears when unticked',
      /whole delivery box/.test(hintOf('product_delivery_show_box')) && /disappears/.test(hintOf('product_delivery_show_box')));
    check('help text: show-picker says hiding it shows the Inside Dhaka estimate for everyone',
      /Inside Dhaka estimate/.test(hintOf('product_delivery_show_picker')));
    check('help text: inside-days hints state the unit (days) and the 0 to 30 range',
      /days/.test(hintOf('product_delivery_inside_min')) && /0 to 30/.test(hintOf('product_delivery_inside_min')));
    check('help text: show-charge says the Free Delivery line hides with it',
      /Free Delivery/.test(hintOf('product_delivery_show_charge')));

    // ---------- 4. Advanced fields are marked ----------
    const unmarked = ADVANCED_FIELDS.filter((n) => !/^(Advanced|Secret)/.test(hintOf(n) || ''));
    check(`advanced: all ${ADVANCED_FIELDS.length} technical/key fields are marked "Advanced" in their help line`,
      unmarked.length === 0, unmarked.length ? 'unmarked: ' + unmarked.join(', ') : '');
    check('advanced: secret hints say blank keeps the saved one (deduped, fix/admin-fix2)',
      ADVANCED_FIELDS.filter((n) => /Blank keeps the saved one/.test(hintOf(n) || '')).length >= 5);

    // ---------- 5. Every section has its description ----------
    const mainFormStart = html.indexOf('<form action="/admin/settings');
    const mainFormEnd = html.indexOf('</form>', mainFormStart);
    const mainForm = html.slice(mainFormStart, mainFormEnd);
    const headingRe = /<(h[34])(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
    const headings = [];
    let hm;
    while ((hm = headingRe.exec(mainForm)) !== null) {
      headings.push({ text: stripTags(hm[2]), at: hm.index, end: hm.index + hm[0].length });
    }
    const noDesc = [];
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      // Slice from the heading to the FIRST field after it (or the next
      // heading, whichever comes first) — the description must sit there,
      // not somewhere far down the section.
      const nextField = mainForm.slice(h.end).search(/name="/);
      const nextHeading = i + 1 < headings.length ? headings[i + 1].at : mainForm.length;
      const cut = nextField < 0 ? nextHeading : Math.min(h.end + nextField, nextHeading);
      const hints = hintsIn(mainForm.slice(h.end, cut));
      if (!hints.length || hints[0].length < 10) noDesc.push(h.text);
    }
    check(`sections: all ${headings.length} section headings (h3/h4) have a description line before their first field`,
      noDesc.length === 0, noDesc.length ? 'no description: ' + noDesc.join(' | ') : '');
    check('sections: the Mobile Banking link card names its one home (fix/admin-fix2)',
      mainForm.includes('managed in ONE place only'));
    check('sections: Delivery tab names Delivery Zones as the one charge home (fix/admin-fix2)',
      mainForm.includes('one place that decides the charge'));
    check('sections: the Change Password card still has its description line',
      html.includes('Change the password you use to sign in to the admin panel.'));

    // ---------- 6. Page intro ----------
    check('intro: the page intro line renders ("nothing changes until you do")',
      html.includes('Control how your shop looks and works')
      && html.includes('nothing changes until you do'));
    check('intro: the old misleading intro is gone ("appear … right away" promised changes without saving)',
      !html.includes('Changes made here appear on the homepage and footer right away'));

    // ---------- 7. Tabs + no-JS fallback ----------
    check('tabs: all 7 tab buttons and panels still render',
      TABS.every((t) => html.includes(`data-settings-tab="${t}"`)
        && html.includes(`data-settings-panel="${t}"`)));
    check('tabs: Shop is still the default active tab in the static HTML',
      html.includes('id="settings-tab-shop" role="tab" aria-selected="true"')
      && html.includes('<section class="settings-panel is-active" id="settings-panel-shop"'));
    check('no-JS: rendered HTML has no inline display:none anywhere',
      !/display:\s*none/.test(html));
    check('no-JS: non-active panels hidden + noscript unhides (fix/settings-sticky-save)',
      (html.match(/<section class="settings-panel[^>]* hidden>/g) || []).length === 6
      && html.includes('<noscript><style>.settings-panel[hidden]'));
    check('no-JS: the EJS source has no display:none in the tab markup either',
      !/display:\s*none/.test(settingsEjs));

    // ---------- 8. Change Password still a separate form ----------
    const mainClose = html.indexOf('</form>', mainFormStart);
    const pwOpen = html.indexOf('action="/admin/settings/change-password"');
    check('password: the Change Password form starts AFTER the main </form> (never nested)',
      mainClose > 0 && pwOpen > mainClose);
    check('password: its three fields each have a help line too',
      ['current_password', 'new_password', 'confirm_password'].every((n) => {
        const h = fieldHint(html, n, positions);
        return h !== null && h.length >= 10;
      }));

    // ---------- 9. Copy hygiene: no jargon, no new CSS ----------
    check('copy: no developer jargon left in the page (.env / npx / JSON / Bearer / base64url)',
      !/\.env|npx|JSON|Bearer|base64url/.test(settingsEjs));
    check('copy: no "(today: …)" developer-note labels survive anywhere',
      !/\(today:/.test(settingsEjs));
    check('copy: settings.ejs still has no Bangla letters (admin copy stays English; the ৳ sign is not Bangla text)',
      !/[\u0985-\u09E5]/.test(settingsEjs));
    const classRe = /class="([^"]+)"/g;
    const usedClasses = new Set();
    let cm;
    // Strip EJS tags first: the panel class is now server-driven
    // (class="settings-panel<%= _activeTab === 'shop' ? ' is-active' : '' %>"),
    // and the raw EJS code is not a class name.
    const ejsFree = settingsEjs.replace(/<%[\s\S]*?%>/g, '');
    while ((cm = classRe.exec(ejsFree)) !== null) {
      cm[1].split(/\s+/).forEach((c) => { if (c) usedClasses.add(c); });
    }
    const allowedClasses = new Set(['field-hint', 'success-msg', 'admin-form', 'admin-form--wide',
      'settings-tabs', 'settings-tablist', 'settings-tab', 'settings-panel', 'is-active',
      'settings-panel-title', 'table-responsive', 'admin-table', 'btn-primary', 'settings-link-card',
      // feat/chat-login-admin-control: btn-secondary is the existing
      // admin secondary-button class (public/css/style.css), used by
      // the Chat Login card's Remove action — not a new class.
      'btn-secondary',
      // fix/admin-fix2: masked secret row + toggle, image previews.
      'secret-field-row', 'secret-toggle-btn', 'admin-image-preview',
      'admin-image-preview--square', 'admin-image-preview--social',
      'sticky-save-bar', 'error-msg',
      // feat/settings-beauty: page head, cards, save bar, stats, status.
      'settings-page-head', 'settings-page-badge', 'settings-form', 'settings-panel-desc',
      'settings-card', 'settings-card--danger', 'settings-card--security',
      // fix/settings-fix4: in-panel save rows replace the sticky bar.
      'settings-panel-save', 'settings-panel-save--bottom', 'settings-panel-save-btn', 'settings-details', 'settings-dirty', 'settings-clean', 'settings-warn', 'settings-example',
      'settings-inline-fields', 'settings-actions', 'settings-strength',
      'settings-status', 'settings-status--ok', 'settings-status--warn', 'settings-status--bad',
      'settings-stat-grid', 'settings-stat', 'settings-stat-label',
      // fix/settings-sticky-save: breadcrumb + preview row.
      'settings-breadcrumb', 'settings-preview',
      // fix/payments-pro: checkout summary + status pills.
      'settings-pay-summary', 'settings-pay-summary-text', 'settings-pay-pills',
      'settings-pay-pill', 'is-on', 'is-warn', 'is-off', 'settings-check-note',
      // fix/checkout-pro: checkout summary card.
      'settings-co-summary', 'settings-co-summary-text',
      // fix/messages-pro: message status + WhatsApp number card.
      'msg-summary', 'msg-pills', 'msg-pill', 'msg-whatsapp-number', 'msg-current-number', 'msg-wa-link',
      // fix/messages-pro2: per-card save, modal, toast, inline errors.
      'settings-toast', 'msg-control-source', 'msg-controlled-note', 'msg-card-save',
      'msg-unsaved', 'field-error', 'msg-pill--inline', 'btn-danger-outline',
      'msg-modal', 'msg-modal-backdrop', 'msg-modal-box', 'msg-modal-title', 'btn-danger',
      'is-controlled-elsewhere']);
    const newClasses = Array.from(usedClasses).filter((c) => !allowedClasses.has(c));
    check('css: only known admin classes are used (fix/admin-fix2 classes allowed)',
      newClasses.length === 0, newClasses.length ? 'new classes: ' + newClasses.join(', ') : '');
    check('css: only the noscript unhide <style> block in settings.ejs',
      (settingsEjs.match(/<style/g) || []).length === 1 && settingsEjs.includes('<noscript><style>'));
    check('css: the file still uses the existing muted help-text markup (field-hint) for every note',
      (settingsEjs.match(/<p class="field-hint"/g) || []).length >= 80);
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
