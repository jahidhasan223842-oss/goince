// fix/payments-pro — Payments tab professional audit: checkout
// summary, contradiction warning, unusable providers disabled,
// secret saved state, live JS summary, widths/mobile/dark.
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-payments-pro.js
'use strict';
const fs = require('fs'); const path = require('path'); const util = require('util');
const ejs = require('ejs'); const renderFile = util.promisify(ejs.renderFile);
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const src = read('views/admin/settings.ejs'); const css = read('public/css/style.css');
const js = read('public/js/admin-settings-tabs.js');
let pass = 0, fail = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); ok ? pass++ : fail++; };
const base = {
  siteName:'Goince', siteSettings:{}, theme:'dark', csrfToken:'t', adminEmail:'a@b.c', adminRole:'Owner', adminPermissions:null,
  adminNotifications:{pendingOrders:0,phoneQueue:0,unreadMessages:0,pendingReviews:0,openOrders:0,unreadChats:0,pendingReturns:0,total:0},
  adminCurrentPath:'/admin/settings', searchQuery:'', activeTab:'payments',
  shopPhone:'+8801', deliveryChargeInside:60, deliveryChargeOutside:120, heroTitle:'', heroSubtitle:'', announcementText:'',
  shopAddress:'', facebookUrl:'', heroProductId:'', footerAbout:'', shopEmail:'', footerHours:'', youtubeUrl:'', instagramUrl:'',
  paymentMode:'manual', gatewayProvider:'none', gatewayEnabled:'0', gatewayStoreId:'', gatewayMode:'sandbox', gatewayPasswordSet:false,
  courierProvider:'none', courierEnabled:'0', courierMode:'sandbox', courierSteadfastKeySet:false, courierPathaoSecretSet:false,
  courierPathaoPasswordSet:false, pathaoClientId:'', pathaoUsername:'', pathaoStoreId:'',
  whatsappPhoneNumberId:'', whatsappTokenSet:false, whatsappTemplateName:'invoice_pdf',
  logoUrl:'/logo.png', faviconUrl:'/favicon.png', ogImageUrl:'/og.png', retention:{}, products:[], message:null, pwMessage:null,
};
const panel = (html) => {
  const start = html.indexOf('data-settings-panel="payments"');
  const next = html.indexOf('data-settings-panel="checkout"', start);
  return html.slice(start, next);
};
(async () => {
  // Default live state: manual, no gateway.
  let html = await renderFile(path.join(root,'views/admin/settings.ejs'), base);
  let p = panel(html);
  check('summary: manual state says COD + mobile banking, gateway not shown',
    p.includes('What Customers See at Checkout') &&
    p.includes('Checkout shows: Cash on Delivery and mobile banking numbers. Online payment is not shown.') &&
    p.includes('Online gateway: Off') && p.includes('data-pay-warning hidden'));
  check('manual card: one home + published-number warning + button',
    p.includes('managed in ONE place only') && p.includes('shown to customers at checkout') &&
    p.includes('>Open Payment Methods</a>') && p.includes('/admin/settings#tab=checkout'));
  check('COD precedence: ordered, plain, current switch state',
    p.includes('Cash on Delivery — which switch wins') && p.includes('(currently ON)'));
  check('unusable providers disabled + labelled',
    p.includes('value="shurjopay"') && p.includes('ShurjoPay (not available yet)') &&
    /value="bkash"[^>]*disabled/.test(p) && /value="shurjopay"[^>]*disabled/.test(p));
  check('secret: Not set yet pill + paste placeholder',
    p.includes('data-pay-pill-secret>Not set yet') && p.includes('placeholder="Paste the Store Password"'));
  check('gateway fields hidden only when no provider', p.includes('data-gateway-fields hidden'));
  check('labels tied to fields (for/id)',
    p.includes('for="payment-mode"') && p.includes('id="payment-mode"') &&
    p.includes('for="gateway-provider"') && p.includes('for="gateway-store-id"') &&
    p.includes('for="secret-gateway-store-password"'));
  check('no duplicate Example: e.g. placeholder, long dev paragraph collapsed',
    !p.includes('Example: e.g.') && p.includes('<details class="settings-details"><summary>How online payment works</summary>'));
  check('one save, correct label', (p.match(/Save Payment Settings/g)||[]).length === 1);

  // Contradiction: gateway mode picked, gateway not ready.
  html = await renderFile(path.join(root,'views/admin/settings.ejs'),
    { ...base, paymentMode:'gateway', gatewayProvider:'sslcommerz', gatewayEnabled:'1' });
  p = panel(html);
  check('contradiction: warning + summary stays manual + Not ready pill',
    p.includes('gateway is not ready yet') && p.includes('Online gateway: Not ready') &&
    p.includes('Online payment is not shown'));
  check('gateway fields visible for credentials before ready', !p.includes('data-gateway-fields hidden'));

  // Ready + both + live + secret saved.
  html = await renderFile(path.join(root,'views/admin/settings.ejs'),
    { ...base, paymentMode:'both', gatewayProvider:'sslcommerz', gatewayEnabled:'1',
      gatewayStoreId:'goince001', gatewayPasswordSet:true, gatewayMode:'live' });
  p = panel(html);
  check('ready both/live: summary lists all three, Live pill, Saved pill',
    p.includes('mobile banking numbers, and Online Payment (SSLCommerz)') &&
    p.includes('Online gateway: Live') && p.includes('data-pay-pill-secret>Saved') &&
    p.includes('placeholder="Leave blank to keep the saved password"'));

  // Ready + gateway only + sandbox.
  html = await renderFile(path.join(root,'views/admin/settings.ejs'),
    { ...base, paymentMode:'gateway', gatewayProvider:'sslcommerz', gatewayEnabled:'1',
      gatewayStoreId:'goince001', gatewayPasswordSet:true, gatewayMode:'sandbox' });
  p = panel(html);
  check('ready gateway-only/test: COD hidden stated, Test mode pill',
    p.includes('Online Payment (SSLCommerz) only') && p.includes('mobile banking: Hidden') &&
    p.includes('Online gateway: Test mode'));

  // Legacy saved unusable provider: warning, still renders selected.
  html = await renderFile(path.join(root,'views/admin/settings.ejs'),
    { ...base, gatewayProvider:'shurjopay', gatewayEnabled:'1' });
  p = panel(html);
  check('legacy provider: not-available warning, no online payment promised',
    p.includes('This provider is not available yet') && p.includes('Online payment is not shown'));

  check('css: payments widths + pills + dark + mobile',
    css.includes('#settings-panel-payments select') && css.includes('max-width:640px') &&
    css.includes('html[data-theme="dark"] .settings-pay-pill.is-on') &&
    css.includes('#settings-panel-payments .settings-actions .btn-secondary{width:100%}'));
  check('js: live summary/warning + fields on provider choice',
    js.includes('data-pay-summary') && js.includes('gateway is not ready yet') &&
    js.includes("box.hidden=!(prov&&prov.value!=='none')") &&
    js.includes("'payment_mode','gateway_mode'"));

  // jsdom: changing mode live-updates summary + warning.
  try {
    const { JSDOM } = require('jsdom');
    html = await renderFile(path.join(root,'views/admin/settings.ejs'), base);
    const dom = new JSDOM(html, { url:'https://goince.com/admin/settings#tab=payments', runScripts:'outside-only' });
    dom.window.eval(js);
    const d = dom.window.document;
    const mode = d.querySelector('[name="payment_mode"]');
    mode.value = 'gateway';
    mode.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
    check('jsdom: gateway mode without gateway warns live, summary unchanged',
      !d.querySelector('[data-pay-warning]').hidden &&
      d.querySelector('[data-pay-summary]').textContent.includes('Online payment is not shown'));
    const prov = d.querySelector('[name="gateway_provider"]');
    prov.value = 'sslcommerz';
    prov.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
    check('jsdom: choosing provider reveals credential fields',
      !d.querySelector('[data-gateway-fields]').hidden);
    d.querySelector('[name="gateway_enabled"]').checked = true;
    d.querySelector('[name="gateway_store_id"]').value = 'goince001';
    d.querySelector('[name="gateway_store_password"]').value = 'x';
    d.querySelector('[name="gateway_store_password"]')
      .dispatchEvent(new dom.window.Event('input', { bubbles:true }));
    check('jsdom: ready gateway-only updates summary + pills, warning clears',
      d.querySelector('[data-pay-summary]').textContent.includes('Online Payment (SSLCommerz) only') &&
      d.querySelector('[data-pay-pill-gateway]').textContent.includes('Test mode') &&
      d.querySelector('[data-pay-warning]').hidden);
  } catch (e) { check('jsdom live summary (' + e.message + ')', false); }

  console.log(pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})();
