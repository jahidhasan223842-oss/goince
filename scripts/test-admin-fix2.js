// Admin messy-fix sweep (fix/admin-fix2).
//
// Covers, area by area:
//  1. One-click menu switching (hover-open + click latches; switching
//     from a latched menu takes ONE click) — real admin-dropdowns.js
//     in jsdom. Topbar compacts at <=1280px and wraps at <=1180px so
//     1131px is never crowded.
//  2. Change Admin Password card lives ONLY in the System tab panel
//     (rendered settings page), its result lands on ?tab=system.
//  3. Secret fields (gateway/VAPID/courier/chat/SMS/WhatsApp) are
//     password inputs with a Show/Hide toggle and never echo a value.
//  4. Duplicate controls: Payment Methods / Delivery Zones / Live
//     Chat / Backups each name ONE home; zone charge wins over the
//     Settings fallback everywhere; COD precedence documented in UI
//     + code, gateway-only POST refuses manual methods.
//  5. Truncation wraps, field widths unified, duplicate headings
//     gone, breadcrumb Products (not Products/Products), internal
//     Orders links go to /admin/invoices, status pills merge
//     Pending/pending, banner form wide, categories add collapsed,
//     analytics Unknown merge + bot exclusion.
//  6. Help deduped, phone +880 canonical, header-colour text clear,
//     social preview object-fit contain + aspect ratio.
//  7. Duplicate guard: categories/customers/payment methods/zones
//     refuse case/space-insensitive duplicates; existing duplicates
//     are NOT deleted or merged (owner decision).
//
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-admin-fix2.js
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const renderFile = util.promisify(ejs.renderFile);
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const css = read('public/css/style.css');
const settingsEjs = read('views/admin/settings.ejs');
const headerEjs = read('views/partials/admin-header.ejs');
const adminJs = read('routes/admin.js');
const shopJs = read('routes/shop.js');
const serverJs = read('server.js');

