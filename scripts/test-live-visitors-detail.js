// Live visitors detail — IP, browser, device, current page, country/city,
// last seen on /admin/analytics (fix/live-visitors-detail, PR #143).
//
// (a) Guarded boot migration: ip_address + last_page on site_visits
//     (server.js add-if-missing + sql/admin_ops.sql).
// (b) The throttled touch writes the IP + last page alongside
//     last_seen_at, picks up a mid-session IP change on a later touch,
//     and never stores a query string; bots still write nothing; a DB
//     from before the migration falls back to a last_seen_at-only UPDATE.
// (c) getLiveVisitors returns one row per live session (last_seen_at
//     within 5 minutes, bots excluded via the details-row join),
//     most-recently-seen first, with a human last-seen label.
// (d) Routes: the analytics page passes liveVisitors; the same
//     10-second live endpoint returns them; the CSV export has no IP.
// (e) The EJS renders the list incl. empty state + privacy line +
//     honest "about every 10 seconds" label, escapes hostile paths,
//     and still renders with only the old locals.
// (f) No IP reaches any customer-facing surface: no customer view
//     references the list, nothing logs an IP, nothing exposes it via
//     res.locals, and the only route references are the two analytics
//     handlers.
//
// No live MySQL needed: pure-function checks + the REAL
// lib/visitor-analytics.js helpers on stubbed DBs (fake query()
// recording every call) + direct EJS renders + source checks.
//
// Run:  node scripts/test-live-visitors-detail.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const read = (p) => fs.readFileSync(p, 'utf8');
const renderFile = util.promisify(ejs.renderFile);
const va = require('../lib/visitor-analytics');
const ops = require('../lib/admin-ops');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// ---------- Fake DB (same shape as test-visitor-analytics.js) ----------
function fakeDb(handlers) {
  const calls = [];
  const db = {
    calls,
    async query(sql, params) {
      calls.push({ sql, params: params || [] });
      for (const [match, fn] of handlers) {
        const hit = typeof match === 'string' ? sql.includes(match) : match.test(sql);
        if (hit) return [await fn(sql, params || [])];
      }
      throw new Error('fakeDb: no handler for: ' + sql.slice(0, 120));
    },
  };
  return db;
}
function fakeDbDown() {
  return { calls: [], async query() { throw new Error('db down'); } };
}
function fakeDbLog() {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params: params || [] }); return [{}]; } };
}
// A DB from before the PR #143 migration: any statement mentioning
// the new columns fails, everything else succeeds.
function fakeDbOldColumns() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params: params || [] });
      if (String(sql).includes('ip_address') || String(sql).includes('last_page')) {
        throw new Error("Unknown column 'ip_address' in 'field list'");
      }
      return [{}];
    },
  };
}

const CHROME_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const CHROME_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

function fakeReq(opts) {
  const o = opts || {};
  return {
    sessionID: o.sessionID || 'sess-live-1',
    ip: o.ip,
    path: o.path || '/',
    hostname: o.host || 'goince.com',
    get(name) {
      const n = String(name).toLowerCase();
      if (n === 'user-agent') return o.ua === undefined ? CHROME_DESKTOP : o.ua;
      if (n === 'referer' || n === 'referrer') return o.referer || '';
      if (n === 'host') return o.host || 'goince.com';
      return '';
    },
  };
}

const adminBaseLocals = {
  siteName: 'Goince', siteSettings: {}, theme: 'light', csrfToken: 'test-csrf',
  adminEmail: 'admin@goince.com', adminRole: 'Owner', adminPermissions: null,
  adminNotifications: { pendingOrders: 1, phoneQueue: 2, unreadMessages: 0, pendingReviews: 0, openOrders: 2, unreadChats: 3, pendingReturns: 1, total: 7 },
  adminCurrentPath: '/admin/analytics', searchQuery: '',
};

