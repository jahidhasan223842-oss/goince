// Chat full setup Phase 2 (feat/chat-full-setup-phase-2).
//
// Boots the real chat service on a stubbed in-memory DB and checks:
// uploads both ways (magic-byte sniffing, size cap, blocked visitor,
// CSRF on the admin route, unguessable stored names, file serving),
// customer context (UA device/browser, shop-signed token for
// country + signed-in customer + recent orders, forged token
// ignored), CSAT once-after-resolve, stats (per-day, first-response
// median/average, resolved, CSAT %), proactive + FAQ config, FAQ
// CRUD/reorder, order-status lookup (exact match card + system
// note, generic failure, rate limit), the shop-side signed-context
// and order-status handlers, and widget behaviour in jsdom
// (proactive bubble + dismiss memory, FAQ answer in-thread).
//
// Run:  node scripts/test-chat-full-phase2.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const SECRET = 'phase2-test-secret';
const OWNER = 'owner@goince.example';
const OWNER_PW = 'owner-password-1';
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glc-uploads-'));

// ---------- unit: chat-phase2 helpers ----------
const p2 = require('../chat-service/lib/chat-phase2');
const shopApi = require('../lib/chat-shop-api');

const uaMobile = p2.parseUserAgent('Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36');
check('ua: Android Chrome mobile parsed', uaMobile.device === 'Mobile · Android' && uaMobile.browser === 'Chrome 126', JSON.stringify(uaMobile));
const uaDesktop = p2.parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0');
check('ua: Windows Edge desktop parsed', uaDesktop.device === 'Desktop · Windows' && uaDesktop.browser === 'Edge 126', JSON.stringify(uaDesktop));
check('ua: junk stays honestly unknown', p2.parseUserAgent('curl/8.0').device === null && p2.parseUserAgent('').browser === null);

const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const pdfBytes = Buffer.from('%PDF-1.7\n%fake-pdf-body\n');
check('sniff: png/pdf by magic bytes, script rejected',
  p2.sniffFileType(pngBytes).ext === 'png'
  && p2.sniffFileType(pdfBytes).mime === 'application/pdf'
  && p2.sniffFileType(Buffer.from('#!/bin/sh\necho hi')) === null
  && p2.sniffFileType(Buffer.from('<?php echo 1;')) === null);
check('stored names: unguessable shape only',
  p2.STORED_NAME_RE.test(p2.newStoredName('png'))
  && !p2.STORED_NAME_RE.test('../../etc/passwd')
  && !p2.STORED_NAME_RE.test('a'.repeat(32) + '.php'));

// Signed context token round-trip (shop signs, chat verifies)
const token = shopApi.signContextToken(
  { userId: 9, customerName: 'Rahim Uddin', country: 'Bangladesh', city: 'Dhaka', orders: [{ id: 101, date: '2026-12-01', total: 999, status: 'Shipped' }] },
  SECRET);
const verified = p2.verifyContextToken(token, SECRET);
check('token: shop-signed context verifies in chat service',
  verified && verified.userId === 9 && verified.orders[0].id === 101);
check('token: forged/expired/wrong-secret rejected',
  p2.verifyContextToken(token.slice(0, -2) + 'ff', SECRET) === null
  && p2.verifyContextToken(token, 'other-secret') === null
  && p2.verifyContextToken(shopApi.signContextToken({ userId: 1 }, SECRET, Date.now() - 60 * 60 * 1000), SECRET) === null);

// Stats math (fixed "now": 2026-12-12 12:00 Dhaka = 06:00 UTC)
const statsNow = new Date('2026-12-12T06:00:00Z');
const stats = p2.computeStats(
  [
    { id: 1, created_at: '2026-12-12T02:00:00Z', status: 'resolved', csat_rating: 1 },
    { id: 2, created_at: '2026-12-11T02:00:00Z', status: 'resolved', csat_rating: -1 },
    { id: 3, created_at: '2026-12-11T03:00:00Z', status: 'open', csat_rating: null },
    { id: 4, created_at: '2026-11-01T03:00:00Z', status: 'resolved', csat_rating: 1 },
  ],
  [
    { conversation_id: 1, sender: 'customer', created_at: '2026-12-12T02:00:00Z' },
    { conversation_id: 1, sender: 'admin', created_at: '2026-12-12T02:02:00Z' },
    { conversation_id: 2, sender: 'customer', created_at: '2026-12-11T02:00:00Z' },
    { conversation_id: 2, sender: 'admin', created_at: '2026-12-11T02:10:00Z' },
    { conversation_id: 3, sender: 'customer', created_at: '2026-12-11T03:00:00Z' },
  ],
  14, statsNow);
