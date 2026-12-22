// fix/settings-sticky-save — only active tab save bar paints.
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-settings-sticky-save.js
'use strict';
const fs = require('fs'); const path = require('path'); const util = require('util');
const ejs = require('ejs'); const renderFile = util.promisify(ejs.renderFile);
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const src = read('views/admin/settings.ejs'); const css = read('public/css/style.css');
const js = read('public/js/admin-settings-tabs.js');
let pass = 0, fail = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); ok ? pass++ : fail++; };
(async () => {
  check('css: hidden panel never paints', css.includes('.settings-panel[hidden] { display:none !important; }'));
  check('css: non-active save bar hidden', css.includes('.settings-panel:not(.is-active) .settings-save-bar { display:none !important; }'));
  check('css: no horizontal scrollbar (clip + wrap tabs + table fits)',
    css.includes('.admin-content .settings-form { overflow-x:clip; }') &&
    css.includes('.settings-form .settings-tablist { flex-wrap:wrap; overflow-x:visible; }') &&
    css.includes('.settings-card .admin-table { min-width:0; width:100%; }'));
  check('css: clean preview thumbnail row', css.includes('.settings-preview { display:flex') && css.includes('.settings-preview .admin-image-preview--square { width:48px; height:48px;'));
  check('js: toggles panel hidden with active', js.includes('panels[j].hidden = !isActive;'));
  check('js: tab switch scrolls to top, initial paint does not',
    js.includes("activate(id, true, true)") && js.includes('window.scrollTo(0, 0)') &&
    js.includes('activate(tabFromHash() || serverActiveTab() || DEFAULT_TAB, false);'));
  check('js: breadcrumb follows tab', js.includes("getElementById('settings-breadcrumb-tab')") && js.includes('crumb.textContent = TAB_LABELS[id]'));
  check('markup: breadcrumb + noscript fallback', src.includes('id="settings-breadcrumb-tab"') && src.includes('<noscript><style>.settings-panel[hidden]'));
  check('markup: previews not inline in label', !src.includes('(current: <img') && (src.match(/class="settings-preview"/g) || []).length === 3);
  const locals = {
    siteName:'Goince', siteSettings:{}, theme:'dark', csrfToken:'t', adminEmail:'a@b.c', adminRole:'Owner', adminPermissions:null,
    adminNotifications:{pendingOrders:0,phoneQueue:0,unreadMessages:0,pendingReviews:0,openOrders:0,unreadChats:0,pendingReturns:0,total:0},
    adminCurrentPath:'/admin/settings', searchQuery:'', activeTab:'payments',
    shopPhone:'+8801', deliveryChargeInside:60, deliveryChargeOutside:120, heroTitle:'', heroSubtitle:'', announcementText:'',
    shopAddress:'', facebookUrl:'', heroProductId:'', footerAbout:'', shopEmail:'', footerHours:'', youtubeUrl:'', instagramUrl:'',
    paymentMode:'manual', gatewayProvider:'none', gatewayEnabled:'0', gatewayStoreId:'', gatewayMode:'sandbox', gatewayPasswordSet:true,
    courierProvider:'none', courierEnabled:'0', courierMode:'sandbox', courierSteadfastKeySet:false, courierPathaoSecretSet:false,
    courierPathaoPasswordSet:false, pathaoClientId:'', pathaoUsername:'', pathaoStoreId:'',
    whatsappPhoneNumberId:'', whatsappTokenSet:false, whatsappTemplateName:'invoice_pdf',
    logoUrl:'/logo.png', faviconUrl:'/favicon.png', ogImageUrl:'/og.png', retention:{}, products:[], message:null, pwMessage:null,
  };
  const html = await renderFile(path.join(root,'views/admin/settings.ejs'), locals);
  const panels = [...html.matchAll(/<section class="settings-panel([^"]*)"[^>]*data-settings-panel="(\w+)"[^>]*>/g)];
  check('render: 7 panels, only payments active+visible',
    panels.length === 7 && panels.every(m => m[2] === 'payments'
      ? m[1].includes('is-active') && !m[0].includes(' hidden')
      : !m[1].includes('is-active') && m[0].includes(' hidden')));
  check('render: 3 clean previews with alt text',
    (html.match(/class="settings-preview"/g) || []).length === 3 &&
    html.includes('alt="Current main logo"') && html.includes('alt="Current social share image"'));
  check('render: breadcrumb present', html.includes('id="settings-breadcrumb-tab"'));
  check('render: exactly ONE save bar, label=payments', (html.match(/class="settings-save-bar"/g)||[]).length===1 && html.includes('Save Payment Settings') && !html.includes('Save System Settings'));
  // Simulate tab switches in jsdom
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(html, { url: 'https://goince.com/admin/settings', runScripts: 'outside-only' });
  dom.window.eval(js);
  const doc = dom.window.document;
  const label = () => doc.getElementById('settings-save-btn').textContent;
  check('jsdom: initial label payments', label().includes('Save Payment Settings'));
  doc.querySelector('[data-settings-tab="shop"]').click();
  check('jsdom: shop label + panel', label().includes('Save Shop Settings') && !doc.getElementById('settings-panel-shop').hidden && doc.getElementById('settings-panel-system').hidden);
  doc.querySelector('[data-settings-tab="system"]').click();
  check('jsdom: system label only on system', label().includes('Save System Settings'));
  doc.querySelector('[data-settings-tab="payments"]').click();
  check('jsdom: back to payments, one bar', label().includes('Save Payment Settings') && doc.querySelectorAll('.settings-save-bar').length===1);
  console.log(`\n${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
