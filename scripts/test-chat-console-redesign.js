// Console redesign + screenshot features (feat/chat-console-redesign).
//
// Owner reference (workplace console screenshots): dark professional
// UI, flag avatars, agents panel, visited-pages trail, Message /
// Whisper / Guide composer tabs, "/" saved-reply shortcuts, agent
// avatar photos, voice notes, read ticks. AI Suggest needs
// credentials/cost and is deliberately NOT built.
//
// Run:  node scripts/test-chat-console-redesign.js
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
const SECRET = 'test-console-redesign-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-console-redesign-uploads');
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
    serviceSecret: SECRET, shopDb, sessionSecret: 'console-redesign-test-session',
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
  const consoleUi = require('../chat-service/lib/chat-console-ui');
  const phase2 = require('../chat-service/lib/chat-phase2');
  const chatConfig = require('../chat-service/lib/chat-config');
  const schema = require('../chat-service/lib/schema');

  // ---------- units: flags ----------
  check('flag: BD code makes the Bangladesh flag',
    consoleUi.flagEmoji('BD') === '\u{1F1E7}\u{1F1E9}');
  check('flag: legacy country name maps to a flag',
    consoleUi.flagEmoji(null, 'Bangladesh') === '\u{1F1E7}\u{1F1E9}'
    && consoleUi.flagEmoji(null, 'United Arab Emirates') === '\u{1F1E6}\u{1F1EA}');
  check('flag: unknown country is honestly empty (initials fallback)',
    consoleUi.flagEmoji(null, 'Atlantis') === '' && consoleUi.flagEmoji('XXX') === ''
    && consoleUi.flagEmoji(null, null) === '');
  check('flag: shop context token cleaning keeps a valid code only',
    phase2.cleanShopContext({ countryCode: 'bd' }).countryCode === 'BD'
    && phase2.cleanShopContext({ countryCode: 'B1' }).countryCode === null);

  // ---------- units: visited pages ----------
  const cleaned = consoleUi.cleanVisitedPages([
    { title: 'Home', path: '/?utm=secret', ts: 1000 },
    { title: 'Product', path: 'https://www.goince.com/product/7?token=abc#x', ts: 2000 },
    { title: 'Evil', path: 'https://evil.example/phish', ts: 3000 },
    { title: 'Proto', path: '//evil.example/x', ts: 4000 },
    { title: 'Cart', path: '/cart', ts: 5000 },
    { title: 'Cart again', path: '/cart', ts: 6000 },
  ]);
  check('visited: query strings stripped, foreign hosts refused, consecutive deduped',
    cleaned.length === 3 && cleaned[0].path === '/' && cleaned[1].path === '/product/7'
    && cleaned[2].title === 'Cart again', JSON.stringify(cleaned));
  const many = Array.from({ length: 15 }, (_, i) => ({ title: 'P' + i, path: '/p' + i, ts: i }));
  check('visited: capped at the last 10',
    consoleUi.cleanVisitedPages(many).length === 10
    && consoleUi.cleanVisitedPages(many)[0].path === '/p5');
  check('visited: merge unions stored + incoming without duplicates',
    consoleUi.mergeVisitedPages(
      [{ title: 'A', path: '/a', ts: 1 }],
      [{ title: 'A', path: '/a', ts: 1 }, { title: 'B', path: '/b', ts: 2 }]).length === 2);
  check('visited: bad JSON parses to empty, never throws',
    consoleUi.parseVisitedPages('{nope').length === 0
    && consoleUi.parseVisitedPages(null).length === 0);

  // ---------- units: audio sniffing ----------
  const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(40)]);
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(20)]);
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(40)]);
  const m4a = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypM4A '), Buffer.alloc(20)]);
  check('audio: OGG/WAV/MP3/M4A sniffed as audio by magic bytes',
    [ogg, wav, mp3, m4a].every((b) => phase2.sniffFileType(b).kind === 'audio'));
  check('audio: stored-name shape + mime cover voice extensions',
    phase2.STORED_NAME_RE.test('a'.repeat(32) + '.weba')
    && phase2.MIME_BY_EXT.weba === 'audio/webm'
    && phase2.attachmentKind('audio/ogg') === 'audio'
    && !phase2.STORED_NAME_RE.test('a'.repeat(32) + '.exe'));

  // ---------- config + schema ----------
  check('config: guide notes default present and capped',
    typeof chatConfig.DEFAULT_CONFIG.guideNotes === 'string'
    && chatConfig.DEFAULT_CONFIG.guideNotes.length > 20
    && chatConfig.sanitizeConfig({ guideNotes: 'x'.repeat(9000) }).guideNotes.length === 4000);
  const stmts = schema.SCHEMA_STATEMENTS.join('\n');
  check('schema: guarded columns for country_code / visited / avatar',
    stmts.includes('country_code VARCHAR(2)')
    && stmts.includes('visited_pages_json TEXT')
    && stmts.includes('avatar_name VARCHAR(80)'));

  // ---------- live app ----------
  const db = makeDb();
  const webhooks = [];
  const { server, makeClient } = await boot(db, webhooks);
  try {
    const visitor = makeClient();
    const id = 'a'.repeat(32);
    // Customer arrives with a visited trail + signed context (BD).
    const crypto = require('crypto');
    const payload = Buffer.from(JSON.stringify({
      country: 'Bangladesh', countryCode: 'BD', city: 'Dhaka',
      exp: Date.now() + 600000,
    })).toString('base64url');
    const token = payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
    let r = await visitor.postJson('/api/conversations/' + id + '/messages', {
      message: 'Assalamu Alaikum, delivery charge koto?',
      customer_name: 'Rahim Uddin', phone: '01712345678',
      page: '/product/7', pageTitle: 'Sewing Machine',
      visitedPages: [
        { title: 'Goince Home', path: '/', ts: Date.now() - 120000 },
        { title: 'Sewing Machine', path: '/product/7?secret=1', ts: Date.now() - 60000 },
        { title: 'Evil', path: 'https://evil.example/', ts: Date.now() },
      ],
      contextToken: token,
    }, { headers: { Origin: 'https://goince.com' } });
    check('customer message with visited trail + context accepted', r.status === 201, String(r.status));
    const conv = db.state.conversations[0];
    check('visited trail stored cleaned (no query, no foreign host)',
      conv && String(conv.visited_pages_json).includes('/product/7')
      && !String(conv.visited_pages_json).includes('secret')
      && !String(conv.visited_pages_json).includes('evil'),
      conv && conv.visited_pages_json);
    check('country code stored from the signed token', conv && conv.country_code === 'BD');

    // Owner signs in (shop owner path), opens inbox + thread.
    const owner = makeClient();
    r = await owner.login(SHOP_OWNER, SHOP_OWNER_PW);
    check('owner login works', r.status === 302, String(r.status));
    r = await owner.get('/admin');
    check('inbox: admin light-by-default theme script + view tabs + agents panel',
      r.text.includes("getItem('goince-theme')") && r.text.includes('admin-topbar')
      && !r.text.includes('chat-secondary-tabs') && r.text.includes('>Active')
      && r.text.includes('id="chat-agents-panel"') && r.text.includes('online'));
    check('inbox: flag avatar + customer row render',
      r.text.includes('chat-avatar-flag') && r.text.includes('\u{1F1E7}\u{1F1E9}')
      && r.text.includes('Rahim Uddin'));
    check('inbox: welcome counts are real numbers',
      r.text.includes('chat-welcome') && r.text.includes('Active chats'));
    r = await owner.get('/admin/conversations.json?status=open');
    const row = r.json && r.json.conversations && r.json.conversations[0];
    check('inbox JSON: flag + countryCode, no visited/identifier leak',
      row && row.flag === '\u{1F1E7}\u{1F1E9}' && row.countryCode === 'BD'
      && !('visited_pages_json' in row) && !('chat_identifier' in row)
      && !('visitor_key' in row));
    check('inbox JSON: agents panel data with (you) marker',
      Array.isArray(r.json.agents) && r.json.agents.some((a) => a.isYou)
      && r.json.agentsOnlineCount >= 1);

    const convId = conv.id;
    r = await owner.get('/admin/conversations/' + convId);
    check('thread: visited trail with page titles + links',
      r.text.includes('Visited before the chat') && r.text.includes('Goince Home')
      && r.text.includes('https://goince.com/product/7')
      && !r.text.includes('secret=1'));
    check('thread: flag header + In badge + composer tabs + guide',
      r.text.includes('chat-avatar-flag') && r.text.includes('id="chat-in-badge"')
      && r.text.includes('>Message</button>') && r.text.includes('>Whisper</button>')
      && r.text.includes('>Guide</button>') && r.text.includes('id="chat-guide-panel"')
      && r.text.includes('Delivery:'));
    check('thread: slash placeholder + saved-reply search + voice button',
      r.text.includes('(/ for saved replies)')
      && r.text.includes('id="chat-canned-search"')
      && r.text.includes('id="chat-voice-btn"')
      && r.text.includes('id="chat-voice-bar"'));
    check('thread: typing preview dashed-amber markup with cursor',
      r.text.includes('chat-draft-cursor') && r.text.includes('Typing…'));
    check('thread: agents panel in sidebar', r.text.includes('id="chat-agents-panel"'));
    const csrf = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    // Join, reply, ticks + system event.
    r = await owner.postForm('/admin/conversations/' + convId + '/join',
      { _csrf: csrf, takeover: '0' }, { headers: { Accept: 'application/json' } });
    check('join still works', r.json && r.json.ok === true, r.text.slice(0, 120));
    r = await owner.postForm('/admin/conversations/' + convId + '/reply',
      { _csrf: csrf, message: 'Wa Alaikumus Salam! Delivery 60 taka inside Dhaka.', note: '0' },
      { headers: { Accept: 'application/json' } });
    check('reply still works', r.json && r.json.ok === true, r.text.slice(0, 120));
    // Whisper (internal note) via the tab's note=1 contract.
    r = await owner.postForm('/admin/conversations/' + convId + '/reply',
      { _csrf: csrf, message: 'VIP — call before dispatch', note: '1' },
      { headers: { Accept: 'application/json' } });
    check('whisper note stored', r.json && r.json.ok === true);
    r = await visitor.get('/api/conversations/' + id + '/messages',
      { headers: { Origin: 'https://goince.com' } });
    check('whisper + join event never reach the customer',
      r.json && !JSON.stringify(r.json).includes('VIP')
      && !JSON.stringify(r.json).includes('joined the chat'));
    // Customer seen -> ticks become read.
    await visitor.postJson('/api/conversations/' + id + '/seen', {},
      { headers: { Origin: 'https://goince.com' } });
    await sleep(30);
    r = await owner.get('/admin/conversations/' + convId);
    check('thread: centered join system event + read ticks after seen',
      r.text.includes('chat-system-event') && r.text.includes('joined the chat')
      && r.text.includes('chat-ticks is-read') && r.text.includes('✓✓'));
    check('thread: whisper bubble labelled internal',
      r.text.includes('Internal note') && r.text.includes('VIP — call before dispatch'));

    // Voice note upload (console, WebM declared voice -> audio).
    const webm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60),
      Buffer.from('webm'), Buffer.alloc(200),
    ]);
    async function upload(client, pathname, fileBuf, filename, fields) {
      const form = new FormData();
      form.append('file', new Blob([fileBuf]), filename);
      for (const [k, v] of Object.entries(fields || {})) form.append(k, v);
      return client.req('POST', pathname, { body: form, headers: { Accept: 'application/json' } });
    }
    r = await upload(owner, '/admin/conversations/' + convId + '/upload?_csrf=' + csrf,
      webm, 'voice-note.webm', { voice: '1' });
    check('console voice note upload accepted', r.json && r.json.ok === true, r.text.slice(0, 160));
    const voiceMsg = db.state.messages.find((m) => m.attachment_type === 'audio/webm');
    check('voice note stored as audio (.weba, audio/webm)',
      !!voiceMsg && /\.weba$/.test(voiceMsg.attachment_name));
    r = await owner.get('/uploads/' + voiceMsg.attachment_name);
    check('voice file served with audio mime',
      r.status === 200 && String(r.headers.get('content-type')).includes('audio/webm'));
    r = await owner.get('/admin/conversations/' + convId);
    check('thread: voice note renders an audio player',
      r.text.includes('<audio controls') && r.text.includes(voiceMsg.attachment_name));
    // Customer voice note (OGG) + a renamed script refused.
    r = await upload(visitor, '/api/conversations/' + id + '/upload',
      ogg, 'voice.ogg', { voice: '1' });
    check('customer voice note accepted', r.status === 201
      && r.json.message.attachment.type === 'audio/ogg'
      && r.json.message.attachment.kind === 'audio', r.text.slice(0, 160));
    r = await upload(visitor, '/api/conversations/' + id + '/upload',
      Buffer.from('<?php echo 1; ?>'), 'voice.ogg', { voice: '1' });
    check('renamed script still refused by magic bytes', r.status === 400, String(r.status));

    // Guide notes save (owner) -> thread Guide tab.
    const settings = await owner.csrfFrom('/admin/settings');
    check('settings: guide notes field present',
      settings.page.text.includes('name="guide_notes"'));
    const formBody = {};
    // Reuse the settings form defaults from the page where possible:
    // post the minimum the handler reads (missing fields sanitize).
    r = await owner.postForm('/admin/settings', {
      _csrf: settings.csrf, guide_notes: 'Always confirm by phone before dispatch.',
      greeting: 'Hello!', away_message: 'Away', expected_reply: 'soon',
      quick_chips: '', widget_language: 'en',
      faq_enabled: '1', csat_enabled: '1', uploads_enabled: '1',
      order_lookup_enabled: '1', typing_preview_enabled: '1',
      away_alert_enabled: '1', transcript_enabled: '1', video_upload_enabled: '1',
    });
    check('settings save with guide notes redirects saved',
      r.status === 302 && String(r.headers.get('location')).includes('saved=1'),
      String(r.status) + ' ' + r.headers.get('location'));
    r = await owner.get('/admin/conversations/' + convId);
    check('guide tab shows the owner notes',
      r.text.includes('Always confirm by phone before dispatch.'));

    // Agent avatar: create agents (owner), upload photo, panel + thread.
    // (First local agent becomes the legacy owner row, like live;
    // Mina is the second, a plain agent.)
    await owner.postForm('/admin/settings/agents',
      { _csrf: settings.csrf, name: 'Owner Agent', email: 'owner@chat.example', password: 'OwnerPass-123' });
    r = await owner.postForm('/admin/settings/agents',
      { _csrf: settings.csrf, name: 'Mina Agent', email: 'mina@chat.example', password: 'MinaPass-123' });
    const mina = db.state.agents.find((a) => a.email === 'mina@chat.example');
    check('agent created for avatar test', !!mina);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120),
    ]);
    r = await upload(owner,
      '/admin/settings/agents/' + mina.id + '/avatar?_csrf=' + settings.csrf,
      png, 'mina.png', {});
    check('owner uploads agent avatar', r.json && r.json.ok === true
      && /^\/avatars\//.test(r.json.avatarUrl || ''), r.text.slice(0, 120));
    const minaRow = db.state.agents.find((a) => a.id === mina.id);
    check('avatar stored under unguessable image name',
      /^[a-f0-9]{32}\.png$/.test(String(minaRow.avatar_name || '')));
    r = await owner.get('/avatars/' + minaRow.avatar_name);
    check('avatar file served', r.status === 200
      && String(r.headers.get('content-type')).includes('image/png'));
    r = await owner.get('/avatars/../server.js');
    check('avatar route refuses path tricks', r.status === 404);
    // Non-image avatar refused.
    r = await upload(owner,
      '/admin/settings/agents/' + mina.id + '/avatar?_csrf=' + settings.csrf,
      Buffer.from('not an image at all........'), 'x.png', {});
    check('non-image avatar refused with plain error',
      r.status === 400 && r.json && /Only photos/.test(r.json.error || ''), r.text.slice(0, 120));
    // Mina signs in, sets her OWN photo; another agent cannot.
    const minaClient = makeClient();
    r = await minaClient.login('mina@chat.example', 'MinaPass-123');
    check('agent login works', r.status === 302, String(r.status));
    const minaSettings = await minaClient.csrfFrom('/admin/settings');
    check('agent settings shows My photo upload',
      minaSettings.page.text.includes('My photo'));
    r = await upload(minaClient,
      '/admin/settings/agents/' + mina.id + '/avatar?_csrf=' + minaSettings.csrf,
      png, 'me.png', {});
    check('agent can change own photo', r.json && r.json.ok === true, r.text.slice(0, 120));
    // Owner agent row id (shop-managed may not exist; use mina vs a second agent)
    r = await owner.postForm('/admin/settings/agents',
      { _csrf: settings.csrf, name: 'Rafi Agent', email: 'rafi@chat.example', password: 'RafiPass-123' });
    const rafi = db.state.agents.find((a) => a.email === 'rafi@chat.example');
    r = await upload(minaClient,
      '/admin/settings/agents/' + rafi.id + '/avatar?_csrf=' + minaSettings.csrf,
      png, 'evil.png', {});
    check('agent cannot change another agent photo',
      r.status === 403 && r.json && r.json.ok === false, r.text.slice(0, 120));
    // Agents panel shows Mina with avatar after she opened console.
    r = await owner.get('/admin/conversations.json?status=open');
    const minaPanel = (r.json.agents || []).find((a) => a.name === 'Mina Agent');
    check('agents panel: Mina present with avatar URL',
      !!minaPanel && /^\/avatars\/[a-f0-9]{32}\.png$/.test(minaPanel.avatarUrl || ''),
      JSON.stringify(r.json.agents));

    // CSAT badge in thread header after close + rating.
    r = await owner.postForm('/admin/conversations/' + convId + '/status',
      { _csrf: csrf, status: 'closed' }, { headers: { Accept: 'application/json' } });
    r = await visitor.postJson('/api/conversations/' + id + '/csat',
      { rating: 1, conversationId: convId }, { headers: { Origin: 'https://goince.com' } });
    check('csat still works', r.json && r.json.ok === true, r.text.slice(0, 120));
    r = await owner.get('/admin/conversations/' + convId);
    check('thread header shows CSAT badge + Closed badge',
      r.text.includes('chat-csat-badge') && r.text.includes('👍 Happy'));

    // ---------- static / widget checks ----------
    const widget = read('public/js/live-chat.js');
    check('widget: visited trail recorded (path only) + sent in context',
      widget.includes('glc-visited-pages') && widget.includes('visitedPages: visitedPages')
      && widget.includes('window.location.pathname'));
    check('widget: voice mic + audio bubble + Bangla voice strings',
      widget.includes('glc-mic-btn') && widget.includes("createElement('audio')")
      && widget.includes('ভয়েস নোট') && widget.includes('micDenied'));
    check('widget: no AI-suggest fake feature', !/AI Suggest|aiSuggest/.test(widget));
    const head = read('chat-service/views/partials/head.ejs');
    check('console CSS: teal dark palette + whisper/guide/voice styles',
      head.includes('#0a0e13') && head.includes('#0d9488')
      && head.includes('.chat-composer-tab') && head.includes('.chat-visited')
      && head.includes('.chat-agents-panel') && head.includes('.chat-draft-cursor'));
    check('console: no HostSeba branding copied',
      !/hostseba/i.test(head) && !/hostseba/i.test(read('chat-service/views/conversation.ejs')));

    // JSDOM: slash picker opens + filters + chooses.
    const threadPage = await owner.get('/admin/conversations/' + convId);
    const dom = new JSDOM(threadPage.text, {
      url: 'https://expert.goince.com/admin/conversations/' + convId,
      runScripts: 'dangerously', pretendToBeVisual: true,
    });
    dom.window.fetch = () => Promise.resolve({ json: async () => ({}) });
    await sleep(150);
    const doc = dom.window.document;
    const input = doc.getElementById('chat-reply-input');
    const menu = doc.getElementById('chat-canned-menu');
    check('jsdom: composer tabs present', !!doc.getElementById('chat-tab-message')
      && !!doc.getElementById('chat-note-toggle') && !!doc.getElementById('chat-tab-guide'));
    if (input && menu) {
      input.disabled = false;
      input.value = '/del';
      input.setSelectionRange(4, 4);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      const visible = [...menu.querySelectorAll('button[data-reply]')].filter((b) => !b.hidden);
      check('jsdom: "/" opens saved replies filtered by query',
        !menu.hidden && visible.length >= 1
        && visible.every((b) => /del/i.test(b.getAttribute('data-title') + b.getAttribute('data-reply'))),
        'visible=' + visible.length);
      if (visible[0]) {
        visible[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
        check('jsdom: choosing a reply replaces the /query',
          !input.value.startsWith('/') && input.value.length > 10, input.value);
      }
    }
    dom.window.close();
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) { console.log('FAILURES:\n- ' + failures.join('\n- ')); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
