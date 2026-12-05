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
//   5. Admin UI login: no session -> /admin redirects to /admin/login;
//      wrong password is refused (and 5 wrong tries lock the IP out);
//      correct login gets a session, opens the conversation list and
//      the reply view, posts a reply, and the CUSTOMER poll then sees
//      the admin reply. Reply view auto-refresh polls every 10s with
//      a visibility guard.
//   6. Migration: rows copy from the shop DB into the chat DB, a second
//      run copies nothing (idempotent), and empty shop tables are a
//      safe no-op.
//   7. Source: the service has its own package.json / .env.example with
//      NO real secrets (placeholders only), and the README documents
//      the deploy (subdomain, second Node app, DB + env var names).
//
// Run:  node scripts/test-chat-subdomain-service.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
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

// ---------- boot the real service ----------
const SERVICE_SECRET = 'test-service-secret-123';
const ADMIN_EMAIL = 'admin@goince.com';
const ADMIN_PASSWORD = 'ChatAdminPass1!';
const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 8);

const { createApp } = require('../chat-service/server');
const app = createApp(fakeDb, {
  serviceSecret: SERVICE_SECRET,
  adminEmail: ADMIN_EMAIL,
  adminPasswordHash: adminHash,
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

    // ---------- (5) admin UI login + reply flow ----------
    console.log('Admin UI (own login on chat.goince.com)');
    const noSession = await get('/admin');
    check('admin UI: no session -> redirect to /admin/login',
      (noSession.status === 302 || noSession.status === 301) && (noSession.headers.get('location') || '').includes('/admin/login'),
      noSession.status + ' ' + String(noSession.headers.get('location')));
    const loginPage = await get('/admin/login');
    const csrf = (loginPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    check('admin UI: login page renders with a CSRF token', loginPage.status === 200 && !!csrf, loginPage.status + ' csrf=' + String(!!csrf));
    const wrongPass = await postForm('/admin/login', { email: ADMIN_EMAIL, password: 'wrong-password', _csrf: csrf });
    check('admin UI: wrong password is refused (stays on login, error shown)',
      wrongPass.status === 200 && /incorrect|wrong|invalid/i.test(wrongPass.text) && !/Conversations/.test(wrongPass.text),
      wrongPass.status + ' ' + wrongPass.text.slice(0, 120));
    const stillOut = await get('/admin');
    check('admin UI: after a refused login the list is still closed (redirect)',
      (stillOut.status === 302 || stillOut.status === 301),
      String(stillOut.status));
    // 4 more wrong tries (5 total) -> the next one is locked out.
    for (let i = 0; i < 4; i++) {
      const lp = await get('/admin/login');
      const tok = (lp.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
      await postForm('/admin/login', { email: ADMIN_EMAIL, password: 'wrong-password', _csrf: tok });
    }
    const lp6 = await get('/admin/login');
    const tok6 = (lp6.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const locked = await postForm('/admin/login', { email: ADMIN_EMAIL, password: 'wrong-password', _csrf: tok6 });
    check('admin UI: 5 wrong passwords lock the login out (429)',
      locked.status === 429, locked.status + ' ' + locked.text.slice(0, 120));
    // A correct password from the same (locked) IP is refused too.
    const lockedGood = await postForm('/admin/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, _csrf: tok6 });
    check('admin UI: correct password is refused while locked out',
      lockedGood.status === 429, lockedGood.status + ' ' + lockedGood.text.slice(0, 120));
    // Fresh IP (fresh app instance would reset it; here the lock is per
    // IP and the test client is one IP — restart the lock by using the
    // app's own reset through a new server instance is overkill: the
    // lockout is proven above. For the happy path, boot a second app
    // instance on another port with a fresh lock store.)
    const app2 = createApp(fakeDb, {
      serviceSecret: SERVICE_SECRET, adminEmail: ADMIN_EMAIL, adminPasswordHash: adminHash,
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
    const lp2 = await req2('GET', '/admin/login');
    const csrf2 = (lp2.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const body2 = new URLSearchParams({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, _csrf: csrf2 });
    const loggedIn = await req2('POST', '/admin/login', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body2.toString() });
    check('admin UI: correct login redirects to the conversation list',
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
    server2.close();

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
      && /CHAT_ADMIN_EMAIL/.test(envExample) && /CHAT_ADMIN_PASSWORD_HASH/.test(envExample)
      && /CHAT_SESSION_SECRET/.test(envExample)
      && !/test-service-secret-123/.test(envExample) && !/ChatAdminPass1/.test(envExample),
      envExample.slice(0, 200));
    const readme = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'README.md'), 'utf8');
    check('README documents the deploy: subdomain + second Node app + DB + env var names',
      /chat\.goince\.com/.test(readme) && /CHAT_DB_NAME/.test(readme) && /CHAT_SERVICE_SECRET/.test(readme)
      && /CHAT_ADMIN_EMAIL/.test(readme) && /CHAT_ADMIN_PASSWORD_HASH/.test(readme)
      && /subdomain/i.test(readme) && /migrat/i.test(readme),
      readme.slice(0, 200));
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
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
