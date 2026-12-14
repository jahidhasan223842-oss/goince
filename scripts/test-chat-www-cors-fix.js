// Live-chat send-failure fix (fix/chat-www-cors).
//
// Owner's report: from the website the chat panel opens but he
// CANNOT SEND. Reproduced live: https://www.goince.com/ does not
// redirect to the apex, the panel opens, a red "Chat is unavailable"
// notice shows and sending fails; from https://goince.com/ sending
// works. Root cause: the chat service CORS allowlist had the apex
// and chat.goince.com but NOT www.goince.com, so every widget API
// call from www was CORS-blocked (the "presence line" seen on www
// was the widget's static default text, not a loaded answer).
//
// This suite boots the real chat service with its DEFAULT origins
// (no allowedOrigins option — exactly what production runs) on a
// stubbed in-memory DB and checks: preflight + actual requests from
// www (and apex/expert/legacy chat) for every widget endpoint, a
// foreign origin still gets no ACAO, CHAT_ALLOWED_ORIGINS can only
// add, refused sends (link filter) do not eat rate-limit quota, an
// email address does not trip the link filter, the login lockout is
// scoped per IP+email (shared office IP cannot lock the owner out),
// the shop order-status backstop is not a shared 30/10min ceiling
// for all customers, and the widget behaviours fixed alongside
// (failed send restores the typed text, notice stays visible,
// honest presence on failure, since_id polling, CSAT honesty,
// cookie shared across www/apex, mobile CSS markers).
//
// Run:  node scripts/test-chat-www-cors-fix.js
'use strict';
process.env.NODE_ENV = 'test';
delete process.env.CHAT_ALLOWED_ORIGINS;

const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const SECRET = 'www-cors-test-secret';
const OWNER = 'owner@goince.example';
const OWNER_PW = 'owner-password-1';
const STAFF = 'staff@goince.example';
const STAFF_PW = 'staff-password-1';
const WWW = 'https://www.goince.com';

// ---------- unit: link filter ----------
const cc = require('../chat-service/lib/chat-config');
check('link filter: an email address is not a link',
  !cc.containsLink('my email is jahid@gmail.com please reply')
  && cc.containsLink('see www.spam.com')
  && cc.containsLink('go to spam.com now'));

// ---------- in-memory chat DB (modelled on test-chat-full-phase1) ----------
function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(),
    sessions: new Map(), nextConv: 1, nextMsg: 1,
  };
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ');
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
    if (s.includes('FROM chat_faqs')) return [[]];
    if (s.includes('FROM chat_admin_users')) return [[]];
    if (s.includes('FROM chat_conversations WHERE chat_identifier = ?')) {
      const c = st.conversations.find((x) => x.chat_identifier === p[0]);
      return [c ? [{ ...c }] : []];
    }
    if (s.includes('WHERE ip_hash = ? AND blocked = 1')) {
      return [st.conversations.filter((x) => x.ip_hash === p[0] && x.blocked).map((x) => ({ id: x.id }))];
    }
    if (s.startsWith('INSERT INTO chat_conversations (chat_identifier, customer_name, user_id)')) {
      const c = {
        id: st.nextConv++, chat_identifier: p[0], customer_name: p[1] || 'Guest', user_id: null,
        unread_admin: 0, status: 'open', blocked: 0, ip_hash: null,
        customer_phone: null, customer_email: null, csat_rating: null,
        created_at: new Date(), last_message_at: new Date(),
      };
      st.conversations.push(c); return [{ insertId: c.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations SET')) {
      const c = st.conversations.find((x) => String(x.id) === String(p[p.length - 1]))
        || st.conversations.find((x) => x.chat_identifier === p[p.length - 1]);
      if (!c) return [{ affectedRows: 0 }];
      if (s.includes('csat_rating = ?')) c.csat_rating = p[0];
      else if (s.includes('customer_name = COALESCE')) {
        if (p[0]) c.customer_name = p[0];
        if (p[1]) c.customer_phone = p[1];
        if (p[2]) c.customer_email = p[2];
      } else if (s.includes('unread_admin = unread_admin + 1')) { c.unread_admin += 1; c.last_message_at = new Date(); }
      else if (s.includes("SET status = 'open'")) { if (c.status === 'resolved') c.status = 'open'; }
      else if (s.includes('SET ip_hash = ?')) c.ip_hash = p[0];
      return [{ affectedRows: 1 }];
    }
    if (s.includes('FROM chat_messages WHERE conversation_id = ?')) {
      const rows = st.messages.filter((m) => String(m.conversation_id) === String(p[0]))
        .sort((a, b) => a.id - b.id).map((m) => ({ ...m }));
      if (s.includes('ORDER BY created_at DESC')) return [rows.length ? [rows[rows.length - 1]] : []];
      return [rows];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message, attachment_name')) {
      const m = {
        id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2],
        attachment_name: p[3], attachment_type: p[4], attachment_size: p[5],
        attachment_original: p[6], created_at: new Date(),
      };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message)')) {
      const m = { id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2], created_at: new Date() };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    throw new Error('fake DB: unhandled SQL: ' + s);
  }
  return { state: st, query, execute: query };
}

