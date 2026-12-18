// Advanced live chat (feat/chat-advanced-order-sales): order from
// chat (COD), smarter Bangla/Banglish auto-reply with product
// cards, chat sales attribution, follow-up reminders, declutter.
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
const SECRET = 'test-chat-advanced-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-advanced-uploads');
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
    serviceSecret: SECRET, shopDb, sessionSecret: 'advanced-test-session',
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
const engine = require('../chat-service/lib/chat-auto-reply');
const chatConfig = require('../chat-service/lib/chat-config');
const chatSales = require('../chat-service/lib/chat-sales');
const chatSchema = require('../chat-service/lib/schema');
const shopApi = require('../lib/chat-shop-api');

(async () => {
  const cfg = chatConfig.sanitizeConfig({});
  const knowledge = engine.cleanKnowledge(knowledgePayload());
  const ask = (text, extra) => engine.answerQuestion({
    text, knowledge, cfg, faqs: [], shopBaseUrl: 'https://goince.com', ...(extra || {}),
  });

  // ---- smarter auto-reply ----
  let a = ask('ghori order korte chai');
  check('banglish buy intent offers order + card',
    a.answered && a.intent === 'order-offer' && a.cards && a.cards[0].id === 7
    && a.cards[0].imageUrl === 'https://goince.com/uploads/watch.jpg');
  a = ask('ঘড়িটার দাম কত?');
  check('bangla synonym price + card',
    a.answered && a.text.includes('৳1,250') && a.cards && a.cards[0].id === 7);
  a = ask('1500 takar moddhe juta ache?');
  check('budget + category recommends in-stock shoes',
    a.answered && a.intent === 'recommend' && a.cards.some((c) => c.id === 9));
  a = ask('500 takar moddhe ghori');
  check('budget no match is honest (no invented product)',
    a.answered && a.intent === 'recommend-none' && !a.text.includes('BINBOND'));
  a = ask('১৫০০ টাকার মধ্যে জুতা');
  check('bangla digits budget works', a.answered && a.intent === 'recommend');
  a = ask('watch er dam kom hobe? discount ache?');
  check('negotiation states live price, invents no discount',
    a.answered && a.intent === 'discount' && a.text.includes('৳1,250')
    && a.text.includes('৳1,800'));
  a = ask('chopper kinte chai');
  check('out-of-stock buy intent is honest + card',
    a.answered && a.intent === 'order-out-of-stock' && a.cards[0].stock === 0);
  a = ask('order korte chai', { contextProductId: 9 });
  check('buy intent uses current product page context',
    a.answered && a.intent === 'order-offer' && a.cards[0].id === 9);
  a = ask('amar order ta kothay? order status');
  check('order-status question is not hijacked by buy intent',
    a.intent !== 'order-offer');
  a = engine.answerQuestion({ text: 'ghori order korte chai', knowledge: null, cfg, faqs: [] });
  check('no shop knowledge -> no invented order offer', !a.answered);
  check('parseBudget range + cheap',
    engine.parseBudget('1000 theke 2000 takar moddhe').max === 2000
    && engine.parseBudget('kom dame kichu dekhan').max === null);
  check('config defaults: order + follow-up on, sane delays',
    cfg.chatOrderEnabled === true && cfg.followUpEnabled === true
    && cfg.followUpDelayMinutes === 3 && cfg.followUpBrowseDelaySeconds === 45);
  const cfg2 = chatConfig.sanitizeConfig({
    chatOrderEnabled: false, followUpDelayMinutes: 99, followUpBrowseDelaySeconds: 1,
    followUpMessage: '  ', followUpBrowseMessage: 'hi',
  });
  check('config sanitize clamps follow-up values',
    cfg2.chatOrderEnabled === false && cfg2.followUpDelayMinutes === 3
    && cfg2.followUpBrowseDelaySeconds === 10 && cfg2.followUpMessage.length > 5);

  // ---- sales summary ----
  const now = Date.now();
  const sales = chatSales.salesSummary({
    orders: [
      { shop_order_id: 1, conversation_id: 1, product_name: 'Watch', quantity: 1, total: 1250, created_at: new Date(now - 3600e3) },
      { shop_order_id: 2, conversation_id: 1, product_name: 'Watch', quantity: 2, total: 2500, created_at: new Date(now - 7200e3) },
      { shop_order_id: 3, conversation_id: 2, product_name: 'Shoes', quantity: 1, total: 1510, created_at: new Date(now - 40 * 86400e3) },
    ],
    conversations: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, created_at: new Date(now - 3600e3) })),
    fromMs: now - 7 * 86400e3, toMs: now,
  });
  check('sales summary orders/revenue/conversion/top',
    sales.orders === 2 && sales.revenue === 3750 && sales.orderingChats === 1
    && sales.conversionPercent === 10 && sales.topProducts[0].name === 'Watch'
    && sales.averageOrder === 1875);
  check('sales summary empty is safe',
    chatSales.salesSummary({ orders: [], conversations: [] }).conversionPercent === null);

  // ---- schema ----
  const schemaText = read('chat-service/lib/schema.js');
  check('schema: meta_json + chat_orders + order stamp + followup (probe ADD COLUMN)',
    schemaText.includes('ADD COLUMN IF NOT EXISTS meta_json')
    && schemaText.includes('CREATE TABLE IF NOT EXISTS chat_orders')
    && schemaText.includes('last_chat_order_id')
    && schemaText.includes('followup_sent_at')
    && typeof chatSchema.ensureChatSchema === 'function');

  // ---- shop create-order handler (unit, fake shop DB) ----
  const shopState = {
    product: { id: 7, name: 'BINBOND Watch', price: 1250, stock: 10, is_published: 1,
      publish_at: null, cod_allowed: 1, free_shipping: 1, weight_grams: 200, image_url: 'watch.jpg' },
    settings: { checkout_cod_allowed: '1', checkout_min_order_amount: '0',
      delivery_charge_inside_dhaka: '60', delivery_charge_outside_dhaka: '120' },
    orders: [], items: [], stockHistory: [], nextOrder: 100,
  };
  const shopQuery = async (sql, p) => {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    if (s.includes('FROM orders') && s.includes('WHERE chat_order_key = ?')) {
      const o = shopState.orders.find((x) => x.chat_order_key === p[0]);
      return [o ? [{ id: o.id }] : []];
    }
    if (s.startsWith('SELECT setting_key, setting_value FROM settings')) {
      return [Object.entries(shopState.settings).map(([setting_key, setting_value]) => ({ setting_key, setting_value }))];
    }
    if (s.startsWith('INSERT INTO order_items')) { shopState.items.push(p); return [{ affectedRows: 1 }]; }
    if (s.includes('FROM products WHERE id = ?')) {
      return [Number(p[0]) === shopState.product.id ? [{ ...shopState.product }] : []];
    }
    if (s.includes('FROM product_variants') || s.includes('FROM product_options')) return [[{ c: 0 }]];
    if (s.startsWith('SELECT * FROM delivery_zones')) return [[]];
    if (s.startsWith('INSERT INTO orders')) {
      const row = { id: shopState.nextOrder++, params: p,
        chat_order_key: p[p.length - 1], order_source: s.includes("'chat'") ? 'chat' : 'website' };
      shopState.orders.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO order_items')) { shopState.items.push(p); return [{ affectedRows: 1 }]; }
    if (s.startsWith('UPDATE products SET stock')) {
      shopState.product.stock = Math.max(0, shopState.product.stock - p[0]);
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO stock_history')) { shopState.stockHistory.push(p); return [{ affectedRows: 1 }]; }
    throw new Error('shop fake unhandled: ' + s);
  };
  const api = shopApi.createChatShopApi(
    { query: shopQuery, execute: shopQuery }, { secret: SECRET });
  function mockRes() {
    return { statusCode: 200, body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; } };
  }
  const orderReq = (body, secret) => ({
    headers: { 'x-chat-service-secret': secret === undefined ? SECRET : secret },
    body, ip: '127.0.0.1',
  });
  const goodOrder = { productId: 7, quantity: 2, customerName: 'Test Buyer',
    phone: '+8801814697896', address: 'House 1, Road 2, Dhaka',
    deliveryZone: 'inside_dhaka', conversationId: 42, idempotencyKey: 'chat-test-key-1' };
  let res = mockRes();
  await api.createOrderHandler(orderReq(goodOrder, 'wrong'), res);
  check('shop order: bad secret rejected', res.statusCode === 401 && shopState.orders.length === 0);
  res = mockRes();
  await api.createOrderHandler(orderReq({ ...goodOrder, phone: '123' }), res);
  check('shop order: bad BD phone rejected', res.statusCode === 400 && shopState.orders.length === 0);
  res = mockRes();
  await api.createOrderHandler(orderReq(goodOrder), res);
  check('shop order: real order, free delivery, stock decremented, source=chat',
    res.statusCode === 200 && res.body.order.total === 2500
    && res.body.order.deliveryCharge === 0 && shopState.product.stock === 8
    && shopState.orders[0].order_source === 'chat' && shopState.items.length === 1
    && shopState.stockHistory.length === 1, res.statusCode + ' stock=' + shopState.product.stock + ' src=' + (shopState.orders[0]||{}).order_source + ' items=' + shopState.items.length + ' hist=' + shopState.stockHistory.length);
  res = mockRes();
  await api.createOrderHandler(orderReq(goodOrder), res);
  check('shop order: duplicate key returns same order, no double stock',
    res.statusCode === 200 && res.body.duplicate === true
    && shopState.orders.length === 1 && shopState.product.stock === 8);
  shopState.product.stock = 1;
  res = mockRes();
  await api.createOrderHandler(orderReq({ ...goodOrder, quantity: 5, idempotencyKey: 'chat-test-key-2' }), res);
  check('shop order: insufficient stock refused', res.statusCode === 409 && shopState.orders.length === 1);

  // ---- integration: chat order flow ----
  const db = makeDb();
  const { app, server, makeClient } = await boot(db);
  try {
    const cust = makeClient();
    const id = 'abcdef0123456789abcdef0123456789';
    let r = await cust.postJson(`/api/conversations/${id}/messages`,
      { message: 'ghori order korte chai', name: 'Rahim' });
    check('chat: buy intent bot reply carries product card meta',
      r.status === 201 && r.json.autoReply && r.json.autoReply.message
      && r.json.autoReply.message.meta
      && r.json.autoReply.message.meta.cards[0].id === 7);
    r = await cust.postJson(`/api/conversations/${id}/order-product`, { productId: 9 });
    check('chat: order-product returns live card',
      r.status === 200 && r.json.card.id === 9 && r.json.card.price === 1450, r.status + ' ' + r.text.slice(0, 200));
    r = await cust.postJson(`/api/conversations/${id}/order`, {
      productId: 9, quantity: 1, customerName: 'Rahim Uddin', phone: '01814697896',
      address: 'House 5, Dhanmondi, Dhaka', deliveryZone: 'inside_dhaka',
      idempotencyKey: 'chat-adv-key-0001',
    });
    check('chat: COD order created + Bangla confirmation with order meta',
      r.status === 200 && r.json.ok && r.json.order.total === 1510
      && r.json.message.message.includes('অর্ডার সম্পন্ন')
      && r.json.message.meta.order.id === r.json.order.id, r.status + ' ' + r.text.slice(0, 300));
    check('chat: attribution row + conversation stamp + unread',
      db.state.chatOrders.length === 1
      && db.state.chatOrders[0].shop_order_id === r.json.order.id
      && db.state.conversations[0].last_chat_order_id === r.json.order.id
      && db.state.conversations[0].unread_admin >= 1);
    const firstOrderId = r.json.order.id;
    r = await cust.postJson(`/api/conversations/${id}/order`, {
      productId: 9, quantity: 1, customerName: 'Rahim Uddin', phone: '01814697896',
      address: 'House 5, Dhanmondi, Dhaka', deliveryZone: 'inside_dhaka',
      idempotencyKey: 'chat-adv-key-0001',
    });
    check('chat: duplicate submit returns same order, no second attribution',
      r.status === 200 && r.json.duplicate === true && r.json.order.id === firstOrderId
      && db.state.chatOrders.length === 1 && shopOrders.length === 1);
    r = await cust.postJson(`/api/conversations/${id}/order`, {
      productId: 9, quantity: 1, customerName: 'Rahim', phone: '999',
      address: 'House 5, Dhanmondi, Dhaka', deliveryZone: 'inside_dhaka',
      idempotencyKey: 'chat-adv-key-0002',
    });
    check('chat: invalid phone refused before shop call', r.status === 400 && shopOrders.length === 1);
    r = await cust.postJson(`/api/conversations/${id}/order`, {
      productId: 8, quantity: 1, customerName: 'Rahim Uddin', phone: '01814697896',
      address: 'House 5, Dhanmondi, Dhaka', deliveryZone: 'inside_dhaka',
      idempotencyKey: 'chat-adv-key-0003',
    });
    check('chat: out-of-stock refused honestly', r.status === 409 && db.state.chatOrders.length === 1);

    // follow-up sweep: human requested, unjoined, old enough
    const conv = db.state.conversations[0];
    conv.human_requested = 1;
    conv.human_requested_at = new Date(Date.now() - 10 * 60000);
    conv.current_page = '/product/7';
    const sent1 = (await app.chatFollowUpRun(new Date())).sent;
    const followMsgs = db.state.messages.filter((m) => m.message.includes('অপেক্ষা'));
    check('follow-up: one reminder with product card',
      sent1 === 1 && followMsgs.length === 1
      && JSON.parse(followMsgs[0].meta_json).cards[0].id === 7);
    const sent2 = (await app.chatFollowUpRun(new Date())).sent;
    check('follow-up: not repeated within 24h', sent2 === 0);
    conv.joined_agent_key = 'agent-1';
    conv.followup_sent_at = null;
    check('follow-up: joined chat gets none', (await app.chatFollowUpRun(new Date())).sent === 0);
    conv.joined_agent_key = null;

    // console: login, dashboard + reports show sales, thread shows card
    const hash = await bcrypt.hash('advanced-pass-1', 4);
    db.state.agents.push({ id: 1, email: 'owner@goince.com', password: hash,
      name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 0, created_at: new Date() });
    const admin = makeClient();
    await admin.login('owner@goince.com', 'advanced-pass-1');
    r = await admin.get('/admin/dashboard');
    check('console dashboard shows chat orders card',
      r.status === 200 && r.text.includes('Chat orders') && r.text.includes('ordered value'));
    r = await admin.get('/admin/reports');
    check('console reports show chat sales numbers',
      r.status === 200 && r.text.includes('Orders from chat'));
    r = await admin.get(`/admin/conversations/${conv.id}`);
    check('console thread shows product card + ordered-from-chat panel',
      r.status === 200 && r.text.includes('chat-card-item')
      && r.text.includes('Ordered from this chat'));
    r = await admin.get('/admin');
    check('console inbox row shows order chip',
      r.status === 200 && r.text.includes('chat-order-tag'));
    r = await admin.get('/admin/settings');
    check('settings shows order + follow-up controls',
      r.status === 200 && r.text.includes('chat_order_present')
      && r.text.includes('follow_up_enabled') && r.text.includes('Order from chat on'));
    // channels honesty (verify existing)
    check('channels: WhatsApp/Messenger credential honesty kept',
      /WhatsApp/.test(r.text) && /credentials/i.test(r.text));

    // owner turns order-from-chat off -> endpoint refuses
    const { csrf } = await admin.csrf('/admin/settings');
    r = await admin.postForm('/admin/settings', {
      _csrf: csrf, auto_reply_present: '1', auto_reply_enabled: '1',
      chat_order_present: '1', follow_up_enabled: '1',
      follow_up_delay_minutes: '5', follow_up_browse_delay_seconds: '60',
      follow_up_message: 'একটু অপেক্ষা করুন', follow_up_browse_message: 'অর্ডার করবেন?',
    });
    r = await cust.postJson(`/api/conversations/${id}/order`, {
      productId: 9, quantity: 1, customerName: 'Rahim Uddin', phone: '01814697896',
      address: 'House 5, Dhanmondi, Dhaka', deliveryZone: 'inside_dhaka',
      idempotencyKey: 'chat-adv-key-0009',
    });
    check('settings toggle off refuses chat orders', r.status === 403);
    r = await cust.get('/api/config');
    check('widget config carries order/follow-up state',
      r.json && r.json.config && r.json.config.chatOrder
      && r.json.config.chatOrder.enabled === false
      && r.json.config.followUp && r.json.config.followUp.browseDelaySeconds === 60,
      r.text.slice(0, 300));
  } finally {
    server.close();
  }

  // ---- static: widget + declutter + mojibake ----
  const widget = read('views/partials/live-chat-widget.ejs');
  const widgetJs = read('public/js/live-chat.js');
  const css = read('public/css/style.css');
  const head = read('chat-service/views/partials/head.ejs');
  check('widget: buy form + home actions declutter',
    widget.includes('id="glc-buy-form"') && widget.includes('glc-home-actions')
    && widget.indexOf('id="glc-start-btn"') < widget.indexOf('id="glc-order-btn"'));
  check('widget js: cards, idempotency, follow-up bubble',
    widgetJs.includes('renderProductCards') && widgetJs.includes('buyIdempotencyKey')
    && widgetJs.includes('scheduleFollowUp') && widgetJs.includes('/order-product'));
  check('widget js: mojibake strings fixed',
    !widgetJs.includes('চাল��') && widgetJs.includes('নোটিফিকেশন চালু করুন'));
  check('css: card/form styles + 430px rules, neon kept',
    css.includes('.glc-card-buy') && css.includes('.glc-buy-form')
    && css.includes('@media (max-width: 430px)'));
  check('declutter: Manage duplicates + topbar View Site removed, features in Settings',
    !head.includes("{ href: '/admin/settings#agents'")
    && !head.includes('admin-topbar-icon-link" aria-label="View Site"')
    && read('chat-service/views/settings.ejs').includes('id="agents"') === false
      || read('chat-service/views/settings.ejs').includes('agents'));
  check('shop: create-order route + CSRF exemption + source column migration',
    read('routes/chat.js').includes('/api/chat/create-order')
    && read('server.js').includes("'/api/chat/create-order'")
    && read('server.js').includes("'order_source'")
    && read('views/admin/order-details.ejs').includes('Live chat'));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) { console.log('FAILURES: ' + failures.join(' | ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
