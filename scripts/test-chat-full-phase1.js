// Chat full setup Phase 1 (feat/chat-full-setup-phase-1).
//
// Boots the real chat service on a stubbed in-memory DB that
// implements every table Phase 1 uses, and checks: owner config
// (greeting/chips/hours/language/link filter) via the console
// Settings page, canned CRUD + seeding + {name}/{delivery_*}
// substitution with shop-pushed charges, name/phone/email capture,
// tags, internal notes (never customer-visible), block, link
// filter, server-side message search, pagination, Seen both ways,
// delete, export, persistent sessions across an app restart,
// presence override, and the redesign markers (console + widget).
//
// Run:  node scripts/test-chat-full-phase1.js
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

const SECRET = 'phase1-test-secret';
const OWNER = 'owner@goince.example';
const OWNER_PW = 'owner-password-1';

// ---------- unit: chat-config ----------
const cc = require('../chat-service/lib/chat-config');
check('config: defaults — English, greeting, chips, hours 09-22',
  cc.DEFAULT_CONFIG.widgetLanguage === 'en'
  && cc.DEFAULT_CONFIG.greeting === 'Hello! How can I help you?'
  && cc.DEFAULT_CONFIG.quickChips.length === 3
  && cc.DEFAULT_CONFIG.hours.mon.open === '09:00');
check('config: sanitize clamps language/link/proactive',
  cc.sanitizeConfig({ widgetLanguage: 'xx' }).widgetLanguage === 'en'
  && cc.sanitizeConfig({ widgetLanguage: 'bn' }).widgetLanguage === 'bn'
  && cc.sanitizeConfig({ proactiveDelaySeconds: 99999 }).proactiveDelaySeconds === 600);
const cfgMoney = cc.sanitizeConfig({ deliveryInside: 70, deliveryOutside: 130 });
check('config: {name}/{delivery_*} substitution uses pushed amounts',
  cc.substituteVariables('Hi {name}, {delivery_inside}/{delivery_outside}', cfgMoney, { name: 'Rahim' }) === 'Hi Rahim, ৳70/৳130');
check('config: unknown delivery amount is an honest phrase, never a guess',
  !/৳\d/.test(cc.substituteVariables('{delivery_inside}', cc.sanitizeConfig({}), {})));
check('config: BD phone normalisation (+880 / 880 / local), junk rejected',
  cc.normalizeBdPhone('+8801814697896') === '01814697896'
  && cc.normalizeBdPhone('8801814697896') === '01814697896'
  && cc.normalizeBdPhone('01814697896') === '01814697896'
  && cc.normalizeBdPhone('12345') === null);
check('config: link detection', cc.containsLink('see https://spam.example/x') && cc.containsLink('www.spam.com') && !cc.containsLink('order 12345 please'));
check('config: ip hash is sha256 hex, not the raw IP',
  /^[a-f0-9]{64}$/.test(cc.hashIp('203.0.113.9')) && !cc.hashIp('203.0.113.9').includes('203'));
// 2026-12-14 is a Monday; 04:00 UTC = 10:00 Dhaka (open), 20:00 UTC = 02:00 Dhaka (closed).
check('hours: Asia/Dhaka evaluation (10:00 open, 02:00 closed)',
  cc.isWithinHours(cc.sanitizeConfig({}), new Date('2026-12-14T04:00:00Z')) === true
  && cc.isWithinHours(cc.sanitizeConfig({}), new Date('2026-12-14T20:00:00Z')) === false);
const closedMon = cc.sanitizeConfig({ hours: { mon: { open: '09:00', close: '22:00', closed: true } } });
check('hours: closed day respected', cc.isWithinHours(closedMon, new Date('2026-12-14T04:00:00Z')) === false);