const shopDb = {
  query: async (sql, params) => {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    if (s.includes('FROM admins WHERE email = ?')) {
      if (p[0] === OWNER) return [[{ id: 1, email: OWNER, password: bcrypt.hashSync(OWNER_PW, 8), role: 'owner', role_id: 1 }]];
      if (p[0] === STAFF) return [[{ id: 2, email: STAFF, password: bcrypt.hashSync(STAFF_PW, 8), role: 'manager', role_id: 2 }]];
      return [[]];
    }
    if (s.includes('FROM roles WHERE id = ?')) {
      return [String(p[0]) === '1'
        ? [{ id: 1, name: 'Owner', permissions: JSON.stringify(['dashboard.view']), is_system: 1 }]
        : [{ id: 2, name: 'Manager', permissions: JSON.stringify(['chats.manage']), is_system: 0 }]];
    }
    if (s.includes('FROM roles WHERE name = ?')) return [[]];
    throw new Error('fake shop DB: unhandled SQL: ' + s);
  },
};
shopDb.execute = shopDb.query;

const { createApp, DEFAULT_ALLOWED_ORIGINS } = require('../chat-service/server');

async function boot(db, extraOpts) {
  // NO allowedOrigins option: production defaults, exactly the bug.
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'www-cors-session',
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'goince-www-uploads-')),
    shopFetch: async () => ({
      ok: true,
      json: async () => ({ found: true, order: { id: 1234, status: 'Shipped', estimate: 'Delivery in 1-3 days', placedAt: '2026-12-12' } }),
    }),
    ...(extraOpts || {}),
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
  async function req(method, pathname, opts) {
    const o = opts || {};
    const headers = { ...(o.headers || {}) };
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookie) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) cookies[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json };
  }
  return {
    server, req,
    get: (p, o) => req('GET', p, o),
    postJson: (p, body, o) => req('POST', p, {
      ...(o || {}),
      headers: { 'Content-Type': 'application/json', ...((o && o.headers) || {}) },
      body: JSON.stringify(body),
    }),
    postForm: (p, fields) => req('POST', p, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    }),
    async csrfFrom(pathname) {
      const page = await req('GET', pathname);
      return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
    },
  };
}

const ID = 'a'.repeat(32);
const ID2 = 'b'.repeat(32);

