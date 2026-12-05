// Call queue cards (fix/call-queue-cards) — stubbed-DB smoke test.
//
// The phone queue (/admin/activity?tab=phone) is a list of CARDS, not a
// table, with an inline detail panel per card on the SAME page (no
// navigation) plus a real Claim feature. Reference: the two screenshots
// donal sent (dark WHMCS-style panel) — the layout is copied, the
// near-black colour is deliberately NOT copied: the cards use only the
// existing admin palette.
//
// No live MySQL needed: config/db is stubbed in the require cache, the
// real server.js + routers + EJS render over real HTTP on a throwaway
// port. The stub is a faithful little in-memory DB: the queue fixture
// is filtered / sorted / sliced the way the route's SQL asks, claim /
// confirm / cancel updates mutate the fixture, so a claim really shows
// on the next queue read.
//
// Checks:
//   1. lib/call-log.js: relativeTimeAgo / isAnsweredOutcome /
//      summarizeAttempts.answered / groupAttemptDetails /
//      mergeTimeline (Everything vs Calls, newest first) / the
//      callback label is "Will pay later".
//   2. Card rendering: name + order #, real badges only (Pending,
//      Unpaid only when payment_status is not Paid, repeat only when
//      the same phone has >1 order, Waiting long >48h, Call back at),
//      amount + payment method + placed-ago, phone + claim + waiting,
//      last-call line ("N attempts by <admin> · Last: <label> · <ago>"
//      / "No calls yet"), outcome pill, Call / Claim / Outcome / "…"
//      menu / ">" expand — and NO talk-time / duration anywhere.
//   3. Side popup panel (fix/call-queue-side-panel): with JS on, the
//      ">" arrow / card face opens the detail as a fixed slide-over
//      on the right with the shared backdrop dimming the list behind
//      it; ✕ / backdrop click / Escape close it, one panel is ever
//      open (clicking another card while the backdrop covers the list
//      closes the panel instead of swapping it — the swap path is the
//      Prev/Next buttons in the panel header, see 10), Outcome opens
//      it with the record form focused. Panel contents are unchanged from
//      PR #128 (contact + order facts, Before-you-call stats, Who has
//      tried, the same record-outcome form with the same route/CSRF,
//      Call / WhatsApp / Confirmed / Claim-Release, Cancel order,
//      Everything/Calls timeline, disabled SMS button). With JS off
//      there is no .is-js, so the panel opens inline under the card
//      exactly as in PR #128 — the detail stays reachable either way.
//   4. Claim: claim sets claimed_by to the signed-in admin and shows
//      "Claimed by <name> (you)"; release clears it; another admin's
//      claim can be taken over or released; staff (no orders.manage)
//      gets 403; claim preserves search / sort / page.
//   5. Accordion + Outcome + Cancel + ✕ + menu + tabs + side panel:
//      the inline script run against a fake DOM; no navigation
//      anywhere (native <details>, no location change). Side panel:
//      arrow opens it (backdrop shown, list still rendered behind),
//      ✕ / backdrop click / Escape close it (focus back on the card
//      face), Outcome opens it with the record form focused, panels
//      get dialog semantics. Prev/Next (fix/call-panel-prev-next):
//      the header buttons swap to the adjacent card in DOM order,
//      keep the panel open with the backdrop in place, disable at the
//      ends, keep focus inside the new panel, and never mix up the
//      per-card record forms.
//   6. Search / sort / pagination / bulk-confirm still work on cards.
//   7. Source + CSS: boot columns, palette-only colours (no reference
//      black), (hover: hover) gating, reduced-motion guard, WCAG AA
//      for the badge greens/blues/amber, braces balanced. Side panel:
//      fixed right-side panel + shared backdrop (mini-cart dim and
//      z-indexes), slide-in keyframes gated on (hover: hover),
//      reduced-motion kills the slide, full width on mobile, no new
//      colour anywhere in the new rules, no-JS fallback is the inline
//      panel (the fixed rule only matches under .is-js).
//   8. Direct EJS renders: full row + minimal row (missing optional
//      fields never crash the render).
//   9. Menu-hidden regression (fix/call-queue-menu-hidden — live defect
//      found by the PR #128 deploy check): every "…" menu is `hidden`
//      in the multi-card render, and the CSS cascade really hides it —
//      a `.queue-menu[hidden]` display:none rule must beat the menu's
//      own display:flex (an author display rule beats the UA [hidden]
//      rule, which is why every collapsed menu stayed painted on every
//      card). Same check for the Calls timeline list. Fake-DOM: menu
//      hidden by default on every card, opens only its own, closes
//      again, accordion still works after menu use.
//  10. Prev/Next inside the panel (fix/call-panel-prev-next — live
//      deviation found in the PR #130 deploy check: with a panel open
//      the backdrop covers the queue list, so clicking another card's
//      ">" closes the panel instead of swapping it): the panel header
//      carries "‹ Prev" / "Next ›" next to the ✕; Next swaps to the
//      next card in the rendered order, Prev back, the panel stays
//      open with the backdrop in place, only one panel is ever open,
//      Prev is disabled on the first card and Next on the last
//      (visibly disabled, not hidden), focus stays inside the new
//      panel, the newly shown card's record form is its own (order id
//      never mixed up), backdrop / Escape / ✕ still close after a
//      swap, and the rendered order — including a search or sort
//      filter — is respected. A single-card render has both ends
//      disabled.
//  11. Panel polish (fix/call-panel-polish — donal: "show these a bit
//      more professionally, it feels like everything is on one line"):
//      CSS + markup polish only, no behaviour change. Contact facts
//      are label-above-value with roomy gaps (2-across only where a
//      cell has real breathing room) and a divider under the block;
//      every section carries the same hairline divider + spacing and
//      the same 14px section heading; Before-you-call numbers are
//      bigger with the label beneath and the last attempt is laid out
//      as who/when, outcome, note on separate lines; the action row
//      has real gaps with Call most prominent and the disabled SMS
//      button + note unchanged; the Record Outcome fields are each
//      label-above-input in their own .queue-field; timeline entries
//      put the outcome on its own bold line with a muted meta line;
//      the cancel row is label-above-input too. The "null" check:
//      no input anywhere in the panel renders the literal string
//      "null" — the cancel-reason input has no value attribute at
//      all, it renders empty with its placeholder; the only "null"s
//      in the rendered page are `null` literals inside <script>
//      blocks. Prev/Next, the "…" menu fix, the panel mechanics
//      (✕ / backdrop / Escape / swap), mobile full width and the
//      no-JS inline fallback are all still covered by the checks
//      above and must stay green.
//
//  12. Light-mode colours (fix/call-queue-light-colors — donal,
//      2026-12-02: "in night mode the colours are right, in light
//      mode those colours are missing and the separate parts do not
//      look distinct"): in LIGHT mode only, the queue page + side
//      panel reuse the exact dark-mode values — cards / top stat
//      cards / panel stat cards #22344e, panel #182a45, panel inputs
//      #111c2f with a #3a4d68 border, amber primaries #f0a500 (navy
//      text), navy secondaries #1a1a2e (white text), links #8bb4ff
//      (hover #b5ceff) — while the light page background #eef1f5
//      STAYS light, so the dark surfaces stand out (card vs page
//      11.10:1, was ~22 RGB steps apart). Scope is queue-only:
//      queue-scoped variable overrides (.call-stats, .queue-card)
//      and queue-scoped button/link rules (.queue-page,
//      .queue-pagination), never a change to the shared variables.
//      The panel background, outcome pill and menu hover are direct
//      light-mode rules, not variable redefinitions — the
//      dashboard-colours suite requires the stripe / hover /
//      elevation variables to be defined exactly twice (light +
//      dark). The light shadows are kept: they fall on the light
//      page behind the dark cards, where they read as raised.
//      Dark mode is exactly unchanged (its rules are asserted
//      verbatim), badges / Call green / top bar / active tab / the
//      orange left edge are untouched, and every text pair on the
//      new dark surfaces is WCAG AA in light mode. The old palette
//      check now allowlists the dark-mode values instead of
//      forbidding every dark hex — they are reused, not new colours.
//
// Run:  node scripts/test-call-queue-cards.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const util = require('util');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const PORT = process.env.TEST_PORT || '3466';
process.env.PORT = PORT;
process.env.SESSION_SECRET = 'test-secret-for-call-queue-cards';

