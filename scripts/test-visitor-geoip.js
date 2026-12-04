// Visitor GeoIP — country/city on Analytics (fix/visitor-geoip-country-city,
// PR #142).
//
// (a) Country/city lookup against the REAL downloaded GeoLite2-City DB
//     (worktree data/GeoLite2-City.mmdb — symlinked/copied in for test
//     runs ONLY, never committed; falls back to ~/workspace/geolite2/
//     GeoLite2-City.mmdb when the worktree copy is absent; skipped with
//     a note when no DB file exists anywhere). Country is asserted
//     loosely (8.8.8.8 -> US); city is never asserted exactly — DB data
//     may vary — only that the city value flows through untouched.
// (b) Graceful Unknown when the DB file is missing.
// (c) Guarded add-if-missing migration (server.js + sql/admin_ops.sql).
// (d) The new Analytics sections render with stubbed rows (EJS render
//     check like PR #141 did) + back-compat render with old locals only.
// (e) No raw IP is stored anywhere in the new code paths.
// Plus: download/refresh script (missing-key refusal + tar extractor
// round-trip), .gitignore / no-.mmdb-committed, maxmind pinned.
//
// No live MySQL needed: pure-function checks + the REAL
// lib/visitor-geoip.js + lib/visitor-analytics.js helpers on stubbed
// DBs (fake query() recording every call) + direct EJS renders.
//
// Run:  node scripts/test-visitor-geoip.js
// Exit code 0 = all checks passed.
'use strict';

const { execSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const util = require('util');
const zlib = require('zlib');
const ejs = require('ejs');

const read = (p) => fs.readFileSync(p, 'utf8');
const renderFile = util.promisify(ejs.renderFile);
const geoip = require('../lib/visitor-geoip');
const va = require('../lib/visitor-analytics');
const ops = require('../lib/admin-ops');

const failures = [];
const passes = [];
const skipped = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function skip(name, reason) {
  skipped.push(name);
  console.log(`  SKIP  ${name} — ${reason}`);
}

const root = path.join(__dirname, '..');
const worktreeDb = path.join(root, 'data', 'GeoLite2-City.mmdb');
const sharedDb = path.join(process.env.HOME || '~', 'workspace', 'geolite2', 'GeoLite2-City.mmdb');
// Real DB for the lookup checks: worktree copy first (the deploy-time
// location), shared download second. Absent everywhere -> skip (a).
let realDbPath = null;
if (fs.existsSync(worktreeDb)) realDbPath = worktreeDb;
else if (fs.existsSync(sharedDb)) realDbPath = sharedDb;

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
function fakeDbLog() {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params: params || [] }); return [{}]; } };
}
// Fake DB whose first 9-column details INSERT fails (pre-migration DB)
// and whose 6-column fallback INSERT succeeds.
function fakeDbPreMigration() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params: params || [] });
      if (sql.includes('country_code')) throw new Error("Unknown column 'country_code'");
      return [{}];
    },
  };
}

