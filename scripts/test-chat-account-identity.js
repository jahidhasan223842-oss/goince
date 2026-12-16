// Chat account identity (feat/chat-account-identity).
//
// A customer signed in to the shop shows their ACCOUNT name +
// profile photo in live chat (console list + thread + context
// panel, widget "Chatting as" bar/home line); guests stay Guest.
// Identity travels only in the shop-signed context token (own
// session + own users row) — the widget can never supply a name or
// photo directly, and the photo is a validated shop-uploads path
// whose absolute console URL is built from the configured shop
// origin. Login after starting as a guest updates via the widget's
// context push / next poll.
//
// Run:  node scripts/test-chat-account-identity.js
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
const SECRET = 'test-chat-account-identity-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-account-identity-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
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
      else if ((m = c.match(/^([a-z_]+) IN \((.+)\)$/i))) {
        const vals = m[2].split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
        if (!vals.includes(String(row[m[1]] || ''))) return false;
      }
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
    if (s.startsWith('INSERT INTO chat_sounds')) {
      const row = { id: st.nextSound++, name: p[0], stored_name: p[1], mime: p[2], size: p[3], created_at: new Date() };
      st.sounds.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_sounds')) {
      st.sounds = st.sounds.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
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
    if (s.startsWith('SELECT id, chat_identifier, visitor_key, ip_hash, blocked, status')) {
      return [st.conversations.filter((c) => ['closed', 'resolved'].includes(c.status || 'open'))
        .map((c) => ({ ...c }))];
    }
    if (s.startsWith('SELECT attachment_name FROM chat_messages WHERE attachment_name IS NOT NULL')) {
      return [st.messages.filter((m) => m.attachment_name)
        .map((m) => ({ attachment_name: m.attachment_name }))];
    }
    if (s.startsWith('INSERT INTO chat_blocked_visitors')) {
      const existing = st.blockedVisitors.find((b) => b.visitor_key === p[0]);
      if (existing) existing.ip_hash = p[1];
      else st.blockedVisitors.push({ id: st.blockedVisitors.length + 1, visitor_key: p[0], ip_hash: p[1] });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_blocked_visitors')) {
      st.blockedVisitors = st.blockedVisitors.filter((b) => b.visitor_key !== p[0]);
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id FROM chat_blocked_visitors')) {
      return [st.blockedVisitors.filter((b) => b.visitor_key === p[0] || (p[1] && b.ip_hash === p[1]))
        .map((b) => ({ id: b.id }))];
    }
    if (s.startsWith("DELETE FROM chat_conversations WHERE id = ? AND status IN")) {
      const before = st.conversations.length;
      st.conversations = st.conversations.filter(
        (x) => !(String(x.id) === String(p[0]) && ['closed', 'resolved'].includes(x.status || 'open')));
      return [{ affectedRows: before - st.conversations.length }];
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
    throw new Error('fake DB: unhandled SQL: ' + s);
  }
  return { state: st, query, execute: query };
}


const { createApp } = require('../chat-service/server');
const shopDb = { query: async () => { throw new Error('no shop db in account identity test'); } };
shopDb.execute = shopDb.query;

async function boot(db) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'account-identity-test-session',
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
      const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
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
      async csrf(pathname) {
        const page = await req('GET', pathname || '/admin/settings');
        return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
      },
      async login(email, password) {
        const { csrf } = await client.csrf('/admin/login');
        return client.postForm('/admin/login', { email, password, _csrf: csrf || '' });
      },
    };
    return client;
  }
  return { server, makeClient };
}

const p2 = require('../chat-service/lib/chat-phase2');
const shopApi = require('../lib/chat-shop-api');
const chatSchema = require('../chat-service/lib/schema');

const PHOTO = '/uploads/customer-photo-9-1712345678901.webp';
const PHOTO_ABS = 'https://shop.example' + PHOTO;

function signedToken(payload) {
  return shopApi.signContextToken(payload, SECRET);
}

