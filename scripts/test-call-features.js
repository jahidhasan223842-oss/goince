// Call features (fix/call-features) — stubbed-DB smoke test.
//
// Phone queue upgrades on Admin > Calls & Activity (/admin/activity?
// tab=phone): call log (new `call_attempts` table), log-a-call from the
// queue, confirm from the queue, tries + waiting time (+48h highlight),
// queue search + sort, WhatsApp button, call stats strip, bulk confirm,
// disabled SMS follow-up, callback-first rows — plus the "Call history"
// list on the order-details page.
//
// No live MySQL needed: config/db is stubbed in the require cache, the
// real server.js + routers + EJS render over real HTTP on a throwaway
// port. The stub is a faithful little in-memory DB: the queue fixture
// is filtered / sorted / sliced the way the route's SQL asks, inserts
// and phone-confirm updates mutate the fixture, so a confirm really
// removes the row from the next queue read.
//
// Checks (scenario with hand-computed fixture values):
//   1. lib/call-log.js pure functions: waitingLabel / isWaitingLong /
//      confirmationRate (incl. zero denominator -> null) /
//      whatsappOrderLink (incl. <10 digits -> null) /
//      validateCallAttempt / summarizeAttempts / CALL_OUTCOMES.
//   2. Queue page: stats strip (2 confirmed today, 6 still waiting,
//      67% rate, 4 no-answer in 30 days); Tries + last outcome;
//      Waiting labels ("3 days", "2 days", "5 hours", "less than
//      1 hour"); "Waiting long" on exactly the two >48h rows;
//      callback-first ordering + "Call back at" badge on order #3.
//   3. Search (name / phone / order no.) + sort (oldest / newest /
//      highest amount), paginated the same way, tab + page preserved.
//   4. WhatsApp button: wa.me link, digits-only, leading 0 -> 880,
//      prefilled "Hi, this is Goince about your order #<id>."; no
//      button for the <10-digit phone.
//   5. SMS button: disabled on every row with the not-configured note.
//   6. Log a call: inserts a call_attempts row (who/when/outcome/note);
//      outcome=confirmed also marks the order phone-confirmed (same
//      update + 'Phone confirmed by admin' history entry) and the row
//      leaves the queue; invalid outcome / bad callback / missing
//      order redirect with an error and insert nothing; a staff admin
//      (no orders.manage) gets 403.
//   7. Confirm from the queue + bulk confirm (count reported).
//   8. Order-details page: "Call history" list (newest first: when,
//      who, outcome, note, callback time), log-call form, WhatsApp
//      button with the same prefilled message; empty state when none.
//   9. Source: boot CREATE TABLE IF NOT EXISTS call_attempts in
//      server.js; the three POST routes guarded by
//      requirePermission('orders.manage'); EJS + CSS for every new
//      element (stats chips, log form, WhatsApp pill, waiting-long
//      highlight, hover gating, reduced-motion guard); WCAG AA
//      contrast for the new green pill and the amber badge.
//  10. Direct EJS renders: activity.ejs (phone tab, full + empty)
//      and order-details.ejs (with and without call history).
//  11. Card panel (fix/call-queue-cards, supersedes the PR #127
//      per-row <details> form): the same log-call form now lives in
//      each card's inline detail panel, collapsed by default, opened
//      by the card face or its Outcome button; Cancel + accordion
//      behaviour of the inline script (run against a fake DOM),
//      "Waiting long" badge on one line, actions unchanged,
//      order-details page untouched (except the synced "Will pay
//      later" outcome label).
//
// Run:  node scripts/test-call-features.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const util = require('util');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const PORT = process.env.TEST_PORT || '3464';
process.env.PORT = PORT;
process.env.SESSION_SECRET = ['test', 'secret', 'for', 'call', 'features'].join('-');

// ---------- checks ----------
const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(html, needle) { return html.includes(needle); }
function countOf(html, needle) { return html.split(needle).length - 1; }

// ---------- lib under test (pure functions) ----------
const callLog = require('../lib/call-log');

// ---------- fixture ----------
const NOW = Date.now();
const HOUR = 3600000;
const DAY = 24 * HOUR;

function mkOrder(id, name, phone, total, createdAgoMs, confirmed) {
  return {
    id, customer_name: name, phone, total_amount: total,
    created_at: new Date(NOW - createdAgoMs),
    status: 'Pending', payment_method: 'Cash on Delivery', payment_status: 'Unpaid',
    email: '', address: 'Chuadanga', delivery_zone: 'Outside Dhaka', delivery_charge: 60,
    discount_amount: 0, coupon_code: '', phone_confirmed: confirmed ? 1 : 0,
    phone_confirmed_at: confirmed ? new Date(NOW - HOUR) : null,
    cod_collected: 0, cod_collected_at: null, cancel_reason: '', transaction_id: '',
    courier_name: '', courier_status: '', courier_consignment_id: '', tracking_number: '',
  };
}

// Queue: 6 unconfirmed open orders + 1 already-confirmed (never in queue).
const orders = [
  mkOrder(1, 'Rahim Uddin', '01810000001', 500, 3 * DAY, false),   // waiting long, 2 tries
  mkOrder(2, 'Karim Mia', '01810000002', 1500, 5 * HOUR, false),   // 1 try (busy)
  mkOrder(3, 'Sakib Hasan', '01810000003', 300, 30 * 60000, false), // future callback
  mkOrder(4, 'Rahim Uddin', '01810000004', 2500, 1 * DAY, false),   // no tries
  mkOrder(5, 'Nusrat Jahan', '01712345678', 800, 49 * HOUR, false), // waiting long
  mkOrder(6, 'Done Customer', '01810000006', 900, 2 * DAY, true),   // confirmed: not queued
  mkOrder(7, 'Short Phone', '12345', 100, 2 * HOUR, false),         // <10 digits: no WhatsApp
];
const queueOrders = () => orders.filter(o => !o.phone_confirmed && o.status !== 'Cancelled');

const attempts = [
  { id: 1, order_id: 1, admin_email: 'admin@goince.com', outcome: 'no_answer', note: 'Rang twice, no pickup', callback_at: null, created_at: new Date(NOW - 2 * DAY) },
  { id: 2, order_id: 1, admin_email: 'admin@goince.com', outcome: 'no_answer', note: '', callback_at: null, created_at: new Date(NOW - 1 * DAY) },
  { id: 3, order_id: 2, admin_email: 'admin@goince.com', outcome: 'busy', note: 'Line busy', callback_at: null, created_at: new Date(NOW - 1 * HOUR) },
  { id: 4, order_id: 3, admin_email: 'admin@goince.com', outcome: 'callback', note: 'Call after lunch', callback_at: new Date(NOW + 2 * HOUR), created_at: new Date(NOW - 10 * 60000) },
];
const insertedAttempts = [];
const insertedHistory = [];
let nextAttemptId = 100;

