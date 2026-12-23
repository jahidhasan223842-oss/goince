'use strict';
// fix/messages-pro2 — every live-audit fault on the Messages tab.
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-messages-pro2.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const renderFile = util.promisify(ejs.renderFile);
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const msg = require('../lib/messages-settings');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('PASS ' + m); };

const base = { siteName: 'Goince', siteSettings: {}, theme: 'dark', csrfToken: 't', adminEmail: 'a@b.c', adminRole: 'Owner', adminPermissions: null,
  adminNotifications: { pendingOrders: 0, phoneQueue: 0, unreadMessages: 0, pendingReviews: 0, openOrders: 0, unreadChats: 0, pendingReturns: 0, total: 0 },
  adminCurrentPath: '/admin/settings', searchQuery: '', activeTab: 'messages', shopPhone: '+8801814697896', deliveryChargeInside: 60, deliveryChargeOutside: 120,
  heroTitle: '', heroSubtitle: '', announcementText: '', shopAddress: '', facebookUrl: '', heroProductId: '', footerAbout: '', shopEmail: '', footerHours: '',
  youtubeUrl: '', instagramUrl: '', paymentMode: 'manual', gatewayProvider: 'none', gatewayEnabled: '0', gatewayStoreId: '', gatewayMode: 'sandbox',
  gatewayPasswordSet: false, courierProvider: 'none', courierEnabled: '0', courierMode: 'sandbox', courierSteadfastKeySet: false, courierPathaoSecretSet: false,
  courierPathaoPasswordSet: false, pathaoClientId: '', pathaoUsername: '', pathaoStoreId: '', whatsappPhoneNumberId: '', whatsappTokenSet: false,
  whatsappTemplateName: 'invoice_pdf', logoUrl: '/logo.png', faviconUrl: '/favicon.png', ogImageUrl: '/og.png', retention: {}, products: [], message: null, pwMessage: null,
  chatConnection: { url: 'https://expert.goince.com', secretSet: true, status: 'connected', reason: 'Connected. The shop and live chat can talk to each other.', statusAt: '23 Dec 2026, 10:12 PM', flash: '' },
  chatLogin: { email: 'chat@goince.com', configured: true, flash: null }, controlSource: 'shop' };
const panel = (h) => { const a = h.indexOf('data-settings-panel="messages"'); return h.slice(a, h.indexOf('data-settings-panel="system"', a)); };

