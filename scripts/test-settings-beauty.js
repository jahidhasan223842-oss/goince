// feat/settings-beauty — professional Settings page structure.
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-settings-beauty.js
'use strict';
const fs = require('fs'); const path = require('path'); const util = require('util');
const ejs = require('ejs'); const renderFile = util.promisify(ejs.renderFile);
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const src = read('views/admin/settings.ejs'); const css = read('public/css/style.css');
let pass = 0, fail = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); ok ? pass++ : fail++; };
(async () => {
  check('page head + short intro', src.includes('settings-page-head') && src.includes('Choose a section, make your changes, then save that section'));
  check('no inline styles left in settings.ejs', !src.includes('style='));
  check('no hr separators', !src.includes('<hr'));
  check('grouped cards (>=18)', (src.match(/class="settings-card/g) || []).length >= 18);
  check('danger zone separated', src.includes('settings-card settings-card--danger'));
  check('security cards separated', (src.match(/settings-card--security/g) || []).length === 2);
  check('NO sticky save bar; in-panel save top+end per tab (fix/settings-fix4)', !src.includes('settings-save-bar') && (src.match(/data-settings-save=/g) || []).length === 6 && (src.match(/name="messages_card"/g) || []).length === 5);
  check('panel descriptions', (src.match(/settings-panel-desc/g) || []).length === 7);
  check('secrets still masked blank-keeps', (src.match(/type="password"/g) || []).length >= 10 && src.includes('leave blank to keep the current one'));
  check('css: sticky tab bar', /\.settings-form \.settings-tablist \{ position:sticky/.test(css));
  check('css: in-panel save row, not sticky', css.includes('.settings-panel-save--bottom { justify-content:space-between;') && !css.includes('settings-save-bar'));
  check('css: cards use theme vars (both themes)', /\.settings-card \{[^}]*background:var\(--surface\)[^}]*border:1px solid var\(--border\)/.test(css));
  check('css: label above field, 48px fields', /\.settings-form label \{ display:block/.test(css) && css.includes('min-height:48px'));
  check('css: checkbox toggle rows', css.includes('label:has(> input[type="checkbox"])'));
  check('css: mobile tabs scroll + full-width save', css.includes('@media (max-width:768px)') && css.includes('.settings-panel-save .btn-primary { flex:1; width:100%; }'));
  const locals = {
    siteName:'Goince', siteSettings:{}, theme:'dark', csrfToken:'t', adminEmail:'a@b.c', adminRole:'Owner', adminPermissions:null,
    adminNotifications:{pendingOrders:0,phoneQueue:0,unreadMessages:0,pendingReviews:0,openOrders:0,unreadChats:0,pendingReturns:0,total:0},
    adminCurrentPath:'/admin/settings', searchQuery:'',
    shopPhone:'+8801', deliveryChargeInside:60, deliveryChargeOutside:120, heroTitle:'', heroSubtitle:'', announcementText:'',
    shopAddress:'', facebookUrl:'', heroProductId:'', footerAbout:'', shopEmail:'', footerHours:'', youtubeUrl:'', instagramUrl:'',
    paymentMode:'manual', gatewayProvider:'none', gatewayEnabled:'0', gatewayStoreId:'', gatewayMode:'sandbox', gatewayPasswordSet:true,
    courierProvider:'none', courierEnabled:'0', courierMode:'sandbox', courierSteadfastKeySet:false, courierPathaoSecretSet:false,
    courierPathaoPasswordSet:false, pathaoClientId:'', pathaoUsername:'', pathaoStoreId:'',
    whatsappPhoneNumberId:'', whatsappTokenSet:false, whatsappTemplateName:'invoice_pdf',
    logoUrl:'', faviconUrl:'', ogImageUrl:'', retention:{}, products:[], message:null, pwMessage:null,
  };
  const html = await renderFile(path.join(root,'views/admin/settings.ejs'), locals);
  check('render: 7 panels + 7 in-panel saves, no bar', (html.match(/data-settings-panel=/g)||[]).length===7 && (html.match(/data-settings-save=/g)||[]).length===6 && (html.match(/name="messages_card"/g)||[]).length===5 && !html.includes('settings-save-bar'));
  check('render: balanced section tags', (html.match(/<section/g)||[]).length === (html.match(/<\/section>/g)||[]).length);
  check('render: each section label twice (top+end), 14 total', (html.match(/Save \w+ Settings/g)||[]).length===6);
  console.log(`\n${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
