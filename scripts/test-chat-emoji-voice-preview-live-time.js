// Emoji / voice / attachment preview / live time + 2-day sweep
// (fix/chat-emoji-voice-preview-live-time).
//
// Owner report: emoji stored as "?", console voice silent, widget
// voice cannot be sent, attachments send immediately on select,
// times must tick live per second then minute, sidebar row right
// side empty. Plus a regression sweep of Dec 12-13 chat work.
//
// Run:  node scripts/test-chat-emoji-voice-preview-live-time.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' \u2014 ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'test-emoji-voice-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-emoji-voice-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(),
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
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
      else if (/^NOW\(\)$/i.test(expr)) row[col] = new Date();
      else if (/^NULL$/i.test(expr)) row[col] = null;
      else if (/^'[^']*'$/.test(expr)) row[col] = expr.slice(1, -1);
      else if (/^-?\d+$/.test(expr)) row[col] = Number(expr);
      else if (/^COALESCE\(\?,\s*[a-z_]+\)$/i.test(expr)) { const v = params[pi++]; if (v !== null && v !== undefined) row[col] = v; }
      else if (/^GREATEST\(COALESCE\([a-z_]+,\s*0\),\s*\?\)$/i.test(expr)) { row[col] = Math.max(row[col] || 0, params[pi++] || 0); }
      else if (/^unread_admin \+ 1$/i.test(expr)) row[col] = (row[col] || 0) + 1;
      else if (expr.includes('?')) pi += (expr.match(/\?/g) || []).length;
    }
    return pi;
  }
  function whereMatches(row, sql, params, usedParams) {
    const where = sql.split(/ WHERE /i)[1] || '';
    let pi = usedParams;
    for (const cond of where.split(/ AND /i)) {
      const c = cond.trim();
      let m;
      if ((m = c.match(/^([a-z_]+) = \?$/i))) { if (String(row[m[1]]) !== String(params[pi++])) return false; }
      else if ((m = c.match(/^([a-z_]+) IS NULL$/i))) { if (row[m[1]] !== null && row[m[1]] !== undefined) return false; }
      else if ((m = c.match(/^COALESCE\(([a-z_]+), ''\) = ''$/i))) { if (row[m[1]]) return false; }
      else if ((m = c.match(/^([a-z_]+) = '([^']*)'$/i))) { if (String(row[m[1]] || '') !== m[2]) return false; }
      else if ((m = c.match(/^([a-z_]+) = (\d+)$/i))) { if (Number(row[m[1]] || 0) !== Number(m[2])) return false; }
    }
    return true;
  }
  function updateRows(rows, table, s, p) {
    const setClause = s.slice(('UPDATE ' + table + ' SET').length).split(/ WHERE /i)[0];
    let affected = 0;
    for (const row of rows) {
      const probe = { ...row };
      const used = applySet(probe, setClause, p);
      if (whereMatches(row, s, p, used)) { Object.assign(row, probe); affected++; }
    }
    return [{ affectedRows: affected }];
  }
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    const p = params || [];
    if (s.includes('INFORMATION_SCHEMA.COLUMNS')) return [[]];
    if (s.startsWith('ALTER TABLE') || s.startsWith('CREATE TABLE')) return [{ affectedRows: 0 }];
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
    if (s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) return [st.canned.map((r) => ({ ...r }))];
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.nextCanned++, title: p[0], body: p[1], sort_order: p[2] };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) return [st.faqs.map((r) => ({ ...r }))];
    if (s.startsWith('SELECT * FROM chat_visitor_profiles WHERE visitor_key = ?')) {
      const row = st.profiles.get(p[0]);
      return [row ? [{ ...row }] : []];
    }
    if (s.startsWith('INSERT INTO chat_visitor_profiles')) {
      st.profiles.set(p[0], {
        visitor_key: p[0], customer_name: p[1], customer_phone: p[2],
        customer_email: p[3], profile_asked: p[4],
      });
      return [{ affectedRows: 1 }];
    }
    if (s.includes('FROM chat_admin_users')) {
      if (s.startsWith('SELECT')) return [st.agents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_admin_users')) {
      const row = { id: st.nextAgent++, email: p[0], password: p[1], created_at: new Date() };
      const lit = s.match(/VALUES \(\?, \?, \?, (\d), (\d), (\d)\)/);
      if (lit) { row.name = p[2]; row.is_active = Number(lit[1]); row.is_owner = Number(lit[2]); row.shop_managed = Number(lit[3]); }
      st.agents.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_admin_users SET')) return updateRows(st.agents, 'chat_admin_users', s, p);
    if (s.startsWith('DELETE FROM chat_admin_users')) { st.agents = []; return [{ affectedRows: 1 }]; }
    if (s.startsWith('SELECT id, name, stored_name, mime, size, created_at FROM chat_sounds')) return [st.sounds.map((r) => ({ ...r }))];
    if (s.includes('AS last_message') && s.includes('FROM chat_conversations')) {
      return [[...st.conversations]
        .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at))
        .map((c) => {
          const visible = st.messages.filter((m) => m.conversation_id === c.id && m.sender !== 'note' && !m.event_type)
            .sort((a, b) => b.id - a.id);
          const cust = st.messages.filter((m) => m.conversation_id === c.id && m.sender === 'customer');
          return {
            ...c,
            last_message: visible[0] ? visible[0].message : null,
            last_sender: visible[0] ? visible[0].sender : null,
            last_customer_message_id: cust.length ? Math.max(...cust.map((m) => m.id)) : null,
          };
        })];
    }
    if (s.startsWith('SELECT DISTINCT conversation_id FROM chat_messages WHERE message LIKE')) {
      const q = String(p[0]).replace(/%/g, '').toLowerCase();
      const ids = [...new Set(st.messages.filter((m) => m.message.toLowerCase().includes(q)).map((m) => m.conversation_id))];
      return [ids.map((conversation_id) => ({ conversation_id }))];
    }
    if (s.includes('FROM chat_conversations WHERE chat_identifier = ?')) {
      const rows = st.conversations
        .filter((x) => x.chat_identifier === p[0] || (p[1] && x.visitor_key === p[1]))
        .sort((a, b) => b.id - a.id).map((c) => ({ ...c }));
      return [rows];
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
        id: st.nextConv++, chat_identifier: p[0], visitor_key: null,
        customer_name: p[1] || 'Guest', user_id: p[2] || null,
        unread_admin: 0, status: 'open', blocked: 0, tags: null, ip_hash: null,
        customer_phone: null, customer_email: null, last_page: null,
        joined_agent_id: null, joined_agent_key: null, joined_by_name: null, joined_at: null,
        csat_rating: null, csat_at: null, resolved_at: null,
        closed_by: null, closed_at: null, closed_by_name: null,
        created_at: new Date(), last_message_at: new Date(),
      };
      st.conversations.push(c); return [{ insertId: c.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_conversations WHERE id = ?')) {
      st.conversations = st.conversations.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations SET')) return updateRows(st.conversations, 'chat_conversations', s, p);
    if (s.includes('COALESCE(SUM(unread_admin), 0)')) {
      return [[{ c: st.conversations.filter((x) => x.status === 'open').reduce((n, x) => n + (x.unread_admin || 0), 0) }]];
    }
    if (s.startsWith('SELECT attachment_name FROM chat_messages')) {
      return [st.messages.filter((m) => String(m.conversation_id) === String(p[0]) && m.attachment_name)
        .map((m) => ({ attachment_name: m.attachment_name }))];
    }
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
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message, attachment_name')) {
      const m = {
        id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2],
        attachment_name: p[3], attachment_type: p[4], attachment_size: p[5],
        attachment_original: p[6], sender_agent_id: p[7] || null, sender_name: p[8] || null,
        event_type: null, created_at: new Date(),
      };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message, sender_agent_id')) {
      const m = {
        id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2],
        sender_agent_id: p[3], sender_name: p[4], event_type: p[5], created_at: new Date(),
      };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message)')) {
      const m = { id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2], created_at: new Date() };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, created_at') && s.includes('FROM chat_conversations')) {
      return [st.conversations.map((c) => ({ ...c }))];
    }
    if (s.startsWith('SELECT conversation_id, sender, created_at FROM chat_messages')) {
      return [st.messages.filter((m) => ['customer', 'admin'].includes(m.sender))
        .map((m) => ({ conversation_id: m.conversation_id, sender: m.sender, created_at: m.created_at }))];
    }
    throw new Error('fake DB: unhandled SQL: ' + s);
  }
  return { state: st, query, execute: query };
}

