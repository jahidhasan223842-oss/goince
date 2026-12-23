// fix/checkout-pro — Checkout tab professional audit: customer
// summary, contradiction warning, split cards, live JS summary.
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-checkout-pro.js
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
  adminCurrentPath:'/admin/settings', searchQuery:'', activeTab:'checkout',
  shopPhone:'+8801', deliveryChargeInside:60, deliveryChargeOutside:120, heroTitle:'', heroSubtitle:'', announcementText:'',
  shopAddress:'', facebookUrl:'', heroProductId:'', footerAbout:'', shopEmail:'', footerHours:'', youtubeUrl:'', instagramUrl:'',
  paymentMode:'manual', gatewayProvider:'none', gatewayEnabled:'0', gatewayStoreId:'', gatewayMode:'sandbox', gatewayPasswordSet:false,
  courierProvider:'none', courierEnabled:'0', courierMode:'sandbox', courierSteadfastKeySet:false, courierPathaoSecretSet:false,
  courierPathaoPasswordSet:false, pathaoClientId:'', pathaoUsername:'', pathaoStoreId:'',
  whatsappPhoneNumberId:'', whatsappTokenSet:false, whatsappTemplateName:'invoice_pdf',
  logoUrl:'/logo.png', faviconUrl:'/favicon.png', ogImageUrl:'/og.png', retention:{}, products:[], message:null, pwMessage:null,
};
const panel = (html) => {
  const start = html.indexOf('data-settings-panel="checkout"');
  const next = html.indexOf('data-settings-panel="customers"', start);
  return html.slice(start, next);
};
(async () => {
  let html = await renderFile(path.join(root,'views/admin/settings.ejs'), base);
  let p = panel(html);
  check('summary: guest + COD + no minimum stated plainly',
    p.includes('What Customers See at Checkout') &&
    p.includes('Anyone can order — no account needed.') &&
    p.includes('Cash on Delivery is offered') && p.includes('no minimum order amount') &&
    p.includes('Guest checkout: Allowed') && p.includes('Minimum order: None'));
  check('summary: also-required lists default required fields only',
    p.includes('Also required: Area / Thana, House / Road / Landmark'));
  check('split cards, no mega card', ['Checkout Fields','Checkout Sections','Checkout Rules'].every(t=>p.includes('<h3>'+t+'</h3>')) && !p.includes('Fields, Sections'));
  check('labels tied for/id', ['checkout-email-mode','checkout-area-mode','checkout-address-mode','checkout-min-order'].every(id=>p.includes('for="'+id+'"')&&p.includes('id="'+id+'"')));
  check('short labels, no long parenthetical checkbox labels',
    !p.includes('(when OFF,') && !p.includes('(logged-in customers with points;') && p.includes('settings-check-note'));
  check('minimum: unit, before-delivery, worked example, inputmode',
    p.includes('Minimum Order Amount (৳)') && p.includes('before delivery charge') &&
    p.includes('500 means a ৳399 product alone cannot be ordered') && p.includes('inputmode="numeric"'));
  check('one save correct label', (p.match(/Save Checkout Settings/g)||[]).length===1);
  check('guest warning hidden by default server-side', p.includes('data-guest-warn hidden'));
  check('links to Payments/Customers tabs (one home each)',
    p.includes('/admin/settings#tab=payments') && p.includes('/admin/settings#tab=customers'));

  // Contradictions + strict state.
  html = await renderFile(path.join(root,'views/admin/settings.ejs'),
    { ...base, checkout:{ checkout_guest_allowed:'0', checkout_cod_allowed:'0',
      checkout_show_reassurance:'1', checkout_min_order_amount:'500',
      checkout_email_mode:'required', checkout_area_mode:'hidden', checkout_address_line_mode:'optional' } });
  p = panel(html);
  check('strict: summary + pills match', p.includes('must create an account') &&
    p.includes('Cash on Delivery is hidden for every product') && p.includes('Orders under ৳500') &&
    p.includes('Guest checkout: Off') && p.includes('Minimum order: ৳500') &&
    p.includes('Also required: Email'));
  check('contradiction: COD off + reassurance on warns', p.includes('still say') && !p.includes('data-co-warning hidden'));
  check('guest warning shown server-side when off', !p.includes('data-guest-warn hidden') && p.includes('Guest checkout is off'));

  check('css: checkout widths/notes/hidden/mobile',
    css.includes('#settings-panel-checkout select{max-width:640px}') &&
    css.includes('#settings-panel-checkout .settings-check-note') &&
    css.includes('[data-co-warning][hidden]') && css.includes('#settings-panel-checkout select{max-width:100%}'));
  check('js: live summary present', js.includes('data-co-summary') && js.includes('checkoutSummary'));

  try {
    const { JSDOM } = require('jsdom');
    html = await renderFile(path.join(root,'views/admin/settings.ejs'), base);
    const dom = new JSDOM(html, { url:'https://goince.com/admin/settings#tab=checkout', runScripts:'outside-only' });
    dom.window.eval(js);
    const d = dom.window.document;
    const cod = d.querySelector('[name="checkout_cod_allowed"]');
    cod.checked = false;
    cod.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
    check('jsdom: COD off updates summary/pill + reassurance warning live',
      d.querySelector('[data-co-summary]').textContent.includes('hidden for every product') &&
      d.querySelector('[data-co-pill-cod]').textContent.includes('Hidden') &&
      !d.querySelector('[data-co-warning]').hidden);
    const min = d.querySelector('[name="checkout_min_order_amount"]');
    min.value = '500';
    min.dispatchEvent(new dom.window.Event('input', { bubbles:true }));
    check('jsdom: minimum updates live', d.querySelector('[data-co-pill-min]').textContent.includes('৳500'));
    const guest = d.querySelector('[name="checkout_guest_allowed"]');
    guest.checked = false;
    guest.dispatchEvent(new dom.window.Event('change', { bubbles:true }));
    check('jsdom: guest off updates summary + warning',
      d.querySelector('[data-co-summary]').textContent.includes('must create an account') &&
      !d.querySelector('[data-guest-warn]').hidden);
  } catch (e) { check('jsdom live summary (' + e.message + ')', false); }

  console.log(pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})();
