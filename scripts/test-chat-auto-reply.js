// Automatic replies for live chat (feat/chat-auto-reply).
//
// Knowledge engine over live shop data (no external AI): bot
// answers before an agent joins, fallback + Human Support button
// when it cannot, click/escalation rings in the console, Join
// stops the bot, settings toggle off restores the old ring.
//
// Run:  node scripts/test-chat-auto-reply.js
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
const SECRET = 'test-chat-auto-reply-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-auto-reply-uploads');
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
    serviceSecret: SECRET, shopDb, sessionSecret: 'auto-reply-test-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example',
    knowledgeCacheMs: 1, botDuplicateMs: 300,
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

// Stubbed shop API: knowledge + order-status + email webhook.
// knowledgeDown simulates the shop being unreachable.
let knowledgeDown = false;
let watchPrice = 1250;
function knowledgePayload() {
  return {
    ok: true, shopName: 'Goince',
    products: [
      { id: 7, name: 'BINBOND Watch', price: watchPrice, compareAtPrice: 1800, stock: 10, freeDelivery: true, url: '/product/7' },
      { id: 8, name: 'Electric Vegetable Chopper', price: 999, compareAtPrice: null, stock: 0, freeDelivery: false, url: '/product/8' },
    ],
    delivery: { inside: 60, outside: 120, daysText: 'Inside Dhaka 1–2 days, Outside Dhaka 3–5 days', insideMin: 1, insideMax: 2, outsideMin: 3, outsideMax: 5 },
    payment: { cod: true, methods: [{ name: 'bKash', number: '01814697896' }, { name: 'Nagad', number: '01814697896' }] },
    contact: { phone: '01814697896', email: null, address: null, hoursText: null },
    returnPolicy: { hours: 24, text: 'If you receive a defective or wrong product, let us know within 24 hours of delivery and we will arrange a replacement or refund.' },
  };
}
async function shopFetchStub(url, opts) {
  const u = String(url);
  if (u.endsWith('/api/chat/knowledge')) {
    if (knowledgeDown) throw new Error('shop down');
    if (!opts || !opts.headers || opts.headers['X-Chat-Service-Secret'] !== SECRET) {
      return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
    }
    return { ok: true, status: 200, json: async () => knowledgePayload() };
  }
  if (u.endsWith('/api/chat/order-status')) {
    const body = JSON.parse(opts.body || '{}');
    if (body.orderNumber === '1234' && body.phone === '01712345678') {
      return { ok: true, status: 200, json: async () => ({ found: true, order: { id: 1234, status: 'Shipped', estimate: 'Estimated delivery: 1–2 days (inside Dhaka)', placedAt: '2026-12-14' } }) };
    }
    return { ok: true, status: 200, json: async () => ({ found: false }) };
  }
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
}

const engine = require('../chat-service/lib/chat-auto-reply');
const chatConfig = require('../chat-service/lib/chat-config');
const chatSounds = require('../chat-service/lib/chat-sounds');
const chatSchema = require('../chat-service/lib/schema');
const shopApi = require('../lib/chat-shop-api');