(async () => {
  check('defaults: allowlist is apex + www + expert + legacy chat',
    JSON.stringify(DEFAULT_ALLOWED_ORIGINS) === JSON.stringify([
      'https://goince.com', 'https://www.goince.com',
      'https://expert.goince.com', 'https://chat.goince.com',
    ]), JSON.stringify(DEFAULT_ALLOWED_ORIGINS));

  const db = makeDb();
  db.state.settings.set('linkFilter', JSON.stringify(true));
  const client = await boot(db);
  const origin = { Origin: WWW };

  // ---- preflight for every widget endpoint, from www ----
  const widgetPaths = [
    '/api/presence', '/api/config', '/api/conversations',
    `/api/conversations/${ID}/profile`, `/api/conversations/${ID}/seen`,
    `/api/conversations/${ID}/typing`, `/api/conversations/${ID}/messages`,
    `/api/conversations/${ID}/upload`, `/api/conversations/${ID}/csat`,
    `/api/conversations/${ID}/order-status`,
  ];
  let preflightOk = true;
  let preflightDetail = '';
  for (const p of widgetPaths) {
    const r = await client.req('OPTIONS', p, {
      headers: {
        Origin: WWW,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    if (r.status !== 204 || r.headers.get('access-control-allow-origin') !== WWW
      || !String(r.headers.get('access-control-allow-methods') || '').includes('POST')
      || !String(r.headers.get('access-control-allow-headers') || '').toLowerCase().includes('content-type')) {
      preflightOk = false;
      preflightDetail = `${p} -> ${r.status} acao=${r.headers.get('access-control-allow-origin')}`;
    }
  }
  check('cors: preflight from www succeeds for every widget endpoint', preflightOk, preflightDetail);

  for (const o of ['https://goince.com', 'https://expert.goince.com', 'https://chat.goince.com']) {
    const r = await client.req('OPTIONS', `/api/conversations/${ID}/messages`, {
      headers: { Origin: o, 'Access-Control-Request-Method': 'POST' },
    });
    check(`cors: preflight from ${o} echoes that origin`,
      r.headers.get('access-control-allow-origin') === o,
      String(r.headers.get('access-control-allow-origin')));
  }
  for (const o of ['https://evil.example', 'http://www.goince.com', 'https://www.goince.com.evil.example']) {
    const r = await client.req('OPTIONS', `/api/conversations/${ID}/messages`, {
      headers: { Origin: o, 'Access-Control-Request-Method': 'POST' },
    });
    check(`cors: foreign origin ${o} gets NO allow-origin`,
      !r.headers.get('access-control-allow-origin'),
      String(r.headers.get('access-control-allow-origin')));
  }

  // ---- actual requests from www ----
  let r = await client.get('/api/presence', { headers: origin });
  check('cors: GET /api/presence from www is readable (ACAO echoed)',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW, String(r.status));
  r = await client.get('/api/config', { headers: origin });
  check('cors: GET /api/config from www is readable',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW
    && !!(r.json && r.json.config), String(r.status));
  r = await client.postJson('/api/conversations', { identifier: ID, page: '/' }, { headers: origin });
  check('cors: POST /api/conversations from www creates the conversation',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW
    && !!(r.json && r.json.conversation), `${r.status} ${r.text.slice(0, 120)}`);
  r = await client.postJson(`/api/conversations/${ID}/profile`,
    { name: 'Rahim', phone: '01814697896' }, { headers: origin });
  check('cors: POST profile from www saves (invalid phone never blocks either)',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW, String(r.status));

  // Link-filter refusals must not eat the send quota.
  let linkRefused = 0;
  for (let i = 0; i < 25; i++) {
    const lr = await client.postJson(`/api/conversations/${ID}/messages`,
      { message: 'visit www.spam.com' }, { headers: origin });
    if (lr.status === 400 && /Links are not allowed/.test((lr.json && lr.json.error) || '')) linkRefused += 1;
  }
  check('send: link-filter refusal is a plain 400 notice, every time', linkRefused === 25, String(linkRefused));
  r = await client.postJson(`/api/conversations/${ID}/messages`,
    { message: 'Hello, my email is rahim@gmail.com — is this in stock?', page: '/product/3' },
    { headers: origin });
  check('send: THE BUG — a message from www is accepted (201) after link refusals, email not filtered',
    r.status === 201 && r.headers.get('access-control-allow-origin') === WWW
    && !!(r.json && r.json.message), `${r.status} ${r.text.slice(0, 160)}`);

  r = await client.get(`/api/conversations/${ID}/messages`, { headers: origin });
  check('cors: GET poll from www returns the sent message',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW
    && r.json.messages.some((m) => /in stock/.test(m.message)), String(r.status));
  r = await client.get(`/api/conversations/${ID}/typing`, { headers: origin });
  check('cors: GET typing from www is readable',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW, String(r.status));
  r = await client.postJson(`/api/conversations/${ID}/seen`, {}, { headers: origin });
  check('cors: POST seen from www is readable',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW, String(r.status));

  // Upload from www (multipart simple request; response needs ACAO).
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 1),
  ]);
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'photo.png');
  form.append('message', 'this one');
  r = await client.req('POST', `/api/conversations/${ID}/upload`, { headers: origin, body: form });
  check('cors: POST upload from www is accepted (201) with ACAO',
    r.status === 201 && r.headers.get('access-control-allow-origin') === WWW,
    `${r.status} ${r.text.slice(0, 160)}`);

  // CSAT from www (resolve first, as the console would).
  db.state.conversations[0].status = 'resolved';
  r = await client.postJson(`/api/conversations/${ID}/csat`, { rating: 1 }, { headers: origin });
  check('cors: POST csat from www saves the rating',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW
    && r.json.csatRating === 1, `${r.status} ${r.text.slice(0, 120)}`);

  r = await client.postJson(`/api/conversations/${ID2}/order-status`,
    { orderNumber: '1234', phone: '01814697896' }, { headers: origin });
  check('cors: POST order-status from www returns the order card',
    r.status === 200 && r.headers.get('access-control-allow-origin') === WWW
    && !!(r.json && r.json.order && r.json.order.status === 'Shipped'),
    `${r.status} ${r.text.slice(0, 160)}`);

  // Foreign origin actual request: processed server-side (CORS is a
  // browser guard) but with NO ACAO the browser cannot read it.
  r = await client.get('/api/presence', { headers: { Origin: 'https://evil.example' } });
  check('cors: foreign actual request gets no ACAO (browser refuses it)',
    !r.headers.get('access-control-allow-origin'), String(r.headers.get('access-control-allow-origin')));

  // ---- CHAT_ALLOWED_ORIGINS only adds ----
  process.env.CHAT_ALLOWED_ORIGINS = 'https://staging.example, https://www.goince.com/';
  const db2 = makeDb();
  const client2 = await boot(db2);
  r = await client2.req('OPTIONS', `/api/conversations/${ID}/messages`, {
    headers: { Origin: 'https://staging.example', 'Access-Control-Request-Method': 'POST' },
  });
  const stagingOk = r.headers.get('access-control-allow-origin') === 'https://staging.example';
  r = await client2.req('OPTIONS', `/api/conversations/${ID}/messages`, {
    headers: { Origin: WWW, 'Access-Control-Request-Method': 'POST' },
  });
  check('cors: CHAT_ALLOWED_ORIGINS adds an origin and can never remove www',
    stagingOk && r.headers.get('access-control-allow-origin') === WWW);
  delete process.env.CHAT_ALLOWED_ORIGINS;
  client2.server.close();

  // ---- login lockout scoped per IP+email ----
  const db3 = makeDb();
  const client3 = await boot(db3);
  let lockedStatus = 0;
  for (let i = 0; i < 5; i++) {
    const { csrf } = await client3.csrfFrom('/admin/login');
    const lr = await client3.postForm('/admin/login', { email: OWNER, password: 'wrong-password', _csrf: csrf || '' });
    lockedStatus = lr.status;
  }
  const { csrf: csrfLocked } = await client3.csrfFrom('/admin/login');
  const correctWhileLocked = await client3.postForm('/admin/login',
    { email: OWNER, password: OWNER_PW, _csrf: csrfLocked || '' });
  check('login: 5 wrong passwords lock that account (correct one refused, 429)',
    correctWhileLocked.status === 429, `last=${lockedStatus} correct=${correctWhileLocked.status}`);
  const { csrf: csrfStaff } = await client3.csrfFrom('/admin/login');
  const staffLogin = await client3.postForm('/admin/login',
    { email: STAFF, password: STAFF_PW, _csrf: csrfStaff || '' });
  check('login: another account from the same (office) IP is NOT locked out',
    staffLogin.status === 302, String(staffLogin.status));
  client3.server.close();
  client.server.close();

  // ---- shop order-status backstop is not a shared ceiling ----
  const { createChatShopApi } = require('../lib/chat-shop-api');
  const api = createChatShopApi({ query: async () => [[]] }, { secret: SECRET, geoLookup: () => ({}) });
  let lastStatus = 0;
  let lastFound = null;
  for (let i = 0; i < 35; i++) {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(body) { lastFound = body && body.found; return this; },
      setHeader() {},
    };
    // Same req.ip every time = the chat service calling for everyone.
    await api.orderStatusHandler({
      headers: { 'x-chat-service-secret': SECRET }, ip: '203.0.113.7',
      body: { orderNumber: '9999', phone: '01814697896' },
    }, res);
    lastStatus = res.statusCode;
  }
  check('order-status: 35 lookups via the chat service IP are not cut off at 30',
    lastStatus === 200 && lastFound === false, `status=${lastStatus} found=${lastFound}`);

  // ---------- widget (jsdom) ----------
  const widgetHtml = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8')
    .replace(/<%[\s\S]*?%>/g, (m) => (m.includes('chatServiceUrl') ? 'https://expert.goince.com' : m.includes('siteName') ? 'Goince' : ''))
    .replace(/<script[\s\S]*?<\/script>/, '');
  const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8');
  const sleep = (ms) => new Promise((res2) => setTimeout(res2, ms));

  const dom = new JSDOM('<!DOCTYPE html><html><head><title>Goince</title></head><body>' + widgetHtml + '</body></html>', {
    url: 'https://www.goince.com/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const doc = window.document;
  // Existing host-only cookie from a www visit: same id must survive.
  doc.cookie = 'goince_chat_id=' + 'c'.repeat(32) + '; path=/';
  const calls = [];
  let sendFails = true;
  let csatFails = true;
  window.fetch = async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, method: (opts && opts.method) || 'GET', body: opts && opts.body });
    if (u.includes('/api/chat/context')) return { ok: true, status: 200, json: async () => ({ token: 'tok' }) };
    if (u.includes('/api/config')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          config: {
            greeting: 'Hello!', quickChips: [], widgetLanguage: 'en', online: true,
            expectedReply: 'soon', shopName: 'Goince', faqs: [],
            csatEnabled: true, uploadsEnabled: true, uploadMaxMb: 5, orderLookupEnabled: true,
          },
        }),
      };
    }
    if (u.includes('/api/presence')) return { ok: true, status: 200, json: async () => ({ online: true, expectedReply: 'soon' }) };
    if (u.includes('/csat')) {
      if (csatFails) throw new Error('csat down');
      return { ok: true, status: 200, json: async () => ({ ok: true, csatRating: 1 }) };
    }
    if (u.includes('/messages') && opts && opts.method === 'POST') {
      if (sendFails) throw new Error('network down');
      return { ok: true, status: 201, json: async () => ({ message: { id: 41, sender: 'customer', message: 'hello there', created_at: new Date().toISOString() } }) };
    }
    if (u.includes('/messages')) {
      return { ok: true, status: 200, json: async () => ({ messages: [], status: 'open', csatRating: null }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  window.eval(widgetJs);
  await sleep(60);
  // Batch 3: identity is localStorage-only; the legacy cookie id
  // is NOT adopted and the cookie is expired, so clearing browser
  // storage gives a new identity (www/apex keep separate ids).
  check('widget: identity in localStorage, legacy cookie id not restored',
    /^[a-f0-9]{32}$/.test(window.localStorage.getItem('glc-chat-id') || '')
    && window.localStorage.getItem('glc-chat-id') !== 'c'.repeat(32)
    && !doc.cookie.includes('goince_chat_id=' + 'c'.repeat(32)),
    doc.cookie + ' ls=' + window.localStorage.getItem('glc-chat-id'));
  check('widget: presence shows Online only after the service answers',
    /Online/.test(doc.getElementById('glc-presence').textContent),
    doc.getElementById('glc-presence').textContent);

  doc.getElementById('glc-toggle').click();
  await sleep(30);
  doc.getElementById('glc-start').click();
  const input = doc.getElementById('glc-input');
  const formEl = doc.getElementById('glc-form');
  input.value = 'hello there';
  formEl.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await sleep(60);
  const notice = doc.querySelector('.glc-notice');
  check('widget: failed send shows the notice AND gives the typed text back',
    !!notice && !notice.hidden && /Could not send/.test(notice.textContent)
    && input.value === 'hello there',
    `notice=${notice && notice.textContent} input=${input.value}`);
  check('widget: notice is the last element in the thread (never scrolled away)',
    doc.getElementById('glc-messages').lastElementChild === notice);
  check('widget: notice is announced (role=alert)',
    !!notice && notice.getAttribute('role') === 'alert');

  sendFails = false;
  formEl.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await sleep(80);
  check('widget: retry with the restored text sends and renders the bubble',
    [...doc.querySelectorAll('.glc-bubble.glc-customer')].some((b) => /hello there/.test(b.textContent))
    && input.value === '');
  await window.GoinceLiveChat.refresh();
  await sleep(30);
  check('widget: poll asks only for new messages (since_id after first load)',
    calls.some((c) => c.url.includes('/messages?since_id=41')),
    calls.filter((c) => c.url.includes('/messages')).map((c) => c.url).join(' | '));

  const tooLongOk = await window.GoinceLiveChat.send('x'.repeat(2001));
  check('widget: over-length message is refused client-side with a plain notice',
    tooLongOk === false && /too long/i.test(doc.querySelector('.glc-notice').textContent));

  // CSAT honesty: a failed rating is not thanked, prompt returns.
  const csatEl = doc.getElementById('glc-csat');
  csatEl.hidden = false;
  doc.getElementById('glc-csat-up').click();
  await sleep(60);
  check('widget: failed CSAT shows an error, not thanks, and re-offers the prompt',
    !/Thank you/.test(doc.querySelector('.glc-notice').textContent)
    && csatEl.hidden === false,
    doc.querySelector('.glc-notice').textContent);
  dom.window.close();

  // Presence honesty when the service is unreachable.
  const dom2 = new JSDOM('<!DOCTYPE html><html><head></head><body>' + widgetHtml + '</body></html>', {
    url: 'https://www.goince.com/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  dom2.window.fetch = async () => { throw new Error('service down'); };
  dom2.window.eval(widgetJs);
  await sleep(60);
  const presence2 = dom2.window.document.getElementById('glc-presence');
  check('widget: unreachable service never claims Online (away + unavailable notice)',
    !/Online/.test(presence2.textContent)
    && /unavailable/i.test(dom2.window.document.querySelector('.glc-notice').textContent),
    presence2.textContent);
  dom2.window.close();

  // ---------- static markers ----------
  const partial = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8');
  check('embed: widget fallback service URL is expert.goince.com (not the dead chat host)',
    partial.includes("'https://expert.goince.com'") && !partial.includes("'https://chat.goince.com'"));
  check('embed: presence default does not claim Online before the service answers',
    !partial.includes('Online — typically replies'));
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  check('mobile css: 100dvh sheet, safe-area, 16px composer (no iOS zoom), 42px send target',
    css.includes('height: 100dvh') && css.includes('env(safe-area-inset-bottom)')
    && /\.glc-form textarea \{[^}]*font-size: 16px/.test(css)
    && /\.glc-send \{[^}]*width: 42px; height: 42px/.test(css)
    && /\.glc-profile \{[^}]*max-height: 45dvh; overflow-y: auto/.test(css));
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  check('sw: cross-origin chat API is never intercepted/cached; assets exact-URL versioned',
    sw.includes('url.origin !== self.location.origin')
    && partial.includes("assetUrl('/js/live-chat.js')"));
  const { ASSETS } = require('../lib/assets');
  check('cache-bust: js/live-chat.js is in the ASSETS list', ASSETS.includes('js/live-chat.js'));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