check('stats: per-day Dhaka counts, resolved, CSAT %',
  stats.perDay.length === 14
  && stats.perDay[13].date === '2026-12-12' && stats.perDay[13].count === 1
  && stats.perDay[12].count === 2
  && stats.totalChats === 3 && stats.resolvedCount === 2
  && stats.csatPercent === 50,
  JSON.stringify(stats));
check('stats: first-response median/average (120s + 600s)',
  stats.firstResponseMedianSeconds === 360 && stats.firstResponseAverageSeconds === 360
  && p2.formatDuration(360) === '6 min' && p2.formatDuration(null) === 'Not available yet');

// ---------- shop-side handlers (stub DB) ----------
async function shopHandlerTests() {
  const orders = [
    { id: 101, user_id: 9, phone: '01814697896', status: 'Shipped', delivery_zone: 'outside_dhaka', total_amount: 999, created_at: new Date('2026-12-01T00:00:00Z') },
    { id: 102, user_id: 9, phone: '01814697896', status: 'Delivered', delivery_zone: 'inside_dhaka', total_amount: 450, created_at: new Date('2026-11-20T00:00:00Z') },
  ];
  const db = {
    query: async (sql, params) => {
      const s = String(sql).replace(/\s+/g, ' ');
      if (s.includes('FROM orders WHERE user_id = ?')) return [orders.filter((o) => o.user_id === params[0])];
      if (s.includes('FROM users WHERE id = ?')) return [[{ name: 'Rahim Uddin' }]];
      if (s.includes('FROM orders WHERE id = ?')) return [orders.filter((o) => o.id === Number(params[0]))];
      if (s.includes('FROM settings WHERE setting_key IN')) {
        return [[
          { setting_key: 'product_delivery_inside_min', setting_value: '1' },
          { setting_key: 'product_delivery_inside_max', setting_value: '3' },
          { setting_key: 'product_delivery_outside_min', setting_value: '3' },
          { setting_key: 'product_delivery_outside_max', setting_value: '6' },
        ]];
      }
      throw new Error('shop stub: unhandled ' + s);
    },
  };
  const api = shopApi.createChatShopApi(db, {
    secret: SECRET,
    geoLookup: () => ({ countryCode: 'BD', countryName: 'Bangladesh', city: 'Dhaka' }),
  });
  function fakeRes() {
    return {
      statusCode: 200, body: null, headers: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.headers[k] = v; },
      json(b) { this.body = b; return this; },
    };
  }
  // Signed-in context token carries own orders + country
  let res = fakeRes();
  await api.contextHandler({ ip: '203.0.113.9', session: { userId: 9, userName: 'Rahim Uddin' } }, res);
  const payload = p2.verifyContextToken(res.body.token, SECRET);
  check('shop context: signed-in token has country + own recent orders',
    payload && payload.country === 'Bangladesh' && payload.orders.length === 2
    && payload.orders[0].status === 'Shipped', JSON.stringify(payload));
  // Guest token: no user, no orders
  res = fakeRes();
  await api.contextHandler({ ip: '203.0.113.9', session: {} }, res);
  const guest = p2.verifyContextToken(res.body.token, SECRET);
  check('shop context: guest token has no customer/orders',
    guest && !guest.userId && guest.orders.length === 0 && guest.country === 'Bangladesh');
  // Order status: secret guard
  res = fakeRes();
  await api.orderStatusHandler({ ip: '198.51.100.1', headers: {}, body: { orderNumber: '101', phone: '01814697896' } }, res);
  check('shop order-status: refused without secret', res.statusCode === 401);
  // Exact match (phone in +880 form also matches)
  res = fakeRes();
  await api.orderStatusHandler({
    ip: '198.51.100.1', headers: { 'x-chat-service-secret': SECRET },
    body: { orderNumber: '#101', phone: '+8801814697896' },
  }, res);
  check('shop order-status: exact match returns status + real estimate',
    res.body.found === true && res.body.order.status === 'Shipped'
    && /3–6 days/.test(res.body.order.estimate), JSON.stringify(res.body));
  // Wrong phone and missing order: identical generic answer
  const wrongPhone = fakeRes();
  await api.orderStatusHandler({
    ip: '198.51.100.1', headers: { 'x-chat-service-secret': SECRET },
    body: { orderNumber: '101', phone: '01700000000' },
  }, wrongPhone);
  const missing = fakeRes();
  await api.orderStatusHandler({
    ip: '198.51.100.1', headers: { 'x-chat-service-secret': SECRET },
    body: { orderNumber: '999999', phone: '01814697896' },
  }, missing);
  check('shop order-status: wrong phone == missing order (no enumeration)',
    JSON.stringify(wrongPhone.body) === JSON.stringify(missing.body)
    && wrongPhone.body.found === false);
}

