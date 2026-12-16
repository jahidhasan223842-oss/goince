// Transfer + panel close + Bangla auto replies
// (feat/chat-transfer-panel-close).
//
// Owner screenshot options in the thread view: Transfer button
// (picker online-first, confirm, assignee changes, system line,
// ring flag for the receiving agent), ✕ in the thread header
// (close panel back to inbox, chat stays open for the customer),
// ✕ on the Visitor Info panel (hide it, Details reopens,
// preference remembered). Plus: every auto-reply message is
// Bangla script by default; owner-customised labels stay.
//
// Run:  node scripts/test-chat-transfer-panel-close.js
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
const SECRET = 'test-chat-transfer-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-transfer-uploads');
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
const shopDb = { query: async () => { throw new Error('no shop db in transfer test'); } };
shopDb.execute = shopDb.query;

async function boot(db) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'transfer-test-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example',
    knowledgeCacheMs: 1,
    shopFetch: async () => { throw new Error('shop down in transfer test'); },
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

const engine = require('../chat-service/lib/chat-auto-reply');
const chatConfig = require('../chat-service/lib/chat-config');
const chatSounds = require('../chat-service/lib/chat-sounds');
const chatSchema = require('../chat-service/lib/schema');

(async () => {
  const jsonH = { headers: { Accept: 'application/json' } };

  // ---------- unit: Bangla auto replies by default ----------
  const cfg = chatConfig.sanitizeConfig({});
  check('bangla: default bot name/fallback/button are Bangla',
    cfg.autoReplyName === 'অটো রিপ্লাই'
    && cfg.autoReplyHumanLabel === 'মানব সাপোর্ট'
    && /[\u0980-\u09FF]/.test(cfg.autoReplyFallback)
    && !/could not answer/i.test(cfg.autoReplyFallback));
  const migrated = chatConfig.sanitizeConfig({
    autoReplyName: 'Auto reply',
    autoReplyFallback: 'I could not answer that. Please contact human support.',
    autoReplyHumanLabel: 'Human Support',
  });
  check('bangla: untouched old English defaults move to Bangla',
    migrated.autoReplyName === 'অটো রিপ্লাই'
    && migrated.autoReplyHumanLabel === 'মানব সাপোর্ট'
    && /[\u0980-\u09FF]/.test(migrated.autoReplyFallback));
  const custom = chatConfig.sanitizeConfig({
    autoReplyName: 'Shop Helper',
    autoReplyFallback: 'Sorry, please contact human support.',
    autoReplyHumanLabel: 'Talk to a person',
  });
  check('bangla: owner-customised labels stay exactly as entered',
    custom.autoReplyName === 'Shop Helper'
    && custom.autoReplyFallback === 'Sorry, please contact human support.'
    && custom.autoReplyHumanLabel === 'Talk to a person');

  const knowledge = engine.cleanKnowledge({
    ok: true, shopName: 'Goince',
    products: [
      { id: 7, name: 'BINBOND Watch', price: 1250, compareAtPrice: 1800, stock: 10, freeDelivery: true, url: '/product/7' },
      { id: 8, name: 'Electric Vegetable Chopper', price: 999, stock: 0, freeDelivery: false, url: '/product/8' },
    ],
    delivery: { inside: 60, outside: 120, daysText: 'Inside Dhaka 1–2 days, Outside Dhaka 3–5 days', insideMin: 1, insideMax: 2, outsideMin: 3, outsideMax: 5 },
    payment: { cod: true, methods: [{ name: 'bKash', number: '01814697896' }] },
    contact: { phone: '01814697896' },
    returnPolicy: { hours: 24, text: 'English return text from the shop.' },
  });
  const ask = (text) => engine.answerQuestion({
    text, knowledge, cfg, faqs: [], shopBaseUrl: 'https://goince.com',
  });
  const bnAnswers = [
    ask('BINBOND watch price?'), ask('chopper stock ache?'),
    ask('delivery charge koto?'), ask('cash on delivery ache?'),
    ask('return policy ki?'), ask('phone number?'),
    ask('kokhon khola?'), ask('hello'), ask('thanks'), ask('bye'),
    ask('human agent chai'), ask('amar order kothay'),
    ask('xyzabc dam koto'), ask('ki ki product ache'),
    ask('upay ache?'), ask('website link?'),
  ];
  check('bangla: every engine answer is Bangla script (EN/Banglish input too)',
    bnAnswers.every((a) => !a.text || /[\u0980-\u09FF]/.test(a.text)),
    bnAnswers.map((a) => a.intent + ': ' + a.text).join(' | '));
  check('bangla: product name/price/link unchanged inside Bangla answer',
    ask('BINBOND watch price?').text.includes('BINBOND Watch')
    && ask('BINBOND watch price?').text.includes('৳1,250')
    && ask('BINBOND watch price?').text.includes('https://goince.com/product/7'));
  check('bangla: no English delivery daysText pasted into answer',
    !ask('delivery charge koto?').text.includes('Inside Dhaka')
    && ask('delivery charge koto?').text.includes('ঢাকার ভিতরে 1–2 দিন'));
  check('bangla: order status text Bangla around live data',
    engine.orderStatusText({ id: 1234, status: 'Shipped', estimate: 'Estimated delivery: 1–2 days (inside Dhaka)' })
      .includes('পাঠানো হয়েছে')
    && engine.orderStatusText({ id: 5, status: 'Delivered', estimate: 'Delivered — thank you for shopping with Goince!' })
      .includes('ডেলিভারি সম্পন্ন'));

  // ---------- unit: transfer ring decision ----------
  const tRow = {
    id: 9, status: 'open', joined_agent_key: 'agent:2', joined_by_name: 'Rahim',
    transfer_pending_agent_key: 'agent:2', last_customer_message_id: 5,
  };
  check('ring: transferred-to-me chat rings for me only',
    chatSounds.decideAlerts([tRow], {}, 'agent:2').ring === true
    && chatSounds.decideAlerts([tRow], {}, 'agent:2').transferFor.includes(9)
    && chatSounds.decideAlerts([tRow], {}, 'agent:3').ring === false
    && chatSounds.decideAlerts([tRow], {}).ring === false);
  check('ring: stale transfer flag (no longer joined by me) never rings',
    chatSounds.decideAlerts([{ ...tRow, joined_agent_key: 'agent:3' }], {}, 'agent:2').ring === false
    && chatSounds.decideAlerts([{ ...tRow, status: 'closed' }], {}, 'agent:2').ring === false);

  // ---------- unit: migration probe + plain ADD COLUMN ----------
  {
    const ran = [];
    const stubDb = {
      query: async (sql) => {
        ran.push(String(sql).replace(/\s+/g, ' '));
        if (String(sql).includes('INFORMATION_SCHEMA')) return [[]];
        return [{ affectedRows: 1 }];
      },
    };
    await chatSchema.ensureChatSchema(stubDb);
    check('migration: transfer_pending columns added plain after probe',
      ran.includes('ALTER TABLE chat_conversations ADD COLUMN transfer_pending_agent_key VARCHAR(190) NULL DEFAULT NULL')
      && ran.includes('ALTER TABLE chat_conversations ADD COLUMN transfer_pending_at DATETIME NULL DEFAULT NULL'));
  }

  // ---------- integration ----------
  const db = makeDb();
  const { server, makeClient } = await boot(db);
  const anon = makeClient();
  const owner = makeClient();
  const rahim = makeClient();
  const karim = makeClient();
  try {
    let r = await anon.postJson('/api/admin/chat-login',
      { email: 'owner@goince.example', passwordHash: bcrypt.hashSync('OwnerPass-123', 8) },
      { headers: { 'x-chat-service-secret': SECRET } });
    check('setup: owner agent created', r.status === 200, r.text.slice(0, 120));
    r = await owner.login('owner@goince.example', 'OwnerPass-123');
    check('setup: owner signs in', r.status === 302, String(r.status));
    // Owner adds two agents via Settings > Agents endpoint.
    let { csrf } = await owner.csrf('/admin/settings');
    r = await owner.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Rahim', email: 'rahim@goince.example', password: 'RahimPass-123' }, jsonH);
    check('setup: agent Rahim created', r.status === 200 || r.status === 302, String(r.status) + r.text.slice(0, 120));
    ({ csrf } = await owner.csrf('/admin/settings'));
    r = await owner.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Karim', email: 'karim@goince.example', password: 'KarimPass-123' }, jsonH);
    check('setup: agent Karim created', r.status === 200 || r.status === 302, String(r.status));
    const rahimRow = db.state.agents.find((a) => a.email === 'rahim@goince.example');
    const karimRow = db.state.agents.find((a) => a.email === 'karim@goince.example');
    const ownerRow = db.state.agents.find((a) => a.email === 'owner@goince.example');
    check('setup: agent rows present', !!(rahimRow && karimRow && ownerRow),
      JSON.stringify(db.state.agents.map((a) => a.email)));
    r = await rahim.login('rahim@goince.example', 'RahimPass-123');
    check('setup: Rahim signs in', r.status === 302, String(r.status));
    r = await karim.login('karim@goince.example', 'KarimPass-123');
    check('setup: Karim signs in', r.status === 302, String(r.status));
    // Browsers load the inbox right after login; that heartbeat is
    // what marks an agent online for the picker.
    await rahim.get('/admin');
    await karim.get('/admin');

    // Customer starts a chat; owner joins it.
    const id1 = 'a'.repeat(32);
    r = await anon.postJson(`/api/conversations/${id1}/messages`,
      { message: 'BINBOND watch price?' });
    check('bot: English question answered in Bangla with Bangla bot name',
      r.status === 201 && r.json.autoReply && r.json.autoReply.message
      && /[\u0980-\u09FF]/.test(r.json.autoReply.message.message)
      && r.json.autoReply.message.senderName === 'অটো রিপ্লাই'
      && r.json.autoReply.humanLabel === 'মানব সাপোর্ট',
      r.text.slice(0, 300));
    const conv = db.state.conversations.find((c) => c.chat_identifier === id1);
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv.id}`));
    r = await owner.postForm(`/admin/conversations/${conv.id}/join`,
      { _csrf: csrf, takeover: '0' }, jsonH);
    check('setup: owner joins chat', r.status === 200 && r.json.ok === true, r.text.slice(0, 200));

    // Thread header controls render for the joined owner.
    r = await owner.get(`/admin/conversations/${conv.id}`);
    check('ui: Transfer button + close-panel X + info X + picker render',
      r.text.includes('id="chat-transfer-btn"')
      && r.text.includes('<span class="chat-btn-label">Transfer</span></button>')
      && r.text.includes('id="chat-panel-close"')
      && r.text.includes('title="Close panel"')
      && r.text.includes('href="/admin?status=open"')
      && r.text.includes('id="chat-context-close"')
      && r.text.includes('title="Hide visitor info"')
      && r.text.includes('id="chat-details-btn"')
      && r.text.includes('id="chat-transfer-overlay"')
      && r.text.includes('id="chat-transfer-list"')
      && r.text.includes('Confirm transfer'));
    check('ui: panel-close X is not the Close chat button',
      r.text.includes('id="chat-status-btn"') && r.text.includes('>Close chat</button>'));
    // Picker data embedded: Rahim + Karim present, online first
    // (both signed in = online presence), owner marked joined.
    const pickerMatch = r.text.match(/var transferAgents = (\[[\s\S]*?\]);/);
    const picker = pickerMatch ? JSON.parse(pickerMatch[1]) : [];
    check('ui: picker lists agents with presence, joined agent flagged',
      picker.some((a) => a.name === 'Rahim' && a.status === 'online')
      && picker.some((a) => a.name === 'Karim')
      && picker.some((a) => a.isJoined && a.isYou),
      JSON.stringify(picker));

    // Permission: Karim (not joined, not owner) cannot transfer.
    ({ csrf } = await karim.csrf(`/admin/conversations/${conv.id}`));
    r = await karim.postForm(`/admin/conversations/${conv.id}/transfer`,
      { _csrf: csrf, agent_id: String(karimRow.id) }, jsonH);
    check('permission: non-joined non-owner transfer refused 403',
      r.status === 403 && r.json.ok === false, String(r.status) + r.text.slice(0, 200));
    check('permission: refused transfer changed nothing',
      conv.joined_agent_key === 'agent:' + ownerRow.id && !conv.transfer_pending_agent_key);

    // Validation: unknown / already-joined target refused.
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv.id}`));
    r = await owner.postForm(`/admin/conversations/${conv.id}/transfer`,
      { _csrf: csrf, agent_id: '9999' }, jsonH);
    check('validation: unknown agent 404', r.status === 404 && r.json.ok === false);
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv.id}`));
    r = await owner.postForm(`/admin/conversations/${conv.id}/transfer`,
      { _csrf: csrf, agent_id: String(ownerRow.id) }, jsonH);
    check('validation: transfer to already-joined agent 409',
      r.status === 409 && /already joined/.test(r.json.error || ''));

    // Owner transfers to Rahim.
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv.id}`));
    r = await owner.postForm(`/admin/conversations/${conv.id}/transfer`,
      { _csrf: csrf, agent_id: String(rahimRow.id) }, jsonH);
    check('transfer: owner -> Rahim ok, joinedBy is Rahim, ring flag set',
      r.status === 200 && r.json.ok === true
      && r.json.joinedBy && r.json.joinedBy.key === 'agent:' + rahimRow.id
      && r.json.transferPending === true
      && conv.joined_agent_key === 'agent:' + rahimRow.id
      && conv.joined_by_name === 'Rahim'
      && conv.transfer_pending_agent_key === 'agent:' + rahimRow.id
      && !!conv.transfer_pending_at,
      r.text.slice(0, 300));
    check('transfer: system line "Transferred to Rahim" in thread',
      db.state.messages.some((m) => m.conversation_id === conv.id
        && m.event_type === 'transfer'
        && m.message.startsWith('Transferred to Rahim')));
    // Customer sees the agent-change notice in the widget poll.
    r = await anon.get(`/api/conversations/${id1}/messages`);
    check('transfer: customer poll shows agent-change notice',
      (r.json.messages || []).some((m) => m.sender === 'system'
        && m.message.startsWith('Transferred to Rahim')),
      JSON.stringify((r.json.messages || []).map((m) => m.message)));

    // Ring decision over the live list payload: rings for Rahim only.
    r = await rahim.get('/admin/conversations.json?status=all&all=1');
    const rowForRahim = (r.json.conversations || []).find((c) => c.id === conv.id);
    check('ring: list payload carries flag; decision rings for Rahim, not Karim',
      rowForRahim && rowForRahim.transfer_pending_agent_key === 'agent:' + rahimRow.id
      && chatSounds.decideAlerts(r.json.conversations, {}, r.json.currentAgent.key).ring === true
      && chatSounds.decideAlerts(r.json.conversations, {}, 'agent:' + karimRow.id).ring === false
      && chatSounds.decideAlerts(r.json.conversations, {}, 'agent:' + ownerRow.id).ring === false);

    // Previous agent (owner) is no longer joined: composer locked
    // state in poll, but owner may still transfer (owner rule).
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('transfer: previous agent sees Rahim as joined',
      r.json.joined && r.json.joined.key === 'agent:' + rahimRow.id);

    // Rahim opens the thread: ring flag acked + notice shown.
    r = await rahim.get(`/admin/conversations/${conv.id}`);
    check('ack: opening thread clears ring flag + shows transferred notice',
      !conv.transfer_pending_agent_key
      && r.text.includes('This chat was transferred to you'));
    // Rahim (joined) can reply; owner reply is join-gated now.
    ({ csrf } = await rahim.csrf(`/admin/conversations/${conv.id}`));
    r = await rahim.postForm(`/admin/conversations/${conv.id}/reply`,
      { _csrf: csrf, message: 'Assalamu alaikum, Rahim here.' }, jsonH);
    check('transfer: receiving agent can reply at once',
      r.status === 200 && r.json.ok === true, r.text.slice(0, 200));
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv.id}`));
    r = await owner.postForm(`/admin/conversations/${conv.id}/reply`,
      { _csrf: csrf, message: 'Owner butting in' }, jsonH);
    check('transfer: previous agent reply join-gated 409',
      r.status === 409 && r.json.ok === false, String(r.status));

    // Joined agent transfers onward to Karim.
    ({ csrf } = await rahim.csrf(`/admin/conversations/${conv.id}`));
    r = await rahim.postForm(`/admin/conversations/${conv.id}/transfer`,
      { _csrf: csrf, agent_id: String(karimRow.id) }, jsonH);
    check('transfer: joined agent -> Karim ok + flag for Karim',
      r.status === 200 && r.json.ok === true
      && conv.joined_agent_key === 'agent:' + karimRow.id
      && conv.transfer_pending_agent_key === 'agent:' + karimRow.id);
    // Karim already watching via messages poll: ack + flag once.
    r = await karim.get(`/admin/conversations/${conv.id}/messages`);
    check('ack: messages poll flags transferPendingForMe once and clears',
      r.json.transferPendingForMe === true && !conv.transfer_pending_agent_key);
    r = await karim.get(`/admin/conversations/${conv.id}/messages`);
    check('ack: second poll no longer flags it',
      r.json.transferPendingForMe === false);

    // Owner transfers an UNJOINED chat (assign) and to self.
    const id2 = 'b'.repeat(32);
    await anon.postJson(`/api/conversations/${id2}/messages`, { message: 'hello' });
    const conv2 = db.state.conversations.find((c) => c.chat_identifier === id2);
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv2.id}`));
    r = await owner.postForm(`/admin/conversations/${conv2.id}/transfer`,
      { _csrf: csrf, agent_id: String(ownerRow.id) }, jsonH);
    check('transfer: owner assigns unjoined chat to self, no ring flag',
      r.status === 200 && r.json.ok === true && r.json.transferPending === false
      && conv2.joined_agent_key === 'agent:' + ownerRow.id
      && !conv2.transfer_pending_agent_key);
    // Non-owner non-joined cannot transfer the unjoined-then-owned chat.
    ({ csrf } = await karim.csrf(`/admin/conversations/${conv2.id}`));
    r = await karim.postForm(`/admin/conversations/${conv2.id}/transfer`,
      { _csrf: csrf, agent_id: String(karimRow.id) }, jsonH);
    check('permission: agent cannot steal owner-joined chat via transfer',
      r.status === 403 && conv2.joined_agent_key === 'agent:' + ownerRow.id);

    // Closed chat cannot be transferred.
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv2.id}`));
    r = await owner.postForm(`/admin/conversations/${conv2.id}/status`,
      { _csrf: csrf, status: 'closed' }, jsonH);
    check('setup: owner closes chat', r.status === 200 && r.json.ok === true);
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv2.id}`));
    r = await owner.postForm(`/admin/conversations/${conv2.id}/transfer`,
      { _csrf: csrf, agent_id: String(rahimRow.id) }, jsonH);
    check('transfer: closed chat refused 409',
      r.status === 409 && r.json.closed === true);
    r = await owner.get(`/admin/conversations/${conv2.id}`);
    check('ui: closed thread hides Transfer, close-panel X points to History',
      /id="chat-transfer-btn"[^>]*hidden/.test(r.text)
      && r.text.includes('href="/admin?status=closed"'));

    // Disabled agent cannot receive.
    const id3 = 'c'.repeat(32);
    await anon.postJson(`/api/conversations/${id3}/messages`, { message: 'hello' });
    const conv3 = db.state.conversations.find((c) => c.chat_identifier === id3);
    ({ csrf } = await owner.csrf('/admin/settings'));
    r = await owner.postForm(`/admin/settings/agents/${karimRow.id}/active`,
      { _csrf: csrf, active: '0' }, jsonH);
    check('setup: Karim disabled', r.status === 200 || r.status === 302, String(r.status));
    ({ csrf } = await owner.csrf(`/admin/conversations/${conv3.id}`));
    r = await owner.postForm(`/admin/conversations/${conv3.id}/transfer`,
      { _csrf: csrf, agent_id: String(karimRow.id) }, jsonH);
    check('validation: disabled agent cannot receive 409',
      r.status === 409 && /disabled/.test(r.json.error || ''));
    r = await owner.get(`/admin/conversations/${conv3.id}/messages`);
    check('ui: picker data excludes disabled agent, online first',
      Array.isArray(r.json.transferAgents)
      && !r.json.transferAgents.some((a) => a.id === karimRow.id)
      && r.json.transferAgents[0].status === 'online',
      JSON.stringify(r.json.transferAgents));

    // Regression (owner screenshot): Active must NEVER contain a
    // closed chat. conv2 is closed; conv + conv3 are open.
    const sideListOf = (html) => (html.match(
      /<ul class="chat-conv-list" id="chat-side-list">([\s\S]*?)<\/ul>/) || [''])[1];
    r = await owner.get('/admin?status=open');
    check('active: inbox Active list has no closed row',
      !r.text.includes('data-conversation-id="' + conv2.id + '"')
      && r.text.includes('data-conversation-id="' + conv.id + '"'));
    r = await owner.get('/admin?status=closed');
    check('history: inbox History list has closed only, no open rows',
      r.text.includes('data-conversation-id="' + conv2.id + '"')
      && !r.text.includes('data-conversation-id="' + conv.id + '"')
      && !r.text.includes('data-conversation-id="' + conv3.id + '"'));
    r = await owner.get('/admin/conversations.json?status=open&all=1');
    check('active: poll payload open-only + counts agree',
      r.json.conversations.every((c) => c.status !== 'closed' && c.status !== 'resolved')
      && !r.json.conversations.some((c) => c.id === conv2.id)
      && r.json.openCount === r.json.conversations.length
      && r.json.closedCount === 1,
      JSON.stringify({ open: r.json.openCount, closed: r.json.closedCount,
        ids: r.json.conversations.map((c) => c.id) }));
    r = await owner.get('/admin/conversations.json?status=closed&all=1');
    check('history: poll payload closed-only',
      r.json.conversations.length === 1
      && r.json.conversations[0].id === conv2.id);
    // The exact screenshot path: closed thread open, Active tab
    // selected in its sidebar — closed row must stay out.
    r = await owner.get(`/admin/conversations/${conv2.id}?status=open`);
    check('active: closed thread under Active tab keeps closed row out of sidebar',
      !sideListOf(r.text).includes('data-conversation-id="' + conv2.id + '"')
      && sideListOf(r.text).includes('data-conversation-id="' + conv.id + '"'),
      sideListOf(r.text).slice(0, 300));
    r = await owner.get(`/admin/conversations/${conv2.id}?status=closed`);
    check('history: closed thread under History tab shows its row highlighted',
      sideListOf(r.text).includes('data-conversation-id="' + conv2.id + '"')
      && !sideListOf(r.text).includes('data-conversation-id="' + conv.id + '"'));
    r = await owner.get(`/admin/conversations/${conv.id}?status=closed`);
    check('history: open thread under History tab keeps open row out of sidebar',
      !sideListOf(r.text).includes('data-conversation-id="' + conv.id + '"')
      && sideListOf(r.text).includes('data-conversation-id="' + conv2.id + '"'));
    check('active: client poll merges guard closed rows out (both lists)',
      read('chat-service/views/conversation.ejs').includes('rowBelongs')
      && read('chat-service/views/conversations.ejs').includes('wantStatus'));

    // Settings help note about Bangla auto replies.
    r = await owner.get('/admin/settings');
    check('settings: Bangla auto-reply help note + Bangla defaults shown',
      r.text.includes('Auto replies are in Bangla by default')
      && r.text.includes('অটো রিপ্লাই') && r.text.includes('মানব সাপোর্ট'));
  } finally {
    server.close();
  }

  // ---------- jsdom: panel close / info toggle behaviour ----------
  {
    const threadHtml = read('chat-service/views/conversation.ejs');
    const headHtml = read('chat-service/views/partials/head.ejs');
    check('ui: CSS hides context column + remembers via class (wide screens)',
      headHtml.includes('.chat-inbox.is-context-hidden')
      && headHtml.includes('grid-template-columns: 348px minmax(0, 1fr)')
      && threadHtml.includes("localStorage.setItem(CONTEXT_KEY")
      && threadHtml.includes('chat-transfer-overlay'));
    const dom = new JSDOM(
      '<!DOCTYPE html><html><body>'
      + '<div class="chat-inbox"><section class="chat-thread">'
      + '<button type="button" id="chat-details-btn" aria-expanded="true">Details</button>'
      + '<a id="chat-panel-close" href="/admin?status=open" title="Close panel">&times;</a>'
      + '</section><aside class="chat-context" id="chat-context">'
      + '<button type="button" id="chat-context-close" title="Hide visitor info">&times;</button>'
      + '</aside></div></body></html>',
      { url: 'https://expert.goince.com/admin/conversations/1', runScripts: 'outside-only', pretendToBeVisual: true });
    Object.defineProperty(dom.window, 'innerWidth', { value: 1400, configurable: true });
    // Run the exact toggle logic shape from the thread script.
    const toggleJs = threadHtml.match(/\/\/ Visitor info panel:[\s\S]*?\n    \}\n    \/\/ Transfer picker/);
    check('ui: info-toggle script present in thread', !!toggleJs);
    if (toggleJs) {
      dom.window.eval(toggleJs[0].replace(/\n    \/\/ Transfer picker$/, ''));
      const inbox = dom.window.document.querySelector('.chat-inbox');
      const details = dom.window.document.getElementById('chat-details-btn');
      check('ui: info panel visible by default on wide screen',
        !inbox.classList.contains('is-context-hidden')
        && details.getAttribute('aria-expanded') === 'true');
      dom.window.document.getElementById('chat-context-close').click();
      check('ui: context X hides panel + remembers preference',
        inbox.classList.contains('is-context-hidden')
        && dom.window.localStorage.getItem('glc-context-hidden') === '1'
        && details.getAttribute('aria-expanded') === 'false');
      details.click();
      check('ui: Details reopens panel + updates preference',
        !inbox.classList.contains('is-context-hidden')
        && dom.window.localStorage.getItem('glc-context-hidden') === '0'
        && details.getAttribute('aria-expanded') === 'true');
    }
    dom.window.close();
  }

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
