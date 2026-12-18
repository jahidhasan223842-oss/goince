// Console fix (fix/chat-consolefix): chat sales accounting removed,
// settings partial-save wipe bug fixed, settings regrouped with
// search + unsaved guard, Manage menu grouped, reports CSV button.
// Run:  node scripts/test-chat-consolefix.js
'use strict';
// these checks prove no sales KPI/report/CSV/attribution remains.
// Run:  node scripts/test-chat-advanced-order-sales.js
'use strict';
process.env.NODE_ENV = 'test';
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const failures = []; const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' \u2014 ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'test-chat-consolefix-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-consolefix-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
    chatOrders: [], nextChatOrder: 1,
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
    if (s.startsWith('INSERT INTO chat_orders')) {
      const row = { id: st.nextChatOrder++, conversation_id: p[0], shop_order_id: p[1],
        product_id: p[2], product_name: p[3], quantity: p[4], subtotal: p[5],
        delivery_charge: p[6], total: p[7], status: p[8], created_at: new Date() };
      st.chatOrders.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.includes('FROM chat_orders ORDER BY id DESC')) {
      return [[...st.chatOrders].sort((a, b) => b.id - a.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT id, chat_identifier, customer_name, customer_phone, status, blocked, joined_agent_key, human_requested')) {
      return [st.conversations.filter((c) => (c.status || 'open') === 'open').map((c) => ({ ...c }))];
    }
    if (s.startsWith('UPDATE chat_conversations SET followup_sent_at = NOW() WHERE id = ? AND')) {
      const c = st.conversations.find((x) => String(x.id) === String(p[0]));
      const cutoff = new Date(p[1]);
      if (!c || (c.followup_sent_at && new Date(c.followup_sent_at) >= cutoff)) return [{ affectedRows: 0 }];
      c.followup_sent_at = new Date();
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message, sender_agent_id')) {
      const m = {
        id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2],
        sender_agent_id: p[3], sender_name: p[4], event_type: p[5],
        meta_json: p[6] || null, created_at: new Date(),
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
const shopDb = { query: async () => { throw new Error('no shop db'); } };
shopDb.execute = shopDb.query;
async function boot(db) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'consolefix-test-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example',
    knowledgeCacheMs: 1, botDuplicateMs: 1, disableFollowUpTimer: true,
    shopFetch: shopFetchStub,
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
        const [pair] = c.split(';'); const idx = pair.indexOf('=');
        if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
      const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
      let json = null; try { json = JSON.parse(text); } catch (e) { /* html */ }
      return { status: res.status, headers: res.headers, text, json };
    }
    const client = {
      req,
      get: (p, o) => req('GET', p, o),
      postJson: (p, body, o) => req('POST', p, { ...(o || {}),
        headers: { 'Content-Type': 'application/json', ...((o && o.headers) || {}) },
        body: JSON.stringify(body) }),
      postForm: (p, fields, o) => req('POST', p, { ...(o || {}),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...((o && o.headers) || {}) },
        body: new URLSearchParams(fields).toString() }),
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
  return { app, server, makeClient };
}
// Stubbed shop API: knowledge + create-order (records orders,
// duplicate key returns the same order like the real shop).
const shopOrders = [];
let shopOrderSeq = 500;
function knowledgePayload() {
  return {
    ok: true, shopName: 'Goince',
    products: [
      { id: 7, name: 'BINBOND Watch', price: 1250, compareAtPrice: 1800, stock: 10,
        freeDelivery: true, url: '/product/7', image: '/uploads/watch.jpg',
        category: 'Watches', codAllowed: true },
      { id: 8, name: 'Electric Vegetable Chopper', price: 999, compareAtPrice: null,
        stock: 0, freeDelivery: false, url: '/product/8', image: null,
        category: 'Kitchen', codAllowed: true },
      { id: 9, name: 'Running Shoes', price: 1450, compareAtPrice: null, stock: 5,
        freeDelivery: false, url: '/product/9', image: '/uploads/shoes.jpg',
        category: 'Shoes', codAllowed: true },
    ],
    delivery: { inside: 60, outside: 120, daysText: 'Inside Dhaka 1-2 days, Outside Dhaka 3-5 days',
      insideMin: 1, insideMax: 2, outsideMin: 3, outsideMax: 5 },
    payment: { cod: true, methods: [{ name: 'bKash', number: '01814697896' }] },
    contact: { phone: '01814697896', email: null, address: null, hoursText: null },
    returnPolicy: { hours: 24, text: 'Defective or wrong product: tell us within 24 hours.' },
  };
}
async function shopFetchStub(url, opts) {
  const u = String(url);
  const secretOk = opts && opts.headers && opts.headers['X-Chat-Service-Secret'] === SECRET;
  if (u.endsWith('/api/chat/knowledge')) {
    if (!secretOk) return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    return { ok: true, status: 200, json: async () => knowledgePayload() };
  }
  if (u.endsWith('/api/chat/create-order')) {
    if (!secretOk) return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    const body = JSON.parse(opts.body || '{}');
    const dup = shopOrders.find((o) => o.key === body.idempotencyKey);
    if (dup) return { ok: true, status: 200, json: async () => ({ ok: true, duplicate: true, order: dup.order }) };
    const product = knowledgePayload().products.find((p) => p.id === body.productId);
    if (!product || product.stock < body.quantity) {
      return { ok: false, status: 409, json: async () => ({ ok: false, code: 'out_of_stock', error: 'Out of stock.' }) };
    }
    const subtotal = product.price * body.quantity;
    const deliveryCharge = product.freeDelivery ? 0
      : (body.deliveryZone === 'outside_dhaka' ? 120 : 60);
    const order = { id: ++shopOrderSeq, productId: product.id, productName: product.name,
      quantity: body.quantity, price: product.price, subtotal, deliveryCharge,
      total: subtotal + deliveryCharge, deliveryZone: body.deliveryZone, status: 'Pending' };
    shopOrders.push({ key: body.idempotencyKey, order, body });
    return { ok: true, status: 201, json: async () => ({ ok: true, order }) };
  }
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
}

(async () => {
  const db = makeDb();
  const { server, makeClient } = await boot(db);
  try {
    const hash = await bcrypt.hash('consolefix-pass-1', 4);
    db.state.agents.push({ id: 1, email: 'owner@goince.com', password: hash,
      name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 0, created_at: new Date() });
    const admin = makeClient();
    await admin.login('owner@goince.com', 'consolefix-pass-1');

    // --- settings page structure ---
    let r = await admin.get('/admin/settings');
    const navKeys = [...r.text.matchAll(/data-settings-nav="([^"]+)"/g)].map((m) => m[1]);
    check('settings: all 28 sections kept, everyday first, advanced last',
      r.status === 200 && navKeys.length === 28
      && navKeys[0] === 'general' && navKeys.indexOf('auto-reply') < navKeys.indexOf('automations')
      && navKeys.indexOf('calls') < navKeys.indexOf('integrations')
      && r.text.includes('>Everyday<') && r.text.includes('>Advanced<')
      && r.text.includes('Customers &amp; team') && r.text.includes('>Chat widget<'));
    check('settings: search box + main-form marker + unsaved guard present',
      r.text.includes('id="settings-search"')
      && r.text.includes('name="main_settings_present"')
      && r.text.includes('settings-save-hint')
      && r.text.includes('You have unsaved changes'));
    check('console head: Manage grouped, breadcrumb decluttered, mobile settings CSS',
      r.text.includes('admin-topnav-subhead') && r.text.includes('>Work<')
      && r.text.includes('>Customers<') && r.text.includes('>Insights<')
      && !r.text.includes('<span>Settings</span><span aria-hidden="true"> / </span>')
      && r.text.includes('.chat-settings-search input')
      && r.text.includes('max-height: 264px'));

    // --- main form save sets base values ---
    const hours = {};
    for (const d of ['sun','mon','tue','wed','thu','fri','sat']) {
      hours['hours_' + d + '_open'] = '08:00';
      hours['hours_' + d + '_close'] = '23:00';
    }
    let { csrf } = await admin.csrf('/admin/settings');
    r = await admin.postForm('/admin/settings', {
      _csrf: csrf, main_settings_present: '1',
      greeting: 'Custom greeting XYZ', away_message: 'Away XYZ',
      expected_reply: 'soon XYZ', quick_chips: 'Delivery charge?',
      widget_language: 'en', faq_enabled: '1', csat_enabled: '1',
      uploads_enabled: '1', upload_max_mb: '25', order_lookup_enabled: '1',
      typing_preview_enabled: '1', away_alert_enabled: '1',
      alert_email: 'alerts@goince.com', transcript_enabled: '1',
      video_upload_enabled: '1', video_max_mb: '200', audio_max_mb: '50',
      file_max_mb: '100', retention_days: '90', auto_close_minutes: '15',
      ...hours,
    });
    check('settings: main form save redirects saved', r.status === 302, r.status + ' ' + r.text.slice(0, 200));
    r = await admin.get('/admin/settings');
    check('settings: main save stored greeting/email/hours/retention',
      r.text.includes('Custom greeting XYZ') && r.text.includes('alerts@goince.com')
      && r.text.includes('value="08:00"'));

    // --- THE BUG: suggested-messages mini-form must not wipe base ---
    ({ csrf } = await admin.csrf('/admin/settings'));
    r = await admin.postForm('/admin/settings', {
      _csrf: csrf, suggested_present: '1',
      suggested_messages: 'ডেলিভারি চার্জ কত?\nঅর্ডার করতে চাই',
    });
    check('settings: suggested mini-form save redirects saved', r.status === 302);
    r = await admin.get('/admin/settings');
    check('settings: mini-form save keeps greeting/email/hours (no wipe)',
      r.text.includes('Custom greeting XYZ') && r.text.includes('alerts@goince.com')
      && r.text.includes('value="08:00"') && r.text.includes('ডেলিভারি চার্জ কত?'));

    // --- legacy partial post: only sent fields change ---
    ({ csrf } = await admin.csrf('/admin/settings'));
    r = await admin.postForm('/admin/settings', {
      _csrf: csrf, greeting: 'Legacy greeting ABC',
    });
    r = await admin.get('/admin/settings');
    check('settings: legacy greeting-only post keeps email/hours',
      r.text.includes('Legacy greeting ABC') && r.text.includes('alerts@goince.com')
      && r.text.includes('value="08:00"'));

    // --- main form unticked checkbox still turns the feature off ---
    ({ csrf } = await admin.csrf('/admin/settings'));
    r = await admin.postForm('/admin/settings', {
      _csrf: csrf, main_settings_present: '1',
      greeting: 'Legacy greeting ABC', away_message: 'Away XYZ',
      expected_reply: 'soon XYZ', quick_chips: 'Delivery charge?',
      widget_language: 'en', csat_enabled: '1', uploads_enabled: '1',
      upload_max_mb: '25', order_lookup_enabled: '1',
      typing_preview_enabled: '1', away_alert_enabled: '1',
      alert_email: 'alerts@goince.com', transcript_enabled: '1',
      video_upload_enabled: '1', video_max_mb: '200', audio_max_mb: '50',
      file_max_mb: '100', retention_days: '90', auto_close_minutes: '15',
      ...hours,
    });
    r = await admin.get('/admin/settings');
    check('settings: main form unticked FAQ checkbox turns FAQ off',
      r.text.includes('name="faq_enabled" value="1" >')
      && r.text.includes('Legacy greeting ABC'));

    // --- sales accounting gone from console surfaces ---
    r = await admin.get('/admin/dashboard');
    check('dashboard: no sales KPI, normal KPIs kept',
      r.status === 200 && !r.text.includes('Chat orders')
      && r.text.includes('Waiting for agent') && r.text.includes('Agents online'));
    r = await admin.get('/admin/reports');
    check('reports: no sales section, visible CSV button',
      r.status === 200 && !r.text.includes('Orders from chat')
      && r.text.includes('Download CSV') && !r.text.includes('position:absolute;right:0;top:0'));
    r = await admin.get('/admin/reports?format=csv');
    check('reports CSV: chat metrics only, no sales rows',
      r.status === 200 && r.text.includes('chats')
      && !r.text.includes('chat_order') && !r.text.includes('chat_conversion'));
  } finally {
    server.close();
  }

  // --- static guards ---
  const serverSrc = read('chat-service/server.js');
  check('static: no sales lib/route/table references in chat service',
    !serverSrc.includes('chat-sales') && !serverSrc.includes('chat_orders')
    && !read('chat-service/lib/schema.js').includes('chat_orders'));
  check('static: order-from-chat + thread panel + inbox chip kept',
    serverSrc.includes("/order'") && serverSrc.includes('last_chat_order_id')
    && read('chat-service/views/conversation.ejs').includes('Ordered from this chat')
    && read('chat-service/views/partials/conv-row.ejs').includes('chat-order-tag'));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) { console.log('FAILURES: ' + failures.join(' | ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