// ---------- in-memory chat DB (Phase 1 shape + Phase 2) ----------
function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), chatLogin: null,
    nextConv: 1, nextMsg: 1, nextCanned: 1, nextFaq: 1,
  };
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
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
      return [[...st.canned].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_quick_replies')) {
      return [[{ m: st.canned.reduce((m, r) => Math.max(m, r.sort_order), -1) }]];
    }
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.nextCanned++, title: p[0], body: p[1], sort_order: p[2] };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    // FAQ
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) {
      return [[...st.faqs].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_faqs')) {
      return [[{ m: st.faqs.reduce((m, r) => Math.max(m, r.sort_order), -1) }]];
    }
    if (s.startsWith('INSERT INTO chat_faqs')) {
      const row = { id: st.nextFaq++, question: p[0], answer: p[1], sort_order: p[2], enabled: p[3] };
      st.faqs.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_faqs SET question')) {
      const row = st.faqs.find((r) => r.id === Number(p[3]));
      if (row) { row.question = p[0]; row.answer = p[1]; row.enabled = p[2]; }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (s.startsWith('UPDATE chat_faqs SET sort_order')) {
      const row = st.faqs.find((r) => r.id === Number(p[1]));
      if (row) row.sort_order = p[0];
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (s.startsWith('DELETE FROM chat_faqs')) {
      st.faqs = st.faqs.filter((r) => r.id !== Number(p[0])); return [{ affectedRows: 1 }];
    }
    // chat login
    if (s.startsWith('DELETE FROM chat_admin_users')) { st.chatLogin = null; return [{ affectedRows: 1 }]; }
    if (s.startsWith('INSERT INTO chat_admin_users')) { st.chatLogin = { email: p[0], password: p[1] }; return [{ insertId: 1 }]; }
    if (s.includes('FROM chat_admin_users')) return [st.chatLogin ? [{ ...st.chatLogin }] : []];
    // stats
    if (s.startsWith('SELECT id, created_at, status, csat_rating, resolved_at FROM chat_conversations')) {
      return [st.conversations.map((c) => ({ ...c }))];
    }
    if (s.startsWith('SELECT conversation_id, sender, created_at FROM chat_messages')) {
      return [st.messages.filter((m) => m.sender === 'customer' || m.sender === 'admin').map((m) => ({ ...m }))];
    }
    // conversations
    if (s.includes('AS last_message') && s.includes('FROM chat_conversations')) {
      return [[...st.conversations]
        .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at))
        .map((c) => {
          const last = [...st.messages].filter((m) => m.conversation_id === c.id && m.sender !== 'note')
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
        user_agent: null, device: null, browser: null, country: null, city: null,
        page_title: null, referrer: null, visit_count: 0, first_seen_at: null,
        shop_user_id: null, shop_customer_name: null, shop_context_json: null,
        shop_context_at: null, csat_rating: null, csat_at: null, resolved_at: null,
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
        // Leave/unassign, or customer reopen of a RESOLVED chat
        // (the reopen UPDATE only matches resolved rows in MySQL).
        if (!s.includes("status = 'open'") || c.status === 'resolved') {
          c.joined_agent_id = null; c.joined_agent_key = null; c.joined_by_name = null; c.joined_at = null;
          if (c.status === 'resolved') c.status = 'open';
        }
      } else if (s.includes('SET customer_name = COALESCE')) {
        if (p[0]) c.customer_name = p[0];
        if (p[1]) c.customer_phone = p[1];
        if (p[2]) c.customer_email = p[2];
      } else if (s.includes('user_agent = COALESCE')) {
        if (p[0]) c.user_agent = p[0];
        if (p[1]) c.device = p[1];
        if (p[2]) c.browser = p[2];
        if (p[3]) c.page_title = p[3];
        if (p[4]) c.referrer = p[4];
        c.visit_count = Math.max(c.visit_count || 0, p[5] || 0);
        if (!c.first_seen_at && p[6]) c.first_seen_at = p[6];
      } else if (s.includes('shop_context_json = ?')) {
        if (p[0]) c.country = p[0];
        if (p[1]) c.city = p[1];
        if (p[2]) c.country_code = p[2];
        if (p[3]) c.shop_user_id = p[3];
        if (p[4]) c.shop_customer_name = p[4];
        c.shop_context_json = p[5];
        c.shop_context_at = new Date();
        if (p[6]) c.user_id = p[6];
      } else if (s.includes('csat_rating = ?')) {
        if (!c.csat_rating) { c.csat_rating = p[0]; c.csat_at = new Date(); }
      } else if (s.includes('SET ip_hash = ?')) c.ip_hash = p[0];
      else if (s.includes('SET current_page = ?')) {
        c.current_page = p[0]; c.current_page_title = p[1];
        c.current_page_at = new Date(); c.last_page = p[2];
        if (p[3]) c.page_title = p[3];
      }
      else if (s.includes('SET last_page = ?')) c.last_page = p[0];
      else if (s.includes('SET tags = ?')) c.tags = p[0];
      else if (s.includes('SET blocked = ?')) c.blocked = p[0];
      else if (s.includes('SET status = ?, resolved_at')) { c.status = p[0]; c.resolved_at = new Date(); }
      else if (s.includes('SET status = ?')) { c.status = p[0]; if (s.includes('resolved_at = NOW()')) c.resolved_at = new Date(); if (s.includes('closed_by = ?')) { c.closed_by = p[1]; c.closed_by_name = p[2]; } }
      else if (s.includes("SET status = 'open'")) { if (c.status === 'resolved') c.status = 'open'; }
      else if (s.includes('customer_seen_at = NOW()')) c.customer_seen_at = new Date();
      else if (s.includes('admin_seen_at = NOW(), unread_admin = 0')) { c.admin_seen_at = new Date(); c.unread_admin = 0; }
      else if (s.includes('admin_seen_at = NOW()')) c.admin_seen_at = new Date();
      else if (s.includes('unread_admin = unread_admin + 1')) {
        c.unread_admin += 1; c.last_message_at = new Date();
        if (s.includes('ip_hash = ?')) c.ip_hash = p[0];
      } else if (s.includes('unread_admin = 0')) c.unread_admin = 0;
      else if (s.includes('last_message_at = NOW()')) c.last_message_at = new Date();
      return [{ affectedRows: 1 }];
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
        attachment_original: p[6], created_at: new Date(),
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

async function boot(db, shopFetch) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'phase2-session',
    allowedOrigins: ['https://goince.com'],
    uploadDir,
    shopApiUrl: 'https://shop.example',
    shopFetch,
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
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
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json, buf };
  }
  return {
    server, cookies, req, base,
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

function uploadBody(filename, bytes, caption) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), filename);
  if (caption) form.append('message', caption);
  return form;
}