const SHOP_OWNER = 'owner@shop.example';
const SHOP_OWNER_PW = 'ShopOwner-123';
const SHOP_MANAGER = 'manager@shop.example';
const SHOP_MANAGER_PW = 'ShopManager-123';
const shopDb = {
  query: async (sql, params) => {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    if (s.includes('FROM admins WHERE email = ?')) {
      if (p[0] === SHOP_OWNER) return [[{ id: 1, email: SHOP_OWNER, password: bcrypt.hashSync(SHOP_OWNER_PW, 8), role: 'owner', role_id: 1, display_name: 'Donal Owner' }]];
      if (p[0] === SHOP_MANAGER) return [[{ id: 2, email: SHOP_MANAGER, password: bcrypt.hashSync(SHOP_MANAGER_PW, 8), role: 'manager', role_id: 2, display_name: 'Mina Manager' }]];
      return [[]];
    }
    if (s.includes('FROM roles WHERE id = ?')) {
      return [p[0] === 1
        ? [{ id: 1, name: 'Owner', permissions: '[]', is_system: 1 }]
        : [{ id: 2, name: 'Manager', permissions: JSON.stringify(['chats.manage']), is_system: 1 }]];
    }
    if (s.includes('FROM roles WHERE name = ?')) return [[]];
    throw new Error('fake shop DB: unhandled ' + s);
  },
};
shopDb.execute = shopDb.query;