(async () => {
  /* lib: validation + card keys + Dhaka time */
  ok(msg.validateMessages({ whatsapp_number: '123' }, { card: 'whatsapp' }).code === 'whatsapp', 'bad BD number blocked');
  ok(!msg.validateMessages({ whatsapp_number: '01814697896' }, { card: 'whatsapp' }), 'good BD number passes');
  ok(!msg.validateMessages({ whatsapp_number: '123' }, { card: 'sms' }), 'other card not blocked by whatsapp field');
  ok(msg.validateMessages({ sms_enabled: '1', sms_provider: 'none', sms_endpoint: '' }, { card: 'sms' }).code === 'sms-incomplete', 'SMS on without provider/url/key blocked');
  ok(!msg.validateMessages({ sms_enabled: '1', sms_provider: 'generic', sms_endpoint: 'https://api.example.com/send' }, { card: 'sms', smsKeySet: true }), 'SMS ready with saved key passes');
  ok(msg.validateMessages({ sms_endpoint: 'http://api.example.com' }, { card: 'sms' }).code === 'sms-url', 'SMS http url blocked');
  ok(msg.validateMessages({ whatsapp_phone_number_id: '01814697896x' }, { card: 'invoice' }).code === 'wa-id', 'phone number id numeric only');
  ok(msg.validateMessages({ whatsapp_template_name: 'Invoice PDF' }, { card: 'invoice' }).code === 'wa-template', 'template name format');
  ok(msg.formatDhakaTime('2026-12-23T16:12:00.000Z') === '23 Dec 2026, 10:12 PM', 'Dhaka timestamp with space');
  ok(msg.CARD_KEYS.whatsapp.join() === 'whatsapp_number,whatsapp_float_enabled', 'whatsapp card keys only');
  ok(!Object.values(msg.CARD_KEYS).flat().includes('chat_service_secret'), 'no card saves connection secret');

  const html = await renderFile(path.join(root, 'views/admin/settings.ejs'), base);
  const p = panel(html);
  /* 12 per-card save, no bottom save */
  ok(!p.includes('Save Message Settings'), 'bottom Save Message Settings removed');
  ['control', 'whatsapp', 'livechat', 'sms', 'invoice'].forEach((c) =>
    ok(p.includes('name="messages_card" value="' + c + '"'), 'own Save button: ' + c));
  ok(p.includes('Each card saves only itself'), 'per-card promise is true in copy');
  /* 1 remove modal, no native confirm */
  ok(p.includes('data-open-remove-modal') && html.includes('data-remove-modal') && html.includes('form="chat-login-remove-form"'), 'remove uses in-page modal');
  ok(!/Remove chat login[^<]*onclick|onclick="return confirm\('Remove/.test(p), 'no native confirm on remove');
  /* 6 prefill current number */
  ok(/id="whatsapp-number"[^>]*value="\+8801814697896"/.test(p), 'whatsapp field prefilled with current (shop phone)');
  /* 10/11 copy + redundant connected */
  ok(!p.includes('tick at the top'), 'wrong tick-at-top copy gone');
  ok((p.match(/Connected/g) || []).length === 2, 'no redundant Connected text (pill + status only)');
  ok(p.includes('(last test: 23 Dec 2026, 10:12 PM)'), 'human timestamp shown');
  /* secret placeholder + inline pills */
  ok(p.includes('Saved — leave blank to keep'), 'secret placeholder');
  ok(p.includes('msg-pill--inline'), 'saved pills inline');
  /* breadcrumb/nav Messages */
  ok(html.includes('id="settings-crumb-tab"') && html.includes('>Messages</span>'), 'breadcrumb shows Messages');
  ok(!/label: '[^']*(📦|⚙|🏠|💬|✉)/.test(read('views/partials/admin-header.ejs')), 'nav emoji removed');

  /* control source = chat renders disabled + grey */
  const p2 = panel(await renderFile(path.join(root, 'views/admin/settings.ejs'), { ...base, controlSource: 'chat' }));
  ok(/name="whatsapp_number" data-control-target disabled/.test(p2)
    && /name="live_chat_enabled" data-control-target disabled/.test(p2)
    && p2.includes('is-controlled-elsewhere')
    && p2.includes('Controlled from Live Chat console'), 'source=chat disables + greys controls');

  /* routes: PRG, card filter, status preserve, https */
  const admin = read('routes/admin.js');
  ok(admin.includes("res.redirect('/admin/settings?tab=' + activeTab + '&saved=1'"), 'save redirects ?tab= (no _csrf in URL)');
  ok(admin.includes('msgSettings.CARD_KEYS[messagesCard].includes(key)'), 'card save filters keys server-side');
  ok(admin.includes('connChanged') && admin.includes('probeOk'), 'unchanged connection keeps Connected status');
  ok(admin.includes('#msg-card-'), 'redirect anchors to the card');
  ok(admin.includes('formatDhakaTime'), 'route formats last-test time');

  /* chat logo fallback */
  ok(read('chat-service/views/login.ejs').includes("onerror=\"this.onerror=null;this.src='/pwa/icon-192.png';\""), 'expert login logo fallback');

  /* JS behaviour in jsdom */
  const js = read('public/js/admin-settings-tabs.js');
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(html, { url: 'https://goince.com/admin/settings?tab=messages', runScripts: 'outside-only' });
  dom.window.eval(js);
  const d = dom.window.document;
  const fire = (el, type) => el.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
  /* 4 control source toggles disabled immediately */
  const chatRadio = d.querySelector('input[name="control_source"][value="chat"]');
  const shopRadio = d.querySelector('input[name="control_source"][value="shop"]');
  chatRadio.checked = true; fire(chatRadio, 'change');
  ok(d.querySelector('[name="whatsapp_number"]').disabled
    && d.querySelector('[name="live_chat_enabled"]').disabled
    && d.querySelector('#msg-card-whatsapp').classList.contains('is-controlled-elsewhere'),
    'JS: source=chat disables immediately');
  shopRadio.checked = true; fire(shopRadio, 'change');
  ok(!d.querySelector('[name="whatsapp_number"]').disabled, 'JS: source=shop re-enables');
  /* 5 pills live + Unsaved */
  const waToggle = d.querySelector('[name="whatsapp_float_enabled"]');
  waToggle.checked = false; fire(waToggle, 'change');
  ok(d.querySelector('[data-msg-pill="whatsapp"]').textContent.includes('Off')
    && d.querySelector('[data-msg-pill="whatsapp"]').textContent.includes('Unsaved'), 'JS: WhatsApp pill live + Unsaved');
  const lcToggle = d.querySelector('[name="live_chat_enabled"]');
  lcToggle.checked = false; fire(lcToggle, 'change');
  ok(d.querySelector('[data-msg-pill="livechat"]').textContent.includes('Off')
    && d.querySelector('[data-msg-pill="livechat"]').textContent.includes('Unsaved'), 'JS: Live Chat pill live + Unsaved');
  /* 6/7/8 inline validation */
  const num = d.querySelector('[name="whatsapp_number"]');
  num.value = '123'; fire(num, 'input');
  ok(!d.querySelector('[data-error-for="whatsapp_number"]').hidden, 'JS: BD number inline error');
  const url = d.querySelector('[name="chat_service_url"]');
  url.value = 'http://expert.goince.com'; fire(url, 'input');
  ok(!d.querySelector('[data-error-for="chat_service_url"]').hidden, 'JS: chat URL must be https');
  const pw = d.querySelector('[name="chat_login_password"]');
  const pw2 = d.querySelector('[name="chat_login_password_confirm"]');
  pw.value = 'password123'; fire(pw, 'input');
  pw2.value = 'different123'; fire(pw2, 'input');
  ok(d.querySelector('[data-error-for="chat_login_password_confirm"]').textContent.includes('do not match'), 'JS: password mismatch inline');
  const smsOn = d.querySelector('[name="sms_enabled"]');
  smsOn.checked = true; fire(smsOn, 'change');
  ok(!d.querySelector('[data-error-for="sms_enabled"]').hidden, 'JS: SMS on incomplete warns');
  const tpl = d.querySelector('[name="whatsapp_template_name"]');
  tpl.value = 'my_template'; fire(tpl, 'input');
  ok(d.querySelector('[data-template-preview]').textContent.includes('"my_template"'), 'JS: template preview uses entered name');
  /* 1 modal opens/closes */
  d.querySelector('[data-open-remove-modal]').click();
  ok(!d.querySelector('[data-remove-modal]').hidden, 'JS: remove modal opens');
  d.querySelector('[data-remove-modal] [data-close-remove-modal].btn-secondary').click();
  ok(d.querySelector('[data-remove-modal]').hidden, 'JS: remove modal cancels');

  const css = read('public/css/style.css');
  ok(css.includes('scroll-margin-top:150px') && css.includes('.msg-modal') && css.includes('.settings-toast'), 'css: sticky overlap, modal, toast');
  ok(!/\.msg-pill\{width:100%/.test(css.slice(css.indexOf('fix/messages-pro2'))), 'css: pills not full-width on mobile');

  console.log('\nmessages-pro2: ' + n + '/' + n + ' pass');
})().catch((e) => { console.error(e); process.exit(1); });
