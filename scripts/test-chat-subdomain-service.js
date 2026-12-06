// Separate live-chat service on chat.goince.com (fix/chat-subdomain-service).
//
// Donal decided (2026-12-06): the chat system lives SEPARATE on
// chat.goince.com with its own database — NOT the built-in in-app chat —
// and replies are given FROM chat.goince.com itself (its own login),
// NOT from goince.com/admin.
//
// This suite boots the real chat service (chat-service/server.js) on a
// stubbed in-memory DB and makes REAL HTTP requests against it. No live
// MySQL, no live subdomain needed.
//
// Checks:
//   1. Health endpoint answers.
//   2. CORS: an allowlisted origin (https://goince.com) gets
//      Access-Control-Allow-Origin; a foreign origin gets none.
//   3. Customer flow: create conversation -> send -> poll sees it;
//      a second identifier sees NOTHING of the first conversation
//      (identifier scoping); message validation (empty / too long).
//   4. Admin JSON API: no secret -> 401, wrong secret -> 401; with the
//      secret the list sees the conversation, unread-count is right,
//      and mark-read clears it.
//   5. Admin UI login (shop admin accounts, chats.manage-gated): no
//      session -> /admin redirects to /admin/login; wrong password,
//      unknown email, a shop admin WITHOUT chats.manage, and a shop
//      DB that is unreachable are ALL refused with the SAME generic
//      error; 5 wrong tries lock the IP out (correct password refused
//      while locked); a shop admin whose role HAS chats.manage (via
//      role_id, via the legacy role string, and the Owner-always-all
//      rule) signs in, opens the conversation list and the reply
//      view, posts a reply, and the CUSTOMER poll then sees the admin
//      reply. Reply view auto-refresh polls every 10s with a
//      visibility guard.
//   6. Migration: rows copy from the shop DB into the chat DB, a second
//      run copies nothing (idempotent), and empty shop tables are a
//      safe no-op.
//   7. Source: the service has its own package.json / .env.example with
//      NO real secrets (placeholders only), the README documents the
//      deploy (subdomain, second Node app, DB + env var names), the
//      login is documented as the existing shop admin password,
//      chats.manage-gated, and the .env.example lists the SHOP_DB_*
//      runtime vars (the old env-hash login is gone everywhere).
//   8. Env-hash removal + mirror: no CHAT_ADMIN_* string anywhere in
//      the service, and the chat service's frozen legacy role sets
//      match the shop's lib/permissions.js exactly (no drift).
//   9. Launcher simulation: required as a module (the way LiteSpeed's
//      lsnode.js loads it — NOT as the main script), the service
//      actually listens and GET /health answers; the child process
//      stays alive instead of exiting at once.
//
// Run:  node scripts/test-chat-subdomain-service.js
// Exit code 0 = all checks passed.
'use strict';

// The chat service listens on require() unless NODE_ENV=test (its
// LiteSpeed launcher loads it as a module — see
// chat-service/server.js). The suites require the file for
// createApp(), so test mode must be set BEFORE that require below.
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const Module = require('module');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// ---------- in-memory fake DB (mysql2 promise shape: query -> [rows]) ----------
const store = { conversations: [], messages: [], nextConv: 1, nextMsg: 1 };
function resetStore() {
  store.conversations = [];
  store.messages = [];
  store.nextConv = 1;
  store.nextMsg = 1;
}
function convRow(c) { return { ...c }; }
function msgRow(m) { return { ...m }; }

