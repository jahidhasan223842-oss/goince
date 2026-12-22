// Resource fix suite: shop host hit processes 100/100.
// Pins the top causes removed without behaviour loss:
//  1. assetUrl no longer reads+hashes whole files per call
//     (stat-keyed cache, TTL rehash catches preserved-mtime deploy)
//  2. static: versioned immutable / uploads week / other hour,
//     sw.js still no-cache
//  3. cached-loader: TTL + single-flight + invalidate + no error cache
//  4. isCrawler narrow (headless/whatsapp NOT crawlers)
//  5. csrf: crawler shop GET mints no token, real browser does,
//     crawler POST still rejected
//  6. source pins: saveUninitialized false, /api/chat session skip,
//     view cache, sharp concurrency, chat since_id in SQL,
//     listConversations raw reuse, widget adaptive poll, indexes
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok -', name); }
  else { fail++; console.log('  FAIL -', name, extra || ''); }
}
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

(async () => {
  // ---- 1. assets cache ----
  const { createAssetUrl, assetVersion } = require('../lib/assets');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-res-'));
  try {
    fs.mkdirSync(path.join(tmp, 'js'));
    const rel = 'js/checkout.js';
    fs.writeFileSync(path.join(tmp, rel), '// v1 same size!!');
    let clock = 1000000;
    const assetUrl = createAssetUrl(tmp, { ttlMs: 30000, now: () => clock });
    const before = assetUrl('/js/checkout.js');
    check('assets: version is content hash', before === '/js/checkout.js?v=' + assetVersion(tmp, rel));
    // Same size, same mtime content change inside TTL: cached
    // (this is the saving — no re-read per render).
    const st = fs.statSync(path.join(tmp, rel));
    fs.writeFileSync(path.join(tmp, rel), '// v2 same size!!');
    fs.utimesSync(path.join(tmp, rel), st.atime, st.mtime);
    check('assets: within TTL + same stat = cached, no rehash', assetUrl('/js/checkout.js') === before);
    // After TTL the preserved-mtime deploy is picked up.
    clock += 31000;
    const afterTtl = assetUrl('/js/checkout.js');
    check('assets: after TTL preserved-mtime change is picked up',
      afterTtl !== before && afterTtl === '/js/checkout.js?v=' + assetVersion(tmp, rel));
    // Size/mtime change is immediate even inside TTL.
    fs.writeFileSync(path.join(tmp, rel), '// v3 longer content here');
    check('assets: changed file rehashes immediately',
      assetUrl('/js/checkout.js') === '/js/checkout.js?v=' + assetVersion(tmp, rel));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  // ---- 2. static headers (real HTTP) ----
  const express = require('express');
  const { createStaticMiddleware } = require('../lib/static');
  const pub = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-pub-'));
  try {
    fs.writeFileSync(path.join(pub, 'sw.js'), '// sw');
    fs.mkdirSync(path.join(pub, 'js')); fs.writeFileSync(path.join(pub, 'js', 'a.js'), '// a');
    fs.mkdirSync(path.join(pub, 'uploads')); fs.writeFileSync(path.join(pub, 'uploads', 'x.webp'), 'x');
    fs.writeFileSync(path.join(pub, 'robots.txt'), 'x');
    const app = express();
    app.use(createStaticMiddleware(pub));
    const server = app.listen(0);
    const port = server.address().port;
    const get = (u) => new Promise((resolve, reject) => {
      http.get({ port, path: u }, (res) => { res.resume(); res.on('end', () => resolve(res.headers)); }).on('error', reject);
    });
    check('static: sw.js no-cache', /no-store/.test((await get('/sw.js'))['cache-control'] || ''));
    check('static: versioned asset immutable 1y',
      (await get('/js/a.js?v=abc123'))['cache-control'] === 'public, max-age=31536000, immutable');
    check('static: upload caches a week',
      (await get('/uploads/x.webp'))['cache-control'] === 'public, max-age=604800');
    check('static: other static caches an hour',
      (await get('/robots.txt'))['cache-control'] === 'public, max-age=3600');
    server.close();
  } finally { fs.rmSync(pub, { recursive: true, force: true }); }

  // ---- 3. cached loader ----
  const { createCachedLoader } = require('../lib/cached-loader');
  let loads = 0, clock2 = 0;
  const get = createCachedLoader(async () => { loads++; return loads; }, 3000, { now: () => clock2 });
  check('loader: first load', (await get()) === 1);
  check('loader: TTL hit, no reload', (await get()) === 1 && loads === 1);
  const burst = await Promise.all([get(), get(), get()]);
  check('loader: burst shares cache', burst.every((v) => v === 1) && loads === 1);
  clock2 += 3001;
  const burst2 = await Promise.all([get(), get(), get()]);
  check('loader: expiry burst is single-flight', burst2.every((v) => v === 2) && loads === 2);
  get.invalidate();
  check('loader: invalidate forces reload', (await get()) === 3);
  let failLoads = 0;
  const getFail = createCachedLoader(async () => { failLoads++; throw new Error('db down'); }, 3000);
  await getFail().catch(() => {});
  await getFail().catch(() => {});
  check('loader: failures are not cached', failLoads === 2);

  // ---- 4. isCrawler ----
  const va = require('../lib/visitor-analytics');
  check('crawler: googlebot/facebookexternalhit/semrush are crawlers',
    va.isCrawler('Mozilla/5.0 (compatible; Googlebot/2.1)')
    && va.isCrawler('facebookexternalhit/1.1')
    && va.isCrawler('Mozilla/5.0 (compatible; SemrushBot/7)'));
  check('crawler: headless/whatsapp/real chrome are NOT crawlers',
    !va.isCrawler('Mozilla/5.0 HeadlessChrome/120.0.0.0')
    && !va.isCrawler('WhatsApp/2.23.0')
    && !va.isCrawler('Mozilla/5.0 (X11; Linux x86_64) Chrome/120 Safari/537.36')
    && !va.isCrawler(''));

  // ---- 5. csrf crawler skip ----
  const { csrfProtection } = require('../lib/csrf');
  function csrfRun(method, ua, urlPath) {
    const req = {
      method, path: urlPath, session: {}, body: {}, query: {},
      get: (h) => (h === 'User-Agent' ? ua : ''),
    };
    const res = { locals: {}, status(c) { this.code = c; return this; }, send() { return this; } };
    let nexted = false;
    csrfProtection(req, res, () => { nexted = true; });
    return { req, res, nexted };
  }
  const bot = csrfRun('GET', 'Mozilla/5.0 (compatible; Googlebot/2.1)', '/product/3');
  check('csrf: crawler shop GET mints no token (no session write)',
    bot.nexted && !bot.req.session.csrfToken);
  const human = csrfRun('GET', 'Mozilla/5.0 Chrome/120', '/product/3');
  check('csrf: real browser GET still gets a token',
    human.nexted && !!human.req.session.csrfToken);
  const botAdmin = csrfRun('GET', 'Mozilla/5.0 (compatible; Googlebot/2.1)', '/admin/login');
  check('csrf: admin path always gets a token', !!botAdmin.req.session.csrfToken);
  const botPost = csrfRun('POST', 'Mozilla/5.0 (compatible; Googlebot/2.1)', '/cart/add');
  check('csrf: crawler POST without token still rejected',
    !botPost.nexted && botPost.res.code === 403);

  // ---- 6. source pins ----
  const server = read('server.js');
  check('shop: saveUninitialized false', server.includes('saveUninitialized: false'));
  check('shop: /api/chat skips session + global queries',
    server.includes("req.path.startsWith('/api/chat/')"));
  check('shop: settings/menu through cached loader + invalidate exposed',
    server.includes('createCachedLoader') && server.includes('invalidateSiteChrome'));
  check('shop: view cache outside development', server.includes("app.set('view cache', true)"));
  check('shop: crawler visit row skipped', server.includes('!va.isCrawler('));
  check('admin settings save invalidates cache',
    read('routes/admin.js').includes('invalidateSiteChrome'));
  check('chat settings webhook invalidates cache',
    read('lib/chat-shop-api.js').includes('invalidateSiteChrome'));
  check('sharp: one thread, no cache, loaded lazily (fix/process-cause)',
    read('lib/lazy-sharp.js').includes('sharp.concurrency(1)')
    && read('lib/lazy-sharp.js').includes('sharp.cache(false)')
    && !read('config/upload.js').includes("require('sharp')")
    && !read('lib/admin-profile.js').includes("require('sharp')"));
  const chat = read('chat-service/server.js');
  check('chat: since_id pushed into SQL', chat.includes("sinceSql") && chat.includes('getMessages(current.id,'));
  check('chat: listConversations raw reuse (no double whole-table query)',
    chat.includes('loadConversationRows') && chat.includes('listConversations(filter, rawRows)'));
  check('chat: view cache outside development', chat.includes("app.set('view cache', true)"));
  check('chat: poll indexes ensured at boot',
    read('chat-service/lib/schema.js').includes('idx_chat_messages_conv_id'));
  const widget = read('public/js/live-chat.js');
  check('widget: adaptive poll (hidden 60s, no conversation 20s, else fast)',
    widget.includes('nextPollDelay') && widget.includes('60000') && widget.includes('20000'));

  console.log(`\nresource-fix: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