(async () => {
  await shopHandlerTests();

  // Shop webhook stub for order-status (exact match only)
  let shopCalls = 0;
  const shopFetch = async (url, opts) => {
    shopCalls += 1;
    const body = JSON.parse(opts.body);
    const secretOk = opts.headers['X-Chat-Service-Secret'] === SECRET;
    if (secretOk && body.orderNumber === '101' && body.phone === '01814697896') {
      return {
        ok: true,
        json: async () => ({
          found: true,
          order: { id: 101, status: 'Shipped', estimate: 'Estimated delivery: 3–6 days (outside Dhaka)', placedAt: '2026-12-01' },
        }),
      };
    }
    return { ok: true, json: async () => ({ found: false }) };
  };

  const db = makeDb();
  const client = await boot(db, shopFetch);
  const ident = 'a'.repeat(32);
  const uaHeaders = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36' };

  // Context capture with signed token
  let r = await client.postJson('/api/conversations', {
    identifier: ident, name: 'Rahim Uddin', page: '/product/3',
    pageTitle: 'Food Chopper — Goince', referrer: 'https://www.google.com/search?q=chopper',
    visitCount: 4, firstSeenAt: Date.now() - 7 * 24 * 3600 * 1000,
    contextToken: token,
  }, { headers: uaHeaders });
  check('context: conversation opens with Phase 2 config', r.status === 200
    && r.json.config.uploadsEnabled === true && r.json.config.orderLookupEnabled === true
    && Array.isArray(r.json.config.faqs), r.text.slice(0, 200));
  const conv = db.state.conversations[0];
  check('context: device/browser from UA, title/referrer/visits stored',
    conv.device === 'Mobile · Android' && conv.browser === 'Chrome 126'
    && conv.page_title === 'Food Chopper — Goince'
    && conv.referrer === 'https://www.google.com/search'
    && conv.visit_count === 4 && !!conv.first_seen_at, JSON.stringify(conv));
  check('context: signed token stored country + customer + orders',
    conv.country === 'Bangladesh' && conv.city === 'Dhaka'
    && conv.shop_customer_name === 'Rahim Uddin' && conv.user_id === 9
    && JSON.parse(conv.shop_context_json).orders[0].id === 101);

  // Forged token ignored
  const identForged = 'b'.repeat(32);
  await client.postJson('/api/conversations', {
    identifier: identForged,
    contextToken: shopApi.signContextToken(
      { userId: 1, customerName: 'Attacker', country: 'Nowhere', orders: [{ id: 1, total: 1, status: 'X' }] },
      'wrong-secret'),
  });
  const forged = db.state.conversations.find((c) => c.chat_identifier === identForged);
  check('context: forged token stores nothing', !forged.country && !forged.shop_customer_name && !forged.user_id);

  // Customer upload: PNG with caption (filename lies, bytes rule)
  r = await client.req('POST', `/api/conversations/${ident}/upload`, {
    body: uploadBody('damage-photo.php', pngBytes, 'The lid arrived cracked'),
  });
  check('upload: customer PNG accepted, stored name unguessable .png',
    r.status === 201 && r.json.message.attachment
    && /^\/uploads\/[a-f0-9]{32}\.png$/.test(r.json.message.attachment.url)
    && r.json.message.attachment.type === 'image/png', r.text.slice(0, 200));
  const storedName = r.json.message.attachment.url.split('/').pop();
  check('upload: file really on disk in upload dir',
    fs.existsSync(path.join(uploadDir, storedName)));
  r = await client.get('/uploads/' + storedName);
  check('upload: served with sniffed type + nosniff',
    r.status === 200 && /image\/png/.test(r.headers.get('content-type') || '')
    && r.headers.get('x-content-type-options') === 'nosniff' && r.buf.equals(pngBytes));
  r = await client.get('/uploads/..%2f..%2fserver.js');
  check('upload: traversal refused', r.status === 404, String(r.status));
  r = await client.get('/uploads/' + 'a'.repeat(32) + '.php');
  check('upload: non-image extension refused', r.status === 404);

  // Script upload rejected by sniffing
  r = await client.req('POST', `/api/conversations/${ident}/upload`, {
    body: uploadBody('shell.png', Buffer.from('<?php system($_GET["c"]);')),
  });
  check('upload: script disguised as png rejected', r.status === 400 && /Only photos/.test(r.json.error), r.text.slice(0, 160));

  // PDF accepted
  r = await client.req('POST', `/api/conversations/${ident}/upload`, {
    body: uploadBody('price-list.pdf', pdfBytes),
  });
  check('upload: PDF accepted', r.status === 201 && r.json.message.attachment.type === 'application/pdf', r.text.slice(0, 160));

  // Message list carries attachment metadata
  r = await client.get(`/api/conversations/${ident}/messages`);
  check('upload: attachment metadata in customer API',
    r.json.messages.some((m) => m.attachment && m.attachment.name === 'damage-photo.php'));

  // Login, console context panel + attach
  r = await client.login();
  check('login: owner signs in', r.status === 302, String(r.status));
  r = await client.get(`/admin/conversations/${conv.id}`);
  check('panel: device/browser/country/referrer/visits shown',
    r.text.includes('Mobile · Android') && r.text.includes('Chrome 126')
    && r.text.includes('Bangladesh · Dhaka') && r.text.includes('google.com')
    && r.text.includes('Food Chopper — Goince'), r.text.slice(r.text.indexOf('Device'), r.text.indexOf('Device') + 500));
  check('panel: recent orders from signed context shown',
    r.text.includes('Order #101') && r.text.includes('Shipped') && r.text.includes('৳999'));
  check('panel: attachment thumbnail + attach button + lightbox',
    r.text.includes('/uploads/' + storedName) && r.text.includes('id="chat-attach-btn"')
    && r.text.includes('id="chat-lightbox"'));
  const threadCsrf = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

  // Join first (fix/chat-join-lock: locked until joined).
  r = await client.postForm(`/admin/conversations/${conv.id}/join`, { _csrf: threadCsrf, takeover: '0' });
  check('join: owner joins before acting', r.status === 302, String(r.status));

  // Admin upload: CSRF required (query token), then works
  r = await client.req('POST', `/admin/conversations/${conv.id}/upload`, {
    body: uploadBody('product.png', pngBytes, 'This is the new model'),
  });
  check('admin upload: refused without CSRF token', r.status === 403, String(r.status));
  r = await client.req('POST', `/admin/conversations/${conv.id}/upload?_csrf=${threadCsrf}`, {
    body: uploadBody('product.png', pngBytes, 'This is the new model'),
  });
  check('admin upload: works with query CSRF token',
    r.status === 200 && r.json.ok === true && r.json.message.sender === 'admin'
    && !!r.json.message.attachment, r.text.slice(0, 200));

  // Settings: size cap 1 MB, proactive on, FAQ feature on
  const { csrf: settingsCsrf } = await client.csrfFrom('/admin/settings');
  const form = {
    _csrf: settingsCsrf, greeting: 'Hello! How can I help you?',
    away_message: 'Away', expected_reply: 'soon', quick_chips: 'Price?',
    widget_language: 'en',
    proactive_enabled: '1', proactive_message: 'Need help choosing?',
    proactive_product_message: 'Questions about this product?',
    proactive_delay_seconds: '0',
    faq_enabled: '1', csat_enabled: '1', uploads_enabled: '1',
    upload_max_mb: '1', order_lookup_enabled: '1',
  };
  for (const d of ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']) {
    form[`hours_${d}_open`] = '09:00'; form[`hours_${d}_close`] = '22:00';
  }
  r = await client.postForm('/admin/settings', form);
  check('settings: Phase 2 settings save', r.status === 302, String(r.status));
  r = await client.get('/api/config');
  check('config: proactive per-page text + limits served',
    r.json.config.proactive.enabled === true
    && r.json.config.proactive.productMessage === 'Questions about this product?'
    && r.json.config.uploadMaxMb === 1, r.text.slice(0, 240));

  // Oversize upload refused at the owner cap
  const bigPng = Buffer.concat([pngBytes, Buffer.alloc(1100 * 1024, 1)]);
  r = await client.req('POST', `/api/conversations/${ident}/upload`, {
    body: uploadBody('big.png', bigPng),
  });
  check('upload: over the 1 MB owner cap refused 413', r.status === 413, String(r.status) + ' ' + r.text.slice(0, 120));

  // FAQ CRUD + reorder + public config
  const { csrf: faqCsrf } = await client.csrfFrom('/admin/settings');
  await client.postForm('/admin/settings/faq', { _csrf: faqCsrf, question: 'Delivery time?', answer: 'Inside Dhaka 1-3 days.' });
  await client.postForm('/admin/settings/faq', { _csrf: faqCsrf, question: 'Cash on Delivery?', answer: 'Yes, available.' });
  check('faq: add works', db.state.faqs.length === 2);
  const second = db.state.faqs[1];
  await client.postForm(`/admin/settings/faq/${second.id}/move`, { _csrf: faqCsrf, dir: 'up' });
  r = await client.get('/api/config');
  check('faq: reorder + served on widget config',
    r.json.config.faqs.length === 2 && r.json.config.faqs[0].question === 'Cash on Delivery?',
    JSON.stringify(r.json.config.faqs));
  const first = db.state.faqs.find((f) => f.question === 'Delivery time?');
  await client.postForm('/admin/settings/faq', {
    _csrf: faqCsrf, id: String(first.id), question: 'Delivery time?', answer: 'Edited answer.',
  });
  r = await client.get('/api/config');
  check('faq: unticked Show hides it from the widget',
    r.json.config.faqs.length === 1 && r.json.config.faqs[0].question === 'Cash on Delivery?');
  await client.postForm(`/admin/settings/faq/${first.id}/delete`, { _csrf: faqCsrf });
  check('faq: delete works', db.state.faqs.length === 1);

  // Order-status lookup through the chat service
  r = await client.postJson(`/api/conversations/${ident}/order-status`,
    { orderNumber: '101', phone: '01814697896' });
  check('order-status: exact match returns card + system note',
    r.status === 200 && r.json.order.status === 'Shipped'
    && r.json.message.sender === 'system' && /Order #101/.test(r.json.message.message),
    r.text.slice(0, 240));
  check('order-status: shop called with shared secret', shopCalls >= 1);
  r = await client.postJson(`/api/conversations/${ident}/order-status`,
    { orderNumber: '101', phone: '01700000000' });
  check('order-status: wrong phone gets the generic message',
    r.status === 404 && /could not find an order/.test(r.json.error), r.text.slice(0, 160));
  // Rate limit: 5 per 10 min per identifier (2 used, 3 more, then 429)
  for (let i = 0; i < 3; i++) {
    await client.postJson(`/api/conversations/${ident}/order-status`,
      { orderNumber: '101', phone: '01700000000' });
  }
  r = await client.postJson(`/api/conversations/${ident}/order-status`,
    { orderNumber: '101', phone: '01814697896' });
  check('order-status: rate-limited after 5 tries', r.status === 429, String(r.status));

  // CSAT: only after close, once
  r = await client.postJson(`/api/conversations/${ident}/csat`, { rating: 1 });
  check('csat: refused while open', r.status === 409, String(r.status));
  const { csrf: statusCsrf } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
  await client.postForm(`/admin/conversations/${conv.id}/status`, { _csrf: statusCsrf, status: 'closed' });
  check('close: resolved_at stamped (stats keep counting)', !!db.state.conversations[0].resolved_at
    && db.state.conversations[0].status === 'closed');
  r = await client.get(`/api/conversations/${ident}/messages`);
  check('csat: widget poll sees closed + unrated', r.json.status === 'closed' && !r.json.csatRating);
  r = await client.postJson(`/api/conversations/${ident}/csat`, { rating: 1 });
  check('csat: thumbs up saved after close', r.status === 200 && db.state.conversations[0].csat_rating === 1);
  r = await client.postJson(`/api/conversations/${ident}/csat`, { rating: -1 });
  check('csat: second vote refused, first stands',
    r.status === 409 && db.state.conversations[0].csat_rating === 1);

  // Blocked visitor cannot upload
  const { csrf: blockCsrf } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
  await client.postForm(`/admin/conversations/${conv.id}/block`, { _csrf: blockCsrf, blocked: '1' });
  r = await client.req('POST', `/api/conversations/${ident}/upload`, {
    body: uploadBody('again.png', pngBytes),
  });
  check('upload: blocked visitor cannot upload', r.status === 403 && r.json.blocked === true, String(r.status));
  const { csrf: unblockCsrf } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
  await client.postForm(`/admin/conversations/${conv.id}/block`, { _csrf: unblockCsrf, blocked: '0' });

  // Secret-guarded customer-context push
  r = await client.postJson('/api/admin/customer-context',
    { identifier: identForged, country: 'Bangladesh', orders: [] });
  check('context push: refused without secret', r.status === 401);
  r = await client.postJson('/api/admin/customer-context',
    { identifier: identForged, country: 'Bangladesh', city: 'Khulna', userId: 42, customerName: 'Pushed Name', orders: [{ id: 55, date: '2026-12-10', total: 700, status: 'Pending' }] },
    { headers: { 'x-chat-service-secret': SECRET } });
  check('context push: secret push stored',
    r.status === 200 && forged.country === 'Bangladesh' && forged.shop_customer_name === 'Pushed Name');

  // Stats page (seed response times around the real conversation)
  const now = Date.now();
  db.state.messages.push(
    { id: db.state.nextMsg++, conversation_id: conv.id, sender: 'customer', message: 'seed q', created_at: new Date(now - 10 * 60000) },
    { id: db.state.nextMsg++, conversation_id: conv.id, sender: 'admin', message: 'seed a', created_at: new Date(now - 8 * 60000) });
  r = await client.get('/admin/stats?days=14');
  check('stats merged: old URL redirects to Reports with period', r.status === 302
    && String(r.headers.get('location') || '') === '/admin/reports?days=14#stats',
    r.text.slice(0, 200));
  r = await client.get('/admin/reports?days=14');
  check('reports: stats cards + per-day chart render real numbers',
    r.status === 200 && r.text.includes('Chats started (14 days)')
    && r.text.includes('Customer satisfaction') && r.text.includes('100%')
    && r.text.includes('Chats per day'), r.text.slice(0, 200));

  // Delete removes attachment files
  const { csrf: delCsrf } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
  await client.postForm(`/admin/conversations/${conv.id}/delete`, { _csrf: delCsrf });
  check('delete: conversation + attachment files removed',
    !db.state.conversations.some((c) => c.id === conv.id)
    && !fs.existsSync(path.join(uploadDir, storedName)));

  client.server.close();

  // ---------- widget jsdom: proactive + FAQ ----------
  const widgetHtml = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8')
    .replace(/<%[\s\S]*?%>/g, (m) => (m.includes('chatServiceUrl') ? 'https://chat.example' : m.includes('siteName') ? 'Goince' : ''))
    .replace(/<script[\s\S]*?<\/script>/, '');
  const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8');
  const dom = new JSDOM('<!DOCTYPE html><html><head><title>Food Chopper</title></head><body>' + widgetHtml + '</body></html>', {
    url: 'https://goince.com/product/3',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  window.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/chat/context')) return { ok: true, status: 200, json: async () => ({ token: 'tok' }) };
    if (u.includes('/api/config')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          config: {
            greeting: 'Hello!', quickChips: [], widgetLanguage: 'en', online: true,
            expectedReply: 'soon', shopName: 'Goince',
            proactive: { enabled: true, message: 'Need help choosing?', productMessage: 'Questions about this product?', delaySeconds: 0 },
            faqs: [{ id: 1, question: 'Delivery time?', answer: 'Inside Dhaka 1-3 days.' }],
            csatEnabled: true, uploadsEnabled: true, uploadMaxMb: 5, orderLookupEnabled: true,
          },
        }),
      };
    }
    if (u.includes('/messages')) return { ok: true, status: 200, json: async () => ({ messages: [], status: 'open' }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  window.eval(widgetJs);
  const doc = window.document;
  const sleep = (ms) => new Promise((res2) => setTimeout(res2, ms));
  await sleep(80);
  const proactive = doc.getElementById('glc-proactive');
  check('widget: proactive bubble shows product text on product page',
    proactive && !proactive.hidden
    && doc.getElementById('glc-proactive-text').textContent === 'Questions about this product?',
    proactive ? ('hidden=' + proactive.hidden) : 'no element');
  doc.getElementById('glc-proactive-close').click();
  check('widget: proactive dismiss remembered',
    proactive.hidden && window.localStorage.getItem('glc-proactive-dismissed') === '1');
  check('widget: FAQ + attach + order button visible from config',
    !doc.getElementById('glc-faq').hidden
    && !doc.getElementById('glc-attach-btn').hidden
    && !doc.getElementById('glc-order-btn').hidden);
  doc.getElementById('glc-toggle').click();
  await sleep(30);
  const faqItem = doc.querySelector('.glc-faq-item');
  check('widget: FAQ question listed on home', !!faqItem && faqItem.textContent === 'Delivery time?');
  if (faqItem) faqItem.click();
  await sleep(30);
  const threadText = doc.getElementById('glc-messages').textContent;
  check('widget: FAQ answer in-thread with Talk to us fallback',
    threadText.includes('Inside Dhaka 1-3 days.')
    && !!doc.querySelector('.glc-talk-btn'), threadText.slice(0, 200));
  dom.window.close();

  // Static markers
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  check('widget css: proactive/faq/csat/lightbox + position unchanged',
    css.includes('.glc-proactive') && css.includes('.glc-faq-item')
    && css.includes('.glc-csat') && css.includes('.glc-lightbox')
    && css.includes('#goince-live-chat { position: fixed; bottom: 96px'));
  const chatPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'package.json'), 'utf8'));
  const shopPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  check('deps: no new dependency in chat-service or shop',
    !chatPkg.dependencies.multer && !chatPkg.dependencies.sharp
    && Object.keys(chatPkg.dependencies).length === 5
    && !shopPkg.dependencies['chat-phase2']);

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