// ---------- in-memory chat DB ----------
function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [],
    sessions: new Map(), chatLogin: null, nextConv: 1, nextMsg: 1, nextCanned: 1,
  };
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    // sessions
    if (s.startsWith('SELECT data, expires_at FROM chat_sessions')) {
      const row = st.sessions.get(p[0]);
      return [row ? [{ data: row.data, expires_at: row.expires_at }] : []];
    }
    if (s.startsWith('INSERT INTO chat_sessions')) {
      st.sessions.set(p[0], { data: p[1], expires_at: new Date(p[2] * 1000) });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_sessions')) { st.sessions.delete(p[0]); return [{ affectedRows: 1 }]; }
    // settings
    if (s.startsWith('SELECT setting_key, setting_value FROM chat_settings')) {
      return [[...st.settings.entries()].map(([setting_key, setting_value]) => ({ setting_key, setting_value }))];
    }
    if (s.startsWith('INSERT INTO chat_settings')) { st.settings.set(p[0], p[1]); return [{ affectedRows: 1 }]; }
    // canned
    if (s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) {
      return [[...st.canned].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT COALESCE(MAX(sort_order)')) {
      return [[{ m: st.canned.reduce((m, r) => Math.max(m, r.sort_order), -1) }]];
    }
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.nextCanned++, title: p[0], body: p[1], sort_order: p[2] };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_quick_replies SET title')) {
      // title, body, [shortcut,] id (shortcut: feat/chat-tawk-parity1)
      const row = st.canned.find((r) => r.id === Number(p[p.length - 1]));
      if (row) { row.title = p[0]; row.body = p[1]; if (p.length === 4) row.shortcut = p[2]; }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (s.startsWith('DELETE FROM chat_quick_replies')) {
      st.canned = st.canned.filter((r) => r.id !== Number(p[0])); return [{ affectedRows: 1 }];
    }
    // chat login
    if (s.startsWith('DELETE FROM chat_admin_users')) { st.chatLogin = null; return [{ affectedRows: 1 }]; }
    if (s.startsWith('INSERT INTO chat_admin_users')) { st.chatLogin = { email: p[0], password: p[1] }; return [{ insertId: 1 }]; }
    if (s.includes('FROM chat_admin_users')) return [st.chatLogin ? [{ ...st.chatLogin }] : []];
    // conversations
    if (s.includes('AS last_message') && s.includes('FROM chat_conversations')) {
      return [[...st.conversations]
        .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at))
        .map((c) => {
          const last = [...st.messages].filter((m) => m.conversation_id === c.id && m.sender !== 'note' && m.sender !== 'bot' && !m.event_type)
            .sort((a, b) => b.id - a.id)[0];
          return { ...c, last_message: last ? last.message : null };
        })];
    }
    if (s.startsWith('SELECT DISTINCT conversation_id FROM chat_messages WHERE message LIKE')) {
      const q = String(p[0]).replace(/%/g, '').toLowerCase();
      const ids = [...new Set(st.messages.filter((m) => m.message.toLowerCase().includes(q)).map((m) => m.conversation_id))];
      return [ids.map((conversation_id) => ({ conversation_id }))];
    }
    if (s.includes('FROM chat_conversations WHERE chat_identifier = ?')) {
      const c = st.conversations.find((x) => x.chat_identifier === p[0]);
      return [c ? [{ ...c }] : []];
    }
    if (s.startsWith('SELECT') && s.includes('FROM chat_conversations WHERE id = ?')) {
      const c = st.conversations.find((x) => String(x.id) === String(p[0]));
      return [c ? [{ ...c }] : []];
    }
    if (s.includes('WHERE ip_hash = ? AND blocked = 1')) {
      return [st.conversations.filter((x) => x.ip_hash === p[0] && x.blocked).map((x) => ({ id: x.id }))];
    }
    if (s.startsWith('INSERT INTO chat_conversations (chat_identifier, customer_name, user_id)')) {
      const c = {
        id: st.nextConv++, chat_identifier: p[0], customer_name: p[1] || 'Guest', user_id: null,
        unread_admin: 0, status: 'open', last_page: null, customer_phone: null, customer_email: null,
        tags: null, blocked: 0, ip_hash: null, customer_seen_at: null, admin_seen_at: null,
        created_at: new Date(), last_message_at: new Date(),
      };
      st.conversations.push(c); return [{ insertId: c.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_conversations WHERE id = ?')) {
      st.conversations = st.conversations.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations SET')) {
      const c = st.conversations.find((x) => String(x.id) === String(p[p.length - 1]))
        || st.conversations.find((x) => x.chat_identifier === p[p.length - 1]);
      if (!c) return [{ affectedRows: 0 }];
      if (s.includes('SET joined_agent_id = ?')) {
        // Join claim (fix/chat-join-lock): only while unjoined, or
        // takeover from the exact key in the last param.
        const takeoverKey = p.length > 4 ? p[p.length - 1] : null;
        if ((!c.joined_agent_key && !c.joined_by_name) || (takeoverKey && c.joined_agent_key === takeoverKey)) {
          c.joined_agent_id = p[0]; c.joined_agent_key = p[1]; c.joined_by_name = p[2]; c.joined_at = new Date();
        } else return [{ affectedRows: 0 }];
      } else if (s.includes('joined_agent_id = NULL')) {
        if (!s.includes("status = 'open'") || c.status === 'resolved') {
          c.joined_agent_id = null; c.joined_agent_key = null; c.joined_by_name = null; c.joined_at = null;
          if (c.status === 'resolved') c.status = 'open';
        }
      } else if (s.includes('customer_name = COALESCE')) {
        if (p[0]) c.customer_name = p[0];
        if (p[1]) c.customer_phone = p[1];
        if (p[2]) c.customer_email = p[2];
      } else if (s.includes('SET ip_hash = ?')) c.ip_hash = p[0];
      else if (s.includes('SET last_page = ?')) c.last_page = p[0];
      else if (s.includes('SET tags = ?')) c.tags = p[0];
      else if (s.includes('SET blocked = ?')) c.blocked = p[0];
      else if (s.includes('SET status = ?')) c.status = p[0];
      else if (s.includes("SET status = 'open'")) { if (c.status === 'resolved') c.status = 'open'; }
      else if (s.includes('customer_seen_at = NOW()')) c.customer_seen_at = new Date();
      else if (s.includes('admin_seen_at = NOW(), unread_admin = 0')) { c.admin_seen_at = new Date(); c.unread_admin = 0; }
      else if (s.includes('admin_seen_at = NOW()')) c.admin_seen_at = new Date();
      else if (s.includes('unread_admin = unread_admin + 1')) { c.unread_admin += 1; c.last_message_at = new Date(); }
      else if (s.includes('unread_admin = 0')) c.unread_admin = 0;
      else if (s.includes('last_message_at = NOW()')) c.last_message_at = new Date();
      return [{ affectedRows: 1 }];
    }
    if (s.includes('COALESCE(SUM(unread_admin), 0)')) {
      return [[{ c: st.conversations.reduce((n, x) => n + (x.unread_admin || 0), 0) }]];
    }
    // messages
    if (s.startsWith('DELETE FROM chat_messages WHERE conversation_id = ?')) {
      st.messages = st.messages.filter((m) => String(m.conversation_id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.includes('FROM chat_messages WHERE conversation_id = ?')) {
      const rows = st.messages.filter((m) => String(m.conversation_id) === String(p[0]))
        .sort((a, b) => a.id - b.id).map((m) => ({ ...m }));
      if (s.includes('ORDER BY created_at DESC')) return [rows.length ? [rows[rows.length - 1]] : []];
      return [rows];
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
      return [p[0] === OWNER
        ? [{ id: 1, email: OWNER, password: bcrypt.hashSync(OWNER_PW, 8), role: 'owner', role_id: 1 }]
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

const { createApp } = require('../chat-service/server');

async function boot(db, jar) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'phase1-session',
    allowedOrigins: ['https://goince.com'],
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = jar || {};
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
    server, cookies, req,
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
    async login() {
      const { csrf } = await this.csrfFrom('/admin/login');
      return this.postForm('/admin/login', { email: OWNER, password: OWNER_PW, _csrf: csrf || '' });
    },
  };
}

(async () => {
  const db = makeDb();
  const client = await boot(db);
  const ident = 'a'.repeat(32);
  const secretH = { 'x-chat-service-secret': SECRET };

  // Public config defaults
  let r = await client.get('/api/config');
  check('api/config: defaults served (greeting, 3 chips, English)',
    r.status === 200 && r.json.config.greeting === 'Hello! How can I help you?'
    && r.json.config.quickChips.length === 3 && r.json.config.widgetLanguage === 'en',
    r.text.slice(0, 160));

  // Profile capture + first message
  r = await client.postJson('/api/conversations', {
    identifier: ident, name: 'Rahim Uddin', phone: '+8801814697896', email: 'rahim@example.com', page: '/product/3',
  });
  check('capture: conversation created with name, config included',
    r.status === 200 && r.json.conversation.customer_name === 'Rahim Uddin' && !!r.json.config, r.text.slice(0, 160));
  const conv = db.state.conversations[0];
  check('capture: phone normalised + email + ip hash stored (no raw IP)',
    conv.customer_phone === '01814697896' && conv.customer_email === 'rahim@example.com'
    && /^[a-f0-9]{64}$/.test(conv.ip_hash || ''), JSON.stringify(conv));
  r = await client.postJson(`/api/conversations/${ident}/messages`, { message: 'Is the chopper in stock? zebra-word' });
  check('customer send works', r.status === 201, r.text.slice(0, 120));

  // Shop-config push (secret guard + amounts)
  r = await client.postJson('/api/admin/shop-config', { deliveryInside: 70, deliveryOutside: 130 });
  check('shop-config: refused without secret', r.status === 401, String(r.status));
  r = await client.postJson('/api/admin/shop-config', { deliveryInside: 70, deliveryOutside: 130, shopName: 'Goince' }, { headers: secretH });
  check('shop-config: pushed amounts stored', r.status === 200 && r.json.deliveryInside === 70, r.text.slice(0, 120));

  // Login + console
  r = await client.login();
  check('login: owner signs in', r.status === 302, String(r.status));
  r = await client.get('/admin');
  check('console list: name + phone snippet + preview shown',
    r.text.includes('Rahim Uddin') && r.text.includes('01814697896') && r.text.includes('zebra-word'));
  r = await client.get('/admin?q=zebra-word');
  check('search: finds conversation by message body (server-side)', r.text.includes('Rahim Uddin'));
  r = await client.get('/admin?q=no-such-text-xyz');
  check('search: no false positives', !r.text.includes('Rahim Uddin'));
  r = await client.get(`/admin/conversations/${conv.id}`);
  check('thread: canned seeded, {name} + pushed delivery amounts substituted',
    r.text.includes('Hello Rahim Uddin!') && r.text.includes('৳70 inside Dhaka and ৳130 outside Dhaka'),
    r.text.slice(r.text.indexOf('chat-canned-menu'), r.text.indexOf('chat-canned-menu') + 400));
  check('thread: call + WhatsApp links from captured phone',
    r.text.includes('href="tel:01814697896"') && r.text.includes('https://wa.me/8801814697896'));
  check('thread: textarea composer + emoji + note toggle present',
    r.text.includes('<textarea') && r.text.includes('id="chat-emoji-btn"') && r.text.includes('id="chat-note-toggle"'));
  const threadCsrf = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

  // Join first (fix/chat-join-lock: locked until joined), then act.
  r = await client.postForm(`/admin/conversations/${conv.id}/join`, { _csrf: threadCsrf, takeover: '0' });
  check('join: owner joins before acting', r.status === 302, String(r.status));

  // Internal note: stored, admin-visible, never customer-visible
  r = await client.postForm(`/admin/conversations/${conv.id}/reply`,
    { _csrf: threadCsrf, message: 'VIP customer, call first', note: '1' });
  check('note: saved via reply route', r.status === 302, String(r.status));
  r = await client.get(`/api/conversations/${ident}/messages`);
  // feat/chat-auto-reply: customer + bot fallback are visible;
  // the internal note never is.
  check('note: NOT in customer API', !r.text.includes('VIP customer')
    && r.json.messages.length === 2
    && r.json.messages.some((m) => m.sender === 'bot'));
  check('seen: customer sees adminSeenAt after admin opened thread', !!r.json.adminSeenAt);
  r = await client.get(`/admin/conversations/${conv.id}`);
  check('note: amber in thread + context notes', r.text.includes('chat-note-bubble') && r.text.includes('VIP customer'));

  // Customer seen -> admin JSON
  await client.postJson(`/api/conversations/${ident}/seen`, {});
  r = await client.get(`/admin/conversations/${conv.id}/messages`);
  check('seen: admin JSON carries customerSeenAt', !!r.json.customerSeenAt, r.text.slice(0, 160));

  // Tags
  r = await client.postForm(`/admin/conversations/${conv.id}/tags`, { _csrf: threadCsrf, tags: 'vip, order-issue' });
  check('tags: saved', db.state.conversations[0].tags === 'vip, order-issue');
  r = await client.get('/admin?q=vip');
  check('tags: searchable + chip in list', r.text.includes('Rahim Uddin') && r.text.includes('chat-tag'));

  // Settings page: greeting/chips/language/link filter/hours
  const { page: settingsPage, csrf: settingsCsrf } = await client.csrfFrom('/admin/settings');
  check('settings page: renders greeting/hours/canned sections',
    settingsPage.text.includes('Operating hours') && settingsPage.text.includes('Canned replies')
    && settingsPage.text.includes('৳70 inside Dhaka'));
  const form = {
    _csrf: settingsCsrf, greeting: 'Assalamu Alaikum! How can we help?',
    away_message: 'We are away, back at 9am.', expected_reply: 'usually replies in an hour',
    quick_chips: 'Price?\nDelivery charge?\nWarranty?',
    widget_language: 'bn', link_filter: '1',
    proactive_enabled: '1', proactive_message: 'Need help?', proactive_delay_seconds: '30',
  };
  for (const d of ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']) {
    form[`hours_${d}_open`] = '09:00'; form[`hours_${d}_close`] = '22:00';
  }
  form.hours_fri_closed = '1';
  r = await client.postForm('/admin/settings', form);
  check('settings: save redirects', r.status === 302, String(r.status));
  r = await client.get('/api/config');
  check('settings: public config follows (greeting/chips/language/away)',
    r.json.config.greeting.startsWith('Assalamu Alaikum') && r.json.config.quickChips[0] === 'Price?'
    && r.json.config.widgetLanguage === 'bn' && r.json.config.awayMessage.includes('back at 9am'),
    r.text.slice(0, 200));

  // Link filter on
  r = await client.postJson(`/api/conversations/${ident}/messages`, { message: 'visit www.spam.example now' });
  check('link filter: customer link refused with plain notice', r.status === 400 && /Links are not allowed/.test(r.json.error), r.text.slice(0, 120));

  // Canned CRUD
  const { csrf: csrf2 } = await client.csrfFrom('/admin/settings');
  await client.postForm('/admin/settings/canned', { _csrf: csrf2, title: 'Payment', body: 'Hello {name}, bKash is available.' });
  check('canned: add works', db.state.canned.some((c) => c.title === 'Payment'));
  const payment = db.state.canned.find((c) => c.title === 'Payment');
  await client.postForm('/admin/settings/canned', { _csrf: csrf2, id: String(payment.id), title: 'Payment', body: 'Edited body' });
  check('canned: edit works', db.state.canned.find((c) => c.id === payment.id).body === 'Edited body');
  await client.postForm(`/admin/settings/canned/${payment.id}/delete`, { _csrf: csrf2 });
  check('canned: delete works', !db.state.canned.some((c) => c.id === payment.id));
  check('canned: seeds not duplicated', db.state.canned.filter((c) => c.title === 'Greeting').length === 1);

  // Presence override
  const { csrf: csrf3 } = await client.csrfFrom('/admin');
  await client.postForm('/admin/presence', { _csrf: csrf3 });
  r = await client.get('/api/presence');
  check('presence: Go away override forces offline', r.json.online === false, r.text.slice(0, 120));
  const { csrf: csrf4 } = await client.csrfFrom('/admin');
  await client.postForm('/admin/presence', { _csrf: csrf4 });

  // Pagination: 25 more conversations
  for (let i = 0; i < 25; i++) {
    db.state.conversations.push({
      id: db.state.nextConv++, chat_identifier: String(i).padStart(32, 'b'),
      customer_name: 'Pager ' + i, user_id: null, unread_admin: 0, status: 'open',
      last_page: null, customer_phone: null, customer_email: null, tags: null, blocked: 0,
      ip_hash: null, customer_seen_at: null, admin_seen_at: null,
      created_at: new Date(), last_message_at: new Date(Date.now() - i * 1000),
    });
  }
  r = await client.get('/admin?status=all&page=1');
  check('pagination: page 1 of 2 with Older link', r.text.includes('Page 1 of 2') && r.text.includes('page=2'));
  r = await client.get('/admin?status=all&page=2');
  check('pagination: page 2 shows the rest', r.text.includes('Page 2 of 2'));

  // Export
  r = await client.get(`/admin/conversations/${conv.id}/export`);
  check('export: .txt transcript with labelled internal note',
    r.status === 200 && /text\/plain/.test(r.headers.get('content-type') || '')
    && r.text.includes('Rahim Uddin') && r.text.includes('[Internal note]: VIP customer'),
    r.text.slice(0, 160));

  // Block
  const { csrf: csrf5 } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
  await client.postForm(`/admin/conversations/${conv.id}/block`, { _csrf: csrf5, blocked: '1' });
  r = await client.postJson(`/api/conversations/${ident}/messages`, { message: 'hello again' });
  check('block: blocked visitor cannot send, plain notice', r.status === 403 && r.json.blocked === true, r.text.slice(0, 120));
  const ident2 = 'c'.repeat(32);
  r = await client.postJson(`/api/conversations/${ident2}/messages`, { message: 'same ip new id' });
  check('block: same IP hash also blocked', r.status === 403, r.text.slice(0, 120));
  const { csrf: csrf6 } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
  await client.postForm(`/admin/conversations/${conv.id}/block`, { _csrf: csrf6, blocked: '0' });
  r = await client.postJson(`/api/conversations/${ident}/messages`, { message: 'thank you' });
  check('block: unblock restores sending', r.status === 201, r.text.slice(0, 120));

  // Persistent session across restart (same DB + cookie, new app)
  const jar = { ...client.cookies };
  client.server.close();
  const client2 = await boot(db, jar);
  r = await client2.get('/admin');
  check('sessions: still signed in after app restart (MySQL store)', r.status === 200 && r.text.includes('Inbox'), String(r.status));

  // Delete
  const { csrf: csrf7 } = await client2.csrfFrom(`/admin/conversations/${conv.id}`);
  r = await client2.postForm(`/admin/conversations/${conv.id}/delete`, { _csrf: csrf7 });
  check('delete: conversation + messages gone',
    !db.state.conversations.some((c) => c.id === conv.id)
    && !db.state.messages.some((m) => m.conversation_id === conv.id),
    'status=' + r.status + ' convs=' + db.state.conversations.length + ' msgs=' + db.state.messages.length);
  client2.server.close();

  // Static redesign markers
  const head = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'views', 'partials', 'head.ejs'), 'utf8');
  check('ui: console redesign — dark teal palette, panes, dark vars',
    head.includes('348px minmax(0, 1fr) 308px')
    && head.includes('--accent: #0d9488') && head.includes('--gold: #e8a20b')
    && head.includes('html[data-theme="dark"]') && head.includes('#0a0e13')
    && head.includes('.chat-agents-panel') && head.includes('.chat-composer-tab'));
  const widget = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8');
  const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  check('widget: home state + profile ask + textarea + emoji',
    widget.includes('id="glc-home"') && widget.includes('id="glc-profile-phone"')
    && widget.includes('<textarea') && widget.includes('id="glc-emoji-btn"'));
  check('widget: config-driven, language strings, seen, grouping',
    widgetJs.includes('/api/config') && widgetJs.includes('STRINGS') && widgetJs.includes('glc-grouped'));
  check('widget css: position unchanged, mobile 100dvh sheet, dark theme',
    css.includes('#goince-live-chat { position: fixed; bottom: 96px')
    && css.includes('100dvh') && css.includes('html[data-theme="dark"] #goince-live-chat'));
  const shopLib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'chat-service.js'), 'utf8');
  check('shop: delivery push helper exists', shopLib.includes('postChatShopConfig') && shopLib.includes('/api/admin/shop-config'));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