async function fakeQuery(sql, params) {
  const s = String(sql).replace(/\s+/g, ' ');
  const p = params || [];
  // --- conversations ---
  if (s.includes('FROM chat_conversations WHERE chat_identifier = ?')) {
    const c = store.conversations.find((x) => x.chat_identifier === p[0]);
    return [c ? [convRow(c)] : []];
  }
  if (s.includes('FROM chat_conversations WHERE id = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[0]));
    return [c ? [convRow(c)] : []];
  }
  if (s.includes('AS last_message') && s.includes('FROM chat_conversations')) {
    const rows = [...store.conversations]
      .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at))
      .map((c) => {
        const last = [...store.messages]
          .filter((m) => m.conversation_id === c.id)
          .sort((a, b) => b.id - a.id)[0];
        return { ...convRow(c), last_message: last ? last.message : null };
      });
    return [rows];
  }
  if (s.startsWith('SELECT * FROM chat_conversations ORDER BY last_message_at DESC')) {
    return [[...store.conversations]
      .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at))
      .map(convRow)];
  }
  if (s.startsWith('INSERT INTO chat_conversations (chat_identifier, customer_name, user_id)')) {
    const c = {
      id: store.nextConv++, chat_identifier: p[0], customer_name: p[1] || 'Guest',
      user_id: p[2] || null, created_at: new Date(), last_message_at: new Date(), unread_admin: 0,
    };
    store.conversations.push(c);
    return [{ insertId: c.id, affectedRows: 1 }];
  }
  if (s.startsWith('INSERT INTO chat_conversations (chat_identifier, customer_name)')) {
    const c = {
      id: store.nextConv++, chat_identifier: p[0], customer_name: p[1] || 'Guest',
      user_id: null, created_at: new Date(), last_message_at: new Date(), unread_admin: 0,
    };
    store.conversations.push(c);
    return [{ insertId: c.id, affectedRows: 1 }];
  }
  if (s.includes('SET last_message_at = NOW(), unread_admin = unread_admin + 1 WHERE id = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[0]));
    if (c) { c.unread_admin += 1; c.last_message_at = new Date(); }
    return [{ affectedRows: c ? 1 : 0 }];
  }
  if (s.includes('SET unread_admin = 0 WHERE id = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[0]));
    if (c) c.unread_admin = 0;
    return [{ affectedRows: c ? 1 : 0 }];
  }
  if (s.includes('SET last_message_at = NOW() WHERE id = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[0]));
    if (c) c.last_message_at = new Date();
    return [{ affectedRows: c ? 1 : 0 }];
  }
  if (s.includes('COALESCE(SUM(unread_admin), 0) AS c FROM chat_conversations')) {
    return [[{ c: store.conversations.reduce((n, x) => n + (x.unread_admin || 0), 0) }]];
  }
  // --- messages ---
  if (s.includes('FROM chat_messages WHERE conversation_id = ?')) {
    const rows = store.messages
      .filter((m) => String(m.conversation_id) === String(p[0]))
      .sort((a, b) => a.id - b.id)
      .map(msgRow);
    if (s.includes('ORDER BY created_at DESC, id DESC LIMIT 1')) return [rows.length ? [rows[rows.length - 1]] : []];
    return [rows];
  }
  if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message)')) {
    const m = { id: store.nextMsg++, conversation_id: p[0], sender: p[1], message: p[2], created_at: new Date() };
    store.messages.push(m);
    return [{ insertId: m.id, affectedRows: 1 }];
  }
  throw new Error('fake DB: unhandled SQL: ' + s);
}
const fakeDb = { query: fakeQuery, execute: fakeQuery };

// ---------- stubbed SHOP database (admins + roles tables) ----------
// The chat login verifies against THESE rows, exactly like the live
// shop DB: bcrypt hash in admins.password, role_id -> roles row
// (permissions JSON), Owner system role always has every permission.
const { SYSTEM_ROLE_PERMISSIONS } = require('../lib/permissions');
const OWNER_EMAIL = 'admin@goince.com';
const SHOP_OWNER_PASSWORD = 'ShopOwnerPass1!';
const SHOP_MANAGER_PASSWORD = 'ManagerPass1!';
const SHOP_STAFF_PASSWORD = 'StaffPass1!';
const SHOP_NOCHAT_PASSWORD = 'NoChatPass1!';
const shopAdmins = [
  { id: 1, email: OWNER_EMAIL, password: bcrypt.hashSync(SHOP_OWNER_PASSWORD, 8), role: 'owner', role_id: 1 },
  { id: 2, email: 'manager@goince.com', password: bcrypt.hashSync(SHOP_MANAGER_PASSWORD, 8), role: 'manager', role_id: 2 },
  { id: 3, email: 'legacy-manager@goince.com', password: bcrypt.hashSync(SHOP_MANAGER_PASSWORD, 8), role: 'manager', role_id: null },
  { id: 4, email: 'staff@goince.com', password: bcrypt.hashSync(SHOP_STAFF_PASSWORD, 8), role: 'staff', role_id: 3 },
  { id: 5, email: 'nochat@goince.com', password: bcrypt.hashSync(SHOP_NOCHAT_PASSWORD, 8), role: 'manager', role_id: 4 },
];
const shopRoles = [
  // Owner row deliberately stores a STRIPPED permission list (no
  // chats.manage) to prove the Owner-always-all RULE admits the Owner,
  // not the stored list.
  { id: 1, name: 'Owner', description: 'Everything.', permissions: JSON.stringify(['dashboard.view']), is_system: 1 },
  { id: 2, name: 'Manager', description: 'Products, orders, customers.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.manager), is_system: 1 },
  { id: 3, name: 'Staff', description: 'Orders + products, view only.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.staff), is_system: 1 },
  { id: 4, name: 'Support', description: 'Custom role without live chat.', permissions: JSON.stringify(['orders.view']), is_system: 0 },
];
async function fakeShopQuery(sql, params) {
  const s = String(sql).replace(/\s+/g, ' ');
  const p = params || [];
  if (s.includes('FROM admins WHERE email = ?')) {
    const a = shopAdmins.find((x) => x.email === p[0]);
    return [a ? [{ ...a }] : []];
  }
  if (s.includes('FROM roles WHERE id = ?')) {
    const r = shopRoles.find((x) => String(x.id) === String(p[0]));
    return [r ? [{ ...r }] : []];
  }
  if (s.includes('FROM roles WHERE name = ? AND is_system = 1')) {
    const r = shopRoles.find((x) => x.name === p[0] && x.is_system === 1);
    return [r ? [{ ...r }] : []];
  }
  throw new Error('fake shop DB: unhandled SQL: ' + s);
}
const fakeShopDb = { query: fakeShopQuery, execute: fakeShopQuery };
// Shop DB down: every query throws — the login must fail closed.
const unreachableShopDb = {
  query: async () => { throw new Error('ECONNREFUSED: shop DB down'); },
  execute: async () => { throw new Error('ECONNREFUSED: shop DB down'); },
};

// ---------- boot the real service ----------
const SERVICE_SECRET = 'test-service-secret-123';

const { createApp } = require('../chat-service/server');
const app = createApp(fakeDb, {
  serviceSecret: SERVICE_SECRET,
  shopDb: fakeShopDb,
  sessionSecret: 'test-chat-session-secret',
  allowedOrigins: ['https://goince.com', 'https://chat.goince.com'],
});

let server;
let base;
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
async function req(method, pathname, opts) {
  const o = opts || {};
  const headers = { ...(o.headers || {}) };
  if (cookieHeader()) headers.Cookie = cookieHeader();
  const res = await fetch(base + pathname, {
    method,
    headers,
    body: o.body,
    redirect: 'manual',
  });
  storeCookies(res);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: res.status, headers: res.headers, text, json };
}
async function get(pathname, opts) { return req('GET', pathname, opts); }
async function postJson(pathname, body, opts) {
  return req('POST', pathname, {
    ...(opts || {}),
    headers: { 'Content-Type': 'application/json', ...((opts && opts.headers) || {}) },
    body: JSON.stringify(body),
  });
}
async function postForm(pathname, fields, opts) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return req('POST', pathname, {
    ...(opts || {}),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...((opts && opts.headers) || {}) },
    body: body.toString(),
  });
}

