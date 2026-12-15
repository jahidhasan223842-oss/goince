// Chat join fix + lock-until-joined (fix/chat-join-lock).
//
// Owner report (2026-12-12, after PR #160): "I cannot join. The join
// button just stays there." + "without joining, I cannot text or do
// anything" + "as soon as I join, that popup should go away, the
// chat option should appear, and the sound should turn off."
//
// Root causes reproduced here:
//   1. CSS: .chat-join-banner form { display:inline-flex } beat the
//      hidden attribute, so the Join form stayed visible after a
//      successful join (and Leave showed before joining).
//   2. A failed claim UPDATE (e.g. joined_* columns missing because
//      ADD COLUMN IF NOT EXISTS is MariaDB-only syntax and fails on
//      MySQL 8) was swallowed as "unmigrated" and the join endpoint
//      answered ok:true with joinedBy:null — the banner just stayed,
//      no error, ring never stopped. Same for a 0-row claim when
//      joined_agent_key was '' instead of NULL.
//   3. The composer was never locked: replying auto-joined.
//
// This suite boots the real chat service on an in-memory DB and
// checks the join failure modes, the lock-until-joined rule on the
// server (reply/note/attach/resolve/tags/delete -> 409, block and
// reading still allowed), both sign-in identities, takeover, leave,
// ring decisions, portable schema migration, and the thread UI in
// jsdom (locked composer, one-click join unlocks + stops ring).
//
// Run:  node scripts/test-chat-join-lock.js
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

const SECRET = 'test-join-lock-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-join-lock-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

// ---------- in-memory chat DB ----------
function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
  };
  function applySet(row, setClause, params) {
    // Split assignments on commas outside parentheses.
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
      if (expr === '?') { row[col] = params[pi++]; }
      else if (/^NOW\(\)$/i.test(expr)) row[col] = new Date();
      else if (/^NULL$/i.test(expr)) row[col] = null;
      else if (/^'[^']*'$/.test(expr)) row[col] = expr.slice(1, -1);
      else if (/^-?\d+$/.test(expr)) row[col] = Number(expr);
      else if (/^COALESCE\(\?,\s*[a-z_]+\)$/i.test(expr)) { const v = params[pi++]; if (v !== null && v !== undefined) row[col] = v; }
      else if (/^COALESCE\(NULLIF\([a-z_]+,\s*''\),\s*\?\)$/i.test(expr)) { const v = params[pi++]; if (!row[col]) row[col] = v; }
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
      else if ((m = c.match(/^COALESCE\(([a-z_]+), ''\) = ''$/i))) { if (row[m[1]] !== null && row[m[1]] !== undefined && row[m[1]] !== '') return false; }
      else if ((m = c.match(/^([a-z_]+) = '([^']*)'$/i))) { if (String(row[m[1]] || '') !== m[2]) return false; }
      else if ((m = c.match(/^([a-z_]+) = (\d+)$/i))) { if (Number(row[m[1]] || 0) !== Number(m[2])) return false; }
      // ORDER BY / LIMIT tails and anything else: ignore
    }
    return true;
  }
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    const p = params || [];
    if (s.includes('INFORMATION_SCHEMA.COLUMNS')) {
      const cols = [];
      for (const t of ['chat_conversations', 'chat_messages', 'chat_admin_users', 'chat_settings', 'chat_quick_replies', 'chat_sessions', 'chat_faqs', 'chat_sounds']) {
        for (const col of (st.schemaColumns && st.schemaColumns[t]) || []) cols.push({ TABLE_NAME: t, COLUMN_NAME: col });
      }
      return [cols];
    }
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
    if (s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) {
      return [[...st.canned].map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.nextCanned++, title: p[0], body: p[1], sort_order: p[2] };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) {
      return [[...st.faqs].map((r) => ({ ...r }))];
    }
    // agents
    if (s.includes('FROM chat_admin_users')) {
      if (s.startsWith('SELECT')) return [st.agents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_admin_users (email, password, name, is_active, is_owner, shop_managed)')) {
      const row = { id: st.nextAgent++, email: p[0], password: p[1], name: p[2], is_active: 1, is_owner: p[3] !== undefined ? (s.includes(', 1, 1)') ? 1 : 0) : 0, shop_managed: 0, created_at: new Date() };
      // values are literals in SQL for flags: parse them
      const lit = s.match(/VALUES \(\?, \?, \?, (\d), (\d), (\d)\)/);
      if (lit) { row.is_active = Number(lit[1]); row.is_owner = Number(lit[2]); row.shop_managed = Number(lit[3]); }
      st.agents.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_admin_users (email, password)')) {
      const row = { id: st.nextAgent++, email: p[0], password: p[1] };
      st.agents.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_admin_users SET')) {
      const setClause = s.slice('UPDATE chat_admin_users SET'.length).split(/ WHERE /i)[0];
      let affected = 0;
      for (const row of st.agents) {
        const probe = { ...row };
        const used = applySet(probe, setClause, p);
        if (whereMatches(row, s, p, used)) { Object.assign(row, probe); affected++; }
      }
      return [{ affectedRows: affected }];
    }
    if (s.startsWith('DELETE FROM chat_admin_users WHERE id = ?')) {
      const before = st.agents.length;
      st.agents = st.agents.filter((r) => r.id !== Number(p[0]));
      return [{ affectedRows: before - st.agents.length }];
    }
    if (s.startsWith('DELETE FROM chat_admin_users')) { st.agents = []; return [{ affectedRows: 1 }]; }
    // sounds
    if (s.startsWith('SELECT id, name, stored_name, mime, size, created_at FROM chat_sounds')) {
      return [st.sounds.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_sounds')) {
      const row = { id: st.nextSound++, name: p[0], stored_name: p[1], mime: p[2], size: p[3], created_at: new Date() };
      st.sounds.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_sounds WHERE id = ?')) {
      const before = st.sounds.length;
      st.sounds = st.sounds.filter((r) => r.id !== Number(p[0]));
      return [{ affectedRows: before - st.sounds.length }];
    }
    // conversations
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
        unread_admin: 0, status: 'open', blocked: 0, tags: null, ip_hash: null,
        customer_phone: null, customer_email: null, last_page: null,
        joined_agent_id: null, joined_agent_key: null, joined_by_name: null, joined_at: null,
        csat_rating: null, created_at: new Date(), last_message_at: new Date(),
      };
      st.conversations.push(c); return [{ insertId: c.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_conversations WHERE id = ?')) {
      st.conversations = st.conversations.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations SET')) {
      const setClause = s.slice('UPDATE chat_conversations SET'.length).split(/ WHERE /i)[0];
      let affected = 0;
      for (const row of st.conversations) {
        const probe = { ...row };
        const used = applySet(probe, setClause, p);
        if (whereMatches(row, s, p, used)) { Object.assign(row, probe); affected++; }
      }
      return [{ affectedRows: affected }];
    }
    if (s.includes('COALESCE(SUM(unread_admin), 0)')) {
      return [[{ c: st.conversations.reduce((n, x) => n + (x.unread_admin || 0), 0) }]];
    }
    // messages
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
const chatSounds = require('../chat-service/lib/chat-sounds');
const schema = require('../chat-service/lib/schema');

async function boot(db) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'join-lock-test-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example',
    shopFetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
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
      const buf = Buffer.from(await res.arrayBuffer());
      const text = buf.toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, headers: res.headers, text, json, buf };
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
      async csrf(pathname) {
        const page = await req('GET', pathname || '/admin/settings');
        return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
      },
      async login(email, password) {
        const { csrf } = await client.csrf('/admin/login');
        return client.postForm('/admin/login', { email, password, _csrf: csrf || '' });
      },
      async join(convId, takeover) {
        const { csrf } = await client.csrf(`/admin/conversations/${convId}`);
        return client.postForm(`/admin/conversations/${convId}/join`,
          { _csrf: csrf, takeover: takeover ? '1' : '0' },
          { headers: { Accept: 'application/json' } });
      },
    };
    return client;
  }
  return { server, base, makeClient };
}

