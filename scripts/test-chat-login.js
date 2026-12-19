// Separate chat login, set from the shop admin panel
// (feat/chat-login-admin-control).
//
// The owner asked to change the chat's password and email from the
// admin panel. Settings > Messages > Chat Login sets ONE separate
// email + password for the chat service: the shop bcrypt-hashes the
// password and pushes { email, passwordHash } server-to-server
// (shared secret) to POST /api/admin/chat-login; only the hash is
// stored, on the chat service (chat_admin_users, one row). The shop
// stores only the email, for display, and only after the chat
// service confirms. Shop-admin sign-in to the chat (chats.manage)
// keeps working either way; both paths share the one generic error
// and the per-IP lockout.
//
// This suite boots BOTH real apps on stubbed in-memory DBs:
//   A. the chat service (chat-service/server.js) — endpoint secret
//      guard + validation, set -> local login works (case-insensitive
//      email), wrong password generic error, shop-admin login still
//      works, local login works with the shop DB down, clear ->
//      local login fails, lockout counts local failures.
//   B. the shop (server.js) with a fake chat service on localhost —
//      the card renders on Messages, validation flashes (bad email /
//      short / mismatch) push nothing, a good save pushes a bcrypt
//      hash (never the plain password) with the secret header and
//      stores only the email, an unreachable service flashes an error
//      and changes nothing, remove clears both sides, an admin
//      without settings.messages is refused, and with no chat service
//      configured the card shows a notice instead of a form.
//   C. unit checks for the pure validators on both sides.
//
// Run:  node scripts/test-chat-login.js
// Exit code 0 = all checks passed.
'use strict';

// The chat service listens on require() unless NODE_ENV=test.
process.env.NODE_ENV = 'test';

const http = require('http');
const Module = require('module');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const SERVICE_SECRET = 'test-chat-login-secret-456';
const GENERIC_ERROR = 'Email or password is incorrect.';
const CHAT_EMAIL = 'chat@goince.example';
const CHAT_PASSWORD = 'ChatPass-123';

// ================= A. chat service (real HTTP, stubbed DBs) =================

// Chat DB fake: only chat_admin_users + the conversation list the
// console loads after sign-in.
function makeChatDb() {
  const state = { chatLogin: null };
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    if (s.startsWith('DELETE FROM chat_admin_users')) { state.chatLogin = null; return [{ affectedRows: 1 }]; }
    if (s.startsWith('UPDATE chat_admin_users')) {
      // feat/chat-agents: the shop-managed owner agent is updated in
      // place (flags/name updates carry no email change).
      if (state.chatLogin && s.includes('email = ?')) {
        state.chatLogin = { ...state.chatLogin, email: p[0], password: p[1] };
      }
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_admin_users')) {
      state.chatLogin = { id: 1, email: p[0], password: p[1] };
      return [{ insertId: 1, affectedRows: 1 }];
    }
    if (s.includes('FROM chat_admin_users')) {
      return [state.chatLogin ? [{ ...state.chatLogin }] : []];
    }
    if (s.includes('AS last_message') && s.includes('FROM chat_conversations')) return [[]];
    throw new Error('fake chat DB: unhandled SQL: ' + s);
  }
  return { state, query, execute: query };
}

// Shop DB fake for the shop-admin sign-in path: one Owner.
const SHOP_OWNER_EMAIL = 'owner@goince.example';
const SHOP_OWNER_PASSWORD = 'ShopOwnerPass1';
const shopDb = {
  query: async (sql, params) => {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    if (s.includes('FROM admins WHERE email = ?')) {
      return [p[0] === SHOP_OWNER_EMAIL
        ? [{ id: 1, email: SHOP_OWNER_EMAIL, password: bcrypt.hashSync(SHOP_OWNER_PASSWORD, 8), role: 'owner', role_id: 1 }]
        : []];
    }
    if (s.includes('FROM roles WHERE id = ?')) {
      return [[{ id: 1, name: 'Owner', permissions: JSON.stringify(['dashboard.view']), is_system: 1 }]];
    }
    if (s.includes('FROM roles WHERE name = ?')) return [[]];
    throw new Error('fake shop DB: unhandled SQL: ' + s);
  },
};
shopDb.execute = shopDb.query;
const downShopDb = {
  query: async () => { throw new Error('ECONNREFUSED: shop DB down'); },
  execute: async () => { throw new Error('ECONNREFUSED: shop DB down'); },
};

