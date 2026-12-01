// Call queue order + pagination (fix/call-queue-order-pagination) —
// stubbed-DB smoke test.
//
// Donal's ask, in his words: the invoice numbers should run from the
// bottom to the top (newest / highest order number at the top), there
// should be a Next page option, and 20 invoices per page.
//
//   1. Default sort is newest first: the queue opens with the highest
//      order number at the top (#25 above #24 ... above #1). The sort
//      control still offers Oldest / Newest / Highest amount, and an
//      explicit sort=oldest / sort=amount still works.
//   2. Callback interplay (kept from PR #125, NOT silently dropped):
//      an order with a future callback_at still sits above even the
//      newest order, with its "Call back at" badge. So the default
//      order is callback rows first, then newest first — not strict
//      newest-first throughout.
//   3. Pagination bar always renders, even on a single page: Prev and
//      Next are present as visibly disabled spans (aria-disabled) at
//      the ends, never hidden. 20 items per page, unchanged.
//   4. Pagination links keep the search + sort query params.
//   5. The Activity tab shares the same bar (same code, no duplicate
//      implementation) and keeps its newest-activity-first sort.
//
// No live MySQL needed: config/db is stubbed in the require cache, the
// real server.js + routers + EJS render over real HTTP on a throwaway
// port. The stub is a faithful little in-memory DB: the queue fixture
// is filtered / sorted / sliced the way the route's SQL asks.
//
// Run:  node scripts/test-call-queue-order.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const util = require('util');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const PORT = process.env.TEST_PORT || '3465';
process.env.PORT = PORT;
process.env.SESSION_SECRET = 'test-secret-for-call-queue-order';

// ---------- checks ----------
const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(html, needle) { return html.includes(needle); }
// Exact row-cell needle, so '#2' never matches '#25'.
function idxRow(html, id) { return html.indexOf('<strong>#' + id + '</strong>'); }

// ---------- fixture ----------
// 25 unconfirmed open orders, id 1 (oldest) .. id 25 (newest), one hour
// apart. Amounts run the other way (id 1 is the most expensive) so a
// highest-amount sort is visibly different from newest-first.
const NOW = Date.now();
const HOUR = 3600000;
const orders = [];
for (let i = 1; i <= 25; i++) {
  orders.push({
    id: i,
    customer_name: 'Rahim ' + i,
    phone: '018100000' + String(i).padStart(2, '0'),
    total_amount: 2600 - i * 100,
    created_at: new Date(NOW - (26 - i) * HOUR),
    status: 'Pending',
    phone_confirmed: 0,
  });
}
// Order #5 asked to be called back in 2 hours (future callback).
const attempts = [
  { id: 1, order_id: 5, admin_email: 'admin@goince.com', outcome: 'callback', note: 'Call after lunch', callback_at: new Date(NOW + 2 * HOUR), created_at: new Date(NOW - 10 * 60000) },
];
const queueOrders = () => orders.filter(o => !o.phone_confirmed && o.status !== 'Cancelled');

const ADMIN_EMAIL = 'admin@goince.com';
const ADMIN_PASSWORD = 'admin123';
const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 8);

function queueFiltered(q) {
  const needle = String(q || '').replace(/%/g, '').toLowerCase();
  if (!needle) return queueOrders();
  return queueOrders().filter(o =>
    String(o.id).includes(needle) ||
    String(o.customer_name).toLowerCase().includes(needle) ||
    String(o.phone).includes(needle));
}