// ---------- checks ----------
const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(html, needle) { return html.includes(needle); }
function countOf(html, needle) { return html.split(needle).length - 1; }
function section(html, start, end) {
  const i = html.indexOf(start);
  if (i < 0) return '';
  const j = end ? html.indexOf(end, i + start.length) : html.length;
  return html.slice(i, j < 0 ? html.length : j);
}
// WCAG contrast (same math as test-call-features.js).
function contrast(hexA, hexB) {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const l1 = lum(hexA), l2 = lum(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
// Blend a foreground hex over a background hex at the given opacity
// (for placeholder text, which the stylesheet renders at opacity .8).
function blend(hexFg, hexBg, opacity) {
  const ch = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const fg = ch(hexFg), bg = ch(hexBg);
  return '#' + fg.map((v, i) => Math.round(opacity * v + (1 - opacity) * bg[i]).toString(16).padStart(2, '0')).join('');
}

// ---------- lib under test (pure functions) ----------
const callLog = require('../lib/call-log');

// ---------- fixture ----------
const NOW = Date.now();
const HOUR = 3600000;
const DAY = 24 * HOUR;

function mkOrder(id, name, phone, total, createdAgoMs, opts) {
  const o = Object.assign({
    payment_method: 'Cash on Delivery', payment_status: 'Unpaid', email: '',
    status: 'Pending', phone_confirmed: 0, phone_confirmed_at: null,
    claimed_by: null, claimed_at: null,
  }, opts || {});
  return Object.assign({
    id, customer_name: name, phone, total_amount: total,
    created_at: new Date(NOW - createdAgoMs),
  }, o);
}

// 8 unconfirmed open orders in the queue + 1 already-confirmed (never
// queued). #3 and #8 share a phone, so both get the "repeat" badge.
// #1 is claimed by the owner, #9 by staff (take-over / release test).
const orders = [
  mkOrder(1, 'Rahim Uddin', '01810000001', 1500, 3 * DAY, { email: 'rahim@example.com', claimed_by: 'admin@goince.com', claimed_at: new Date(NOW - 2 * HOUR) }),
  mkOrder(2, 'Karim Mia', '01810000002', 2500, 5 * HOUR, { payment_method: 'bKash' }),
  mkOrder(3, 'Sakib Hasan', '01810000003', 300, 30 * 60000, { payment_status: 'Paid' }),
  mkOrder(4, 'Rahim Uddin', '01810000004', 900, 1 * DAY),
  mkOrder(5, 'Nusrat Jahan', '01712345678', 800, 49 * HOUR),
  mkOrder(6, 'Done Customer', '01810000006', 900, 2 * DAY, { phone_confirmed: 1, phone_confirmed_at: new Date(NOW - HOUR) }),
  mkOrder(7, 'Short Phone', '12345', 100, 2 * HOUR),
  mkOrder(8, 'Sakib Hasan', '01810000003', 450, 4 * HOUR),
  mkOrder(9, 'Claimed Other', '01810000009', 700, 6 * HOUR, { claimed_by: 'staff@goince.com', claimed_at: new Date(NOW - 3 * HOUR) }),
];
const queueOrders = () => orders.filter(o => !o.phone_confirmed && o.status !== 'Cancelled');
// Repeat counts, the way the route's pc subquery computes them.
const phoneCounts = {};
for (const o of orders) phoneCounts[o.phone] = (phoneCounts[o.phone] || 0) + 1;

const attempts = [
  { id: 1, order_id: 1, admin_email: 'admin@goince.com', outcome: 'no_answer', note: 'Rang twice, no pickup', callback_at: null, created_at: new Date(NOW - 2 * DAY) },
  { id: 2, order_id: 1, admin_email: 'admin@goince.com', outcome: 'no_answer', note: '', callback_at: null, created_at: new Date(NOW - 1 * DAY) },
  { id: 3, order_id: 2, admin_email: 'staff@goince.com', outcome: 'busy', note: 'Line busy', callback_at: null, created_at: new Date(NOW - 1 * HOUR) },
  { id: 4, order_id: 3, admin_email: 'admin@goince.com', outcome: 'callback', note: 'Will pay after lunch', callback_at: new Date(NOW + 2 * HOUR), created_at: new Date(NOW - 10 * 60000) },
  { id: 5, order_id: 5, admin_email: 'admin@goince.com', outcome: 'other', note: 'Asked for evening delivery', callback_at: null, created_at: new Date(NOW - 2 * HOUR) },
];
const insertedAttempts = [];
let nextAttemptId = 100;
const allAttemptsFor = (orderId) => attempts.concat(insertedAttempts)
  .filter(a => a.order_id === orderId)
  .sort((a, b) => b.created_at - a.created_at || b.id - a.id);

// Status history for the timeline merge (#1 only): a same-status note
// 26h ago sits between the two call attempts (24h / 48h).
const historyRows = [
  { id: 1, order_id: 1, old_status: 'Pending', new_status: 'Pending', note: 'Customer asked for evening delivery', changed_by: 'admin@goince.com', created_at: new Date(NOW - 26 * HOUR) },
];
const insertedHistory = [];

// Order items for the panel (#1 has two, #2 one, the rest none).
const itemRows = [
  { id: 1, order_id: 1, product_name: 'A.T.Z T-Shirt', price: 500, quantity: 2, variant_label: 'M' },
  { id: 2, order_id: 1, product_name: 'Cap', price: 250, quantity: 1, variant_label: '' },
  { id: 3, order_id: 2, product_name: 'Sewing Machine', price: 2500, quantity: 1, variant_label: '' },
];

const admins = [
  { email: 'admin@goince.com', display_name: 'MD Jahid Hasan' },
  { email: 'staff@goince.com', display_name: 'Staff Member' },
];

const ADMIN_EMAIL = 'admin@goince.com';
const STAFF_EMAIL = 'staff@goince.com';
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
    return [{ id: 1, email: p[0], password: adminHash, role: p[0] === STAFF_EMAIL ? 'staff' : 'owner' }];
  }
  if (s === 'SELECT email, display_name FROM admins') return admins;
  if (s.includes('SELECT phone, COUNT(*) AS c FROM orders WHERE phone IN')) {
    return p.map(ph => ({ phone: ph, c: phoneCounts[ph] || 0 }));
  }
  // Call stats: all zero here (the strip itself is covered by
  // test-call-features.js); a 0/0 rate renders as "—".
  if (s.includes('phone_confirmed') && s.includes('COUNT(*)') && s.includes('CURDATE()')) return [{ c: 0 }];
  if (s.includes('phone_confirmed_at >= NOW() - INTERVAL 30 DAY') && s.includes('COUNT(*)')) return [{ c: 0 }];
  if (s.includes('created_at >= NOW() - INTERVAL 30 DAY') && s.includes('phone_confirmed') && s.includes('COUNT(*)')) return [{ c: 0 }];
  if (s.includes('call_attempts') && s.includes("outcome = 'no_answer'") && s.includes('COUNT(*)')) return [{ c: 0 }];
  if (s.includes('CAST(id AS CHAR) LIKE ?') && s.includes('COUNT(*)')) {
    return [{ c: queueFiltered(p[0]).length }];
  }
  if (s.includes('phone_confirmed') && s.includes('COUNT(*)')) return [{ c: queueOrders().length }];
  // Phone queue: page rows. The route's SELECT carries the new card
  // columns (claimed_by, order_count, ...); the fixture orders carry
  // them, so the rows come back exactly as the route needs them.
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
    return rows.slice(offset, offset + limit).map(o => Object.assign({}, o, { order_count: phoneCounts[o.phone] || 1 }));
  }
  if (s.includes('FROM call_attempts WHERE order_id IN')) {
    return attempts.concat(insertedAttempts)
      .filter(a => p.includes(a.order_id))
      .sort((a, b) => b.created_at - a.created_at || b.id - a.id);
  }
  if (s.includes('FROM order_status_history WHERE order_id IN')) {
    return historyRows.concat(insertedHistory)
      .filter(h => p.includes(h.order_id))
      .sort((a, b) => b.created_at - a.created_at || b.id - a.id);
  }
  if (s.includes('FROM order_items WHERE order_id IN')) {
    return itemRows.filter(it => p.includes(it.order_id));
  }
  if (s === 'SELECT * FROM orders WHERE id = ?') {
    const o = orders.find(x => x.id === Number(p[0]));
    return o ? [o] : [];
  }
  if (s.includes('FROM orders WHERE id IN')) {
    return orders.filter(x => p.map(Number).includes(x.id));
  }
  if (s.startsWith('INSERT INTO call_attempts')) {
    insertedAttempts.push({
      id: nextAttemptId++, order_id: Number(p[0]), admin_email: p[1] || null,
      outcome: p[2], note: p[3] || null, callback_at: p[4] || null, created_at: new Date(),
    });
    return [{ insertId: nextAttemptId - 1, affectedRows: 1 }];
  }
  if (s.startsWith('INSERT INTO order_status_history')) {
    insertedHistory.push({ id: insertedHistory.length + 1, order_id: Number(p[0]), old_status: p[1], new_status: p[2], note: p[3], changed_by: p[4], created_at: new Date() });
    return [{ insertId: insertedHistory.length, affectedRows: 1 }];
  }
  if (s.startsWith('UPDATE orders SET phone_confirmed = 1')) {
    const o = orders.find(x => x.id === Number(p[0]));
    if (o) { o.phone_confirmed = 1; o.phone_confirmed_at = new Date(); }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  if (s.startsWith('UPDATE orders SET claimed_by = ?, claimed_at = NOW()')) {
    const o = orders.find(x => x.id === Number(p[1]));
    if (o) { o.claimed_by = p[0]; o.claimed_at = new Date(); }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  if (s.startsWith('UPDATE orders SET claimed_by = NULL')) {
    const o = orders.find(x => x.id === Number(p[0]));
    if (o) { o.claimed_by = null; o.claimed_at = null; }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  if (s.startsWith('UPDATE orders SET status = ?, cancel_reason = ? WHERE id = ?')) {
    const o = orders.find(x => x.id === Number(p[2]));
    if (o) { o.status = p[0]; o.cancel_reason = p[1]; }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  // Order details page (touched only by the cancel check).
  if (s.includes('FROM order_items WHERE order_id = ?')) return itemRows.filter(it => it.order_id === Number(p[0]));
  if (s.includes('FROM order_payments WHERE order_id = ?')) return [];
  if (s.includes('FROM order_status_history WHERE order_id = ?')) return historyRows.filter(h => h.order_id === Number(p[0]));
  if (s.includes('FROM order_notes WHERE order_id = ?')) return [];
  if (s.includes("SUM(status = 'Cancelled')")) return [{ total: 0, cancelled: 0, delivered: 0 }];
  if (s.includes('FROM order_returns WHERE order_id = ?')) return [];
  if (s.includes('FROM order_invoice_sends WHERE order_id = ?')) return [];
  if (s.includes('FROM call_attempts WHERE order_id = ?')) return allAttemptsFor(Number(p[0]));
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
async function csrfToken() {
  const page = await get('/admin/activity');
  return (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
}

(async () => {
  // ---------- (1) lib ----------
  console.log('lib/call-log.js');
  check('CALL_OUTCOME_LABELS: callback is "Will pay later"',
    callLog.CALL_OUTCOME_LABELS.callback === 'Will pay later');
  check('relativeTimeAgo: just now / mins / h / d',
    callLog.relativeTimeAgo(new Date(NOW - 30 * 1000), NOW) === 'just now' &&
    callLog.relativeTimeAgo(new Date(NOW - 1 * 60000), NOW) === '1 min ago' &&
    callLog.relativeTimeAgo(new Date(NOW - 45 * 60000), NOW) === '45 mins ago' &&
    callLog.relativeTimeAgo(new Date(NOW - 1 * HOUR), NOW) === '1 h ago' &&
    callLog.relativeTimeAgo(new Date(NOW - 18 * HOUR), NOW) === '18 h ago' &&
    callLog.relativeTimeAgo(new Date(NOW - 1 * DAY), NOW) === '1 d ago' &&
    callLog.relativeTimeAgo(new Date(NOW - 3 * DAY), NOW) === '3 d ago');
  check('relativeTimeAgo: invalid date -> "—"',
    callLog.relativeTimeAgo('not-a-date', NOW) === '—');
  check('isAnsweredOutcome: confirmed / callback / cancelled / other answer; no_answer / busy / wrong_number do not',
    ['confirmed', 'callback', 'cancelled_by_customer', 'other'].every(o => callLog.isAnsweredOutcome(o)) &&
    ['no_answer', 'busy', 'wrong_number'].every(o => !callLog.isAnsweredOutcome(o)));
  const summary = callLog.summarizeAttempts([
    { order_id: 1, outcome: 'no_answer', callback_at: null, created_at: new Date(NOW - 2 * DAY) },
    { order_id: 1, outcome: 'other', callback_at: null, created_at: new Date(NOW - 2 * HOUR) },
    { order_id: 2, outcome: 'callback', callback_at: new Date(NOW + 2 * HOUR), created_at: new Date(NOW - 10 * 60000) },
    { order_id: 2, outcome: 'busy', callback_at: null, created_at: new Date(NOW - 3 * HOUR) },
  ], NOW);
  check('summarizeAttempts.answered: "other" counts, "no_answer"/"busy" do not',
    summary[1].tries === 2 && summary[1].answered === 1 &&
    summary[2].tries === 2 && summary[2].answered === 1 && summary[2].lastOutcome === 'callback');
  const details = callLog.groupAttemptDetails([
    { order_id: 1, admin_email: 'admin@goince.com', outcome: 'other', created_at: new Date(NOW - 2 * HOUR) },
    { order_id: 1, admin_email: 'staff@goince.com', outcome: 'busy', created_at: new Date(NOW - 1 * DAY) },
    { order_id: 1, admin_email: 'admin@goince.com', outcome: 'no_answer', created_at: new Date(NOW - 2 * DAY) },
  ]);
  check('groupAttemptDetails: attempts kept newest first, Who-has-tried counts per admin',
    details[1].attempts.length === 3 && details[1].attempts[0].outcome === 'other' &&
    details[1].triedBy.length === 2 &&
    details[1].triedBy.find(t => t.email === 'admin@goince.com').count === 2 &&
    details[1].triedBy.find(t => t.email === 'staff@goince.com').count === 1);
  const merged = callLog.mergeTimeline(
    [
      { admin_email: 'admin@goince.com', outcome: 'no_answer', note: '', created_at: new Date(NOW - 1 * DAY) },
      { admin_email: 'admin@goince.com', outcome: 'no_answer', note: 'Rang twice', created_at: new Date(NOW - 2 * DAY) },
    ],
    [{ old_status: 'Pending', new_status: 'Pending', note: 'Evening delivery', changed_by: 'admin@goince.com', created_at: new Date(NOW - 26 * HOUR) }]);
  check('mergeTimeline: calls + history merged newest first (call 24h, note 26h, call 48h)',
    merged.length === 3 && merged[0].kind === 'call' && merged[1].kind === 'status' &&
    merged[1].title === 'Evening delivery' && merged[2].kind === 'call' &&
    merged[2].detail === 'Rang twice');
  check('mergeTimeline: a real status change shows "Old → New"',
    callLog.mergeTimeline([], [{ old_status: 'Pending', new_status: 'Confirmed', note: '', changed_by: 'a@b.c', created_at: new Date() }])[0].title === 'Pending → Confirmed');
  check('mergeTimeline: no talk-time / duration is ever produced',
    !JSON.stringify(merged).toLowerCase().match(/talk|duration|spoke/));

  // ---------- source ----------
  console.log('Source (server.js + routes/admin.js + views + CSS)');
  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  check('server.js boot adds claimed_by + claimed_at on orders (no manual SQL)',
    serverSrc.includes("['claimed_by', 'VARCHAR(100) DEFAULT NULL']") &&
    serverSrc.includes("['claimed_at', 'DATETIME DEFAULT NULL']"));
  const adminSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
  // fix/staff-role-control: claiming is a call-queue action now,
  // guarded by activity.confirm (not orders.manage).
  check('route exists and requires activity.confirm: POST /activity/phone/claim',
    adminSrc.includes("router.post('/activity/phone/claim', requireAdmin, requirePermission('activity.confirm')"));
  check('claim route sets claimed_by to the signed-in admin + claimed_at NOW()',
    adminSrc.includes('UPDATE orders SET claimed_by = ?, claimed_at = NOW() WHERE id = ?'));
  check('claim route releases by clearing both columns',
    adminSrc.includes('UPDATE orders SET claimed_by = NULL, claimed_at = NULL WHERE id = ?'));
  check('queue query selects the card columns (claim, email, payment, status) and counts repeats separately',
    adminSrc.includes('o.claimed_by, o.claimed_at') &&
    adminSrc.includes('o.email, o.total_amount, o.payment_method, o.payment_status, o.status') &&
    adminSrc.includes('SELECT phone, COUNT(*) AS c FROM orders WHERE phone IN'));
  check('queue fetches full attempt rows (who / note) + history + items + admin names for the panel',
    adminSrc.includes('SELECT order_id, admin_email, outcome, note, callback_at, created_at FROM call_attempts WHERE order_id IN') &&
    adminSrc.includes('SELECT order_id, old_status, new_status, note, changed_by, created_at FROM order_status_history WHERE order_id IN') &&
    adminSrc.includes('SELECT order_id, product_name, price, quantity, variant_label FROM order_items WHERE order_id IN') &&
    adminSrc.includes('SELECT email, display_name FROM admins'));
  check('queue still defaults to newest first, callback first, 20 per page',
    adminSrc.includes("? req.query.sort : 'newest'") && adminSrc.includes('(cb.next_callback IS NOT NULL) DESC') &&
    adminSrc.includes('const PER_PAGE = 20'));
  const activityEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), 'utf8');
  check('template: queue is cards, not a table (no <table> at all)',
    activityEjs.includes('class="queue-cards"') && !activityEjs.includes('<table'));
  check('template: card face is a native <details>/<summary> (works with JS off, no navigation)',
    activityEjs.includes('<details class="queue-card-details">') &&
    activityEjs.includes('<summary class="queue-card-face">') &&
    !activityEjs.includes('location.href') && !activityEjs.includes('window.open'));
  check('template (side panel): one shared backdrop after the cards, hidden by default',
    activityEjs.includes('<div class="queue-backdrop" hidden aria-hidden="true"></div>') &&
    activityEjs.indexOf('<div class="queue-backdrop"') > activityEjs.indexOf('<div class="queue-cards">') &&
    countOf(activityEjs, '<div class="queue-backdrop"') === 1);
  check('template (side panel): script adds .is-js to the list, syncs the backdrop, closes on Escape and on backdrop click',
    activityEjs.includes("list.classList.add('is-js')") &&
    activityEjs.includes('function syncBackdrop()') &&
    activityEjs.includes("e.key !== 'Escape'") &&
    activityEjs.includes("backdrop.addEventListener('click'") &&
    activityEjs.includes("panel.setAttribute('role', 'dialog')"));
  check('template (panel nav): each panel header has ‹ Prev / Next › next to the close button, with the ends disabled at render',
    activityEjs.includes('class="btn-secondary queue-panel-prev"') &&
    activityEjs.includes('class="btn-secondary queue-panel-next"') &&
    activityEjs.includes('aria-label="Previous order in the queue"') &&
    activityEjs.includes('aria-label="Next order in the queue"') &&
    activityEjs.includes('‹ Prev</button>') && activityEjs.includes('Next ›</button>') &&
    activityEjs.includes("_qi === 0 ? ' disabled' : ''") &&
    activityEjs.includes("_qi === _rows.length - 1 ? ' disabled' : ''") &&
    activityEjs.includes('<div class="queue-panel-nav">'));
  check('template (panel nav): script wires the header buttons to the adjacent card in DOM order and syncs the disabled states',
    activityEjs.includes("card.querySelector('.queue-panel-prev')") &&
    activityEjs.includes("card.querySelector('.queue-panel-next')") &&
    activityEjs.includes('function showCard(card, dir)') &&
    activityEjs.includes('function syncNav()') &&
    activityEjs.includes("if (i > 0) showCard(cards[i - 1], 'prev')") &&
    activityEjs.includes("if (i < cards.length - 1) showCard(cards[i + 1], 'next')") &&
    activityEjs.includes('box.open = true; // the toggle handler closes the others'));
  check('template: card has Call / Claim / Outcome / "…" menu / ">" expand',
    activityEjs.includes('class="btn-call"') && activityEjs.includes('queue-claim-btn') &&
    activityEjs.includes('queue-outcome-btn') && activityEjs.includes('queue-menu-btn') &&
    activityEjs.includes('class="queue-expand"'));
  check('template: panel has Before you call / Who has tried / timeline tabs Everything + Calls (no Tasks tab)',
    activityEjs.includes('Before you call') && activityEjs.includes('Who has tried') &&
    activityEjs.includes('data-queue-tab="all"') && activityEjs.includes('data-queue-tab="calls"') &&
    activityEjs.includes('Everything (') && activityEjs.includes('Calls (') &&
    !activityEjs.includes('Tasks ('));
  check('template: panel record form posts to the SAME log-call route with the same fields',
    activityEjs.includes('action="/admin/activity/phone/log-call"') &&
    activityEjs.includes('name="outcome"') && activityEjs.includes('name="note"') &&
    activityEjs.includes('name="callback_at"') && activityEjs.includes('Save call') &&
    activityEjs.includes('call-log-cancel">Cancel</button>'));
  check('template: panel Cancel order posts to the existing status route with a reason + confirm',
    activityEjs.includes('action="/admin/orders/<%= o.id %>/status"') &&
    activityEjs.includes('name="cancel_reason"') &&
    activityEjs.includes("confirm('Cancel order #"));
  check('template: no reference-only options are built (no talk time, no do-not-call, no hold, no hand-over, no fraud)',
    !activityEjs.includes('Total talk') && !activityEjs.includes('Do not call before') &&
    !activityEjs.includes('Hold auto-cancel') && !activityEjs.includes('Hand over') &&
    !activityEjs.includes('Mark fraud') && !/talk[- ]?time/i.test(activityEjs) &&
    !adminSrc.includes('Total talk') && !adminSrc.includes('Mark fraud'));
  check('template: outcome select uses the "Will pay later" label',
    activityEjs.includes("['callback', 'Will pay later']"));
  check('template: old per-row <details class="call-log-details"> is gone',
    !activityEjs.includes('call-log-details'));
  const detailsEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'order-details.ejs'), 'utf8');
  check('order-details.ejs outcome option kept in sync ("Will pay later")',
    detailsEjs.includes('<option value="callback">Will pay later</option>'));
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  // Just the new card block (it ends where the complete-website section starts).
  const queueCss = css.slice(css.indexOf('.queue-cards {'), css.indexOf('/* ===== fix/complete-website'));
  // Prev/Next inside the panel (fix/call-panel-prev-next).
  check('CSS (panel nav): the switcher is a flex row in the panel header next to the close button',
    queueCss.includes('.queue-panel-nav { display: flex; gap: 6px; align-items: center; flex-shrink: 0; }') &&
    queueCss.includes('.queue-panel-prev, .queue-panel-next { padding: 4px 10px; }'));
  check('CSS (panel nav): a disabled end is visibly dimmed, never hidden (opacity only, no new colour)',
    queueCss.includes('.queue-panel-prev:disabled, .queue-panel-next:disabled { opacity: .45; cursor: not-allowed; }') &&
    (() => {
      const start = queueCss.indexOf('/* Prev/Next inside the panel');
      const slice = queueCss.slice(start, queueCss.indexOf('.queue-panel-facts {'));
      return start > -1 && !/#[0-9a-fA-F]{3,8}/.test(slice) && !/display:\s*none/.test(slice);
    })());
  check('CSS: cards use the existing admin palette only — every hex in the queue block (comments stripped) is a value the admin already uses (no reference near-black, no brand-new colour)',
    queueCss.includes('.queue-card { position: relative; background: var(--admin-card);') &&
    queueCss.includes('.queue-panel {') && queueCss.includes('background: var(--table-stripe);') &&
    (() => {
      // The one hex the queue block had on base (the amber edge) plus
      // the dark-mode values the light-mode convergence reuses — all
      // of them already defined by the dark theme (see the dark-mode
      // checks in section 12). #fff is the same white as #ffffff.
      const allowed = new Set(['#a15c00', '#22344e', '#182a45', '#24486e', '#111c2f', '#f2f2f5', '#ffffff', '#fff', '#d2d2dc', '#26354b', '#3a4d68', '#8bb4ff', '#b5ceff']);
      const stripped = queueCss.replace(/\/\*[\s\S]*?\*\//g, '');
      const found = [...stripped.matchAll(/#[0-9a-fA-F]{3,8}/g)].map((m) => m[0].toLowerCase());
      const bad = found.filter((h) => !allowed.has(h));
      return bad.length === 0;
    })() &&
    !queueCss.includes('#000') && !queueCss.includes('#0f0f18') &&
    !queueCss.includes('#14141f') && !queueCss.includes('#0a0a0a'));
  check('CSS: card lift reuses --admin-elev shadows, hover gated on (hover: hover)',
    queueCss.includes('box-shadow: var(--admin-elev-row);') &&
    queueCss.includes('@media (hover: hover)') &&
    queueCss.includes('.queue-card:hover { box-shadow: var(--admin-elev-hover); }'));
  check('CSS: waiting-long card reuses the existing amber edge (#a15c00)',
    queueCss.includes('.queue-card-waiting-long { box-shadow: inset 4px 0 0 #a15c00, var(--admin-elev-row); }'));
  check('CSS: card + arrow are in the existing admin reduced-motion block (no new block)',
    css.includes('  .queue-card,\n  .queue-expand,') && css.includes('  .queue-card:hover,\n  .queue-card-waiting-long:hover,'));
  // Side popup panel (fix/call-queue-side-panel).
  check('CSS (side panel): open panel is a fixed right-side slide-over on the existing panel surface, scrolling on its own',
    queueCss.includes('.queue-cards.is-js .queue-card-details[open] .queue-panel {') &&
    queueCss.includes('position: fixed; top: 0; right: 0; bottom: 0;') &&
    queueCss.includes('width: min(560px, 100%);') &&
    queueCss.includes('z-index: 1001;') &&
    queueCss.includes('overflow-y: auto;') &&
    queueCss.includes('border-left: 1px solid var(--border);') &&
    queueCss.includes('box-shadow: var(--admin-elev);'));
  check('CSS (side panel): backdrop reuses the mini-cart overlay dim + z-index, and its [hidden] rule hides it',
    queueCss.includes('.queue-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, .5); z-index: 1000; }') &&
    queueCss.includes('.queue-backdrop[hidden] { display: none; }') &&
    css.includes('.mini-cart-overlay { position: fixed; inset: 0; background: rgba(0, 0, 0, .5); z-index: 1000;'));
  check('CSS (side panel): effective display of a hidden backdrop is none',
    effectiveDisplay('.queue-backdrop', true) === 'none',
    'hidden=' + effectiveDisplay('.queue-backdrop', true));
  check('CSS (side panel): slide-in keyframes exist and are subtle (24px, .18s)',
    queueCss.includes('@keyframes queue-panel-in { from { transform: translateX(24px); } to { transform: translateX(0); } }'));
  check('CSS (side panel): slide-in animation is gated on (hover: hover) — touch devices get the panel instantly',
    queueCss.includes('@media (hover: hover) {\n  .queue-cards.is-js .queue-card-details[open] .queue-panel { animation: queue-panel-in .18s ease-out; }\n}'));
  check('CSS (side panel): on mobile (≤768px) the panel takes the full width',
    queueCss.slice(queueCss.indexOf('@media (max-width: 768px)'))
      .includes('.queue-cards.is-js .queue-card-details[open] .queue-panel { width: 100%; }'));
  const reducedAdmin = css.slice(css.indexOf('/* Respect reduced-motion: no hover lift or transitions in the admin */'), css.indexOf('/* =========================================================\n   MOBILE FRIENDLY'));
  check('CSS (side panel): the existing admin reduced-motion block kills the slide (panel appears instantly)',
    reducedAdmin.includes('.queue-panel { animation: none; }'));
  check('CSS (side panel): no new colour anywhere in the new rules (no hex at all — palette variables + the mini-cart dim only)',
    (() => {
      const start = queueCss.indexOf('/* Side popup panel (fix/call-queue-side-panel)');
      const end = queueCss.indexOf('.queue-panel-head {');
      const slice = queueCss.slice(start, end);
      return start > -1 && end > start && !/#[0-9a-fA-F]{3,8}/.test(slice);
    })());
  check('CSS (side panel): the fixed-position panel rule only matches under .is-js — with JS off the panel can never become fixed (inline fallback)',
    (() => {
      const re = /([^{}]+)\{([^{}]*)\}/g;
      let m; let found = 0; let gated = 0;
      while ((m = re.exec(queueCss))) {
        if (m[2].includes('position: fixed') && m[1].includes('.queue-panel')) {
          found += 1;
          if (m[1].includes('.is-js')) gated += 1;
        }
      }
      return found === 1 && gated === 1;
    })());
  check('CSS: old .call-log-details rules are gone',
    !css.includes('.call-log-details > summary'));
  // fix/call-queue-menu-hidden (live defect in PR #128): the "…" menu
  // and the Calls timeline list both rely on the `hidden` attribute,
  // but each also has an author `display: flex` rule — and an author
  // display rule beats the UA stylesheet's [hidden] { display: none },
  // so every collapsed menu stayed painted on every card even though
  // menu.hidden toggled correctly. The fix is a [hidden] rule for each
  // of them (the repo's own mini-cart pattern). These checks replay
  // the author cascade: for a given element, the winning `display` is
  // the matching rule with the highest specificity (class/attribute
  // selectors), ties broken by source order. A [hidden] rule
  // (class + attribute = 2) always beats the base rule (class = 1).
  function effectiveDisplay(selector, isHidden) {
    let best = null;
    // Strip /* … */ comments first: comment text must never glue onto
    // the next rule's selector (a "{" inside a comment would do that).
    const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m; let order = 0;
    while ((m = re.exec(cleanCss))) {
      order += 1;
      const dm = m[2].match(/display\s*:\s*([^;!]+)/);
      if (!dm) continue;
      for (const sel of m[1].split(',')) {
        const s = sel.trim();
        const isHiddenRule = s === selector + '[hidden]';
        if (s !== selector && !isHiddenRule) continue;
        if (isHiddenRule && !isHidden) continue;
        const spec = (s.match(/\.[\w-]+/g) || []).length + (s.match(/\[[^\]]+\]/g) || []).length;
        if (!best || spec > best.spec || (spec === best.spec && order > best.order)) {
          best = { spec, order, display: dm[1].trim() };
        }
      }
    }
    return best ? best.display : null;
  }
  check('CSS (menu-hidden): .queue-menu[hidden] sets display:none so a collapsed menu is not painted',
    queueCss.includes('.queue-menu[hidden] { display: none; }'));
  check('CSS (menu-hidden): effective display of a hidden "…" menu is none, of an open one is flex',
    effectiveDisplay('.queue-menu', true) === 'none' && effectiveDisplay('.queue-menu', false) === 'flex',
    'hidden=' + effectiveDisplay('.queue-menu', true) + ' open=' + effectiveDisplay('.queue-menu', false));
  check('CSS (menu-hidden): .queue-timeline-list[hidden] sets display:none so the Calls list is not painted until its tab is picked',
    queueCss.includes('.queue-timeline-list[hidden] { display: none; }'));
  check('CSS (menu-hidden): effective display of a hidden timeline list is none, of a shown one is flex',
    effectiveDisplay('.queue-timeline-list', true) === 'none' && effectiveDisplay('.queue-timeline-list', false) === 'flex',
    'hidden=' + effectiveDisplay('.queue-timeline-list', true) + ' shown=' + effectiveDisplay('.queue-timeline-list', false));
  check('stylesheet braces balanced', (css.match(/\{/g) || []).length === (css.match(/\}/g) || []).length);
  console.log(`  white on #a15c00 (Waiting long / Unpaid): ${contrast('#ffffff', '#a15c00').toFixed(2)}:1, white on #1565c0 (repeat / Call back at): ${contrast('#ffffff', '#1565c0').toFixed(2)}:1, white on #1f7a30 (Call / WhatsApp): ${contrast('#ffffff', '#1f7a30').toFixed(2)}:1`);
  check('WCAG AA: white on the amber badge is ≥ 4.5:1', contrast('#ffffff', '#a15c00') >= 4.5);
  check('WCAG AA: white on the blue badge is ≥ 4.5:1', contrast('#ffffff', '#1565c0') >= 4.5);
  check('WCAG AA: white on the green Call pill is ≥ 4.5:1', contrast('#ffffff', '#1f7a30') >= 4.5);

  // ---------- (11) panel polish (fix/call-panel-polish) ----------
  console.log('Panel polish (fix/call-panel-polish)');
  const polishCss = queueCss.slice(queueCss.indexOf('/* Professional polish'), queueCss.indexOf('/* fix/call-queue-menu-hidden: same [hidden]'));
  check('polish: shared section rule exists — same divider + spacing between every panel section',
    polishCss.includes('.queue-panel-section { margin-top: 20px; padding-top: 18px; border-top: 1px solid var(--border); }'));
  check('polish: every panel section carries the shared section class (items, before, tried, actions, record, SMS x2, cancel, timeline = 9 in the template)',
    countOf(activityEjs, 'queue-panel-section') === 9,
    'got ' + countOf(activityEjs, 'queue-panel-section'));
  check('polish: section headings share one size/weight/spacing (14px, clearly heavier than body text)',
    polishCss.includes('.queue-panel-items h4, .queue-before h4, .queue-tried h4 { margin: 0 0 10px; font-size: 14px;') &&
    polishCss.includes('.queue-record-form h4 { margin: 0 0 12px; font-size: 14px;'));
  check('polish: facts are label-above-value (dt then dd in a column cell, phone first) with roomy gaps — 2-across only where a cell has breathing room (220px min)',
    activityEjs.includes('<div><dt>Phone</dt><dd><a href="tel:<%= o.phone %>"><%= o.phone %></a></dd></div>') &&
    polishCss.includes('.queue-panel-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px 24px; margin: 16px 0 0; }') &&
    polishCss.includes('.queue-panel-facts > div { display: flex; flex-direction: column; gap: 3px; }') &&
    polishCss.includes('.queue-panel-facts dt { font-size: 11px;') &&
    polishCss.includes('.queue-panel-facts dd { margin: 0; color: var(--text); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }'));
  check('polish: facts keep the same facts in the same order (phone, email, amount, payment method, payment, order status, placed, claimed by)',
    (() => {
      const f = section(activityEjs, '<dl class="queue-panel-facts">', '</dl>');
      return ['<dt>Phone</dt>', '<dt>Email</dt>', '<dt>Amount</dt>', '<dt>Payment method</dt>', '<dt>Payment</dt>', '<dt>Order status</dt>', '<dt>Placed</dt>', '<dt>Claimed by</dt>']
        .every((dt, i, arr) => f.indexOf(dt) > -1 && (i === 0 || f.indexOf(dt) > f.indexOf(arr[i - 1])));
    })());
  check('polish: Before-you-call numbers are bigger (26px), labels beneath them, stat cards have real gaps and padding',
    polishCss.includes('.queue-before-value { font-size: 26px;') &&
    polishCss.includes('.queue-before-stats { display: flex; gap: 12px; flex-wrap: wrap; }') &&
    polishCss.includes('.queue-before-stat { background: var(--admin-card); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px;'));
  check('polish: last attempt is structured — who/when, outcome, note on separate lines (no more one cramped line)',
    activityEjs.includes('<div class="queue-before-last-who">') &&
    activityEjs.includes('<div class="queue-before-last-outcome"><strong><%= o.lastOutcomeLabel || o.lastOutcome || \'\' %></strong></div>') &&
    activityEjs.includes('<div class="queue-before-last-note"><%= o.lastNote %></div>') &&
    activityEjs.includes('<div class="queue-before-last-empty">No calls yet — log the first call below.</div>') &&
    polishCss.includes('.queue-before-last-outcome { margin-top: 4px;') &&
    polishCss.includes('.queue-before-last-note { margin-top: 4px;'));
  check('polish: action row has real gaps and the Call action stays most prominent (bigger than the other buttons)',
    polishCss.includes('.queue-panel-actions { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }') &&
    polishCss.includes('.queue-panel-actions .btn-call, .queue-panel-actions .btn-wa, .queue-panel-actions .btn-primary, .queue-panel-actions .btn-secondary { padding: 8px 18px; font-size: 13px; }') &&
    polishCss.includes('.queue-panel-actions .btn-call { font-size: 14px; }'));
  check('polish: disabled Send SMS button + its note keep their current meaning and stay visually muted (no SMS restyle in the polish rules)',
    activityEjs.includes('disabled title="<%= _smsNote %>">Send SMS</button>') &&
    activityEjs.includes('SMS not configured') &&
    !polishCss.includes('.queue-sms'));
  check('polish: Record Outcome fields are each label-above-input in their own .queue-field (same fields, same route, same behaviour)',
    countOf(activityEjs, '<div class="queue-field">') === 3 &&
    polishCss.includes('.queue-record-form .queue-field { margin-bottom: 14px; }') &&
    polishCss.includes('.queue-record-form .queue-field label { display: block; margin-bottom: 6px;') &&
    polishCss.includes('.queue-record-form .queue-field select, .queue-record-form .queue-field input { width: 100%; }'));
  check('polish: timeline entries are structured — outcome on its own bold line, detail below it, date + who as a muted meta line',
    activityEjs.includes('<div class="queue-timeline-body"><strong class="queue-timeline-title">') &&
    activityEjs.includes('<span class="queue-timeline-detail">') &&
    activityEjs.includes('<span class="queue-timeline-meta">') &&
    queueCss.includes('.queue-timeline-title { display: block; color: var(--text-strong); font-size: 14px; line-height: 1.4; }') &&
    queueCss.includes('.queue-timeline-meta { display: block; margin-top: 4px; color: var(--text-muted); font-size: 12px; }') &&
    polishCss.includes('.queue-timeline-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 14px; }'));
  check('polish: cancel row is label-above-input (label, then an input + button row) with the same label text, route and confirm',
    activityEjs.includes('<span class="queue-cancel-label">Order status — now <%= o.status || \'Pending\' %>:</span>') &&
    activityEjs.includes('<div class="queue-cancel-row">') &&
    polishCss.includes('.queue-cancel-form { display: flex; flex-direction: column; align-items: stretch; gap: 10px; }') &&
    polishCss.includes('.queue-cancel-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }'));
  check('polish ("null" check): no input in the template renders the literal string "null" — the cancel-reason input has no value attribute at all',
    !/value="null"/.test(activityEjs) &&
    !activityEjs.includes('value="<%= o.cancel_reason') &&
    activityEjs.includes('name="cancel_reason" placeholder="Cancel reason (required)" required>'));
  check('polish: no new colour anywhere in the polish rules (palette variables only, no hex) and no display:none (no new [hidden] trap)',
    polishCss.length > 0 && !/#[0-9a-fA-F]{3,8}/.test(polishCss) && !/display:\s*none/.test(polishCss));
  check('polish: panel header still has Prev/Next + close, panel mechanics untouched (no-JS inline fallback, mobile full width still in the queue block)',
    activityEjs.includes('<div class="queue-panel-nav">') &&
    activityEjs.includes('class="btn-secondary queue-panel-close"') &&
    queueCss.includes('.queue-cards.is-js .queue-card-details[open] .queue-panel { width: 100%; }'));

  // ---------- (12) light-mode colours (fix/call-queue-light-colors) ----------
  console.log('Light-mode colours (fix/call-queue-light-colors)');
  const lightCss = css.slice(css.indexOf('/* Call queue light-mode colours'), css.indexOf('/* ===== fix/complete-website'));
  const lightCssNoComments = lightCss.replace(/\/\*[\s\S]*?\*\//g, '');
  check('light colours: phone tab is wrapped in one .queue-page hook (stats + search + cards + panel) and pagination carries a .queue-pagination hook only on the phone tab',
    activityEjs.includes('<div class="queue-page">') &&
    activityEjs.indexOf('<div class="queue-page">') > activityEjs.indexOf("if (tab === 'phone')") &&
    activityEjs.indexOf('<div class="queue-page">') < activityEjs.indexOf('<div class="call-stats"') &&
    activityEjs.includes('</div>\n<% } else { %>') &&
    activityEjs.includes("tab === 'phone' ? 'queue-pagination' : ''") &&
    countOf(activityEjs, '<div class="queue-page">') === 1);
  check('light colours: the new block only matches light mode — every dark-theme mention is inside :not([data-theme="dark"])',
    lightCss.length > 0 &&
    countOf(lightCss, '[data-theme="dark"]') === countOf(lightCss, ':not([data-theme="dark"])') &&
    countOf(lightCssNoComments, 'html:not([data-theme="dark"])') === 15);
  check('light colours: queue surfaces reuse the exact dark-mode values (cards #22344e, inputs #111c2f, text #f2f2f5 / #ffffff / #d2d2dc, borders #26354b / #3a4d68) with dark native controls — and the panel / pill / menu-hover get the dark stripe+hover as direct rules (see below)',
    lightCss.includes('html:not([data-theme="dark"]) .call-stats,') &&
    lightCss.includes('html:not([data-theme="dark"]) .queue-card {') &&
    lightCss.includes('--admin-card: #22344e;') &&
    lightCss.includes('--surface: #111c2f;') &&
    lightCss.includes('--text: #f2f2f5;') &&
    lightCss.includes('--text-strong: #ffffff;') &&
    lightCss.includes('--text-muted: #d2d2dc;') &&
    lightCss.includes('--border: #26354b;') &&
    lightCss.includes('--border-strong: #3a4d68;') &&
    lightCss.includes('color-scheme: dark;') &&
    lightCss.includes('html:not([data-theme="dark"]) .queue-card .queue-panel { background: #182a45; }') &&
    lightCss.includes('html:not([data-theme="dark"]) .queue-card .queue-status-pill { background: #182a45; }') &&
    lightCss.includes('html:not([data-theme="dark"]) .queue-card .queue-menu a:hover { background: #24486e; }'));
  check('light colours: the new block never redefines the shared stripe / hover / elevation variables (the dashboard-colours suite requires exactly two definitions — light + dark)',
    !lightCssNoComments.includes('--table-stripe:') && !lightCssNoComments.includes('--table-hover:') &&
    !lightCssNoComments.includes('--admin-elev:') && !lightCssNoComments.includes('--admin-elev-hover:') &&
    !lightCssNoComments.includes('--admin-elev-row:') && !lightCssNoComments.includes('--admin-elev-row-hover:'));
  check('light colours: the values above are the ones the dark theme already defines (dark admin block + dark link rules, verbatim) — panel #182a45 and menu-hover #24486e are the dark stripe / hover',
    (() => {
      const darkVars = css.slice(css.indexOf('--bg: #0b1120;'), css.indexOf('/* Soft light theme'));
      const darkLinks = css.slice(css.indexOf('/* Dark theme-specific analytics and link colors */'), css.indexOf('/* Call button: green pill'));
      return ['--admin-card: #22344e;', '--surface: #111c2f;', '--text: #f2f2f5;', '--text-strong: #ffffff;', '--text-muted: #d2d2dc;', '--border: #26354b;', '--border-strong: #3a4d68;']
        .every((v) => darkVars.includes(v)) &&
        darkVars.includes('--table-stripe: #182a45;') && darkVars.includes('--table-hover: #24486e;') &&
        darkLinks.includes('color: #8bb4ff;') && darkLinks.includes('color: #b5ceff;');
    })());
  check('light colours: the light page background is NOT touched by the new block (page stays #eef1f5, only the surfaces go dark)',
    !lightCss.includes('--admin-bg') && css.includes('--admin-bg: #eef1f5;'));
  check('light colours: no old flat light value survives in the new rules (comments stripped) — no #dde5ee cards, #e6edf4 panel, #f7f9fb inputs, blue #1a7bb9 / #146a9e primaries or pale #cfd8e3 borders',
    !lightCssNoComments.includes('#dde5ee') && !lightCssNoComments.includes('#e6edf4') &&
    !lightCssNoComments.includes('#f7f9fb') && !lightCssNoComments.includes('#1a7bb9') &&
    !lightCssNoComments.includes('#146a9e') && !lightCssNoComments.includes('#cfd8e3'));
  check('light colours: amber primaries in light mode, scoped to the queue page + queue pagination (gold bg, navy text; dark hover)',
    lightCss.includes('html:not([data-theme="dark"]) .admin-content .queue-page .btn-primary,') &&
    lightCss.includes('html:not([data-theme="dark"]) .admin-content .queue-pagination .btn-primary {') &&
    lightCss.includes('background: var(--accent);\n  color: var(--navy);') &&
    lightCss.includes('background: var(--accent-hover);\n    color: var(--navy);'));
  check('light colours: navy secondaries in light mode, scoped to the queue page + queue pagination (navy bg, white text, dark border; dark hover)',
    lightCss.includes('html:not([data-theme="dark"]) .admin-content .queue-page .btn-secondary,') &&
    lightCss.includes('html:not([data-theme="dark"]) .admin-content .queue-pagination .btn-secondary {') &&
    lightCss.includes('background: var(--navy);\n  color: #fff;\n  border-color: #3a4d68;') &&
    lightCss.includes('background: var(--navy-2);\n    color: #fff;'));
  check('light colours: links on the dark surfaces use the dark link colours — the old light blue #1a7bb9 would be 2.74:1 on a dark card',
    lightCss.includes('.queue-page a:not(.btn-primary):not(.btn-secondary):not(.btn-sm):not(.btn-call):not(.btn-wa):not(.report-tab):not(.analytics-report-link):not(.admin-tab) {') &&
    lightCss.includes('color: #8bb4ff;') &&
    lightCss.includes('color: #b5ceff;') &&
    contrast('#1a7bb9', '#22344e') < 4.5 &&
    contrast('#8bb4ff', '#22344e') >= 4.5);
  check('light colours: panel inputs resolve dark through the shared input rules (background var(--surface), border var(--border-strong)) — no per-input override',
    css.includes('.call-log-form select, .call-log-form input { padding: 5px 8px; font-size: 13px; border: 1px solid var(--border-strong); border-radius: 4px; background: var(--surface); color: var(--text); }') &&
    css.includes('background: var(--surface);\n  color: var(--text);\n  border: 1px solid var(--border-strong);'));
  check('light colours: section dividers + timeline rules still read var(--border), which the queue override sets to the dark #26354b (visible on the #182a45 panel, exactly as in dark mode)',
    queueCss.includes('.queue-panel-section { margin-top: 20px; padding-top: 18px; border-top: 1px solid var(--border); }') &&
    queueCss.includes('border-bottom: 1px solid var(--border); padding-bottom: 14px;') &&
    lightCss.includes('--border: #26354b;'));
  check('light colours: "…" menu keeps its dark card surface (background var(--admin-card)) and gets the dark hover as a direct rule (#24486e)',
    queueCss.includes('.queue-menu { position: absolute; top: 54px; right: 14px; z-index: 5; background: var(--admin-card);') &&
    queueCss.includes('.queue-menu a:hover { background: var(--table-hover);') &&
    lightCss.includes('html:not([data-theme="dark"]) .queue-card .queue-menu a:hover { background: #24486e; }'));
  check('light colours: dark mode exactly unchanged — dark primary / secondary rules still verbatim (gold primary, navy secondary)',
    css.includes('[data-theme="dark"] .admin-content .btn-primary,\n[data-theme="dark"] .admin-login-box .btn-primary {\n  background: var(--accent);\n  color: var(--navy);\n}') &&
    css.includes('[data-theme="dark"] .admin-content .btn-primary:hover,\n  [data-theme="dark"] .admin-login-box .btn-primary:hover {\n    background: var(--accent-hover);') &&
    css.includes('[data-theme="dark"] .admin-content .btn-secondary {\n  background: var(--navy);\n  color: #fff;\n  border-color: var(--border-strong);\n}') &&
    css.includes('[data-theme="dark"] .admin-content .btn-secondary:hover {\n    background: var(--navy-2);\n    color: #fff;\n  }'));
  check('light colours: shared light variables untouched — the rest of the admin still gets #dde5ee cards, #e6edf4 stripes, #eef1f5 page',
    css.includes('--admin-card: #dde5ee;') &&
    css.includes('--table-stripe: #e6edf4;') &&
    css.includes('--admin-bg: #eef1f5;'));
  check('light colours: shared light button rules untouched outside the queue (blue primary, off-white secondary)',
    css.includes('.admin-content .btn-primary,\n.admin-login-box .btn-primary {\n  background: var(--admin-blue);') &&
    css.includes('.admin-content .btn-secondary {\n  background: var(--surface);'));
  check('light colours: badges, Call green, top bar and active tab untouched — the new block restyles none of them',
    !lightCssNoComments.includes('status-badge') && !lightCssNoComments.includes('admin-topbar') &&
    !lightCssNoComments.includes(':disabled') &&
    countOf(lightCssNoComments, '.btn-call') === countOf(lightCssNoComments, ':not(.btn-call)') &&
    countOf(lightCssNoComments, '.btn-wa') === countOf(lightCssNoComments, ':not(.btn-wa)') &&
    countOf(lightCssNoComments, '.admin-tab') === countOf(lightCssNoComments, ':not(.admin-tab)') &&
    css.includes('--admin-topbar: #0f4c5c;') &&
    css.includes('.status-pending { background: #a15c00; }') &&
    css.includes('.btn-wa { background: var(--success);'));
  console.log(`  card #22344e vs page #eef1f5: ${contrast('#22344e', '#eef1f5').toFixed(2)}:1, panel #182a45 vs page: ${contrast('#182a45', '#eef1f5').toFixed(2)}:1 (old card vs page was ~22 RGB steps apart)`);
  check('light colours: dark cards stand out against the light page (card vs page 11.10:1, panel vs page 12.73:1 — the old flat card was only ~22 RGB steps from the page)',
    contrast('#22344e', '#eef1f5') >= 4.5 && contrast('#182a45', '#eef1f5') >= 4.5);
  check('light colours: panel is its own middle tier, distinct from the cards (panel #182a45 ≠ card #22344e, same step as dark mode)',
    '#182a45' !== '#22344e' && lightCss.includes('html:not([data-theme="dark"]) .queue-card .queue-panel { background: #182a45; }') && lightCss.includes('--admin-card: #22344e;'));
  console.log(`  white on card #22344e: ${contrast('#ffffff', '#22344e').toFixed(2)}:1, text #f2f2f5: ${contrast('#f2f2f5', '#22344e').toFixed(2)}:1, muted #d2d2dc: ${contrast('#d2d2dc', '#22344e').toFixed(2)}:1, link #8bb4ff: ${contrast('#8bb4ff', '#22344e').toFixed(2)}:1`);
  console.log(`  white on panel #182a45: ${contrast('#ffffff', '#182a45').toFixed(2)}:1, text: ${contrast('#f2f2f5', '#182a45').toFixed(2)}:1, muted: ${contrast('#d2d2dc', '#182a45').toFixed(2)}:1, link: ${contrast('#8bb4ff', '#182a45').toFixed(2)}:1`);
  console.log(`  input text #f2f2f5 on #111c2f: ${contrast('#f2f2f5', '#111c2f').toFixed(2)}:1, placeholder #d2d2dc raw: ${contrast('#d2d2dc', '#111c2f').toFixed(2)}:1, at opacity .8 (${blend('#d2d2dc', '#111c2f', 0.8)}): ${contrast(blend('#d2d2dc', '#111c2f', 0.8), '#111c2f').toFixed(2)}:1`);
  console.log(`  navy #1a1a2e on amber #f0a500: ${contrast('#1a1a2e', '#f0a500').toFixed(2)}:1, white on navy #1a1a2e: ${contrast('#ffffff', '#1a1a2e').toFixed(2)}:1, link hover #b5ceff on menu-hover #24486e: ${contrast('#b5ceff', '#24486e').toFixed(2)}:1`);
  check('WCAG AA (light mode, card #22344e): white strong / light text / muted text / link all ≥ 4.5:1',
    contrast('#ffffff', '#22344e') >= 4.5 && contrast('#f2f2f5', '#22344e') >= 4.5 &&
    contrast('#d2d2dc', '#22344e') >= 4.5 && contrast('#8bb4ff', '#22344e') >= 4.5);
  check('WCAG AA (light mode, panel #182a45): white strong / light text / muted text / link all ≥ 4.5:1',
    contrast('#ffffff', '#182a45') >= 4.5 && contrast('#f2f2f5', '#182a45') >= 4.5 &&
    contrast('#d2d2dc', '#182a45') >= 4.5 && contrast('#8bb4ff', '#182a45') >= 4.5);
  check('WCAG AA (light mode, panel inputs #111c2f): input text and placeholder (raw and at opacity .8) all ≥ 4.5:1',
    contrast('#f2f2f5', '#111c2f') >= 4.5 && contrast('#d2d2dc', '#111c2f') >= 4.5 &&
    contrast(blend('#d2d2dc', '#111c2f', 0.8), '#111c2f') >= 4.5);
  check('WCAG AA (light mode, buttons): navy text on amber primary and white text on navy secondary both ≥ 4.5:1',
    contrast('#1a1a2e', '#f0a500') >= 4.5 && contrast('#ffffff', '#1a1a2e') >= 4.5);
  check('WCAG AA (light mode, menu hover + outcome pill): link on menu-hover #24486e and white pill text on #182a45 both ≥ 4.5:1',
    contrast('#8bb4ff', '#24486e') >= 4.5 && contrast('#b5ceff', '#24486e') >= 4.5 &&
    contrast('#ffffff', '#182a45') >= 4.5);

  // ---------- (5) inline script, fake DOM ----------
  console.log('Inline card script + side panel (fake DOM)');
  const _si = activityEjs.indexOf("querySelectorAll('.queue-card')");
  const _sOpen = activityEjs.lastIndexOf('<script>', _si);
  const _sClose = activityEjs.indexOf('</script>', _si);
  check('inline card script is present in activity.ejs', _si > 0 && _sOpen > 0 && _sClose > _sOpen);
  if (_si > 0 && _sOpen > 0 && _sClose > _sOpen) {
    const cardJs = activityEjs.slice(_sOpen + '<script>'.length, _sClose);
    check('script never navigates (no location / href assignment)',
      !cardJs.includes('location') && !cardJs.includes('href'));
    function fakeBtn() {
      const el = { _listeners: {}, _attrs: {}, disabled: false, _focused: false, focus() { this._focused = true; }, addEventListener(ev, fn) { this._listeners[ev] = fn; }, setAttribute(k, v) { this._attrs[k] = v; }, getAttribute(k) { return this._attrs[k]; }, _click() { if (this._listeners.click) this._listeners.click(); } };
      return el;
    }
    function fakeCard() {
      // The fake details box fires its toggle listeners when .open
      // changes, like a real browser (setting .open fires toggle
      // synchronously) — that is what drives the backdrop sync and
      // the accordion in the new script. The explicit _fire('toggle')
      // calls below then just re-run the handler, harmlessly.
      const box = {
        _open: false,
        _listeners: {},
        addEventListener: function (ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
        _fire: function (ev) { (this._listeners[ev] || []).forEach((fn) => fn()); },
      };
      Object.defineProperty(box, 'open', {
        get: function () { return this._open; },
        set: function (v) {
          const changed = this._open !== !!v;
          this._open = !!v;
          if (changed) this._fire('toggle');
        },
      });
      const select = { _focused: false, focus() { this._focused = true; } };
      const menu = { hidden: true };
      const panel = { _attrs: {}, setAttribute(k, v) { this._attrs[k] = v; }, getAttribute(k) { return this._attrs[k]; } };
      const face = { _focused: false, focus() { this._focused = true; } };
      const fns = { menuBtn: fakeBtn(), outcomeBtn: fakeBtn(), cancelBtn: fakeBtn(), closeBtn: fakeBtn(), prevBtn: fakeBtn(), nextBtn: fakeBtn() };
      const tabAll = Object.assign(fakeBtn(), { _cls: { isActive: true }, classList: { toggle(cls, force) { if (cls === 'is-active') tabAll._cls.isActive = !!force; } } });
      const tabCalls = Object.assign(fakeBtn(), { _cls: { isActive: false }, classList: { toggle(cls, force) { if (cls === 'is-active') tabCalls._cls.isActive = !!force; } } });
      tabAll.getAttribute = () => 'all';
      tabCalls.getAttribute = () => 'calls';
      const listAll = { hidden: false, getAttribute: () => 'all' };
      const listCalls = { hidden: true, getAttribute: () => 'calls' };
      const card = {
        querySelector: (sel) => {
          if (sel === '.queue-card-details') return box;
          if (sel === '.queue-panel') return panel;
          if (sel === '.queue-card-face') return face;
          if (sel === '.queue-menu') return menu;
          if (sel === '.queue-menu-btn') return fns.menuBtn;
          if (sel === '.queue-outcome-btn') return fns.outcomeBtn;
          if (sel === '.call-log-cancel') return fns.cancelBtn;
          if (sel === '.queue-panel-close') return fns.closeBtn;
          if (sel === '.queue-panel-prev') return fns.prevBtn;
          if (sel === '.queue-panel-next') return fns.nextBtn;
          if (sel === '.queue-panel select[name="outcome"]') return select;
          return null;
        },
        querySelectorAll: (sel) => (sel === '.queue-tab-btn' ? [tabAll, tabCalls] : sel === '.queue-timeline-list' ? [listAll, listCalls] : []),
      };
      return { card, box, menu, menuBtn: fns.menuBtn, outcomeBtn: fns.outcomeBtn, cancelBtn: fns.cancelBtn, closeBtn: fns.closeBtn, prevBtn: fns.prevBtn, nextBtn: fns.nextBtn, select, panel, face, tabAll, tabCalls, listAll, listCalls };
    }
    const fakes = [fakeCard(), fakeCard(), fakeCard()];
    const backdropEl = {
      hidden: true,
      _listeners: {},
      addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
      _click() { (this._listeners.click || []).forEach((fn) => fn()); },
    };
    const cardsContainer = {
      _classes: [],
      classList: { add(c) { if (!cardsContainer._classes.includes(c)) cardsContainer._classes.push(c); } },
    };
    const fakeDocument = {
      _listeners: {},
      addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
      querySelector: (sel) => (sel === '.queue-cards' ? cardsContainer : sel === '.queue-backdrop' ? backdropEl : null),
      querySelectorAll: (sel) => (sel === '.queue-card' ? fakes.map(f => f.card) : []),
      _fireKey(key) { (this._listeners.keydown || []).forEach((fn) => fn({ key })); },
    };
    new Function('document', cardJs)(fakeDocument);
    check('"…" menu hidden by default on every card (page load, before any click)',
      fakes.every((f) => f.menu.hidden === true));
    check('timeline Calls list hidden by default on every card (Everything shows)',
      fakes.every((f) => f.listCalls.hidden === true && f.listAll.hidden === false));
    fakes[0].box.open = true; fakes[0].box._fire('toggle');
    check('accordion: opening one card leaves the others closed', fakes[1].box.open === false && fakes[2].box.open === false);
    fakes[1].box.open = true; fakes[1].box._fire('toggle');
    check('accordion: opening a second card closes the first', fakes[0].box.open === false && fakes[1].box.open === true);
    fakes[1].cancelBtn._click();
    check('Cancel closes its own card', fakes[1].box.open === false);
    fakes[2].box.open = true; fakes[2].box._fire('toggle');
    fakes[2].closeBtn._click();
    check('panel ✕ closes its own card', fakes[2].box.open === false);
    fakes[0].outcomeBtn._click(); fakes[0].box._fire('toggle');
    check('Outcome opens its card and focuses the record form', fakes[0].box.open === true && fakes[0].select._focused === true);
    check('Outcome opening a card closes the previously open one', fakes[1].box.open === false);
    fakes[0].menuBtn._click();
    check('"…" opens its menu (aria-expanded true)', fakes[0].menu.hidden === false && fakes[0].menuBtn.getAttribute('aria-expanded') === 'true');
    fakes[1].menuBtn._click();
    check('"…" on a second card closes the first menu', fakes[0].menu.hidden === true && fakes[1].menu.hidden === false);
    fakes[1].menuBtn._click();
    check('"…" toggles its own menu closed again', fakes[1].menu.hidden === true && fakes[1].menuBtn.getAttribute('aria-expanded') === 'false');
    fakes[0].box.open = false; fakes[0].box._fire('toggle');
    check('closing a card also closes its menu', fakes[0].menu.hidden === true);
    fakes[2].menuBtn._click();
    check('"…" opens only its own menu — the other two cards stay hidden',
      fakes[2].menu.hidden === false && fakes[0].menu.hidden === true && fakes[1].menu.hidden === true &&
      fakes[2].menuBtn.getAttribute('aria-expanded') === 'true');
    fakes[2].menuBtn._click();
    check('"…" closes its own menu again (aria-expanded back to false)',
      fakes[2].menu.hidden === true && fakes[2].menuBtn.getAttribute('aria-expanded') === 'false');
    fakes[0].box.open = true; fakes[0].box._fire('toggle');
    fakes[1].box.open = true; fakes[1].box._fire('toggle');
    check('accordion still works after menu use: opening a second card closes the first',
      fakes[0].box.open === false && fakes[1].box.open === true);
    fakes[2].tabCalls._click();
    check('timeline tab Calls shows only the Calls list', fakes[2].listAll.hidden === true && fakes[2].listCalls.hidden === false && fakes[2].tabCalls._cls.isActive === true && fakes[2].tabAll._cls.isActive === false);
    fakes[2].tabAll._click();
    check('timeline tab Everything shows only the Everything list', fakes[2].listAll.hidden === false && fakes[2].listCalls.hidden === true);
    // Side popup panel (fix/call-queue-side-panel). State on entry:
    // card 1 is open (accordion check above), the others closed.
    check('side panel: script marks the list .is-js on load', cardsContainer._classes.includes('is-js'));
    check('side panel: panels get dialog semantics (role=dialog, aria-label)',
      fakes.every((f) => f.panel.getAttribute('role') === 'dialog' && f.panel.getAttribute('aria-label') === 'Call detail'));
    fakes[0].box.open = true;
    check('side panel: arrow opens the panel — details open, backdrop shown, list still rendered behind',
      fakes[0].box.open === true && backdropEl.hidden === false && fakes.length === 3);
    fakes[1].box.open = true;
    check('side panel: opening a second card swaps the content — first closes, backdrop stays, only one open',
      fakes[0].box.open === false && fakes[1].box.open === true && backdropEl.hidden === false);
    fakes[1].closeBtn._click();
    check('side panel: ✕ closes the panel, hides the backdrop, returns focus to the card face',
      fakes[1].box.open === false && backdropEl.hidden === true && fakes[1].face._focused === true);
    fakes[2].box.open = true;
    backdropEl._click();
    check('side panel: backdrop click closes the open panel and hides the backdrop',
      fakes[2].box.open === false && backdropEl.hidden === true && fakes[2].face._focused === true);
    fakes[0].box.open = true;
    fakeDocument._fireKey('Escape');
    check('side panel: Escape closes the open panel, hides the backdrop, returns focus to the card face',
      fakes[0].box.open === false && backdropEl.hidden === true && fakes[0].face._focused === true);
    fakeDocument._fireKey('Escape');
    check('side panel: Escape with nothing open does nothing (no crash, backdrop stays hidden)',
      backdropEl.hidden === true && fakes.every((f) => f.box.open === false));
    fakeDocument._fireKey('Enter');
    check('side panel: a non-Escape key does nothing',
      backdropEl.hidden === true && fakes.every((f) => f.box.open === false));
    fakes[0].select._focused = false;
    fakes[0].outcomeBtn._click();
    check('side panel: Outcome opens the panel with the record form focused and the backdrop shown',
      fakes[0].box.open === true && fakes[0].select._focused === true && backdropEl.hidden === false);
    fakes[0].menuBtn._click();
    check('side panel (menu-hidden): "…" still opens its menu while the panel is open',
      fakes[0].menu.hidden === false && fakes[0].menuBtn.getAttribute('aria-expanded') === 'true');
    fakes[0].closeBtn._click();
    check('side panel (menu-hidden): closing the panel also closes its menu (PR #129 behaviour kept)',
      fakes[0].box.open === false && fakes[0].menu.hidden === true && backdropEl.hidden === true);
    // Prev/Next inside the panel (fix/call-panel-prev-next). State on
    // entry: all three cards closed, backdrop hidden.
    check('panel nav: every card has a Prev and a Next button in its panel header',
      fakes.every((f) => f.prevBtn && f.nextBtn));
    check('panel nav: Prev is disabled on the first card, Next on the last, both enabled in the middle (set on load)',
      fakes[0].prevBtn.disabled === true && fakes[0].nextBtn.disabled === false &&
      fakes[1].prevBtn.disabled === false && fakes[1].nextBtn.disabled === false &&
      fakes[2].prevBtn.disabled === false && fakes[2].nextBtn.disabled === true);
    check('panel nav: each card keeps its own record form (the outcome select is a different object per card)',
      fakes[0].card.querySelector('.queue-panel select[name="outcome"]') === fakes[0].select &&
      fakes[1].card.querySelector('.queue-panel select[name="outcome"]') === fakes[1].select &&
      fakes[1].card.querySelector('.queue-panel select[name="outcome"]') !== fakes[0].select);
    fakes[0].box.open = true;
    check('panel nav: opening the first card leaves Prev disabled and Next enabled',
      fakes[0].prevBtn.disabled === true && fakes[0].nextBtn.disabled === false);
    fakes[0].prevBtn._click();
    check('panel nav: Prev on the first card does nothing (guarded by the index, as well as disabled)',
      fakes[0].box.open === true && fakes[1].box.open === false && fakes[2].box.open === false && backdropEl.hidden === false);
    fakes[0].nextBtn._click();
    check('panel nav: Next swaps to the next card in rendered order — first closes, second opens, backdrop stays, one panel only',
      fakes[0].box.open === false && fakes[1].box.open === true && fakes[2].box.open === false && backdropEl.hidden === false);
    check('panel nav: after a Next swap, focus stays inside the new panel (its Next button, still enabled)',
      fakes[1].nextBtn._focused === true);
    check('panel nav: after a swap the newly shown card keeps its own record form (its select, not the previous card\'s)',
      fakes[1].card.querySelector('.queue-panel select[name="outcome"]') === fakes[1].select);
    fakes[1].nextBtn._click();
    check('panel nav: Next again reaches the last card, backdrop still in place, one panel only',
      fakes[1].box.open === false && fakes[2].box.open === true && backdropEl.hidden === false);
    check('panel nav: on the last card Next is disabled and focus falls back to the Prev button',
      fakes[2].nextBtn.disabled === true && fakes[2].prevBtn._focused === true);
    fakes[2].nextBtn._click();
    check('panel nav: Next on the last card does nothing',
      fakes[2].box.open === true && fakes[0].box.open === false && fakes[1].box.open === false && backdropEl.hidden === false);
    fakes[2].prevBtn._click();
    check('panel nav: Prev swaps back to the middle card, focus on its Prev button',
      fakes[2].box.open === false && fakes[1].box.open === true && backdropEl.hidden === false && fakes[1].prevBtn._focused === true);
    fakes[1].prevBtn._click();
    check('panel nav: Prev again reaches the first card, backdrop still in place',
      fakes[1].box.open === false && fakes[0].box.open === true && backdropEl.hidden === false);
    check('panel nav: back on the first card, Prev is disabled again and focus falls back to the Next button',
      fakes[0].prevBtn.disabled === true && fakes[0].nextBtn._focused === true);
    fakes[0].outcomeBtn._click();
    check('panel nav: after swapping back, Outcome still focuses this card\'s own record form',
      fakes[0].select._focused === true);
    fakes[0].nextBtn._click();
    backdropEl._click();
    check('panel nav: backdrop click still closes the panel after a swap, hides the backdrop, returns focus to the card face',
      fakes[1].box.open === false && backdropEl.hidden === true && fakes[1].face._focused === true);
    fakes[0].box.open = true;
    fakes[0].nextBtn._click();
    fakeDocument._fireKey('Escape');
    check('panel nav: Escape still closes the panel after a swap',
      fakes[1].box.open === false && backdropEl.hidden === true && fakes[1].face._focused === true);
  }

  // ---------- HTTP ----------
  console.log('HTTP (stubbed DB, real server)');
  if (!(await waitForServer())) {
    console.log('FAIL  server did not start');
    process.exit(1);
  }
  const doLogin = await loginAs(ADMIN_EMAIL);
  check('admin login POST redirects to dashboard', doLogin.status === 302 && String(doLogin.headers.get('location') || '').includes('/admin/dashboard'), 'got ' + doLogin.status);
  const csrf = await csrfToken();
  check('CSRF token can be read from the queue page', csrf.length > 10);

  const q1 = await get('/admin/activity');
  check('queue renders 200', q1.status === 200, 'got ' + q1.status);
  check('queue shows 8 cards, no table', countOf(q1.text, '<details class="queue-card-details">') === 8 && !has(q1.text, '<table'));
  check('side panel: one shared backdrop (hidden) renders with the queue, list still 8 cards behind it',
    countOf(q1.text, '<div class="queue-backdrop" hidden') === 1 &&
    countOf(q1.text, '<details class="queue-card-details">') === 8);
  check('panel nav: one Prev and one Next button per card (8 each), with English labels',
    countOf(q1.text, 'queue-panel-prev"') === 8 && countOf(q1.text, 'queue-panel-next"') === 8 &&
    countOf(q1.text, 'aria-label="Previous order in the queue"') === 8 &&
    countOf(q1.text, 'aria-label="Next order in the queue"') === 8 &&
    countOf(q1.text, '‹ Prev</button>') === 8 && countOf(q1.text, 'Next ›</button>') === 8);
  check('panel nav: exactly one disabled Prev and one disabled Next in the full queue',
    countOf(q1.text, 'queue-panel-prev" disabled') === 1 &&
    countOf(q1.text, 'queue-panel-next" disabled') === 1);
  check('panel nav: disabled Prev sits on the first rendered card (#3, callback first) and disabled Next on the last (#1, oldest)',
    has(cardSection(q1.text, 3), 'queue-panel-prev" disabled') &&
    !has(cardSection(q1.text, 3), 'queue-panel-next" disabled') &&
    has(cardSection(q1.text, 1), 'queue-panel-next" disabled') &&
    !has(cardSection(q1.text, 1), 'queue-panel-prev" disabled'));
  check('panel nav: each panel\'s record form still carries its own order id (no mix-up between cards)',
    has(cardSection(q1.text, 1), 'name="order_id" value="1"') &&
    has(cardSection(q1.text, 2), 'name="order_id" value="2"') && !has(cardSection(q1.text, 2), 'name="order_id" value="1"') &&
    has(cardSection(q1.text, 3), 'name="order_id" value="3"') && !has(cardSection(q1.text, 3), 'name="order_id" value="2"'));
  const idxCard = (id) => q1.text.indexOf('<strong>#' + id + '</strong>');
  check('callback-first kept: #3 (future callback) before the newest #7',
    idxCard(3) > -1 && idxCard(3) < idxCard(7));
  check('default order is newest first after the callback row (#7 before #2 before #1)',
    idxCard(7) < idxCard(2) && idxCard(2) < idxCard(1) && idxCard(5) < idxCard(1));
  check('status badge "Pending" on all 8 cards', countOf(q1.text, '<span class="status-badge status-pending">Pending</span>') === 8);
  check('"Unpaid" badge only on the 7 unpaid orders (not on Paid #3)',
    countOf(q1.text, '<span class="status-badge status-pending">Unpaid</span>') === 7);
  check('"repeat" badge only where the same phone has >1 order (#3 and #8)',
    countOf(q1.text, '<span class="status-badge status-confirmed">repeat</span>') === 2);
  check('"Waiting long" badge on exactly the two >48h cards (#1, #5)',
    countOf(q1.text, '⏱ Waiting long') === 2);
  check('"Call back at" badge only on #3', countOf(q1.text, '↩ Call back at') === 1);
  check('second line: amount + method + placed-ago ("৳1,500 · Cash on Delivery · placed 3 d ago")',
    has(q1.text, '৳1,500 · Cash on Delivery · placed 3 d ago') &&
    has(q1.text, '৳2,500 · bKash · placed 5 h ago') &&
    has(q1.text, '৳300 · Cash on Delivery · placed 30 mins ago'));
  check('phone line: phone + claim + waiting ("Claimed by MD Jahid Hasan (you)" on #1)',
    has(q1.text, 'tel:01810000001">01810000001</a> · Claimed by MD Jahid Hasan (you)') &&
    has(q1.text, 'Claimed by Staff Member') &&
    has(q1.text, '<span class="call-waiting">3 days</span> waiting'));
  check('last-call line: "2 attempts by MD Jahid Hasan · Last: No answer · 1 d ago"',
    has(q1.text, '2 attempts by MD Jahid Hasan · Last: No answer · 1 d ago'));
  check('last-call line: "1 attempt by Staff Member · Last: Busy · 1 h ago"',
    has(q1.text, '1 attempt by Staff Member · Last: Busy · 1 h ago'));
  check('last-call line: callback outcome reads "Will pay later"',
    has(q1.text, '1 attempt by MD Jahid Hasan · Last: Will pay later · 10 mins ago'));
  check('last-call line: "1 attempt by MD Jahid Hasan · Last: Other · 2 h ago" (#5)',
    has(q1.text, '1 attempt by MD Jahid Hasan · Last: Other · 2 h ago'));
  check('"No calls yet" on the 4 cards with no attempts (card line + panel text)',
    countOf(q1.text, 'No calls yet') === 8);
  check('outcome pill: "Will pay later · 1 call" / "No answer · 2 calls" / "Busy · 1 call"',
    has(q1.text, 'Will pay later · 1 call') && has(q1.text, 'No answer · 2 calls') && has(q1.text, 'Busy · 1 call'));
  check('Call button (tel:) once per card face', countOf(q1.text, '📞 Call</a>') === 8);
  check('Outcome button once per card', countOf(q1.text, '>Outcome</button>') === 8);
  check('Claim buttons: 6 unclaimed cards × (face + panel) + take-over on #9 = 13',
    countOf(q1.text, '>Claim</button>') === 13);
  check('Release buttons: 2 claimed cards × (face + panel) = 4',
    countOf(q1.text, '>Release</button>') === 4);
  check('"…" menu button once per card, View order once per card',
    countOf(q1.text, 'queue-menu-btn" aria-expanded') === 8 && countOf(q1.text, 'View order') === 8);
  check('"…" menu hidden by default on every card in the multi-card render (JS-off page load: 8 menus, all hidden)',
    (q1.text.match(/<div class="queue-menu"[^>]*hidden>/g) || []).length === 8 &&
    countOf(q1.text, '<div class="queue-menu"') === 8);
  check('timeline Calls list hidden by default on every card, Everything list shown (8 each)',
    (q1.text.match(/<ul class="queue-timeline-list" data-queue-list="calls" hidden>/g) || []).length === 8 &&
    countOf(q1.text, '<ul class="queue-timeline-list" data-queue-list="all">') === 8);
  check('WhatsApp link twice per callable card (menu + panel): 7 numbers × 2 = 14 wa.me links',
    countOf(q1.text, 'wa.me/') === 14 && countOf(q1.text, '💬 WhatsApp') === 14);
  check('no WhatsApp for the <10-digit phone (#7)', !q1.text.includes('wa.me/12345'));
  check('bulk-confirm form + 8 row checkboxes are present',
    has(q1.text, 'Mark selected confirmed') && countOf(q1.text, 'name="order_ids"') === 8);
  check('record-outcome forms present (one per card) with outcome + note + callback + Save + Cancel',
    countOf(q1.text, 'action="/admin/activity/phone/log-call"') === 8 &&
    countOf(q1.text, 'name="outcome" required') === 8 && countOf(q1.text, 'name="note"') === 8 &&
    countOf(q1.text, 'name="callback_at"') === 8 && countOf(q1.text, 'Save call') === 8 &&
    countOf(q1.text, 'call-log-cancel">Cancel</button>') === 8);
  check('per-card confirm buttons are present', countOf(q1.text, 'action="/admin/activity/phone/confirm"') === 8);
  check('disabled SMS button + note once per card',
    countOf(q1.text, 'Send SMS') === 8 && has(q1.text, 'SMS not configured — add provider keys in Settings → Messages'));
  check('no talk-time / duration / reference-only option anywhere on the queue page',
    !/total talk|talk[- ]?time|spoke \d/i.test(q1.text) &&
    !has(q1.text, 'Do not call before') && !has(q1.text, 'Hold auto-cancel') &&
    !has(q1.text, 'Hand over') && !has(q1.text, 'Mark fraud') && !has(q1.text, 'Tasks ('));
  check('stats strip + search + sort + pagination still above the cards',
    has(q1.text, 'Confirmed today') && has(q1.text, 'name="q"') && has(q1.text, 'name="sort"') &&
    has(q1.text, 'aria-label="Pagination"') && has(q1.text, 'showing 1–8 of 8'));

  // ---------- (12) light-mode colours, rendered ----------
  check('light colours: phone tab renders inside exactly one .queue-page wrapper',
    countOf(q1.text, 'class="queue-page"') === 1 &&
    q1.text.indexOf('class="queue-page"') < q1.text.indexOf('class="call-stats"') &&
    q1.text.indexOf('class="queue-page"') < q1.text.indexOf('<div class="queue-cards">'));
  check('light colours: pagination on the phone tab carries .queue-pagination (so the amber/navy pagination rules apply there)',
    has(q1.text, '<nav aria-label="Pagination" class="queue-pagination"'));
  const qaTab = await get('/admin/activity?tab=activity');
  check('light colours: the Recent Activity tab renders 200 and carries neither queue hook (queue-only scope — its pagination stays the shared light look)',
    qaTab.status === 200 && !has(qaTab.text, 'class="queue-page"') && !has(qaTab.text, 'queue-pagination') &&
    has(qaTab.text, '<nav aria-label="Pagination" class=""'), 'got ' + qaTab.status);

  // Panel contents, per card.
  function cardSection(html, id) {
    const start = html.indexOf('<strong>#' + id + '</strong>');
    if (start < 0) return '';
    const next = html.indexOf('<article', start + 1);
    return html.slice(start, next < 0 ? html.length : next);
  }
  const c1 = cardSection(q1.text, 1);
  check('#1 panel: email, method, placed date, items',
    has(c1, 'rahim@example.com') && has(c1, 'Cash on Delivery') && has(c1, 'Placed') &&
    has(c1, '2 × A.T.Z T-Shirt (M) — ৳500') && has(c1, '1 × Cap — ৳250'));
  check('#1 panel: Before you call shows Attempts 2 / Answered 0',
    has(c1, 'Before you call') &&
    has(c1, '<div class="queue-before-value">2</div><div class="queue-before-label">Attempts</div>') &&
    has(c1, '<div class="queue-before-value">0</div><div class="queue-before-label">Answered</div>'));
  check('#1 panel: Who has tried lists MD Jahid Hasan × 2',
    has(c1, 'Who has tried') && has(c1, 'MD Jahid Hasan · 2 attempts'));
  check('#1 panel: timeline Everything (3) / Calls (2), merged newest first',
    has(c1, 'Everything (3)') && has(c1, 'Calls (2)') &&
    c1.indexOf('<strong>No answer</strong>') > -1 &&
    c1.indexOf('<strong>No answer</strong>') < c1.indexOf('Customer asked for evening delivery') &&
    c1.indexOf('Customer asked for evening delivery') < c1.indexOf('Rang twice, no pickup'));
  const c3 = cardSection(q1.text, 3);
  check('#3 panel: Answered is 1 (a callback counts as answered)',
    has(c3, '<div class="queue-before-value">1</div><div class="queue-before-label">Answered</div>'));
  check('#3 panel: last attempt shows who / when / outcome / note + callback time',
    has(c3, 'Will pay later') && has(c3, 'Will pay after lunch') && has(c3, 'Call back at'));
  const c5 = cardSection(q1.text, 5);
  check('#5 panel: Answered is 1 (an "other" outcome counts as answered)',
    has(c5, '<div class="queue-before-value">1</div><div class="queue-before-label">Answered</div>'));
  const c4 = cardSection(q1.text, 4);
  check('#4 panel: no email row and no items (nothing stored, nothing invented)',
    !has(c4, '<dt>Email</dt>') && !has(c4, 'Items ('));
  check('#4 panel: empty timeline states (no calls, no history)',
    has(c4, 'No calls or status changes recorded yet.') && has(c4, 'No calls logged for this order yet.'));

  // ---------- (11) panel polish, rendered ----------
  check('polish: every panel section is divided the same way — 54 section dividers in the 8-card render (items 2 + before 8 + tried 4 + actions 8 + record 8 + SMS 8 + cancel 8 + timeline 8)',
    countOf(q1.text, 'queue-panel-section') === 54,
    'got ' + countOf(q1.text, 'queue-panel-section'));
  check('polish: facts render label-above-value in the same order (Phone, Email, Amount, Payment method, Payment, Order status, Placed)',
    has(c1, '<div><dt>Phone</dt><dd><a href="tel:01810000001">01810000001</a></dd></div>') &&
    has(c1, '<div><dt>Email</dt><dd>rahim@example.com</dd></div>') &&
    has(c1, '<div><dt>Amount</dt><dd>৳1,500</dd></div>') &&
    c1.indexOf('<dt>Phone</dt>') < c1.indexOf('<dt>Email</dt>') &&
    c1.indexOf('<dt>Email</dt>') < c1.indexOf('<dt>Amount</dt>') &&
    c1.indexOf('<dt>Amount</dt>') < c1.indexOf('<dt>Payment method</dt>') &&
    c1.indexOf('<dt>Placed</dt>') > c1.indexOf('<dt>Order status</dt>'));
  check('polish: last attempt renders structured — who/when, outcome, note on separate lines (same words as before)',
    has(c1, '<div class="queue-before-last-who">MD Jahid Hasan · 1 d ago</div>') &&
    has(c1, '<div class="queue-before-last-outcome"><strong>No answer</strong></div>') &&
    has(c3, '<div class="queue-before-last-note">Will pay after lunch</div>') &&
    has(c4, '<div class="queue-before-last-empty">No calls yet — log the first call below.</div>'));
  check('polish: Record Outcome renders as three label-above-input fields (3 per card × 8 cards), labels before their inputs',
    countOf(q1.text, '<div class="queue-field">') === 24 &&
    c1.indexOf('<label for="outcome-1">Outcome</label>') < c1.indexOf('name="outcome"') &&
    c1.indexOf('name="outcome"') < c1.indexOf('<label for="note-1">') &&
    c1.indexOf('<label for="note-1">') < c1.indexOf('name="note"') &&
    c1.indexOf('name="note"') < c1.indexOf('<label for="callback-1">') &&
    c1.indexOf('<label for="callback-1">') < c1.indexOf('name="callback_at"'));
  check('polish: timeline entries render structured — outcome on its own bold line, detail below it, date + who as a muted meta line',
    has(c1, '<strong class="queue-timeline-title">No answer</strong>') &&
    has(c1, '<span class="queue-timeline-detail">Rang twice, no pickup</span>') &&
    has(c1, '<span class="queue-timeline-meta"><small>') &&
    c1.indexOf('<strong class="queue-timeline-title">No answer</strong>') < c1.indexOf('Rang twice, no pickup') &&
    c1.indexOf('<span class="queue-timeline-meta">', c1.indexOf('Rang twice, no pickup')) > c1.indexOf('Rang twice, no pickup'));
  check('polish: cancel row renders label-above-input, one per card, with the same label text and placeholder',
    countOf(q1.text, '<div class="queue-cancel-row">') === 8 &&
    countOf(q1.text, 'Order status — now Pending:') === 8 &&
    countOf(q1.text, 'placeholder="Cancel reason (required)"') === 8);
  check('polish ("null" check): no input anywhere on the rendered queue page carries the literal value "null", and every cancel-reason input is genuinely empty (no value attribute)',
    !/value="null"/.test(q1.text) &&
    (q1.text.match(/<input[^>]*name="cancel_reason"[^>]*>/g) || []).length === 8 &&
    (q1.text.match(/<input[^>]*name="cancel_reason"[^>]*>/g) || []).every((tag) => !tag.includes('value=')));

  // ---------- (4) claim flow ----------
  const claim4 = await postForm('/admin/activity/phone/claim',
    { order_id: '4', action: 'claim', _csrf: csrf, page: '1', q: 'Rahim', sort: 'amount' });
  check('claim redirects with msg=claim-set, preserving search + sort',
    claim4.status === 302 && String(claim4.headers.get('location') || '').includes('msg=claim-set') &&
    String(claim4.headers.get('location') || '').includes('q=Rahim') &&
    String(claim4.headers.get('location') || '').includes('sort=amount'),
    'got ' + claim4.status + ' -> ' + claim4.headers.get('location'));
  check('claim stored the signed-in admin on the order',
    orders.find(o => o.id === 4).claimed_by === ADMIN_EMAIL);
  const qAfterClaim = await get('/admin/activity');
  check('after claiming, #4 shows "Claimed by MD Jahid Hasan (you)"',
    has(cardSection(qAfterClaim.text, 4), 'Claimed by MD Jahid Hasan (you)'));
  const release1 = await postForm('/admin/activity/phone/claim',
    { order_id: '1', action: 'release', _csrf: csrf });
  check('release redirects with msg=claim-released',
    release1.status === 302 && String(release1.headers.get('location') || '').includes('msg=claim-released'));
  check('release cleared the claim on the order',
    orders.find(o => o.id === 1).claimed_by === null);
  const qAfterRelease = await get('/admin/activity');
  check('after releasing, #1 no longer shows a claim (and #4 still does)',
    !has(cardSection(qAfterRelease.text, 1), 'Claimed by') &&
    has(cardSection(qAfterRelease.text, 4), 'Claimed by MD Jahid Hasan (you)'));
  const takeover9 = await postForm('/admin/activity/phone/claim',
    { order_id: '9', action: 'claim', _csrf: csrf });
  check('take-over: claiming a staff-claimed order reassigns it to the signed-in admin',
    takeover9.status === 302 && orders.find(o => o.id === 9).claimed_by === ADMIN_EMAIL);
  const qAfterTakeover = await get('/admin/activity');
  check('after take-over, #9 shows "(you)" and no longer "Staff Member"',
    has(cardSection(qAfterTakeover.text, 9), 'Claimed by MD Jahid Hasan (you)') &&
    !has(cardSection(qAfterTakeover.text, 9), 'Claimed by Staff Member'));
  const claimMissing = await postForm('/admin/activity/phone/claim',
    { order_id: '999', action: 'claim', _csrf: csrf });
  check('claim for a missing order redirects with err=not-found',
    claimMissing.status === 302 && String(claimMissing.headers.get('location') || '').includes('err=not-found'));

  // Staff cannot claim (orders.manage only); staff sees no manage controls.
  for (const k of Object.keys(jar)) delete jar[k];
  const staffLogin = await loginAs(STAFF_EMAIL);
  check('staff login works', staffLogin.status === 302, 'got ' + staffLogin.status);
  const staffPage = await get('/admin/activity');
  check('staff can still open the queue page', staffPage.status === 200, 'got ' + staffPage.status);
  check('staff sees cards but no Claim / Outcome / record-form controls',
    countOf(staffPage.text, '<details class="queue-card-details">') === 8 &&
    countOf(staffPage.text, 'queue-outcome-btn">') === 0 &&
    countOf(staffPage.text, '>Claim</button>') === 0 &&
    countOf(staffPage.text, 'action="/admin/activity/phone/log-call"') === 0);
  const staffCsrf = (staffPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
  const staffClaim = await postForm('/admin/activity/phone/claim',
    { order_id: '4', action: 'claim', _csrf: staffCsrf });
  check('staff claim is refused with 403', staffClaim.status === 403, 'got ' + staffClaim.status);
  check('staff claim changed nothing', orders.find(o => o.id === 4).claimed_by === ADMIN_EMAIL);

  // Back as owner: log a call from the panel + cancel from the panel.
  for (const k of Object.keys(jar)) delete jar[k];
  await loginAs(ADMIN_EMAIL);
  const csrf2 = await csrfToken();
  const log4 = await postForm('/admin/activity/phone/log-call',
    { order_id: '4', outcome: 'no_answer', note: 'No pickup', callback_at: '', _csrf: csrf2 });
  check('log-call from the panel redirects with msg=call-logged',
    log4.status === 302 && String(log4.headers.get('location') || '').includes('msg=call-logged'));
  const qAfterLog = await get('/admin/activity');
  check('after logging, #4 shows "1 attempt by MD Jahid Hasan · Last: No answer · just now"',
    has(cardSection(qAfterLog.text, 4), '1 attempt by MD Jahid Hasan · Last: No answer · just now'));
  const cancelNoReason = await postForm('/admin/orders/4/status',
    { status: 'Cancelled', cancel_reason: '', _csrf: csrf2 });
  check('panel cancel without a reason is refused (existing route rule)',
    cancelNoReason.status === 302 && String(cancelNoReason.headers.get('location') || '').includes('err=cancel-reason'));
  const cancel4 = await postForm('/admin/orders/4/status',
    { status: 'Cancelled', cancel_reason: 'Customer asked to cancel', _csrf: csrf2 });
  check('panel cancel with a reason redirects to the order page (existing route)',
    cancel4.status === 302 && String(cancel4.headers.get('location') || '').includes('/admin/orders/4'),
    'got ' + cancel4.headers.get('location'));
  check('cancelled order #4 left the queue',
    !(await get('/admin/activity')).text.includes('<strong>#4</strong>'));

  // (6) search / sort / pagination / bulk still work. (Note: #4 was
  // cancelled above, so search here uses Sakib — #3 and #8, untouched.)
  const qs = await get('/admin/activity?tab=phone&q=Sakib');
  check('search by name still works on cards (2 Sakib rows)',
    has(qs.text, 'showing 1–2 of 2') && has(qs.text, '<strong>#3</strong>') && has(qs.text, '<strong>#8</strong>') && !has(qs.text, '<strong>#2</strong>'));
  const qa = await get('/admin/activity?tab=phone&sort=amount');
  check('sort=amount still works on cards (#3 callback first, then #2 at 2500 before #1 at 1500)',
    qa.text.indexOf('<strong>#3</strong>') < qa.text.indexOf('<strong>#2</strong>') &&
    qa.text.indexOf('<strong>#2</strong>') < qa.text.indexOf('<strong>#1</strong>'));
  check('panel nav: search-filtered order respected — Sakib search has 2 cards, disabled Prev on #3 (first) and disabled Next on #8 (last)',
    countOf(qs.text, 'queue-panel-prev" disabled') === 1 &&
    countOf(qs.text, 'queue-panel-next" disabled') === 1 &&
    has(cardSection(qs.text, 3), 'queue-panel-prev" disabled') &&
    has(cardSection(qs.text, 8), 'queue-panel-next" disabled'));
  check('panel nav: sort=amount order respected — disabled Prev on #3 (callback first) and disabled Next on #7 (last, lowest amount)',
    countOf(qa.text, 'queue-panel-prev" disabled') === 1 &&
    countOf(qa.text, 'queue-panel-next" disabled') === 1 &&
    has(cardSection(qa.text, 3), 'queue-panel-prev" disabled') &&
    has(cardSection(qa.text, 7), 'queue-panel-next" disabled'));
  const bulkNone = await postForm('/admin/activity/phone/bulk-confirm', { _csrf: csrf2 });
  check('bulk confirm with nothing selected still redirects with err=no-orders',
    bulkNone.status === 302 && String(bulkNone.headers.get('location') || '').includes('err=no-orders'));

  // ---------- (8) direct EJS renders ----------
  console.log('Direct EJS render (activity.ejs)');
  const renderFile = util.promisify(ejs.renderFile);
  function activityLocals(overrides) {
    return Object.assign({
      tab: 'phone', page: 1, totalPages: 1, totalCount: 1, perPage: 20,
      phoneTotal: 1, activityTotal: 0,
      phoneRows: [{ id: 25, customer_name: 'Rahim 25', phone: '01810000025', total_amount: 100, created_at: new Date(NOW - 2 * HOUR), status: 'Pending', phone_confirmed: 0 }],
      activityRows: [], siteName: 'Goince', q: '', sort: 'newest',
      callStats: null, queueMsg: null, queueErr: null, smsNotConfigured: callLog.SMS_NOT_CONFIGURED,
      siteSettings: { logo_url: '/icons/icon-192.png' },
      adminRole: 'owner', csrfToken: 'test-csrf', assetUrl: (p) => p,
    }, overrides || {});
  }
  const minimal = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), activityLocals());
  check('direct render: minimal row (missing optional fields) renders a card, "No calls yet", no crash',
    has(minimal, 'queue-card') && has(minimal, 'No calls yet') && has(minimal, '<strong>#25</strong>') &&
    !has(minimal, 'undefined') && !has(minimal, 'NaN'));
  check('direct render: a single card has both Prev and Next disabled (first and last at once)',
    has(minimal, 'queue-panel-prev" disabled') && has(minimal, 'queue-panel-next" disabled') &&
    countOf(minimal, 'queue-panel-prev"') === 1 && countOf(minimal, 'queue-panel-next"') === 1);
  const fullRow = {
    id: 1, customer_name: 'Rahim Uddin', phone: '01810000001', email: 'rahim@example.com',
    total_amount: 1500, payment_method: 'Cash on Delivery', payment_status: 'Unpaid', status: 'Pending',
    created_at: new Date(NOW - 3 * DAY), tries: 2, answered: 0, lastOutcome: 'no_answer',
    lastOutcomeLabel: 'No answer', lastAttemptBy: 'MD Jahid Hasan', lastAgo: '1 d ago', lastNote: '',
    triedBy: [{ name: 'MD Jahid Hasan', count: 2 }],
    attempts: [{ by: 'MD Jahid Hasan', when: new Date(NOW - 1 * DAY), outcomeLabel: 'No answer', note: '', callbackAt: null }],
    timeline: [{ kind: 'call', when: new Date(NOW - 1 * DAY), title: 'No answer', detail: '', by: 'MD Jahid Hasan' }],
    items: [{ name: 'A.T.Z T-Shirt', quantity: 2, price: 500, variant: 'M' }],
    nextCallbackAt: null, waiting: '3 days', waitingLong: true, placedAgo: '3 d ago',
    isRepeat: false, isUnpaid: true, claimedBy: 'admin@goince.com',
    claimedByName: 'MD Jahid Hasan', claimedByYou: true, waLink: 'https://wa.me/8801810000001?text=x',
  };
  const full = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'),
    activityLocals({ phoneRows: [fullRow] }));
  check('direct render: full row shows claim, Before you call, items, timeline, record form',
    has(full, 'Claimed by MD Jahid Hasan (you)') && has(full, 'Before you call') &&
    has(full, '2 × A.T.Z T-Shirt (M) — ৳500') && has(full, 'Everything (1)') &&
    has(full, 'Record outcome') && has(full, 'Cancel order'));
  // Polish ("null" check): a row whose status is null — the state
  // donal's screenshot showed ("Order status — now Pending") — must
  // render "Pending" and no input anywhere in the panel may carry
  // the literal string "null". The cancel-reason input has no value
  // attribute, so it renders genuinely empty with its placeholder.
  const nullRow = Object.assign({}, fullRow, {
    id: 38, customer_name: 'Rohim', phone: '01810000038', email: '', status: null,
    payment_status: null, payment_method: null, tries: 0, answered: 0,
    lastOutcome: null, lastOutcomeLabel: null, lastAttemptBy: null, lastAgo: null,
    lastNote: null, triedBy: [], attempts: [], timeline: [], items: [],
    nextCallbackAt: null, waiting: '1 h', waitingLong: false, placedAgo: '1 h ago',
    isRepeat: false, isUnpaid: false, claimedBy: null, claimedByName: null,
    claimedByYou: false, waLink: 'https://wa.me/8801810000038?text=x',
  });
  const nullRender = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'),
    activityLocals({ phoneRows: [nullRow] }));
  const nullPanel = nullRender.slice(nullRender.indexOf('<div class="queue-panel">'), nullRender.indexOf('<div class="queue-menu"'));
  check('direct render (null check): status-null row shows "Order status — now Pending:" and no "null" anywhere in the panel',
    has(nullRender, 'Order status — now Pending:') && !nullPanel.includes('null'));
  check('direct render (null check): the rendered page has no input with value="null", and the cancel-reason input has no value attribute',
    !/value="null"/.test(nullRender) &&
    (() => {
      const m = nullRender.match(/<input[^>]*name="cancel_reason"[^>]*>/);
      return !!m && !m[0].includes('value=') && m[0].includes('placeholder="Cancel reason (required)"');
    })());

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
  process.exit(0);
})().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
