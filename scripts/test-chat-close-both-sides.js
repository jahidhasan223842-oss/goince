// Chat close from both sides + remembered client details
// (feat/chat-close-both-sides).
//
// Owner ask: the client can close the chat, the agent can close
// the chat, closed means closed from both sides and the client
// opens a new chat; name/email given once are never asked again.
//
// Boots the real chat service on an in-memory DB and checks:
// customer close / agent close / owner close, no reopen by
// message/reply/join (explicit agent reopen from History works),
// explicit new chat (fresh unjoined
// thread, same visitor, ring), remembered profile (save, skip,
// edit, legacy derivation, signed-in merge), CSAT on close,
// transcript once, blocked visitor stays blocked, closed list
// filter + legacy resolved rows, export, and the widget/console
// UI in jsdom (End chat, closed view, Start new chat, Chatting
// as + Edit, Bangla strings).
//
// Run:  node scripts/test-chat-close-both-sides.js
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
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'test-close-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-close-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

// ---------- in-memory chat DB ----------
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

async function boot(db, webhooks) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'close-test-session',
    allowedOrigins: ['https://goince.com', 'https://www.goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example',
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
  // ---------- schema ----------
  check('schema: close + visitor profile statements are guarded',
    schema.SCHEMA_STATEMENTS.some((x) => x.includes('ADD COLUMN IF NOT EXISTS visitor_key'))
    && schema.SCHEMA_STATEMENTS.some((x) => x.includes('ADD COLUMN IF NOT EXISTS closed_by'))
    && schema.SCHEMA_STATEMENTS.some((x) => x.includes('CREATE TABLE IF NOT EXISTS chat_visitor_profiles'))
    && schema.SCHEMA_STATEMENTS.every((x) => /IF NOT EXISTS/.test(x)));
  const executed = [];
  const mysql8Db = {
    query: async (sql) => {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      executed.push(s);
      if (s.includes('INFORMATION_SCHEMA.COLUMNS')) return [[]];
      if (/ADD COLUMN IF NOT EXISTS/i.test(s)) throw new Error('MySQL 8 syntax error');
      return [{ affectedRows: 0 }];
    },
  };
  const applied = await schema.ensureChatSchema(mysql8Db);
  check('schema: migration is MySQL 8-safe (plain ADD COLUMN only)',
    applied.length === schema.SCHEMA_STATEMENTS.length
    && !executed.some((x) => /ADD COLUMN IF NOT EXISTS/i.test(x))
    && executed.some((x) => /ALTER TABLE chat_conversations ADD COLUMN visitor_key/.test(x))
    && executed.some((x) => /CREATE TABLE IF NOT EXISTS chat_visitor_profiles/.test(x)));

  const db = makeDb();
  const webhooks = [];
  const { server, makeClient } = await boot(db, webhooks);
  const anon = makeClient();
  const owner = makeClient();
  const manager = makeClient();
  const jsonH = { headers: { Accept: 'application/json' } };
  const ident = 'a'.repeat(32);
  try {
    await owner.login(SHOP_OWNER, SHOP_OWNER_PW);
    await manager.login(SHOP_MANAGER, SHOP_MANAGER_PW);

    // ---------- remembered profile: given once ----------
    let r = await anon.postJson(`/api/conversations/${ident}/messages`,
      { message: 'Hello, is the chopper available?', name: 'Rahim Uddin', phone: '01712345678', email: 'rahim@example.com' });
    check('setup: first message creates the chat with details', r.status === 201, r.text.slice(0, 120));
    const conv1 = db.state.conversations[0];
    check('profile: saved to the visitor profile table',
      db.state.profiles.get(ident)
      && db.state.profiles.get(ident).customer_name === 'Rahim Uddin'
      && db.state.profiles.get(ident).customer_email === 'rahim@example.com'
      && db.state.profiles.get(ident).profile_asked === 1);
    r = await anon.get(`/api/conversations/${ident}/messages`);
    check('profile: poll carries remembered details + asked (never ask again)',
      r.json.profile && r.json.profile.name === 'Rahim Uddin'
      && r.json.profile.email === 'rahim@example.com' && r.json.profile.asked === true
      && r.json.status === 'open' && r.json.conversationId === conv1.id, JSON.stringify(r.json.profile));

    // ---------- customer closes ----------
    r = await anon.postJson(`/api/conversations/${ident}/close`, {});
    check('customer close: ok, closed_by=customer, unread cleared',
      r.status === 200 && r.json.status === 'closed' && r.json.closedBy === 'customer'
      && conv1.status === 'closed' && conv1.closed_by === 'customer' && conv1.unread_admin === 0,
      r.text.slice(0, 160));
    check('customer close: system event for the console, hidden from widget',
      db.state.messages.some((m) => m.event_type === 'close' && m.message === 'Customer closed the chat'));
    r = await anon.get(`/api/conversations/${ident}/messages`);
    check('customer close: widget poll sees closed, no internal event leaked',
      r.json.status === 'closed' && r.json.closedBy === 'customer'
      && !r.json.messages.some((m) => /closed the chat/.test(m.message)));
    await sleep(80);
    const transcripts1 = webhooks.filter((w) => w.body.type === 'transcript');
    check('transcript: sent once on customer close to remembered email, no internal events',
      transcripts1.length === 1 && transcripts1[0].body.to === 'rahim@example.com'
      && !JSON.stringify(transcripts1[0].body.messages).includes('closed the chat'),
      JSON.stringify(webhooks.map((w) => w.body.type)));
    r = await anon.postJson(`/api/conversations/${ident}/close`, {});
    await sleep(50);
    check('customer close: idempotent, no second transcript/event',
      r.status === 200 && r.json.alreadyClosed === true
      && webhooks.filter((w) => w.body.type === 'transcript').length === 1
      && db.state.messages.filter((m) => m.event_type === 'close').length === 1);

    // ---------- closed: no implicit reopen ----------
    const msgCount = db.state.messages.length;
    r = await anon.postJson(`/api/conversations/${ident}/messages`, { message: 'hello again' });
    check('closed: customer message refused 409, nothing stored, no reopen',
      r.status === 409 && r.json.closed === true && conv1.status === 'closed'
      && db.state.messages.length === msgCount, r.text.slice(0, 140));
    r = await anon.postJson(`/api/conversations/${ident}/csat`, { rating: 1, conversationId: conv1.id });
    check('csat: rating works after customer close', r.status === 200 && conv1.csat_rating === 1);
    r = await anon.postJson(`/api/conversations/${ident}/csat`, { rating: -1, conversationId: conv1.id });
    check('csat: second vote refused', r.status === 409 && conv1.csat_rating === 1);

    // Console sees it closed; join popup must not appear; cannot join.
    let { page, csrf } = await manager.csrfFrom(`/admin/conversations/${conv1.id}`);
    check('console: closed banner + Closed pill + Reopen chat, no join banner, composer locked',
      page.text.includes('id="chat-closed-banner"') && page.text.includes('closed by the customer')
      && page.text.includes('>Closed</span>')
      && /id="chat-join-banner"[^>]*hidden/.test(page.text)
      && page.text.includes('placeholder="This chat has been closed"')
      && page.text.includes('Reopen chat') && !page.text.includes('cannot be reopened'));
    r = await manager.postForm(`/admin/conversations/${conv1.id}/join`, { _csrf: csrf, takeover: '0' }, jsonH);
    check('console: closed chat cannot be joined', r.status === 409 && r.json.closed === true);
    r = await manager.postForm(`/admin/conversations/${conv1.id}/status`, { _csrf: csrf, status: 'open' }, jsonH);
    check('console: agent reopen from History works, reopening agent joined',
      r.status === 200 && r.json.status === 'open' && conv1.status === 'open'
      && conv1.joined_by_name === 'Mina Manager' && !conv1.closed_by
      && db.state.messages.some((m) => m.event_type === 'reopen'
        && m.message === 'Mina Manager reopened the chat'), r.text.slice(0, 160));
    r = await anon.get(`/api/conversations/${ident}/messages`);
    check('console: widget poll sees reopened chat open again',
      r.json.status === 'open' && r.json.conversationId === conv1.id);
    // Close it again so the History/list checks below run on a
    // closed chat (second close sends a second transcript).
    r = await manager.postForm(`/admin/conversations/${conv1.id}/status`, { _csrf: csrf, status: 'closed' }, jsonH);
    check('console: reopened chat can be closed again by the joined agent',
      r.status === 200 && conv1.status === 'closed' && conv1.closed_by === 'agent');
    await sleep(80);
    const decision = chatSounds.decideAlerts(
      [{ id: conv1.id, status: conv1.status, blocked: 0, joined_agent_key: null, last_customer_message_id: 1, last_sender: 'customer' }],
      {});
    check('ring: closed unjoined chat never rings', decision.ring === false);
    r = await manager.get(`/admin/conversations/${conv1.id}/export`);
    check('export: closed transcript exports with closed-by line',
      r.status === 200 && r.text.includes('Status: Closed by Mina Manager')
      && r.text.includes('Customer closed the chat')
      && r.text.includes('Mina Manager reopened the chat'));
    r = await manager.get('/admin?status=closed');
    check('list: Closed filter shows it, Open hides it',
      r.text.includes('Rahim Uddin') && r.text.includes('data-filter-tab="closed"'));
    r = await manager.get('/admin?status=open');
    check('list: Open filter hides the closed chat', !r.text.includes('Rahim Uddin'));
    r = await manager.get('/admin?status=resolved');
    check('list: legacy ?status=resolved still lands on Closed', r.text.includes('Rahim Uddin'));

    // ---------- explicit new chat ----------
    r = await anon.postJson(`/api/conversations/${ident}/new`, { page: '/product/3' });
    const conv2 = db.state.conversations[1];
    check('new chat: fresh conversation, same visitor, details inherited, not asked again',
      r.status === 201 && r.json.created === true && conv2 && conv2.id !== conv1.id
      && conv2.visitor_key === ident && conv2.chat_identifier !== ident
      && conv2.customer_name === 'Rahim Uddin' && conv2.customer_phone === '01712345678'
      && conv2.customer_email === 'rahim@example.com' && conv2.status === 'open'
      && !conv2.joined_agent_key, r.text.slice(0, 200));
    check('new chat: profile in response says asked + details',
      r.json.profile && r.json.profile.asked === true && r.json.profile.name === 'Rahim Uddin');
    r = await anon.postJson(`/api/conversations/${ident}/new`, {});
    check('new chat: double-tap while open is a no-op',
      r.status === 200 && r.json.created === false && db.state.conversations.length === 2);
    r = await anon.postJson(`/api/conversations/${ident}/messages`, { message: 'New question about delivery' });
    check('new chat: customer can message the new thread', r.status === 201
      && db.state.messages.some((m) => m.conversation_id === conv2.id && m.sender === 'customer'));
    const ringDecision = chatSounds.decideAlerts(
      [{ id: conv2.id, status: 'open', blocked: 0, joined_agent_key: null, last_customer_message_id: 99, last_sender: 'customer' }],
      {});
    check('ring: new unjoined chat rings again', ringDecision.ring === true);
    ({ page, csrf } = await manager.csrfFrom(`/admin/conversations/${conv2.id}`));
    check('console: new chat shows inherited name/phone + previous chat history link',
      page.text.includes('Rahim Uddin') && page.text.includes('01712345678')
      && page.text.includes('Previous chats')
      && page.text.includes(`/admin/conversations/${conv1.id}`));
    check('console: Call/WhatsApp links work on the new chat',
      page.text.includes('href="tel:01712345678"') && page.text.includes('https://wa.me/8801712345678'));

    // ---------- agent closes ----------
    r = await manager.postForm(`/admin/conversations/${conv2.id}/status`, { _csrf: csrf, status: 'closed' }, jsonH);
    check('agent close: unjoined non-owner cannot close', r.status === 409 && conv2.status === 'open');
    r = await manager.postForm(`/admin/conversations/${conv2.id}/join`, { _csrf: csrf, takeover: '0' }, jsonH);
    check('agent close: join first works', r.status === 200 && r.json.ok === true);
    r = await manager.postForm(`/admin/conversations/${conv2.id}/status`, { _csrf: csrf, status: 'closed' }, jsonH);
    check('agent close: joined agent closes, closed_by=agent with name',
      r.status === 200 && r.json.status === 'closed' && conv2.status === 'closed'
      && conv2.closed_by === 'agent' && conv2.closed_by_name === 'Mina Manager', r.text.slice(0, 160));
    check('agent close: console system event names the agent',
      db.state.messages.some((m) => m.conversation_id === conv2.id
        && m.event_type === 'close' && m.message === 'Mina Manager closed the chat'));
    r = await anon.get(`/api/conversations/${ident}/messages`);
    check('agent close: widget poll sees closed within one poll',
      r.json.status === 'closed' && r.json.closedBy === 'agent' && r.json.conversationId === conv2.id);
    r = await manager.postForm(`/admin/conversations/${conv2.id}/reply`,
      { _csrf: csrf, message: 'one more thing', note: '0' }, jsonH);
    check('closed: agent reply refused, no reopen', r.status === 409 && r.json.closed === true
      && conv2.status === 'closed');
    r = await manager.postForm(`/admin/conversations/${conv2.id}/reply`,
      { _csrf: csrf, message: 'internal follow-up note', note: '1' }, jsonH);
    check('closed: internal note still allowed for joined agent (never customer-visible)',
      r.status === 200 && db.state.messages.some((m) => m.sender === 'note' && m.conversation_id === conv2.id));
    r = await anon.get(`/api/conversations/${ident}/messages`);
    check('closed: internal note never reaches the widget',
      !r.json.messages.some((m) => /internal follow-up/.test(m.message)));
    await sleep(80);
    check('transcript: agent close also sends once (3rd incl. reopen re-close)',
      webhooks.filter((w) => w.body.type === 'transcript').length === 3);

    // Owner can close an unjoined chat.
    r = await anon.postJson(`/api/conversations/${ident}/new`, {});
    const conv3 = db.state.conversations[2];
    await anon.postJson(`/api/conversations/${ident}/messages`, { message: 'third chat' });
    const ownerCsrf = (await owner.csrfFrom(`/admin/conversations/${conv3.id}`)).csrf;
    r = await owner.postForm(`/admin/conversations/${conv3.id}/status`, { _csrf: ownerCsrf, status: 'closed' }, jsonH);
    check('owner close: owner may close an unjoined chat',
      r.status === 200 && conv3.status === 'closed' && conv3.closed_by_name === 'Donal Owner');

    // ---------- skip remembered + edit ----------
    const ident2 = 'b'.repeat(32);
    await anon.postJson(`/api/conversations/${ident2}/messages`, { message: 'hi there' });
    r = await anon.postJson(`/api/conversations/${ident2}/profile`, { skipped: true });
    check('skip: recorded server-side (asked, no details)',
      r.json.profile && r.json.profile.asked === true && r.json.profile.hasDetails === false
      && db.state.profiles.get(ident2).profile_asked === 1);
    await anon.postJson(`/api/conversations/${ident2}/close`, {});
    r = await anon.postJson(`/api/conversations/${ident2}/new`, {});
    check('skip: new chat still does not ask again',
      r.json.profile && r.json.profile.asked === true && r.json.profile.hasDetails === false);
    r = await anon.postJson(`/api/conversations/${ident2}/profile`,
      { name: 'Karim', email: 'karim@example.com' });
    const convKarim = db.state.conversations[db.state.conversations.length - 1];
    check('edit: details saved to profile + current conversation',
      r.json.profile.name === 'Karim' && convKarim.customer_name === 'Karim'
      && convKarim.customer_email === 'karim@example.com');
    r = await anon.postJson(`/api/conversations/${ident2}/profile`, { name: '', email: '' });
    check('edit: blank never overwrites remembered details',
      r.json.profile.name === 'Karim' && r.json.profile.email === 'karim@example.com');

    // ---------- legacy derivation (details from before the feature) ----------
    const ident3 = 'c'.repeat(32);
    db.state.conversations.push({
      id: db.state.nextConv++, chat_identifier: ident3, visitor_key: null,
      customer_name: 'Legacy User', customer_phone: '01812345678',
      customer_email: 'legacy@example.com', user_id: null, unread_admin: 0,
      status: 'resolved', blocked: 0, tags: null, ip_hash: null, last_page: null,
      joined_agent_id: null, joined_agent_key: null, joined_by_name: null, joined_at: null,
      csat_rating: null, created_at: new Date(), last_message_at: new Date(),
    });
    r = await anon.get(`/api/conversations/${ident3}/messages`);
    check('legacy: resolved row reads as closed; profile derived, never asked again',
      r.json.status === 'closed' && r.json.profile.name === 'Legacy User'
      && r.json.profile.email === 'legacy@example.com' && r.json.profile.asked === true);
    r = await anon.postJson(`/api/conversations/${ident3}/messages`, { message: 'reopen?' });
    check('legacy: message into resolved chat refused (no reopen)', r.status === 409 && r.json.closed === true);
    r = await anon.postJson(`/api/conversations/${ident3}/new`, {});
    const convLegacyNew = db.state.conversations[db.state.conversations.length - 1];
    check('legacy: new chat inherits derived details',
      r.status === 201 && convLegacyNew.customer_name === 'Legacy User'
      && convLegacyNew.customer_email === 'legacy@example.com');

    // ---------- blocked visitor stays blocked ----------
    const ident4 = 'd'.repeat(32);
    await anon.postJson(`/api/conversations/${ident4}/messages`, { message: 'spam spam' });
    const convSpam = db.state.conversations[db.state.conversations.length - 1];
    const spamCsrf = (await owner.csrfFrom(`/admin/conversations/${convSpam.id}`)).csrf;
    await owner.postForm(`/admin/conversations/${convSpam.id}/block`, { _csrf: spamCsrf, blocked: '1' }, jsonH);
    await anon.postJson(`/api/conversations/${ident4}/close`, {});
    r = await anon.postJson(`/api/conversations/${ident4}/new`, {});
    check('blocked: closing does not escape a block (new chat refused)',
      r.status === 403 && r.json.blocked === true);
    await owner.postForm(`/admin/conversations/${convSpam.id}/block`, { _csrf: spamCsrf, blocked: '0' }, jsonH);
    r = await anon.postJson(`/api/conversations/${ident4}/new`, {});
    check('blocked: unblock restores new chats', r.status === 201 && r.json.created === true);

    // ---------- signed-in identity merges into remembered profile ----------
    const shopApi = require('../lib/chat-shop-api');
    const ident5 = 'e'.repeat(32);
    const token = shopApi.signContextToken(
      { userId: 42, customerName: 'Signed In User', country: 'Bangladesh', city: 'Dhaka', orders: [] }, SECRET);
    await anon.postJson(`/api/conversations/${ident5}/messages`,
      { message: 'hi from my account', contextToken: token });
    r = await anon.get(`/api/conversations/${ident5}/messages`);
    check('signed-in: shop account name remembered, not asked again',
      r.json.profile && r.json.profile.name === 'Signed In User' && r.json.profile.asked === true);
    await anon.postJson(`/api/conversations/${ident5}/profile`, { name: '', email: 'signed@example.com' });
    r = await anon.get(`/api/conversations/${ident5}/messages`);
    check('signed-in: blank edit never overwrites the account name',
      r.json.profile.name === 'Signed In User' && r.json.profile.email === 'signed@example.com');
    // Order lookup + upload into a closed chat are refused too.
    await anon.postJson(`/api/conversations/${ident5}/close`, {});
    r = await anon.postJson(`/api/conversations/${ident5}/order-status`,
      { orderNumber: '101', phone: '01712345678' });
    check('closed: order-status lookup refused, no system note appended',
      r.status === 409 && r.json.closed === true);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'x.png');
    r = await anon.req('POST', `/api/conversations/${ident5}/upload`, { body: form });
    check('closed: customer upload refused before storing', r.status === 409 && r.json.closed === true);

    // ---------- search includes closed ----------
    r = await manager.get('/admin?status=closed&q=chopper');
    check('search: closed chats are searchable by message text', r.text.includes('Rahim Uddin'));
    r = await manager.get('/admin/conversations.json?status=closed');
    check('list json: closed count correct',
      r.json.closedCount >= 3 && r.json.conversations.every((c) => c.status === 'closed' || c.status === 'resolved'),
      JSON.stringify({ closedCount: r.json.closedCount }));

    // ---------- widget jsdom ----------
    const widgetHtml = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8')
      .replace(/<%[\s\S]*?%>/g, (m) => (m.includes('chatServiceUrl') ? 'https://chat.example' : m.includes('siteName') ? 'Goince' : ''))
      .replace(/<script[\s\S]*?<\/script>/, '');
    const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    check('widget css: end-chat / identity / closed panel / start-new styled, form[hidden] wins',
      css.includes('.glc-end-chat') && css.includes('.glc-identity')
      && css.includes('.glc-closed-panel') && css.includes('.glc-start-new')
      && css.includes('.glc-form[hidden]'));
    {
      let pollStatus = 'open';
      const calls = [];
      const dom = new JSDOM('<!DOCTYPE html><html><head><title>Goince</title></head><body>' + widgetHtml + '</body></html>', {
        url: 'https://goince.com/', runScripts: 'outside-only', pretendToBeVisual: true,
      });
      const { window } = dom;
      window.confirm = () => true;
      window.fetch = async (url, opts) => {
        const u = String(url);
        calls.push(u);
        if (u.includes('/api/chat/context')) return { ok: true, status: 200, json: async () => ({ token: 'tok' }) };
        if (u.includes('/api/config')) {
          return { ok: true, status: 200, json: async () => ({ config: {
            greeting: 'Hello!', quickChips: [], widgetLanguage: 'en', online: true,
            expectedReply: 'soon', shopName: 'Goince', faqs: [],
            csatEnabled: true, uploadsEnabled: true, uploadMaxMb: 5, orderLookupEnabled: true,
          } }) };
        }
        if (u.includes('/api/presence')) return { ok: true, status: 200, json: async () => ({ online: true, expectedReply: 'soon' }) };
        if (u.includes('/close')) {
          pollStatus = 'closed';
          return { ok: true, status: 200, json: async () => ({ ok: true, status: 'closed', conversationId: 8, profile: { name: 'Rahim Uddin', phone: '01712345678', email: 'rahim@example.com', asked: true, hasDetails: true } }) };
        }
        if (u.includes('/new')) {
          pollStatus = 'open';
          return { ok: true, status: 201, json: async () => ({ ok: true, created: true, status: 'open', conversationId: 8, profile: { name: 'Rahim Uddin', phone: '01712345678', email: 'rahim@example.com', asked: true, hasDetails: true } }) };
        }
        if (u.includes('/messages')) {
          return { ok: true, status: 200, json: async () => ({
            messages: [{ id: 5, sender: 'admin', message: 'How can I help?', created_at: new Date().toISOString() }],
            status: pollStatus, conversationId: 8,
            csatRating: null,
            profile: { name: 'Rahim Uddin', phone: '01712345678', email: 'rahim@example.com', asked: true, hasDetails: true },
          }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };
      window.eval(widgetJs);
      await sleep(80);
      const doc = window.document;
      doc.getElementById('glc-toggle').click();
      await sleep(40);
      check('widget: remembered profile means no name/email form, Chatting as + Edit shown',
        doc.getElementById('glc-profile').hidden === true
        && doc.getElementById('glc-identity').hidden === false
        && doc.getElementById('glc-identity-text').textContent.includes('Rahim Uddin')
        && doc.getElementById('glc-end-chat').hidden === false,
        doc.getElementById('glc-identity-text').textContent);
      doc.getElementById('glc-identity-edit').click();
      check('widget: Edit opens prefilled details form',
        doc.getElementById('glc-profile').hidden === false
        && doc.getElementById('glc-profile-name').value === 'Rahim Uddin'
        && doc.getElementById('glc-profile-email').value === 'rahim@example.com');
      doc.getElementById('glc-profile-skip').click(); // Cancel in edit mode
      check('widget: Edit cancel hides the form without asking again',
        doc.getElementById('glc-profile').hidden === true);
      doc.getElementById('glc-end-chat').click();
      await sleep(60);
      check('widget: End chat closes — closed view + Start new chat, composer gone, CSAT offered',
        doc.getElementById('glc-closed').hidden === false
        && doc.getElementById('glc-form').hidden === true
        && doc.getElementById('glc-end-chat').hidden === true
        && doc.getElementById('glc-closed-title').textContent === 'This chat has been closed'
        && doc.getElementById('glc-csat').hidden === false
        && calls.some((u) => u.includes('/close')));
      doc.getElementById('glc-start-new').click();
      await sleep(80);
      check('widget: Start new chat gives a fresh thread + composer, details still remembered',
        doc.getElementById('glc-closed').hidden === true
        && doc.getElementById('glc-form').hidden === false
        && doc.getElementById('glc-profile').hidden === true
        && doc.getElementById('glc-identity-text').textContent.includes('Rahim Uddin')
        && calls.some((u) => u.includes('/new')));
      // Agent closes: next poll flips the widget to the closed view.
      pollStatus = 'closed';
      await window.GoinceLiveChat.refresh();
      await sleep(40);
      check('widget: agent-side close appears on poll (closed view, composer locked)',
        doc.getElementById('glc-closed').hidden === false
        && doc.getElementById('glc-form').hidden === true);
      dom.window.close();
    }
    {
      // Bangla strings for every new customer-facing label.
      const dom = new JSDOM('<!DOCTYPE html><html><head><title>Goince</title></head><body>' + widgetHtml + '</body></html>', {
        url: 'https://goince.com/', runScripts: 'outside-only', pretendToBeVisual: true,
      });
      const { window } = dom;
      window.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/api/config')) {
          return { ok: true, status: 200, json: async () => ({ config: {
            greeting: 'Hello!', quickChips: [], widgetLanguage: 'bn', online: true,
            expectedReply: 'soon', shopName: 'Goince', faqs: [],
            csatEnabled: true, uploadsEnabled: true, uploadMaxMb: 5, orderLookupEnabled: true,
          } }) };
        }
        if (u.includes('/messages')) return { ok: true, status: 200, json: async () => ({ messages: [], status: 'closed', conversationId: 3, profile: null }) };
        return { ok: true, status: 200, json: async () => ({}) };
      };
      window.eval(widgetJs);
      await sleep(80);
      const doc = window.document;
      check('widget bn: end-chat / closed / start-new / edit labels in Bangla',
        doc.getElementById('glc-end-chat').textContent === 'চ্যাট শেষ করুন'
        && doc.getElementById('glc-closed-title').textContent === 'এই চ্যাটটি বন্ধ করা হয়েছে'
        && doc.getElementById('glc-start-new').textContent === 'নতুন চ্যাট শুরু করুন'
        && doc.getElementById('glc-identity-edit').textContent === 'পরিবর্তন করুন',
        doc.getElementById('glc-end-chat').textContent + ' | ' + doc.getElementById('glc-start-new').textContent);
      dom.window.close();
    }
  } finally {
    server.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