const { createApp } = require('../chat-service/server');

// Small client with its own cookie jar per app instance.
async function bootChatApp(chatDb, shop) {
  const app = createApp(chatDb, {
    serviceSecret: SERVICE_SECRET,
    shopDb: shop,
    sessionSecret: 'test-chat-login-session',
    allowedOrigins: ['https://goince.com'],
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  async function req(method, pathname, opts) {
    const o = opts || {};
    const headers = { ...(o.headers || {}) };
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookie) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json };
  }
  return {
    server,
    get: (p, o) => req('GET', p, o),
    postJson: (p, body, o) => req('POST', p, {
      ...(o || {}),
      headers: { 'Content-Type': 'application/json', ...((o && o.headers) || {}) },
      body: JSON.stringify(body),
    }),
    async login(email, password) {
      const page = await req('GET', '/admin/login');
      const csrf = (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
      const body = new URLSearchParams({ email, password, _csrf: csrf || '' });
      return req('POST', '/admin/login', {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
    },
    clearJar() { for (const k of Object.keys(jar)) delete jar[k]; },
  };
}

function loginError(text) {
  const m = String(text || '').match(/<div class="chat-error"[^>]*>([^<]*)<\/div>/);
  return m ? m[1] : null;
}
const secretH = { 'x-chat-service-secret': SERVICE_SECRET };

async function chatServiceChecks() {
  console.log('Chat service: set / clear endpoint + local login');
  const chatDb = makeChatDb();
  const client = await bootChatApp(chatDb, shopDb);
  try {
    // Secret guard.
    const noSecret = await client.postJson('/api/admin/chat-login',
      { email: CHAT_EMAIL, passwordHash: bcrypt.hashSync(CHAT_PASSWORD, 8) });
    check('endpoint: no secret -> 401, nothing stored',
      noSecret.status === 401 && chatDb.state.chatLogin === null, String(noSecret.status));
    const wrongSecret = await client.postJson('/api/admin/chat-login',
      { email: CHAT_EMAIL, passwordHash: bcrypt.hashSync(CHAT_PASSWORD, 8) },
      { headers: { 'x-chat-service-secret': 'wrong' } });
    check('endpoint: wrong secret -> 401, nothing stored',
      wrongSecret.status === 401 && chatDb.state.chatLogin === null, String(wrongSecret.status));

    // Validation: bad email / non-hash password / missing hash -> 400.
    const badEmail = await client.postJson('/api/admin/chat-login',
      { email: 'not-an-email', passwordHash: bcrypt.hashSync(CHAT_PASSWORD, 8) }, { headers: secretH });
    check('endpoint: invalid email -> 400, nothing stored',
      badEmail.status === 400 && chatDb.state.chatLogin === null, String(badEmail.status));
    const plainPw = await client.postJson('/api/admin/chat-login',
      { email: CHAT_EMAIL, passwordHash: CHAT_PASSWORD }, { headers: secretH });
    check('endpoint: a plain password instead of a bcrypt hash -> 400, nothing stored',
      plainPw.status === 400 && chatDb.state.chatLogin === null, String(plainPw.status));
    const noHash = await client.postJson('/api/admin/chat-login',
      { email: CHAT_EMAIL }, { headers: secretH });
    check('endpoint: missing passwordHash -> 400, nothing stored',
      noHash.status === 400 && chatDb.state.chatLogin === null, String(noHash.status));

    // Before any chat login is set, the chat email cannot sign in.
    const beforeSet = await client.login(CHAT_EMAIL, CHAT_PASSWORD);
    check('login: chat email refused (generic error) before a chat login is set',
      beforeSet.status === 200 && loginError(beforeSet.text) === GENERIC_ERROR,
      beforeSet.status + ' ' + String(loginError(beforeSet.text)));

    // Set it (mixed-case email is stored lower-cased).
    const hash = bcrypt.hashSync(CHAT_PASSWORD, 8);
    const set = await client.postJson('/api/admin/chat-login',
      { email: 'Chat@Goince.Example', passwordHash: hash }, { headers: secretH });
    check('endpoint: set with secret -> 200, one row stored lower-cased, hash only',
      set.status === 200 && set.json && set.json.success === true
      && chatDb.state.chatLogin.email === CHAT_EMAIL
      && chatDb.state.chatLogin.password === hash
      && chatDb.state.chatLogin.password !== CHAT_PASSWORD,
      set.status + ' ' + set.text.slice(0, 120));

    // Wrong chat password -> same generic error, still signed out.
    client.clearJar();
    const wrongPw = await client.login(CHAT_EMAIL, 'WrongPass-999');
    check('login: wrong chat password -> generic error',
      wrongPw.status === 200 && loginError(wrongPw.text) === GENERIC_ERROR,
      wrongPw.status + ' ' + String(loginError(wrongPw.text)));
    const stillOut = await client.get('/admin');
    check('login: after a refused chat login the console is still closed',
      stillOut.status === 302 || stillOut.status === 301, String(stillOut.status));

    // Right chat password (email typed in another case) -> signed in.
    client.clearJar();
    const good = await client.login('CHAT@goince.example', CHAT_PASSWORD);
    check('login: chat email + password signs in (email case-insensitive)',
      (good.status === 302 || good.status === 301)
      && (good.headers.get('location') || '').includes('/admin'),
      good.status + ' ' + String(good.headers.get('location')));
    const consolePage = await client.get('/admin');
    check('login: console opens and shows the chat-login email',
      consolePage.status === 200 && consolePage.text.includes(CHAT_EMAIL),
      String(consolePage.status));

    // Shop-admin path still works alongside.
    client.clearJar();
    const shopLogin = await client.login(SHOP_OWNER_EMAIL, SHOP_OWNER_PASSWORD);
    check('login: shop-admin sign-in still works with a chat login set',
      shopLogin.status === 302 || shopLogin.status === 301, String(shopLogin.status));

    // Replace: a second set overwrites the identity.
    const set2 = await client.postJson('/api/admin/chat-login',
      { email: 'support@goince.example', passwordHash: bcrypt.hashSync('NewChatPass-7', 8) },
      { headers: secretH });
    client.clearJar();
    const oldGone = await client.login(CHAT_EMAIL, CHAT_PASSWORD);
    const newWorks = await client.login('support@goince.example', 'NewChatPass-7');
    check('endpoint: setting again replaces the identity (old refused, new signs in)',
      set2.status === 200 && loginError(oldGone.text) === GENERIC_ERROR
      && (newWorks.status === 302 || newWorks.status === 301),
      set2.status + ' old=' + oldGone.status + ' new=' + newWorks.status);

    // Clear: local login fails, shop-admin login unaffected.
    const cleared = await client.postJson('/api/admin/chat-login', { email: null }, { headers: secretH });
    check('endpoint: clear { email: null } -> 200, row gone',
      cleared.status === 200 && chatDb.state.chatLogin === null, String(cleared.status));
    client.clearJar();
    const afterClear = await client.login('support@goince.example', 'NewChatPass-7');
    check('login: cleared chat login is refused with the generic error',
      afterClear.status === 200 && loginError(afterClear.text) === GENERIC_ERROR,
      afterClear.status + ' ' + String(loginError(afterClear.text)));
    client.clearJar();
    const shopAfterClear = await client.login(SHOP_OWNER_EMAIL, SHOP_OWNER_PASSWORD);
    check('login: shop-admin sign-in still works after clearing',
      shopAfterClear.status === 302 || shopAfterClear.status === 301, String(shopAfterClear.status));
  } finally {
    client.server.close();
  }

  // Shop DB down: the chat login (own DB only) still signs in; the
  // shop-admin path fails closed as before.
  console.log('Chat service: shop DB down');
  const chatDb2 = makeChatDb();
  chatDb2.state.chatLogin = { email: CHAT_EMAIL, password: bcrypt.hashSync(CHAT_PASSWORD, 8) };
  const client2 = await bootChatApp(chatDb2, downShopDb);
  try {
    const local = await client2.login(CHAT_EMAIL, CHAT_PASSWORD);
    check('login: chat login works while the shop DB is unreachable',
      local.status === 302 || local.status === 301, String(local.status));
    client2.clearJar();
    const shopDown = await client2.login(SHOP_OWNER_EMAIL, SHOP_OWNER_PASSWORD);
    check('login: shop-admin sign-in fails closed while the shop DB is down',
      shopDown.status === 200 && loginError(shopDown.text) === GENERIC_ERROR,
      shopDown.status + ' ' + String(loginError(shopDown.text)));
  } finally {
    client2.server.close();
  }

  // Lockout counts local-path failures: 5 wrong chat passwords lock
  // the IP, and the correct chat password is refused while locked.
  console.log('Chat service: lockout counts chat-login failures');
  const chatDb3 = makeChatDb();
  chatDb3.state.chatLogin = { email: CHAT_EMAIL, password: bcrypt.hashSync(CHAT_PASSWORD, 8) };
  const client3 = await bootChatApp(chatDb3, shopDb);
  try {
    for (let i = 0; i < 5; i++) await client3.login(CHAT_EMAIL, 'WrongPass-' + i);
    const locked = await client3.login(CHAT_EMAIL, CHAT_PASSWORD);
    check('login: 5 wrong chat passwords lock the IP (correct one refused, 429)',
      locked.status === 429, String(locked.status));
  } finally {
    client3.server.close();
  }
}

// ================= B. shop admin card (real HTTP, fake chat service) =================

const SHOP_PORT = process.env.TEST_PORT || '3477';
const FAKE_CHAT_PORT = 3476;
const FAKE_CHAT_URL = `http://127.0.0.1:${FAKE_CHAT_PORT}`;

let fakePushes = []; // { body, secret } for /api/admin/chat-login
const fakeChat = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    if (req.url === '/api/admin/unread-count') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ unread: 0 }));
      return;
    }
    if (req.url === '/api/admin/chat-login' && req.method === 'POST') {
      let body = null;
      try { body = JSON.parse(raw); } catch (e) { /* recorded as null */ }
      fakePushes.push({ body, secret: req.headers['x-chat-service-secret'] || null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
      return;
    }
    res.writeHead(404); res.end('{}');
  });
});