(async () => {
  // ---------- unit: engine intents EN + Bangla ----------
  const cfg = chatConfig.sanitizeConfig({});
  const knowledge = engine.cleanKnowledge(knowledgePayload());
  const ask = (text, k) => engine.answerQuestion({
    text, knowledge: k === undefined ? knowledge : k, cfg,
    faqs: [{ question: 'Do you have a warranty?', answer: 'Yes, 7 days replacement warranty.' }],
    shopBaseUrl: 'https://goince.com',
  });
  check('engine: price EN from live data + link',
    ask('BINBOND watch price?').text.includes('৳1,250')
    && ask('BINBOND watch price?').text.includes('https://goince.com/product/7'));
  check('engine: price Bangla script answered in Bangla',
    ask('BINBOND ঘড়ির দাম কত?').answered
    && ask('BINBOND ঘড়ির দাম কত?').text.includes('স্টকে আছে'));
  check('engine: fuzzy product name matches',
    ask('binbon watch dam koto').answered
    && ask('binbon watch dam koto').text.includes('BINBOND'));
  check('engine: stock out-of-stock honest',
    ask('chopper stock ache?').text.includes('এখন স্টকে নেই'));
  check('engine: delivery charge + days',
    ask('delivery charge koto?').text.includes('৳60')
    && ask('delivery charge koto?').text.includes('৳120')
    && ask('ডেলিভারি চার্জ কত?').text.includes('ঢাকার ভিতরে'));
  check('engine: payment bKash + COD',
    ask('bkash ache?').text.includes('01814697896')
    && ask('cash on delivery ache?').text.includes('ক্যাশ অন ডেলিভারি'));
  check('engine: return policy 24h',
    ask('return policy ki?').text.includes('24 ঘণ্টার')
    && ask('ফেরত দেওয়া যাবে?').answered);
  check('engine: contact phone + hours',
    ask('phone number?').text.includes('01814697896')
    && ask('kokhon khola?').text.includes('সকাল 9:00'));
  check('engine: greeting + product list',
    ask('hello').intent === 'greeting'
    && ask('ki ki product ache').text.includes('BINBOND'));
  check('engine: order lookup extraction',
    ask('order 1234 01712345678').intent === 'order-lookup'
    && ask('amar order kothay').intent === 'order-help');
  check('engine: FAQ match wins over fallback',
    ask('Do you have a warranty?').text.includes('7 days'));
  check('engine: unknown -> fallback + human button',
    ask('warranty for my bicycle?').answered === false
    || ask('asdf qwer zxcv').showHumanButton === true);
  check('engine: unknown product not invented',
    ask('xyzabc dam koto').answered === false
    && !ask('xyzabc dam koto').text.includes('৳'));
  check('engine: shop down -> no invented price',
    ask('BINBOND watch price?', null).answered === false);
  check('engine: human request escalates',
    ask('human agent chai').escalate === true
    && ask('মানুষের সাথে কথা বলতে চাই').escalate === true);
  check('engine: emoji-only skipped (no fallback spam)',
    ask('😀😀').skip === true);

  // ---------- unit: ring decision ----------
  let d = chatSounds.decideAlerts(
    [{ id: 1, status: 'open', bot_state: 'auto', needs_human: false, last_customer_message_id: 5 }], {});
  check('ring: bot-handled chat does not ring', d.ring === false);
  d = chatSounds.decideAlerts(
    [{ id: 1, status: 'open', bot_state: 'human', needs_human: true, human_requested: 1, last_customer_message_id: 5 }], {});
  check('ring: human-requested chat rings', d.ring === true);
  d = chatSounds.decideAlerts(
    [{ id: 1, status: 'open', last_customer_message_id: 5 }], {});
  check('ring: legacy row without bot fields still rings', d.ring === true);

  // ---------- unit: migration probe + plain ADD COLUMN ----------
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
    check('migration: human_requested added plain after probe',
      ran.includes('ALTER TABLE chat_conversations ADD COLUMN human_requested TINYINT(1) NOT NULL DEFAULT 0')
      && ran.includes('ALTER TABLE chat_conversations ADD COLUMN bot_failures INT NOT NULL DEFAULT 0')
      && !ran.some((s) => s.includes('human_requested') && s.includes('IF NOT EXISTS')));
  }

  // ---------- unit: shop knowledge endpoint ----------
  {
    const shopDbStub = {
      query: async (sql) => {
        const s = String(sql).replace(/\s+/g, ' ');
        if (s.includes('FROM products')) {
          return [[{ id: 7, name: 'BINBOND Watch', price: '1250.00', compare_at_price: '1800.00', stock: 10, slug: 'binbond', brand: 'BINBOND', tags: 'watch', free_shipping: 1, delivery_time: null }]];
        }
        if (s.includes('FROM settings')) {
          return [[
            { setting_key: 'shop_phone', setting_value: '01814697896' },
            { setting_key: 'delivery_charge_inside', setting_value: '60' },
            { setting_key: 'delivery_charge_outside', setting_value: '120' },
            { setting_key: 'checkout_cod_allowed', setting_value: '1' },
          ]];
        }
        if (s.includes('FROM delivery_zones')) return [[{ slug: 'inside_dhaka', charge: '70' }]];
        if (s.includes('FROM payment_methods')) {
          return [[{ method_name: 'bKash', number: '01814697896', payment_type: 'send_money' }]];
        }
        throw new Error('shop stub: unhandled ' + s);
      },
    };
    const api = shopApi.createChatShopApi(shopDbStub, { secret: SECRET, geoLookup: () => ({}) });
    const fakeRes = () => ({
      statusCode: 200, body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
      setHeader() {},
    });
    let res = fakeRes();
    await api.knowledgeHandler({ ip: '203.0.113.9', headers: {} }, res);
    check('knowledge: wrong secret -> 401, nothing leaked',
      res.statusCode === 401 && !res.body.products);
    res = fakeRes();
    await api.knowledgeHandler(
      { ip: '203.0.113.9', headers: { 'x-chat-service-secret': SECRET } }, res);
    check('knowledge: live product/price/stock/free-delivery',
      res.body.ok === true && res.body.products[0].price === 1250
      && res.body.products[0].stock === 10
      && res.body.products[0].freeDelivery === true
      && res.body.products[0].url === '/product/7');
    check('knowledge: zone charge wins, COD + methods + phone',
      res.body.delivery.inside === 70 && res.body.delivery.outside === 120
      && res.body.payment.cod === true
      && res.body.payment.methods[0].name === 'bKash'
      && res.body.contact.phone === '01814697896'
      && res.body.returnPolicy.hours === 24);
  }

  // ---------- integration ----------
  const db = makeDb();
  const { server, makeClient } = await boot(db);
  const anon = makeClient();
  const owner = makeClient();
  const jsonH = { headers: { Accept: 'application/json' } };
  try {
    let r = await anon.postJson('/api/admin/chat-login',
      { email: 'owner@goince.example', passwordHash: bcrypt.hashSync('OwnerPass-123', 8) },
      { headers: { 'x-chat-service-secret': SECRET } });
    check('setup: owner agent created', r.status === 200, r.text.slice(0, 120));
    r = await owner.login('owner@goince.example', 'OwnerPass-123');
    check('setup: owner signs in', r.status === 302, String(r.status));

    // Price question -> bot answer, labelled, no ring, badge.
    const id1 = 'a'.repeat(32);
    r = await anon.postJson(`/api/conversations/${id1}/messages`,
      { message: 'BINBOND watch price?' });
    check('bot: price answered in send response',
      r.status === 201 && r.json.autoReply && r.json.autoReply.message
      && r.json.autoReply.message.sender === 'bot'
      && r.json.autoReply.message.message.includes('৳1,250')
      && r.json.autoReply.message.senderName === 'অটো রিপ্লাই',
      r.text.slice(0, 300));
    check('bot: customer message itself still returned',
      r.json.message.sender === 'customer');
    const conv1 = db.state.conversations.find((c) => c.chat_identifier === id1);
    check('bot: stored as sender=bot, handled, no human request',
      db.state.messages.some((m) => m.conversation_id === conv1.id && m.sender === 'bot')
      && Number(conv1.bot_handled) === 1 && !Number(conv1.human_requested));
    r = await owner.get('/admin/conversations.json?status=open&all=1');
    let row = (r.json.conversations || []).find((c) => c.id === conv1.id);
    check('console: bot chat in Active with auto state, no ring, not waiting count',
      row && row.bot_state === 'auto' && row.needs_human === false
      && r.json.unjoinedCount === 0
      && chatSounds.decideAlerts(r.json.conversations, {}).ring === false,
      JSON.stringify(row));
    r = await owner.get('/admin?status=open');
    const rowHtml = (r.text.match(new RegExp(
      '<li data-conversation-id="' + conv1.id + '"[\\s\\S]*?</li>')) || [''])[0];
    check('console: Auto reply badge on row, no amber waiting',
      rowHtml.includes('chat-pill-bot') && rowHtml.includes('>Auto reply</span>')
      && !rowHtml.includes('is-waiting')
      && !rowHtml.includes('Waiting — no agent yet'), rowHtml.slice(0, 300));
    r = await owner.get(`/admin/conversations/${conv1.id}`);
    check('console: thread labels bot bubble with bot name',
      r.text.includes('chat-bot-bubble') && r.text.includes('data-sender="bot"')
      && r.text.includes('অটো রিপ্লাই'));

    // Live price change is picked up (cache 1ms in test).
    watchPrice = 1100;
    r = await anon.postJson(`/api/conversations/${id1}/messages`,
      { message: 'BINBOND watch er dam koto ekhon?' });
    check('bot: updated price from live shop data',
      r.json.autoReply.message.message.includes('৳1,100'), r.text.slice(0, 200));
    watchPrice = 1250;

    // Unknown -> fallback + button; second unknown -> escalate+ring.
    const id2 = 'b'.repeat(32);
    r = await anon.postJson(`/api/conversations/${id2}/messages`,
      { message: 'asdf qwer zxcv' });
    check('fallback: owner message + human button flag',
      r.json.autoReply.message.message.includes('আমি এই প্রশ্নের উত্তর দিতে পারিনি')
      && r.json.autoReply.showHumanButton === true
      && r.json.autoReply.humanRequested === false, r.text.slice(0, 300));
    const conv2 = db.state.conversations.find((c) => c.chat_identifier === id2);
    r = await anon.get(`/api/conversations/${id2}/messages`);
    check('fallback: button state survives poll/reload',
      r.json.autoReply.showHumanButton === true
      && r.json.autoReply.humanLabel === 'মানব সাপোর্ট');
    r = await owner.get('/admin/conversations.json?status=open&all=1');
    check('fallback: still no ring before click/escalation',
      chatSounds.decideAlerts(
        r.json.conversations.filter((c) => c.id === conv2.id), {}).ring === false);
    r = await anon.postJson(`/api/conversations/${id2}/messages`,
      { message: 'zxcv asdf qwer' });
    check('escalate: second failure auto-escalates',
      r.json.autoReply.humanRequested === true, r.text.slice(0, 200));
    check('escalate: system line in thread + human flag',
      Number(conv2.human_requested) === 1
      && db.state.messages.some((m) => m.conversation_id === conv2.id
        && m.event_type === 'human-requested'));
    r = await owner.get('/admin/conversations.json?status=open&all=1');
    row = (r.json.conversations || []).find((c) => c.id === conv2.id);
    check('escalate: amber waiting state + ring on',
      row.bot_state === 'human' && row.needs_human === true
      && chatSounds.decideAlerts([row], {}).ring === true
      && r.json.unjoinedCount === 1);
    // Regression (live Boka Test): agent VIEWED/seen the thread
    // but never joined, chat escalated to human — a fresh
    // answerable question must still get a bot answer while the
    // human ring/waiting state stays until an agent joins.
    await owner.get(`/admin/conversations/${conv2.id}`);
    check('seen: viewing does not join', !conv2.joined_agent_key && !conv2.joined_by_name);
    r = await anon.postJson(`/api/conversations/${id2}/messages`,
      { message: 'delivery charge koto?' });
    check('seen+escalated, unjoined: bot answers delivery in Bangla',
      r.json.autoReply.message && r.json.autoReply.message.sender === 'bot'
      && r.json.autoReply.message.message.includes('ডেলিভারি চার্জ')
      && r.json.autoReply.humanRequested === true
      && Number(conv2.human_requested) === 1, r.text.slice(0, 300));
    r = await owner.get('/admin/conversations.json?status=open&all=1');
    row = (r.json.conversations || []).find((c) => c.id === conv2.id);
    check('seen+escalated: ring/waiting stays after bot answer',
      row.bot_state === 'human' && row.needs_human === true
      && chatSounds.decideAlerts([row], {}).ring === true);
    // Identical repeat inside the duplicate window is suppressed,
    // but the same question after the window is answered again.
    r = await anon.postJson(`/api/conversations/${id2}/messages`,
      { message: 'delivery charge koto?' });
    check('duplicate: identical repeat inside window suppressed',
      !r.json.autoReply.message, r.text.slice(0, 200));
    await sleep(400);
    r = await anon.postJson(`/api/conversations/${id2}/messages`,
      { message: 'delivery charge koto?' });
    check('duplicate: repeat after window answered again',
      r.json.autoReply.message
      && r.json.autoReply.message.message.includes('ডেলিভারি চার্জ'),
      r.text.slice(0, 300));
    // Unanswerable while human already requested: no fallback spam.
    const botCountBefore = db.state.messages
      .filter((m) => m.conversation_id === conv2.id && m.sender === 'bot').length;
    r = await anon.postJson(`/api/conversations/${id2}/messages`,
      { message: 'poiuy lkjhg mnbvc' });
    check('escalate: no second fallback while human requested',
      !r.json.autoReply.message
      && db.state.messages.filter((m) => m.conversation_id === conv2.id && m.sender === 'bot').length === botCountBefore);

    // Human Support button click -> waiting + ring + ack.
    const id3 = 'c'.repeat(32);
    await anon.postJson(`/api/conversations/${id3}/messages`,
      { message: 'qwer asdf zxcv' });
    const conv3 = db.state.conversations.find((c) => c.chat_identifier === id3);
    r = await anon.postJson(`/api/conversations/${id3}/human-support`, {});
    check('human button: click marks waiting + ack message',
      r.status === 200 && r.json.humanRequested === true
      && r.json.message && r.json.message.sender === 'bot'
      && Number(conv3.human_requested) === 1, r.text.slice(0, 300));
    check('human button: Customer requested human support system line',
      db.state.messages.some((m) => m.conversation_id === conv3.id
        && m.event_type === 'human-requested'
        && m.message === 'Customer requested human support'));
    r = await anon.postJson(`/api/conversations/${id3}/human-support`, {});
    check('human button: second tap idempotent (no duplicate line)',
      r.status === 200 && r.json.humanRequested === true
      && db.state.messages.filter((m) => m.conversation_id === conv3.id
        && m.event_type === 'human-requested').length === 1);
    r = await owner.get('/admin?status=open');
    check('human button: console row amber Waiting for human support',
      r.text.includes('is-waiting') && r.text.includes('Waiting for human support'));

    // Join stops the bot; agent reply is the only answer after.
    let { csrf } = await owner.csrf(`/admin/conversations/${conv1.id}`);
    r = await owner.postForm(`/admin/conversations/${conv1.id}/join`,
      { _csrf: csrf, takeover: '0' }, jsonH);
    check('join: agent joins bot chat any time', r.status === 200 && r.json.ok === true);
    const botBeforeJoin = db.state.messages
      .filter((m) => m.conversation_id === conv1.id && m.sender === 'bot').length;
    r = await anon.postJson(`/api/conversations/${id1}/messages`,
      { message: 'delivery charge koto?' });
    check('join: bot silent after agent joins',
      !r.json.autoReply.message
      && db.state.messages.filter((m) => m.conversation_id === conv1.id && m.sender === 'bot').length === botBeforeJoin);
    // Leave -> waiting + ring again, bot stays off.
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv1.id}`));
    r = await owner.postForm(`/admin/conversations/${conv1.id}/leave`, { _csrf: csrf }, jsonH);
    check('leave: back to waiting-for-human (ring)',
      r.status === 200 && Number(conv1.human_requested) === 1
      && r.json.unjoinedCount >= 1, r.text.slice(0, 200));

    // Order lookup through the bot.
    const id4 = 'd'.repeat(32);
    r = await anon.postJson(`/api/conversations/${id4}/messages`,
      { message: 'order 1234 01712345678' });
    check('bot: order status via shop API',
      r.json.autoReply.message.message.includes('পাঠানো হয়েছে'), r.text.slice(0, 300));
    r = await anon.postJson(`/api/conversations/${id4}/messages`,
      { message: 'order 9999 01712345678' });
    check('bot: wrong order -> could-not-find + button, no leak',
      r.json.autoReply.message.message.includes('কোনো অর্ডার পাইনি')
      && r.json.autoReply.showHumanButton === true);

    // Shop down -> fallback, never invented price.
    knowledgeDown = true;
    const id5 = 'e'.repeat(32);
    r = await anon.postJson(`/api/conversations/${id5}/messages`,
      { message: 'BINBOND watch price?' });
    check('shop down: fallback + button, no price invented',
      r.json.autoReply.message.message.includes('আমি এই প্রশ্নের উত্তর দিতে পারিনি')
      && !r.json.autoReply.message.message.includes('৳')
      && r.json.autoReply.showHumanButton === true, r.text.slice(0, 300));
    knowledgeDown = false;

    // Settings: section card + toggle off + labels.
    r = await owner.get('/admin/settings');
    check('settings: Auto reply card + section with separate options',
      r.text.includes('data-settings-nav="auto-reply"')
      && r.text.includes('data-settings-panel="auto-reply"')
      && r.text.includes('name="auto_reply_enabled"')
      && r.text.includes('name="auto_reply_name"')
      && r.text.includes('name="auto_reply_fallback"')
      && r.text.includes('name="auto_reply_human_label"'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    // Full form save with bot OFF + custom labels (other fields
    // keep their posted values; only auto-reply asserted here).
    const settingsPage = await owner.get('/admin/settings');
    const fields = { _csrf: csrf, auto_reply_present: '1', auto_reply_name: 'Shop Helper', auto_reply_fallback: 'Sorry, please contact human support.', auto_reply_human_label: 'Talk to a person' };
    // Re-post every existing input value so unrelated settings
    // are not blanked by this partial form.
    for (const m of settingsPage.text.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g)) {
      if (!(m[1] in fields) && m[1] !== '_csrf') fields[m[1]] = m[2];
    }
    for (const m of settingsPage.text.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([^<]*)<\/textarea>/g)) {
      if (!(m[1] in fields)) fields[m[1]] = m[2];
    }
    delete fields.auto_reply_enabled; // unchecked = off
    r = await owner.postForm('/admin/settings', fields);
    check('settings: save redirects', r.status === 302, String(r.status));
    r = await anon.get('/api/config');
    check('settings: bot off + custom labels in widget config',
      r.json.config.autoReply.enabled === false
      && r.json.config.autoReply.name === 'Shop Helper'
      && r.json.config.autoReply.humanLabel === 'Talk to a person',
      JSON.stringify(r.json.config.autoReply));
    const id6 = 'f'.repeat(32);
    r = await anon.postJson(`/api/conversations/${id6}/messages`,
      { message: 'BINBOND watch price?' });
    check('settings off: no bot answer, chat waits + rings (old rule)',
      !r.json.autoReply.message);
    const conv6 = db.state.conversations.find((c) => c.chat_identifier === id6);
    r = await owner.get('/admin/conversations.json?status=open&all=1');
    row = (r.json.conversations || []).find((c) => c.id === conv6.id);
    check('settings off: waiting state + ring',
      row.bot_state === 'waiting' && row.needs_human === true
      && chatSounds.decideAlerts([row], {}).ring === true);

    // Widget rendering (jsdom): bot bubble label + human button.
    const widgetJs = read('public/js/live-chat.js');
    const widgetHtml = read('views/partials/live-chat-widget.ejs');
    check('widget: bot bubble + human button code present',
      widgetJs.includes('glc-bot') && widgetJs.includes('glc-human-btn')
      && widgetJs.includes('/human-support')
      && read('public/css/style.css').includes('.glc-human-btn'));
    const dom = new JSDOM(
      '<!DOCTYPE html><html><body>' + widgetHtml
        .replace(/<%[\s\S]*?%>/g, '') + '</body></html>',
      { url: 'https://goince.com/', runScripts: 'outside-only', pretendToBeVisual: true });
    dom.window.localStorage.setItem('goince_chat_id', 'a'.repeat(32));
    let humanPosts = 0;
    dom.window.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/human-support')) {
        humanPosts += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true, humanRequested: true, message: { id: 99, sender: 'bot', senderName: 'Auto reply', message: 'Okay, connecting you.', created_at: new Date().toISOString() }, autoReply: { humanRequested: true, showHumanButton: false } }) };
      }
      if (u.includes('/api/config') || u.includes('/api/conversations')) {
        return { ok: true, status: 200, json: async () => ({ config: { autoReply: { enabled: true, name: 'Auto reply', humanLabel: 'Human Support' } }, messages: [], status: 'open' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    dom.window.eval(widgetJs);
    await sleep(80);
    check('widget: jsdom loads without error', !!dom.window.GoinceLiveChat
      || !!dom.window.document.getElementById('goince-live-chat'));
    dom.window.close();
  } finally {
    server.close();
  }

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
