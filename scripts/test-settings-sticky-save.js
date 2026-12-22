// fix/settings-fix4 — NO sticky save bar; each panel has its own
// hard-coded Save buttons (top + end), so a wrong label is impossible.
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
  check('css: no sticky save bar anywhere', !css.includes('settings-save-bar') && !src.includes('settings-save-bar') && !js.includes('settings-save-btn'));
  check('css: in-panel save rows, not sticky', css.includes('.settings-panel-save--bottom { justify-content:space-between;') && !/\.settings-panel-save[^}]*position:sticky/.test(css));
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
  const LABELS = {shop:'Save Shop Settings',payments:'Save Payment Settings',checkout:'Save Checkout Settings',customers:'Save Customer Settings',delivery:'Save Delivery Settings',messages:'Save Message Settings',system:'Save System Settings'};
  check('render: NO save bar; 14 in-panel save buttons (top+end x 7 panels)',
    !html.includes('settings-save-bar') && (html.match(/data-settings-save=/g)||[]).length===14);
  check('render: every panel carries ONLY its own label, twice',
    Object.entries(LABELS).every(([tab,label]) => {
      const start = html.indexOf('data-settings-panel="'+tab+'"');
      const next = html.indexOf('data-settings-panel="', start+10);
      const slice = html.slice(start, next===-1 ? html.indexOf('</form>', start) : next);
      return (slice.match(new RegExp(label,'g'))||[]).length===2 &&
        Object.values(LABELS).filter(l=>l!==label).every(l=>!slice.includes(l));
    }));
  // Simulate tab switches in jsdom
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(html, { url: 'https://goince.com/admin/settings', runScripts: 'outside-only' });
  dom.window.eval(js);
  const doc = dom.window.document;
  const visibleLabels = () => [...doc.querySelectorAll('[data-settings-save]')]
    .filter(b => { let n=b; while(n && !(n.getAttribute && n.getAttribute('data-settings-panel'))) n=n.parentNode; return n && !n.hidden; }).map(b => b.textContent.trim());
  check('jsdom: initial visible saves = payments x2', JSON.stringify(visibleLabels()) === JSON.stringify(['💾 Save Payment Settings','💾 Save Payment Settings']));
  doc.querySelector('[data-settings-tab="shop"]').click();
  check('jsdom: shop saves visible, system hidden', visibleLabels().every(l=>l.includes('Save Shop Settings')) && visibleLabels().length===2 && !doc.getElementById('settings-panel-shop').hidden && doc.getElementById('settings-panel-system').hidden);
  doc.querySelector('[data-settings-tab="system"]').click();
  check('jsdom: system label only on system', visibleLabels().every(l=>l.includes('Save System Settings')) && visibleLabels().length===2);
  doc.querySelector('[data-settings-tab="payments"]').click();
  check('jsdom: back to payments, no save bar in DOM', visibleLabels().every(l=>l.includes('Save Payment Settings')) && doc.querySelectorAll('.settings-save-bar').length===0);
  console.log(`\n${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