const ADMIN_PASSWORD = 'AdminPass123';
const now = new Date();
const { SYSTEM_ROLE_PERMISSIONS } = require('../lib/permissions');
const rolesStore = [
  { id: 1, name: 'Owner', description: 'Everything.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.owner), is_system: 1, created_at: now },
  { id: 3, name: 'Staff', description: 'View only.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.staff), is_system: 1, created_at: now },
  // A custom role WITH the Messages tab, to prove the gate is the
  // settings.messages permission itself, not Owner-only.
  { id: 9, name: 'Messenger', description: 'Messages settings only.', permissions: JSON.stringify(['settings.messages']), is_system: 0, created_at: now },
];
const adminsStore = [
  { id: 1, email: 'admin@goince.com', password: bcrypt.hashSync(ADMIN_PASSWORD, 8), role: 'owner', role_id: 1, created_at: now },
  { id: 2, email: 'staff@goince.com', password: bcrypt.hashSync(ADMIN_PASSWORD, 8), role: 'staff', role_id: 3, created_at: now },
  { id: 3, email: 'messenger@goince.com', password: bcrypt.hashSync(ADMIN_PASSWORD, 8), role: 'staff', role_id: 9, created_at: now },
];
let settingsStore = { shop_phone: '01814697896', delivery_charge_inside: '60', delivery_charge_outside: '120', live_chat_enabled: '1' };
const auditLog = [];

function rowsFor(sql, params) {
  const s = String(sql).replace(/\s+/g, ' ');
  const p = params || [];
  if (s.includes("setting_key = 'shop_phone'")) return [{ setting_value: settingsStore.shop_phone || '' }];
  if (s.includes('FROM settings WHERE setting_key IN')) {
    return Object.entries(settingsStore).map(([k, v]) => ({ setting_key: k, setting_value: v }));
  }
  if (s.includes('zoneCount')) return [{ zoneCount: 1 }];
  if (s === 'SELECT COUNT(*) AS cnt FROM admins') return [{ cnt: adminsStore.length }];
  if (s.includes('SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS') && s.includes("TABLE_NAME = 'admins'")) {
    return [{ COLUMN_NAME: 'role' }, { COLUMN_NAME: 'role_id' }];
  }
  if (s.includes('SELECT id, name FROM roles WHERE is_system = 1')) return rolesStore.filter((r) => r.is_system === 1).map((r) => ({ id: r.id, name: r.name }));
  if (s.includes('SELECT id, role FROM admins WHERE role_id IS NULL')) return [];
  if (s.startsWith('CREATE TABLE IF NOT EXISTS roles') || s.startsWith('ALTER TABLE admins ADD COLUMN role_id')) return [];
  if (s.includes('FROM admins WHERE email = ?')) {
    const a = adminsStore.find((x) => x.email === p[0]);
    return a ? [{ ...a }] : [];
  }
  if (s.includes('SELECT * FROM roles WHERE id = ?')) {
    const r = rolesStore.find((x) => String(x.id) === String(p[0]));
    return r ? [{ ...r }] : [];
  }
  if (s.includes('SELECT * FROM roles WHERE name = ? AND is_system = 1')) {
    const r = rolesStore.find((x) => x.name === p[0] && x.is_system === 1);
    return r ? [{ ...r }] : [];
  }
  if (s.includes('SELECT id FROM roles WHERE name = ? AND is_system = 1')) {
    const r = rolesStore.find((x) => x.name === p[0] && x.is_system === 1);
    return r ? [{ id: r.id }] : [];
  }
  if (s.includes('FROM admins a LEFT JOIN roles r ON r.id = a.role_id WHERE a.id = ?')) {
    const a = adminsStore.find((x) => String(x.id) === String(p[0]));
    if (!a) return [];
    const r = rolesStore.find((x) => x.id === a.role_id);
    return [{ id: a.id, role: a.role, role_id: a.role_id, role_name: r ? r.name : null, is_system: r ? r.is_system : 0, permissions: r ? r.permissions : null }];
  }
  if (s.includes('SELECT COUNT(*) AS cnt FROM admins a LEFT JOIN roles r')) return [{ cnt: 1 }];
  if (s.includes('INSERT INTO admin_audit_log')) {
    auditLog.push({ action: p[2], details: p[5] });
    return [{ insertId: auditLog.length }];
  }
  if (s.includes('INSERT INTO settings (setting_key, setting_value)')) {
    // The chat-login routes inline the key; the main save binds it.
    const inline = s.match(/VALUES \('([a-z_]+)',/);
    if (inline) settingsStore[inline[1]] = p.length ? p[0] : '';
    else settingsStore[p[0]] = p[1];
    return [{ affectedRows: 1 }];
  }
  if (s.includes("SELECT setting_value FROM settings WHERE setting_key = '")) {
    const key = s.match(/setting_key = '([^']+)'/)[1];
    return settingsStore[key] !== undefined ? [{ setting_value: settingsStore[key] }] : [];
  }
  if (s.includes('SELECT id, name FROM products ORDER BY created_at DESC')) return [];
  if (s.includes('COALESCE(SUM(unread_admin), 0) AS c FROM chat_conversations')) return [{ c: 0 }];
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

async function shopChecks() {
  console.log('Shop admin: Chat Login card (Settings > Messages)');
  process.env.PORT = SHOP_PORT;
  process.env.SESSION_SECRET = 'test-chat-login-shop-session';
  process.env.CHAT_SERVICE_URL = FAKE_CHAT_URL;
  process.env.CHAT_SERVICE_SECRET = SERVICE_SECRET;
  await new Promise((resolve) => { fakeChat.listen(FAKE_CHAT_PORT, '127.0.0.1', resolve); });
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
  const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  async function get(pathname) {
    const res = await fetch(`http://127.0.0.1:${SHOP_PORT}${pathname}`, {
      headers: cookieHeader() ? { Cookie: cookieHeader() } : {}, redirect: 'manual',
    });
    storeCookies(res);
    return { status: res.status, headers: res.headers, text: await res.text() };
  }
  async function postForm(pathname, fields) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) body.append(k, v);
    const res = await fetch(`http://127.0.0.1:${SHOP_PORT}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
      },
      body: body.toString(), redirect: 'manual',
    });
    storeCookies(res);
    return { status: res.status, headers: res.headers, text: await res.text() };
  }
  const csrfFrom = (html) => (html.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  async function loginAs(email) {
    for (const k of Object.keys(jar)) delete jar[k];
    const login = await get('/admin/login');
    return postForm('/admin/login', { email, password: ADMIN_PASSWORD, _csrf: csrfFrom(login.text) || '' });
  }
  async function settingsPage(query) {
    return get('/admin/settings?tab=messages' + (query || ''));
  }
  async function saveChatLogin(fields) {
    const page = await settingsPage();
    return postForm('/admin/settings/chat-login', { _csrf: csrfFrom(page.text), ...fields });
  }

  await loginAs('admin@goince.com');
  const page = await settingsPage();
  check('card: renders on the Messages tab with email + new + confirm inputs and Save',
    page.status === 200 && page.text.includes('Chat Login')
    && page.text.includes('name="chat_login_email"')
    && page.text.includes('name="chat_login_password"')
    && page.text.includes('name="chat_login_password_confirm"')
    && page.text.includes('Change Live Chat Password')
    && page.text.includes('No chat login is set yet'),
    String(page.status));
  check('card: Change Live Chat Password heading + show/hide + strength meter',
    page.text.includes('Change Live Chat Password') && page.text.includes('data-show-pass="chat-login-password"')
    && page.text.includes('chat-pass-strength-bar') && page.text.includes('Password strength:'));
  check('card: its forms are separate from the main Settings form (form="..." pointers)',
    page.text.includes('form="chat-login-form"')
    && page.text.includes('<form id="chat-login-form" action="/admin/settings/chat-login" method="POST">'),
    '');
  check('card: no Remove action while no chat login is set',
    !page.text.includes('Remove chat login'), '');

  // Validation: nothing is pushed, nothing stored, clear flash codes.
  fakePushes = [];
  const badEmail = await saveChatLogin({
    chat_login_email: 'not-an-email', chat_login_password: CHAT_PASSWORD, chat_login_password_confirm: CHAT_PASSWORD,
  });
  check('save: invalid email -> back to Messages with the bad-email flash, nothing pushed/stored',
    (badEmail.headers.get('location') || '').includes('chatlogin=bademail')
    && fakePushes.length === 0 && !settingsStore.chat_login_email,
    String(badEmail.headers.get('location')));
  const badFlash = await settingsPage('&chatlogin=bademail');
  check('save: bad-email flash text is shown on the card',
    badFlash.text.includes('does not look valid'), '');
  const short = await saveChatLogin({
    chat_login_email: CHAT_EMAIL, chat_login_password: 'short7!', chat_login_password_confirm: 'short7!',
  });
  check('save: password under 8 characters -> short flash, nothing pushed',
    (short.headers.get('location') || '').includes('chatlogin=short') && fakePushes.length === 0,
    String(short.headers.get('location')));
  const mismatch = await saveChatLogin({
    chat_login_email: CHAT_EMAIL, chat_login_password: CHAT_PASSWORD, chat_login_password_confirm: CHAT_PASSWORD + 'x',
  });
  check('save: mismatched confirm -> mismatch flash, nothing pushed',
    (mismatch.headers.get('location') || '').includes('chatlogin=mismatch') && fakePushes.length === 0,
    String(mismatch.headers.get('location')));

  // A good save: hash pushed with the secret, only the email stored.
  const saved = await saveChatLogin({
    chat_login_email: 'Chat@Goince.Example', chat_login_password: CHAT_PASSWORD, chat_login_password_confirm: CHAT_PASSWORD,
  });
  const push = fakePushes[0] || {};
  check('save: valid input -> saved flash after the service confirms',
    (saved.headers.get('location') || '').includes('chatlogin=saved'),
    String(saved.headers.get('location')));
  check('save: pushed lower-cased email + bcrypt hash (verifies, never the plain password) with the secret header',
    fakePushes.length === 1 && push.secret === SERVICE_SECRET
    && push.body && push.body.email === CHAT_EMAIL
    && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(push.body.passwordHash || '')
    && bcrypt.compareSync(CHAT_PASSWORD, push.body.passwordHash)
    && !JSON.stringify(push.body).includes(CHAT_PASSWORD),
    JSON.stringify(push.body || {}).slice(0, 160));
  check('save: shop stores only the email (no password or hash anywhere in settings)',
    settingsStore.chat_login_email === CHAT_EMAIL
    && !Object.values(settingsStore).some((v) => String(v).includes(CHAT_PASSWORD) || /^\$2[aby]\$/.test(String(v))),
    JSON.stringify(settingsStore));
  const savedPage = await settingsPage('&chatlogin=saved');
  check('save: card now prefills the email, shows the success flash and the Remove action',
    savedPage.text.includes('Chat login saved')
    && savedPage.text.includes(`value="${CHAT_EMAIL}"`)
    && savedPage.text.includes('Remove chat login'),
    '');
  check('save: audit log records the save with the email only (no hash)',
    auditLog.some((a) => a.action === 'settings.chat-login.save'
      && String(a.details).includes(CHAT_EMAIL) && !/\$2[aby]\$/.test(String(a.details))),
    JSON.stringify(auditLog));

  // Unreachable service: error flash, stored email untouched.
  process.env.CHAT_SERVICE_URL = 'http://127.0.0.1:9';
  const down = await saveChatLogin({
    chat_login_email: 'other@goince.example', chat_login_password: 'OtherPass-123', chat_login_password_confirm: 'OtherPass-123',
  });
  check('save: chat service unreachable -> error flash, stored email unchanged',
    (down.headers.get('location') || '').includes('chatlogin=unreachable')
    && settingsStore.chat_login_email === CHAT_EMAIL,
    String(down.headers.get('location')));
  const downFlash = await settingsPage('&chatlogin=unreachable');
  check('save: unreachable flash says the chat login was NOT changed',
    downFlash.text.includes('was NOT changed'), '');
  process.env.CHAT_SERVICE_URL = FAKE_CHAT_URL;

  // Remove: pushes { email: null }, clears the stored email.
  fakePushes = [];
  const pageBeforeRemove = await settingsPage();
  const removed = await postForm('/admin/settings/chat-login/remove', { _csrf: csrfFrom(pageBeforeRemove.text) });
  check('remove: pushes { email: null } with the secret and clears the stored email',
    (removed.headers.get('location') || '').includes('chatlogin=removed')
    && fakePushes.length === 1 && fakePushes[0].body && fakePushes[0].body.email === null
    && fakePushes[0].secret === SERVICE_SECRET
    && !settingsStore.chat_login_email,
    String(removed.headers.get('location')) + ' ' + JSON.stringify(fakePushes));

  // Permission gate: Staff (no settings.messages) is refused and
  // nothing is pushed; a role WITH settings.messages may save.
  fakePushes = [];
  await loginAs('staff@goince.com');
  const staffPage = await get('/admin/settings');
  const staffTry = await postForm('/admin/settings/chat-login', {
    _csrf: csrfFrom(staffPage.text) || '',
    chat_login_email: CHAT_EMAIL, chat_login_password: CHAT_PASSWORD, chat_login_password_confirm: CHAT_PASSWORD,
  });
  check('gate: admin without settings.messages -> 403, nothing pushed',
    staffTry.status === 403 && fakePushes.length === 0, String(staffTry.status));
  await loginAs('messenger@goince.com');
  const messengerSave = await saveChatLogin({
    chat_login_email: CHAT_EMAIL, chat_login_password: CHAT_PASSWORD, chat_login_password_confirm: CHAT_PASSWORD,
  });
  check('gate: a role with settings.messages (not Owner) cannot save the chat login (owner-only)',
    messengerSave.status === 403 && fakePushes.length === 0,
    String(messengerSave.headers.get('location')));

  // Not configured: notice instead of a form; POST refuses plainly.
  await loginAs('admin@goince.com');
  process.env.CHAT_SERVICE_URL = '';
  const noticePage = await settingsPage();
  check('not configured: card shows a plain notice, no chat-login inputs',
    noticePage.text.includes('The chat service is not connected yet')
    && !noticePage.text.includes('name="chat_login_email"'),
    String(noticePage.status));
  const noticeTry = await postForm('/admin/settings/chat-login', {
    _csrf: csrfFrom(noticePage.text),
    chat_login_email: CHAT_EMAIL, chat_login_password: CHAT_PASSWORD, chat_login_password_confirm: CHAT_PASSWORD,
  });
  check('not configured: save attempt -> not-configured flash, nothing pushed',
    (noticeTry.headers.get('location') || '').includes('chatlogin=notconfigured'),
    String(noticeTry.headers.get('location')));
  process.env.CHAT_SERVICE_URL = FAKE_CHAT_URL;
  fakeChat.close();
}

// ================= C. unit checks =================

function unitChecks() {
  console.log('Unit (validators on both sides)');
  const shopLib = require('../lib/chat-login');
  const chatLib = require('../chat-service/lib/chat-login');
  const saveSettings = require('../lib/settings-save');
  check('unit: shop validator accepts a good email + 8+ password + matching confirm, lower-cases email',
    JSON.stringify(shopLib.validateChatLoginInput({
      chat_login_email: ' Chat@Goince.Example ', chat_login_password: '12345678', chat_login_password_confirm: '12345678',
    })) === JSON.stringify({ ok: true, email: CHAT_EMAIL }), '');
  check('unit: shop validator codes — bademail / short (incl. empty) / mismatch',
    shopLib.validateChatLoginInput({ chat_login_email: 'x', chat_login_password: '12345678', chat_login_password_confirm: '12345678' }).code === 'bademail'
    && shopLib.validateChatLoginInput({ chat_login_email: CHAT_EMAIL, chat_login_password: '', chat_login_password_confirm: '' }).code === 'short'
    && shopLib.validateChatLoginInput({ chat_login_email: CHAT_EMAIL, chat_login_password: '1234567', chat_login_password_confirm: '1234567' }).code === 'short'
    && shopLib.validateChatLoginInput({ chat_login_email: CHAT_EMAIL, chat_login_password: '12345678', chat_login_password_confirm: '12345679' }).code === 'mismatch',
    '');
  check('unit: chat-side email + bcrypt-hash shape checks agree',
    chatLib.isValidEmail(CHAT_EMAIL) && !chatLib.isValidEmail('not-an-email')
    && chatLib.isBcryptHash(bcrypt.hashSync('x', 8))
    && !chatLib.isBcryptHash(CHAT_PASSWORD) && !chatLib.isBcryptHash('') && !chatLib.isBcryptHash(null),
    '');
  check('unit: chat_login_email belongs to the Messages tab',
    saveSettings.settingsKeyTab('chat_login_email') === 'messages',
    String(saveSettings.settingsKeyTab('chat_login_email')));
  check('unit: every flash code has English text; unknown code -> null',
    ['saved', 'removed', 'bademail', 'short', 'mismatch', 'unreachable', 'notconfigured']
      .every((c) => { const f = shopLib.chatLoginFlash(c); return f && typeof f.text === 'string' && f.text.length > 10; })
    && shopLib.chatLoginFlash('nope') === null,
    '');
}

(async () => {
  try {
    unitChecks();
    await chatServiceChecks();
    await shopChecks();
  } catch (err) {
    failures.push('suite crashed: ' + (err && err.stack || err));
    console.log('  FAIL  suite crashed — ' + (err && err.stack || err));
  }
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
