// Visitor analytics (fix/visitor-analytics-live, PR #141).
//
// Real numbers only — every figure comes from rows in the shop's own
// database (site_visits + site_visit_details). There is no earlier
// visit history: counting started when the visit logger first deployed
// (PR #90), so a period before the first row honestly shows 0.
//
//   site_visits — one row per session per day (Asia/Dhaka date), written
//     by the middleware in server.js. last_seen_at is updated throttled
//     (at most once every 10 seconds per session) and drives "Online now"
//     (active in the last 5 minutes — an estimate, labelled as such).
//     The same throttled touch also writes ip_address and last_page
//     (fix/live-visitors-detail, PR #143): the IP address and the last
//     page seen, so the admin Analytics page can list who is online now
//     (IP, browser, device, current page, country/city, last seen).
//     The IP is visible ONLY on that admin page (analytics.view
//     permission) — never on a customer-facing page, never in the CSV
//     export, and never written to any log file.
//   site_visit_details — one row per session per day with the FIRST page
//     of that day, device, browser and referrer HOST only. Full URLs and
//     query strings are never stored; an internal referrer (the shop
//     itself) and a missing referrer both store NULL.
//   GeoIP (fix/visitor-geoip-country-city, PR #142): the same row also
//     carries the visitor's country (code + name) and city, looked up
//     ONCE per session per day from the local MaxMind GeoLite2-City
//     database (lib/visitor-geoip.js). Only the derived country/city
//     is stored on that row — the raw IP address is never stored there.
//     When the DB file is absent the columns are NULL ("Unknown").
//   Bots are filtered by user-agent for live + details only: a bot still
//     gets its site_visits row (the funnel's visitor count keeps its
//     long-standing meaning), but its last_seen_at is never touched, so
//     it never shows as "online", and no details row is written for it.
//     The live detail list additionally requires a details row (bots
//     have none), so a bot's first-visit last_seen_at stamp alone
//     cannot put it on the list.
//   fix/admin-fix2: the server.js visit logger now skips isBot()
//   user-agents entirely (not just the narrower isCrawler list), so
//   WhatsApp/Telegram previews, headless and uptime-checker hits no
//   longer create a site_visits row and cannot inflate the visitor
//   counts. Historical rows store no user-agent, so old bot rows
//   cannot be filtered out after the fact — counts before this fix
//   may include them; counts after it do not.
//
// Every DB helper below catches its own errors and returns a zero/empty
// result — a missing table or column (old DB, migration not run yet)
// must never break the admin page or a shop page.
'use strict';

const geoip = require('./visitor-geoip');

const LIVE_WINDOW_MINUTES = 5;
const LAST_SEEN_THROTTLE_MS = 10 * 1000;

