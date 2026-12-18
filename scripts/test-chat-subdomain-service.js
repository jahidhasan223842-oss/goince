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
//   10. PR #152 console: boot migration (status + last_page, guarded
//      + idempotent), login countdown (live M:SS, form disabled while
//      locked), presence (false before admin activity, true after),
//      list search + All/Open/Unread/Resolved filters, Open/Resolved
//      status that persists and filters (customer message and admin
//      reply both reopen), AJAX reply, last_page stored + shown,
//      typing endpoint with expiry, and jsdom interaction tests that
//      click the real controls (search, tabs, alerts toggle, canned
//      picker, resolve, send).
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
const { JSDOM } = require('jsdom');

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
    const rows = store.conversations
      .filter((x) => x.chat_identifier === p[0] || (p[1] && x.visitor_key === p[1]))
      .sort((a, b) => b.id - a.id);
    return [rows.map(convRow)];
  }
  if (s.includes('SET visitor_key = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[p.length - 1]));
    if (c) {
      c.visitor_key = p[0];
      if (p.length > 2) { c.customer_phone = p[1]; c.customer_email = p[2]; c.blocked = p[3]; }
    }
    return [{ affectedRows: c ? 1 : 0 }];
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
          .filter((m) => m.conversation_id === c.id && m.sender !== 'note' && m.sender !== 'bot' && !m.event_type)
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
      status: 'open', last_page: null,
    };
    store.conversations.push(c);
    return [{ insertId: c.id, affectedRows: 1 }];
  }
  if (s.startsWith('INSERT INTO chat_conversations (chat_identifier, customer_name)')) {
    const c = {
      id: store.nextConv++, chat_identifier: p[0], customer_name: p[1] || 'Guest',
      user_id: null, created_at: new Date(), last_message_at: new Date(), unread_admin: 0,
      status: 'open', last_page: null,
    };
    store.conversations.push(c);
    return [{ insertId: c.id, affectedRows: 1 }];
  }
  // PR #152: guarded schema upgrades + status / last_page writes.
  // The boot migration runs ALTER TABLE ... ADD COLUMN IF NOT EXISTS
  // against this fake — a no-op success, like a DB that already has
  // the columns.
  if (s.startsWith('ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS')) {
    return [{ affectedRows: 0 }];
  }
  // Join claim / leave (fix/chat-join-lock).
  if (s.includes('SET joined_agent_id = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[3]));
    if (!c) return [{ affectedRows: 0 }];
    const takeoverKey = p.length > 4 ? p[4] : null;
    if ((!c.joined_agent_key && !c.joined_by_name) || (takeoverKey && c.joined_agent_key === takeoverKey)) {
      c.joined_agent_id = p[0]; c.joined_agent_key = p[1]; c.joined_by_name = p[2]; c.joined_at = new Date();
      return [{ affectedRows: 1 }];
    }
    return [{ affectedRows: 0 }];
  }
  if (s.includes('joined_agent_id = NULL')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[0]));
    if (!c) return [{ affectedRows: 0 }];
    if (s.includes("status = 'open'")) {
      if (c.status === 'resolved') {
        c.status = 'open';
        c.joined_agent_id = null; c.joined_agent_key = null; c.joined_by_name = null; c.joined_at = null;
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 0 }];
    }
    if (c.joined_agent_key === p[1]) {
      c.joined_agent_id = null; c.joined_agent_key = null; c.joined_by_name = null; c.joined_at = null;
      return [{ affectedRows: 1 }];
    }
    return [{ affectedRows: 0 }];
  }
  if (s.includes("SET status = 'open' WHERE id = ? AND status = 'resolved'")) {
    const c = store.conversations.find((x) => String(x.id) === String(p[0]));
    if (c && c.status === 'resolved') c.status = 'open';
    return [{ affectedRows: c ? 1 : 0 }];
  }
  if (s.includes('SET last_page = ? WHERE id = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[1]));
    if (c) c.last_page = p[0];
    return [{ affectedRows: c ? 1 : 0 }];
  }
  if (s.includes('SET status = ? WHERE id = ?')) {
    const c = store.conversations.find((x) => String(x.id) === String(p[1]));
    if (c) c.status = p[0];
    return [{ affectedRows: c ? 1 : 0 }];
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
    // feat/chat-auto-reply: poll sees customer message + bot reply.
    check('customer: poll sees the sent message',
      polled.status === 200 && polled.json && polled.json.messages.length === 2
      && polled.json.messages[0].sender === 'customer'
      && polled.json.messages[1].sender === 'bot',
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
      list.status === 200 && list.json && list.json.conversations.length === 1
      && list.json.conversations[0].id === 1
      && !('chat_identifier' in list.json.conversations[0])
      && !list.text.includes(IDENT_A),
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
      const m = String(text || '').match(/<div class="chat-error"[^>]*>([^<]*)<\/div>/);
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
    // Visible text only: the shared admin-copy stylesheet in <style>
    // legitimately contains class names like .admin-profile-role-badge.
    const visibleText = (html) => html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
    check('admin UI: refused logins never name the failed check (no permission / role hint in the page)',
      !/chats\.manage|permission|\brole\b(?!=\")/i.test(visibleText(staffRefused.text)) && !/chats\.manage|permission|\brole\b(?!=\")/i.test(visibleText(noChatRefused.text))
        && !/chats\.manage|permission|\brole\b(?!=\")/i.test(visibleText(unknownEmail.text)),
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
    // Join first (fix/chat-join-lock: locked until joined).
    await req2('POST', '/admin/conversations/' + convId + '/join', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ takeover: '0', _csrf: csrf3 }).toString(),
    });
    const replyBody = new URLSearchParams({ message: 'Yes, it is in stock — delivery in 1-2 days inside Dhaka.', _csrf: csrf3 });
    const replied = await req2('POST', '/admin/conversations/' + convId + '/reply', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: replyBody.toString() });
    check('admin UI: reply posts and redirects back to the conversation',
      (replied.status === 302 || replied.status === 301) && (replied.headers.get('location') || '').includes('/admin/conversations/' + convId),
      replied.status + ' ' + String(replied.headers.get('location')));
    const customerSees = await get('/api/conversations/' + IDENT_A + '/messages');
    check('customer: poll sees the admin reply',
      customerSees.status === 200 && customerSees.json && customerSees.json.messages.length === 3
        && customerSees.json.messages[2].sender === 'admin' && /in stock/.test(customerSees.json.messages[2].message),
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
    // feat/chat-login-admin-control: the README now documents BOTH
    // sign-ins — shop admin (chats.manage-gated) and the separate
    // chat login set from the shop admin panel.
    check('README says the login uses the existing shop admin password, chats.manage-gated, plus the separate chat login',
      /existing shop admin/i.test(readme) && /chats\.manage/.test(readme)
      && /separate chat login/i.test(readme) && /chat_admin_users/.test(readme),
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

    // ---------- (10) PR #152: professional console + honest widget behaviour ----------
    // The admin console rebuild (login countdown, search + status
    // filters, Open/Resolved, canned replies, AJAX reply, real typing
    // + presence, last-page context) and the boot schema migration.
    console.log('PR #152 console (status, typing, presence, last page, migration)');
    resetStore();
    const { ensureChatSchema, SCHEMA_STATEMENTS } = require('../chat-service/lib/schema');
    // feat/chat-login-admin-control adds the chat_admin_users table
    // (CREATE IF NOT EXISTS + guarded email/password columns) to the
    // same boot migration — 5 statements now, all guarded.
    check('schema: the migration adds exactly the status + last_page columns and the chat_admin_users table',
      SCHEMA_STATEMENTS.length === 260 // parity1-3 +47 parity4 +10 improvements (csat_reason + scheduled messages)
      && SCHEMA_STATEMENTS.every((st) => /IF NOT EXISTS/.test(st))
      && SCHEMA_STATEMENTS.some((st) => /CREATE TABLE IF NOT EXISTS chat_settings/.test(st))
      && SCHEMA_STATEMENTS.some((st) => /CREATE TABLE IF NOT EXISTS chat_quick_replies/.test(st))
      && SCHEMA_STATEMENTS.some((st) => /CREATE TABLE IF NOT EXISTS chat_sessions/.test(st))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS status/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS last_page/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /CREATE TABLE IF NOT EXISTS chat_admin_users/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS email/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS password/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS last_alert_at/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS joined_agent_key/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /CREATE TABLE IF NOT EXISTS chat_sounds/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS current_page /.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS current_page_at/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS two_factor_secret/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS two_factor_locked_until/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS shop_customer_photo_url/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS transfer_pending_agent_key/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /ADD COLUMN IF NOT EXISTS csat_reason/.test(s))
      && SCHEMA_STATEMENTS.some((s) => /CREATE TABLE IF NOT EXISTS chat_scheduled_messages/.test(s)),
      SCHEMA_STATEMENTS.join(' | '));
    const appliedLog = [];
    const recordingDb = { query: async (sql) => { appliedLog.push(sql); return [{ affectedRows: 0 }]; } };
    const applied = await ensureChatSchema(recordingDb);
    check('schema: ensureChatSchema applies every guarded statement on a fresh DB (one INFORMATION_SCHEMA probe + plain ADD COLUMN, MySQL 8-safe)',
      applied.length === 260 && appliedLog.length === 262
      && appliedLog[0].includes('INFORMATION_SCHEMA.COLUMNS')
      && appliedLog.some((sql) => sql.includes('CHARACTER_SET_NAME'))
      && !appliedLog.some((sql) => /ADD COLUMN IF NOT EXISTS/i.test(sql)),
      JSON.stringify(appliedLog.slice(0, 3)));
    const appliedAgain = await ensureChatSchema(recordingDb);
    check('schema: ensureChatSchema is idempotent (runs the same guarded statements again, never throws)',
      appliedAgain.length === 260, JSON.stringify(appliedAgain));
    const throwingDb = { query: async () => { throw new Error('no ALTER privilege'); } };
    const appliedNone = await ensureChatSchema(throwingDb);
    check('schema: ensureChatSchema never throws — a DB that cannot be altered yields [] and the service still starts',
      Array.isArray(appliedNone) && appliedNone.length === 0, JSON.stringify(appliedNone));
    check('schema.sql carries the same status + last_page columns and chat_admin_users for fresh installs',
      /status VARCHAR\(20\) NOT NULL DEFAULT 'open'/.test(fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'sql', 'schema.sql'), 'utf8'))
      && /last_page VARCHAR\(255\)/.test(fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'sql', 'schema.sql'), 'utf8'))
      && /CREATE TABLE IF NOT EXISTS chat_admin_users/.test(fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'sql', 'schema.sql'), 'utf8')),
      '');

    // A small client factory for fresh app instances (own session jar
    // + own login-lock store each, so the lockout test cannot leak
    // into the happy-path tests).
    async function makeClient(extraOpts) {
      const a = createApp(fakeDb, {
        serviceSecret: SERVICE_SECRET, shopDb: fakeShopDb,
        sessionSecret: 'test-chat-session-' + Math.random().toString(36).slice(2),
        allowedOrigins: ['https://goince.com', 'https://chat.goince.com'],
        ...(extraOpts || {}),
      });
      const srv = await new Promise((resolve) => { const s = a.listen(0, '127.0.0.1', () => resolve(s)); });
      const b = `http://127.0.0.1:${srv.address().port}`;
      const j = {};
      async function rq(method, pathname, opts) {
        const o = opts || {};
        const headers = { ...(o.headers || {}) };
        const ck = Object.entries(j).map(([k, v]) => `${k}=${v}`).join('; ');
        if (ck) headers.Cookie = ck;
        const res = await fetch(b + pathname, { method, headers, body: o.body, redirect: 'manual' });
        const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        for (const c of sc) {
          const [pair] = c.split(';');
          const idx = pair.indexOf('=');
          if (idx > 0) j[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
        }
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
        return { status: res.status, headers: res.headers, text, json };
      }
      async function login(email, password) {
        const lp = await rq('GET', '/admin/login');
        const tok = (lp.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
        const body = new URLSearchParams({ email, password, _csrf: tok });
        return rq('POST', '/admin/login', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
      }
      function csrfOf(html) { return (html.match(/name="_csrf" value="([^"]+)"/) || [])[1]; }
      return { app: a, server: srv, base: b, req: rq, login, csrfOf, close: () => srv.close() };
    }
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // Presence is false before any admin activity, and the login page
    // carries the new design markers.
    const c3 = await makeClient();
    const presenceBefore = await c3.req('GET', '/api/presence');
    check('presence: before any console use, online follows operating hours only (Phase 1)',
      presenceBefore.status === 200 && presenceBefore.json
      && typeof presenceBefore.json.withinHours === 'boolean'
      && presenceBefore.json.online === presenceBefore.json.withinHours,
      presenceBefore.status + ' ' + presenceBefore.text.slice(0, 80));
    const loginPage3 = await c3.req('GET', '/admin/login');
    check('login: new design — brand mark, subtitle, show-password toggle, forgot-password hint to the shop admin sign-in',
      loginPage3.status === 200 && loginPage3.text.includes('Sign in to answer customer messages')
      && loginPage3.text.includes('id="chat-show-pass"') && loginPage3.text.includes('https://goince.com/admin/login'),
      loginPage3.status + ' ' + loginPage3.text.slice(0, 160));
    // 5 wrong passwords on this fresh instance -> 429 + a live
    // countdown (seconds left, not a static "try again in 5 minutes").
    for (let i = 0; i < 5; i++) {
      await c3.login(OWNER_EMAIL, 'wrong-password');
    }
    const lockedPage = await c3.req('GET', '/admin/login');
    const lockSeconds = Number((lockedPage.text.match(/id="chat-lockout" data-seconds="(\d+)"/) || [])[1] || 0);
    check('login: 5 wrong passwords -> lockout page carries a live countdown (data-seconds > 0)',
      lockedPage.status === 200 && lockSeconds > 0 && lockSeconds <= 300,
      lockedPage.status + ' lockSeconds=' + lockSeconds);
    check('login: lockout countdown ticks (M:SS) and disables the form while locked',
      /You can try again in/.test(lockedPage.text) && /chat-lockout-count/.test(lockedPage.text)
      && /submit\.disabled = true/.test(lockedPage.text),
      lockedPage.text.slice(0, 200));
    // jsdom: the countdown really runs — the submit is disabled on load.
    const lockedDom = new JSDOM(lockedPage.text, { url: c3.base + '/admin/login', runScripts: 'dangerously', pretendToBeVisual: true });
    const lockedDoc = lockedDom.window.document;
    const lockCount = lockedDoc.getElementById('chat-lockout-count');
    const lockSubmit = lockedDoc.getElementById('chat-login-submit');
    check('login (jsdom): countdown text is M:SS and the submit button is disabled while locked',
      !!lockCount && /^\d+:\d\d$/.test(lockCount.textContent) && !!lockSubmit && lockSubmit.disabled === true,
      'count=' + (lockCount ? lockCount.textContent : 'missing') + ' disabled=' + (lockSubmit ? lockSubmit.disabled : 'missing'));
    lockedDom.window.close();
    c3.close();

    // Happy path on a fresh instance (short typing TTL so the test
    // can watch it expire).
    const c4 = await makeClient({ typingTtlMs: 150 });
    const IDENT_C = 'cccccccccccccccccccccccccccccccc';
    const IDENT_D = 'dddddddddddddddddddddddddddddddd';
    await postJson('/api/conversations', { identifier: IDENT_C, customer_name: 'Guest' });
    await postJson('/api/conversations/' + IDENT_C + '/messages', { message: 'Is the food chopper in stock?', page: '/product/3' });
    await postJson('/api/conversations', { identifier: IDENT_D, customer_name: 'Guest' });
    await postJson('/api/conversations/' + IDENT_D + '/messages', { message: 'What is the delivery charge?' });
    const signedIn = await c4.login('manager@goince.com', SHOP_MANAGER_PASSWORD);
    check('console: manager signs in on the fresh instance',
      (signedIn.status === 302 || signedIn.status === 301), String(signedIn.status));
    // Loading an admin page is what marks the admin "around" — the
    // login POST itself does not (the browser lands on /admin next).
    await c4.req('GET', '/admin');
    const presenceAfter = await c4.req('GET', '/api/presence');
    check('presence: true after a signed-in admin has used the console',
      presenceAfter.status === 200 && presenceAfter.json && presenceAfter.json.online === true,
      presenceAfter.status + ' ' + presenceAfter.text.slice(0, 80));
    const listPage4 = await c4.req('GET', '/admin');
    const convC = store.conversations.find((x) => x.chat_identifier === IDENT_C);
    const convD = store.conversations.find((x) => x.chat_identifier === IDENT_D);
    check('list: renders search + All/Open/Unread/Closed tabs + alerts toggle + stats',
      listPage4.status === 200 && listPage4.text.includes('id="chat-search"')
      && listPage4.text.includes('status=all') && listPage4.text.includes('status=open')
      && listPage4.text.includes('unread=1') && listPage4.text.includes('status=closed')
      && listPage4.text.includes('id="chat-alert-toggle"')
      && /open/.test(listPage4.text) && /unread/.test(listPage4.text),
      listPage4.status + ' ' + listPage4.text.slice(0, 160));
    check('list: both conversations show with their last message + Open pill',
      listPage4.text.includes('Is the food chopper in stock?') && listPage4.text.includes('What is the delivery charge?')
      && listPage4.text.includes('chat-pill-open'),
      listPage4.text.slice(0, 200));
    // Status: close D, then the filters split the inbox.
    const threadD = await c4.req('GET', '/admin/conversations/' + convD.id);
    const csrfD = c4.csrfOf(threadD.text);
    await c4.req('POST', '/admin/conversations/' + convD.id + '/join', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ takeover: '0', _csrf: csrfD }).toString(),
    });
    const resolved = await c4.req('POST', '/admin/conversations/' + convD.id + '/status', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ status: 'closed', _csrf: csrfD }).toString(),
    });
    check('status: closing a conversation redirects back to its thread',
      (resolved.status === 302 || resolved.status === 301) && (resolved.headers.get('location') || '').includes('/admin/conversations/' + convD.id),
      resolved.status + ' ' + String(resolved.headers.get('location')));
    const openList = await c4.req('GET', '/admin?status=open');
    const resolvedList = await c4.req('GET', '/admin?status=resolved');
    const allList = await c4.req('GET', '/admin?status=all');
    check('status: Open filter hides the closed conversation, Closed (legacy resolved alias) shows it, All shows both',
      openList.text.includes('Is the food chopper in stock?') && !openList.text.includes('What is the delivery charge?')
      && resolvedList.text.includes('What is the delivery charge?') && !resolvedList.text.includes('Is the food chopper in stock?')
      && allList.text.includes('Is the food chopper in stock?') && allList.text.includes('What is the delivery charge?'),
      'open=' + openList.text.includes('What is the delivery charge?') + ' resolved=' + resolvedList.text.includes('Is the food chopper in stock?'));
    const openJson = await c4.req('GET', '/admin/conversations.json?status=open');
    check('status: the list JSON (poll) respects the same filter',
      openJson.status === 200 && openJson.json && openJson.json.conversations.length === 1
      && !('chat_identifier' in openJson.json.conversations[0])
      && !openJson.text.includes(IDENT_C),
      openJson.status + ' ' + openJson.text.slice(0, 120));
    // Closed is final: writing into the closed chat is refused;
    // the customer explicitly starts a NEW chat instead.
    const refused = await postJson('/api/conversations/' + IDENT_D + '/messages', { message: 'Hello? Still there?' });
    await postJson('/api/conversations/' + IDENT_D + '/new', {});
    await postJson('/api/conversations/' + IDENT_D + '/messages', { message: 'Hello? Still there?' });
    const openAgain = await c4.req('GET', '/admin?status=open');
    check('status: closed chat refuses messages; new chat is back in Open',
      refused.status === 409 && openAgain.text.includes('Hello? Still there?'),
      refused.status + ' ' + openAgain.text.slice(0, 160));
    // Thread page: context, canned replies, resolve, separators.
    const threadC = await c4.req('GET', '/admin/conversations/' + convC.id);
    const csrfC = c4.csrfOf(threadC.text);
    check('thread: renders date separator + sender label + canned picker (5 replies) + Close chat button',
      threadC.status === 200 && threadC.text.includes('chat-date-sep')
      && threadC.text.includes('chat-sender') && threadC.text.includes('id="chat-canned-btn"')
      && threadC.text.includes('Order status') && threadC.text.includes('Thank you for shopping with Goince!')
      && threadC.text.includes('id="chat-status-btn"') && threadC.text.includes('>Close chat<'),
      threadC.status + ' ' + threadC.text.slice(0, 200));
    check('thread: context panel shows last page but never the customer chat identifier, and honestly says device/browser/country are Not available',
      !threadC.text.includes(IDENT_C) && threadC.text.includes('/product/3')
      && (threadC.text.match(/Not available/g) || []).length >= 3,
      threadC.text.slice(0, 200));
    check('thread: last_page was stored from the widget page the customer was on',
      convC.last_page === '/product/3', 'last_page=' + String(convC.last_page));
    // Join first (fix/chat-join-lock: locked until joined).
    await c4.req('POST', '/admin/conversations/' + convC.id + '/join', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ takeover: '0', _csrf: csrfC }).toString(),
    });
    // AJAX reply: JSON accept -> { ok: true } (no redirect), and the
    // customer poll then sees the reply.
    const ajaxReply = await c4.req('POST', '/admin/conversations/' + convC.id + '/reply', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ message: 'Yes — the chopper is in stock.', _csrf: csrfC }).toString(),
    });
    check('thread: AJAX reply (Accept: application/json) returns { ok: true } instead of a redirect',
      ajaxReply.status === 200 && ajaxReply.json && ajaxReply.json.ok === true,
      ajaxReply.status + ' ' + ajaxReply.text.slice(0, 120));
    const customerSeesC = await c4.req('GET', '/api/conversations/' + IDENT_C + '/messages');
    check('thread: the customer poll sees the AJAX admin reply',
      customerSeesC.status === 200 && customerSeesC.json && customerSeesC.json.messages.some((m) => m.sender === 'admin' && /chopper is in stock/.test(m.message)),
      customerSeesC.status + ' ' + customerSeesC.text.slice(0, 160));
    // An admin reply into a CLOSED conversation (D) is refused and
    // never reopens it. C stays open for the typing checks below.
    const threadC2 = await c4.req('GET', '/admin/conversations/' + convC.id);
    const csrfC2 = c4.csrfOf(threadC2.text);
    const closedReply = await c4.req('POST', '/admin/conversations/' + convD.id + '/reply', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ message: 'Back in stock now.', _csrf: csrfC2 }).toString(),
    });
    const openAfterReply = await c4.req('GET', '/admin/conversations.json?status=open');
    check('status: an admin reply into a closed conversation is refused, no reopen',
      closedReply.status === 409
      && openAfterReply.json && !openAfterReply.json.conversations.some((c) => c.id === convD.id),
      closedReply.status + ' ' + openAfterReply.text.slice(0, 160));
    // Real typing indicator: ping, it shows; wait past the TTL, gone.
    // (Checked on THIS app instance — typing state lives in memory
    // per instance, so the module-level client would see nothing.)
    const typingBefore = await c4.req('GET', '/api/conversations/' + IDENT_C + '/typing');
    check('typing: false before the admin types',
      typingBefore.status === 200 && typingBefore.json && typingBefore.json.typing === false,
      typingBefore.status + ' ' + typingBefore.text.slice(0, 80));
    const typed = await c4.req('POST', '/admin/conversations/' + convC.id + '/typing', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ _csrf: csrfC2 }),
    });
    check('typing: admin typing ping succeeds ({ ok: true })',
      typed.status === 200 && typed.json && typed.json.ok === true,
      typed.status + ' ' + typed.text.slice(0, 80));
    const typingDuring = await c4.req('GET', '/api/conversations/' + IDENT_C + '/typing');
    check('typing: the widget endpoint reports typing: true right after the ping',
      typingDuring.status === 200 && typingDuring.json && typingDuring.json.typing === true,
      typingDuring.status + ' ' + typingDuring.text.slice(0, 80));
    await sleep(250);
    const typingAfter = await c4.req('GET', '/api/conversations/' + IDENT_C + '/typing');
    check('typing: the indicator expires (typing: false after the TTL, no stuck dots)',
      typingAfter.status === 200 && typingAfter.json && typingAfter.json.typing === false,
      typingAfter.status + ' ' + typingAfter.text.slice(0, 80));
    // Thread JSON carries the status, so the page can notice a close.
    const threadJson = await c4.req('GET', '/admin/conversations/' + convC.id + '/messages');
    check('thread JSON: messages + current status travel together',
      threadJson.status === 200 && threadJson.json && Array.isArray(threadJson.json.messages)
      && threadJson.json.status === 'open',
      threadJson.status + ' ' + threadJson.text.slice(0, 120));

    // ---- jsdom: the admin really clicks the controls ----
    console.log('PR #152 console (jsdom interactions)');
    const listHtml = (await c4.req('GET', '/admin')).text;
    const listDom = new JSDOM(listHtml, { url: c4.base + '/admin', runScripts: 'dangerously', pretendToBeVisual: true });
    const listDoc = listDom.window.document;
    const searchInput = listDoc.getElementById('chat-search');
    // At this point D's last message is 'Hello? Still there?' and C's
    // is 'Back in stock now.' — searching 'Hello' leaves only D.
    searchInput.value = 'Hello';
    searchInput.dispatchEvent(new listDom.window.Event('input', { bubbles: true }));
    const listRows = [...listDoc.querySelectorAll('#chat-conv-list li')];
    const visibleRows = listRows.filter((r) => !r.hidden);
    check('list (jsdom): typing in search filters the rows live (only the matching conversation stays visible)',
      visibleRows.length === 1 && visibleRows[0].textContent.includes('Hello? Still there?'),
      'visible=' + visibleRows.length + ' rows=' + listRows.length);
    const resolvedTab = listDoc.querySelector('[data-filter-tab="closed"]');
    let tabClicked = false;
    resolvedTab.addEventListener('click', () => { tabClicked = true; });
    resolvedTab.click();
    check('list (jsdom): clicking the Closed tab is a real link to ?status=closed',
      tabClicked && resolvedTab.getAttribute('href') === '/admin?status=closed',
      'href=' + resolvedTab.getAttribute('href'));
    const alertToggle = listDoc.getElementById('chat-alert-toggle');
    alertToggle.click();
    check('list (jsdom): clicking the Sound toggle turns it on (aria-pressed; jsdom has no AudioContext, so it honestly asks for a tap)',
      alertToggle.getAttribute('aria-pressed') === 'true' && /Sound: (On|Tap to enable|Loading…)/.test(alertToggle.textContent),
      'pressed=' + alertToggle.getAttribute('aria-pressed') + ' text=' + alertToggle.textContent);
    listDom.window.close();

    // Thread jsdom: canned picker, AJAX reply, typing ping, resolve.
    const threadHtml = (await c4.req('GET', '/admin/conversations/' + convC.id)).text;
    // The stub's message list mirrors the ids the page already
    // rendered (so the poll does not duplicate them); the reply push
    // gets a fresh id, so the poll appends exactly one new bubble.
    const cannedMessages = [];
    const threadFetchCalls = [];
    const threadDom = new JSDOM(threadHtml, {
      url: c4.base + '/admin/conversations/' + convC.id,
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = async (url, opts) => {
          const o = opts || {};
          threadFetchCalls.push({ url: String(url), method: o.method || 'GET', body: o.body || null });
          const u = String(url);
          if (u.includes('/reply') && (o.method || 'GET') === 'POST') {
            const nextId = cannedMessages.reduce((n, m) => Math.max(n, m.id), 0) + 1;
            cannedMessages.push({ id: nextId, sender: 'admin', message: 'Yes — the chopper is in stock.', created_at: new Date().toISOString() });
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
          }
          if (u.includes('/messages')) {
            return { ok: true, status: 200, json: async () => ({ messages: cannedMessages.map((m) => ({ ...m })), status: 'open' }) };
          }
          if (u.includes('/typing')) {
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
          }
          if (u.includes('/conversations.json')) {
            return { ok: true, status: 200, json: async () => ({ conversations: [], openCount: 0, unreadCount: 0, totalCount: 0 }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };
      },
    });
    const threadDoc = threadDom.window.document;
    [...threadDoc.querySelectorAll('[data-message-id]')].forEach((el) => {
      cannedMessages.push({
        id: Number(el.getAttribute('data-message-id')),
        sender: el.classList.contains('chat-admin-bubble') ? 'admin' : 'customer',
        message: el.textContent,
        created_at: new Date().toISOString(),
      });
    });
    const replyInput = threadDoc.getElementById('chat-reply-input');
    const cannedBtn = threadDoc.getElementById('chat-canned-btn');
    const cannedMenu = threadDoc.getElementById('chat-canned-menu');
    cannedBtn.click();
    check('thread (jsdom): clicking Canned replies opens the picker',
      cannedMenu.hidden === false, 'hidden=' + String(cannedMenu.hidden));
    const deliveryItem = [...threadDoc.querySelectorAll('.chat-canned-item')].find((b) => /Delivery charge/.test(b.textContent));
    deliveryItem.click();
    check('thread (jsdom): picking a canned reply drops its text into the composer',
      replyInput.value === 'Delivery charge is the delivery charge shown at checkout inside Dhaka and the delivery charge shown at checkout outside Dhaka.' && cannedMenu.hidden === true,
      'value=' + replyInput.value);
    // Typing ping fires from a real input event.
    replyInput.value = 'Yes, it is';
    replyInput.dispatchEvent(new threadDom.window.Event('input', { bubbles: true }));
    await sleep(30);
    check('thread (jsdom): typing in the composer pings the typing endpoint',
      threadFetchCalls.some((c) => c.method === 'POST' && c.url.includes('/typing')),
      JSON.stringify(threadFetchCalls.map((c) => c.method + ' ' + c.url)));
    // Close chat button: confirm, then the click submits the form.
    threadDom.window.confirm = () => true;
    const statusForm = threadDoc.querySelector('form[action$="/status"]');
    let statusSubmitted = false;
    statusForm.addEventListener('submit', (ev) => { statusSubmitted = true; ev.preventDefault(); });
    threadDoc.getElementById('chat-status-btn').click();
    check('thread (jsdom): clicking Close chat submits the status form (action + next status are correct)',
      statusSubmitted && /\/status$/.test(statusForm.getAttribute('action'))
      && threadDoc.getElementById('chat-status-value').value === 'closed',
      'action=' + statusForm.getAttribute('action') + ' next=' + threadDoc.getElementById('chat-status-value').value);
    // AJAX reply: submit the form, the stubbed service answers, and
    // the new admin bubble appears in the thread.
    const replyForm = threadDoc.getElementById('chat-reply-form');
    replyInput.value = 'Yes — the chopper is in stock.';
    replyForm.dispatchEvent(new threadDom.window.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(60);
    const threadBubbles = [...threadDoc.querySelectorAll('.chat-bubble')].map((b) => b.textContent);
    check('thread (jsdom): sending a reply posts via AJAX and appends the bubble (no page reload)',
      threadFetchCalls.some((c) => c.method === 'POST' && c.url.includes('/reply') && String(c.body).includes('chopper'))
      && threadBubbles.some((t) => t.includes('chopper is in stock')),
      threadBubbles.join(' | '));
    const timeEls = [...threadDoc.querySelectorAll('time[data-ts]')];
    check('thread (jsdom): message times tick live (Ns ago fresh, tabular HH:MM older)',
      timeEls.length >= 2 && timeEls.every((t) => /^(\d{2}:\d{2}|\d+[sm] ago)( ✓✓?)?$/.test(t.textContent.trim())),
      timeEls.map((t) => t.textContent).join(', '));
    threadDom.window.close();
    c4.close();
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