function uploadBody(filename, bytes, caption) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), filename);
  if (caption) form.append('message', caption);
  return form;
}
const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const mp4Bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(256, 3)]);

(async () => {
  // ---------- static: the CSS bug that kept the Join button visible ----------
  const head = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'views', 'partials', 'head.ejs'), 'utf8');
  const convEjs = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'views', 'conversation.ejs'), 'utf8');
  const alerts = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'views', 'partials', 'alerts-script.ejs'), 'utf8');
  check('css: [hidden] always wins over display rules (Join form really hides)',
    /\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(head));
  check('ui: no View-only dismiss — locked until joined', !convEjs.includes('View only'));
  check('ui: join prompt says join first, no auto-join promise',
    !convEjs.includes('replying joins you automatically') && /Join this chat to reply/.test(convEjs));
  check('alerts: immediate ring stop API for join success', alerts.includes('stopRingNow'));

  // ---------- portable schema migration (MySQL 8 has no ADD COLUMN IF NOT EXISTS) ----------
  const executed = [];
  const mysql8Db = {
    query: async (sql) => {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      executed.push(s);
      if (s.includes('INFORMATION_SCHEMA.COLUMNS')) {
        // status + customer_phone already exist; everything else missing.
        return [[
          { TABLE_NAME: 'chat_conversations', COLUMN_NAME: 'status' },
          { TABLE_NAME: 'chat_conversations', COLUMN_NAME: 'customer_phone' },
        ]];
      }
      if (/ADD COLUMN IF NOT EXISTS/i.test(s)) {
        throw new Error("You have an error in your SQL syntax near 'IF NOT EXISTS'");
      }
      return [{ affectedRows: 0 }];
    },
  };
  const applied = await schema.ensureChatSchema(mysql8Db);
  check('schema: migration runs on MySQL 8 (no ADD COLUMN IF NOT EXISTS executed)',
    !executed.some((s) => /ADD COLUMN IF NOT EXISTS/i.test(s))
    && executed.some((s) => /ALTER TABLE chat_conversations ADD COLUMN joined_agent_key/.test(s)),
    executed.filter((s) => s.startsWith('ALTER')).slice(0, 3).join(' | '));
  check('schema: existing columns are skipped, missing ones added',
    !executed.some((s) => /ALTER TABLE chat_conversations ADD COLUMN status /.test(s))
    && !executed.some((s) => /ALTER TABLE chat_conversations ADD COLUMN customer_phone /.test(s))
    && applied.length === schema.SCHEMA_STATEMENTS.length,
    'applied=' + applied.length + '/' + schema.SCHEMA_STATEMENTS.length);

  // ---------- HTTP flow ----------
  const db = makeDb();
  const { server, base, makeClient } = await boot(db);
  const anon = makeClient();
  const owner = makeClient();      // Chat Login owner agent
  const rahim = makeClient();      // added non-owner agent
  const shopOwner = makeClient();  // shop-admin fallback (Owner)
  const manager = makeClient();    // shop-admin fallback (Manager)
  const secretH = { 'x-chat-service-secret': SECRET };
  const jsonH = { headers: { Accept: 'application/json' } };
  try {
    let r = await anon.postJson('/api/admin/chat-login',
      { email: 'owner@goince.example', passwordHash: bcrypt.hashSync('OwnerPass-123', 8) }, { headers: secretH });
    check('setup: shop-managed owner agent created', r.status === 200, r.text.slice(0, 120));
    r = await owner.login('owner@goince.example', 'OwnerPass-123');
    check('setup: owner agent signs in', r.status === 302, String(r.status));
    let { csrf } = await owner.csrf('/admin/settings');
    await owner.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Rahim', email: 'rahim@goince.example', password: 'RahimPass-123' });
    r = await rahim.login('rahim@goince.example', 'RahimPass-123');
    check('setup: non-owner agent signs in', r.status === 302, String(r.status));
    r = await shopOwner.login(SHOP_OWNER, SHOP_OWNER_PW);
    check('setup: shop Owner fallback signs in', r.status === 302, String(r.status));
    r = await manager.login(SHOP_MANAGER, SHOP_MANAGER_PW);
    check('setup: shop Manager fallback signs in', r.status === 302, String(r.status));

    async function customerChat(ident, message) {
      await anon.postJson(`/api/conversations/${ident}/messages`, { message, name: 'Karim' });
      return db.state.conversations.find((c) => c.chat_identifier === ident);
    }

    // --- lock: unjoined cannot text / note / attach / resolve / tags / delete ---
    const conv1 = await customerChat('a'.repeat(32), 'Hello, need help');
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv1.id}`));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/reply`,
      { _csrf: csrf, message: 'reply before join' }, jsonH);
    check('lock: reply before join -> 409 needsJoin, nothing stored',
      r.status === 409 && r.json.needsJoin === true && /[Jj]oin this chat first/.test(r.json.error)
      && !db.state.messages.some((m) => m.message === 'reply before join'), r.text.slice(0, 200));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/reply`,
      { _csrf: csrf, message: 'note before join', note: '1' }, jsonH);
    check('lock: internal note before join -> 409, nothing stored',
      r.status === 409 && !db.state.messages.some((m) => m.message === 'note before join'), String(r.status));
    r = await owner.req('POST', `/admin/conversations/${conv1.id}/upload?_csrf=${csrf}`,
      { headers: { Accept: 'application/json' }, body: uploadBody('p.png', pngBytes, 'photo before join') });
    check('lock: attach before join -> 409, no file kept',
      r.status === 409 && fs.readdirSync(uploadDir).filter((f) => f.endsWith('.png')).length === 0,
      String(r.status) + ' ' + r.text.slice(0, 120));
    // Close before join: a non-owner agent is locked out (the owner
    // exception is covered in test-chat-close-both-sides.js).
    const rahimCsrf = (await rahim.csrf(`/admin/conversations/${conv1.id}`)).csrf;
    r = await rahim.postForm(`/admin/conversations/${conv1.id}/status`,
      { _csrf: rahimCsrf, status: 'closed' }, jsonH);
    check('lock: close before join (non-owner) -> 409, still open',
      r.status === 409 && db.state.conversations[0].status === 'open', String(r.status));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/tags`,
      { _csrf: csrf, tags: 'vip' }, jsonH);
    check('lock: tags before join -> 409', r.status === 409 && !db.state.conversations[0].tags, String(r.status));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/delete`, { _csrf: csrf }, jsonH);
    check('lock: delete before join -> 409, conversation kept',
      r.status === 409 && db.state.conversations.length === 1, String(r.status));
    // Reading + export + block stay allowed while unjoined (spam).
    r = await owner.get(`/admin/conversations/${conv1.id}/export`);
    check('lock: export (reading) allowed before join', r.status === 200 && r.text.includes('Hello, need help'));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/block`,
      { _csrf: csrf, blocked: '1' }, jsonH);
    check('lock: block allowed before join (spam)', r.status === 200 && db.state.conversations[0].blocked === 1,
      String(r.status) + ' ' + r.text.slice(0, 120));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/block`,
      { _csrf: csrf, blocked: '0' }, jsonH);
    check('lock: unblock allowed before join', r.status === 200 && db.state.conversations[0].blocked === 0);

    // Thread page renders locked from the server (no flash of usable composer).
    let thread = await owner.get(`/admin/conversations/${conv1.id}`);
    check('ui: unjoined thread renders locked composer + join prompt',
      /id="chat-reply-input"[^>]*disabled/.test(thread.text)
      && /id="chat-send-btn"[^>]*disabled/.test(thread.text)
      && thread.text.includes('Join chat')
      && !/id="chat-join-banner"[^>]*hidden/.test(thread.text),
      thread.text.slice(thread.text.indexOf('chat-join-banner') - 40, thread.text.indexOf('chat-join-banner') + 200));

    // --- one-click join, owner agent identity ---
    r = await owner.join(conv1.id);
    check('join: owner agent joins in one click, verified joinedBy is me',
      r.status === 200 && r.json.ok === true && r.json.joinedBy
      && r.json.joinedBy.key === 'agent:1' && db.state.conversations[0].joined_agent_key === 'agent:1',
      r.text.slice(0, 200));
    check('join: response carries remaining unjoined count for honest ring notice',
      r.json.unjoinedCount === 0, JSON.stringify(r.json));
    thread = await owner.get(`/admin/conversations/${conv1.id}`);
    check('ui: joined thread renders banner hidden + composer enabled + Leave in header',
      /id="chat-join-banner"[^>]*hidden/.test(thread.text)
      && !/id="chat-reply-input"[^>]*disabled/.test(thread.text)
      && thread.text.includes('Leave chat'));
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv1.id}`));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/reply`,
      { _csrf: csrf, message: 'Hello Karim, joined now' }, jsonH);
    check('join: reply works after joining', r.status === 200 && r.json.ok === true, r.text.slice(0, 160));
    r = await owner.join(conv1.id);
    check('join: joining again is a harmless already-joined success',
      r.status === 200 && r.json.joinedBy.key === 'agent:1', r.text.slice(0, 160));

    // --- joined by someone else: locked + reminder + Join anyway ---
    ({ csrf } = await rahim.csrf(`/admin/conversations/${conv1.id}`));
    r = await rahim.postForm(`/admin/conversations/${conv1.id}/reply`,
      { _csrf: csrf, message: 'Rahim jumping in' }, jsonH);
    check('collision: other agent reply -> 409 needsTakeover with who joined',
      r.status === 409 && r.json.needsTakeover === true && r.json.joinedBy.name === 'Owner'
      && !db.state.messages.some((m) => m.message === 'Rahim jumping in'), r.text.slice(0, 200));
    r = await rahim.postForm(`/admin/conversations/${conv1.id}/reply`,
      { _csrf: csrf, message: 'Rahim note', note: '1' }, jsonH);
    check('collision: other agent note -> 409 too', r.status === 409, String(r.status));
    thread = await rahim.get(`/admin/conversations/${conv1.id}`);
    check('ui: other agent sees reminder + Join anyway + locked composer',
      thread.text.includes('has already joined this chat') || thread.text.includes('Join anyway')
      && /id="chat-reply-input"[^>]*disabled/.test(thread.text));
    r = await rahim.join(conv1.id, false);
    check('collision: plain join over someone else -> 409 reminder, not silent',
      r.status === 409 && /already joined/.test(r.json.error) && r.json.joinedBy.name === 'Owner',
      r.text.slice(0, 200));
    r = await rahim.join(conv1.id, true);
    check('collision: Join anyway takes over in one click',
      r.status === 200 && r.json.joinedBy.name === 'Rahim'
      && db.state.conversations[0].joined_by_name === 'Rahim', r.text.slice(0, 200));
    ({ csrf } = await rahim.csrf(`/admin/conversations/${conv1.id}`));
    r = await rahim.postForm(`/admin/conversations/${conv1.id}/reply`,
      { _csrf: csrf, message: 'Rahim here now' }, jsonH);
    check('collision: reply works after Join anyway', r.status === 200, String(r.status));

    // --- leave -> locked again + ring decision back on ---
    r = await rahim.postForm(`/admin/conversations/${conv1.id}/leave`, { _csrf: csrf }, jsonH);
    check('leave: joined agent leaves, chat unjoined',
      r.status === 200 && r.json.joinedBy === null && !db.state.conversations[0].joined_agent_key,
      r.text.slice(0, 160));
    r = await rahim.postForm(`/admin/conversations/${conv1.id}/reply`,
      { _csrf: csrf, message: 'after leave' }, jsonH);
    check('leave: composer locked again after leaving', r.status === 409 && r.json.needsJoin === true);
    let list = await owner.get('/admin/conversations.json?status=all&all=1');
    let decision = chatSounds.decideAlerts(list.json.conversations, {});
    check('ring: unjoined open chat rings again after leave', decision.ring === true);
    check('ring: list counts honest after leave (mine 0, unjoined 1)',
      list.json.mineCount === 0 && list.json.unjoinedCount === 1,
      JSON.stringify({ mine: list.json.mineCount, unjoined: list.json.unjoinedCount }));

    // --- shop-admin fallback identities join too (owner + manager) ---
    r = await shopOwner.join(conv1.id);
    check('join: shop Owner fallback joins in one click',
      r.status === 200 && r.json.joinedBy.key === 'shop:' + SHOP_OWNER, r.text.slice(0, 200));
    ({ csrf } = await shopOwner.csrf(`/admin/conversations/${conv1.id}`));
    r = await shopOwner.postForm(`/admin/conversations/${conv1.id}/leave`, { _csrf: csrf }, jsonH);
    check('leave: shop Owner fallback leaves', r.status === 200 && r.json.joinedBy === null);
    r = await manager.join(conv1.id);
    check('join: shop Manager fallback joins in one click',
      r.status === 200 && r.json.joinedBy.key === 'shop:' + SHOP_MANAGER
      && r.json.joinedBy.name === 'Mina Manager', r.text.slice(0, 200));
    // Close while joined stops the ring; closed is final — the
    // customer starts a NEW chat (unjoined, ring) instead.
    ({ csrf } = await manager.csrf(`/admin/conversations/${conv1.id}`));
    r = await manager.postForm(`/admin/conversations/${conv1.id}/status`,
      { _csrf: csrf, status: 'closed' }, jsonH);
    check('close: joined agent closes', r.status === 200 && db.state.conversations[0].status === 'closed',
      String(r.status));
    list = await owner.get('/admin/conversations.json?status=all&all=1');
    decision = chatSounds.decideAlerts(list.json.conversations, {});
    check('ring: closed chat does not ring', decision.ring === false);
    r = await anon.postJson(`/api/conversations/${'a'.repeat(32)}/messages`, { message: 'I am back' });
    check('closed: customer message does not reopen',
      r.status === 409 && db.state.conversations[0].status === 'closed');
    await anon.postJson(`/api/conversations/${'a'.repeat(32)}/new`, {});
    await anon.postJson(`/api/conversations/${'a'.repeat(32)}/messages`, { message: 'I am back' });
    const reopened = db.state.conversations[db.state.conversations.length - 1];
    check('new chat: explicit new conversation is open + unjoined',
      reopened.id !== conv1.id && reopened.status === 'open' && !reopened.joined_agent_key);
    list = await owner.get('/admin/conversations.json?status=all&all=1');
    decision = chatSounds.decideAlerts(list.json.conversations, {});
    // feat/chat-auto-reply: bot handled the new chat (fallback +
    // Human Support button), so no ring until human is requested.
    check('ring: new bot-handled chat does not ring', decision.ring === false);

    // --- legacy/odd joined states that used to wedge the button ---
    const conv2 = await customerChat('b'.repeat(32), 'Empty-string joined fields');
    conv2.joined_agent_key = ''; conv2.joined_by_name = ''; conv2.joined_agent_id = null;
    r = await owner.join(conv2.id);
    check('join: empty-string joined fields do not wedge the claim',
      r.status === 200 && r.json.joinedBy.key === 'agent:1'
      && db.state.conversations.find((c) => c.id === conv2.id).joined_agent_key === 'agent:1',
      r.text.slice(0, 200));
    // feat/chat-auto-reply: the other chat is bot-handled, not
    // waiting — waiting count is 0 until a human is requested.
    check('join: unjoinedCount counts only chats needing a human',
      r.json.unjoinedCount === 0, JSON.stringify(r.json));

    const conv3 = await customerChat('c'.repeat(32), 'Name-only joined row');
    conv3.joined_agent_key = null; conv3.joined_by_name = 'Rahim'; conv3.joined_agent_id = null;
    r = await owner.join(conv3.id, false);
    check('join: name-only joined row gives the reminder, not a stuck button',
      r.status === 409 && r.json.joinedBy.name === 'Rahim' && /already joined/.test(r.json.error),
      r.text.slice(0, 200));
    r = await owner.join(conv3.id, true);
    check('join: Join anyway over a name-only row succeeds',
      r.status === 200 && r.json.joinedBy.key === 'agent:1', r.text.slice(0, 200));

    // Owner unassigns someone else; non-owner cannot.
    const conv4 = await customerChat('d'.repeat(32), 'Unassign me');
    r = await rahim.join(conv4.id);
    check('setup: Rahim joins conv4', r.status === 200, r.text.slice(0, 120));
    ({ csrf } = await manager.csrf(`/admin/conversations/${conv4.id}`));
    r = await manager.postForm(`/admin/conversations/${conv4.id}/leave`, { _csrf: csrf }, jsonH);
    check('leave: non-owner cannot unassign another agent (plain 403)',
      r.status === 403 && /Only/.test(r.json.error), r.text.slice(0, 160));
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv4.id}`));
    r = await owner.postForm(`/admin/conversations/${conv4.id}/leave`, { _csrf: csrf }, jsonH);
    check('leave: owner can unassign another agent',
      r.status === 200 && !db.state.conversations.find((c) => c.id === conv4.id).joined_agent_key,
      r.text.slice(0, 160));

    // --- CSRF failure is a plain JSON error, never an HTML page the JS chokes on ---
    r = await owner.postForm(`/admin/conversations/${conv4.id}/join`,
      { _csrf: 'wrong-token', takeover: '0' }, jsonH);
    check('csrf: bad token on join -> 403 JSON plain error',
      r.status === 403 && r.json && r.json.ok === false && /reload|expired|token/i.test(r.json.error),
      String(r.status) + ' ' + r.text.slice(0, 160));

    // --- no-JS join failure redirects back with a visible error ---
    r = await rahim.join(conv4.id);
    check('setup: Rahim re-joins conv4', r.status === 200, r.text.slice(0, 120));
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv4.id}`));
    r = await owner.postForm(`/admin/conversations/${conv4.id}/join`, { _csrf: csrf, takeover: '0' });
    check('no-js: failed join redirects with error shown, not silent',
      r.status === 302 && /error=/.test(r.headers.get('location') || ''),
      r.headers.get('location'));
    thread = await owner.get(r.headers.get('location'));
    check('no-js: thread page shows that error in plain words',
      /already joined/.test(thread.text));

    // --- secret API reply follows the same rule (no silent shop-api steal) ---
    const conv5 = await customerChat('e'.repeat(32), 'Secret API chat');
    r = await anon.postJson(`/api/admin/conversations/${conv5.id}/reply`,
      { message: 'shop panel reply' }, { headers: secretH });
    check('secret api: reply to unjoined chat -> 409, nothing stored',
      r.status === 409 && !db.state.messages.some((m) => m.message === 'shop panel reply'),
      String(r.status) + ' ' + r.text.slice(0, 160));
    r = await anon.postJson(`/api/admin/conversations/${conv5.id}/reply`,
      { message: 'shop panel reply', takeover: true }, { headers: secretH });
    check('secret api: explicit takeover claims + replies',
      r.status === 200 && db.state.messages.some((m) => m.message === 'shop panel reply'),
      String(r.status) + ' ' + r.text.slice(0, 160));

    // --- attach works joined (photo + video), caps honest ---
    const conv6 = await customerChat('f'.repeat(32), 'Attach chat');
    r = await owner.join(conv6.id);
    check('setup: owner joins attach chat', r.status === 200, r.text.slice(0, 120));
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv6.id}`));
    r = await owner.req('POST', `/admin/conversations/${conv6.id}/upload?_csrf=${csrf}`,
      { headers: { Accept: 'application/json' }, body: uploadBody('p.png', pngBytes, 'photo') });
    check('attach: joined photo upload works', r.status === 200 && r.json.ok === true, r.text.slice(0, 160));
    r = await owner.req('POST', `/admin/conversations/${conv6.id}/upload?_csrf=${csrf}`,
      { headers: { Accept: 'application/json' }, body: uploadBody('v.mp4', mp4Bytes, 'video') });
    check('attach: joined video upload works',
      r.status === 200 && r.json.message.attachment.kind === 'video', r.text.slice(0, 160));

    // ---------- jsdom: locked composer, one click joins + unlocks + stops ring ----------
    const conv7 = await customerChat('1'.repeat(32), 'Jsdom chat');
    thread = await owner.get(`/admin/conversations/${conv7.id}`);
    const fetchCalls = [];
    let ringStopped = false;
    const dom = new JSDOM(thread.text, {
      url: base + `/admin/conversations/${conv7.id}`,
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = async (url, opts) => {
          const o = opts || {};
          fetchCalls.push({ url: String(url), method: o.method || 'GET', body: o.body || null });
          const u = String(url);
          if (u.includes('/join')) {
            return { ok: true, status: 200, json: async () => ({ ok: true, joinedBy: { agentId: 1, key: 'agent:1', name: 'Owner' }, unjoinedCount: 0 }) };
          }
          if (u.includes('/messages')) {
            return { ok: true, status: 200, json: async () => ({ messages: [], status: 'open', joined: { agentId: 1, key: 'agent:1', name: 'Owner' }, currentAgent: { key: 'agent:1', name: 'Owner', isOwner: true } }) };
          }
          if (u.includes('/conversations.json')) {
            return { ok: true, status: 200, json: async () => ({ conversations: [], openCount: 0, unreadCount: 0, totalCount: 0, mineCount: 1, unjoinedCount: 0 }) };
          }
          if (u.includes('sound-config')) {
            return { ok: true, status: 200, json: async () => ({ soundsEnabled: true, ringSound: 'builtin:classic-ring', messageSound: 'builtin:pop', ringIntervalSeconds: 4, builtin: [], uploaded: [] }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };
      },
    });
    const doc = dom.window.document;
    await sleep(30);
    const input = doc.getElementById('chat-reply-input');
    const banner = doc.getElementById('chat-join-banner');
    check('jsdom: composer locked before join (textarea + send + tools disabled)',
      input.disabled === true
      && doc.getElementById('chat-send-btn').disabled === true
      && doc.getElementById('chat-canned-btn').disabled === true
      && banner.hidden === false,
      'input.disabled=' + input.disabled);
    if (dom.window.glcAdminAlerts) {
      const orig = dom.window.glcAdminAlerts.stopRingNow;
      dom.window.glcAdminAlerts.stopRingNow = function () { ringStopped = true; if (orig) orig(); };
    }
    doc.getElementById('chat-join-btn').click();
    await sleep(60);
    check('jsdom: one Join click posts join, popup disappears, composer unlocks immediately',
      fetchCalls.some((c) => c.method === 'POST' && c.url.includes('/join'))
      && banner.hidden === true
      && input.disabled === false
      && doc.getElementById('chat-send-btn').disabled === false,
      'banner.hidden=' + banner.hidden + ' input.disabled=' + input.disabled);
    check('jsdom: ring stop requested the moment join succeeds', ringStopped === true);
    check('jsdom: Leave button available in header after join',
      !!doc.getElementById('chat-leave-btn') && doc.getElementById('chat-leave-form').hidden === false);
    dom.window.close();

    // Owner clarification: joined by someone else -> the SAME
    // popup/banner shows the reminder AND a clearly visible Join
    // option together; one click joins, popup gone, composer
    // unlocked, ring off — identical to a normal join.
    const conv9 = await customerChat('3'.repeat(32), 'Reminder plus join chat');
    r = await rahim.join(conv9.id);
    check('setup: Rahim joins the reminder chat', r.status === 200, r.text.slice(0, 120));
    thread = await owner.get(`/admin/conversations/${conv9.id}`);
    const bannerHtml = thread.text.slice(
      thread.text.indexOf('id="chat-join-banner"'),
      thread.text.indexOf('id="chat-box"'));
    check('reminder+join: banner shows reminder AND Join anyway together, button visible',
      bannerHtml.includes('Rahim has already joined this chat')
      && bannerHtml.includes('id="chat-join-btn"')
      && bannerHtml.includes('>Join anyway</button>')
      && !/id="chat-join-btn"[^>]*hidden/.test(bannerHtml)
      && !/id="chat-join-btn"[^>]*disabled/.test(bannerHtml)
      && /id="chat-reply-input"[^>]*disabled/.test(thread.text),
      bannerHtml.slice(0, 300));
    let ringStopped9 = false;
    const dom9 = new JSDOM(thread.text, {
      url: base + `/admin/conversations/${conv9.id}`,
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = async (url, opts) => {
          const u = String(url);
          if (u.includes('/join')) {
            const body = String((opts && opts.body) || '');
            return {
              ok: body.includes('takeover=1'), status: body.includes('takeover=1') ? 200 : 409,
              json: async () => (body.includes('takeover=1')
                ? { ok: true, joinedBy: { agentId: 1, key: 'agent:1', name: 'Owner' }, unjoinedCount: 0 }
                : { ok: false, error: 'Rahim has already joined this chat.', joinedBy: { key: 'agent:2', name: 'Rahim' }, needsTakeover: true }),
            };
          }
          if (u.includes('/messages')) {
            return { ok: true, status: 200, json: async () => ({ messages: [], status: 'open', joined: { agentId: 1, key: 'agent:1', name: 'Owner' }, currentAgent: { key: 'agent:1', name: 'Owner', isOwner: true } }) };
          }
          if (u.includes('/conversations.json')) {
            return { ok: true, status: 200, json: async () => ({ conversations: [] }) };
          }
          if (u.includes('sound-config')) {
            return { ok: true, status: 200, json: async () => ({ soundsEnabled: true, ringSound: 'builtin:classic-ring', messageSound: 'builtin:pop', ringIntervalSeconds: 4, builtin: [], uploaded: [] }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };
      },
    });
    const doc9 = dom9.window.document;
    await sleep(30);
    check('reminder+join (jsdom): reminder text + visible Join anyway in the popup, composer locked',
      doc9.getElementById('chat-join-banner').hidden === false
      && doc9.getElementById('chat-join-text').textContent.includes('Rahim has already joined this chat')
      && doc9.getElementById('chat-join-btn').textContent === 'Join anyway'
      && doc9.getElementById('chat-join-btn').disabled === false
      && doc9.getElementById('chat-reply-input').disabled === true);
    if (dom9.window.glcAdminAlerts) {
      const orig9 = dom9.window.glcAdminAlerts.stopRingNow;
      dom9.window.glcAdminAlerts.stopRingNow = function () { ringStopped9 = true; if (orig9) orig9(); };
    }
    doc9.getElementById('chat-join-btn').click();
    await sleep(60);
    check('reminder+join (jsdom): one Join anyway click -> popup gone, composer unlocked, ring off',
      doc9.getElementById('chat-join-banner').hidden === true
      && doc9.getElementById('chat-reply-input').disabled === false
      && doc9.getElementById('chat-send-btn').disabled === false
      && ringStopped9 === true,
      'banner.hidden=' + doc9.getElementById('chat-join-banner').hidden
      + ' input.disabled=' + doc9.getElementById('chat-reply-input').disabled);
    dom9.window.close();

    // jsdom: join failure shows a plain error in the banner, button re-enabled.
    const conv8 = await customerChat('2'.repeat(32), 'Jsdom fail chat');
    thread = await owner.get(`/admin/conversations/${conv8.id}`);
    const dom2 = new JSDOM(thread.text, {
      url: base + `/admin/conversations/${conv8.id}`,
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = async (url) => {
          const u = String(url);
          if (u.includes('/join')) {
            return { ok: false, status: 500, json: async () => ({ ok: false, error: 'Could not join this chat. Please try again.' }) };
          }
          if (u.includes('/messages')) {
            return { ok: true, status: 200, json: async () => ({ messages: [], status: 'open', joined: null, currentAgent: { key: 'agent:1', name: 'Owner', isOwner: true } }) };
          }
          if (u.includes('/conversations.json')) {
            return { ok: true, status: 200, json: async () => ({ conversations: [] }) };
          }
          if (u.includes('sound-config')) {
            return { ok: true, status: 200, json: async () => ({ soundsEnabled: true, ringSound: 'builtin:classic-ring', messageSound: 'builtin:pop', ringIntervalSeconds: 4, builtin: [], uploaded: [] }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        };
      },
    });
    const doc2 = dom2.window.document;
    await sleep(30);
    doc2.getElementById('chat-join-btn').click();
    await sleep(60);
    const joinErr = doc2.getElementById('chat-join-error');
    check('jsdom: failed join shows plain error in banner and button works again',
      !!joinErr && joinErr.hidden === false && /Could not join/.test(joinErr.textContent)
      && doc2.getElementById('chat-join-btn').disabled === false
      && doc2.getElementById('chat-join-banner').hidden === false,
      joinErr ? joinErr.textContent : 'no join error element');
    dom2.window.close();
  } finally {
    server.close();
  }

  // ---------- claim UPDATE failure is never a silent ok ----------
  const db2 = makeDb();
  const realQuery = db2.query;
  db2.query = async (sql, params) => {
    const s = String(sql).replace(/\s+/g, ' ');
    if (s.startsWith('UPDATE chat_conversations SET joined_agent_id')) {
      throw new Error("Unknown column 'joined_agent_key' in 'field list'");
    }
    return realQuery(sql, params);
  };
  const boot2 = await boot(db2);
  try {
    const anon2 = boot2.makeClient();
    const owner2 = boot2.makeClient();
    await anon2.postJson('/api/admin/chat-login',
      { email: 'owner@goince.example', passwordHash: bcrypt.hashSync('OwnerPass-123', 8) },
      { headers: { 'x-chat-service-secret': SECRET } });
    await owner2.login('owner@goince.example', 'OwnerPass-123');
    await anon2.postJson(`/api/conversations/${'9'.repeat(32)}/messages`, { message: 'hi' });
    const convId = db2.state.conversations[0].id;
    const r = await owner2.join(convId);
    check('join: claim DB failure -> plain 500 error, never ok with joinedBy null',
      r.status === 500 && r.json && r.json.ok === false && /Could not join/.test(r.json.error),
      String(r.status) + ' ' + r.text.slice(0, 200));
  } finally {
    boot2.server.close();
  }

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failures:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
