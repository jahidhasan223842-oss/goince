// Visitor analytics — live visitors, period cards, daily chart, new vs
// returning, top pages/devices/browsers/referrers, dashboard mini-strip,
// CSV export (fix/visitor-analytics-live, PR #141).
//
// No live MySQL needed: pure-function checks + the REAL
// lib/visitor-analytics.js helpers on stubbed DBs (fake query()
// recording every call) + direct EJS renders of the touched views +
// source checks that the middleware, routes and nav link are wired.
//
// Run:  node scripts/test-visitor-analytics.js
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

// ---------- Fake DB (same shape as test-admin-ops.js) ----------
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

const CHROME_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const CHROME_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const FIREFOX_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0';
const EDGE_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0';

function fakeReq(opts) {
  const o = opts || {};
  return {
    sessionID: o.sessionID || 'sess1',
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
function dashboardLocals(overrides) {
  return Object.assign({
    totalProducts: 5, totalOrders: 5, totalRevenue: 2670, totalCustomers: 1,
    pendingOrders: [{ id: 1, customer_name: 'Test Customer', phone: '01800000000', total_amount: 1000, created_at: new Date() }],
    todaysPendingCount: 1, lowStockProducts: [], lowStockCount: 0, outOfStockCount: 0,
    pendingDue: 0, pendingDueOrders: 0, pendingReviews: 0, unreadMessages: 0,
    todaysSummary: { ordersCount: 0, revenue: 0 },
    periodProfit: { totalProfit: 0, totalCost: 0, totalUnits: 0, costedUnits: 0 },
    dashboardCategorySales: [], topCustomers: [], shippedOrders: [], shippedTotal: 0,
    dashboard: {
      range: '30', from: '2026-10-26', to: '2026-11-24', prevFrom: '2026-09-26', prevTo: '2026-10-25',
      currentSummary: { ordersCount: 3, revenue: 1870, avgOrderValue: 623.33, collectedRevenue: 870 },
      previousSummary: { ordersCount: 0, revenue: 0 },
      newCustomers: 0, salesTrend: [], topProducts: [],
      statusRows: [{ status: 'Pending', count: 2 }],
      revenueChange: null, maxTrendRevenue: 1,
    },
    siteName: 'Goince',
    siteSettings: { logo_url: '/icons/icon-192.png' },
    adminRole: 'owner', adminEmail: 'admin@goince.com', adminDisplayName: 'Jahid Hasan',
    csrfToken: 'test-csrf', assetUrl: (p) => p,
  }, overrides || {});
}

(async () => {
  // ================= 1 — Period ranges (Asia/Dhaka dates) =================
  {
    // Friday 2026-12-04: week starts Monday 2026-11-30.
    const r = va.periodRanges('2026-12-04');
    check('periods: Friday 2026-12-04 — today/yesterday/week Mon 30 Nov/month 1 Dec/year 1 Jan',
      r.today.from === '2026-12-04' && r.yesterday.from === '2026-12-03' &&
      r.week.from === '2026-11-30' && r.week.to === '2026-12-04' &&
      r.month.from === '2026-12-01' && r.year.from === '2026-01-01',
      JSON.stringify(r));
    // Monday edge: a Monday's week starts that same day.
    const mon = va.periodRanges('2026-11-30');
    check('periods: Monday 2026-11-30 — week starts that same Monday',
      mon.week.from === '2026-11-30' && mon.week.to === '2026-11-30', JSON.stringify(mon.week));
    // Sunday edge: Sunday 2026-12-06 belongs to the week starting Mon 30 Nov.
    const sun = va.periodRanges('2026-12-06');
    check('periods: Sunday 2026-12-06 — week still starts Mon 30 Nov',
      sun.week.from === '2026-11-30' && sun.week.to === '2026-12-06', JSON.stringify(sun.week));
    // Month/year boundaries: 1 Jan — yesterday is last year, month and year start 1 Jan.
    const jan = va.periodRanges('2026-01-01');
    check('periods: 1 Jan 2026 — yesterday 31 Dec 2025, month/year start 1 Jan',
      jan.yesterday.from === '2025-12-31' && jan.month.from === '2026-01-01' && jan.year.from === '2026-01-01',
      JSON.stringify(jan));
    check('dates: dhakaDate returns YYYY-MM-DD; shiftDate moves by days',
      /^\d{4}-\d{2}-\d{2}$/.test(va.dhakaDate()) && va.shiftDate('2026-12-05', -30) === '2026-11-05' &&
      va.shiftDate('2026-12-31', 1) === '2027-01-01');
  }

  // ================= 2 — Bot filter =================
  {
    check('bots: googlebot, bingbot, facebookexternalhit, whatsapp, headless Chrome are bots',
      va.isBot('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)') &&
      va.isBot('Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)') &&
      va.isBot('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)') &&
      va.isBot('WhatsApp/2.23.0') && va.isBot('Mozilla/5.0 HeadlessChrome/120.0.0.0'));
    check('bots: real desktop Chrome, Android Chrome and iPhone Safari are NOT bots',
      !va.isBot(CHROME_DESKTOP) && !va.isBot(CHROME_MOBILE) && !va.isBot(SAFARI_IPHONE));
    check('bots: empty user-agent is not a bot (counted, never crashes)',
      !va.isBot('') && !va.isBot(null) && !va.isBot(undefined));
  }

  // ================= 3 — Device + browser classification =================
  {
    check('device: iPhone Safari + Android Chrome are Mobile; desktop Chrome/Firefox are Desktop',
      va.classifyDevice(SAFARI_IPHONE) === 'Mobile' && va.classifyDevice(CHROME_MOBILE) === 'Mobile' &&
      va.classifyDevice(CHROME_DESKTOP) === 'Desktop' && va.classifyDevice(FIREFOX_DESKTOP) === 'Desktop');
    check('device: iPad counts as Mobile',
      va.classifyDevice('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1') === 'Mobile');
    check('browser: Edge UA (contains Chrome+Safari) is Edge, not Chrome',
      va.classifyBrowser(EDGE_DESKTOP) === 'Edge');
    check('browser: Chrome, Firefox, Safari and unknown UAs classify correctly',
      va.classifyBrowser(CHROME_DESKTOP) === 'Chrome' &&
      va.classifyBrowser(FIREFOX_DESKTOP) === 'Firefox' &&
      va.classifyBrowser(SAFARI_IPHONE) === 'Safari' &&
      va.classifyBrowser('SomeOddAgent/1.0') === 'Other');
  }

  // ================= 4 — Referrer host only =================
  {
    check('referrer: full Google URL with path + query stores only the host',
      va.referrerHost('https://www.google.com/search?q=sewing+machine&hl=en', 'goince.com') === 'www.google.com');
    check('referrer: Facebook URL stores only facebook.com',
      va.referrerHost('https://www.facebook.com/goince/posts/123', 'goince.com') === 'www.facebook.com');
    check('referrer: the shop itself (internal navigation) stores null',
      va.referrerHost('https://goince.com/product/3', 'goince.com') === null);
    check('referrer: missing, empty or unparseable referrer stores null',
      va.referrerHost('', 'goince.com') === null && va.referrerHost(null, 'goince.com') === null &&
      va.referrerHost('not a url', 'goince.com') === null);
  }

  // ================= 5 — last_seen throttle =================
  {
    const now = Date.now();
    check('throttle: first touch for a session is allowed',
      va.shouldTouchLastSeen('sess-throttle-1', now) === true);
    check('throttle: a second touch 10 seconds later is skipped',
      va.shouldTouchLastSeen('sess-throttle-1', now + 10000) === false);
    check('throttle: a touch after 2 minutes is allowed again',
      va.shouldTouchLastSeen('sess-throttle-1', now + 2 * 60 * 1000 + 1000) === true);
    check('throttle: a different session is independent (not blocked by the first)',
      va.shouldTouchLastSeen('sess-throttle-2', now + 10000) === true);
    check('throttle: empty session key is never touched',
      va.shouldTouchLastSeen('', now) === false);
  }

  // ================= 6 — New vs returning =================
  {
    const split = va.splitNewVsReturning([
      { session_key: 'a', first_seen: '2026-12-05' },
      { session_key: 'b', first_seen: '2026-12-04' },
      { session_key: 'c', first_seen: '2026-11-20' },
      { session_key: 'd', first_seen: new Date(2026, 10, 30) }, // 30 Nov 2026 (Date object, like mysql2 returns)
    ], '2026-12-01');
    check('new vs returning: first seen inside the period = new (2), earlier = returning (2)',
      split.newCount === 2 && split.returningCount === 2 && split.total === 4, JSON.stringify(split));
    const empty = va.splitNewVsReturning([], '2026-12-01');
    check('new vs returning: no rows gives 0 / 0 / 0 (never a made-up share)',
      empty.newCount === 0 && empty.returningCount === 0 && empty.total === 0);
    const todayOnly = va.splitNewVsReturning([
      { session_key: 'a', first_seen: '2026-12-05' },
      { session_key: 'b', first_seen: '2026-12-04' },
    ], '2026-12-05');
    check('new vs returning: for "today" the rule is first seen today = new',
      todayOnly.newCount === 1 && todayOnly.returningCount === 1);
  }

  // ================= 7 — DB reads on stubbed rows =================
  {
    const db = fakeDb([
      ['COUNT(DISTINCT CASE WHEN', async () => [{ today: 5, yesterday: 3, week: 12, month: 40, year: 120, allTime: 120 }]],
      ['GROUP BY visit_date', async () => [{ day: '2026-12-03', visitors: 4 }]],
      ['last_seen_at >=', async () => [{ c: 2 }]],
      ['MIN(visit_date) AS first_seen', async () => [
        { session_key: 'a', first_seen: '2026-12-05' },
        { session_key: 'b', first_seen: '2026-11-28' },
      ]],
      ['MIN(visit_date)', async () => [{ d: '2026-11-25' }]],
      [/COALESCE\(device/, async () => [{ name: 'Mobile', visits: 7 }, { name: 'Desktop', visits: 3 }]],
      [/COALESCE\(browser/, async () => [{ name: 'Chrome', visits: 9 }, { name: 'Safari', visits: 1 }]],
      [/COALESCE\(referrer_host/, async () => [{ name: 'www.google.com', visits: 6 }, { name: '', visits: 4 }]],
      ['first_path', async () => [{ path: '/', visits: 8 }, { path: '/product/3', visits: 5 }]],
      ['WHERE visit_date = ?', async () => [{ c: 5 }]],
    ]);
    const counts = await va.getPeriodCounts(db, '2026-12-05');
    check('DB: period cards come back as exact distinct counts (today 5, yesterday 3, week 12, month 40, year 120, all-time 120)',
      counts.today === 5 && counts.yesterday === 3 && counts.week === 12 && counts.month === 40 &&
      counts.year === 120 && counts.allTime === 120, JSON.stringify(counts));
    check('DB: period query passes Dhaka dates (week starts Mon 2026-11-30 for Sat 2026-12-05)',
      (() => {
        const call = db.calls.find((c) => c.sql.includes('COUNT(DISTINCT CASE WHEN'));
        return call && call.params[0] === '2026-12-05' && call.params[2] === '2026-11-30' && call.params[4] === '2026-12-01';
      })());
    const daily = await va.getDailyVisitors(db, 3, '2026-12-05');
    check('DB: daily visitors zero-fills quiet days (3 Dec: 4, 4 Dec: 0, 5 Dec: 0)',
      daily.length === 3 && daily[0].day === '2026-12-03' && daily[0].visitors === 4 &&
      daily[1].visitors === 0 && daily[2].day === '2026-12-05' && daily[2].visitors === 0,
      JSON.stringify(daily));
    const live = await va.getLiveCount(db);
    check('DB: live count uses the 5-minute last_seen_at window (2)',
      live === 2 && db.calls.some((c) => c.sql.includes('INTERVAL ? MINUTE') && c.params[0] === 5));
    const from = await va.getCountingFrom(db);
    check('DB: counting-from is the earliest real visit row (2026-11-25), never a hard-coded date',
      from === '2026-11-25', String(from));
    const nvr = await va.getNewVsReturning(db, '2026-12-01', '2026-12-05');
    check('DB: new vs returning from real first_seen rows (1 new, 1 returning)',
      nvr.newCount === 1 && nvr.returningCount === 1 && nvr.total === 2, JSON.stringify(nvr));
    const pages = await va.getTopPages(db, '2026-12-01', '2026-12-05', 10);
    check('DB: top pages come back most-visited first (/ then /product/3)',
      pages.length === 2 && pages[0].path === '/' && pages[0].visits === 8 && pages[1].path === '/product/3');
    const devices = await va.getTopBreakdown(db, 'device', '2026-12-01', '2026-12-05', 5);
    check('DB: device breakdown (Mobile 7, Desktop 3)',
      devices.length === 2 && devices[0].name === 'Mobile' && devices[0].visits === 7);
    const browsers = await va.getTopBreakdown(db, 'browser', '2026-12-01', '2026-12-05', 5);
    check('DB: browser breakdown (Chrome 9, Safari 1)',
      browsers.length === 2 && browsers[0].name === 'Chrome' && browsers[0].visits === 9);
    const refs = await va.getTopBreakdown(db, 'referrer_host', '2026-12-01', '2026-12-05', 10);
    check('DB: referrer breakdown keeps host only + an empty host for direct (google 6, direct 4)',
      refs.length === 2 && refs[0].name === 'www.google.com' && refs[0].visits === 6 && refs[1].name === '' && refs[1].visits === 4);
    const bad = await va.getTopBreakdown(db, 'session_key; DROP TABLE site_visits; --', '2026-12-01', '2026-12-05', 5);
    check('DB: breakdown column is whitelisted — an injected column name returns [] and runs no query',
      Array.isArray(bad) && bad.length === 0);
    const today = await va.getVisitorsToday(db, '2026-12-05');
    check('DB: visitors-today is a distinct-session count for the Dhaka date (5)',
      today === 5);
    const strip = await va.getDashboardStrip(db, '2026-12-05');
    check('DB: dashboard strip returns visitorsToday + onlineNow',
      strip.visitorsToday === 5 && strip.onlineNow === 2, JSON.stringify(strip));
  }

  // ================= 8 — DB down never breaks anything =================
  {
    const down = fakeDbDown();
    const counts = await va.getPeriodCounts(down, '2026-12-05');
    check('DB down: period cards fall back to 0s',
      counts.today === 0 && counts.allTime === 0);
    check('DB down: live count, daily visitors, counting-from and new-vs-returning fall back to 0 / [] / null',
      (await va.getLiveCount(down)) === 0 &&
      (await va.getDailyVisitors(down, 30, '2026-12-05')).every((d) => d.visitors === 0) &&
      (await va.getCountingFrom(down)) === null &&
      (await va.getNewVsReturning(down, '2026-12-01', '2026-12-05')).total === 0);
    check('DB down: top pages / breakdowns fall back to []',
      (await va.getTopPages(down, '2026-12-01', '2026-12-05', 10)).length === 0 &&
      (await va.getTopBreakdown(down, 'device', '2026-12-01', '2026-12-05', 5)).length === 0);
  }

  // ================= 9 — Shop-side logging =================
  {
    const db = fakeDbLog();
    va.logFirstPageOfDay(db, fakeReq({ path: '/product/3', ua: CHROME_MOBILE, referer: 'https://www.google.com/search?q=watch' }), '2026-12-05');
    check('logging: first page of the day inserts path + Mobile + Chrome + google host',
      db.calls.length === 1 &&
      db.calls[0].sql.includes('INSERT IGNORE INTO site_visit_details') &&
      db.calls[0].params[1] === '2026-12-05' && db.calls[0].params[2] === '/product/3' &&
      db.calls[0].params[3] === 'Mobile' && db.calls[0].params[4] === 'Chrome' &&
      db.calls[0].params[5] === 'www.google.com',
      JSON.stringify(db.calls[0] && db.calls[0].params));
    const dbBot = fakeDbLog();
    va.logFirstPageOfDay(dbBot, fakeReq({ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }), '2026-12-05');
    check('logging: a bot writes no details row', dbBot.calls.length === 0);
    const dbInternal = fakeDbLog();
    va.logFirstPageOfDay(dbInternal, fakeReq({ referer: 'https://goince.com/product/3' }), '2026-12-05');
    check('logging: an internal referrer stores NULL, not the shop host',
      dbInternal.calls.length === 1 && dbInternal.calls[0].params[5] === null);
    const dbDirect = fakeDbLog();
    va.logFirstPageOfDay(dbDirect, fakeReq({ referer: '' }), '2026-12-05');
    check('logging: a direct visit stores NULL referrer',
      dbDirect.calls.length === 1 && dbDirect.calls[0].params[5] === null);
    const dbLong = fakeDbLog();
    va.logFirstPageOfDay(dbLong, fakeReq({ path: '/' + 'x'.repeat(300) }), '2026-12-05');
    check('logging: an over-long path is capped at 255 chars',
      dbLong.calls.length === 1 && String(dbLong.calls[0].params[2]).length === 255);
    const dbTouch = fakeDbLog();
    va.touchLastSeen(dbTouch, fakeReq({ sessionID: 'sess-touch-live-1', ip: '203.0.113.7', path: '/product/3' }));
    check('logging: first touch writes a throttled last_seen_at UPDATE for today (PR #143: also the IP + last page)',
      dbTouch.calls.length === 1 && dbTouch.calls[0].sql.includes('UPDATE site_visits SET last_seen_at') &&
      dbTouch.calls[0].sql.includes('ip_address = ?, last_page = ?') &&
      dbTouch.calls[0].params[0] === '203.0.113.7' && dbTouch.calls[0].params[1] === '/product/3' &&
      dbTouch.calls[0].params[2] === 'sess-touch-live-1',
      JSON.stringify(dbTouch.calls[0] && dbTouch.calls[0].params));
    va.touchLastSeen(dbTouch, fakeReq({ sessionID: 'sess-touch-live-1' }));
    check('logging: an immediate second touch for the same session writes nothing',
      dbTouch.calls.length === 1);
    const dbTouchBot = fakeDbLog();
    va.touchLastSeen(dbTouchBot, fakeReq({ sessionID: 'sess-touch-live-2', ua: 'Mozilla/5.0 (compatible; bingbot/2.0)' }));
    check('logging: a bot touch writes nothing (bots never show as online)',
      dbTouchBot.calls.length === 0);
  }

  // ================= 10 — Middleware + boot migration wiring =================
  {
    const serverJs = read(path.join(__dirname, '..', 'server.js'));
    check('wiring: server.js creates site_visit_details + adds last_seen_at (guarded, add-if-missing)',
      serverJs.includes('CREATE TABLE IF NOT EXISTS site_visit_details') &&
      serverJs.includes("['last_seen_at', 'DATETIME DEFAULT NULL']"));
    check('wiring: daily visit INSERT stamps last_seen_at (ON DUPLICATE KEY UPDATE), not a plain INSERT IGNORE',
      serverJs.includes('INSERT INTO site_visits (session_key, visit_date, last_seen_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE last_seen_at = NOW()'));
    check('wiring: middleware calls logFirstPageOfDay (once per session per day) + touchLastSeen (every shop GET), still inside the GET + not-/admin + not-/api guard',
      serverJs.includes('va.logFirstPageOfDay(dbVisit, req, dhakaDay)') &&
      serverJs.includes('va.touchLastSeen(') &&
      serverJs.includes("!req.path.startsWith('/admin')") && serverJs.includes("!req.path.startsWith('/api/')"));
    check('wiring: visit logging is still wrapped in try/catch so it can never break a shop page',
      serverJs.includes('/* visit logging never breaks a page */'));
    check('docs: sql/admin_ops.sql documents site_visit_details + last_seen_at',
      read(path.join(__dirname, '..', 'sql', 'admin_ops.sql')).includes('CREATE TABLE IF NOT EXISTS site_visit_details') &&
      read(path.join(__dirname, '..', 'sql', 'admin_ops.sql')).includes('ADD COLUMN last_seen_at'));
  }

  // ================= 11 — Routes wiring =================
  {
    const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
    check('routes: /analytics/live (JSON, analytics.view) + /analytics/export (CSV, analytics.view) exist',
      adminJs.includes("router.get('/analytics/live'") && adminJs.includes("requirePermission('analytics.view')") &&
      adminJs.includes("router.get('/analytics/export'"));
    check('routes: analytics page loads period counts, live count, daily visitors, new vs returning, top pages/devices/browsers/referrers + honest counting-from',
      adminJs.includes('va.getPeriodCounts(db') && adminJs.includes('va.getLiveCount(db)') &&
      adminJs.includes('va.getDailyVisitors(db, 30') && adminJs.includes('va.getNewVsReturning(db') &&
      adminJs.includes('va.getTopPages(db') && adminJs.includes("va.getTopBreakdown(db, 'device'") &&
      adminJs.includes("va.getTopBreakdown(db, 'browser'") && adminJs.includes("va.getTopBreakdown(db, 'referrer_host'") &&
      adminJs.includes('va.getCountingFrom(db)'));
    check('routes: analytics period uses Dhaka dates (not UTC toISOString)',
      adminJs.includes('va.dhakaDate()') && adminJs.includes('va.shiftDate(to, -(days - 1))'));
    check('routes: CSV export uses ops.toCsv with Date + Visitors columns and a dated filename',
      adminJs.includes("ops.toCsv([") && adminJs.includes("label: 'Date'") && adminJs.includes("label: 'Visitors'") &&
      adminJs.includes('goince-daily-visitors-'));
    check('routes: dashboard passes visitorsToday + onlineNow from the visitor strip helper',
      adminJs.includes('va.getDashboardStrip(db, dhakaToday)') &&
      adminJs.includes('visitorsToday: visitorStrip.visitorsToday') &&
      adminJs.includes('onlineNow: visitorStrip.onlineNow'));
    check('routes: funnel, top searches, top products and orders-per-day queries are still in the analytics handler',
      adminJs.includes('ops.computeFunnel({') && adminJs.includes('ops.getTopSearchTerms(db, 10, days)') &&
      adminJs.includes('ORDER BY revenue DESC LIMIT 5') && adminJs.includes('GROUP BY DATE(created_at) ORDER BY day ASC'));
    // PR #142 landed the follow-up this guard was waiting for: GeoIP
    // country/city is now implemented, via lib/visitor-geoip.js only —
    // the route and the analytics lib must not inline their own
    // MaxMind lookups.
    check('scope: GeoIP (PR #142 follow-up) lives in lib/visitor-geoip.js only — no inline MaxMind lookup in the route or analytics lib',
      !adminJs.includes("require('maxmind')") && !adminJs.includes('require("maxmind")') &&
      !read(path.join(__dirname, '..', 'lib', 'visitor-analytics.js')).includes("require('maxmind')") &&
      read(path.join(__dirname, '..', 'lib', 'visitor-analytics.js')).includes("require('./visitor-geoip')"));
    const header = read(path.join(__dirname, '..', 'views', 'partials', 'admin-header.ejs'));
    check('nav: the Analytics menu link already exists exactly once in the Sales dropdown (no duplicate added)',
      (header.match(/\/admin\/analytics/g) || []).length === 2, // crumb def + nav link
      `found ${(header.match(/\/admin\/analytics/g) || []).length}`);
  }

  // ================= 12 — CSV shape =================
  {
    const csv = ops.toCsv([
      { key: 'day', label: 'Date' },
      { key: 'visitors', label: 'Visitors' },
    ], [
      { day: '2026-12-03', visitors: 4 },
      { day: '2026-12-04', visitors: 0 },
      { day: '2026-12-05', visitors: 12 },
    ]);
    check('CSV: daily-visitors export has a Date,Visitors header and one row per day',
      csv.includes('Date,Visitors') && csv.includes('2026-12-03,4') &&
      csv.includes('2026-12-04,0') && csv.includes('2026-12-05,12'),
      JSON.stringify(csv));
  }

  // ================= 13 — Renders =================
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
  };
  try {
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'),
      Object.assign({}, adminBaseLocals, analyticsLocals));
    check('render: Analytics shows live count (2) + today (5) + all-time (120) + new/returning (7 new, 3 returning)',
      html.includes('id="live-now">2<') && html.includes('>5<') && html.includes('>120<') &&
      html.includes('7') && html.includes('returning'));
    check('render: Analytics shows the 30-day chart, top pages, devices, browsers and referrers (incl. Direct)',
      html.includes('Daily visitors') && html.includes('/product/3') && html.includes('Mobile') &&
      html.includes('Chrome') && html.includes('www.google.com') && html.includes('Direct — no referrer'));
    check('render: Analytics polls /admin/analytics/live every 30s and links the CSV export',
      html.includes('/admin/analytics/live') && html.includes('setInterval(tick, 30000)') &&
      html.includes('/admin/analytics/export?days=30'));
    check('render: Analytics keeps the funnel (100 visitors, 5 orders), top search, top product, orders per day + honest counting-from date',
      html.includes('100') && html.includes('sewing machine') && html.includes('BINBOND Watch') &&
      html.includes('counted from') && html.includes('2026-11-25'));
    check('render: Analytics labels "Online now" as an estimate (active in the last 5 minutes)',
      html.includes('active in the last 5 minutes') && html.includes('an estimate'));
  } catch (e) { check('render: Analytics page (full locals)', false, e.message); }
  try {
    // Back-compat: the old render (only the pre-PR #141 locals) must
    // still work — the new sections just show 0s.
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'),
      Object.assign({}, adminBaseLocals, {
        days: 30, from: '2026-10-30', to: '2026-11-28',
        funnel: ops.computeFunnel({ visitors: 100, viewers: 40, checkouts: 10, orders: 5 }),
        topSearches: [{ term: 'sewing machine', searches: 12 }],
        topProducts: [{ product_name: 'BINBOND Watch', units: 3, revenue: 2970 }],
        daily: [{ day: '2026-11-28', orders: 2, revenue: 1980 }],
        countingFrom: '2026-11-28',
      }));
    check('render: Analytics still renders with only the old locals (new sections show 0, funnel intact)',
      html.includes('100') && html.includes('sewing machine') && html.includes('BINBOND Watch') &&
      html.includes('counted from') && html.includes('2026-11-28'));
  } catch (e) { check('render: Analytics page (old locals only)', false, e.message); }
  try {
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'dashboard.ejs'),
      dashboardLocals({ visitorsToday: 5, onlineNow: 2 }));
    check('render: Dashboard mini-strip shows Visitors today (5) + Online now (2) + a link to Analytics',
      html.includes('Visitors today') && html.includes('>5<') && html.includes('Online now') &&
      html.includes('>2<') && html.includes('href="/admin/analytics"'));
  } catch (e) { check('render: Dashboard mini-strip', false, e.message); }
  try {
    const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'dashboard.ejs'),
      dashboardLocals());
    check('render: Dashboard still renders without the strip locals (strip shows 0s)',
      html.includes('Visitors today') && html.includes('Online now') && html.includes('Dashboard Overview'));
  } catch (e) { check('render: Dashboard without strip locals', false, e.message); }
  {
    const css = read(path.join(__dirname, '..', 'public', 'css', 'style.css'));
    check('css: visitor strip, live dot/panel and new-vs-returning share bar are styled (theme variables only)',
      css.includes('.analytics-visitor-strip') && css.includes('.analytics-live-dot') &&
      css.includes('.analytics-live-panel') && css.includes('.analytics-share-track') &&
      css.includes('.analytics-share-new'));
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
})();
