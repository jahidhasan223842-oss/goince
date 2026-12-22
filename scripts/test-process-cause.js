// Process-cause suite (fix/process-cause): cPanel showed
// processes 89-100/100 with entry 8/30, memory 488MB/2GB, low
// CPU. CloudLinux counts threads; measured per shop worker:
// bare Node 7 threads, +require('sharp') 11, +one conversion 14.
// 8 workers x 11 = 88 ~= the observed 89. Pins the fixes:
//  1. sharp loads lazily (not at require time), still converts
//  2. UV_THREADPOOL_SIZE defaults to 1 in shop + chat entrypoints (fix3)
//  3. DB pools: bounded queue + idle release (shop + chat)
//  4. boot migrations: one worker per server.js version claims,
//     others skip; deploy/24h/force re-runs; fs failure open
//  5. daily backup scheduler: single runner across workers
//  6. chat session touch throttled (rolling expiry kept)
//  7. process-control reports this worker's thread count
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok -', name); }
  else { fail++; console.log('  FAIL -', name, extra || ''); }
}
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

(async () => {
  // ---- 1. lazy sharp ----
  const lazy = require('../lib/lazy-sharp');
  check('sharp: not loaded at require time', lazy.isSharpLoaded() === false);
  check('sharp: upload + profile do not require sharp at top level',
    !read('config/upload.js').includes("require('sharp')")
    && !read('lib/admin-profile.js').includes("require('sharp')")
    && read('config/upload.js').includes("require('../lib/lazy-sharp')")
    && read('lib/admin-profile.js').includes("require('./lazy-sharp')"));
  check('sharp: one libvips thread, no cache (in the lazy loader)',
    read('lib/lazy-sharp.js').includes('sharp.concurrency(1)')
    && read('lib/lazy-sharp.js').includes('sharp.cache(false)'));
  // Real conversion through the upload path still works.
  const upload = require('../config/upload');
  check('sharp: requiring upload config still has not loaded sharp',
    lazy.isSharpLoaded() === false);
  const tmpImg = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-pc-'));
  try {
    const pngPath = path.join(tmpImg, 'photo.png');
    // Minimal valid 1x1 PNG built here (no fixture file needed).
    const zlib = require('zlib');
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type), data]);
      const crcTable = chunk.table || (chunk.table = Array.from({ length: 256 }, (_, n) => {
        let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
      }));
      let crc = 0xffffffff;
      for (const b of body) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
      const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
      return Buffer.concat([len, body, crcBuf]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
    fs.writeFileSync(pngPath, Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))),
      chunk('IEND', Buffer.alloc(0)),
    ]));
    const file = { fieldname: 'image', filename: 'photo.png', path: pngPath, mimetype: 'image/png', size: 0 };
    await new Promise((resolve, reject) => {
      upload.convertToWebP({ file }, {}, (err) => (err ? reject(err) : resolve()));
    });
    check('sharp: upload conversion still produces WebP',
      file.filename === 'photo.webp' && fs.existsSync(file.path) && file.size > 0);
    check('sharp: loaded only after first conversion', lazy.isSharpLoaded() === true);
    const { cropProfilePhoto } = require('../lib/admin-profile');
    const cropped = await cropProfilePhoto(fs.readFileSync(file.path), null);
    check('sharp: profile crop still returns 256x256 WebP',
      cropped.width === 256 && cropped.height === 256 && cropped.buffer.length > 0);
  } finally { fs.rmSync(tmpImg, { recursive: true, force: true }); }

  // Thread evidence in a clean child: requiring the shop route
  // config must not pull sharp's threads in (Linux only).
  if (fs.existsSync('/proc/self/status')) {
    const out = execFileSync(process.execPath, ['-e', `
      const fs = require('fs');
      const threads = () => Number(fs.readFileSync('/proc/self/status', 'utf8').match(/^Threads:\\s*(\\d+)/m)[1]);
      require(${JSON.stringify(path.join(root, 'config/upload.js'))});
      require(${JSON.stringify(path.join(root, 'lib/admin-profile.js'))});
      console.log(threads());
    `], { env: { ...process.env, UV_THREADPOOL_SIZE: '1' } }).toString().trim();
    check('threads: upload+profile config load adds no sharp threads (<=9 with UV=1)',
      Number(out) <= 9, 'threads=' + out);
  }

  // ---- 2. UV threadpool default ----
  check('uv: shop server defaults UV_THREADPOOL_SIZE=1 before dotenv',
    read('server.js').indexOf("process.env.UV_THREADPOOL_SIZE = '1'")
      < read('server.js').indexOf("require('dotenv')"));
  check('uv: chat server defaults UV_THREADPOOL_SIZE=1 before requires',
    read('chat-service/server.js').indexOf("process.env.UV_THREADPOOL_SIZE = '1'")
      < read('chat-service/server.js').indexOf("require('express')"));
  check('uv: ecosystem (PM2) sets UV_THREADPOOL_SIZE=1',
    read('ecosystem.config.js').includes("UV_THREADPOOL_SIZE: '1'"));
  check('uv: host-set value wins (only set when unset)',
    read('server.js').includes('if (!process.env.UV_THREADPOOL_SIZE)')
    && read('chat-service/server.js').includes('if (!process.env.UV_THREADPOOL_SIZE)'));

  // ---- 3. pool caps ----
  const shopDb = read('config/db.js');
  check('pool shop: bounded queue + idle release, limit kept at 10',
    shopDb.includes('connectionLimit: 10') && shopDb.includes('queueLimit: 50')
    && shopDb.includes('maxIdle: 4') && shopDb.includes('idleTimeout: 30000'));
  const chatDb = read('chat-service/lib/db.js');
  check('pool chat: bounded queue + idle release',
    chatDb.includes('queueLimit: 50') && chatDb.includes('maxIdle: 2'));
  const shopDbChat = read('chat-service/lib/shop-db.js');
  check('pool chat->shop: bounded queue + idle release',
    shopDbChat.includes('queueLimit: 10') && shopDbChat.includes('maxIdle: 1'));
  check('pool: no unbounded queueLimit 0 anywhere',
    ![shopDb, chatDb, shopDbChat].some((s) => /queueLimit:\s*0/.test(s)));

  // ---- 4. boot gate ----
  const { claimBootMigrations, MARKER_TTL_MS } = require('../lib/boot-gate');
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-boot-'));
  try {
    const env = {};
    check('boot: first worker claims',
      claimBootMigrations({ appRoot, version: 'v1', now: 1000, env }) === true);
    check('boot: second worker same version skips',
      claimBootMigrations({ appRoot, version: 'v1', now: 2000, env }) === false);
    check('boot: new server.js version (deploy) claims again',
      claimBootMigrations({ appRoot, version: 'v2', now: 3000, env }) === true);
    check('boot: same version after 24h claims again',
      claimBootMigrations({ appRoot, version: 'v2', now: 3000 + MARKER_TTL_MS + 1, env }) === true);
    check('boot: force env always claims',
      claimBootMigrations({ appRoot, version: 'v2', now: 4000, env: { GOINCE_BOOT_MIGRATIONS: 'always' } }) === true);
    check('boot: NODE_ENV=test always claims',
      claimBootMigrations({ appRoot, version: 'v2', now: 4000, env: { NODE_ENV: 'test' } }) === true);
    // Fresh claim lock held by another worker -> skip.
    fs.writeFileSync(path.join(appRoot, 'tmp', 'boot-migrations.lock'), '999');
    check('boot: fresh claim lock from another worker skips',
      claimBootMigrations({ appRoot, version: 'v3', now: Date.now(), env }) === false);
    // Stale lock -> cleared, claim succeeds.
    const stale = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(path.join(appRoot, 'tmp', 'boot-migrations.lock'), stale, stale);
    check('boot: stale claim lock is cleared and claim succeeds',
      claimBootMigrations({ appRoot, version: 'v3', now: Date.now(), env }) === true);
  } finally { fs.rmSync(appRoot, { recursive: true, force: true }); }
  const serverJs = read('server.js');
  check('boot: all 14 boot blocks gated (13 early-return + 1 gated try)',
    (serverJs.match(/if \(!RUN_BOOT_MIGRATIONS\) return;/g) || []).length === 13
    && serverJs.includes('if (RUN_BOOT_MIGRATIONS) try {'));
  check('boot: backup schedule still attempted in every worker',
    serverJs.includes('backups.scheduleDailyBackups({ appRoot: __dirname, db, retentionDays })'));
  check('server: stuck-request timeouts set (120s request / 60s headers)',
    serverJs.includes('server.requestTimeout = 120000')
    && serverJs.includes('server.headersTimeout = 60000'));

  // ---- 5. backup scheduler single runner ----
  const backups = require('../lib/backups');
  const bkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-bk-'));
  try {
    const dir = backups.backupDir(bkRoot);
    check('backup lock: first worker claims',
      backups.claimSchedulerLock(dir, { pid: 1111, isAlive: () => true }) === true);
    check('backup lock: second live worker is refused',
      backups.claimSchedulerLock(dir, { pid: 2222, isAlive: () => true }) === false);
    check('backup lock: dead holder is taken over',
      backups.claimSchedulerLock(dir, { pid: 2222, isAlive: () => false }) === true);
    const sched = backups.scheduleDailyBackups({
      appRoot: bkRoot, retentionDays: 14,
      lockOpts: { pid: 3333, isAlive: () => true },
    });
    // Lock now held by pid 2222 (alive per stub) -> skipped.
    check('backup schedule: skipped when another live worker holds it',
      sched.skipped === true && sched.timer === null && typeof sched.runOnce === 'function');
  } finally { fs.rmSync(bkRoot, { recursive: true, force: true }); }

  // ---- 6. chat session touch throttle ----
  const { MysqlSessionStore } = require('../chat-service/lib/session-store');
  let writes = 0;
  const stubDb = { query: async (sql) => { if (/^INSERT/.test(sql)) writes++; return [[]]; } };
  const store = new MysqlSessionStore(stubDb);
  const sess = { cookie: { maxAge: 12 * 60 * 60 * 1000 }, admin: true };
  await new Promise((r) => store.touch('sid1', sess, r));
  await new Promise((r) => store.touch('sid1', sess, r));
  await new Promise((r) => store.touch('sid1', sess, r));
  check('chat touch: repeated polls write the session row once', writes === 1, 'writes=' + writes);
  await new Promise((r) => store.touch('sid2', sess, r));
  check('chat touch: a different session still writes', writes === 2, 'writes=' + writes);

  // ---- 7. thread count in process status ----
  const pc = require('../lib/process-control');
  const status = pc.appStatus();
  check('status: threads reported (number on Linux, null elsewhere)',
    'threads' in status
    && (fs.existsSync('/proc/self/status') ? status.threads >= 1 : status.threads === null));
  check('status: chat copy reports threads too',
    read('chat-service/lib/process-control.js').includes('threads: threadCount()'));
  check('status: admin Server/Process card shows threads',
    read('views/admin/settings.ejs').includes('Threads (this worker)'));

  console.log(`\nprocess-cause: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