(async () => {
  // ================= 1 — Guarded migration =================
  {
    const serverJs = read(path.join(__dirname, '..', 'server.js'));
    const adminOpsSql = read(path.join(__dirname, '..', 'sql', 'admin_ops.sql'));
    const vaJs = read(path.join(__dirname, '..', 'lib', 'visitor-analytics.js'));
    check('migration: server.js adds ip_address (VARCHAR 45) + last_page (VARCHAR 255) to site_visits, add-if-missing',
      serverJs.includes("await addCols('site_visits', [") &&
      serverJs.includes("['ip_address', 'VARCHAR(45) DEFAULT NULL']") &&
      serverJs.includes("['last_page', 'VARCHAR(255) DEFAULT NULL']") &&
      serverJs.includes("['last_seen_at', 'DATETIME DEFAULT NULL']"),
      'site_visits addCols block not found');
    check('migration: sql/admin_ops.sql documents both new columns on site_visits',
      adminOpsSql.includes('ALTER TABLE site_visits ADD COLUMN ip_address VARCHAR(45) DEFAULT NULL;') &&
      adminOpsSql.includes('ALTER TABLE site_visits ADD COLUMN last_page VARCHAR(255) DEFAULT NULL;'));
    check('migration: the daily visit INSERT is unchanged (last_seen_at only — the touch fills IP/page, so the old pinned shape holds)',
      serverJs.includes('INSERT INTO site_visits (session_key, visit_date, last_seen_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE last_seen_at = NOW()'));
    check('migration: the middleware still calls touchLastSeen on every shop GET',
      serverJs.includes('va.touchLastSeen('));
    check('docs: lib/visitor-analytics.js documents ip_address + last_page and the admin-only visibility',
      vaJs.includes('ip_address') && vaJs.includes('last_page') &&
      vaJs.includes('visible ONLY on that admin page'));
    check('docs: the details row still never carries an IP (PR #142 invariant kept — only site_visits does now)',
      vaJs.includes('INSERT IGNORE INTO site_visit_details (session_key, visit_date, first_path, device, browser, referrer_host, country_code, country_name, city)') &&
      !/INSERT IGNORE INTO site_visit_details \([^)]*\bip_address\b/i.test(vaJs));
  }

  // ================= 2 — Pure helpers: path + IP =================
  {
    check('cleanPath: a query string is stripped, the path itself is kept',
      va.cleanPath('/product/3?ref=google&x=1') === '/product/3');
    check('cleanPath: a fragment is stripped too',
      va.cleanPath('/product/3#details') === '/product/3');
    check('cleanPath: a plain path passes through untouched',
      va.cleanPath('/checkout') === '/checkout' && va.cleanPath('/') === '/');
    check('cleanPath: empty / missing path defaults to /',
      va.cleanPath('') === '/' && va.cleanPath(null) === '/' && va.cleanPath(undefined) === '/');
    check('cleanPath: an over-long path is capped at 255 chars',
      va.cleanPath('/' + 'x'.repeat(300)).length === 255);
    check('clientIp: returns req.ip, and empty string when the request has no IP (never crashes)',
      va.clientIp({ ip: '203.0.113.5' }) === '203.0.113.5' &&
      va.clientIp({}) === '' && va.clientIp(null) === '' && va.clientIp(undefined) === '');
    check('lastSeen: just now / 1 min ago / N min ago / Unknown',
      va.lastSeenLabel(new Date()) === 'just now' &&
      va.lastSeenLabel(new Date(Date.now() - 61 * 1000)) === '1 min ago' &&
      va.lastSeenLabel(new Date(Date.now() - 5 * 60 * 1000)) === '5 min ago' &&
      va.lastSeenLabel(null) === 'Unknown' && va.lastSeenLabel('garbage') === 'Unknown');
  }

  // ================= 3 — Throttled touch writes IP + page =================
  {
    const db = fakeDbLog();
    va.touchLastSeen(db, fakeReq({ sessionID: 'sess-live-touch-1', ip: '203.0.113.7', path: '/product/3' }));
    check('touch: first touch writes last_seen_at + IP + last page in one UPDATE',
      db.calls.length === 1 &&
      db.calls[0].sql.includes('UPDATE site_visits SET last_seen_at = NOW(), ip_address = ?, last_page = ?') &&
      db.calls[0].params[0] === '203.0.113.7' && db.calls[0].params[1] === '/product/3' &&
      db.calls[0].params[2] === 'sess-live-touch-1' &&
      db.calls[0].params[3] === va.dhakaDate(),
      JSON.stringify(db.calls[0] && db.calls[0].params));
    va.touchLastSeen(db, fakeReq({ sessionID: 'sess-live-touch-1', ip: '203.0.113.7', path: '/product/3' }));
    check('touch: an immediate second touch for the same session writes nothing (throttle holds)',
      db.calls.length === 1);

    // A later touch (past the 10-second throttle) picks up a changed IP
    // + a new page — the mobile-network-switch case.
    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      const dbChange = fakeDbLog();
      va.touchLastSeen(dbChange, fakeReq({ sessionID: 'sess-live-ip-change', ip: '203.0.113.1', path: '/' }));
      check('touch: first touch records the first IP (203.0.113.1) + home page',
        dbChange.calls.length === 1 && dbChange.calls[0].params[0] === '203.0.113.1' &&
        dbChange.calls[0].params[1] === '/');
      va.touchLastSeen(dbChange, fakeReq({ sessionID: 'sess-live-ip-change', ip: '203.0.113.2', path: '/product/3' }));
      check('touch: an immediate second touch (new IP, new page) is still throttled away',
        dbChange.calls.length === 1);
      fakeNow += 10 * 1000 + 1000;
      va.touchLastSeen(dbChange, fakeReq({ sessionID: 'sess-live-ip-change', ip: '203.0.113.2', path: '/product/3' }));
      check('touch: after 10 seconds the next touch picks up the new IP (203.0.113.2) + new page',
        dbChange.calls.length === 2 && dbChange.calls[1].params[0] === '203.0.113.2' &&
        dbChange.calls[1].params[1] === '/product/3' &&
        dbChange.calls[1].params[2] === 'sess-live-ip-change' &&
        dbChange.calls[1].params[3] === va.dhakaDate(fakeNow),
        JSON.stringify(dbChange.calls[1] && dbChange.calls[1].params));
    } finally { Date.now = realNow; }

    const dbQuery = fakeDbLog();
    va.touchLastSeen(dbQuery, fakeReq({ sessionID: 'sess-live-query', ip: '203.0.113.8', path: '/product/3?ref=google&x=1#details' }));
    check('touch: a query string (and fragment) is never stored — only the path',
      dbQuery.calls.length === 1 && dbQuery.calls[0].params[1] === '/product/3',
      JSON.stringify(dbQuery.calls[0] && dbQuery.calls[0].params));
    const dbBot = fakeDbLog();
    va.touchLastSeen(dbBot, fakeReq({ sessionID: 'sess-live-bot', ip: '203.0.113.9', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }));
    check('touch: a bot touch writes nothing — no IP, no page, no last_seen_at (bots never show as online)',
      dbBot.calls.length === 0);
    const dbNoIp = fakeDbLog();
    va.touchLastSeen(dbNoIp, fakeReq({ sessionID: 'sess-live-noip', path: '/checkout' }));
    check('touch: a request with no IP stores NULL for the IP (not "undefined", no crash) + the page',
      dbNoIp.calls.length === 1 && dbNoIp.calls[0].params[0] === null &&
      dbNoIp.calls[0].params[1] === '/checkout',
      JSON.stringify(dbNoIp.calls[0] && dbNoIp.calls[0].params));
    const dbLong = fakeDbLog();
    va.touchLastSeen(dbLong, fakeReq({ sessionID: 'sess-live-long', ip: '203.0.113.10', path: '/' + 'y'.repeat(300) }));
    check('touch: an over-long path is capped at 255 chars on the touch too',
      dbLong.calls.length === 1 && String(dbLong.calls[0].params[1]).length === 255);
    const dbOld = fakeDbOldColumns();
    va.touchLastSeen(dbOld, fakeReq({ sessionID: 'sess-live-old-db', ip: '203.0.113.11', path: '/' }));
    await new Promise((r) => setTimeout(r, 10));
    check('touch: on a DB from before the migration the touch falls back to a last_seen_at-only UPDATE (online-now never lost over a missing column)',
      dbOld.calls.length === 2 &&
      dbOld.calls[0].sql.includes('ip_address = ?, last_page = ?') &&
      dbOld.calls[1].sql === 'UPDATE site_visits SET last_seen_at = NOW() WHERE session_key = ? AND visit_date = ?' &&
      dbOld.calls[1].params[0] === 'sess-live-old-db',
      JSON.stringify(dbOld.calls.map((c) => c.sql)));
  }

  // ================= 4 — getLiveVisitors on stubbed rows =================
  {
    const now = Date.now();
    const stubRows = [
      { ip: '203.0.113.9', page: '/product/3', last_seen: new Date(now - 30 * 1000), device: 'Mobile', browser: 'Chrome', country_code: 'BD', country_name: 'Bangladesh', city: 'Dhaka' },
      { ip: '198.51.100.4', page: '/', last_seen: new Date(now - 2 * 60 * 1000), device: 'Desktop', browser: 'Firefox', country_code: null, country_name: null, city: null },
      { ip: null, page: null, last_seen: new Date(now - 4 * 60 * 1000), device: null, browser: null, country_code: 'US', country_name: 'United States', city: 'New York' },
    ];
    const db = fakeDb([
      ['FROM site_visits', async () => stubRows],
    ]);
    const visitors = await va.getLiveVisitors(db);
    check('live list: one row per live session, most-recently-seen first (30s, then 2 min, then 4 min)',
      visitors.length === 3 && visitors[0].ip === '203.0.113.9' &&
      visitors[1].ip === '198.51.100.4' && visitors[2].ip === '',
      JSON.stringify(visitors.map((v) => v.ip)));
    check('live list: a full row maps IP + page + Mobile/Chrome + Dhaka, Bangladesh + "just now"',
      visitors[0].page === '/product/3' && visitors[0].device === 'Mobile' &&
      visitors[0].browser === 'Chrome' && visitors[0].countryCode === 'BD' &&
      visitors[0].countryName === 'Bangladesh' && visitors[0].city === 'Dhaka' &&
      visitors[0].lastSeen === 'just now' &&
      typeof visitors[0].lastSeenAt === 'string' && visitors[0].lastSeenAt.endsWith('Z'),
      JSON.stringify(visitors[0]));
    check('live list: a row with no geo data maps to empty country/city + "2 min ago"',
      visitors[1].countryCode === '' && visitors[1].countryName === '' &&
      visitors[1].city === '' && visitors[1].lastSeen === '2 min ago',
      JSON.stringify(visitors[1]));
    check('live list: a row with NULL IP/page/device/browser falls back to "" / "/" / Desktop / Other + "4 min ago"',
      visitors[2].ip === '' && visitors[2].page === '/' && visitors[2].device === 'Desktop' &&
      visitors[2].browser === 'Other' && visitors[2].city === 'New York' &&
      visitors[2].lastSeen === '4 min ago',
      JSON.stringify(visitors[2]));
    const call = db.calls[0];
    check('live list: the query uses the 5-minute last_seen_at window (INTERVAL ? MINUTE, param 5)',
      call.sql.includes('INTERVAL ? MINUTE') && call.params[0] === 5);
    check('live list: rows are sorted most-recently-seen first in SQL (ORDER BY last_seen_at DESC)',
      /ORDER BY v\.last_seen_at DESC/.test(call.sql));
    check('live list: bots are excluded by the details-row join — INNER JOIN site_visit_details, never LEFT JOIN (bots have no details row)',
      call.sql.includes('JOIN site_visit_details') && !call.sql.includes('LEFT JOIN') &&
      call.sql.includes('d.session_key = v.session_key AND d.visit_date = v.visit_date'));
    check('live list: the query reads ip_address + last_page from site_visits and device/browser/country/city from the details row',
      call.sql.includes('v.ip_address AS ip') && call.sql.includes('v.last_page AS page') &&
      call.sql.includes('d.device AS device') && call.sql.includes('d.browser AS browser') &&
      call.sql.includes('d.country_code AS country_code') && call.sql.includes('d.city AS city'));
    const emptyDb = fakeDb([['FROM site_visits', async () => []]]);
    check('live list: no live sessions returns [] (the page shows the empty state)',
      (await va.getLiveVisitors(emptyDb)).length === 0);
    const down = fakeDbDown();
    check('live list: DB down returns [] (the page never breaks)',
      (await va.getLiveVisitors(down)).length === 0);
  }

  // ================= 5 — Routes wiring =================
  {
    const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
    check('routes: the analytics page fetches liveVisitors and passes them to the view',
      adminJs.includes('const liveVisitors = await va.getLiveVisitors(db);') &&
      adminJs.includes('liveVisitors,'));
    check('routes: the live endpoint returns the visitors list in the same JSON as onlineNow/visitorsToday',
      adminJs.includes("res.json({ onlineNow, visitorsToday, visitors, at:") &&
      adminJs.includes('const visitors = await va.getLiveVisitors(db);'));
    check('routes: getLiveVisitors is referenced only by the analytics page + live endpoint (no other route leaks the list)',
      (adminJs.match(/getLiveVisitors/g) || []).length === 2,
      `found ${(adminJs.match(/getLiveVisitors/g) || []).length}`);
    const exportStart = adminJs.indexOf("router.get('/analytics/export'");
    const exportEnd = adminJs.indexOf('router.get(', exportStart + 10);
    const exportBlock = adminJs.slice(exportStart, exportEnd === -1 ? undefined : exportEnd);
    check('routes: the CSV export is untouched by this change — no IP, no live list in the export handler',
      exportBlock.includes('getDailyVisitors') && !exportBlock.includes('ip_address') &&
      !exportBlock.includes('liveVisitors') && !exportBlock.includes('getLiveVisitors'));
    check('routes: both analytics handlers still require analytics.view (the list is admin-only)',
      (adminJs.match(/router\.get\('\/analytics(?:\/live)?', requireAdmin, requirePermission\('analytics\.view'\)/g) || []).length === 2);
  }

  // ================= 6 — Renders =================
  const analyticsLocals = {
    days: 30, from: '2026-11-06', to: '2026-12-05',
    funnel: ops.computeFunnel({ visitors: 100, viewers: 40, checkouts: 10, orders: 5 }),
    topSearches: [{ term: 'sewing machine', searches: 12 }],
    topProducts: [{ product_name: 'BINBOND Watch', units: 3, revenue: 2970 }],
    daily: [{ day: '2026-12-05', orders: 2, revenue: 1980 }],
    countingFrom: '2026-11-25',
    periodCounts: { today: 5, yesterday: 3, week: 12, month: 40, year: 120, allTime: 120, ranges: { yesterday: { from: '2026-12-04', to: '2026-12-04' } } },
    liveCount: 2,
    dailyVisitors: [
      { day: '2026-12-03', visitors: 4 },
      { day: '2026-12-04', visitors: 0 },
      { day: '2026-12-05', visitors: 12 },
    ],
    newVsReturning: { newCount: 7, returningCount: 3, total: 10 },
    topPages: [{ path: '/', visits: 8 }, { path: '/product/3', visits: 5 }],
    topDevices: [{ name: 'Mobile', visits: 7 }, { name: 'Desktop', visits: 3 }],
    topBrowsers: [{ name: 'Chrome', visits: 9 }, { name: 'Safari', visits: 1 }],
    topReferrers: [{ name: 'www.google.com', visits: 6 }, { name: '', visits: 4 }],
    topCountries: [{ code: 'BD', name: 'Bangladesh', visits: 10 }],
    topCities: [{ name: 'Dhaka', country: 'Bangladesh', visits: 8 }],
    liveVisitors: [
      { ip: '203.0.113.9', page: '/product/3', device: 'Mobile', browser: 'Chrome', countryCode: 'BD', countryName: 'Bangladesh', city: 'Dhaka', lastSeenAt: new Date().toISOString(), lastSeen: 'just now' },
      { ip: '', page: '/checkout', device: 'Desktop', browser: 'Firefox', countryCode: '', countryName: '', city: '', lastSeenAt: new Date(Date.now() - 3 * 60000).toISOString(), lastSeen: '3 min ago' },
    ],
  };
  try {
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'),
      Object.assign({}, adminBaseLocals, analyticsLocals));
    check('render: live list shows IP + browser + device + page + location + last seen for each visitor',
      html.includes('203.0.113.9') && html.includes('Chrome') && html.includes('Mobile') &&
      html.includes('/product/3') && html.includes('Dhaka, Bangladesh') && html.includes('just now') &&
      html.includes('/checkout') && html.includes('Firefox') && html.includes('3 min ago'),
      'a live-list cell is missing');
    check('render: a visitor with no IP/location shows Unknown (never a blank or made-up value)',
      html.includes('Unknown'));
    check('render: the list sits under "Online now" with the privacy line + the honest 10-second label',
      html.includes('Who is online now') &&
      html.includes('IP addresses are recorded for live monitoring and visible only to admins') &&
      html.includes('updated about every 10 seconds') &&
      html.includes('not second-by-second tracking'));
    check('render: the 10-second poll re-renders the list from the live JSON (d.visitors, no innerHTML)',
      html.includes('/admin/analytics/live') && html.includes('setInterval(tick, 10000)') &&
      html.includes('d.visitors') && html.includes('renderVisitors') &&
      !/visitorsBody\.innerHTML/.test(html) && !/\.innerHTML *= *[^=]*visitor/i.test(html));
    check('render: the stale "IP addresses are never stored" line is gone (the footer now states the admin-only rule)',
      !html.includes('visitor IP addresses are never stored') &&
      html.includes('never appear on customer-facing pages or in the CSV export'));
    check('render: the page still shows live count (2) + funnel (100 visitors, 5 orders) + top lists alongside the new section',
      html.includes('id="live-now">2<') && html.includes('100') && html.includes('sewing machine') &&
      html.includes('BINBOND Watch') && html.includes('Bangladesh'));
  } catch (e) { check('render: Analytics page (full locals + live list)', false, e.message); }
  try {
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'),
      Object.assign({}, adminBaseLocals, analyticsLocals, { liveVisitors: [] }));
    check('render: with no visitors online the empty state reads "No visitors online right now."',
      html.includes('No visitors online right now.'));
  } catch (e) { check('render: Analytics page (empty live list)', false, e.message); }
  try {
    // Back-compat: the old render (only the pre-PR #143 locals) must
    // still work — the live list just shows its empty state.
    const { liveVisitors, ...oldLocals } = analyticsLocals; // eslint-disable-line no-unused-vars
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'),
      Object.assign({}, adminBaseLocals, oldLocals));
    check('render: Analytics still renders with only the old locals (live list shows the empty state, funnel intact)',
      html.includes('No visitors online right now.') && html.includes('100') &&
      html.includes('sewing machine') && html.includes('BINBOND Watch') &&
      html.includes('counted from') && html.includes('2026-11-25'));
  } catch (e) { check('render: Analytics page (old locals only)', false, e.message); }
  try {
    // A hostile path must be escaped, never executed.
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'),
      Object.assign({}, adminBaseLocals, analyticsLocals, {
        liveVisitors: [
          { ip: '203.0.113.12', page: '/product/3<script>alert(1)</script>', device: 'Desktop', browser: 'Chrome', countryCode: '', countryName: '', city: '', lastSeenAt: new Date().toISOString(), lastSeen: 'just now' },
        ],
      }));
    check('render: a hostile page path is HTML-escaped in the live list (no raw <script> from the path)',
      html.includes('/product/3&lt;script&gt;alert(1)&lt;/script&gt;') &&
      !html.includes('/product/3<script>alert(1)'));
  } catch (e) { check('render: Analytics page (hostile path escaping)', false, e.message); }

  // ================= 7 — No IP on any customer-facing surface =================
  {
    const vaJs = read(path.join(__dirname, '..', 'lib', 'visitor-analytics.js'));
    check('privacy: lib/visitor-analytics.js never logs anything (no console call at all, so no IP can reach a log file)',
      !vaJs.includes('console.'));
    const serverJs = read(path.join(__dirname, '..', 'server.js'));
    check('privacy: server.js never exposes the list or an IP through res.locals',
      !serverJs.includes('liveVisitors') && !/res\.locals\.[a-zA-Z]*[Ii][Pp]\b/.test(serverJs) &&
      !serverJs.includes('res.locals.ip_address'));
    const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
    check('privacy: routes/admin.js mentions liveVisitors only in the analytics page render',
      (adminJs.match(/liveVisitors/g) || []).length === 2,
      `found ${(adminJs.match(/liveVisitors/g) || []).length}`);
    // Every customer-facing view: walk views/ except the admin views
    // and the admin header/footer partials, and assert none of them
    // references the live list or an IP column.
    const viewsRoot = path.join(__dirname, '..', 'views');
    const customerFiles = [];
    (function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(p); continue; }
        if (!entry.name.endsWith('.ejs')) continue;
        const rel = path.relative(viewsRoot, p).split(path.sep).join('/');
        if (rel.startsWith('admin/')) continue;
        if (rel === 'partials/admin-header.ejs' || rel === 'partials/admin-footer.ejs') continue;
        customerFiles.push(p);
      }
    })(viewsRoot);
    const leaking = customerFiles.filter((f) => {
      const src = read(f);
      return src.includes('liveVisitors') || src.includes('ip_address');
    });
    check(`privacy: no customer-facing view references the live list or an IP (${customerFiles.length} views scanned)`,
      leaking.length === 0,
      leaking.map((f) => path.relative(viewsRoot, f)).join(', '));
    check('privacy: the admin analytics view is the single surface that renders an IP (v.ip)',
      read(path.join(viewsRoot, 'admin', 'analytics.ejs')).includes('v.ip') &&
      read(path.join(viewsRoot, 'admin', 'analytics.ejs')).includes('<%= v.ip'));
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
})();
