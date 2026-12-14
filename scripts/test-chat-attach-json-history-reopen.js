// JSON attach upload + Active/History inbox + waiting colour +
// reopen from History (fix/chat-attach-json-history-reopen).
//
// Live bug: website photo/video/voice Send failed immediately
// ("Could not send") — cross-origin multipart POSTs to the chat host
// never reach the app, while JSON sends work. The widget now sends
// base64-in-JSON to /attach-json with identical server validation.
// Owner ask (screenshot): Active / History tabs, unjoined chats in
// a clearly different colour until an agent joins, closed chats in
// History readable + reopenable.
//
// Run:  node scripts/test-chat-attach-json-history-reopen.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' \u2014 ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'test-attach-history-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-attach-history-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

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
    serviceSecret: SECRET, shopDb, sessionSecret: 'attach-history-test-session',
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
  const origin = { Origin: 'https://goince.com' };
  const jsonH = { headers: { Accept: 'application/json' } };

  // ---------- source assertions: widget + CSP ----------
  const widgetJs = read('public/js/live-chat.js');
  check('widget: attachments send via attach-json (base64 JSON), not multipart',
    widgetJs.includes("'/attach-json'") && widgetJs.includes('dataBase64')
    && widgetJs.includes('readAsDataURL')
    && !widgetJs.includes("'/upload'") && !widgetJs.includes('new FormData()'));
  const adminOps = read('lib/admin-ops.js');
  check('CSP: img-src allows blob: preview thumbnails',
    adminOps.includes("img-src 'self' data: blob: https:"));

  const db = makeDb();
  db.state.settings.set('linkFilter', JSON.stringify(true));
  const webhooks = [];
  const { server, base, makeClient } = await boot(db, webhooks);
  try {
    const visitor = makeClient();
    const owner = makeClient();
    const manager = makeClient();
    await owner.login(SHOP_OWNER, SHOP_OWNER_PW);
    await manager.login(SHOP_MANAGER, SHOP_MANAGER_PW);

    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200),
    ]);
    const webm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60),
      Buffer.from('webm'), Buffer.alloc(400),
    ]);
    const id = 'a'.repeat(32);
    let r = await visitor.postJson(`/api/conversations/${id}/messages`,
      { message: 'hello, need help' }, { headers: origin });
    check('setup: customer text message works', r.status === 201, r.text.slice(0, 120));
    const conv = db.state.conversations[0];

    // ---------- attach-json: valid photo + caption ----------
    r = await visitor.postJson(`/api/conversations/${id}/attach-json`, {
      fileName: 'photo.png', dataBase64: png.toString('base64'),
      voice: false, message: 'this one 📸',
    }, { headers: origin });
    check('attach-json: photo accepted 201 with attachment + caption',
      r.status === 201 && r.json.message.attachment.kind === 'image'
      && r.json.message.message.includes('📸')
      && /\.png$/.test(r.json.message.attachment.url), r.text.slice(0, 200));
    check('attach-json: CORS header for shop origin',
      (r.headers.get('access-control-allow-origin') || '') === 'https://goince.com');
    const stored = r.json.message.attachment.url.split('/').pop();
    check('attach-json: file stored on disk',
      fs.existsSync(path.join(uploadDir, stored)));

    // ---------- attach-json: voice webm downgrade ----------
    r = await visitor.postJson(`/api/conversations/${id}/attach-json`, {
      fileName: 'voice-note.webm', dataBase64: webm.toString('base64'),
      voice: true, message: '',
    }, { headers: origin });
    check('attach-json: voice webm stored as audio .weba',
      r.status === 201 && r.json.message.attachment.type === 'audio/webm'
      && r.json.message.attachment.kind === 'audio'
      && /\.weba$/.test(r.json.message.attachment.url), r.text.slice(0, 200));

    // ---------- attach-json: bad base64 / empty / wrong type ----------
    r = await visitor.postJson(`/api/conversations/${id}/attach-json`, {
      fileName: 'x.png', dataBase64: 'not!!base64!!', voice: false, message: '',
    }, { headers: origin });
    check('attach-json: garbage base64 refused 400, no crash',
      r.status === 400 && /could not be read/.test(r.json.error), r.text.slice(0, 140));
    r = await visitor.postJson(`/api/conversations/${id}/attach-json`, {
      fileName: 'x.png', dataBase64: '', voice: false, message: '',
    }, { headers: origin });
    check('attach-json: empty file refused 400', r.status === 400);
    r = await visitor.postJson(`/api/conversations/${id}/attach-json`, {
      fileName: 'x.txt', dataBase64: Buffer.from('plain text').toString('base64'),
      voice: false, message: '',
    }, { headers: origin });
    check('attach-json: non-media bytes refused by sniff', r.status === 400);

    // ---------- attach-json: oversized (photo cap 5 MB) ----------
    const bigPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(25 * 1024 * 1024 + 1024),
    ]);
    r = await visitor.postJson(`/api/conversations/${id}/attach-json`, {
      fileName: 'big.png', dataBase64: bigPng.toString('base64'),
      voice: false, message: '',
    }, { headers: origin });
    check('attach-json: oversized photo refused 413 with cap message',
      r.status === 413 && /too large/.test(r.json.error)
      && /25 MB/.test(r.json.error), r.text.slice(0, 160));

    // ---------- attach-json: caption link filter ----------
    const filesBefore = fs.readdirSync(uploadDir).length;
    r = await visitor.postJson(`/api/conversations/${id}/attach-json`, {
      fileName: 'photo.png', dataBase64: png.toString('base64'),
      voice: false, message: 'see https://spam.example/x',
    }, { headers: origin });
    check('attach-json: caption link refused, stored file removed',
      r.status === 400 && /Links are not allowed/.test(r.json.error)
      && fs.readdirSync(uploadDir).length === filesBefore, r.text.slice(0, 160));

    // ---------- multipart /upload still works ----------
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'photo.png');
    r = await visitor.req('POST', `/api/conversations/${id}/upload`,
      { body: form, headers: origin });
    check('upload: legacy multipart endpoint unchanged (201)',
      r.status === 201 && r.json.message.attachment.kind === 'image',
      r.text.slice(0, 160));

    // ---------- Active / History tabs + waiting colour ----------
    // conv is open + unjoined (waiting). Add a joined open chat and
    // a closed chat for the tab/row checks.
    const id2 = 'b'.repeat(32);
    await visitor.postJson(`/api/conversations/${id2}/messages`,
      { message: 'joined chat' }, { headers: origin });
    const convJoined = db.state.conversations[1];
    let { csrf } = await manager.csrfFrom(`/admin/conversations/${convJoined.id}`);
    await manager.postForm(`/admin/conversations/${convJoined.id}/join`,
      { _csrf: csrf, takeover: '0' }, jsonH);
    const id3 = 'c'.repeat(32);
    await visitor.postJson(`/api/conversations/${id3}/messages`,
      { message: 'history chat' }, { headers: origin });
    const convClosed = db.state.conversations[2];
    await visitor.postJson(`/api/conversations/${id3}/close`, {}, { headers: origin });

    r = await owner.get('/admin?status=open');
    check('tabs: Active + History primary tabs with counts, filter chips row gone',
      r.text.includes('data-filter-tab="open"') && r.text.includes('>Active')
      && r.text.includes('data-filter-tab="closed"') && r.text.includes('>History')
      && !r.text.includes('chat-secondary-tabs')
      && !r.text.includes('data-filter-tab="mine"')
      && !r.text.includes('data-filter-tab="unjoined"')
      && !r.text.includes('data-filter-tab="unread"')
      && r.text.includes('chat-primary-tabs'), r.text.slice(0, 200));
    check('waiting: unjoined open row is amber-marked with Waiting label',
      r.text.includes('class="is-waiting"') && r.text.includes('data-waiting="1"')
      && r.text.includes('Waiting — no agent yet'));
    const joinedRow = (r.text.match(new RegExp(
      '<li data-conversation-id="' + convJoined.id + '"[^>]*>')) || [''])[0];
    check('waiting: joined row has no waiting colour',
      joinedRow !== '' && !joinedRow.includes('is-waiting'), joinedRow);
    r = await owner.get('/admin?status=closed');
    const historyRow = (r.text.match(new RegExp(
      '<li data-conversation-id="' + convClosed.id + '"[^>]*>')) || [''])[0];
    check('history: closed chat listed under History, not waiting-coloured',
      historyRow !== '' && !historyRow.includes('is-waiting'), historyRow);
    r = await owner.get('/admin?status=open');
    check('history: closed chat absent from Active',
      !r.text.includes('data-conversation-id="' + convClosed.id + '"'));

    // Thread sidebar keeps History context + counts.
    r = await owner.get(`/admin/conversations/${convClosed.id}`);
    check('thread: closed thread sidebar is History with row highlighted + counts',
      r.text.includes('data-filter-tab="closed"')
      && /data-filter-tab="closed"[^>]*aria-current="true"/.test(r.text)
      && new RegExp('data-conversation-id="' + convClosed.id
        + '"[\\s\\S]{0,400}?class="is-active"').test(r.text)
      && !r.text.includes('chat-secondary-tabs'),
      JSON.stringify({
        tab: (r.text.match(/data-filter-tab="closed"[^>]*>/) || [''])[0],
        aria: /data-filter-tab="closed"[^>]*aria-current="true"/.test(r.text),
        row: (r.text.match(new RegExp('<li data-conversation-id="' + convClosed.id + '"[\\s\\S]{0,500}')) || [''])[0].slice(0, 300),
        chips: r.text.includes('chat-secondary-tabs'),
      }));
    check('thread: Reopen chat button shown, no cannot-be-reopened text, no Leave',
      r.text.includes('Reopen chat') && !r.text.includes('cannot be reopened')
      && /id="chat-leave-form" hidden/.test(r.text));

    // ---------- reopen flow ----------
    ({ csrf } = await manager.csrfFrom(`/admin/conversations/${convClosed.id}`));
    r = await manager.postForm(`/admin/conversations/${convClosed.id}/reopen`,
      { _csrf: csrf }, jsonH);
    check('reopen: closed -> open, reopening agent joined, closed fields cleared',
      r.status === 200 && r.json.status === 'open' && r.json.reopened === true
      && convClosed.status === 'open' && convClosed.joined_by_name === 'Mina Manager'
      && !convClosed.closed_by && !convClosed.closed_at, r.text.slice(0, 200));
    check('reopen: system line recorded in thread',
      db.state.messages.some((m) => m.conversation_id === convClosed.id
        && m.event_type === 'reopen' && m.message === 'Mina Manager reopened the chat'));
    r = await visitor.get(`/api/conversations/${id3}/messages`, { headers: origin });
    check('reopen: widget poll sees open again, no internal event leaked',
      r.json.status === 'open' && r.json.conversationId === convClosed.id
      && !r.json.messages.some((m) => /reopened the chat/.test(m.message)));
    r = await visitor.postJson(`/api/conversations/${id3}/messages`,
      { message: 'thanks, one more question' }, { headers: origin });
    check('reopen: customer can message the reopened chat', r.status === 201);
    r = await visitor.postJson(`/api/conversations/${id3}/attach-json`, {
      fileName: 'photo.png', dataBase64: png.toString('base64'),
      voice: false, message: '',
    }, { headers: origin });
    check('reopen: customer can attach in the reopened chat', r.status === 201);

    // Closed again -> attach-json refused 409; reopen via status twin.
    ({ csrf } = await manager.csrfFrom(`/admin/conversations/${convClosed.id}`));
    await manager.postForm(`/admin/conversations/${convClosed.id}/status`,
      { _csrf: csrf, status: 'closed' }, jsonH);
    r = await visitor.postJson(`/api/conversations/${id3}/attach-json`, {
      fileName: 'photo.png', dataBase64: png.toString('base64'),
      voice: false, message: '',
    }, { headers: origin });
    check('attach-json: closed chat refused 409 with closed flag',
      r.status === 409 && r.json.closed === true, r.text.slice(0, 160));
    r = await manager.postForm(`/admin/conversations/${convClosed.id}/status`,
      { _csrf: csrf, status: 'open' }, jsonH);
    check('reopen: status=open twin also reopens',
      r.status === 200 && convClosed.status === 'open');

    // ---------- newer chat supersedes older History thread ----------
    const id5 = 'e'.repeat(32);
    await visitor.postJson(`/api/conversations/${id5}/messages`,
      { message: 'first' }, { headers: origin });
    const convOld = db.state.conversations[db.state.conversations.length - 1];
    await visitor.postJson(`/api/conversations/${id5}/close`, {}, { headers: origin });
    await visitor.postJson(`/api/conversations/${id5}/new`, {}, { headers: origin });
    const mgrCsrf = (await manager.csrfFrom(`/admin/conversations/${convOld.id}`)).csrf;
    r = await manager.postForm(`/admin/conversations/${convOld.id}/reopen`,
      { _csrf: mgrCsrf }, jsonH);
    check('reopen: older thread refused when a newer chat exists',
      r.status === 409 && r.json.newerChat === true
      && /newer chat/.test(r.json.error) && convOld.status === 'closed',
      r.text.slice(0, 200));

    // ---------- rate limit shared with multipart ----------
    const id6 = 'f'.repeat(32);
    await visitor.postJson(`/api/conversations/${id6}/messages`,
      { message: 'rate limit test' }, { headers: origin });
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      r = await visitor.postJson(`/api/conversations/${id6}/attach-json`, {
        fileName: 'photo.png', dataBase64: png.toString('base64'),
        voice: false, message: '',
      }, { headers: origin });
      lastStatus = r.status;
    }
    check('attach-json: rate limit 429 after 10 files in a minute',
      lastStatus === 429 && /Too many files/.test(r.json.error),
      'last=' + lastStatus + ' ' + r.text.slice(0, 120));
    // ---------- blocked visitor: attach + reopen refused ----------
    const id4 = 'd'.repeat(32);
    await visitor.postJson(`/api/conversations/${id4}/messages`,
      { message: 'spam' }, { headers: origin });
    const convSpam = db.state.conversations[db.state.conversations.length - 1];
    const ownerCsrf = (await owner.csrfFrom(`/admin/conversations/${convSpam.id}`)).csrf;
    await owner.postForm(`/admin/conversations/${convSpam.id}/block`,
      { _csrf: ownerCsrf, blocked: '1' }, jsonH);
    r = await visitor.postJson(`/api/conversations/${id4}/attach-json`, {
      fileName: 'photo.png', dataBase64: png.toString('base64'),
      voice: false, message: '',
    }, { headers: origin });
    check('attach-json: blocked visitor refused 403',
      r.status === 403 && r.json.blocked === true, r.text.slice(0, 160));
    await visitor.postJson(`/api/conversations/${id4}/close`, {}, { headers: origin });
    r = await owner.postForm(`/admin/conversations/${convSpam.id}/reopen`,
      { _csrf: ownerCsrf }, jsonH);
    check('reopen: blocked visitor refused with clear message',
      r.status === 403 && r.json.blocked === true
      && /blocked/.test(r.json.error) && convSpam.status === 'closed',
      r.text.slice(0, 200));

  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failures:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
})().catch((e) => { console.error(e); process.exit(1); });
