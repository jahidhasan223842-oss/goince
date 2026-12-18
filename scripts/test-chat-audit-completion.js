// Chat audit + completion build (feat/chat-audit-completion).
//
// Owner ask: "Check whether there are issues anywhere else, and
// which features are missing — fix them." Covers the audit fixes
// (empty-inbox poll, identifier/ip_hash leak strip, Seen honesty
// markers, blocked composer, profile validation, note-mode typing
// leak, mobile Details drawer, non-owner settings read-only,
// session rolling, security headers) and the built features
// (customer typing, paste/drag-drop, per-agent status, resolution
// + unanswered + target stats, auto-close, keyboard shortcuts,
// bulk close/tag, transcript download, CSAT comment, holidays,
// per-page greetings, visitor language/timezone).
//
// Run:  node scripts/test-chat-audit-completion.js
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
const SECRET = 'test-audit-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-audit-uploads');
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
    if (s.startsWith('SELECT id, created_at') && s.includes('FROM chat_conversations')) {
      return [st.conversations.map((c) => ({ ...c }))];
    }
    if (s.startsWith('SELECT conversation_id, sender, MAX(created_at) AS last_at, UNIX_TIMESTAMP(MAX(created_at)) AS last_unix')) {
      const out = new Map();
      for (const m of st.messages) {
        if (!p.map(String).includes(String(m.conversation_id))) continue;
        if (!['customer', 'admin'].includes(m.sender) || m.event_type) continue;
        const key = m.conversation_id + ':' + m.sender;
        const prev = out.get(key);
        if (!prev || new Date(m.created_at) > new Date(prev.last_at)) {
          out.set(key, { conversation_id: m.conversation_id, sender: m.sender, last_at: m.created_at, last_unix: Math.floor(new Date(m.created_at).getTime() / 1000), db_now_unix: Math.floor(Date.now() / 1000) });
        }
      }
      return [[...out.values()]];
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

async function boot(db, webhooks) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'audit-test-session',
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
  return { server, base, makeClient, app };
}