const { createApp } = require('../chat-service/server');
const schema = require('../chat-service/lib/schema');
const chatSounds = require('../chat-service/lib/chat-sounds');

async function boot(db, webhooks, extraOptions) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'emoji-voice-test-session',
    allowedOrigins: ['https://goince.com', 'https://www.goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example', ...(extraOptions || {}),
    shopFetch: async (url, opts) => {
      webhooks.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  function makeClient() {
    const jar = {};
    async function req(method, pathname, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
      for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        const [pair] = c.split(';');
        const idx = pair.indexOf('=');
        if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, headers: res.headers, text, json };
    }
    const client = {
      req,
      get: (p, o) => req('GET', p, o),
      postJson: (p, body, o) => req('POST', p, {
        ...(o || {}),
        headers: { 'Content-Type': 'application/json', ...((o && o.headers) || {}) },
        body: JSON.stringify(body),
      }),
      postForm: (p, fields, o) => req('POST', p, {
        ...(o || {}),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...((o && o.headers) || {}) },
        body: new URLSearchParams(fields).toString(),
      }),
      async login(email, password) {
        const page = await client.get('/admin/login');
        const csrf = (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
        return client.postForm('/admin/login', { _csrf: csrf, email, password });
      },
      async csrfFrom(pathname) {
        const page = await client.get(pathname);
        return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
      },
    };
    return client;
  }
  return { server, base, makeClient };
}

