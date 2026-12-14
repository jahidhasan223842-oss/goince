// Chat console 2FA + branding logo (feat/chat-2fa-logo).
//
// Owner asked where two-factor authentication and logo change are
// in the live-chat console — they did not exist. This boots the
// real chat service on an in-memory DB and checks, over HTTP:
// RFC 6238 TOTP vectors, per-agent enable (password confirm,
// manual secret + otpauth link — no qrcode dep in chat-service),
// login step 2 (six digit boxes), backup codes shown once /
// copy+download / one-time use / regenerate, 5-wrong-code
// 10-minute lockout, disable with password+code, shop-password
// sign-in cannot bypass an enabled agent's 2FA, non-owner agent
// manages own 2FA, and branding logo upload (PNG/JPG/WebP sniffed,
// SVG + oversize refused) / serve / config API / console+login+
// widget surfaces / brand name / remove-reset. Settings tabs
// render for both new groups.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-2fa-logo.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const twofa = require('../chat-service/lib/chat-two-factor');
const branding = require('../chat-service/lib/chat-branding');
const chatConfig = require('../chat-service/lib/chat-config');
const { ensureChatSchema } = require('../chat-service/lib/schema');

// ---------- TOTP vectors (RFC 6238 Appendix B, SHA1) ----------
console.log('TOTP vectors');
{
  const secret = twofa.base32Encode(Buffer.from('12345678901234567890', 'ascii'));
  check('base32 of RFC secret', secret === 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', secret);
  const vectors = [
    [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
    [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130'],
  ];
  for (const [sec, expected] of vectors) {
    const got = twofa.totp(secret, { time: sec * 1000, digits: 8 });
    check(`RFC6238 t=${sec} -> ${expected}`, got === expected, got);
  }
  check('verify accepts current code',
    twofa.verifyTotp(secret, twofa.totp(secret), {}));
  check('verify rejects wrong code',
    !twofa.verifyTotp(secret, '000000', {})
    || twofa.totp(secret) === '000000');
  check('otpauth url shape',
    twofa.buildOtpAuthUrl('ABC234', 'a@b.com')
      === 'otpauth://totp/Goince%20Live%20Chat:a%40b.com?secret=ABC234&issuer=Goince%20Live%20Chat&algorithm=SHA1&digits=6&period=30');
  check('backup codes: 10 unique dashed',
    (() => { const c = twofa.generateBackupCodes(); return c.length === 10 && new Set(c).size === 10 && c.every((x) => /^\d{4}-\d{4}$/.test(x)); })());
  check('branding defaults',
    branding.brandingPayload({}).name === 'Goince Live Chat'
    && branding.brandingPayload({}).widgetName === 'Goince'
    && branding.brandingPayload({}).logoUrl === null);
  check('config sanitize branding',
    chatConfig.sanitizeConfig({ brandName: ' My Shop ', brandLogoName: 'evil.svg' }).brandName === 'My Shop'
    && chatConfig.sanitizeConfig({ brandLogoName: 'evil.svg' }).brandLogoName === '');
}

// ---------- in-memory chat DB ----------
const uploadDir = path.join(__dirname, '..', '.test-chat-2fa-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

function makeDb() {
  const st = {
    settings: new Map(), canned: [], faqs: [], sounds: [],
    sessions: new Map(), agents: [], nextAgent: 1,
  };
  function applySet(row, setClause, params) {
    const parts = [];
    let depth = 0; let cur = '';
    for (const ch of setClause) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    let pi = 0;
    for (const part of parts) {
      const m = part.trim().match(/^([a-z_]+)\s*=\s*(.+)$/i);
      if (!m) continue;
      const col = m[1]; const expr = m[2].trim();
      if (expr === '?') row[col] = params[pi++];
      else if (/^NULL$/i.test(expr)) row[col] = null;
      else if (/^-?\d+$/.test(expr)) row[col] = Number(expr);
      else if (/^COALESCE\(NULLIF\([a-z_]+,\s*''\),\s*\?\)$/i.test(expr)) {
        const v = params[pi++]; if (!row[col]) row[col] = v;
      } else if (expr.includes('?')) pi += (expr.match(/\?/g) || []).length;
    }
    return pi;
  }
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    const p = params || [];
    if (s.startsWith('SELECT data, expires_at FROM chat_sessions')) {
      const row = st.sessions.get(p[0]);
      return [row ? [{ data: row.data, expires_at: row.expires_at }] : []];
    }
    if (s.startsWith('INSERT INTO chat_sessions')) {
      st.sessions.set(p[0], { data: p[1], expires_at: new Date(p[2] * 1000) });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_sessions')) { st.sessions.delete(p[0]); return [{ affectedRows: 1 }]; }
    if (s.startsWith('SELECT setting_key, setting_value FROM chat_settings')) {
      return [[...st.settings.entries()].map(([setting_key, setting_value]) => ({ setting_key, setting_value }))];
    }
    if (s.startsWith('INSERT INTO chat_settings')) { st.settings.set(p[0], p[1]); return [{ affectedRows: 1 }]; }
    if (s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) {
      return [st.canned.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.canned.length + 1, title: p[0], body: p[1], sort_order: p[2] };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) return [[]];
    if (s.startsWith('SELECT id, name, stored_name, mime, size, created_at FROM chat_sounds')) return [[]];
    if (s.includes('FROM chat_admin_users') && s.startsWith('SELECT')) {
      return [st.agents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('UPDATE chat_admin_users SET')) {
      const setClause = s.slice('UPDATE chat_admin_users SET'.length).split(/ WHERE /i)[0];
      let affected = 0;
      for (const row of st.agents) {
        const probe = { ...row };
        const used = applySet(probe, setClause, p);
        if (String(row.id) === String(p[used])) { Object.assign(row, probe); affected++; }
      }
      return [{ affectedRows: affected }];
    }
    if (s.includes('FROM chat_conversations')) return [[]];
    if (s.includes('FROM chat_messages')) return [[]];
    return [[], []];
  }
  return { query, st };
}

async function main() {
  // Schema migration shape: probe + plain ADD COLUMN for 2FA cols.
  {
    const seen = [];
    const fakeDb = {
      async query(sql, params) {
        seen.push(String(sql));
        if (String(sql).includes('INFORMATION_SCHEMA.COLUMNS')
          && String(sql).includes('CHARACTER_SET_NAME')) return [[]];
        if (String(sql).includes('INFORMATION_SCHEMA.COLUMNS')) return [[]];
        return [[]];
      },
    };
    await ensureChatSchema(fakeDb);
    for (const col of ['two_factor_secret', 'two_factor_enabled',
      'two_factor_backup_codes', 'two_factor_failed_attempts',
      'two_factor_locked_until']) {
      check(`migration plain ADD COLUMN ${col}`,
        seen.some((q) => q.includes(`ALTER TABLE chat_admin_users ADD COLUMN ${col} `)
          && !q.includes('IF NOT EXISTS')));
    }
  }

  const db = makeDb();
  const ownerHash = await bcrypt.hash('owner-pass-123', 10);
  const agentHash = await bcrypt.hash('agent-pass-123', 10);
  const shopHash = await bcrypt.hash('shop-pass-123', 10);
  db.st.agents.push(
    { id: 1, email: 'owner@example.com', password: ownerHash, name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, avatar_name: null },
    { id: 2, email: 'agent@example.com', password: agentHash, name: 'Agent', is_active: 1, is_owner: 0, shop_managed: 0, avatar_name: null },
  );
  db.st.nextAgent = 3;
  // Shop sign-in: same email as owner agent, different password.
  const shopDb = {
    async query(sql, params) {
      const s = String(sql);
      if (s.includes('FROM admins')) {
        return [params[0] === 'owner@example.com'
          ? [{ id: 1, email: 'owner@example.com', password: shopHash, role: 'owner', role_id: null, display_name: 'Owner' }]
          : []];
      }
      if (s.includes('FROM roles')) return [[]];
      return [[]];
    },
  };

  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'test-secret', sessionSecret: 'test-session',
    shopDb, uploadDir,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  function client() {
    let cookie = '';
    async function req(method, urlPath, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      if (cookie) headers.Cookie = cookie;
      let body;
      if (o.form) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(o.form).toString();
      } else if (o.raw) {
        body = o.raw;
        if (o.contentType) headers['Content-Type'] = o.contentType;
      }
      const res = await fetch(base + urlPath, {
        method, headers, body, redirect: 'manual',
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const text = await res.text();
      return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
    }
    return { req };
  }
  const csrfOf = (html) => {
    const m = html.match(/name="_csrf" value="([^"]+)"/);
    return m ? m[1] : null;
  };
  async function login(c, email, password) {
    const page = await c.req('GET', '/admin/login');
    return c.req('POST', '/admin/login', {
      form: { _csrf: csrfOf(page.text), email, password },
    });
  }
  async function settings(c, hash) {
    return c.req('GET', '/admin/settings' + (hash || ''));
  }
  const wrongCode = (secret) => {
    const good = new Set([-30, 0, 30].map((d) => twofa.totp(secret, { time: Date.now() + d * 1000 })));
    for (const cand of ['000000', '111111', '222222', '333333']) {
      if (!good.has(cand)) return cand;
    }
    return '999999';
  };

  console.log('Settings sections (no tab pills) + branding defaults');
  const owner = client();
  let r = await login(owner, 'owner@example.com', 'owner-pass-123');
  check('owner password login (no 2FA yet) redirects to inbox',
    r.status === 302 && r.location === '/admin', `${r.status} ${r.location}`);
  r = await settings(owner);
  check('settings renders Branding section, no tab pills row', !r.text.includes('data-settings-tab')
    && !r.text.includes('chat-settings-tablist')
    && r.text.includes('data-settings-panel="branding"')
    && r.text.includes('/admin/settings#branding'));
  check('settings renders Security section via menubar link', r.text.includes('/admin/settings#security')
    && r.text.includes('data-settings-panel="security"')
    && r.text.includes('two-factor authentication (2FA)'));
  check('security shows enable step 1 + password confirm',
    r.text.includes('Enable two-factor authentication')
    && r.text.includes('/admin/settings/security/two-factor/start'));
  check('branding shows default mark + upload form',
    r.text.includes('No logo uploaded yet')
    && r.text.includes('/admin/settings/branding/logo')
    && r.text.includes('image/png,image/jpeg,image/webp'));
  check('agents list shows 2FA off pill', r.text.includes('2FA off'));
  let csrf = csrfOf(r.text);

  console.log('Logo upload / serve / config / remove');
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 7),
  ]);
  function multipart(fields, filename, data, type) {
    const boundary = '----testboundary1234';
    const chunks = [];
    for (const [k, v] of Object.entries(fields || {})) {
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`));
    chunks.push(data);
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    return { raw: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
  }
  // SVG refused
  let up = multipart({ brand_name: 'My Shop Chat' }, 'logo.svg',
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml');
  r = await owner.req('POST', `/admin/settings/branding/logo?_csrf=${csrf}`, up);
  check('SVG logo refused with safety message',
    r.status === 302 && decodeURIComponent(r.location || '').includes('SVG is not accepted'),
    r.location);
  // Oversize refused
  up = multipart({}, 'logo.png', Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024, 1)]), 'image/png');
  r = await owner.req('POST', `/admin/settings/branding/logo?_csrf=${csrf}`, up);
  check('oversize logo refused', r.status === 302
    && decodeURIComponent(r.location || '').includes('Maximum size is 2 MB'), r.location);
  // Real PNG + brand name
  up = multipart({ brand_name: 'My Shop Chat' }, 'logo.png', png, 'image/png');
  r = await owner.req('POST', `/admin/settings/branding/logo?_csrf=${csrf}`,
    { ...up, headers: { Accept: 'application/json' } });
  const logoJson = JSON.parse(r.text || '{}');
  check('PNG logo upload ok', r.status === 200 && /^\/branding\/[a-f0-9]{32}\.png$/.test(logoJson.logoUrl || ''), r.text);
  const logoUrl = logoJson.logoUrl;
  r = await client().req('GET', logoUrl);
  check('logo served publicly as image/png',
    r.status === 200 && (r.headers.get('content-type') || '').includes('image/png'));
  r = await client().req('GET', '/branding/..%2f..%2fserver.js');
  check('logo route refuses traversal', r.status === 404);
  r = await client().req('GET', '/api/config');
  const cfg = JSON.parse(r.text).config;
  check('config API carries logo + brand name',
    cfg.logoUrl === logoUrl && cfg.brandName === 'My Shop Chat'
    && cfg.branding && cfg.branding.logoUrl === logoUrl, r.text.slice(0, 300));
  r = await settings(owner, '#branding');
  check('settings preview shows logo + name',
    r.text.includes(logoUrl) && r.text.includes('My Shop Chat')
    && r.text.includes('Remove logo (reset to default)'));
  check('console menubar shows logo + brand name',
    r.text.includes('admin-logo-img') && r.text.includes('My Shop Chat'));
  csrf = csrfOf(r.text);
  r = await client().req('GET', '/admin/login');
  check('login page shows logo + brand name',
    r.text.includes(logoUrl) && r.text.includes('My Shop Chat'));
  // Widget surfaces (static files)
  const widgetEjs = fs.readFileSync(path.join(__dirname, '..', 'views/partials/live-chat-widget.ejs'), 'utf8');
  const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public/js/live-chat.js'), 'utf8');
  check('widget header has logo img + home name hooks',
    widgetEjs.includes('id="glc-brand-logo"') && widgetEjs.includes('id="glc-home-name"'));
  check('widget applies logoUrl/brandName from config',
    widgetJs.includes('cfg.logoUrl') && widgetJs.includes('cfg.brandName')
    && widgetJs.includes('glc-brand-logo'));
  // Remove -> defaults back
  r = await owner.req('POST', '/admin/settings/branding/logo/remove', { form: { _csrf: csrf } });
  check('logo remove redirects to branding', r.status === 302 && (r.location || '').includes('#branding'));
  r = await client().req('GET', '/api/config');
  check('config logo null after remove', JSON.parse(r.text).config.logoUrl === null);
  r = await client().req('GET', logoUrl);
  check('removed logo file gone', r.status === 404);
  // Brand name reset to blank -> defaults
  r = await settings(owner);
  csrf = csrfOf(r.text);
  await owner.req('POST', '/admin/settings/branding/name', { form: { _csrf: csrf, brand_name: '' } });
  r = await client().req('GET', '/api/config');
  check('blank brand name = widget shop name default',
    JSON.parse(r.text).config.brandName === 'Goince');

  console.log('2FA enable flow');
  r = await settings(owner, '#security');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/security/two-factor/start', {
    form: { _csrf: csrf, password: 'wrong-pass' },
  });
  check('start with wrong password refused',
    decodeURIComponent(r.location || '').includes('password is not correct'), r.location);
  r = await settings(owner, '#security');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/security/two-factor/start', {
    form: { _csrf: csrf, password: 'owner-pass-123' },
  });
  check('start redirects to security', (r.location || '').includes('#security'));
  r = await settings(owner, '#security');
  const secretMatch = r.text.match(/id="chat-2fa-secret">([A-Z2-7 ]+)</);
  const secret = secretMatch ? secretMatch[1].replace(/\s+/g, '') : '';
  check('setup shows secret key (manual entry, no QR dep)', secret.length >= 26, secret);
  check('setup shows scannable QR code svg', r.text.includes('chat-2fa-qr') && r.text.includes('QR code for authenticator setup'));
  check('setup shows copyable otpauth link',
    r.text.includes('otpauth://totp/Goince%20Live%20Chat:owner%40example.com?secret=' + secret));
  check('secret not yet enabled in DB', !db.st.agents[0].two_factor_enabled);
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/security/two-factor/confirm', {
    form: { _csrf: csrf, code: wrongCode(secret) },
  });
  check('confirm with wrong code refused, still off',
    decodeURIComponent(r.location || '').includes('not correct')
    && !db.st.agents[0].two_factor_enabled, r.location);
  r = await settings(owner, '#security');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/security/two-factor/confirm', {
    form: { _csrf: csrf, code: twofa.totp(secret) },
  });
  check('confirm with app code enables', (r.location || '').includes('saved=1')
    && Number(db.st.agents[0].two_factor_enabled) === 1);
  r = await settings(owner, '#security');
  const codes = [...r.text.matchAll(/<li><code>(\d{4}-\d{4})<\/code><\/li>/g)].map((m) => m[1]);
  check('10 backup codes shown once', codes.length === 10, String(codes.length));
  check('backup codes copy + download offered',
    r.text.includes('chat-2fa-copy-codes') && r.text.includes('Download (.txt)'));
  check('backup codes stored hashed only',
    db.st.agents[0].two_factor_backup_codes
    && !codes.some((c) => db.st.agents[0].two_factor_backup_codes.includes(c)));
  check('security shows ON + codes left',
    r.text.includes('2FA is ON for your account') && r.text.includes('10 backup code(s)'));
  r = await settings(owner, '#security');
  check('backup codes not shown again', ![...r.text.matchAll(/<li><code>(\d{4}-\d{4})<\/code><\/li>/g)].length);
  check('agents list shows 2FA on pill', r.text.includes('2FA on'));

  console.log('Login step 2 + backup code one-time');
  await owner.req('GET', '/admin/logout');
  r = await login(owner, 'owner@example.com', 'owner-pass-123');
  check('password login now asks step 2 (no inbox yet)',
    r.status === 200 && r.text.includes('Step 2 of 2')
    && r.text.includes('chat-2fa-code') && r.text.includes('Use a backup code instead'));
  check('step 2 has six-digit boxes script', r.text.includes('chat-2fa-digits'));
  r = await owner.req('GET', '/admin');
  check('no session before code (inbox redirects to login)',
    r.status === 302 && (r.location || '').includes('/admin/login'));
  // Use a backup code
  r = await owner.req('GET', '/admin/login/two-factor');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/login/two-factor', {
    form: { _csrf: csrf, backup_code: codes[0] },
  });
  check('backup code signs in', r.status === 302 && r.location === '/admin', `${r.status} ${r.location}`);
  await owner.req('GET', '/admin/logout');
  r = await login(owner, 'owner@example.com', 'owner-pass-123');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/login/two-factor', {
    form: { _csrf: csrf, backup_code: codes[0] },
  });
  check('same backup code cannot be reused',
    r.status === 200 && r.text.includes('That code is not correct'));
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/login/two-factor', {
    form: { _csrf: csrf, code: twofa.totp(secret) },
  });
  check('app code signs in after backup refusal', r.status === 302 && r.location === '/admin');

  console.log('Shop-password sign-in cannot bypass 2FA');
  await owner.req('GET', '/admin/logout');
  r = await login(owner, 'owner@example.com', 'shop-pass-123');
  check('shop password still asks step 2', r.status === 200 && r.text.includes('Step 2 of 2'));
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/login/two-factor', {
    form: { _csrf: csrf, code: twofa.totp(secret) },
  });
  check('shop sign-in + code signs in', r.status === 302 && r.location === '/admin');

  console.log('Regenerate backup codes');
  r = await settings(owner, '#security');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/security/two-factor/backup-codes/regenerate', {
    form: { _csrf: csrf, password: 'shop-pass-123', code: twofa.totp(secret) },
  });
  check('regenerate with shop password + code ok', (r.location || '').includes('saved=1'), r.location);
  r = await settings(owner, '#security');
  const codes2 = [...r.text.matchAll(/<li><code>(\d{4}-\d{4})<\/code><\/li>/g)].map((m) => m[1]);
  check('regenerate shows 10 new codes', codes2.length === 10
    && !codes2.includes(codes[1]));

  console.log('Disable with password + code');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/security/two-factor/disable', {
    form: { _csrf: csrf, password: 'wrong', code: twofa.totp(secret), confirm_disable: '1' },
  });
  check('disable wrong password refused, still on',
    decodeURIComponent(r.location || '').includes('password is not correct')
    && Number(db.st.agents[0].two_factor_enabled) === 1);
  r = await settings(owner, '#security');
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/security/two-factor/disable', {
    form: { _csrf: csrf, password: 'owner-pass-123', code: twofa.totp(secret), confirm_disable: '1' },
  });
  check('disable password+code turns off',
    Number(db.st.agents[0].two_factor_enabled) === 0
    && !db.st.agents[0].two_factor_secret);
  await owner.req('GET', '/admin/logout');
  r = await login(owner, 'owner@example.com', 'owner-pass-123');
  check('login back to password only', r.status === 302 && r.location === '/admin');

  console.log('Lockout: 5 wrong codes = 10 minutes');
  // Re-enable quickly via lib (setup flow already proven above).
  const secret2 = twofa.generateSecret();
  const setup2 = await twofa.confirmTwoFactorSetup(db, 1, secret2, twofa.totp(secret2));
  check('re-enable via lib for lockout test', setup2.ok);
  await owner.req('GET', '/admin/logout');
  r = await login(owner, 'owner@example.com', 'owner-pass-123');
  for (let i = 0; i < 5; i++) {
    csrf = csrfOf(r.text);
    r = await owner.req('POST', '/admin/login/two-factor', {
      form: { _csrf: csrf, code: wrongCode(secret2) },
    });
  }
  check('5th wrong code locks', r.text.includes('locked')
    && db.st.agents[0].two_factor_locked_until
    && new Date(db.st.agents[0].two_factor_locked_until).getTime() > Date.now() + 9 * 60 * 1000);
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/login/two-factor', {
    form: { _csrf: csrf, code: twofa.totp(secret2) },
  });
  check('correct code refused while locked',
    r.status === 200 && r.text.includes('locked'));
  // Unlock as time passing would, then sign in + disable for cleanliness.
  db.st.agents[0].two_factor_locked_until = new Date(Date.now() - 1000);
  db.st.agents[0].two_factor_failed_attempts = 0;
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/login/two-factor', {
    form: { _csrf: csrf, code: twofa.totp(secret2) },
  });
  check('after lock expiry app code signs in', r.status === 302 && r.location === '/admin');

  console.log('Non-owner agent manages own 2FA');
  const agent = client();
  r = await login(agent, 'agent@example.com', 'agent-pass-123');
  check('agent login ok', r.status === 302);
  r = await settings(agent, '#security');
  check('agent sees Security section + own enable form',
    r.text.includes('data-settings-panel="security"')
    && r.text.includes('agent@example.com')
    && r.text.includes('Enable two-factor authentication'));
  check('agent read-only script exempts security section',
    r.text.includes("data-agent-allowed") && !r.text.includes('data-settings-tab'));
  csrf = csrfOf(r.text);
  r = await agent.req('POST', '/admin/settings/security/two-factor/start', {
    form: { _csrf: csrf, password: 'agent-pass-123' },
  });
  r = await settings(agent, '#security');
  const agentSecret = (r.text.match(/id="chat-2fa-secret">([A-Z2-7 ]+)</) || [])[1];
  check('agent setup secret shown', !!agentSecret);
  csrf = csrfOf(r.text);
  await agent.req('POST', '/admin/settings/security/two-factor/confirm', {
    form: { _csrf: csrf, code: twofa.totp(agentSecret.replace(/\s+/g, '')) },
  });
  check('agent 2FA enabled on own row only',
    Number(db.st.agents[1].two_factor_enabled) === 1);
  // Agent cannot change branding (owner only)
  r = await settings(agent, '#branding');
  csrf = csrfOf(r.text);
  r = await agent.req('POST', '/admin/settings/branding/name', {
    form: { _csrf: csrf, brand_name: 'Hacked' },
  });
  check('agent branding change refused (owner only)', r.status === 403, String(r.status));
  // Owner rescue reset for a locked-out agent
  r = await settings(owner, '#agents');
  check('agents list offers Reset 2FA for enabled agent', r.text.includes('Reset 2FA'));
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/settings/agents/2/two-factor/reset', { form: { _csrf: csrf } });
  check('owner reset clears agent 2FA',
    r.status === 302 && Number(db.st.agents[1].two_factor_enabled) === 0
    && !db.st.agents[1].two_factor_secret);

  server.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('FAILURES:', failures.join('; '));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