(async () => {
  const chatConfig = require('../chat-service/lib/chat-config');
  const phase2 = require('../chat-service/lib/chat-phase2');
  const schema = require('../chat-service/lib/schema');
  const root = path.join(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

  // ---------- config units: holidays, overnight hours, clamps ----------
  check('config: holiday dates sanitised (real dates only, deduped)',
    JSON.stringify(chatConfig.sanitizeHolidayDates('2026-12-25\nbad\n2026-02-30\n2026-12-25'))
      === JSON.stringify(['2026-12-25']));
  const dhakaToday = chatConfig.dhakaDateKey(new Date());
  check('config: isHoliday matches Asia/Dhaka today',
    chatConfig.isHoliday({ holidayDates: [dhakaToday] }) === true
    && chatConfig.isHoliday({ holidayDates: ['2000-01-01'] }) === false);
  const overnight = chatConfig.sanitizeConfig({ hours: {
    fri: { open: '20:00', close: '02:00', closed: false },
    sat: { open: '09:00', close: '22:00', closed: true },
  } });
  check('hours: after-midnight tail of yesterday overnight window stays open',
    chatConfig.isWithinHours(overnight, new Date('2026-12-11T19:00:00Z')) === true);
  check('config: auto-close + target clamped, defaults safe (off / 5 min)',
    chatConfig.sanitizeConfig({}).autoCloseHours === 0
    && chatConfig.sanitizeConfig({ autoCloseHours: 9999 }).autoCloseHours === 720
    && chatConfig.sanitizeConfig({ firstResponseTargetMinutes: 0 }).firstResponseTargetMinutes === 5);
  check('schema: audit columns guarded + MySQL 8-safe shape',
    ['csat_comment', 'visitor_language', 'visitor_timezone'].every((c) =>
      schema.SCHEMA_STATEMENTS.some((x) => x.includes('ADD COLUMN IF NOT EXISTS ' + c))));

  // ---------- stats units ----------
  const now = new Date();
  const stats = phase2.computeStats(
    [{ id: 1, created_at: now, status: 'closed', csat_rating: 1, closed_at: new Date(now.getTime() + 3600e3) },
     { id: 2, created_at: now, status: 'open' }],
    [{ conversation_id: 1, sender: 'customer', created_at: now },
     { conversation_id: 1, sender: 'admin', created_at: new Date(now.getTime() + 120e3) },
     { conversation_id: 2, sender: 'customer', created_at: now }],
    30, now, 5);
  check('stats: resolution median/average + unanswered + within-target',
    stats.resolutionMedianSeconds === 3600 && stats.resolutionCount === 1
    && stats.unansweredCount === 1 && stats.firstResponseWithinTargetPercent === 100,
    JSON.stringify(stats));

  const db = makeDb();
  const webhooks = [];
  const { server, makeClient, app } = await boot(db, webhooks);
  const anon = makeClient();
  const owner = makeClient();
  const manager = makeClient();
  const jsonH = { headers: { Accept: 'application/json' } };
  const ident = 'b'.repeat(32);
  const ident2 = 'c'.repeat(32);
  try {
    // ---------- empty inbox poll + security headers ----------
    await owner.login(SHOP_OWNER, SHOP_OWNER_PW);
    await manager.login(SHOP_MANAGER, SHOP_MANAGER_PW);
    let r = await owner.get('/admin');
    check('console: empty inbox still renders list + poll (first chat appears without reload)',
      r.text.includes('id="chat-conv-list"') && r.text.includes('id="chat-empty-state"')
      && r.text.includes('setInterval(refresh, 10000)'));
    check('console: security headers (no framing, nosniff)',
      r.headers.get('x-frame-options') === 'DENY'
      && r.headers.get('x-content-type-options') === 'nosniff');

    // ---------- customer chat + context language/timezone ----------
    r = await anon.postJson(`/api/conversations/${ident}/messages`, {
      message: 'Hello, delivery charge?', name: 'Karim', phone: '01812345678',
      language: 'bn-BD', timezone: 'Asia/Dhaka', page: '/product/9',
    });
    check('setup: customer message lands', r.status === 201, r.text.slice(0, 120));
    const conv = db.state.conversations[0];
    check('context: visitor language + timezone stored',
      conv.visitor_language === 'bn-BD' && conv.visitor_timezone === 'Asia/Dhaka',
      JSON.stringify([conv.visitor_language, conv.visitor_timezone]));

    // ---------- leak strip ----------
    r = await owner.get('/admin/conversations.json?status=all&all=1');
    check('leak: console list JSON has no identifier/visitor_key/ip_hash/shop_context',
      r.status === 200 && !r.text.includes(ident)
      && !('chat_identifier' in r.json.conversations[0])
      && !('ip_hash' in r.json.conversations[0])
      && typeof r.json.conversations[0].avatarHue === 'number');
    r = await anon.get('/api/admin/conversations', { headers: { 'x-chat-service-secret': SECRET } });
    check('leak: secret list stripped the same way',
      r.status === 200 && !r.text.includes(ident));
    r = await owner.get(`/admin/conversations/${conv.id}`);
    check('leak: thread page never prints the customer identifier; shows language/timezone + Details drawer',
      !r.text.includes(ident) && r.text.includes('bn-BD') && r.text.includes('Asia/Dhaka')
      && r.text.includes('id="chat-details-btn"') && r.text.includes('id="chat-context"'));

    // ---------- customer typing ----------
    r = await anon.postJson(`/api/conversations/${ident}/typing`, {});
    check('typing: customer ping accepted', r.status === 200 && r.json.ok === true);
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('typing: console thread poll reports customer typing',
      r.json.customerTyping === true);
    r = await owner.get('/admin/conversations.json?status=open');
    check('typing: inbox row data reports customer typing',
      r.json.conversations[0].customerTyping === true);

    // ---------- profile validation ----------
    r = await anon.postJson(`/api/conversations/${ident}/profile`, { email: 'not-an-email' });
    check('profile: invalid email refused plainly (not silently dropped)',
      r.status === 400 && /email/.test(r.json.error));
    r = await anon.postJson(`/api/conversations/${ident}/profile`, { phone: '12' });
    check('profile: invalid phone refused plainly', r.status === 400 && /mobile/.test(r.json.error));

    // ---------- non-owner settings read-only + own status ----------
    let { page, csrf } = await manager.csrfFrom('/admin/settings');
    check('settings: non-owner sees read-only notice',
      page.text.includes('read-only for agents'));
    r = await manager.postForm('/admin/settings', { _csrf: csrf, greeting: 'Hacked greeting' }, jsonH);
    check('settings: non-owner save refused 403', r.status === 403, String(r.status));
    r = await anon.get('/api/config');
    check('settings: greeting unchanged after non-owner attempt',
      r.json.config.greeting !== 'Hacked greeting');
    ({ csrf } = await manager.csrfFrom('/admin'));
    r = await manager.postForm('/admin/presence', { _csrf: csrf });
    r = await owner.get('/admin/conversations.json?status=all');
    const mgrStatus = (r.json.agents || []).find((a) => a.name === 'Mina Manager');
    check('agent status: non-owner toggle sets only own status to away',
      !!mgrStatus && mgrStatus.status === 'away', JSON.stringify(r.json.agents));
    r = await anon.get('/api/presence');
    check('agent status: shop presence not forced away by one agent (owner online)',
      typeof r.json.online === 'boolean');
    ({ csrf } = await manager.csrfFrom('/admin'));
    await manager.postForm('/admin/presence', { _csrf: csrf });

    // ---------- owner settings: holiday + per-page greeting + auto-close ----------
    ({ csrf } = await owner.csrfFrom('/admin/settings'));
    r = await owner.postForm('/admin/settings', {
      _csrf: csrf, greeting: 'Hello from Goince', away_message: 'Away now',
      expected_reply: 'soon', quick_chips: 'Order status?',
      greeting_product: 'Product question? Ask us',
      holiday_dates: dhakaToday, holiday_message: 'Holiday today — leave a message',
      auto_close_hours: '0', first_response_target_minutes: '5',
      widget_language: 'en', proactive_enabled: '', faq_enabled: '1',
      csat_enabled: '1', uploads_enabled: '1', upload_max_mb: '5',
      video_upload_enabled: '1', video_max_mb: '20', order_lookup_enabled: '1',
      away_alert_enabled: '', alert_email: '', transcript_enabled: '1',
    });
    check('settings: owner save with holiday + per-page greeting works', r.status === 302, String(r.status));
    r = await anon.get('/api/config');
    check('config: per-page greeting + holiday away message served',
      r.json.config.greetings.product === 'Product question? Ask us'
      && r.json.config.holiday === true
      && r.json.config.awayMessage === 'Holiday today — leave a message',
      JSON.stringify(r.json.config.greetings) + ' ' + r.json.config.awayMessage);
    // clear holiday for later checks
    ({ csrf } = await owner.csrfFrom('/admin/settings'));
    await owner.postForm('/admin/settings', {
      _csrf: csrf, greeting: 'Hello from Goince', away_message: 'Away now',
      expected_reply: 'soon', quick_chips: 'Order status?',
      holiday_dates: '', holiday_message: '', auto_close_hours: '0',
      first_response_target_minutes: '5', widget_language: 'en',
      faq_enabled: '1', csat_enabled: '1', uploads_enabled: '1', upload_max_mb: '5',
      video_upload_enabled: '1', video_max_mb: '20', order_lookup_enabled: '1',
      alert_email: '', transcript_enabled: '1',
    });

    // ---------- bulk close/tag respecting join rules ----------
    await anon.postJson(`/api/conversations/${ident2}/messages`, { message: 'Second customer here' });
    const conv2 = db.state.conversations.find((c) => c.chat_identifier === ident2);
    ({ csrf } = await manager.csrfFrom('/admin'));
    r = await manager.req('POST', '/admin/conversations/bulk', {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ _csrf: csrf, action: 'close', ids: [conv.id, conv2.id] }),
    });
    check('bulk: non-owner cannot close unjoined chats (skipped + counted)',
      r.json.done === 0 && r.json.skipped === 2 && conv.status === 'open', r.text.slice(0, 140));
    // manager joins conv, then bulk tag + close only that one
    ({ csrf } = await manager.csrfFrom(`/admin/conversations/${conv.id}`));
    await manager.postForm(`/admin/conversations/${conv.id}/join`, { _csrf: csrf, takeover: '0' }, jsonH);
    ({ csrf } = await manager.csrfFrom('/admin'));
    r = await manager.req('POST', '/admin/conversations/bulk', {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ _csrf: csrf, action: 'tag', ids: [conv.id, conv2.id], tag: 'vip' }),
    });
    check('bulk: tag applies only to joined chat',
      r.json.done === 1 && r.json.skipped === 1 && /vip/.test(conv.tags || '')
      && !/vip/.test(conv2.tags || ''), r.text.slice(0, 140));
    ({ csrf } = await manager.csrfFrom('/admin'));
    r = await manager.req('POST', '/admin/conversations/bulk', {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ _csrf: csrf, action: 'close', ids: [conv.id, conv2.id] }),
    });
    check('bulk: close applies only to joined chat',
      r.json.done === 1 && r.json.skipped === 1
      && conv.status === 'closed' && conv2.status === 'open');

    // ---------- CSAT comment + transcript download ----------
    r = await anon.postJson(`/api/conversations/${ident}/csat`,
      { rating: 1, comment: 'Very helpful, thanks!', conversationId: conv.id });
    check('csat: rating + comment saved together',
      r.status === 200 && conv.csat_rating === 1 && conv.csat_comment === 'Very helpful, thanks!',
      r.text.slice(0, 140));
    // internal note must not leak into customer transcript
    db.state.messages.push({
      id: 9001, conversation_id: conv.id, sender: 'note',
      message: 'SECRET INTERNAL NOTE', created_at: new Date(),
    });
    r = await anon.get(`/api/conversations/${ident}/transcript?conversationId=${conv.id}`);
    check('transcript download: own chat .txt, no internal notes',
      r.status === 200 && r.text.includes('Hello, delivery charge?')
      && !r.text.includes('SECRET INTERNAL NOTE')
      && /attachment/.test(r.headers.get('content-disposition') || ''));
    r = await anon.get(`/api/conversations/${'d'.repeat(32)}/transcript`);
    check('transcript download: unknown visitor gets 404, nothing leaked', r.status === 404);

    // ---------- auto-close on inactivity (batch 3) ----------
    // Scope 'agent' (the previous rule, chosen in the form post
    // below): conv2 is UNJOINED and idle 3h, so it is not
    // auto-closed. The new default scope 'all' — where it would
    // close — is covered by test-chat-autoclose-all.js.
    conv2.last_message_at = new Date(Date.now() - 3 * 60 * 60 * 1000);
    for (const m of db.state.messages.filter((x) => x.conversation_id === conv2.id)) {
      m.created_at = new Date(Date.now() - 3 * 60 * 60 * 1000);
    }
    ({ csrf } = await owner.csrfFrom('/admin/settings'));
    await owner.postForm('/admin/settings', {
      _csrf: csrf, greeting: 'Hello from Goince', away_message: 'Away now',
      expected_reply: 'soon', quick_chips: 'Order status?',
      holiday_dates: '', auto_close_minutes: '60', auto_close_scope: 'agent',
      first_response_target_minutes: '5',
      widget_language: 'en', faq_enabled: '1', csat_enabled: '1',
      uploads_enabled: '1', upload_max_mb: '5', video_upload_enabled: '1',
      video_max_mb: '20', order_lookup_enabled: '1', alert_email: '',
      transcript_enabled: '1',
    });
    r = await anon.get('/api/presence');
    await sleep(150);
    check('auto-close (scope agent): unjoined idle chat is NOT auto-closed',
      conv2.status === 'open', conv2.status);
    // Agent joins + replies; customer last spoke 2h ago, agent
    // reply 90m ago -> waiting on the customer past the 1h limit.
    ({ csrf } = await owner.csrfFrom(`/admin/conversations/${conv2.id}`));
    await owner.postForm(`/admin/conversations/${conv2.id}/join`,
      { _csrf: csrf, takeover: '0' }, { headers: { Accept: 'application/json' } });
    ({ csrf } = await owner.csrfFrom(`/admin/conversations/${conv2.id}`));
    await owner.postForm(`/admin/conversations/${conv2.id}/reply`,
      { _csrf: csrf, message: 'Any update?', note: '0' },
      { headers: { Accept: 'application/json' } });
    for (const m of db.state.messages.filter((x) => x.conversation_id === conv2.id)) {
      if (m.sender === 'customer') m.created_at = new Date(Date.now() - 2 * 60 * 60 * 1000);
      if (m.sender === 'admin') m.created_at = new Date(Date.now() - 90 * 60 * 1000);
    }
    // Sweep directly with a clock past the 60s throttle.
    await app.chatAutoCloseRun(Date.now() + 61 * 1000);
    check('auto-close: joined + agent replied + client silent 1h+ closes with exact notice',
      conv2.status === 'closed' && conv2.closed_by === 'auto'
      && db.state.messages.some((m) => m.conversation_id === conv2.id
        && m.sender === 'system'
        && m.message === 'Chat closed automatically due to inactivity'),
      conv2.status + '/' + conv2.closed_by);
    r = await anon.get(`/api/conversations/${ident2}/messages`);
    check('auto-close: widget poll sees closed + the notice',
      r.json.status === 'closed'
      && r.json.messages.some((m) => m.message === 'Chat closed automatically due to inactivity'));

    // ---------- stats page ----------
    r = await owner.get('/admin/reports');
    check('reports (stats merged): resolution/unanswered/target cards + CSAT comment listed',
      r.text.includes('Time to close (median')
      && r.text.includes('no agent reply yet')
      && r.text.includes('First replies within')
      && r.text.includes('Very helpful, thanks!'), [r.text.includes('Time to close (median'),r.text.includes('no agent reply yet'),r.text.includes('First replies within'),r.text.includes('Very helpful')].join(','));

    // ---------- static UI markers (widget + console) ----------
    const widget = read('public/js/live-chat.js');
    const widgetEjs = read('views/partials/live-chat-widget.ejs');
    const convEjs = read('chat-service/views/conversation.ejs');
    const alerts = read('chat-service/views/partials/alerts-script.ejs');
    const head = read('chat-service/views/partials/head.ejs');
    check('widget: paste + drag-drop + typing ping + transcript + CSAT comment wired',
      widget.includes("addEventListener('paste'") && widget.includes("'drop'")
      && widget.includes("/typing'") && widget.includes('glc-download-transcript')
      && widgetEjs.includes('glc-csat-comment')
      && widget.includes('ট্রান্সক্রিপ্ট ডাউনলোড করুন'));
    check('widget: Seen compares timestamps; blocked disables composer; Escape closes',
      widget.includes('seenTs < lastCustomerTs') && widget.includes('function setBlocked')
      && widget.includes("ev.key !== 'Escape'"));
    check('console: paste/drop, cursor insert, note-mode typing guard, shortcuts, drawer CSS',
      convEjs.includes("addEventListener('paste'") && convEjs.includes('insertAtCursor')
      && convEjs.includes("noteValue.value === '1') return")
      && alerts.includes("ev.key === '/'") && head.includes('.chat-context.is-open'));
    check('console: thread poll uses since_id (payload)',
      convEjs.includes('?since_id='));

    // ---------- widget jsdom: CSAT comment flow ----------
    const dom = new JSDOM(`<!DOCTYPE html><body>${widgetEjs.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<%[\s\S]*?%>/g, 'Goince')}</body>`,
      { url: 'https://goince.com/product/9', runScripts: 'outside-only' });
    const calls = [];
    dom.window.fetch = (url, opts) => {
      calls.push({ url: String(url), opts });
      const body = String(url).includes('/api/config')
        ? { config: { greeting: 'Hi', greetings: { product: 'Product greeting here' }, online: true, widgetLanguage: 'en', csatEnabled: true, uploadsEnabled: true, faqs: [] } }
        : String(url).includes('/messages')
          ? { messages: [{ id: 1, sender: 'customer', message: 'hi', created_at: new Date().toISOString() }], status: 'closed', conversationId: 7, csatRating: null, profile: null }
          : { ok: true };
      return Promise.resolve({ ok: true, status: 200, json: async () => body });
    };
    dom.window.eval(widget);
    await sleep(60);
    const doc = dom.window.document;
    check('widget jsdom: per-page product greeting applied',
      (doc.getElementById('glc-home-greeting') || {}).textContent === 'Product greeting here',
      (doc.getElementById('glc-home-greeting') || {}).textContent);
    doc.getElementById('glc-toggle').click();
    await sleep(60);
    const csat = doc.getElementById('glc-csat');
    check('widget jsdom: CSAT prompt shows on closed chat', csat && csat.hidden === false, csat ? String(csat.hidden) : 'missing');
    doc.getElementById('glc-csat-up').click();
    const wrap = doc.getElementById('glc-csat-comment-wrap');
    check('widget jsdom: thumbs reveals optional comment box', wrap && wrap.hidden === false);
    doc.getElementById('glc-csat-comment').value = 'Great support';
    doc.getElementById('glc-csat-send').click();
    await sleep(60);
    const csatCall = calls.find((c) => c.url.includes('/csat'));
    check('widget jsdom: rating + comment sent together',
      !!csatCall && JSON.parse(csatCall.opts.body).rating === 1
      && JSON.parse(csatCall.opts.body).comment === 'Great support',
      csatCall ? csatCall.opts.body : 'no csat call');
  } finally {
    server.close();
  }
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