const failures = [];
let passes = 0;
function check(name, ok, detail) {
  if (ok) { passes++; console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const dup = require('../lib/duplicate-guard');
const { formatBdPhoneIntl, normalizeBdPhone } = require('../lib/bd-phone');
const va = require('../lib/visitor-analytics');
const ops = require('../lib/admin-ops');

async function main() {
  // ---------- 1. One-click menu switching (real JS in jsdom) ----------
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(`<!DOCTYPE html><body>
    <div class="admin-topnav-dropdown"><button data-topnav-btn id="b1">Shop</button><div class="admin-topnav-menu" id="m1"><a href="#">x</a></div></div>
    <div class="admin-topnav-dropdown"><button data-topnav-btn id="b2">Sales</button><div class="admin-topnav-menu" id="m2"><a href="#">y</a></div></div>
    <div><button data-dropdown-btn id="bell">Bell</button><div class="admin-dropdown-menu" id="bm"></div></div>
  </body>`, { url: 'https://example.test/admin' });
  dom.window.matchMedia = () => ({ matches: true });
  const init = require('../public/js/admin-dropdowns.js');
  init(dom.window.document);
  const d = dom.window.document;
  const fire = (el, type) => el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true }));
  const wrap1 = d.getElementById('b1').parentElement;
  const wrap2 = d.getElementById('b2').parentElement;
  fire(wrap1, 'mouseenter');
  check('hover opens Shop', d.getElementById('m1').classList.contains('open'));
  fire(d.getElementById('b1'), 'click');
  check('click on hover-opened Shop latches it (not toggle-shut)',
    d.getElementById('m1').classList.contains('open') && wrap1._adminLatched === true);
  fire(wrap2, 'mouseenter');
  fire(d.getElementById('b2'), 'click');
  check('ONE click switches latched Shop -> Sales',
    d.getElementById('m2').classList.contains('open')
    && !d.getElementById('m1').classList.contains('open')
    && wrap2._adminLatched === true);
  fire(d.getElementById('b2'), 'click');
  check('clicking latched Sales closes it', !d.getElementById('m2').classList.contains('open'));
  fire(d.getElementById('bell'), 'click');
  const bellOpen = d.getElementById('bm').classList.contains('open');
  fire(d.getElementById('bell'), 'click');
  check('bell stays a plain click toggle', bellOpen && !d.getElementById('bm').classList.contains('open'));

  check('topbar compacts at <=1280px before crowding',
    css.includes('@media (max-width: 1280px)') && /\.admin-topnav-link, \.admin-topnav-btn \{ padding: 0 9px/.test(css));
  check('topbar wraps at <=1180px (1131px included)',
    css.includes('@media (max-width: 1180px)') && /\.admin-topnav \{ flex: 1 1 100%/.test(css));

  // ---------- Settings render ----------
  const locals = {
    siteName: 'Goince', siteSettings: {}, csrfToken: 't', adminEmail: 'a@goince.com',
    adminRole: 'Owner', adminPermissions: null, adminCurrentPath: '/admin/settings', searchQuery: '',
    adminNotifications: { pendingOrders: 0, phoneQueue: 0, unreadMessages: 0, pendingReviews: 0, openOrders: 0, unreadChats: 0, pendingReturns: 0, total: 0 },
    shopPhone: '+8801814697896', deliveryChargeInside: 60, deliveryChargeOutside: 120,
    heroTitle: '', heroSubtitle: '', announcementText: '', shopAddress: '', facebookUrl: '',
    heroProductId: '', footerAbout: '', shopEmail: '', footerHours: '', youtubeUrl: '', instagramUrl: '',
    paymentMode: 'manual', gatewayProvider: 'none', gatewayEnabled: '0', gatewayStoreId: '',
    gatewayMode: 'sandbox', gatewayPasswordSet: true,
    courierProvider: 'none', courierEnabled: '0', courierMode: 'sandbox',
    courierSteadfastKeySet: true, courierPathaoSecretSet: true, courierPathaoPasswordSet: true,
    pathaoClientId: '', pathaoUsername: '', pathaoStoreId: '',
    whatsappPhoneNumberId: '', whatsappTokenSet: true, whatsappTemplateName: 'invoice_pdf',
    logoUrl: '/icons/icon-192.png', faviconUrl: '/icons/icon-192.png', ogImageUrl: '/icons/icon-512.png',
    retention: { vapid_public_key: 'BPUBLIC', vapidPrivateKeySet: true },
    products: [], message: null, pwMessage: null, activeTab: 'shop',
  };
  const html = await renderFile(path.join(root, 'views/admin/settings.ejs'), locals);
  const panel = (id) => {
    const start = html.indexOf(`data-settings-panel="${id}"`);
    if (start < 0) return '';
    const rest = html.slice(start + 10);
    const next = rest.search(/data-settings-panel="/);
    return next < 0 ? html.slice(start) : html.slice(start, start + 10 + next);
  };

  // ---------- 2. Change Password only in System ----------
  check('Change Admin Password inside System panel', panel('system').includes('Change Admin Password'));
  for (const t of ['shop', 'payments', 'checkout', 'customers', 'delivery', 'messages']) {
    check(`Change Admin Password NOT on ${t} tab`, !panel(t).includes('Change Admin Password'));
  }
  check('change-password inputs point at detached form',
    ['current_password', 'new_password', 'confirm_password'].every((n) =>
      new RegExp(`name="${n}" form="change-admin-password-form"`).test(html))
    && html.includes('<form id="change-admin-password-form" action="/admin/settings/change-password"'));
  check('password result lands on System tab',
    adminJs.includes("'?tab=system&pw='") && adminJs.includes("req.query.pw && allowedTabs.includes('system')"));

  // ---------- 3. Secrets masked + toggle, never echoed ----------
  const secretNames = ['gateway_store_password', 'vapid_private_key', 'steadfast_api_key',
    'steadfast_secret_key', 'pathao_client_secret', 'pathao_password',
    'chat_service_secret', 'sms_api_key', 'whatsapp_access_token'];
  for (const name of secretNames) {
    const m = html.match(new RegExp(`<input[^>]*type="password"[^>]*name="${name}"[^>]*>`));
    check(`secret ${name}: password input, no echoed value`, !!m && !/value=/.test(m[0]), m && m[0]);
    check(`secret ${name}: Show/Hide toggle`, html.includes(`data-show-pass="secret-${name.replace(/_/g, '-')}"`));
  }
  check('VAPID public key labelled safe to show (not a secret)',
    html.includes('VAPID Public Key (customers subscribe with this — safe to show)'));

  // ---------- 4. Duplicate controls / COD precedence ----------
  check('payments tab: one home + COD precedence',
    panel('payments').includes('ONE place') && panel('payments').includes('Cash on Delivery precedence'));
  check('delivery tab: zones decide, settings fallback',
    panel('delivery').includes('one place that decides the charge')
    && panel('delivery').includes('only the fallback'));
  check('delivery tab: duplicate zones card removed',
    (panel('delivery').match(/Delivery Zones page/g) || []).length <= 2);
  check('messages tab: one synced live-chat switch',
    panel('messages').includes('ONE live-chat switch') && panel('messages').includes('stay in sync'));
  check('system tab: no backup option (feature removed 2026-12-24)',
    !panel('system').includes('Database Backups') && !panel('system').includes('backup_retention_days'));
  check('zone charge wins in getDeliveryCharges (product/cart/checkout agree)',
    shopJs.includes("slug IN ('inside_dhaka', 'outside_dhaka')") && shopJs.includes('ONE source of truth'));
  check('COD precedence in code comment', shopJs.includes('COD precedence (fix/admin-fix2'));
  check('gateway-only POST refuses manual methods',
    shopJs.includes('const gatewayOnly = gateway.configured') && shopJs.includes('? [gatewayMethodName]'));
  check('payment-methods page names one home + precedence',
    read('views/admin/payment-methods.ejs').includes('ONE place for the manual numbers'));
  check('backups page removed (feature removed 2026-12-24)',
    !require('fs').existsSync('views/admin/backups.ejs'));

  // ---------- 5. Truncation / widths / headings / breadcrumb / status ----------
  check('catbar + low-stock text wraps (no ellipsis)',
    /\.analytics-catbar-name \{[^}]*white-space: normal/.test(css)
    && /\.analytics-low-stock-list > div span \{ white-space: normal/.test(css));
  check('dashboard long names have title tooltips',
    read('views/admin/dashboard.ejs').includes('title="<%= product.name %>"'));
  check('admin field widths unified to 100%',
    /\.settings-panel input:not\(\[type="checkbox"\]\)/.test(css) && css.includes('width: 100%; box-sizing: border-box;'));
  check('duplicate Checkout/Customers headings renamed',
    !settingsEjs.includes('<h3>🛒 Checkout Options</h3>')
    && !settingsEjs.includes('<h3>🎯 Repeat Customers</h3>')
    && settingsEjs.includes('Fields, Sections') && settingsEjs.includes('Loyalty, Referrals'));
  check('breadcrumb is Products, not Products/Products',
    headerEjs.includes("['/admin/products', null, 'Products']")
    && !headerEjs.includes("['/admin/products', 'Products', 'Products']"));
  check('internal Orders links go straight to /admin/invoices',
    !read('views/admin/dashboard.ejs').includes('href="/admin/orders"')
    && !headerEjs.includes('href="/admin/orders?status=Pending"')
    && read('views/admin/dashboard.ejs').includes('href="/admin/invoices?status=Pending"'));
  check('status merge: Pending + pending = one pill',
    JSON.stringify(ops.mergeOrderStatusRows([
      { status: 'pending', count: 2 }, { status: 'Pending', count: 3 },
      { status: ' Delivered ', count: 4 }, { status: 'delivered', count: 1 },
    ])) === JSON.stringify([{ status: 'Pending', count: 5 }, { status: 'Delivered', count: 5 }]));
  check('status filter is case-insensitive in route',
    adminJs.includes("LOWER(TRIM(status)) = LOWER(?)"));
  check('banner form is wide', read('views/admin/banners.ejs').includes('admin-form admin-form--wide'));
  const catEjs = read('views/admin/categories.ejs');
  check('categories add form collapsed in <details>',
    catEjs.includes('<details class="admin-add-details"') && catEjs.includes('<summary>➕ Add New Category</summary>'));
  check('analytics Unknown buckets merge (country)',
    JSON.stringify(va.mergeCountryRows([
      { code: '', name: '', visits: 3 }, { code: '', name: 'Unknown', visits: 2 },
      { code: '', name: ' unknown ', visits: 1 }, { code: 'BD', name: 'Bangladesh', visits: 5 },
      { code: 'bd', name: 'bangladesh', visits: 1 },
    ], 10)) === JSON.stringify([
      { code: '', name: '', visits: 6 }, { code: 'BD', name: 'Bangladesh', visits: 6 },
    ]));
  check('analytics Unknown buckets merge (city, same-name cities apart)',
    va.mergeCityRows([
      { name: '', country: 'Bangladesh', visits: 2 }, { name: 'Unknown', country: '', visits: 3 },
      { name: 'Dhaka', country: 'Bangladesh', visits: 4 }, { name: ' dhaka ', country: 'bangladesh', visits: 1 },
      { name: 'Dhaka', country: 'India', visits: 1 },
    ], 10).length === 3);
  check('bots excluded from visitor rows (isBot gate)',
    serverJs.includes('!va.isBot(req.get') && va.isBot('WhatsApp/2.23.0') && va.isBot('HeadlessChrome/120'));

  // ---------- 6. Help / phone / header colour / social preview ----------
  check('repeated secret help deduped',
    (settingsEjs.match(/never shown again/g) || []).length <= 2
    && !settingsEjs.includes('the shop works fine without it'));
  check('phone canonical +880 form',
    formatBdPhoneIntl('01814697896') === '+8801814697896'
    && formatBdPhoneIntl('8801814697896') === '+8801814697896'
    && formatBdPhoneIntl('+880 1814-697896') === '+8801814697896'
    && normalizeBdPhone('+8801814697896') === '01814697896'
    && adminJs.includes('formatBdPhoneIntl(req.body.shop_phone'));
  check('header colour text names navy shop header + teal admin bar',
    settingsEjs.includes('shop header is dark navy and the admin top bar is deep teal'));
  check('social preview contain + aspect ratio',
    html.includes('admin-image-preview--social')
    && /\.admin-image-preview \{ object-fit: contain/.test(css)
    && css.includes('aspect-ratio: 1200 / 630'));

  // ---------- 7. Duplicate guard ----------
  check('category duplicate: case/space-insensitive',
    !!dup.findDuplicateName([{ id: 1, name: 'Winter Collection' }], ' winter  collection ')
    && !dup.findDuplicateName([{ id: 1, name: 'Winter Collection' }], 'Summer Collection'));
  check('customer duplicate: same name + same phone (01/+880 same)',
    !!dup.findDuplicateCustomer([{ id: 1, name: 'Rohim', phone: '01814697896' }],
      { name: ' rohim ', phone: '+8801814697896' })
    && !dup.findDuplicateCustomer([{ id: 1, name: 'Rohim', phone: '01814697896' }],
      { name: 'Rohim', phone: '01999999999' })
    && !dup.findDuplicateCustomer([{ id: 1, name: 'Rohim', phone: '' }],
      { name: 'Rohim', phone: '' }));
  check('guards wired in routes (categories/customers/methods/zones/import)',
    (adminJs.match(/findDuplicateName/g) || []).length >= 6
    && (adminJs.match(/findDuplicateCustomer/g) || []).length >= 2
    && adminJs.includes('duplicate-category') && adminJs.includes('duplicate-method')
    && adminJs.includes('zone-duplicate'));
  check('no delete/merge of existing duplicates in guard',
    !/DELETE|UPDATE/.test(read('lib/duplicate-guard.js')));

  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
}
main().catch((e) => { console.error(e); process.exit(1); });