function rowsFor(sql, params) {
  const s = String(sql).replace(/\s+/g, ' ');
  const p = params || [];
  if (s.includes("setting_key = 'shop_phone'")) return [{ setting_value: '' }];
  if (s.includes('FROM settings WHERE setting_key IN')) return [];
  if (s.includes('FROM admins WHERE email = ?')) {
    return [{ id: 1, email: p[0], password: adminHash, role: 'owner' }];
  }
  // Call stats (specific first).
  if (s.includes('phone_confirmed') && s.includes('COUNT(*)') && s.includes('CURDATE()')) return [{ c: 0 }];
  if (s.includes('phone_confirmed_at >= NOW() - INTERVAL 30 DAY') && s.includes('COUNT(*)')) return [{ c: 0 }];
  if (s.includes('created_at >= NOW() - INTERVAL 30 DAY') && s.includes('phone_confirmed') && s.includes('COUNT(*)')) return [{ c: 25 }];
  if (s.includes('call_attempts') && s.includes("outcome = 'no_answer'") && s.includes('COUNT(*)')) return [{ c: 0 }];
  // Phone queue: filtered COUNT (search).
  if (s.includes('CAST(id AS CHAR) LIKE ?') && s.includes('COUNT(*)')) {
    return [{ c: queueFiltered(p[0]).length }];
  }
  // Phone queue: unfiltered COUNT (tab label + still-waiting stat).
  if (s.includes('phone_confirmed') && s.includes('COUNT(*)')) return [{ c: queueOrders().length }];
  // Phone queue: page rows (params: [like,like,like?, limit, offset]).
  if (s.includes('phone_confirmed') && s.includes('LIMIT ? OFFSET ?')) {
    const hasSearch = p.length === 5;
    const like = hasSearch ? p[0] : null;
    const limit = p[hasSearch ? 3 : 0];
    const offset = p[hasSearch ? 4 : 1];
    let rows = queueFiltered(like);
    const callbackFirst = s.includes('cb.next_callback IS NOT NULL');
    const sortKey = s.includes('total_amount DESC') ? 'amount'
      : s.includes('o.created_at DESC') ? 'newest' : 'oldest';
    const byTime = (a, b) => new Date(a.created_at) - new Date(b.created_at);
    rows = rows.slice().sort((a, b) => {
      if (callbackFirst) {
        const ac = attempts.some(x => x.order_id === a.id && x.callback_at && new Date(x.callback_at) > Date.now());
        const bc = attempts.some(x => x.order_id === b.id && x.callback_at && new Date(x.callback_at) > Date.now());
        if (ac !== bc) return ac ? -1 : 1;
      }
      if (sortKey === 'amount') return b.total_amount - a.total_amount || byTime(a, b);
      if (sortKey === 'newest') return byTime(b, a) || b.id - a.id;
      return byTime(a, b) || a.id - b.id;
    });
    return rows.slice(offset, offset + limit);
  }
  // Call attempts for the page rows.
  if (s.includes('FROM call_attempts WHERE order_id IN')) {
    return attempts.filter(a => p.includes(a.order_id))
      .sort((a, b) => b.created_at - a.created_at || b.id - a.id);
  }
  // Activity tab totals + sources.
  if (s === 'SELECT COUNT(*) AS c FROM orders') return [{ c: 25 }];
  if (s.includes('order_status_history') && s.includes('COUNT(*)')) return [{ c: 0 }];
  if (s.includes('FROM order_status_history ORDER BY created_at DESC')) return [];
  if (s.includes('FROM orders') && s.includes('ORDER BY created_at DESC, id DESC LIMIT ?')) {
    return orders.slice().sort((a, b) => b.created_at - a.created_at).slice(0, p[0]);
  }
  // Startup content fixes: stubbed DB has no matching rows.
  if (s.startsWith('UPDATE settings SET setting_value') || s.startsWith('UPDATE products SET name')) return [{ affectedRows: 0 }];
  return [];
}

const stubDb = {
  query: async (sql, params) => [rowsFor(sql, params)],
  execute: async (sql, params) => [rowsFor(sql, params)],
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (typeof request === 'string' && /(^|\/)config\/db$/.test(request.replace(/\\/g, '/'))) {
    return stubDb;
  }
  return originalLoad.apply(this, arguments);
};

// The real server (listens on PORT as a side effect of being required).
require('../server.js');

const jar = {};
function storeCookies(res) {
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of setCookie) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
}
function cookieHeader() {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}
async function get(pathname) {
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    headers: cookieHeader() ? { Cookie: cookieHeader() } : {},
    redirect: 'manual',
  });
  storeCookies(res);
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function postForm(pathname, fields) {
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
    },
    body: new URLSearchParams(fields).toString(),
    redirect: 'manual',
  });
  storeCookies(res);
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function loginAs(email) {
  const login = await get('/admin/login');
  const csrf = (login.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  return postForm('/admin/login', { email, password: ADMIN_PASSWORD, _csrf: csrf || '' });
}
async function waitForServer(tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { redirect: 'manual' });
      await res.text();
      return true;
    } catch (e) { await new Promise((r) => setTimeout(r, 200)); }
  }
  return false;
}

function activityLocals(overrides) {
  return Object.assign({
    tab: 'phone', page: 1, totalPages: 1, totalCount: 1, perPage: 20,
    phoneTotal: 1, activityTotal: 0,
    phoneRows: orders.slice(24, 25), activityRows: [],
    siteName: 'Goince',
    siteSettings: { logo_url: '/icons/icon-192.png' },
    adminRole: 'owner', csrfToken: 'test-csrf', assetUrl: (p) => p,
    q: '', sort: 'newest', callStats: null, queueMsg: null, queueErr: null,
    smsNotConfigured: 'SMS not configured — add provider keys in Settings → Messages',
  }, overrides || {});
}