const IDENT_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const IDENT_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

(async () => {
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  try {
    // ---------- (1) health ----------
    console.log('Health');
    const health = await get('/health');
    check('health endpoint answers { ok: true }', health.status === 200 && health.json && health.json.ok === true, health.status + ' ' + health.text.slice(0, 80));

    // ---------- (2) CORS ----------
    console.log('CORS');
    const corsOk = await get('/api/conversations/' + IDENT_A + '/messages', { headers: { Origin: 'https://goince.com' } });
    check('CORS: allowlisted origin https://goince.com gets Access-Control-Allow-Origin',
      corsOk.headers.get('access-control-allow-origin') === 'https://goince.com',
      String(corsOk.headers.get('access-control-allow-origin')));
    const corsBad = await get('/api/conversations/' + IDENT_A + '/messages', { headers: { Origin: 'https://evil.example' } });
    check('CORS: foreign origin gets NO Access-Control-Allow-Origin header',
      corsBad.headers.get('access-control-allow-origin') === null,
      String(corsBad.headers.get('access-control-allow-origin')));
    const corsPre = await req('OPTIONS', '/api/conversations/' + IDENT_A + '/messages', { headers: { Origin: 'https://goince.com', 'Access-Control-Request-Method': 'POST' } });
    check('CORS: preflight from allowlisted origin is answered (204 + ACAO)',
      corsPre.status === 204 && corsPre.headers.get('access-control-allow-origin') === 'https://goince.com',
      corsPre.status + ' ' + String(corsPre.headers.get('access-control-allow-origin')));

    // ---------- (3) customer flow + scoping ----------
    console.log('Customer flow');
    const created = await postJson('/api/conversations', { identifier: IDENT_A, customer_name: 'Guest' });
    check('customer: create conversation returns its identifier',
      (created.status === 200 || created.status === 201) && created.json && created.json.conversation && created.json.conversation.chat_identifier === IDENT_A,
      created.status + ' ' + created.text.slice(0, 120));
    const sent = await postJson('/api/conversations/' + IDENT_A + '/messages', { message: 'Is this in stock?' });
    check('customer: send message succeeds', sent.status === 201 && sent.json && sent.json.message && sent.json.message.message === 'Is this in stock?',
      sent.status + ' ' + sent.text.slice(0, 120));
    const polled = await get('/api/conversations/' + IDENT_A + '/messages');
    check('customer: poll sees the sent message',
      polled.status === 200 && polled.json && polled.json.messages.length === 1 && polled.json.messages[0].sender === 'customer',
      polled.status + ' ' + polled.text.slice(0, 120));
    const scoped = await get('/api/conversations/' + IDENT_B + '/messages');
    check('customer: a different identifier sees NONE of the first conversation (scoping)',
      scoped.status === 200 && scoped.json && Array.isArray(scoped.json.messages) && scoped.json.messages.length === 0,
      scoped.status + ' ' + scoped.text.slice(0, 120));
    const empty = await postJson('/api/conversations/' + IDENT_A + '/messages', { message: '   ' });
    check('customer: empty message is refused (400)', empty.status === 400, String(empty.status));
    const tooLong = await postJson('/api/conversations/' + IDENT_A + '/messages', { message: 'x'.repeat(2001) });
    check('customer: over-long message is refused (400)', tooLong.status === 400, String(tooLong.status));

    // ---------- (4) admin JSON API (shared secret) ----------
    console.log('Admin JSON API (shared secret)');
    const noSecret = await get('/api/admin/conversations');
    check('admin API: no secret -> 401', noSecret.status === 401, String(noSecret.status));
    const wrongSecret = await get('/api/admin/conversations', { headers: { 'x-chat-service-secret': 'wrong' } });
    check('admin API: wrong secret -> 401', wrongSecret.status === 401, String(wrongSecret.status));
    const secretH = { 'x-chat-service-secret': SERVICE_SECRET };
    const list = await get('/api/admin/conversations', { headers: secretH });
    check('admin API: with secret the list sees the customer conversation',
      list.status === 200 && list.json && list.json.conversations.length === 1 && list.json.conversations[0].chat_identifier === IDENT_A,
      list.status + ' ' + list.text.slice(0, 120));
    const unread = await get('/api/admin/unread-count', { headers: secretH });
    check('admin API: unread-count is 1 after the customer message',
      unread.status === 200 && unread.json && unread.json.unread === 1,
      unread.status + ' ' + unread.text.slice(0, 120));
    const convId = list.json.conversations[0].id;
    const marked = await postJson('/api/admin/conversations/' + convId + '/read', {}, { headers: secretH });
    check('admin API: mark-read succeeds', marked.status === 200, marked.status + ' ' + marked.text.slice(0, 80));
    const unreadAfter = await get('/api/admin/unread-count', { headers: secretH });
    check('admin API: unread-count is 0 after mark-read',
      unreadAfter.status === 200 && unreadAfter.json && unreadAfter.json.unread === 0,
      unreadAfter.status + ' ' + unreadAfter.text.slice(0, 80));

    // ---------- (5) admin UI login: shop admin accounts, chats.manage-gated ----------
    // The login verifies against the stubbed SHOP admins table above
    // (bcrypt hash there) — there is no env-hash login any more.
    console.log('Admin UI (shop admin login on chat.goince.com)');
    const GENERIC_ERROR = 'Email or password is incorrect.';
    function loginError(text) {
      const m = String(text || '').match(/<div class="chat-error">([^<]*)<\/div>/);
      return m ? m[1] : null;
    }
    const noSession = await get('/admin');
    check('admin UI: no session -> redirect to /admin/login',
      (noSession.status === 302 || noSession.status === 301) && (noSession.headers.get('location') || '').includes('/admin/login'),
      noSession.status + ' ' + String(noSession.headers.get('location')));
    const loginPage = await get('/admin/login');
    const csrf = (loginPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    check('admin UI: login page renders with a CSRF token', loginPage.status === 200 && !!csrf, loginPage.status + ' csrf=' + String(!!csrf));
    const wrongPass = await postForm('/admin/login', { email: OWNER_EMAIL, password: 'wrong-password', _csrf: csrf });
    check('admin UI: wrong password is refused (stays on login, generic error shown)',
      wrongPass.status === 200 && loginError(wrongPass.text) === GENERIC_ERROR && !/Conversations/.test(wrongPass.text),
      wrongPass.status + ' ' + wrongPass.text.slice(0, 120));
    const stillOut = await get('/admin');
    check('admin UI: after a refused login the list is still closed (redirect)',
      (stillOut.status === 302 || stillOut.status === 301),
      String(stillOut.status));
    // 4 more wrong tries (5 total) -> the next one is locked out.
    for (let i = 0; i < 4; i++) {
      const lp = await get('/admin/login');
      const tok = (lp.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
      await postForm('/admin/login', { email: OWNER_EMAIL, password: 'wrong-password', _csrf: tok });
    }
    const lp6 = await get('/admin/login');
    const tok6 = (lp6.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const locked = await postForm('/admin/login', { email: OWNER_EMAIL, password: 'wrong-password', _csrf: tok6 });
    check('admin UI: 5 wrong passwords lock the login out (429)',
      locked.status === 429, locked.status + ' ' + locked.text.slice(0, 120));
    // A correct password from the same (locked) IP is refused too.
    const lockedGood = await postForm('/admin/login', { email: OWNER_EMAIL, password: SHOP_OWNER_PASSWORD, _csrf: tok6 });
    check('admin UI: correct password is refused while locked out',
      lockedGood.status === 429, lockedGood.status + ' ' + lockedGood.text.slice(0, 120));
    // Fresh IP (fresh app instance would reset it; here the lock is per
    // IP and the test client is one IP — restart the lock by using the
    // app's own reset through a new server instance is overkill: the
    // lockout is proven above. For the happy path, boot a second app
    // instance on another port with a fresh lock store.)
    const app2 = createApp(fakeDb, {
      serviceSecret: SERVICE_SECRET, shopDb: fakeShopDb,
      sessionSecret: 'test-chat-session-secret-2', allowedOrigins: ['https://goince.com', 'https://chat.goince.com'],
    });
    const server2 = await new Promise((resolve) => { const s = app2.listen(0, '127.0.0.1', () => resolve(s)); });
    const base2 = `http://127.0.0.1:${server2.address().port}`;
    const jar2 = {};
    async function req2(method, pathname, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      const ck = Object.entries(jar2).map(([k, v]) => `${k}=${v}`).join('; ');
      if (ck) headers.Cookie = ck;
      const res = await fetch(base2 + pathname, { method, headers, body: o.body, redirect: 'manual' });
      const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of setCookie) {
        const [pair] = c.split(';');
        const idx = pair.indexOf('=');
        if (idx > 0) jar2[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, headers: res.headers, text, json };
    }
    // Refusal matrix on the fresh instance: every refusal shows the
    // SAME generic error, so the response never reveals which check
    // failed (unknown email vs wrong password vs no chats.manage).
    async function login2(email, password) {
      const lp = await req2('GET', '/admin/login');
      const tok = (lp.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
      const body = new URLSearchParams({ email, password, _csrf: tok });
      return req2('POST', '/admin/login', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
    }
    const unknownEmail = await login2('nobody@goince.com', 'wrong-password');
    check('admin UI: unknown email is refused with the SAME generic error',
      unknownEmail.status === 200 && loginError(unknownEmail.text) === GENERIC_ERROR,
      unknownEmail.status + ' ' + unknownEmail.text.slice(0, 120));
    const staffRefused = await login2('staff@goince.com', SHOP_STAFF_PASSWORD);
    check('admin UI: shop admin WITHOUT chats.manage (Staff, correct password) is refused with the same generic error',
      staffRefused.status === 200 && loginError(staffRefused.text) === GENERIC_ERROR,
      staffRefused.status + ' ' + staffRefused.text.slice(0, 120));
    const noChatRefused = await login2('nochat@goince.com', SHOP_NOCHAT_PASSWORD);
    check('admin UI: custom role WITHOUT chats.manage (correct password) is refused with the same generic error',
      noChatRefused.status === 200 && loginError(noChatRefused.text) === GENERIC_ERROR,
      noChatRefused.status + ' ' + noChatRefused.text.slice(0, 120));
    check('admin UI: refused logins never name the failed check (no permission / role hint in the page)',
      !/chats\.manage|permission|role/i.test(staffRefused.text) && !/chats\.manage|permission|role/i.test(noChatRefused.text)
        && !/chats\.manage|permission|role/i.test(unknownEmail.text),
      'leak in refusal page');
    const stillOut2 = await req2('GET', '/admin');
    check('admin UI: after the refused logins the list is still closed (redirect)',
      (stillOut2.status === 302 || stillOut2.status === 301),
      String(stillOut2.status));
    // Manager via role_id (role row holds chats.manage) signs in.
    const loggedIn = await login2('manager@goince.com', SHOP_MANAGER_PASSWORD);
    check('admin UI: shop admin WITH chats.manage (Manager via role_id) signs in and redirects to the list',
      (loggedIn.status === 302 || loggedIn.status === 301) && (loggedIn.headers.get('location') || '').includes('/admin'),
      loggedIn.status + ' ' + String(loggedIn.headers.get('location')));
    const listPage = await req2('GET', '/admin');
    check('admin UI: logged-in list shows the customer conversation (last message)',
      listPage.status === 200 && listPage.text.includes('Is this in stock?'),
      listPage.status + ' ' + listPage.text.slice(0, 160));
    const convPage = await req2('GET', '/admin/conversations/' + convId);
    const csrf3 = (convPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    check('admin UI: reply view shows the customer message + has a reply form',
      convPage.status === 200 && convPage.text.includes('Is this in stock?') && !!csrf3,
      convPage.status + ' ' + convPage.text.slice(0, 160));
    check('admin UI: reply view auto-refreshes every 10s with a visibility guard',
      convPage.text.includes('10000') && /visibilityState|document\.hidden/.test(convPage.text),
      'interval/guard missing');
    const replyBody = new URLSearchParams({ message: 'Yes, it is in stock — delivery in 1-2 days inside Dhaka.', _csrf: csrf3 });
    const replied = await req2('POST', '/admin/conversations/' + convId + '/reply', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: replyBody.toString() });
    check('admin UI: reply posts and redirects back to the conversation',
      (replied.status === 302 || replied.status === 301) && (replied.headers.get('location') || '').includes('/admin/conversations/' + convId),
      replied.status + ' ' + String(replied.headers.get('location')));
    const customerSees = await get('/api/conversations/' + IDENT_A + '/messages');
    check('customer: poll sees the admin reply',
      customerSees.status === 200 && customerSees.json && customerSees.json.messages.length === 2
        && customerSees.json.messages[1].sender === 'admin' && /in stock/.test(customerSees.json.messages[1].message),
      customerSees.status + ' ' + customerSees.text.slice(0, 160));
    const logout = await req2('GET', '/admin/logout');
    const afterLogout = await req2('GET', '/admin');
    check('admin UI: logout closes the session again',
      (afterLogout.status === 302 || afterLogout.status === 301),
      logout.status + ' -> ' + afterLogout.status);
    // Legacy path: no role_id, the frozen Manager set admits them.
    const legacyIn = await login2('legacy-manager@goince.com', SHOP_MANAGER_PASSWORD);
    check('admin UI: legacy Manager (no role_id, frozen set has chats.manage) signs in',
      (legacyIn.status === 302 || legacyIn.status === 301) && (legacyIn.headers.get('location') || '').includes('/admin'),
      legacyIn.status + ' ' + String(legacyIn.headers.get('location')));
    const legacyList = await req2('GET', '/admin');
    check('admin UI: legacy Manager sees the conversation list',
      legacyList.status === 200 && legacyList.text.includes('Is this in stock?'),
      legacyList.status + ' ' + legacyList.text.slice(0, 120));
    await req2('GET', '/admin/logout');
    // Owner-always-all: the Owner row stores NO chats.manage (see the
    // stub above) and still signs in, by the Owner rule.
    const ownerIn = await login2(OWNER_EMAIL, SHOP_OWNER_PASSWORD);
    check('admin UI: Owner signs in even though the stored Owner role row has no chats.manage (Owner-always-all rule)',
      (ownerIn.status === 302 || ownerIn.status === 301) && (ownerIn.headers.get('location') || '').includes('/admin'),
      ownerIn.status + ' ' + String(ownerIn.headers.get('location')));
    const ownerList = await req2('GET', '/admin');
    check('admin UI: Owner sees the conversation list',
      ownerList.status === 200 && ownerList.text.includes('Is this in stock?'),
      ownerList.status + ' ' + ownerList.text.slice(0, 120));
    server2.close();

    // Shop DB unreachable / not configured: the login fails closed
    // with the SAME generic error (never a 500, never a hint).
    async function loginOn(appInstance) {
      const srv = await new Promise((resolve) => { const s = appInstance.listen(0, '127.0.0.1', () => resolve(s)); });
      const b = `http://127.0.0.1:${srv.address().port}`;
      const j = {};
      async function rq(method, pathname, opts) {
        const o = opts || {};
        const headers = { ...(o.headers || {}) };
        const ck = Object.entries(j).map(([k, v]) => `${k}=${v}`).join('; ');
        if (ck) headers.Cookie = ck;
        const res = await fetch(b + pathname, { method, headers, body: o.body, redirect: 'manual' });
        const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        for (const c of setCookie) {
          const [pair] = c.split(';');
          const idx = pair.indexOf('=');
          if (idx > 0) j[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
        }
        return { status: res.status, text: await res.text() };
      }
      try {
        const lp = await rq('GET', '/admin/login');
        const tok = (lp.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
        const body = new URLSearchParams({ email: OWNER_EMAIL, password: SHOP_OWNER_PASSWORD, _csrf: tok });
        const result = await rq('POST', '/admin/login', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
        return result;
      } finally {
        srv.close();
      }
    }
    const unreachableApp = createApp(fakeDb, {
      serviceSecret: SERVICE_SECRET, shopDb: unreachableShopDb,
      sessionSecret: 'test-chat-session-secret-3', allowedOrigins: ['https://goince.com', 'https://chat.goince.com'],
    });
    const unreachableLogin = await loginOn(unreachableApp);
    check('admin UI: shop DB unreachable -> login refused with the SAME generic error (not a 500)',
      unreachableLogin.status === 200 && loginError(unreachableLogin.text) === GENERIC_ERROR,
      unreachableLogin.status + ' ' + unreachableLogin.text.slice(0, 120));
    const noShopDbApp = createApp(fakeDb, {
      serviceSecret: SERVICE_SECRET, shopDb: null,
      sessionSecret: 'test-chat-session-secret-4', allowedOrigins: ['https://goince.com', 'https://chat.goince.com'],
    });
    const noShopDbLogin = await loginOn(noShopDbApp);
    check('admin UI: no shop DB configured -> login refused with the SAME generic error',
      noShopDbLogin.status === 200 && loginError(noShopDbLogin.text) === GENERIC_ERROR,
      noShopDbLogin.status + ' ' + noShopDbLogin.text.slice(0, 120));

    // ---------- (6) migration ----------
    console.log('Migration (shop DB -> chat DB)');
    const { migrate } = require('../chat-service/scripts/migrate-from-shop');
    function fakePool(rows) {
      return {
        query: async (sql, params) => {
          const s = String(sql).replace(/\s+/g, ' ');
          if (s.includes('FROM chat_conversations ORDER BY id ASC')) return [rows.conversations.map((r) => ({ ...r }))];
          if (s.includes('FROM chat_messages WHERE conversation_id = ?')) {
            return [rows.messages.filter((m) => String(m.conversation_id) === String(params[0])).map((m) => ({ ...m }))];
          }
          if (s.includes("FROM chat_conversations WHERE chat_identifier = ?")) {
            const c = rows.conversations.find((x) => x.chat_identifier === params[0]);
            return [c ? [{ id: c.id }] : []];
          }
          if (s.startsWith('INSERT INTO chat_conversations')) {
            const c = { id: rows.nextConv++, chat_identifier: params[0], customer_name: params[1], user_id: params[2] || null, created_at: new Date(), last_message_at: new Date(), unread_admin: 0 };
            rows.conversations.push(c);
            return [{ insertId: c.id, affectedRows: 1 }];
          }
          if (s.startsWith('INSERT INTO chat_messages')) {
            rows.messages.push({ id: rows.nextMsg++, conversation_id: params[0], sender: params[1], message: params[2], created_at: params[3] || new Date() });
            return [{ insertId: rows.nextMsg - 1, affectedRows: 1 }];
          }
          if (s.includes('COUNT(*) AS c FROM chat_conversations')) return [[{ c: rows.conversations.length }]];
          if (s.includes('COUNT(*) AS c FROM chat_messages')) return [[{ c: rows.messages.length }]];
          throw new Error('migrate fake: unhandled SQL: ' + s);
        },
        end: async () => {},
      };
    }
    const shopRows = {
      conversations: [{ id: 7, chat_identifier: 'old-shop-identifier-1', customer_name: 'Guest', user_id: null, created_at: new Date(), last_message_at: new Date(), unread_admin: 2 }],
      messages: [
        { id: 11, conversation_id: 7, sender: 'customer', message: 'Old shop message', created_at: new Date() },
        { id: 12, conversation_id: 7, sender: 'admin', message: 'Old shop reply', created_at: new Date() },
      ],
      nextConv: 100, nextMsg: 200,
    };
    const chatRows = { conversations: [], messages: [], nextConv: 1, nextMsg: 1 };
    const first = await migrate(fakePool(shopRows), fakePool(chatRows));
    check('migration: copies 1 conversation + 2 messages into the chat DB',
      first.conversations === 1 && first.messages === 2,
      JSON.stringify(first));
    check('migration: copied conversation keeps its identifier',
      chatRows.conversations.length === 1 && chatRows.conversations[0].chat_identifier === 'old-shop-identifier-1',
      JSON.stringify(chatRows.conversations));
    const second = await migrate(fakePool(shopRows), fakePool(chatRows));
    check('migration: a second run copies nothing (idempotent)',
      second.conversations === 0 && second.messages === 0,
      JSON.stringify(second));
    const emptyShop = { conversations: [], messages: [], nextConv: 1, nextMsg: 1 };
    const emptyChat = { conversations: [], messages: [], nextConv: 1, nextMsg: 1 };
    const emptyRun = await migrate(fakePool(emptyShop), fakePool(emptyChat));
    check('migration: empty shop tables are a safe no-op (0 copied)',
      emptyRun.conversations === 0 && emptyRun.messages === 0,
      JSON.stringify(emptyRun));

    // ---------- (7) source: packaging + docs, no secrets ----------
    console.log('Packaging');
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'package.json'), 'utf8'));
    check('service package.json exists with a start script + express + mysql2',
      !!pkg.scripts && !!pkg.scripts.start && !!pkg.dependencies.express && !!pkg.dependencies.mysql2,
      JSON.stringify(pkg.scripts) + ' ' + JSON.stringify(Object.keys(pkg.dependencies || {})));
    const envExample = fs.readFileSync(path.join(__dirname, '..', 'chat-service', '.env.example'), 'utf8');
    check('.env.example lists every env var with placeholder values only (no real secret)',
      /CHAT_DB_HOST/.test(envExample) && /CHAT_SERVICE_SECRET/.test(envExample)
      && /SHOP_DB_HOST/.test(envExample) && /SHOP_DB_USER/.test(envExample)
      && /SHOP_DB_PASSWORD/.test(envExample) && /SHOP_DB_NAME/.test(envExample)
      && /SHOP_DB_PORT/.test(envExample)
      && /CHAT_SESSION_SECRET/.test(envExample)
      && !/CHAT_ADMIN/.test(envExample)
      && !/test-service-secret-123/.test(envExample) && !/ShopOwnerPass1/.test(envExample),
      envExample.slice(0, 200));
    const readme = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'README.md'), 'utf8');
    check('README documents the deploy: subdomain + second Node app + DB + env var names',
      /chat\.goince\.com/.test(readme) && /CHAT_DB_NAME/.test(readme) && /CHAT_SERVICE_SECRET/.test(readme)
      && /SHOP_DB_NAME/.test(readme) && /SHOP_DB_USER/.test(readme)
      && !/CHAT_ADMIN/.test(readme)
      && /subdomain/i.test(readme) && /migrat/i.test(readme),
      readme.slice(0, 200));
    check('README says the login uses the existing shop admin password, chats.manage-gated, no new password',
      /existing shop admin/i.test(readme) && /chats\.manage/.test(readme)
      && /no separate chat password/i.test(readme),
      '');
    check('README names the least-privilege shop tables for the read-only user (SELECT on admins + roles)',
      /SELECT/i.test(readme) && /admins/.test(readme) && /roles/.test(readme),
      '');
    check('README states the service is NOT live until the cPanel deploy',
      /not (yet )?live|cPanel/i.test(readme), '');
    const serviceSrc = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'server.js'), 'utf8');
    check('service uses polling only (no socket.io dependency or require)',
      !/require\(['"][^'"]*socket\.io/.test(serviceSrc) && !/from ['"][^'"]*socket\.io/.test(serviceSrc)
      && !/"socket\.io"/.test(fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'package.json'), 'utf8')),
      '');
    check('service CORS allowlist is exactly goince.com + chat.goince.com',
      serviceSrc.includes('https://goince.com') && serviceSrc.includes('https://chat.goince.com'),
      '');

    // ---------- (8) env-hash login removed + permission mirror ----------
    console.log('Env-hash removal + permission mirror');
    const shopAuthSrc = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'lib', 'shop-auth.js'), 'utf8');
    const shopDbSrc = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'lib', 'shop-db.js'), 'utf8');
    const migrateSrc = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'scripts', 'migrate-from-shop.js'), 'utf8');
    check('old env-hash login is gone: no CHAT_ADMIN_* anywhere in the service (server, lib, scripts, .env.example, README)',
      !/CHAT_ADMIN/.test(serviceSrc) && !/CHAT_ADMIN/.test(shopAuthSrc)
      && !/CHAT_ADMIN/.test(shopDbSrc) && !/CHAT_ADMIN/.test(migrateSrc)
      && !/CHAT_ADMIN/.test(envExample) && !/CHAT_ADMIN/.test(readme),
      '');
    check('service login verifies against the shop DB (admins table + bcrypt + chats.manage gate)',
      /verifyShopAdminLogin/.test(serviceSrc) && /FROM admins WHERE email/.test(shopAuthSrc)
      && /bcrypt\.compare/.test(shopAuthSrc) && /chats\.manage/.test(shopAuthSrc),
      '');
    check('service never writes to the shop DB (only SELECTs against it)',
      !/INSERT INTO admins|UPDATE admins|DELETE FROM admins|INSERT INTO roles|UPDATE roles|DELETE FROM roles/.test(shopAuthSrc),
      '');
    const { LEGACY_ROLE_PERMISSIONS } = require('../chat-service/lib/shop-auth');
    check('chat-service frozen legacy role sets match the shop exactly (manager + staff, no drift)',
      JSON.stringify(LEGACY_ROLE_PERMISSIONS.manager) === JSON.stringify(SYSTEM_ROLE_PERMISSIONS.manager)
      && JSON.stringify(LEGACY_ROLE_PERMISSIONS.staff) === JSON.stringify(SYSTEM_ROLE_PERMISSIONS.staff),
      JSON.stringify(LEGACY_ROLE_PERMISSIONS));
    check('frozen sets: Manager holds chats.manage, Staff does not (the gate is real)',
      SYSTEM_ROLE_PERMISSIONS.manager.includes('chats.manage')
      && !SYSTEM_ROLE_PERMISSIONS.staff.includes('chats.manage'),
      '');

    // ---------- (9) launcher simulation: required as a module, it listens ----------
    // The live fault: LiteSpeed's lsnode.js loads server.js with
    // require() (require.main !== module), so the old
    // `require.main === module` guard meant the service never
    // listened, the process exited at once, and /health + /admin/login
    // 503'd. The probe (scripts/chat-launcher-probe.js) reproduces
    // exactly that load in a child process; this suite proves the
    // child binds a port, stays alive, and answers /health.
    console.log('Launcher simulation (LiteSpeed lsnode.js loads server.js with require())');
    const launcher = await (async () => {
      const probePath = path.join(__dirname, 'chat-launcher-probe.js');
      const child = spawn(process.execPath, [probePath], {
        cwd: path.join(__dirname, '..'),
        // NOT test mode: the launcher runs production, and the probe
        // must exercise the real startup path. PORT 0 = ephemeral.
        env: { ...process.env, NODE_ENV: 'production', PORT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += String(d); });
      child.stderr.on('data', (d) => { stderr += String(d); });
      const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
      // Wait for the LISTENING line (or an early exit / error) — up to 15s.
      const deadline = Date.now() + 15000;
      let port = null;
      while (Date.now() < deadline) {
        const m = stdout.match(/LISTENING (\d+)/);
        if (m) { port = Number(m[1]); break; }
        if (/NO_SERVER|LISTEN_ERROR/.test(stdout)) break;
        if (child.exitCode !== null) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!port) {
        try { child.kill('SIGKILL'); } catch (e) { /* already gone */ }
        await exited;
        return { alive: false, healthOk: false, detail: 'no LISTENING line from probe — stdout: ' + stdout.slice(0, 200) + ' stderr: ' + stderr.slice(0, 200) };
      }
      // The child must still be alive (the old code exited at once:
      // nothing kept the event loop open) and /health must answer.
      const alive = child.exitCode === null;
      let healthOk = false;
      let healthDetail = '';
      try {
        const r = await fetch(`http://127.0.0.1:${port}/health`);
        const j = await r.json().catch(() => null);
        healthOk = r.status === 200 && j && j.ok === true;
        healthDetail = r.status + ' ' + JSON.stringify(j);
      } catch (e) {
        healthDetail = 'fetch failed: ' + e.message;
      }
      child.kill('SIGTERM');
      const exit = await Promise.race([
        exited,
        new Promise((r) => setTimeout(() => r({ code: 'timeout', signal: null }), 5000)),
      ]);
      if (exit.code === 'timeout') {
        try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
        await exited;
      }
      return { alive, healthOk, detail: `port ${port}, alive=${alive}, health ${healthDetail}` };
    })();
    check('launcher: required as a module (require.main !== module), the service listens and the process stays alive',
      launcher.alive, launcher.detail);
    check('launcher: GET /health on the module-loaded service answers { ok: true }',
      launcher.healthOk, launcher.detail);
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