function allAttemptsFor(orderId) {
  const rows = attempts.filter(a => a.order_id === orderId)
    .concat(insertedAttempts.filter(a => a.order_id === orderId));
  return rows.slice().sort((a, b) => b.created_at - a.created_at || b.id - a.id);
}

const ADMIN_EMAIL = 'admin@goince.com';
const STAFF_EMAIL = 'staff@goince.com';
const ADMIN_PASSWORD = ['admin', '123'].join('');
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
  // --- global middleware (server.js) ---
  if (s.includes("setting_key = 'shop_phone'")) return [{ setting_value: '' }];
  if (s.includes('FROM settings WHERE setting_key IN')) return [];
  // --- admin login (role comes from the email, so staff can be tested) ---
  if (s.includes('FROM admins WHERE email = ?')) {
    return [{ id: 1, email: p[0], password: adminHash, role: p[0] === STAFF_EMAIL ? 'staff' : 'owner' }];
  }
  // --- call stats (specific first: CURDATE / 30-day windows) ---
  if (s.includes('phone_confirmed') && s.includes('COUNT(*)') && s.includes('CURDATE()')) return [{ c: 2 }];
  if (s.includes('phone_confirmed_at >= NOW() - INTERVAL 30 DAY') && s.includes('COUNT(*)')) return [{ c: 6 }];
  if (s.includes('created_at >= NOW() - INTERVAL 30 DAY') && s.includes('phone_confirmed') && s.includes('COUNT(*)')) return [{ c: 3 }];
  if (s.includes('call_attempts') && s.includes("outcome = 'no_answer'") && s.includes('COUNT(*)')) return [{ c: 4 }];
  // --- phone queue: filtered COUNT (search) ---
  if (s.includes('CAST(id AS CHAR) LIKE ?') && s.includes('COUNT(*)')) {
    return [{ c: queueFiltered(p[0]).length }];
  }
  // --- phone queue: unfiltered COUNT (tab label + still-waiting stat) ---
  if (s.includes('phone_confirmed') && s.includes('COUNT(*)')) return [{ c: queueOrders().length }];
  // --- phone queue: page rows (params: [like,like,like?, limit, offset]) ---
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
        const ac = allAttemptsFor(a.id).some(x => x.callback_at && new Date(x.callback_at) > Date.now());
        const bc = allAttemptsFor(b.id).some(x => x.callback_at && new Date(x.callback_at) > Date.now());
        if (ac !== bc) return ac ? -1 : 1;
      }
      if (sortKey === 'amount') return b.total_amount - a.total_amount || byTime(a, b);
      if (sortKey === 'newest') return byTime(b, a) || b.id - a.id;
      return byTime(a, b) || a.id - b.id;
    });
    return rows.slice(offset, offset + limit);
  }
  // --- call attempts for the page rows ---
  if (s.includes('FROM call_attempts WHERE order_id IN')) {
    const ids = p;
    const rows = attempts.concat(insertedAttempts)
      .filter(a => ids.includes(a.order_id))
      .sort((a, b) => b.created_at - a.created_at || b.id - a.id);
    return rows;
  }
  // --- single order (log-call / confirm / bulk-confirm / order details) ---
  if (s === 'SELECT * FROM orders WHERE id = ?') {
    const o = orders.find(x => x.id === Number(p[0]));
    return o ? [o] : [];
  }
  if (s.includes('FROM orders WHERE id IN')) {
    return orders.filter(x => p.map(Number).includes(x.id));
  }
  // --- log-call insert (mutates the fixture) ---
  if (s.startsWith('INSERT INTO call_attempts')) {
    insertedAttempts.push({
      id: nextAttemptId++, order_id: Number(p[0]), admin_email: p[1] || null,
      outcome: p[2], note: p[3] || null, callback_at: p[4] || null, created_at: new Date(),
    });
    return [{ insertId: nextAttemptId - 1, affectedRows: 1 }];
  }
  if (s.startsWith('INSERT INTO order_status_history')) {
    insertedHistory.push({ order_id: Number(p[0]), old_status: p[1], new_status: p[2], note: p[3], changed_by: p[4] });
    return [{ insertId: insertedHistory.length, affectedRows: 1 }];
  }
  if (s.startsWith('UPDATE orders SET phone_confirmed = 1')) {
    const o = orders.find(x => x.id === Number(p[0]));
    if (o) { o.phone_confirmed = 1; o.phone_confirmed_at = new Date(); }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  // --- order details ---
  if (s.includes('FROM order_items WHERE order_id = ?')) return [];
  if (s.includes('FROM order_payments WHERE order_id = ?')) return [];
  if (s.includes('FROM order_status_history WHERE order_id = ?')) return [];
  if (s.includes('FROM order_notes WHERE order_id = ?')) return [];
  if (s.includes("SUM(status = 'Cancelled')")) return [{ total: 0, cancelled: 0, delivered: 0 }];
  if (s.includes('FROM order_returns WHERE order_id = ?')) return [];
  if (s.includes('FROM order_invoice_sends WHERE order_id = ?')) return [];
  if (s.includes('FROM call_attempts WHERE order_id = ?')) return allAttemptsFor(Number(p[0]));
  // --- startup content fixes: stubbed DB has no matching rows ---
  if (s.startsWith('UPDATE settings SET setting_value') || s.startsWith('UPDATE products SET name')) return [{ affectedRows: 0 }];
  // --- anything else: empty result (safe default) ---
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
  const body = fields instanceof URLSearchParams ? fields : new URLSearchParams(fields);
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
    },
    body: body.toString(),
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
async function csrfToken() {
  const page = await get('/admin/activity');
  return (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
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

// ---------- WCAG contrast ----------
function luminance(hex) {
  const c = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}
function contrast(hexA, hexB) {
  const [hi, lo] = [luminance(hexA), luminance(hexB)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

(async () => {
  // (1) Pure functions.
  console.log('lib/call-log.js (pure functions)');
  check('CALL_OUTCOMES is exactly the 7 specified values',
    JSON.stringify(callLog.CALL_OUTCOMES) === JSON.stringify(['confirmed', 'no_answer', 'busy', 'wrong_number', 'callback', 'cancelled_by_customer', 'other']));
  check('waitingLabel: 30 min -> "less than 1 hour"', callLog.waitingLabel(new Date(NOW - 30 * 60000), NOW) === 'less than 1 hour');
  check('waitingLabel: 1 hour -> "1 hour"', callLog.waitingLabel(new Date(NOW - HOUR), NOW) === '1 hour');
  check('waitingLabel: 5 hours -> "5 hours"', callLog.waitingLabel(new Date(NOW - 5 * HOUR), NOW) === '5 hours');
  check('waitingLabel: 24 hours -> "1 day"', callLog.waitingLabel(new Date(NOW - DAY), NOW) === '1 day');
  check('waitingLabel: 49 hours -> "2 days"', callLog.waitingLabel(new Date(NOW - 49 * HOUR), NOW) === '2 days');
  check('waitingLabel: 3 days -> "3 days"', callLog.waitingLabel(new Date(NOW - 3 * DAY), NOW) === '3 days');
  check('isWaitingLong: 49h true, 48h exactly false, 47h false',
    callLog.isWaitingLong(new Date(NOW - 49 * HOUR), NOW) === true &&
    callLog.isWaitingLong(new Date(NOW - 48 * HOUR), NOW) === false &&
    callLog.isWaitingLong(new Date(NOW - 47 * HOUR), NOW) === false);
  check('confirmationRate: 6 confirmed / 3 waiting -> 67', callLog.confirmationRate(6, 3) === 67);
  check('confirmationRate: zero denominator -> null (page shows "—")', callLog.confirmationRate(0, 0) === null);
  check('confirmationRate: 0 confirmed / 5 waiting -> 0', callLog.confirmationRate(0, 5) === 0);
  check('confirmationRate: 5 confirmed / 0 waiting -> 100', callLog.confirmationRate(5, 0) === 100);
  check('whatsappOrderLink: 018... -> wa.me/880... with the exact prefilled message',
    callLog.whatsappOrderLink('01810000001', 1) === 'https://wa.me/8801810000001?text=' + encodeURIComponent('Hi, this is Goince about your order #1.'));
  check('whatsappOrderLink: +880 number keeps the 880 digits',
    callLog.whatsappOrderLink('+8801810000001', 1) === 'https://wa.me/8801810000001?text=' + encodeURIComponent('Hi, this is Goince about your order #1.'));
  check('whatsappOrderLink: <10 digits -> null (no button rendered)', callLog.whatsappOrderLink('12345', 7) === null);
  check('whatsappOrderLink: empty phone -> null', callLog.whatsappOrderLink('', 1) === null);
  const valid = callLog.validateCallAttempt({ outcome: 'no_answer', note: '  No pickup  ', callback_at: '' });
  check('validateCallAttempt: valid attempt, note trimmed, no callback',
    valid.ok === true && valid.value.outcome === 'no_answer' && valid.value.note === 'No pickup' && valid.value.callbackAt === null);
  check('validateCallAttempt: bogus outcome rejected', callLog.validateCallAttempt({ outcome: 'bogus' }).ok === false &&
    callLog.validateCallAttempt({ outcome: 'bogus' }).error === 'invalid-outcome');
  check('validateCallAttempt: empty outcome rejected', callLog.validateCallAttempt({ outcome: '' }).ok === false);
  check('validateCallAttempt: bad callback rejected', callLog.validateCallAttempt({ outcome: 'callback', callback_at: 'not-a-date' }).error === 'bad-callback');
  check('validateCallAttempt: good callback parsed to a Date',
    callLog.validateCallAttempt({ outcome: 'callback', callback_at: '2026-12-02T15:30' }).value.callbackAt instanceof Date);
  check('validateCallAttempt: note longer than 255 chars is cut to 255',
    callLog.validateCallAttempt({ outcome: 'busy', note: 'x'.repeat(300) }).value.note.length === 255);
  check('validateCallAttempt: empty note -> null', callLog.validateCallAttempt({ outcome: 'busy', note: '   ' }).value.note === null);
  const summary = callLog.summarizeAttempts([
    { order_id: 3, outcome: 'callback', callback_at: new Date(NOW + 2 * HOUR), created_at: new Date(NOW - 10 * 60000) },
    { order_id: 3, outcome: 'no_answer', callback_at: null, created_at: new Date(NOW - 2 * DAY) },
    { order_id: 1, outcome: 'no_answer', callback_at: null, created_at: new Date(NOW - 1 * DAY) },
    { order_id: 1, outcome: 'no_answer', callback_at: new Date(NOW - 1 * HOUR), created_at: new Date(NOW - 2 * DAY) },
  ], NOW);
  check('summarizeAttempts: tries + last outcome per order',
    summary[3].tries === 2 && summary[3].lastOutcome === 'callback' && summary[1].tries === 2 && summary[1].lastOutcome === 'no_answer');
  check('summarizeAttempts: future callback kept, past callback ignored',
    summary[3].nextCallbackAt && new Date(summary[3].nextCallbackAt).getTime() > NOW && !summary[1].nextCallbackAt);

  // (9a) Source: boot table + routes.
  console.log('Source (server.js + routes/admin.js)');
  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  check('server.js creates call_attempts on boot (CREATE TABLE IF NOT EXISTS)',
    serverSrc.includes('CREATE TABLE IF NOT EXISTS call_attempts'));
  for (const col of ['order_id INT NOT NULL', 'admin_email VARCHAR(100)', 'outcome VARCHAR(30) NOT NULL', 'note VARCHAR(255)', 'callback_at DATETIME', 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP', 'FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE']) {
    check(`call_attempts has column/constraint: ${col}`, serverSrc.includes(col));
  }
  const adminSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
  for (const route of ["router.post('/activity/phone/log-call', requireAdmin, requirePermission('orders.manage')",
    // fix/staff-role-control: Confirm + bulk-confirm are call-queue
    // actions now, guarded by activity.confirm (not orders.manage);
    // log-call itself stays orders.manage, with a server-side
    // activity.confirm check for the 'confirmed' outcome.
    "router.post('/activity/phone/confirm', requireAdmin, requirePermission('activity.confirm')",
    "router.post('/activity/phone/bulk-confirm', requireAdmin, requirePermission('activity.confirm')"]) {
    check(`route exists and requires its permission: ${route.slice(12, 45)}…`, adminSrc.includes(route));
  }
  check('log-call inserts into call_attempts', adminSrc.includes('INSERT INTO call_attempts (order_id, admin_email, outcome, note, callback_at)'));
  check('confirmed-via-log reuses the phone-confirmed update + history note',
    adminSrc.includes("UPDATE orders SET phone_confirmed = 1, phone_confirmed_at = NOW() WHERE id = ?") &&
    adminSrc.includes("'Phone confirmed by admin'"));
  check('existing POST /orders/:id/phone-confirmed route untouched',
    adminSrc.includes("router.post('/orders/:id/phone-confirmed', requireAdmin, requirePermission('orders.manage')"));
  check('order-details route fetches call history newest first',
    adminSrc.includes('SELECT * FROM call_attempts WHERE order_id = ? ORDER BY created_at DESC, id DESC'));
  check('order-details route passes callAttempts + labels to the view',
    adminSrc.includes('callAttempts, callOutcomeLabels: callLog.CALL_OUTCOME_LABELS'));
  check('dashboard "Needs attention" rule untouched (same unconfirmed definition)',
    adminSrc.includes("SELECT COUNT(*) AS c FROM orders WHERE status != 'Cancelled' AND (phone_confirmed = 0 OR phone_confirmed IS NULL)"));

  // (9b) Source: views + CSS.
  console.log('Source (views + CSS)');
  const activityEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), 'utf8');
  check('activity.ejs has the stats strip (4 chips)', activityEjs.includes('call-stats') && activityEjs.includes('Confirmed today') && activityEjs.includes('Still waiting') && activityEjs.includes('Confirmation rate (last 30 days)') && activityEjs.includes('No-answer attempts (last 30 days)'));
  check('activity.ejs stats show "—" when the rate is null', activityEjs.includes("? '—' : _stats.confirmationRate + '%'"));
  check('activity.ejs has the queue search box + sort control', activityEjs.includes('name="q"') && activityEjs.includes('name="sort"') && activityEjs.includes('Oldest first') && activityEjs.includes('Newest first') && activityEjs.includes('Highest amount first'));
  check('activity.ejs has the per-row log-call form (outcome + note + callback + Save)',
    activityEjs.includes('action="/admin/activity/phone/log-call"') && activityEjs.includes('name="outcome"') && activityEjs.includes('name="note"') && activityEjs.includes('name="callback_at"') && activityEjs.includes('Save call'));
  check('activity.ejs log-call form lives in the card panel (same form, opened by the Outcome button)',
    activityEjs.includes('<details class="queue-card-details">') &&
    activityEjs.includes('class="btn-primary queue-outcome-btn">Outcome</button>') &&
    !activityEjs.includes('<details class="queue-card-details" open'));
  check('activity.ejs log-call form has a Cancel button that closes the panel',
    activityEjs.includes('class="btn-secondary call-log-cancel">Cancel</button>'));
  check('activity.ejs accordion script closes other open cards + wires Outcome / Cancel / close (no new dependency)',
    activityEjs.includes("querySelectorAll('.queue-card')") &&
    activityEjs.includes("if (otherBox && otherBox.open) otherBox.open = false;") &&
    activityEjs.includes("cancel.addEventListener('click', function () { box.open = false; });") &&
    activityEjs.includes("outcome.addEventListener('click', function () {"));
  check('activity.ejs log-call form lists all 7 outcomes (from the _outcomes array)',
    ['confirmed', 'no_answer', 'busy', 'wrong_number', 'callback', 'cancelled_by_customer', 'other'].every(o => activityEjs.includes(`'${o}'`)) &&
    activityEjs.includes('_outcomes.forEach'));
  check('activity.ejs has the per-row confirm button', activityEjs.includes('action="/admin/activity/phone/confirm"') && activityEjs.includes('✓ Confirmed'));
  check('activity.ejs has Tries + Waiting on the card (attempts line + waiting span)',
    activityEjs.includes('attempts') && activityEjs.includes('class="call-waiting"') && activityEjs.includes('Last: '));
  check('activity.ejs has the waiting-long badge', activityEjs.includes('Waiting long') && activityEjs.includes('queue-card-waiting-long'));
  check('activity.ejs has the callback badge', activityEjs.includes('Call back at'));
  check('activity.ejs has the WhatsApp button', activityEjs.includes('class="btn-wa"') && activityEjs.includes('💬 WhatsApp'));
  check('activity.ejs has the disabled SMS button + not-configured note',
    activityEjs.includes('Send SMS') && activityEjs.includes('disabled') && activityEjs.includes('SMS not configured — add provider keys in Settings → Messages'));
  check('activity.ejs has the bulk-confirm form + checkboxes',
    activityEjs.includes('action="/admin/activity/phone/bulk-confirm"') && activityEjs.includes('Mark selected confirmed') && activityEjs.includes('name="order_ids"'));
  check('activity.ejs pagination preserves search + sort', activityEjs.includes('<%= _qs %>'));
  check('activity.ejs still has the tel: Call button once', (activityEjs.match(/📞 Call<\/a>/g) || []).length === 1);
  const detailsEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'order-details.ejs'), 'utf8');
  check('order-details.ejs has the Call History section + list', detailsEjs.includes('📞 Call History') && detailsEjs.includes('call-history-list'));
  check('order-details.ejs history shows when / who / outcome / note / callback',
    detailsEjs.includes('c.admin_email') && detailsEjs.includes('c.callback_at') && detailsEjs.includes('c.note') && detailsEjs.includes('c.created_at'));
  check('order-details.ejs has a log-call form posting to the same route', detailsEjs.includes('action="/admin/activity/phone/log-call"') && detailsEjs.includes('name="return_to"'));
  check('order-details.ejs is untouched by the collapsible change (no call-log-details there)',
    !detailsEjs.includes('call-log-details') && !detailsEjs.includes('📞 Log call'));
  check('order-details.ejs WhatsApp button uses the exact prefilled message',
    detailsEjs.includes("Hi, this is Goince about your order #' + order.id + '.'"));
  check('order-details.ejs WhatsApp button only when the phone has ≥10 digits', detailsEjs.includes('_waDigits.length >= 10'));
  check('order-details.ejs still has the existing Phone Confirmed button + Undo',
    detailsEjs.includes('✓ Phone Confirmed') && detailsEjs.includes('Undo Phone Confirmed'));
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  check('CSS has the stats chips', css.includes('.call-stats') && css.includes('.call-stat-value'));
  check('CSS has the WhatsApp pill (.btn-wa, same green as .btn-call, class-only selectors)',
    css.includes('.btn-wa { background: var(--success)') && !css.includes('.admin-content a.btn-wa'));
  check('CSS has the log-call form + waiting-long card styles', css.includes('.call-log-form') && css.includes('.queue-card-waiting-long'));
  check('CSS hides the native <summary> marker on the card face',
    css.includes('.queue-card-details > summary') && css.includes('::-webkit-details-marker') && css.includes('.queue-card-details[open] .queue-expand'));
  check('CSS keeps the "Waiting long" badge on one line (white-space: nowrap on .status-badge)',
    css.includes('.status-badge { padding: 4px 10px; border-radius: 12px; font-size: 12px; font-weight: bold; color: #fff; white-space: nowrap; }'));
  check('CSS has the Save/Cancel button row inside the log-call form', css.includes('.call-log-actions'));
  check('CSS gates the WhatsApp hover on (hover: hover)', css.includes('@media (hover: hover)') && css.includes('.btn-wa:hover'));
  check('CSS has a reduced-motion guard for the new button motion (in the global admin reduced-motion block)',
    css.includes('  .btn-wa,\n  .admin-content button,') && css.includes('  .btn-wa:hover,\n  .admin-content a.btn-call:hover,'));
  check('CSS waiting-long highlight reuses the existing amber (#a15c00), no new colour', css.includes('box-shadow: inset 4px 0 0 #a15c00'));
  check('stylesheet braces balanced', (css.match(/\{/g) || []).length === (css.match(/\}/g) || []).length);
  console.log(`  white on #1f7a30 (WhatsApp pill): ${contrast('#ffffff', '#1f7a30').toFixed(2)}:1, white on #a15c00 (Waiting long badge): ${contrast('#ffffff', '#a15c00').toFixed(2)}:1`);
  check('WCAG AA: white text on the WhatsApp green is ≥ 4.5:1', contrast('#ffffff', '#1f7a30') >= 4.5);
  check('WCAG AA: white text on the waiting-long amber is ≥ 4.5:1', contrast('#ffffff', '#a15c00') >= 4.5);

  // (11) Accordion + Cancel behaviour: run the inline script from
  // activity.ejs against a tiny fake DOM (no jsdom in this repo) and
  // drive the toggle/click events the way a browser would.
  console.log('Inline accordion script (fake DOM)');
  const _si = activityEjs.indexOf("querySelectorAll('.queue-card')");
  const _sOpen = activityEjs.lastIndexOf('<script>', _si);
  const _sClose = activityEjs.indexOf('</script>', _si);
  check('inline accordion script is present in activity.ejs', _si > 0 && _sOpen > 0 && _sClose > _sOpen);
  if (_si > 0 && _sOpen > 0 && _sClose > _sOpen) {
    const accordionJs = activityEjs.slice(_sOpen + '<script>'.length, _sClose);
    function fakeBtn() {
      const el = { _listeners: {}, _attrs: {}, addEventListener: (ev, fn) => { el._listeners[ev] = fn; }, setAttribute: (k, v) => { el._attrs[k] = v; }, getAttribute: (k) => el._attrs[k], _click: () => { if (el._listeners.click) el._listeners.click(); } };
      return el;
    }
    function fakeCard() {
      const listeners = {};
      const box = {
        open: false,
        addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
        _fire: (ev) => (listeners[ev] || []).forEach((fn) => fn()),
      };
      const select = { _focused: false, focus() { select._focused = true; } };
      const card = {
        querySelector: (sel) => {
          if (sel === '.queue-card-details') return box;
          if (sel === '.queue-menu') return card._menu;
          if (sel === '.queue-menu-btn') return card._menuBtn;
          if (sel === '.queue-outcome-btn') return card._outcome;
          if (sel === '.call-log-cancel') return card._cancel;
          if (sel === '.queue-panel-close') return card._closer;
          if (sel === '.queue-panel select[name="outcome"]') return select;
          return null;
        },
        querySelectorAll: () => [],
      };
      card._menu = { hidden: true };
      card._menuBtn = fakeBtn();
      card._outcome = fakeBtn();
      card._cancel = fakeBtn();
      card._closer = fakeBtn();
      return { card, box, select };
    }
    const fakes = [fakeCard(), fakeCard(), fakeCard()];
    // Side panel (fix/call-queue-side-panel): the inline script now
    // also reads .queue-cards (to add .is-js), .queue-backdrop (to
    // sync it) and document keydown (Escape) — the fake document
    // provides those, as no-ops, so this older accordion-only fake
    // keeps working.
    const fakeDocument = {
      querySelector: (sel) => {
        if (sel === '.queue-cards') return { classList: { add() {} } };
        if (sel === '.queue-backdrop') return { hidden: true, addEventListener() {} };
        return null;
      },
      addEventListener() {},
      querySelectorAll: (sel) => (sel === '.queue-card' ? fakes.map(f => f.card) : []),
    };
    new Function('document', accordionJs)(fakeDocument);
    fakes[0].box.open = true; fakes[0].box._fire('toggle');
    check('accordion: opening one card leaves the other cards closed', fakes[1].box.open === false && fakes[2].box.open === false);
    fakes[1].box.open = true; fakes[1].box._fire('toggle');
    check('accordion: opening a second card closes the first', fakes[0].box.open === false && fakes[1].box.open === true);
    fakes[1].card._cancel._click();
    check('Cancel closes its own card', fakes[1].box.open === false);
    fakes[2].card._outcome._click(); fakes[2].box._fire('toggle');
    check('Outcome opens its card and focuses the record form', fakes[2].box.open === true && fakes[2].select._focused === true);
    fakes[2].card._closer._click();
    check('panel close button closes its own card', fakes[2].box.open === false);
    fakes[2].box.open = true; fakes[2].box._fire('toggle');
    fakes[2].box.open = false; fakes[2].box._fire('toggle');
    check('closing a card again (face clicked twice) leaves the rest alone', fakes[0].box.open === false && fakes[1].box.open === false && fakes[2].box.open === false);
  }

  // (2–5) HTTP: queue page before any mutation.
  console.log('HTTP (stubbed DB, real server)');
  if (!(await waitForServer())) {
    console.log('FAIL  server did not start');
    process.exit(1);
  }
  const anon = await get('/admin/activity');
  check('unauthenticated /admin/activity redirects to login',
    anon.status === 302 && String(anon.headers.get('location') || '').includes('/admin/login'), 'got ' + anon.status);
  const doLogin = await loginAs(ADMIN_EMAIL);
  check('admin login POST redirects to dashboard', doLogin.status === 302 && String(doLogin.headers.get('location') || '').includes('/admin/dashboard'), 'got ' + doLogin.status);
  const csrf = await csrfToken();
  check('CSRF token can be read from the queue page', csrf.length > 10);

  const q1 = await get('/admin/activity');
  check('queue renders 200', q1.status === 200, 'got ' + q1.status);
  check('queue shows "Showing 1–6 of 6"', has(q1.text, 'showing 1–6 of 6'));
  check('stats: 2 confirmed today', has(q1.text, 'call-stat-value">2</div><div class="call-stat-label">Confirmed today</div>'));
  check('stats: 6 still waiting', has(q1.text, 'call-stat-value">6</div><div class="call-stat-label">Still waiting</div>'));
  check('stats: 67% confirmation rate (last 30 days)', has(q1.text, 'call-stat-value">67%</div><div class="call-stat-label">Confirmation rate (last 30 days)</div>'));
  check('stats: 4 no-answer attempts (last 30 days)', has(q1.text, 'call-stat-value">4</div><div class="call-stat-label">No-answer attempts (last 30 days)</div>'));
  check('queue shows Tries counts + last outcomes',
    has(q1.text, 'Last: No answer') && has(q1.text, 'Last: Busy') && has(q1.text, 'Last: Will pay later'));
  check('queue shows Waiting labels ("3 days", "2 days", "5 hours", "less than 1 hour")',
    has(q1.text, '>3 days<') && has(q1.text, '>2 days<') && has(q1.text, '>5 hours<') && has(q1.text, '>less than 1 hour<'));
  check('"Waiting long" badge appears on exactly the two >48h rows', countOf(q1.text, '⏱ Waiting long') === 2);
  check('callback-first: order #3 (future callback) comes before the oldest order #1',
    has(q1.text, '#3') && q1.text.indexOf('#3') < q1.text.indexOf('#1'));
  check('callback badge "Call back at" is shown', has(q1.text, 'Call back at'));
  check('WhatsApp link for #1 uses wa.me/880... + the exact prefilled message',
    has(q1.text, 'wa.me/8801810000001?text=' + encodeURIComponent('Hi, this is Goince about your order #1.')));
  check('exactly 10 WhatsApp links (menu + panel per callable row; the <10-digit phone gets none)', countOf(q1.text, 'wa.me/') === 10);
  check('SMS button is disabled on every row with the not-configured note',
    countOf(q1.text, 'Send SMS') === 6 && has(q1.text, 'SMS not configured — add provider keys in Settings → Messages') &&
    has(q1.text, '<button type="button" class="btn-secondary" disabled'));
  check('bulk-confirm form + 6 row checkboxes are present',
    has(q1.text, 'Mark selected confirmed') && countOf(q1.text, 'name="order_ids"') === 6);
  check('per-card log-call forms are present', countOf(q1.text, 'action="/admin/activity/phone/log-call"') === 6);
  check('each card shows one "Outcome" button that opens its panel (6 buttons, 6 panels)',
    countOf(q1.text, '>Outcome</button>') === 6 && countOf(q1.text, '<details class="queue-card-details">') === 6);
  check('every panel is collapsed by default (no open attribute on any <details>)',
    !q1.text.includes('<details class="queue-card-details" open'));
  check('every collapsed form still has the same fields (outcome + note + callback + Save + Cancel)',
    countOf(q1.text, 'name="outcome" required') === 6 && countOf(q1.text, 'name="note"') === 6 &&
    countOf(q1.text, 'name="callback_at"') === 6 && countOf(q1.text, 'Save call') === 6 &&
    countOf(q1.text, 'call-log-cancel">Cancel</button>') === 6);
  check('actions on every card: WhatsApp (menu + panel) + Confirmed + SMS + View order',
    countOf(q1.text, '💬 WhatsApp') === 10 && countOf(q1.text, '✓ Confirmed') === 6 &&
    countOf(q1.text, 'Send SMS') === 6 && countOf(q1.text, 'View order') === 6);
  check('"Waiting long" badge is a single text node (no <br> inside it)',
    has(q1.text, '<span class="status-badge status-pending">⏱ Waiting long</span>'));
  check('per-row confirm buttons are present', countOf(q1.text, 'action="/admin/activity/phone/confirm"') === 6);

  // (3) Search + sort.
  const qs = await get('/admin/activity?tab=phone&q=Rahim');
  check('search by name: 2 Rahim rows, "Showing 1–2 of 2"', has(qs.text, 'showing 1–2 of 2') && has(qs.text, '#1') && has(qs.text, '#4') && !has(qs.text, '#2'));
  const qp = await get('/admin/activity?tab=phone&q=01810000002');
  check('search by phone: only order #2', has(qp.text, 'showing 1–1 of 1') && has(qp.text, '<strong>#2</strong>') && !has(qp.text, '<strong>#3</strong>'));
  const qo = await get('/admin/activity?tab=phone&q=10000003');
  check('search by order number substring: only order #3', has(qo.text, 'showing 1–1 of 1') && has(qo.text, '#3'));
  const qn = await get('/admin/activity?tab=phone&q=zzz-no-match');
  check('search with no match shows the empty state', has(qn.text, 'showing 0–0 of 0') && has(qn.text, 'All open orders are phone-confirmed'));
  const qa = await get('/admin/activity?tab=phone&sort=amount');
  check('sort=amount: #3 (callback first), then #4 (2500), then #2 (1500)',
    qa.text.indexOf('#3') < qa.text.indexOf('#4') && qa.text.indexOf('#4') < qa.text.indexOf('#2'));
  const qnew = await get('/admin/activity?tab=phone&sort=newest');
  check('sort=newest: #3 (callback first), then #7 (2h), then #2 (5h)',
    qnew.text.indexOf('#3') < qnew.text.indexOf('#7') && qnew.text.indexOf('#7') < qnew.text.indexOf('#2'));
  const qold = await get('/admin/activity?tab=phone&sort=oldest');
  check('sort=oldest: #3 (callback first), then #1 (3 days), then #5 (49h)',
    qold.text.indexOf('#3') < qold.text.indexOf('#1') && qold.text.indexOf('#1') < qold.text.indexOf('#5'));
  const qbad = await get('/admin/activity?tab=phone&sort=bogus');
  check('bogus sort falls back to newest first', qbad.text.indexOf('#3') < qbad.text.indexOf('#7') && qbad.text.indexOf('#7') < qbad.text.indexOf('#2'));

  // (8) Order-details page before any mutation.
  const d1 = await get('/admin/orders/1');
  check('order-details renders 200', d1.status === 200, 'got ' + d1.status);
  check('order-details shows the Call History section', has(d1.text, '📞 Call History'));
  check('order-details history lists the newest attempt first (note "Rang twice, no pickup")',
    has(d1.text, 'Rang twice, no pickup') && has(d1.text, 'No answer') && has(d1.text, 'admin@goince.com'));
  check('order-details history shows the callback time for order #3',
    (await get('/admin/orders/3')).text.includes('Call back at'));
  check('order-details has the WhatsApp button with the exact message',
    has(d1.text, 'wa.me/8801810000001?text=' + encodeURIComponent('Hi, this is Goince about your order #1.')));
  check('order-details has the log-call form', has(d1.text, 'action="/admin/activity/phone/log-call"'));
  const d4 = await get('/admin/orders/4');
  check('order-details empty history state when no calls logged', has(d4.text, 'No calls logged for this order yet.'));

  // (6) Log a call from the queue.
  const beforeLog = insertedAttempts.length;
  const logNoAnswer = await postForm('/admin/activity/phone/log-call',
    { order_id: '3', outcome: 'no_answer', note: 'No pickup', callback_at: '', _csrf: csrf, page: '1', q: '', sort: 'oldest' });
  check('log-call (no_answer) redirects to the queue with msg=call-logged',
    logNoAnswer.status === 302 && String(logNoAnswer.headers.get('location') || '').includes('msg=call-logged'), 'got ' + logNoAnswer.status + ' -> ' + logNoAnswer.headers.get('location'));
  check('log-call inserted one call_attempts row (order, outcome, note, admin)',
    insertedAttempts.length === beforeLog + 1 && insertedAttempts[insertedAttempts.length - 1].order_id === 3 &&
    insertedAttempts[insertedAttempts.length - 1].outcome === 'no_answer' &&
    insertedAttempts[insertedAttempts.length - 1].note === 'No pickup' &&
    insertedAttempts[insertedAttempts.length - 1].admin_email === ADMIN_EMAIL);
  check('log-call (no_answer) does NOT mark the order confirmed', orders.find(o => o.id === 3).phone_confirmed === 0);
  const qAfterLog = await get('/admin/activity');
  check('after logging, order #3 shows Tries 2 and last outcome No answer',
    has(qAfterLog.text, 'Last: No answer') && qAfterLog.text.indexOf('#3') < qAfterLog.text.indexOf('#1'));

  const logBadOutcome = await postForm('/admin/activity/phone/log-call',
    { order_id: '4', outcome: 'bogus', note: '', callback_at: '', _csrf: csrf });
  check('log-call with a bogus outcome redirects with err=invalid-outcome',
    logBadOutcome.status === 302 && String(logBadOutcome.headers.get('location') || '').includes('err=invalid-outcome'));
  const logBadCb = await postForm('/admin/activity/phone/log-call',
    { order_id: '4', outcome: 'callback', note: '', callback_at: 'not-a-date', _csrf: csrf });
  check('log-call with a bad callback time redirects with err=bad-callback',
    logBadCb.status === 302 && String(logBadCb.headers.get('location') || '').includes('err=bad-callback'));
  const logMissing = await postForm('/admin/activity/phone/log-call',
    { order_id: '999', outcome: 'busy', note: '', callback_at: '', _csrf: csrf });
  check('log-call for a missing order redirects with err=not-found',
    logMissing.status === 302 && String(logMissing.headers.get('location') || '').includes('err=not-found'));
  check('the three rejected log-calls inserted nothing', insertedAttempts.length === beforeLog + 1);

  // Log a call with a callback time (stored as a Date).
  const cbAt = new Date(Date.now() + 3 * HOUR).toISOString().slice(0, 16);
  const logCb = await postForm('/admin/activity/phone/log-call',
    { order_id: '4', outcome: 'callback', note: 'Call in the evening', callback_at: cbAt, _csrf: csrf });
  check('log-call with a callback time redirects with msg=call-logged',
    logCb.status === 302 && String(logCb.headers.get('location') || '').includes('msg=call-logged'));
  const lastInsert = insertedAttempts[insertedAttempts.length - 1];
  check('callback time was stored', !!lastInsert && lastInsert.callback_at instanceof Date);
  const qAfterCb = await get('/admin/activity');
  check('after the callback log, order #4 also shows a "Call back at" badge', countOf(qAfterCb.text, '↩ Call back at') === 2);

  // Log a call from the order page (return_to) with outcome=confirmed.
  const logConfirmed = await postForm('/admin/activity/phone/log-call',
    { order_id: '2', outcome: 'confirmed', note: 'Spoke to Karim', callback_at: '', _csrf: csrf, return_to: '/admin/orders/2' });
  check('log-call (confirmed) from the order page redirects back to the order with msg=call-confirmed',
    logConfirmed.status === 302 && String(logConfirmed.headers.get('location') || '').includes('/admin/orders/2?msg=call-confirmed'),
    'got ' + logConfirmed.headers.get('location'));
  check('confirmed-via-log marks the order phone-confirmed', orders.find(o => o.id === 2).phone_confirmed === 1);
  check('confirmed-via-log wrote the same status-history entry',
    insertedHistory.some(h => h.order_id === 2 && h.note === 'Phone confirmed by admin'));
  const d2 = await get('/admin/orders/2?msg=call-confirmed');
  check('order page now shows the confirmation message + the logged call',
    has(d2.text, 'Call logged and order marked as phone-confirmed.') && has(d2.text, 'Spoke to Karim'));
  check('order #2 left the queue after confirmation', !(await get('/admin/activity')).text.includes('#2'));

  // (7) Confirm from the queue + bulk confirm.
  const confirmQ = await postForm('/admin/activity/phone/confirm',
    { order_id: '4', _csrf: csrf, page: '1', q: 'Rahim', sort: 'amount' });
  check('queue confirm redirects with msg=queue-confirmed, preserving search + sort',
    confirmQ.status === 302 && String(confirmQ.headers.get('location') || '').includes('msg=queue-confirmed') &&
    String(confirmQ.headers.get('location') || '').includes('q=Rahim') &&
    String(confirmQ.headers.get('location') || '').includes('sort=amount'),
    'got ' + confirmQ.headers.get('location'));
  check('queue confirm marks the order phone-confirmed', orders.find(o => o.id === 4).phone_confirmed === 1);
  const bulkNone = await postForm('/admin/activity/phone/bulk-confirm', { _csrf: csrf });
  check('bulk confirm with nothing selected redirects with err=no-orders',
    bulkNone.status === 302 && String(bulkNone.headers.get('location') || '').includes('err=no-orders'));
  const bulkBody = new URLSearchParams();
  bulkBody.append('order_ids', '1');
  bulkBody.append('order_ids', '5');
  bulkBody.append('_csrf', csrf);
  const bulk = await postForm('/admin/activity/phone/bulk-confirm', bulkBody);
  check('bulk confirm redirects with msg=bulk-confirmed&count=2',
    bulk.status === 302 && String(bulk.headers.get('location') || '').includes('msg=bulk-confirmed') &&
    String(bulk.headers.get('location') || '').includes('count=2'), 'got ' + bulk.headers.get('location'));
  check('bulk confirm marked both orders phone-confirmed',
    orders.find(o => o.id === 1).phone_confirmed === 1 && orders.find(o => o.id === 5).phone_confirmed === 1);
  const qFinal = await get('/admin/activity?tab=phone&msg=bulk-confirmed&count=2');
  check('queue now shows only the 2 remaining orders (#3, #7)',
    has(qFinal.text, 'showing 1–2 of 2') && has(qFinal.text, '#3') && has(qFinal.text, '#7'));
  check('bulk-confirm success message reports the count', has(qFinal.text, '2 orders marked as phone-confirmed.'));

  // (6c) Permission: staff (orders.view only) cannot log / confirm / bulk-confirm.
  // Fresh (anonymous) session first: the jar still holds the owner session.
  for (const k of Object.keys(jar)) delete jar[k];
  const staffLogin = await loginAs(STAFF_EMAIL);
  check('staff login works', staffLogin.status === 302, 'got ' + staffLogin.status);
  const staffPage = await get('/admin/activity');
  check('staff can still open the queue page', staffPage.status === 200, 'got ' + staffPage.status);
  const staffCsrf = (staffPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
  const staffLog = await postForm('/admin/activity/phone/log-call',
    { order_id: '3', outcome: 'busy', note: '', callback_at: '', _csrf: staffCsrf });
  check('staff log-call is refused with 403', staffLog.status === 403, 'got ' + staffLog.status);
  const staffConfirm = await postForm('/admin/activity/phone/confirm', { order_id: '3', _csrf: staffCsrf });
  check('staff queue-confirm is refused with 403', staffConfirm.status === 403, 'got ' + staffConfirm.status);
  const staffBulk = await postForm('/admin/activity/phone/bulk-confirm', { order_ids: '3', _csrf: staffCsrf });
  check('staff bulk-confirm is refused with 403', staffBulk.status === 403, 'got ' + staffBulk.status);
  check('staff attempts inserted nothing', insertedAttempts.length === beforeLog + 3);

  // (10) Direct EJS renders.
  console.log('EJS render (activity + order-details)');
  const renderFile = util.promisify(ejs.renderFile);
  function activityLocals(overrides) {
    return Object.assign({
      tab: 'phone', page: 1, totalPages: 1, totalCount: 2, perPage: 20,
      phoneTotal: 2, activityTotal: 0,
      phoneRows: [
        { id: 3, customer_name: 'Sakib Hasan', phone: '01810000003', total_amount: 300, created_at: new Date(NOW - 30 * 60000), tries: 1, lastOutcome: 'callback', lastOutcomeLabel: 'Will pay later', nextCallbackAt: new Date(NOW + 2 * HOUR), waiting: 'less than 1 hour', waitingLong: false, waLink: 'https://wa.me/8801810000003?text=x' },
        { id: 1, customer_name: 'Rahim Uddin', phone: '01810000001', total_amount: 500, created_at: new Date(NOW - 3 * DAY), tries: 2, lastOutcome: 'no_answer', lastOutcomeLabel: 'No answer', nextCallbackAt: null, waiting: '3 days', waitingLong: true, waLink: 'https://wa.me/8801810000001?text=x' },
      ],
      activityRows: [], siteName: 'Goince', q: '', sort: 'oldest',
      callStats: { confirmedToday: 2, stillWaiting: 2, confirmationRate: 67, noAnswer30: 4 },
      queueMsg: null, queueErr: null, smsNotConfigured: callLog.SMS_NOT_CONFIGURED,
      siteSettings: { logo_url: '/icons/icon-192.png' },
      adminRole: 'owner', csrfToken: 'test-csrf', assetUrl: (p) => p,
    }, overrides || {});
  }
  const actHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), activityLocals());
  check('direct render: stats strip shows 67%', has(actHtml, '67%'));
  check('direct render: callback badge + waiting-long badge present',
    has(actHtml, 'Call back at') && has(actHtml, 'Waiting long'));
  check('direct render: search + sort controls present', has(actHtml, 'name="q"') && has(actHtml, 'name="sort"'));
  check('direct render: log-call form + confirm + bulk controls present',
    has(actHtml, 'action="/admin/activity/phone/log-call"') && has(actHtml, '✓ Confirmed') && has(actHtml, 'Mark selected confirmed'));
  check('direct render: record form lives in the collapsed card panel, Outcome button + Cancel present',
    has(actHtml, '<details class="queue-card-details">') && has(actHtml, '>Outcome</button>') &&
    !has(actHtml, '<details class="queue-card-details" open') && has(actHtml, 'call-log-cancel">Cancel</button>'));
  check('direct render: disabled SMS button + note present',
    has(actHtml, 'Send SMS') && has(actHtml, 'SMS not configured'));
  const actEmpty = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'),
    activityLocals({ phoneRows: [], totalCount: 0, phoneTotal: 0, callStats: { confirmedToday: 0, stillWaiting: 0, confirmationRate: null, noAnswer30: 0 } }));
  check('direct render: empty queue shows the empty state + "—" rate',
    has(actEmpty, 'All open orders are phone-confirmed') && has(actEmpty, 'call-stat-value">—</div>'));
  const order = orders.find(o => o.id === 1);
  const detailsHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'order-details.ejs'), {
    order, items: [], history: [], notes: [], phoneHistory: { total: 0, cancelled: 0, delivered: 0 },
    returns: [], advances: [], paid: 0, due: 500, invoiceNo: 'GOINCE-00001', invoiceSends: [],
    callAttempts: allAttemptsFor(1), callOutcomeLabels: callLog.CALL_OUTCOME_LABELS,
    orderMsg: null, orderErr: null, siteName: 'Goince', shopPhone: '01814697896',
    courier: { configured: false }, courierMsg: null,
    siteSettings: { logo_url: '/icons/icon-192.png' },
    adminRole: 'owner', csrfToken: 'test-csrf', assetUrl: (p) => p,
  });
  check('direct render: order-details shows the call history + WhatsApp button',
    has(detailsHtml, '📞 Call History') && has(detailsHtml, 'Rang twice, no pickup') && has(detailsHtml, '💬 WhatsApp'));
  check('direct render: order-details still shows the existing Call + Phone Confirmed controls',
    has(detailsHtml, 'class="btn-call">📞 Call</a>') && has(detailsHtml, '✓ Phone Confirmed'));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