(async () => {
  // ---------- unit: photo path validation (both servers) ----------
  const badPhotos = [
    'https://evil.example/x.webp', '//evil.example/x.webp',
    '/uploads/../secret.webp', '/uploads/customer-photo-9-1.webp?x=1',
    'javascript:alert(1)', '/uploads/x.php', '/uploads/sub/x.webp',
    'data:image/webp;base64,AAAA', '/other/customer-photo-9-1.webp',
    '', null, undefined, 42,
  ];
  check('photo path: shop uploads image path accepted by shop + chat',
    shopApi.cleanCustomerPhotoPath(PHOTO) === PHOTO
    && p2.cleanCustomerPhotoPath(PHOTO) === PHOTO);
  check('photo path: external/traversal/query/non-image rejected by both',
    badPhotos.every((v) => shopApi.cleanCustomerPhotoPath(v) === null
      && p2.cleanCustomerPhotoPath(v) === null),
    JSON.stringify(badPhotos.filter((v) => p2.cleanCustomerPhotoPath(v) !== null)));

  // ---------- unit: cleanShopContext identity gating ----------
  const guestCtx = p2.cleanShopContext({
    userId: null, customerName: 'Forged Name', customerPhotoUrl: PHOTO, orders: [],
  });
  check('context clean: guest payload carries no name/photo',
    guestCtx.customerName === null && guestCtx.customerPhotoUrl === null);
  const signedCtx = p2.cleanShopContext({
    userId: 9, customerName: 'Rahim Uddin', customerPhotoUrl: PHOTO, orders: [],
  });
  check('context clean: signed-in name + photo kept',
    signedCtx.customerName === 'Rahim Uddin' && signedCtx.customerPhotoUrl === PHOTO);
  const spoofCtx = p2.cleanShopContext({
    userId: 9, customerName: 'Rahim Uddin',
    customerPhotoUrl: 'https://evil.example/track.webp', orders: [],
  });
  check('context clean: spoofed external photo dropped, name kept',
    spoofCtx.customerPhotoUrl === null && spoofCtx.customerName === 'Rahim Uddin');

  // ---------- unit: shop context handler (own row only, fresh) ----------
  {
    let userRow = { name: 'Rahim Uddin', photo_url: PHOTO };
    const shopDbStub = {
      query: async (sql, params) => {
        const s = String(sql).replace(/\s+/g, ' ');
        if (s.includes('FROM orders WHERE user_id = ?')) return [[]];
        if (s.includes('FROM users WHERE id = ?')) {
          return [Number(params[0]) === 9 && userRow ? [{ ...userRow }] : []];
        }
        throw new Error('shop stub: unhandled ' + s);
      },
    };
    const api = shopApi.createChatShopApi(shopDbStub, {
      secret: SECRET,
      geoLookup: () => ({ countryCode: 'BD', countryName: 'Bangladesh', city: 'Dhaka' }),
    });
    const fakeRes = () => ({
      body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      json(b) { this.body = b; return this; },
    });
    // Stale session name/photo must not beat the fresh account row.
    let res = fakeRes();
    await api.contextHandler({
      ip: '203.0.113.9',
      session: { userId: 9, userName: 'Old Name', userPhotoUrl: '/uploads/customer-photo-9-1.webp' },
    }, res);
    let payload = p2.verifyContextToken(res.body.token, SECRET);
    check('shop token: fresh account name + photo from own users row',
      payload && payload.userId === 9 && payload.customerName === 'Rahim Uddin'
      && payload.customerPhotoUrl === PHOTO, JSON.stringify(payload));
    // Photo removed on the account: row null wins over stale session.
    userRow = { name: 'Rahim Uddin', photo_url: null };
    res = fakeRes();
    await api.contextHandler({
      ip: '203.0.113.9',
      session: { userId: 9, userName: 'Rahim Uddin', userPhotoUrl: PHOTO },
    }, res);
    payload = p2.verifyContextToken(res.body.token, SECRET);
    check('shop token: removed photo stays removed (no stale session photo)',
      payload && payload.customerPhotoUrl === null);
    // A poisoned stored value never signs.
    userRow = { name: 'Rahim Uddin', photo_url: 'https://evil.example/x.webp' };
    res = fakeRes();
    await api.contextHandler({ ip: '203.0.113.9', session: { userId: 9 } }, res);
    payload = p2.verifyContextToken(res.body.token, SECRET);
    check('shop token: external stored photo_url is dropped before signing',
      payload && payload.customerPhotoUrl === null);
    // Guest: no identity at all.
    res = fakeRes();
    await api.contextHandler({ ip: '203.0.113.9', session: {} }, res);
    payload = p2.verifyContextToken(res.body.token, SECRET);
    check('shop token: guest has no user/name/photo',
      payload && !payload.userId && !payload.customerName && !payload.customerPhotoUrl);
  }

  // ---------- unit: migration is probe + plain ADD COLUMN ----------
  {
    const ran = [];
    const stubDb = {
      query: async (sql) => {
        const s = String(sql).replace(/\s+/g, ' ');
        ran.push(s);
        if (s.includes('INFORMATION_SCHEMA')) return [[]];
        return [{ affectedRows: 1 }];
      },
    };
    await chatSchema.ensureChatSchema(stubDb);
    check('migration: photo column added with plain ADD COLUMN after probe',
      ran.some((s) => s.includes('INFORMATION_SCHEMA.COLUMNS'))
      && ran.includes('ALTER TABLE chat_conversations ADD COLUMN shop_customer_photo_url VARCHAR(255) NULL DEFAULT NULL')
      && !ran.some((s) => s.includes('shop_customer_photo_url') && s.includes('IF NOT EXISTS')),
      ran.filter((s) => s.includes('shop_customer_photo_url')).join(' | '));
  }

  // ---------- integration: guest -> login -> console ----------
  const db = makeDb();
  const { server, makeClient } = await boot(db);
  const anon = makeClient();
  const owner = makeClient();
  try {
    let r = await anon.postJson('/api/admin/chat-login',
      { email: 'owner@goince.example', passwordHash: bcrypt.hashSync('OwnerPass-123', 8) },
      { headers: { 'x-chat-service-secret': SECRET } });
    check('setup: owner agent created', r.status === 200, r.text.slice(0, 120));
    r = await owner.login('owner@goince.example', 'OwnerPass-123');
    check('setup: owner signs in', r.status === 302, String(r.status));

    const guestId = 'a'.repeat(32);
    r = await anon.postJson(`/api/conversations/${guestId}/messages`,
      { message: 'Hello, is this available?' });
    check('guest: first message sends', r.status === 201, r.text.slice(0, 160));
    let conv = db.state.conversations.find((c) => c.chat_identifier === guestId);
    check('guest: conversation stays Guest with no account/photo',
      conv && conv.customer_name === 'Guest' && !conv.shop_user_id
      && !conv.shop_customer_photo_url, JSON.stringify(conv));
    r = await anon.get(`/api/conversations/${guestId}/messages`);
    check('guest: widget poll account is signed-out',
      r.json.account && r.json.account.signedIn === false
      && r.json.account.name === null && r.json.account.photoUrl === null,
      JSON.stringify(r.json.account));
    r = await owner.get('/admin/conversations.json?status=open');
    let row = (r.json.conversations || []).find((c) => c.id === conv.id);
    check('guest: console list payload Guest, no photo',
      row && row.customer_name === 'Guest' && !row.customerPhotoUrl,
      JSON.stringify(row));

    // Login after starting as guest: widget pushes signed context.
    r = await anon.postJson(`/api/conversations/${guestId}/context`, {
      contextToken: signedToken({
        userId: 9, customerName: 'Rahim Uddin', customerPhotoUrl: PHOTO,
        country: 'Bangladesh', countryCode: 'BD', city: 'Dhaka', orders: [],
      }),
      page: '/product/3', pageTitle: 'Food Chopper',
    });
    check('login-after-guest: context push returns account identity',
      r.status === 200 && r.json.tracked === true
      && r.json.account.signedIn === true
      && r.json.account.name === 'Rahim Uddin'
      && r.json.account.photoUrl === PHOTO
      && r.json.profile && r.json.profile.name === 'Rahim Uddin'
      && r.json.profile.asked === true,
      r.text.slice(0, 240));
    conv = db.state.conversations.find((c) => c.id === conv.id);
    check('login-after-guest: stored name/photo replace Guest',
      conv.customer_name === 'Rahim Uddin'
      && conv.shop_customer_name === 'Rahim Uddin'
      && conv.shop_customer_photo_url === PHOTO
      && Number(conv.shop_user_id) === 9 && Number(conv.user_id) === 9,
      JSON.stringify(conv));
    r = await anon.get(`/api/conversations/${guestId}/messages`);
    check('login-after-guest: widget poll shows account name/photo',
      r.json.account && r.json.account.signedIn === true
      && r.json.account.name === 'Rahim Uddin'
      && r.json.account.photoUrl === PHOTO,
      JSON.stringify(r.json.account));

    r = await owner.get('/admin/conversations.json?status=open');
    row = (r.json.conversations || []).find((c) => c.id === conv.id);
    check('console list payload: account name + absolute shop photo URL',
      row && row.customer_name === 'Rahim Uddin'
      && row.customerPhotoUrl === PHOTO_ABS
      && !('shop_customer_photo_url' in row),
      JSON.stringify(row));
    r = await owner.get('/admin');
    check('console list page: photo avatar + account name rendered',
      r.text.includes(`<img src="${PHOTO_ABS}"`) && r.text.includes('Rahim Uddin'),
      r.text.slice(0, 200));
    r = await owner.get(`/admin/conversations/${conv.id}`);
    const photoImgs = (r.text.match(new RegExp(PHOTO_ABS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
    check('console thread: header/context/message/side-list photo + name',
      photoImgs >= 3 && r.text.includes('id="chat-customer-name-head">Rahim Uddin')
      && r.text.includes('id="chat-customer-name-context">Rahim Uddin')
      && r.text.includes('Signed-in customer')
      && r.text.includes('id="chat-context-account">Rahim Uddin'),
      `photoImgs=${photoImgs}`);
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('console thread poll: customer identity payload',
      r.json.customer && r.json.customer.name === 'Rahim Uddin'
      && r.json.customer.photoUrl === PHOTO_ABS
      && r.json.customer.signedIn === true,
      JSON.stringify(r.json.customer));

    // Spoofing: client-supplied name/photo + forged token ignored.
    const spoofId = 'b'.repeat(32);
    r = await anon.postJson(`/api/conversations/${spoofId}/messages`, {
      message: 'trust me',
      customerName: 'Rahim Uddin', customerPhotoUrl: PHOTO,
      contextToken: shopApi.signContextToken(
        { userId: 9, customerName: 'Rahim Uddin', customerPhotoUrl: PHOTO },
        'wrong-secret'),
    });
    const spoofConv = db.state.conversations.find((c) => c.chat_identifier === spoofId);
    check('spoof: forged token + client name/photo stay Guest',
      r.status === 201 && spoofConv.customer_name === 'Guest'
      && !spoofConv.shop_user_id && !spoofConv.shop_customer_photo_url,
      JSON.stringify(spoofConv));
    // Even a correctly signed token cannot smuggle an external photo.
    r = await anon.postJson(`/api/conversations/${spoofId}/context`, {
      contextToken: signedToken({
        userId: 9, customerName: 'Rahim Uddin',
        customerPhotoUrl: 'https://evil.example/track.webp', orders: [],
      }),
    });
    check('spoof: signed external photo dropped at chat service',
      r.json.account && r.json.account.name === 'Rahim Uddin'
      && r.json.account.photoUrl === null
      && !db.state.conversations.find((c) => c.id === spoofConv.id).shop_customer_photo_url,
      r.text.slice(0, 200));

    // Photo removal clears the console photo, name stays.
    r = await anon.postJson(`/api/conversations/${guestId}/context`, {
      contextToken: signedToken({
        userId: 9, customerName: 'Rahim Uddin', customerPhotoUrl: null, orders: [],
      }),
    });
    conv = db.state.conversations.find((c) => c.id === conv.id);
    check('photo removal: stored photo cleared, account name kept',
      r.json.account.photoUrl === null && !conv.shop_customer_photo_url
      && conv.customer_name === 'Rahim Uddin');
    r = await owner.get('/admin/conversations.json?status=open');
    row = (r.json.conversations || []).find((c) => c.id === conv.id);
    check('photo removal: console payload falls back to no photo',
      row && !row.customerPhotoUrl && row.customer_name === 'Rahim Uddin');

    // Account switch on the same browser replaces identity and
    // drops the previous account's remembered phone.
    await anon.postJson(`/api/conversations/${guestId}/profile`,
      { phone: '01814697896' });
    const PHOTO2 = '/uploads/customer-photo-10-1712345678999.webp';
    r = await anon.postJson(`/api/conversations/${guestId}/context`, {
      contextToken: signedToken({
        userId: 10, customerName: 'Karim Islam', customerPhotoUrl: PHOTO2, orders: [],
      }),
    });
    conv = db.state.conversations.find((c) => c.id === conv.id);
    check('account switch: new name/photo win, old phone dropped',
      conv.customer_name === 'Karim Islam'
      && conv.shop_customer_photo_url === PHOTO2
      && Number(conv.shop_user_id) === 10
      && !conv.customer_phone
      && r.json.profile && !r.json.profile.phone,
      JSON.stringify(conv));

    // New chat after close carries the account identity.
    await anon.postJson(`/api/conversations/${guestId}/close`, {});
    r = await anon.postJson(`/api/conversations/${guestId}/new`, {});
    const newConv = db.state.conversations.find((c) => c.id === r.json.conversationId);
    check('new chat: account name + photo carried over',
      r.status === 201 && newConv && newConv.customer_name === 'Karim Islam'
      && newConv.shop_customer_photo_url === PHOTO2
      && Number(newConv.shop_user_id) === 10,
      JSON.stringify(newConv));

    // Context push never creates a conversation.
    const before = db.state.conversations.length;
    r = await anon.postJson(`/api/conversations/${'c'.repeat(32)}/context`, {
      contextToken: signedToken({
        userId: 9, customerName: 'Rahim Uddin', customerPhotoUrl: PHOTO, orders: [],
      }),
    });
    check('context push: unknown visitor creates no inbox row',
      r.json.tracked === false && db.state.conversations.length === before);

    // Typed guest details still work exactly as before.
    const typedId = 'd'.repeat(32);
    await anon.postJson(`/api/conversations/${typedId}/messages`,
      { message: 'hi', name: 'Typed Name', phone: '01700000000' });
    const typedConv = db.state.conversations.find((c) => c.chat_identifier === typedId);
    r = await anon.get(`/api/conversations/${typedId}/messages`);
    check('guest form: typed name remembered, still not an account',
      typedConv.customer_name === 'Typed Name'
      && r.json.account.signedIn === false && r.json.account.photoUrl === null);
  } finally {
    server.close();
  }

  // ---------- widget jsdom: identity bar/home, form skipped ----------
  {
    const widgetHtml = read('views/partials/live-chat-widget.ejs')
      .replace(/<%[\s\S]*?%>/g, (m) => (m.includes('chatServiceUrl') ? 'https://chat.example' : m.includes('siteName') ? 'Goince' : ''))
      .replace(/<script[\s\S]*?<\/script>/, '');
    const widgetJs = read('public/js/live-chat.js');
    const dom = new JSDOM(
      '<!DOCTYPE html><html><head><title>Food Chopper</title></head><body>' + widgetHtml + '</body></html>',
      { url: 'https://goince.com/product/3', runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    const account = { signedIn: true, name: 'Rahim Uddin', photoUrl: PHOTO };
    let contextPush = null;
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('/api/chat/context')) {
        return { ok: true, status: 200, json: async () => ({ token: 'signed-tok' }) };
      }
      if (u.endsWith('/context')) {
        contextPush = JSON.parse((opts && opts.body) || '{}');
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true, tracked: true, conversationId: 5, account,
            profile: { name: 'Rahim Uddin', phone: null, email: null, asked: true, hasDetails: true },
          }),
        };
      }
      if (u.includes('/api/config')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            config: {
              greeting: 'Hello!', quickChips: [], widgetLanguage: 'en', online: true,
              expectedReply: 'soon', shopName: 'Goince', faqs: [],
              csatEnabled: true, uploadsEnabled: true, orderLookupEnabled: true,
            },
          }),
        };
      }
      if (u.includes('/messages')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            messages: [{
              id: 1, sender: 'customer', message: 'hi',
              created_at: new Date().toISOString(),
            }],
            status: 'open', conversationId: 5, account,
            profile: { name: 'Rahim Uddin', phone: null, email: null, asked: true, hasDetails: true },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    window.eval(widgetJs);
    const doc = window.document;
    await sleep(80);
    doc.getElementById('glc-toggle').click();
    await sleep(80);
    check('widget: signed token pushed to existing conversation on open',
      !!contextPush && contextPush.contextToken === 'signed-tok',
      JSON.stringify(contextPush));
    check('widget: home shows Chatting as account name + photo',
      !doc.getElementById('glc-home-account').hidden
      && doc.getElementById('glc-home-account-text').textContent.includes('Rahim Uddin')
      && doc.getElementById('glc-home-account-photo').getAttribute('src') === PHOTO);
    const startBtn = doc.getElementById('glc-start');
    if (startBtn) startBtn.click();
    await sleep(30);
    check('widget: thread identity bar name + photo, name form skipped',
      !doc.getElementById('glc-identity').hidden
      && doc.getElementById('glc-identity-text').textContent.includes('Rahim Uddin')
      && doc.getElementById('glc-identity-photo').getAttribute('src') === PHOTO
      && doc.getElementById('glc-profile').hidden);
    window.GoinceLiveChat.applyAccountIdentity({
      signedIn: true, name: 'Rahim Uddin', photoUrl: 'https://evil.example/x.webp',
    });
    check('widget: external photo URL never rendered',
      doc.getElementById('glc-identity-photo').hidden
      && !String(doc.getElementById('glc-identity-photo').getAttribute('src') || '').includes('evil.example'));
    dom.window.close();

    // No signed token available (shop secret unset): sending must
    // still go ahead once, never loop refetching the token.
    const dom2 = new JSDOM(
      '<!DOCTYPE html><html><head><title>Shop</title></head><body>' + widgetHtml + '</body></html>',
      { url: 'https://goince.com/', runScripts: 'outside-only', pretendToBeVisual: true });
    let contextFetches = 0;
    let messagePosts = 0;
    dom2.window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('/api/chat/context')) {
        contextFetches += 1;
        return { ok: true, status: 200, json: async () => ({ token: null }) };
      }
      if (u.includes('/api/config')) {
        return {
          ok: true, status: 200,
          json: async () => ({ config: { greeting: 'Hello!', quickChips: [], faqs: [] } }),
        };
      }
      if (u.includes('/messages') && opts && opts.method === 'POST') {
        messagePosts += 1;
        return {
          ok: true, status: 201,
          json: async () => ({
            message: { id: 1, sender: 'customer', message: 'hi', created_at: new Date().toISOString() },
          }),
        };
      }
      if (u.includes('/messages')) {
        return { ok: true, status: 200, json: async () => ({ messages: [], status: 'open' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    dom2.window.eval(widgetJs);
    await sleep(50);
    const sent = await dom2.window.GoinceLiveChat.send('hi');
    check('widget: send proceeds without a context token (no refetch loop)',
      sent === true && messagePosts === 1 && contextFetches === 1,
      `sent=${sent} posts=${messagePosts} contextFetches=${contextFetches}`);
    dom2.window.close();
  }

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