(async () => {
  const root = path.join(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const schema = require('../chat-service/lib/schema');
  const phase2 = require('../chat-service/lib/chat-phase2');

  // ---------- emoji root cause: charset ----------
  check('charset: every CREATE TABLE in schema.js names utf8mb4',
    schema.SCHEMA_STATEMENTS.filter((s) => s.startsWith('CREATE TABLE'))
      .every((s) => s.includes('DEFAULT CHARSET=utf8mb4')));
  const schemaSql = read('chat-service/sql/schema.sql');
  check('charset: schema.sql fresh installs are utf8mb4 (9 tables)',
    (schemaSql.match(/DEFAULT CHARSET=utf8mb4/g) || []).length === 9);
  check('charset: pool connection is utf8mb4',
    read('chat-service/lib/db.js').includes("charset: 'utf8mb4'"));
  {
    const calls = [];
    const db = { query: async (sql) => {
      calls.push(sql);
      if (sql.includes('CHARACTER_SET_NAME')) {
        return [[
          { TABLE_NAME: 'chat_messages', CHARACTER_SET_NAME: 'utf8mb3' },
          { TABLE_NAME: 'chat_messages', CHARACTER_SET_NAME: 'utf8mb3' },
          { TABLE_NAME: 'chat_conversations', CHARACTER_SET_NAME: 'latin1' },
          { TABLE_NAME: 'not_ours', CHARACTER_SET_NAME: 'latin1' },
        ]];
      }
      return [[]];
    } };
    const converted = await schema.ensureUtf8mb4(db);
    check('charset: sweep converts only our non-utf8mb4 tables, once each',
      JSON.stringify(converted) === JSON.stringify(['chat_messages', 'chat_conversations'])
      && calls.filter((s) => s.startsWith('ALTER TABLE')).length === 2
      && calls.every((s) => !s.includes('not_ours')));
    const okDb = { query: async () => [[]] };
    check('charset: already-utf8mb4 DB converts nothing (idempotent)',
      (await schema.ensureUtf8mb4(okDb)).length === 0);
    const badDb = { query: async () => { throw new Error('no privilege'); } };
    check('charset: probe failure never throws (service still starts)',
      (await schema.ensureUtf8mb4(badDb)).length === 0);
  }

  // ---------- live time + preview: source contracts ----------
  const alerts = read('chat-service/views/partials/alerts-script.ejs');
  check('live time: 1s ticker, Ns ago then Nm ago',
    alerts.includes('setInterval(tickLiveTimes, 1000)')
    && alerts.includes("return secs + 's ago'")
    && alerts.includes("return Math.floor(secs / 60) + 'm ago'"));
  const convRow = read('chat-service/views/partials/conv-row.ejs');
  check('live time: sidebar row time carries data-live-ago + data-ts',
    convRow.includes('data-live-ago') && convRow.includes('data-ts='));
  const thread = read('chat-service/views/conversation.ejs');
  check('sidebar rebuild (thread) includes the time element (red-box fix)',
    thread.includes("data-conv-time data-live-ago"));
  check('preview: console preview bar with caption + Send + Cancel',
    thread.includes('id="chat-attach-preview"')
    && thread.includes('id="chat-attach-preview-caption"')
    && thread.includes('id="chat-attach-preview-send"')
    && thread.includes('id="chat-attach-preview-cancel"')
    && thread.includes('stageChatFile'));
  check('preview: console select/paste/drop/voice all stage, none send directly',
    (thread.match(/stageChatFile\(/g) || []).length >= 4
    && !thread.includes('sendChatFile'));
  check('voice: console level meter + no-sound warning + Stop & preview',
    thread.includes('chat-voice-level-fill')
    && thread.includes('No sound detected')
    && thread.includes('Stop &amp; preview'));
  const widgetJs = read('public/js/live-chat.js');
  const widgetEjs = read('views/partials/live-chat-widget.ejs');
  check('preview: widget preview bar with caption + Send + Cancel',
    widgetEjs.includes('id="glc-attach-preview"')
    && widgetJs.includes('stageWidgetFile')
    && widgetJs.includes('uploadPendingWidgetFile'));
  check('voice: widget voice is never misread as video',
    widgetJs.includes('var isVideo = !isVoice &&')
    && thread.includes('var isVideo = !isVoice &&'));
  check('live time: widget bubbles + Seen tick every second',
    widgetJs.includes('setInterval(tickWidgetTimes, 1000)')
    && widgetJs.includes('data-glc-ts'));
  check('i18n: Bangla preview/voice/live-time strings present, no mojibake',
    widgetJs.includes('ভয়েস নোট — শুনে তারপর পাঠান')
    && widgetJs.includes('সেকেন্ড আগে')
    && !widgetJs.includes('\ufffd'));

  // ---------- end-to-end over HTTP ----------
  const db = makeDb();
  const { server, base, makeClient } = await boot(db, []);
  try {
    const visitor = makeClient();
    const id = 'b'.repeat(32);
    const origin = { Origin: 'https://www.goince.com' };
    // Emoji from the customer (name + message), www origin.
    let r = await visitor.postJson('/api/conversations/' + id + '/messages',
      { message: 'আসসালামু আলাইকুম 😊👍 দাম কত? ❤️', name: 'রহিম 😀', phone: '01712345678' },
      { headers: origin });
    check('emoji: customer message accepted from www', r.status === 201, r.text.slice(0, 160));
    const conv = db.state.conversations[0];
    check('emoji: visitor name stored intact',
      !!conv && String(conv.customer_name || '').includes('😀'),
      conv && conv.customer_name);
    r = await visitor.get('/api/conversations/' + id + '/messages', { headers: origin });
    check('emoji: widget poll returns emoji intact (not ?)',
      r.json && JSON.stringify(r.json).includes('😊')
      && !JSON.stringify(r.json.messages).includes('"?"'));

    const owner = makeClient();
    await owner.login(SHOP_OWNER, SHOP_OWNER_PW);
    const convId = conv.id;
    r = await owner.get('/admin/conversations/' + convId);
    const csrf = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    check('emoji: console thread renders customer emoji',
      r.text.includes('😊') && r.text.includes('রহিম'));
    check('live time: thread bubbles carry data-live-ago spans',
      r.text.includes('data-live-ago data-live-format="bubble"'));
    check('preview: thread HTML has the preview bar (hidden until staged)',
      r.text.includes('id="chat-attach-preview" hidden'));
    await owner.postForm('/admin/conversations/' + convId + '/join',
      { _csrf: csrf, takeover: '0' }, { headers: { Accept: 'application/json' } });
    r = await owner.postForm('/admin/conversations/' + convId + '/reply',
      { _csrf: csrf, message: 'ধন্যবাদ 🙏🎉 ডেলিভারি ৳60', note: '0' },
      { headers: { Accept: 'application/json' } });
    check('emoji: console reply accepted', r.json && r.json.ok === true, r.text.slice(0, 120));
    r = await visitor.get('/api/conversations/' + id + '/messages', { headers: origin });
    check('emoji: console emoji reaches the widget intact',
      JSON.stringify(r.json).includes('🙏') && JSON.stringify(r.json).includes('🎉'));
    // Canned reply with emoji + search with emoji.
    const settings = await owner.csrfFrom('/admin/settings');
    r = await owner.postForm('/admin/settings/canned',
      { _csrf: settings.csrf, title: 'Thanks 😊', body: 'Thank you! 🙏 Your order is confirmed ✅' },
      { headers: { Accept: 'application/json' } });
    r = await owner.get('/admin/conversations/' + convId);
    check('emoji: canned reply with emoji shows in the picker',
      r.text.includes('Thank you! 🙏') && r.text.includes('✅'));
    r = await owner.get('/admin/conversations.json?status=all&q=' + encodeURIComponent('😊'));
    check('emoji: inbox search finds the conversation by emoji',
      r.json && r.json.conversations.some((c) => c.id === convId));
    // Inbox row time is relative + ticking.
    r = await owner.get('/admin');
    check('live time: inbox row shows Ns ago with data-live-ago',
      /data-live-ago[^>]*>\d+s ago</.test(r.text), r.text.slice(0, 200));

    // ---------- voice formats end-to-end ----------
    async function upload(client, pathname, fileBuf, filename, fields, headers) {
      const form = new FormData();
      form.append('file', new Blob([fileBuf]), filename);
      for (const [k, v] of Object.entries(fields || {})) form.append(k, v);
      return client.req('POST', pathname,
        { body: form, headers: { Accept: 'application/json', ...(headers || {}) } });
    }
    const webm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60),
      Buffer.from('webm'), Buffer.alloc(400),
    ]);
    const mp4Voice = Buffer.concat([
      Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(400),
    ]);
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(400)]);
    // Widget voice (Chrome webm) — the "cannot be sent" path.
    r = await upload(visitor, '/api/conversations/' + id + '/upload',
      webm, 'voice-note.webm', { voice: '1' }, origin);
    check('voice: widget Chrome webm voice sends (201, audio)',
      r.status === 201 && r.json.message.attachment.type === 'audio/webm'
      && r.json.message.attachment.kind === 'audio'
      && /\.weba$/.test(r.json.message.attachment.url), r.text.slice(0, 160));
    const widgetVoiceUrl = r.json.message.attachment.url;
    // Widget voice (Safari mp4 brand isom) must not land as video.
    r = await upload(visitor, '/api/conversations/' + id + '/upload',
      mp4Voice, 'voice-note.m4a', { voice: '1', message: 'শুনুন 🎧' }, origin);
    check('voice: Safari audio/mp4 (isom brand) stored as audio m4a + caption emoji',
      r.status === 201 && r.json.message.attachment.type === 'audio/mp4'
      && /\.m4a$/.test(r.json.message.attachment.url)
      && r.json.message.message.includes('🎧'), r.text.slice(0, 160));
    // Console voice (ogg) + caption.
    r = await upload(owner, '/admin/conversations/' + convId + '/upload?_csrf=' + csrf,
      ogg, 'voice-note.ogg', { voice: '1', message: 'voice caption 😊' });
    check('voice: console ogg voice + caption accepted',
      r.json && r.json.ok === true, r.text.slice(0, 160));
    // Voice declared but image bytes -> honest refusal, not mislabel.
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200),
    ]);
    r = await upload(visitor, '/api/conversations/' + id + '/upload',
      png, 'voice-note.webm', { voice: '1' }, origin);
    check('voice: image bytes declared as voice are refused', r.status === 400);
    // Attachment with caption (photo) both directions already covered
    // elsewhere; here the caption emoji must round-trip.
    r = await upload(visitor, '/api/conversations/' + id + '/upload',
      png, 'photo.png', { message: 'এইটা 📸' }, origin);
    check('attach: photo + emoji caption accepted',
      r.status === 201 && r.json.message.message.includes('📸'), r.text.slice(0, 160));

    // ---------- served MIME + range for every audio extension ----------
    const exts = { weba: 'audio/webm', ogg: 'audio/ogg', m4a: 'audio/mp4',
      mp3: 'audio/mpeg', wav: 'audio/wav', webm: 'video/webm', mp4: 'video/mp4' };
    let mimeOk = true; let mimeDetail = '';
    for (const [ext, mime] of Object.entries(exts)) {
      const name = 'a'.repeat(32) + '.' + ext;
      fs.writeFileSync(path.join(uploadDir, name), Buffer.alloc(1000, 7));
      const res = await fetch(base + '/uploads/' + name);
      const ct = res.headers.get('content-type') || '';
      if (res.status !== 200 || !ct.includes(mime)
        || res.headers.get('accept-ranges') !== 'bytes'
        || !(res.headers.get('content-disposition') || '').includes('inline')) {
        mimeOk = false; mimeDetail = ext + ' -> ' + res.status + ' ' + ct;
      }
      await res.arrayBuffer();
    }
    check('voice: every audio/video extension served with playable MIME + ranges',
      mimeOk, mimeDetail);
    {
      const name = 'a'.repeat(32) + '.weba';
      const res = await fetch(base + '/uploads/' + name,
        { headers: { Range: 'bytes=0-99' } });
      check('voice: byte-range request returns 206 (seekable player)',
        res.status === 206
        && (res.headers.get('content-range') || '').includes('/1000'));
      await res.arrayBuffer();
    }
    // Cross-play: console sees widget voice as audio player; widget
    // poll carries console voice as audio kind.
    r = await owner.get('/admin/conversations/' + convId);
    check('voice: widget voice renders as audio player in console',
      r.text.includes('<audio controls') && r.text.includes(widgetVoiceUrl.split('/').pop()));
    r = await visitor.get('/api/conversations/' + id + '/messages', { headers: origin });
    check('voice: console voice reaches widget as audio kind',
      r.json.messages.some((m) => m.attachment && m.attachment.kind === 'audio'
        && m.attachment.type === 'audio/ogg'));
    // List payload leak sweep.
    r = await owner.get('/admin/conversations.json?status=all');
    const rowJson = JSON.stringify(r.json.conversations[0] || {});
    check('sweep: list payload has no identifier/visitor/ip/context leak',
      !rowJson.includes(id) && !rowJson.includes('ip_hash')
      && !rowJson.includes('visited_pages_json') && !rowJson.includes('shop_context_json'));
    check('sweep: widget payload has no note/event/draft leak',
      !JSON.stringify((await visitor.get('/api/conversations/' + id + '/messages',
        { headers: origin })).json).includes('Internal note'));
  } finally {
    server.close();
  }

  // ---------- widget jsdom: preview + explicit voice send ----------
  {
    const widgetHtml = read('views/partials/live-chat-widget.ejs')
      .replace(/<%[\s\S]*?%>/g, 'https://expert.goince.com');
    const dom = new JSDOM('<!DOCTYPE html><body>' + widgetHtml + '</body>',
      { url: 'https://www.goince.com/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    const calls = [];
    w.fetch = (url, opts) => {
      calls.push({ url: String(url), method: (opts && opts.method) || 'GET', body: opts && opts.body });
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => (String(url).includes('/api/config')
          ? { ok: true, config: { uploadsEnabled: true, greeting: 'Hi' } }
          : String(url).includes('/attach-json')
            ? { ok: true, message: { id: 99, sender: 'customer', message: '', created_at: new Date().toISOString() } }
            : { messages: [], status: 'open', profile: null }),
      });
    };
    w.URL.createObjectURL = () => 'blob:preview';
    w.URL.revokeObjectURL = () => {};
    w.eval(widgetJs);
    await sleep(30);
    // Stage a video via the file input: must NOT upload yet.
    const input = w.document.getElementById('glc-attach-input');
    const file = new w.File([new Uint8Array([0, 0, 0, 24])], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    await sleep(10);
    const bar = w.document.getElementById('glc-attach-preview');
    check('widget jsdom: selecting a video stages preview, uploads nothing',
      bar && !bar.hidden && !calls.some((c) => c.url.includes('/attach-json')));
    check('widget jsdom: preview shows a video player + caption + Send',
      !!bar.querySelector('video')
      && !!w.document.getElementById('glc-attach-preview-caption')
      && w.document.getElementById('glc-attach-preview-send').textContent === 'Send');
    // Cancel: still nothing uploaded, bar hides.
    w.document.getElementById('glc-attach-preview-cancel').click();
    check('widget jsdom: Cancel discards the staged file',
      bar.hidden && !calls.some((c) => c.url.includes('/attach-json')));
    // Stage again, caption, explicit Send uploads once with caption.
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    w.document.getElementById('glc-attach-preview-caption').value = 'my video 🎬';
    w.document.getElementById('glc-attach-preview-send').click();
    await sleep(30);
    const uploadCall = calls.find((c) => c.url.includes('/attach-json'));
    const uploadBody = uploadCall ? JSON.parse(uploadCall.body) : {};
    check('widget jsdom: explicit Send uploads the staged video as base64 JSON with caption',
      !!uploadCall && uploadBody.fileName === 'clip.mp4'
      && typeof uploadBody.dataBase64 === 'string' && uploadBody.dataBase64.length > 0
      && uploadBody.message === 'my video 🎬');
    dom.window.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