(async () => {
  // Source checks.
  console.log('Source (route + template + CSS)');
  const adminJs = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
  check('route: phone queue defaults to newest first', adminJs.includes("? req.query.sort : 'newest'"));
  check('route: queueBack (log-call / confirm redirect) defaults to newest first', adminJs.includes("? req.body.sort : 'newest'"));
  check('route: queueBack only adds &sort= when it is not the newest default', adminJs.includes("if (sort !== 'newest') url += '&sort=' + sort"));
  check('route: still 20 items per page', adminJs.includes('const PER_PAGE = 20'));
  check('route: sort control still offers oldest / newest / amount', adminJs.includes("['oldest', 'newest', 'amount']"));
  check('route: callback-first ordering kept (future callback_at on top)', adminJs.includes('(cb.next_callback IS NOT NULL) DESC'));
  const activityEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), 'utf8');
  check('template: sort defaults to newest first', activityEjs.includes("? String(sort) : 'newest'"));
  check('template: hint says the queue opens newest first', activityEjs.includes('newest unconfirmed calls first') && !activityEjs.includes('oldest unconfirmed calls first'));
  check('template: hint still says 20 items per page', activityEjs.includes('20 items per page'));
  check('template: sort control still offers Oldest / Newest / Highest amount', activityEjs.includes('Oldest first') && activityEjs.includes('Newest first') && activityEjs.includes('Highest amount first'));
  check('template: pagination is NOT gated on totalPages > 1', !activityEjs.includes('if (totalPages > 1)'));
  check('template: pagination has disabled Prev/Next spans with aria-disabled', activityEjs.includes('pagination-disabled') && activityEjs.includes('aria-disabled="true"'));
  check('template: pagination bar has an aria-label', activityEjs.includes('aria-label="Pagination"'));
  check('template: pagination links keep search + sort params', activityEjs.includes('<%= _qs %>'));
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  check('CSS: .pagination-disabled dims the item and kills hover/pointer', css.includes('.pagination-disabled { opacity: .55; cursor: not-allowed; pointer-events: none; }'));
  check('CSS: disabled pagination adds no new colour', !/\.pagination-disabled \{[^}]*#[0-9a-fA-F]{3,6}/.test(css));
  check('stylesheet braces balanced', (css.match(/\{/g) || []).length === (css.match(/\}/g) || []).length);

  // HTTP checks.
  console.log('HTTP (stubbed DB, real server)');
  if (!(await waitForServer())) {
    console.log('FAIL  server did not start');
    process.exit(1);
  }
  const doLogin = await loginAs(ADMIN_EMAIL);
  check('admin login POST redirects to dashboard', doLogin.status === 302 && String(doLogin.headers.get('location') || '').includes('/admin/dashboard'), 'got ' + doLogin.status);

  // (1) Default sort: newest first, highest order number at the top.
  const q1 = await get('/admin/activity');
  check('queue renders 200', q1.status === 200, 'got ' + q1.status);
  check('default sort control shows Newest first selected', has(q1.text, 'value="newest" selected'));
  check('default queue order: highest order number first on page 1 (#25 before #24 before #23, down to #7)',
    idxRow(q1.text, 25) > -1 && idxRow(q1.text, 25) < idxRow(q1.text, 24) &&
    idxRow(q1.text, 24) < idxRow(q1.text, 23) && idxRow(q1.text, 23) < idxRow(q1.text, 7));
  check('current page number carries aria-current="page" (unescaped)', has(q1.text, 'aria-current="page"'));
  // (2) Callback interplay: #5 still sits above even the newest order.
  check('callback-first kept: order #5 (future callback) comes before #25',
    idxRow(q1.text, 5) > -1 && idxRow(q1.text, 5) < idxRow(q1.text, 25));
  check('callback badge "Call back at" is shown for #5', has(q1.text, 'Call back at'));
  // (3) 20 per page.
  check('page 1 shows "Showing 1–20 of 25"', has(q1.text, 'showing 1–20 of 25'));
  check('page 1 has 20 order rows', (q1.text.match(/\/admin\/orders\/\d+/g) || []).filter((v, i, a) => a.indexOf(v) === i).length === 20);
  const q2 = await get('/admin/activity?tab=phone&page=2');
  check('page 2 renders 200', q2.status === 200, 'got ' + q2.status);
  check('page 2 shows "Showing 21–25 of 25"', has(q2.text, 'showing 21–25 of 25'));
  check('page 2 holds the tail in descending order (#6 before #4 before #1)', [6, 4, 3, 2, 1].every((id) => idxRow(q2.text, id) > -1) && idxRow(q2.text, 6) < idxRow(q2.text, 4) && idxRow(q2.text, 4) < idxRow(q2.text, 1) && idxRow(q2.text, 7) === -1);
  // Explicit sorts still work.
  const qold = await get('/admin/activity?tab=phone&sort=oldest');
  check('sort=oldest still works: #5 (callback first), then #1 before #2',
    idxRow(qold.text, 5) < idxRow(qold.text, 1) && idxRow(qold.text, 1) < idxRow(qold.text, 2));
  const qamt = await get('/admin/activity?tab=phone&sort=amount');
  check('sort=amount still works: #5 (callback first), then #1 (highest amount) before #2',
    idxRow(qamt.text, 5) < idxRow(qamt.text, 1) && idxRow(qamt.text, 1) < idxRow(qamt.text, 2));
  // (4) Pagination links keep search + sort.
  const qf = await get('/admin/activity?tab=phone&q=Rahim&sort=amount');
  check('filtered queue (q=Rahim, sort=amount) still has 25 rows over 2 pages', has(qf.text, 'showing 1–20 of 25'));
  check('pagination links keep the search + sort params',
    has(qf.text, 'q=Rahim') && has(qf.text, 'sort=amount') && has(qf.text, 'page=2'));
  // (3b) Single page: the bar still renders, Prev + Next disabled.
  const qsingle = await get('/admin/activity?tab=phone&q=01810000005');
  check('single-result search renders 200 with one row', qsingle.status === 200 && has(qsingle.text, 'showing 1–1 of 1') && idxRow(qsingle.text, 5) > -1, 'got ' + qsingle.status);
  check('single page still shows the pagination bar with Prev + Next',
    has(qsingle.text, 'aria-label="Pagination"') && has(qsingle.text, '&larr; Prev') && has(qsingle.text, 'Next &rarr;'));
  check('single page has both Prev and Next disabled (never hidden)',
    qsingle.text.split('pagination-disabled').length - 1 === 2 &&
    qsingle.text.split('aria-disabled="true"').length - 1 === 2 &&
    !has(qsingle.text, 'page=0') && !has(qsingle.text, 'page=2'));
  // Multi-page ends: disabled Prev on page 1, disabled Next on page 2.
  check('page 1 shows a disabled Prev and a live Next link',
    has(q1.text, 'pagination-disabled') && has(q1.text, 'page=2') && !has(q1.text, 'page=0'));
  check('last page shows a disabled Next and a live Prev link',
    has(q2.text, 'pagination-disabled') && has(q2.text, 'page=1') && !has(q2.text, 'page=3'));
  // (5) Activity tab: same bar, newest-activity-first sort kept.
  const a1 = await get('/admin/activity?tab=activity');
  check('activity tab renders 200', a1.status === 200, 'got ' + a1.status);
  check('activity tab keeps newest first (order #25 before #24)',
    a1.text.indexOf('Order #25 placed') > -1 && a1.text.indexOf('Order #25 placed') < a1.text.indexOf('Order #24 placed'));
  check('activity tab shows the pagination bar with a Next link',
    has(a1.text, 'aria-label="Pagination"') && has(a1.text, 'page=2'));

  // Direct EJS render: single-page Activity tab also gets the bar.
  console.log('Direct EJS render (activity.ejs)');
  const renderFile = util.promisify(ejs.renderFile);
  const actSingle = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), activityLocals({
    tab: 'activity', totalCount: 3, totalPages: 1, phoneTotal: 25, activityTotal: 3,
    phoneRows: [],
    activityRows: [
      { kind: 'order', orderId: 25, text: 'Order #25 placed — ৳100', when: new Date() },
      { kind: 'order', orderId: 24, text: 'Order #24 placed — ৳200', when: new Date() },
      { kind: 'order', orderId: 23, text: 'Order #23 placed — ৳300', when: new Date() },
    ],
  }));
  check('direct render: single-page activity tab shows the bar with both ends disabled',
    has(actSingle, 'aria-label="Pagination"') && has(actSingle, '&larr; Prev') && has(actSingle, 'Next &rarr;') &&
    actSingle.split('pagination-disabled').length - 1 === 2 && !has(actSingle, 'page=0') && !has(actSingle, 'page=2'));
  const phoneSingle = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), activityLocals());
  check('direct render: single-page phone tab shows the bar with both ends disabled',
    has(phoneSingle, 'aria-label="Pagination"') && phoneSingle.split('pagination-disabled').length - 1 === 2);
  check('direct render: single-page phone tab hint says newest first',
    has(phoneSingle, 'newest unconfirmed calls first'));

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
  process.exit(0);
})().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