// ---------- Dates (Asia/Dhaka) ----------
// MySQL DATE columns come back as JS Dates (midnight, local time) or
// as 'YYYY-MM-DD' strings depending on the driver — normalise both to
// a plain 'YYYY-MM-DD' string using LOCAL components (a UTC conversion
// would shift the day on a non-UTC server).
function _dayString(v) {
  if (v instanceof Date && !isNaN(v.getTime())) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(v || '').slice(0, 10);
}
function dhakaDate(d) {
  return new Date(d === undefined ? Date.now() : d).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
}
function shiftDate(iso, days) {
  const d = new Date(String(iso) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function mondayOf(iso) {
  const d = new Date(String(iso) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
// Period windows for the cards: today, yesterday, this week (Monday–
// today), this month (calendar month), this year (calendar year).
function periodRanges(refDate) {
  const today = refDate || dhakaDate();
  return {
    today: { from: today, to: today },
    yesterday: { from: shiftDate(today, -1), to: shiftDate(today, -1) },
    week: { from: mondayOf(today), to: today },
    month: { from: today.slice(0, 8) + '01', to: today },
    year: { from: today.slice(0, 5) + '01-01', to: today },
  };
}

// ---------- User-agent classification ----------
// Simple known-bot substring list — no dependency, no false positives
// on real browsers (checked: no desktop/mobile browser UA contains
// any of these). 'bot' alone catches googlebot/bingbot/yandexbot.
const BOT_SUBSTRINGS = [
  'bot', 'spider', 'crawler', 'slurp', 'facebookexternalhit', 'facebot',
  'twitterbot', 'linkedinbot', 'whatsapp', 'telegram', 'pinterest',
  'applebot', 'semrush', 'ahrefs', 'mj12bot', 'dotbot', 'petalbot',
  'bytespider', 'ccbot', 'baidu', 'yandex', 'sogou', 'exabot',
  'ia_archiver', 'headless', 'phantomjs', 'lighthouse', 'pingdom',
  'uptimerobot', 'embedly', 'quora', 'duckduckgo',
];
function isBot(userAgent) {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return false;
  return BOT_SUBSTRINGS.some((s) => ua.includes(s));
}
// Narrow crawler list for skipping session creation + visit writes
// (resource fix): known search/social crawlers never log in, never
// submit a form and usually send no cookies, so every page they
// fetch used to create a fresh MySQL session row + visit row.
// Deliberately narrower than isBot: 'headless', 'whatsapp' and
// 'telegram' are NOT here — a headless browser can be a real admin
// and WhatsApp/Telegram previews must keep working exactly as-is.
const CRAWLER_SUBSTRINGS = [
  'googlebot', 'bingbot', 'slurp', 'duckduckbot', 'baiduspider',
  'yandexbot', 'sogou', 'exabot', 'ia_archiver', 'facebookexternalhit',
  'facebot', 'twitterbot', 'linkedinbot', 'pinterest', 'applebot',
  'semrush', 'ahrefs', 'mj12bot', 'dotbot', 'petalbot', 'bytespider',
  'ccbot', 'spider', 'crawler',
];
function isCrawler(userAgent) {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return false;
  return CRAWLER_SUBSTRINGS.some((s) => ua.includes(s));
}
function classifyDevice(userAgent) {
  return /mobile|android|iphone|ipad|ipod|tablet|blackberry|iemobile|opera mini/i.test(String(userAgent || ''))
    ? 'Mobile'
    : 'Desktop';
}
// Order matters: Edge's UA contains Chrome + Safari, Chrome's contains
// Safari — so Edge first, then Firefox, then Chrome, then Safari.
function classifyBrowser(userAgent) {
  const ua = String(userAgent || '');
  if (/Edg\/|Edge\//.test(ua)) return 'Edge';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Other';
}
// Referrer HOST only — never the full URL or query string. Returns null
// for a missing/unparseable referrer and for the shop's own host
// (internal navigation is not a referrer).
function referrerHost(referrer, ownHost) {
  const ref = String(referrer || '').trim();
  if (!ref) return null;
  try {
    const host = new URL(ref).hostname.toLowerCase();
    if (!host) return null;
    if (ownHost && host === String(ownHost).toLowerCase()) return null;
    return host;
  } catch (e) { return null; }
}

// ---------- Shop-side logging (called from the server.js middleware) ----------
// In-memory throttle for last_seen_at: one UPDATE per session at most
// every 10 seconds. The map lives in this module (one server process);
// a restart just resets it, which can only cause one extra UPDATE.
const _lastSeenTouch = new Map();
function shouldTouchLastSeen(sessionKey, nowMs) {
  const key = String(sessionKey || '');
  if (!key) return false;
  const last = _lastSeenTouch.get(key) || 0;
  if (nowMs - last < LAST_SEEN_THROTTLE_MS) return false;
  _lastSeenTouch.set(key, nowMs);
  if (_lastSeenTouch.size > 5000) {
    for (const [k, t] of _lastSeenTouch) if (nowMs - t >= LAST_SEEN_THROTTLE_MS) _lastSeenTouch.delete(k);
  }
  return true;
}
function _userAgent(req) {
  if (req && typeof req.get === 'function') return String(req.get('User-Agent') || '');
  return String((req && req.headers && (req.headers['user-agent'] || '')) || '');
}
function _referrer(req) {
  if (req && typeof req.get === 'function') return String(req.get('Referer') || req.get('Referrer') || '');
  return String((req && req.headers && (req.headers.referer || req.headers.referrer || '')) || '');
}
function _host(req) {
  if (req && req.hostname) return String(req.hostname);
  if (req && typeof req.get === 'function') return String(req.get('host') || '');
  return String((req && req.headers && req.headers.host) || '');
}
// Client IP (trust proxy is on, so req.ip is the real client IP, not
// the proxy's). Used for the GeoIP lookup AND, since PR #143, stored
// on the site_visits row (ip_address) for the admin live-visitors
// list only. It is never written to a log file, never put on a
// customer-facing page, and never stored on the details row.
function _clientIp(req) {
  return String((req && req.ip) || '');
}
// Current page path ONLY — never a query string, never a full URL.
// Express req.path already excludes the query string; the split is a
// defensive backstop (a direct caller passing a full path). Capped
// at 255 chars, the column width.
function cleanPath(p) {
  const raw = String(p || '/').split('?')[0].split('#')[0].trim() || '/';
  return raw.slice(0, 255);
}
// First page of the day: one site_visit_details row per session per
// day (INSERT IGNORE — the caller only fires this once per session per
// day, the UNIQUE(session_key, visit_date) is the backstop). Fire and
// forget: a failed write is swallowed, it never breaks the shop page.
// GeoIP (PR #142): the country/city lookup happens here, once, in the
// same write — the lookup is synchronous (lazy cached reader), so the
// INSERT still fires immediately. Unknown lookups store NULL.
// Fallback: if the INSERT with the geo columns fails (e.g. a DB from
// before the PR #142 migration), retry once without them so the row
// itself is never lost over a missing column.
function logFirstPageOfDay(db, req, dhakaDay) {
  try {
    if (!db || !req || !req.sessionID) return;
    const ua = _userAgent(req);
    if (isBot(ua)) return;
    const geo = geoip.lookupIp(_clientIp(req));
    const params = [String(req.sessionID), dhakaDay, String(req.path || '/').slice(0, 255),
      classifyDevice(ua), classifyBrowser(ua), referrerHost(_referrer(req), _host(req)),
      geo.countryCode, geo.countryName, geo.city];
    db.query(
      'INSERT IGNORE INTO site_visit_details (session_key, visit_date, first_path, device, browser, referrer_host, country_code, country_name, city) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      params
    ).catch(() => {
      db.query(
        'INSERT IGNORE INTO site_visit_details (session_key, visit_date, first_path, device, browser, referrer_host) VALUES (?, ?, ?, ?, ?, ?)',
        params.slice(0, 6)
      ).catch(() => {});
    });
  } catch (e) { /* visit logging never breaks a page */ }
}
// Throttled "this session was just here" stamp. The UPDATE only finds
// a row when today's site_visits row already exists; the daily INSERT
// in server.js also sets last_seen_at, so a brand-new visitor is live
// from their very first page view.
// Live detail (fix/live-visitors-detail, PR #143): the same throttled
// touch also writes ip_address + last_page, so a mid-session IP change
// (mobile network switch) is picked up within ~10 seconds and the
// current page stays fresh. Fallback: if the UPDATE with the new
// columns fails (a DB from before the PR #143 migration), retry with
// last_seen_at only, so the "online now" stamp itself is never lost
// over a missing column.
// Race note: the daily INSERT and this UPDATE are fire-and-forget on a
// pool, so on a session's very first request of the day the UPDATE can
// land before the INSERT — then the row is created with a NULL IP/page
// and the next throttled touch (at most ~10 seconds later, while the
// visitor is still browsing) fills them in. The live list shows such a
// row as "Unknown" until then; it is never dropped.
function touchLastSeen(db, req) {
  try {
    if (!db || !req || !req.sessionID) return;
    if (isBot(_userAgent(req))) return;
    if (!shouldTouchLastSeen(String(req.sessionID), Date.now())) return;
    const ip = _clientIp(req);
    db.query(
      'UPDATE site_visits SET last_seen_at = NOW(), ip_address = ?, last_page = ? WHERE session_key = ? AND visit_date = ?',
      [ip ? ip.slice(0, 45) : null, cleanPath(req.path), String(req.sessionID), dhakaDate()]
    ).catch(() => {
      db.query(
        'UPDATE site_visits SET last_seen_at = NOW() WHERE session_key = ? AND visit_date = ?',
        [String(req.sessionID), dhakaDate()]
      ).catch(() => {});
    });
  } catch (e) { /* visit logging never breaks a page */ }
}

// ---------- Admin-side reads (all guarded: 0 / [] on any DB error) ----------
async function _one(db, sql, params) {
  try {
    const [rows] = await db.query(sql, params || []);
    return (rows && rows[0]) || {};
  } catch (e) { return {}; }
}
async function _rows(db, sql, params) {
  try {
    const [rows] = await db.query(sql, params || []);
    return rows || [];
  } catch (e) { return []; }
}
// Period cards — one scan, exact DISTINCT counts per window (a session
// visiting on two days counts once per window, never twice).
async function getPeriodCounts(db, refDate) {
  const r = periodRanges(refDate);
  const row = await _one(db,
    `SELECT
       COUNT(DISTINCT CASE WHEN visit_date = ? THEN session_key END) AS today,
       COUNT(DISTINCT CASE WHEN visit_date = ? THEN session_key END) AS yesterday,
       COUNT(DISTINCT CASE WHEN visit_date BETWEEN ? AND ? THEN session_key END) AS week,
       COUNT(DISTINCT CASE WHEN visit_date BETWEEN ? AND ? THEN session_key END) AS month,
       COUNT(DISTINCT CASE WHEN visit_date BETWEEN ? AND ? THEN session_key END) AS year,
       COUNT(DISTINCT session_key) AS allTime
     FROM site_visits`,
    [r.today.from, r.yesterday.from, r.week.from, r.week.to, r.month.from, r.month.to, r.year.from, r.year.to]);
  return {
    today: Number(row.today || 0),
    yesterday: Number(row.yesterday || 0),
    week: Number(row.week || 0),
    month: Number(row.month || 0),
    year: Number(row.year || 0),
    allTime: Number(row.allTime || 0),
    ranges: r,
  };
}
async function getVisitorsToday(db, refDate) {
  const row = await _one(db,
    'SELECT COUNT(DISTINCT session_key) AS c FROM site_visits WHERE visit_date = ?',
    [refDate || dhakaDate()]);
  return Number(row.c || 0);
}
// "Online now": distinct sessions whose last_seen_at is within the
// last 5 minutes. An estimate — labelled as such on the page.
async function getLiveCount(db) {
  const row = await _one(db,
    'SELECT COUNT(DISTINCT session_key) AS c FROM site_visits WHERE last_seen_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)',
    [LIVE_WINDOW_MINUTES]);
  return Number(row.c || 0);
}
// "Who is online now" (fix/live-visitors-detail, PR #143): one row per
// live session — IP, browser, device, current page, country/city and
// last seen, most-recently-seen first. The page shown is the LAST page
// seen (last_page, refreshed at most every 10 seconds by the throttled
// touch) — NOT second-by-second tracking, and the page says so.
// The INNER JOIN to site_visit_details is the bot filter: bots never
// get a details row (logFirstPageOfDay skips them), so a bot's
// first-visit last_seen_at stamp alone cannot put it on the list.
// Guarded: [] when the table or the new columns do not exist yet.
function lastSeenLabel(v) {
  if (!v) return 'Unknown';
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
  if (isNaN(t)) return 'Unknown';
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  if (mins <= 0) return 'just now';
  return mins === 1 ? '1 min ago' : mins + ' min ago';
}
async function getLiveVisitors(db) {
  const rows = await _rows(db,
    `SELECT v.ip_address AS ip, v.last_page AS page, v.last_seen_at AS last_seen,
       d.device AS device, d.browser AS browser,
       d.country_code AS country_code, d.country_name AS country_name, d.city AS city
     FROM site_visits v
     JOIN site_visit_details d ON d.session_key = v.session_key AND d.visit_date = v.visit_date
     WHERE v.last_seen_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)
     ORDER BY v.last_seen_at DESC`,
    [LIVE_WINDOW_MINUTES]);
  return rows.map((r) => ({
    ip: String(r.ip || ''),
    page: String(r.page || '/'),
    device: String(r.device || 'Desktop'),
    browser: String(r.browser || 'Other'),
    countryCode: String(r.country_code || ''),
    countryName: String(r.country_name || ''),
    city: String(r.city || ''),
    lastSeenAt: r.last_seen ? new Date(r.last_seen).toISOString() : null,
    lastSeen: lastSeenLabel(r.last_seen),
  }));
}
// The honest "counting from" date: the earliest real visit row. Null
// when nothing has been counted yet (the page falls back to today).
async function getCountingFrom(db) {
  const row = await _one(db, 'SELECT MIN(visit_date) AS d FROM site_visits', []);
  if (!row.d) return null;
  return _dayString(row.d);
}
// Distinct visitors per day for the last `days` days (Asia/Dhaka
// dates), zero-filled so the chart and the CSV never skip a quiet day.
async function getDailyVisitors(db, days, refDate) {
  const to = refDate || dhakaDate();
  const n = Math.max(1, Number(days || 30));
  const from = shiftDate(to, -(n - 1));
  const rows = await _rows(db,
    'SELECT visit_date AS day, COUNT(DISTINCT session_key) AS visitors FROM site_visits WHERE visit_date BETWEEN ? AND ? GROUP BY visit_date ORDER BY visit_date ASC',
    [from, to]);
  const byDay = new Map(rows.map((r) => [_dayString(r.day), Number(r.visitors || 0)]));
  const out = [];
  for (let i = 0; i < n; i++) {
    const day = shiftDate(from, i);
    out.push({ day, visitors: byDay.get(day) || 0 });
  }
  return out;
}
// New vs returning for a period: a session is NEW when its first-ever
// visit falls inside the period, RETURNING when it visited on an
// earlier date.
function splitNewVsReturning(rows, from) {
  let newCount = 0, returningCount = 0;
  for (const r of rows || []) {
    const first = _dayString(r.first_seen);
    if (!first) continue;
    if (first >= String(from)) newCount++;
    else returningCount++;
  }
  return { newCount, returningCount, total: newCount + returningCount };
}
async function getNewVsReturning(db, from, to) {
  const rows = await _rows(db,
    'SELECT session_key, MIN(visit_date) AS first_seen FROM site_visits WHERE visit_date BETWEEN ? AND ? GROUP BY session_key',
    [from, to]);
  return splitNewVsReturning(rows, from);
}
// Most-visited first pages of the day in the period (one row per
// session per day, so this counts visit-days, not raw page views).
async function getTopPages(db, from, to, limit) {
  const rows = await _rows(db,
    `SELECT first_path AS path, COUNT(*) AS visits FROM site_visit_details
     WHERE visit_date BETWEEN ? AND ? GROUP BY first_path ORDER BY visits DESC, first_path ASC LIMIT ?`,
    [from, to, Number(limit || 10)]);
  return rows.map((r) => ({ path: String(r.path || '/'), visits: Number(r.visits || 0) }));
}
// Device / browser / referrer_host breakdowns. `column` is whitelisted
// — never built from user input. Referrer rows with a NULL host are
// reported as '' (shown as "Direct — no referrer" on the page).
const BREAKDOWN_COLUMNS = { device: 'device', browser: 'browser', referrer_host: 'referrer_host' };
// Unknown-bucket merge (fix/admin-fix2): NULL, '' and a stored
// 'Unknown'/'unknown' are the SAME bucket, and names that differ
// only by case/spaces ("Dhaka" / " dhaka ") are one row. The page
// used to show two or three "Unknown" rows with split counts.
// Merging happens here (not in SQL) so it is unit-testable; the
// queries below fetch a few times the display limit so merging
// cannot push a real row off the list.
function _bucketKey(value) {
  const v = String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return (!v || v === 'unknown') ? '' : v;
}
function mergeBreakdownRows(rows, limit) {
  const byKey = new Map();
  for (const r of rows || []) {
    const key = _bucketKey(r && r.name);
    const visits = Number((r && r.visits) || 0);
    if (!byKey.has(key)) byKey.set(key, { name: key ? String(r.name).trim().replace(/\s+/g, ' ') : '', visits: 0 });
    byKey.get(key).visits += visits;
  }
  return [...byKey.values()]
    .sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name))
    .slice(0, Math.max(1, Number(limit || 10)));
}
function mergeCountryRows(rows, limit) {
  const byKey = new Map();
  for (const r of rows || []) {
    const nameKey = _bucketKey(r && r.name);
    const code = nameKey ? String((r && r.code) || '').trim().toUpperCase() : '';
    const key = nameKey || '';
    if (!byKey.has(key)) {
      byKey.set(key, { code, name: nameKey ? String(r.name).trim().replace(/\s+/g, ' ') : '', visits: 0 });
    }
    const bucket = byKey.get(key);
    if (!bucket.code && code) bucket.code = code;
    bucket.visits += Number((r && r.visits) || 0);
  }
  return [...byKey.values()]
    .sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name))
    .slice(0, Math.max(1, Number(limit || 10)));
}
function mergeCityRows(rows, limit) {
  const byKey = new Map();
  for (const r of rows || []) {
    const nameKey = _bucketKey(r && r.name);
    const countryKey = nameKey ? _bucketKey(r && r.country) : '';
    const key = nameKey ? nameKey + '|' + countryKey : '';
    if (!byKey.has(key)) {
      byKey.set(key, {
        name: nameKey ? String(r.name).trim().replace(/\s+/g, ' ') : '',
        country: countryKey ? String(r.country).trim().replace(/\s+/g, ' ') : '',
        visits: 0,
      });
    }
    byKey.get(key).visits += Number((r && r.visits) || 0);
  }
  return [...byKey.values()]
    .sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name))
    .slice(0, Math.max(1, Number(limit || 10)));
}
async function getTopBreakdown(db, column, from, to, limit) {
  const col = BREAKDOWN_COLUMNS[column];
  if (!col) return [];
  const rows = await _rows(db,
    `SELECT COALESCE(${col}, '') AS name, COUNT(*) AS visits FROM site_visit_details
     WHERE visit_date BETWEEN ? AND ? GROUP BY ${col} ORDER BY visits DESC, name ASC LIMIT ?`,
    [from, to, Number(limit || 10) * 5]);
  return mergeBreakdownRows(rows, limit);
}
// GeoIP breakdowns (fix/visitor-geoip-country-city, PR #142). NULL
// country/city rows (lookup failed, or the DB file was absent when
// the visit was logged) come back as '' and the page shows them as
// "Unknown". Cities are grouped with their country so two cities
// with the same name in different countries stay apart.
async function getTopCountries(db, from, to, limit) {
  const rows = await _rows(db,
    `SELECT COALESCE(country_code, '') AS code, COALESCE(country_name, '') AS name, COUNT(*) AS visits
     FROM site_visit_details
     WHERE visit_date BETWEEN ? AND ? GROUP BY country_code, country_name ORDER BY visits DESC, name ASC LIMIT ?`,
    [from, to, Number(limit || 10) * 5]);
  return mergeCountryRows(rows, limit);
}
async function getTopCities(db, from, to, limit) {
  const rows = await _rows(db,
    `SELECT COALESCE(city, '') AS name, COALESCE(country_name, '') AS country, COUNT(*) AS visits
     FROM site_visit_details
     WHERE visit_date BETWEEN ? AND ? GROUP BY city, country_name ORDER BY visits DESC, name ASC LIMIT ?`,
    [from, to, Number(limit || 10) * 5]);
  return mergeCityRows(rows, limit);
}
// Dashboard mini-strip: today's visitors + online now, two cheap
// queries, both guarded.
async function getDashboardStrip(db, refDate) {
  const today = refDate || dhakaDate();
  return { visitorsToday: await getVisitorsToday(db, today), onlineNow: await getLiveCount(db) };
}

module.exports = {
  LIVE_WINDOW_MINUTES, LAST_SEEN_THROTTLE_MS,
  dhakaDate, shiftDate, mondayOf, periodRanges,
  isBot, isCrawler, classifyDevice, classifyBrowser, referrerHost,
  shouldTouchLastSeen, logFirstPageOfDay, touchLastSeen,
  cleanPath, lastSeenLabel, clientIp: _clientIp,
  getPeriodCounts, getVisitorsToday, getLiveCount, getLiveVisitors, getCountingFrom,
  getDailyVisitors, splitNewVsReturning, getNewVsReturning,
  getTopPages, getTopBreakdown, getTopCountries, getTopCities, getDashboardStrip,
  mergeBreakdownRows, mergeCountryRows, mergeCityRows,
};