const CHROME_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
function fakeReq(opts) {
  const o = opts || {};
  return {
    sessionID: o.sessionID || 'sess1',
    path: o.path || '/',
    hostname: o.host || 'goince.com',
    ip: o.ip, // undefined when not given (a request with no IP)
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
function analyticsLocals(overrides) {
  return Object.assign({}, adminBaseLocals, {
    days: 30, from: '2026-11-06', to: '2026-12-05',
    funnel: ops.computeFunnel({ visitors: 100, viewers: 40, checkouts: 10, orders: 5 }),
    topSearches: [], topProducts: [], daily: [],
    periodCounts: { today: 5, yesterday: 4, week: 20, month: 80, year: 90, allTime: 100, ranges: { yesterday: { from: '2026-12-04' } } },
    liveCount: 2, dailyVisitors: [], newVsReturning: { newCount: 60, returningCount: 40, total: 100 },
    topPages: [], topDevices: [], topBrowsers: [], topReferrers: [],
    topCountries: [], topCities: [],
    countingFrom: '2026-11-28',
  }, overrides || {});
}

const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // ================= 1 — Real DB lookup (skipped when no DB file) =================
  if (!realDbPath) {
    skip('lookup: real DB (8.8.8.8 -> US, BD city row)', 'no GeoLite2-City.mmdb in data/ or ~/workspace/geolite2/ — symlink it in for test runs');
    skip('lookup: private/reserved + garbage IPs -> Unknown (real DB)', 'no DB file — see above');
    skip('logging: first page of the day stores the looked-up country/city', 'no DB file — see above');
  } else {
    process.env.GEOLITE2_DB_PATH = realDbPath;
    geoip._resetReaderForTests();
    const us = geoip.lookupIp('8.8.8.8');
    check('lookup: 8.8.8.8 resolves to country US / United States (real DB, country asserted loosely, city not asserted)',
      us.countryCode === 'US' && us.countryName === 'United States',
      JSON.stringify(us));
    const bd = geoip.lookupIp('202.74.246.1');
    check('lookup: a Bangladesh IP resolves to country BD / Bangladesh (real DB)',
      bd.countryCode === 'BD' && bd.countryName === 'Bangladesh',
      JSON.stringify(bd));
    check('lookup: an anycast IP with only a registered country still resolves (1.1.1.1 -> AU)',
      geoip.lookupIp('1.1.1.1').countryCode === 'AU',
      JSON.stringify(geoip.lookupIp('1.1.1.1')));
    check('lookup: private IP resolves to Unknown (all null)',
      (() => { const r = geoip.lookupIp('192.168.1.1'); return r.countryCode === null && r.countryName === null && r.city === null; })());
    check('lookup: garbage / empty input resolves to Unknown and never throws',
      (() => {
        const a = geoip.lookupIp('not-an-ip');
        const b = geoip.lookupIp('');
        const c = geoip.lookupIp(null);
        return a.countryCode === null && b.city === null && c.countryName === null;
      })());
    check('lookup: city is null-or-string (never a made-up value)',
      typeof us.city === 'string' || us.city === null);
    // The looked-up values flow into the details row untouched.
    const db = fakeDbLog();
    va.logFirstPageOfDay(db, fakeReq({ ip: '202.74.246.1', path: '/' }), '2026-12-05');
    await tick();
    check('logging: first page of the day stores the looked-up country/city in the same INSERT (params 7-9)',
      db.calls.length === 1 &&
      db.calls[0].sql.includes('INSERT IGNORE INTO site_visit_details') &&
      db.calls[0].sql.includes('country_code, country_name, city') &&
      db.calls[0].params[6] === 'BD' && db.calls[0].params[7] === 'Bangladesh' &&
      db.calls[0].params[8] === geoip.lookupIp('202.74.246.1').city,
      JSON.stringify(db.calls[0] && db.calls[0].params));
    check('logging: no raw IP is stored — no recorded param equals the visitor IP',
      db.calls.every((c) => !c.params.includes('202.74.246.1')));
  }

  // ================= 2 — Missing DB file degrades to Unknown =================
  {
    process.env.GEOLITE2_DB_PATH = path.join(root, 'data', 'GeoLite2-City-DOES-NOT-EXIST.mmdb');
    geoip._resetReaderForTests();
    const r = geoip.lookupIp('8.8.8.8');
    check('missing DB: lookup degrades to Unknown (all null), never throws',
      r.countryCode === null && r.countryName === null && r.city === null);
    const db = fakeDbLog();
    va.logFirstPageOfDay(db, fakeReq({ ip: '8.8.8.8', path: '/product/3' }), '2026-12-05');
    await tick();
    check('missing DB: the details row is still written, with NULL country/city',
      db.calls.length === 1 && db.calls[0].params[6] === null &&
      db.calls[0].params[7] === null && db.calls[0].params[8] === null,
      JSON.stringify(db.calls[0] && db.calls[0].params));
    // A request with no IP at all also stores NULL geo.
    const dbNoIp = fakeDbLog();
    va.logFirstPageOfDay(dbNoIp, fakeReq({ path: '/' }), '2026-12-05');
    await tick();
    check('missing IP: a request with no IP stores NULL country/city (no crash)',
      dbNoIp.calls.length === 1 && dbNoIp.calls[0].params[6] === null &&
      dbNoIp.calls[0].params[7] === null && dbNoIp.calls[0].params[8] === null);
    delete process.env.GEOLITE2_DB_PATH;
    geoip._resetReaderForTests();
  }

  // ================= 3 — Guarded migration =================
  {
    const serverJs = read(path.join(root, 'server.js'));
    check('migration: server.js CREATE TABLE site_visit_details has country_code, country_name, city',
      serverJs.includes('CREATE TABLE IF NOT EXISTS site_visit_details') &&
      serverJs.includes('country_code VARCHAR(2) DEFAULT NULL') &&
      serverJs.includes('country_name VARCHAR(100) DEFAULT NULL') &&
      serverJs.includes('city VARCHAR(100) DEFAULT NULL'));
    check('migration: server.js adds the three columns add-if-missing (guarded, same pattern as last_seen_at)',
      serverJs.includes("await addCols('site_visit_details', [") &&
      serverJs.includes("['country_code', 'VARCHAR(2) DEFAULT NULL']") &&
      serverJs.includes("['country_name', 'VARCHAR(100) DEFAULT NULL']") &&
      serverJs.includes("['city', 'VARCHAR(100) DEFAULT NULL']"));
    const adminOpsSql = read(path.join(root, 'sql', 'admin_ops.sql'));
    check('migration: sql/admin_ops.sql ALTERs + CREATE TABLE carry the three columns',
      adminOpsSql.includes('ALTER TABLE site_visit_details ADD COLUMN country_code VARCHAR(2) DEFAULT NULL') &&
      adminOpsSql.includes('ALTER TABLE site_visit_details ADD COLUMN country_name VARCHAR(100) DEFAULT NULL') &&
      adminOpsSql.includes('ALTER TABLE site_visit_details ADD COLUMN city VARCHAR(100) DEFAULT NULL') &&
      adminOpsSql.includes('country_code VARCHAR(2) DEFAULT NULL,\n  country_name VARCHAR(100) DEFAULT NULL,\n  city VARCHAR(100) DEFAULT NULL,'));
    // Regression guard (PR #142 coordinator review): the CREATE TABLE
    // block itself must be well-formed — exactly one CREATE TABLE, and
    // each column named exactly once inside it. A duplicated tail past
    // the closing ");" is invalid SQL that no JS test would otherwise
    // catch (the first bad edit of this file did exactly that).
    const createParts = adminOpsSql.split('CREATE TABLE IF NOT EXISTS site_visit_details (');
    const createBlock = createParts.length > 1 ? createParts[1].split(');')[0] : '';
    const countIn = (hay, needle) => hay.split(needle).length - 1;
    check('migration: sql/admin_ops.sql CREATE TABLE site_visit_details is well-formed (one table, no duplicated columns)',
      createParts.length - 1 === 1 &&
      countIn(createBlock, 'country_code VARCHAR(2) DEFAULT NULL') === 1 &&
      countIn(createBlock, 'country_name VARCHAR(100) DEFAULT NULL') === 1 &&
      countIn(createBlock, 'city VARCHAR(100) DEFAULT NULL') === 1 &&
      countIn(createBlock, 'device VARCHAR(20) NOT NULL DEFAULT') === 1 &&
      countIn(createBlock, 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP') === 1);    // Pre-migration DB: the 9-column INSERT fails, the row is retried
    // without geo columns instead of being lost.
    const db = fakeDbPreMigration();
    va.logFirstPageOfDay(db, fakeReq({ path: '/' }), '2026-12-05');
    await tick(); await tick();
    check('migration: on a pre-migration DB the details row falls back to the 6-column INSERT (row never lost)',
      db.calls.length === 2 &&
      db.calls[0].sql.includes('country_code') &&
      !db.calls[1].sql.includes('country_code') &&
      db.calls[1].sql.includes('INSERT IGNORE INTO site_visit_details'),
      JSON.stringify(db.calls.map((c) => c.sql.slice(0, 60))));
  }

  // ================= 4 — Country/city DB helpers =================
  {
    const db = fakeDb([
      ['FROM site_visit_details', async () => [
        { code: 'BD', name: 'Bangladesh', visits: 12 },
        { code: 'US', name: 'United States', visits: 5 },
        { code: '', name: '', visits: 2 },
      ]],
    ]);
    const countries = await va.getTopCountries(db, '2026-11-06', '2026-12-05', 10);
    check('DB: getTopCountries returns code + name + visits, Unknown rows kept as empty strings',
      countries.length === 3 && countries[0].code === 'BD' && countries[0].name === 'Bangladesh' &&
      countries[0].visits === 12 && countries[2].code === '' && countries[2].name === '',
      JSON.stringify(countries));
    check('DB: getTopCountries groups by country_code + country_name in the selected period',
      db.calls[0].sql.includes('GROUP BY country_code, country_name') &&
      db.calls[0].sql.includes('visit_date BETWEEN ? AND ?') &&
      db.calls[0].params[0] === '2026-11-06' && db.calls[0].params[1] === '2026-12-05');
    const dbCities = fakeDb([
      ['FROM site_visit_details', async () => [
        { name: 'Dhaka', country: 'Bangladesh', visits: 9 },
        { name: '', country: '', visits: 1 },
      ]],
    ]);
    const cities = await va.getTopCities(dbCities, '2026-11-06', '2026-12-05', 10);
    check('DB: getTopCities returns city + country + visits (same-named cities stay apart by country)',
      cities.length === 2 && cities[0].name === 'Dhaka' && cities[0].country === 'Bangladesh' &&
      cities[0].visits === 9 && cities[1].name === '',
      JSON.stringify(cities));
    check('DB: getTopCities groups by city + country_name in the selected period',
      dbCities.calls[0].sql.includes('GROUP BY city, country_name') &&
      dbCities.calls[0].params[0] === '2026-11-06');
    const down = { async query() { throw new Error('db down'); } };
    check('DB down: getTopCountries / getTopCities fall back to []',
      (await va.getTopCountries(down, '2026-11-06', '2026-12-05', 10)).length === 0 &&
      (await va.getTopCities(down, '2026-11-06', '2026-12-05', 10)).length === 0);
  }

  // ================= 5 — Analytics page render =================
  {
    try {
      const html = await renderFile(path.join(root, 'views', 'admin', 'analytics.ejs'), analyticsLocals({
        topCountries: [
          { code: 'BD', name: 'Bangladesh', visits: 12 },
          { code: 'US', name: 'United States', visits: 5 },
          { code: '', name: '', visits: 2 },
        ],
        topCities: [
          { name: 'Dhaka', country: 'Bangladesh', visits: 9 },
          { name: '', country: '', visits: 1 },
        ],
      }));
      check('render: Top countries shows Bangladesh (BD) + United States + Unknown, with shares',
        html.includes('Top countries') && html.includes('Bangladesh (BD)') &&
        html.includes('United States (US)') && html.includes('Unknown'));
      check('render: Top cities shows Dhaka, Bangladesh + Unknown',
        html.includes('Top cities') && html.includes('Dhaka, Bangladesh') && html.includes('Unknown'));
      check('render: honest city-approximate line (mobile hub city, VPN country)',
        html.includes('City is approximate') && html.includes('carrier') && html.includes('VPN'));
      check('render: MaxMind GeoLite2 attribution line (EULA) with maxmind.com link',
        html.includes('This product includes GeoLite2 data created by MaxMind') &&
        html.includes('href="https://www.maxmind.com"'));
      check('render: funnel, chart heading and CSV export link are intact',
        html.includes('Conversion funnel') && html.includes('Daily visitors') &&
        html.includes('/admin/analytics/export?days=30'));
    } catch (e) { check('render: Analytics with stubbed country/city rows', false, e.message); }
    try {
      // Back-compat: the old render (only the pre-PR #142 locals) still
      // works — the new sections just show their empty states.
      const html = await renderFile(path.join(root, 'views', 'admin', 'analytics.ejs'), analyticsLocals({
        topCountries: undefined, topCities: undefined,
      }));
      check('render: Analytics still renders with no country/city locals (empty states, attribution kept)',
        html.includes('Top countries') && html.includes('Top cities') &&
        html.includes('No country data in this period yet') &&
        html.includes('No city data in this period yet') &&
        html.includes('This product includes GeoLite2 data created by MaxMind'));
    } catch (e) { check('render: Analytics without country/city locals', false, e.message); }
  }

  // ================= 6 — No raw IP stored (source checks) =================
  {
    const vaJs = read(path.join(root, 'lib', 'visitor-analytics.js'));
    const geoJs = read(path.join(root, 'lib', 'visitor-geoip.js'));
    const serverJs = read(path.join(root, 'server.js'));
    check('no-IP: the details INSERT lists country_code/country_name/city and no IP column',
      vaJs.includes('country_code, country_name, city') &&
      !/INSERT IGNORE INTO site_visit_details \([^)]*\bip\b/i.test(vaJs));
    check('no-IP: lib/visitor-geoip.js performs no DB write at all',
      !geoJs.includes('INSERT') && !geoJs.includes('UPDATE') && !geoJs.includes('query('));
    check('no-IP: the middleware still passes the request (not the IP) to logFirstPageOfDay',
      serverJs.includes('va.logFirstPageOfDay(dbVisit, req, dhakaDay)') &&
      !serverJs.includes('logFirstPageOfDay(dbVisit, req, dhakaDay, req.ip)'));
    check('no-IP: the lookup result is the only geo data written — no req.ip in any INSERT params',
      !/params[^;]*req\.ip/.test(vaJs));
  }

  // ================= 7 — Download / refresh script =================
  {
    const dl = path.join(root, 'scripts', 'download-geolite2.js');
    const dlJs = read(dl);
    check('download: script reads the key ONLY from GEOLITE2_LICENSE_KEY env (never a file)',
      dlJs.includes('process.env.GEOLITE2_LICENSE_KEY') && !dlJs.includes('readFileSync'));
    check('download: script targets GeoLite2-City tar.gz on download.maxmind.com and prints size + SHA-256',
      dlJs.includes('https://download.maxmind.com/app/geoip_download') &&
      dlJs.includes('edition_id=') && dlJs.includes('GeoLite2-City') &&
      dlJs.includes("suffix=tar.gz") && dlJs.includes('SHA-256') &&
      dlJs.includes("crypto.createHash('sha256')"));
    check('download: script uses built-in modules only (no new dependency)',
      !/^const .* = require\('(?!crypto|fs|https|path|zlib)[^']+'\)/m.test(dlJs));
    const env = Object.assign({}, process.env);
    delete env.GEOLITE2_LICENSE_KEY;
    const run = spawnSync(process.execPath, [dl], { env, encoding: 'utf8' });
    check('download: refuses to run with a clear message when the key is missing (exit 1)',
      run.status === 1 && run.stderr.includes('GEOLITE2_LICENSE_KEY is not set'),
      'exit=' + run.status + ' stderr=' + String(run.stderr).slice(0, 120));
    // Tar extractor round-trip: a hand-built tar.gz with a fake .mmdb
    // plus a directory entry and an unrelated file.
    const { extractMmdb } = require('../scripts/download-geolite2');
    function tarEntry(name, data, typeflag) {
      const header = Buffer.alloc(512);
      header.write(name, 0, 'utf8');
      header.write('0000644\0', 100);
      header.write('0000000\0', 108);
      header.write('0000000\0', 116);
      header.write((data.length.toString(8).padStart(11, '0') + '\0'), 124);
      header.write('00000000000\0', 136);
      header.write('0', 148); // checksum placeholder, unused by the reader
      header.write(typeflag, 156);
      header.write('ustar\0', 257);
      const blocks = Math.ceil(data.length / 512);
      const out = [header];
      for (let i = 0; i < blocks; i++) {
        const chunk = Buffer.alloc(512);
        data.copy(chunk, 0, i * 512, Math.min(data.length, (i + 1) * 512));
        out.push(chunk);
      }
      return Buffer.concat(out);
    }
    const fakeMmdb = Buffer.from('fake-mmdb-bytes-12345');
    const tar = Buffer.concat([
      tarEntry('GeoLite2-City_20261202/', Buffer.alloc(0), '5'),
      tarEntry('GeoLite2-City_20261202/README.txt', Buffer.from('not the db'), '0'),
      tarEntry('GeoLite2-City_20261202/GeoLite2-City.mmdb', fakeMmdb, '0'),
      Buffer.alloc(1024), // end-of-archive zero blocks
    ]);
    const extracted = extractMmdb(zlib.gunzipSync(zlib.gzipSync(tar)));
    check('download: tar extractor finds the .mmdb entry and returns its exact bytes',
      Buffer.isBuffer(extracted) && extracted.equals(fakeMmdb));
    check('download: tar extractor returns null when no .mmdb entry exists',
      extractMmdb(Buffer.concat([tarEntry('other.txt', Buffer.from('x'), '0'), Buffer.alloc(1024)])) === null);
  }

  // ================= 8 — Wiring, pin, gitignore =================
  {
    const serverJs = read(path.join(root, 'server.js'));
    const routesJs = read(path.join(root, 'routes', 'admin.js'));
    const pkg = JSON.parse(read(path.join(root, 'package.json')));
    check('wiring: analytics route fetches topCountries/topCities and passes them to the view',
      routesJs.includes('va.getTopCountries(db, from, to, 10)') &&
      routesJs.includes('va.getTopCities(db, from, to, 10)') &&
      routesJs.includes('topCountries, topCities,'));
    check('wiring: the details INSERT keeps the PR #141 columns (path/device/browser/referrer) first',
      read(path.join(root, 'lib', 'visitor-analytics.js')).includes(
        'INSERT IGNORE INTO site_visit_details (session_key, visit_date, first_path, device, browser, referrer_host, country_code, country_name, city)'));
    check('deps: maxmind is pinned to an exact version in package.json',
      pkg.dependencies && pkg.dependencies.maxmind === '5.1.1',
      'maxmind=' + (pkg.dependencies && pkg.dependencies.maxmind));
    const gitignore = read(path.join(root, '.gitignore'));
    check('gitignore: data/*.mmdb (and *.mmdb) are ignored so the live DB can never be committed',
      gitignore.includes('data/*.mmdb') && gitignore.includes('*.mmdb'));
    let trackedMmdb = '';
    try {
      trackedMmdb = execSync('git ls-files', { cwd: root, encoding: 'utf8' });
    } catch (e) { trackedMmdb = ''; }
    check('git: no .mmdb file is tracked in the repo',
      !trackedMmdb.split('\n').some((f) => f.trim().endsWith('.mmdb')),
      trackedMmdb.split('\n').filter((f) => f.includes('mmdb')).join(','));
    const dataDir = path.join(root, 'data');
    const stagedCheck = (() => {
      try {
        const out = execSync('git status --porcelain', { cwd: root, encoding: 'utf8' });
        return !out.split('\n').some((l) => l.includes('.mmdb'));
      } catch (e) { return false; }
    })();
    check('git: no .mmdb file is staged or present in git status output', stagedCheck);
    check('git: data/villages/ is still tracked (the ignore rule is mmdb-only)',
      trackedMmdb.includes('data/villages/'));
    void dataDir;
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed${skipped.length ? `, ${skipped.length} skipped` : ''}`);
  if (skipped.length) { console.log('Skipped:'); skipped.forEach((s) => console.log('  - ' + s)); }
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
})();
