// Live typing preview (feat/chat-typing-preview).
//
// Owner ask (translated): "What the client is typing should be
// visible in real time." The widget sends the customer's unsent
// draft (debounced, capped); the agent console thread shows it
// live. Drafts are memory-only: never in the DB, transcript,
// export, search, stats, inbox payload or widget payloads.
//
// Run:  node scripts/test-chat-typing-preview.js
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
const SECRET = 'test-typing-preview-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-typing-preview-uploads');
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
    serviceSecret: SECRET, shopDb, sessionSecret: 'typing-preview-test-session',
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
  const chatConfig = require('../chat-service/lib/chat-config');
  const root = path.join(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

  // ---------- config units ----------
  check('config: typing preview defaults ON (owner asked for it)',
    chatConfig.DEFAULT_CONFIG.typingPreviewEnabled === true
    && chatConfig.sanitizeConfig({}).typingPreviewEnabled === true);
  check('config: toggle sanitises off and round-trips through settings rows',
    chatConfig.sanitizeConfig({ typingPreviewEnabled: false }).typingPreviewEnabled === false
    && chatConfig.configFromRows(
      chatConfig.configToRows(chatConfig.sanitizeConfig({ typingPreviewEnabled: false }))
        .map(([setting_key, setting_value]) => ({ setting_key, setting_value })))
      .typingPreviewEnabled === false);

  const db = makeDb();
  const webhooks = [];
  const { server, makeClient } = await boot(db, webhooks);
  const anon = makeClient();
  const owner = makeClient();
  const manager = makeClient();
  const jsonH = { headers: { Accept: 'application/json' } };
  const ident = 'd'.repeat(32);
  const ident2 = 'e'.repeat(32);
  const draftPost = (id, draft) => anon.postJson(`/api/conversations/${id}/typing`, { draft });
  try {
    await owner.login(SHOP_OWNER, SHOP_OWNER_PW);
    await manager.login(SHOP_MANAGER, SHOP_MANAGER_PW);
    let r = await anon.postJson(`/api/conversations/${ident}/messages`, {
      message: 'Hello, is this available?', name: 'Karim', phone: '01812345678',
    });
    check('setup: customer message lands', r.status === 201, r.text.slice(0, 120));
    const conv = db.state.conversations[0];

    r = await anon.get('/api/config');
    check('config: public config tells the widget the preview is on',
      r.json.config.typingPreviewEnabled === true);

    // ---------- draft shows in the console thread ----------
    r = await draftPost(ident, 'draft-secret-xyz what is the price');
    check('draft: sync accepted, never echoed back to the widget',
      r.status === 200 && r.json.ok === true && !r.text.includes('draft-secret-xyz'));
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('draft: fast poll returns the live draft + typing',
      r.json.enabled === true && r.json.customerTyping === true
      && r.json.customerDraft === 'draft-secret-xyz what is the price', r.text.slice(0, 160));
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('draft: thread messages poll carries the draft too',
      r.json.customerDraft === 'draft-secret-xyz what is the price'
      && r.json.typingPreviewEnabled === true);
    r = await manager.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('draft: an agent who has not joined can still read it (reading is allowed)',
      r.json.customerDraft === 'draft-secret-xyz what is the price');
    r = await owner.get(`/admin/conversations/${conv.id}`);
    check('draft: thread page first paint shows the preview above the composer',
      r.text.includes('id="chat-draft-preview"')
      && r.text.includes('Typing…')
      && r.text.includes('draft-secret-xyz what is the price'));

    // ---------- draft never leaks anywhere else ----------
    r = await owner.get('/admin/conversations.json?status=all&all=1');
    check('leak: inbox list keeps only the typing pill, no draft text or field',
      r.json.conversations[0].customerTyping === true
      && !('customerDraft' in r.json.conversations[0])
      && !r.text.includes('draft-secret-xyz'));
    r = await owner.get('/admin/conversations.json?status=all&q=draft-secret-xyz');
    check('leak: console search never finds an unsent draft',
      r.json.filteredCount === 0 && !r.text.includes('draft-secret-xyz'));
    r = await anon.get(`/api/conversations/${ident}/messages`);
    check('leak: widget message poll has no draft',
      !r.text.includes('draft-secret-xyz') && !('customerDraft' in r.json));
    r = await anon.get(`/api/conversations/${ident}/typing`);
    check('leak: widget typing answer is only the agent-typing flag',
      Object.keys(r.json).join(',') === 'typing' && !r.text.includes('draft-secret-xyz'));
    r = await anon.get(`/api/conversations/${ident}/transcript`);
    check('leak: customer transcript download has no draft',
      r.status === 200 && !r.text.includes('draft-secret-xyz'));
    r = await owner.get(`/admin/conversations/${conv.id}/export`);
    check('leak: agent export has no draft',
      r.status === 200 && !r.text.includes('draft-secret-xyz'));
    r = await owner.get('/admin/stats');
    check('leak: stats page has no draft', !r.text.includes('draft-secret-xyz'));
    check('leak: draft was never written to the chat DB',
      !JSON.stringify(db.state.messages).includes('draft-secret-xyz')
      && !JSON.stringify(db.state.conversations).includes('draft-secret-xyz')
      && ![...db.state.settings.values()].join(' ').includes('draft-secret-xyz'));

    // ---------- XSS: draft is text, never HTML ----------
    await sleep(230);
    const xss = '<img src=x onerror=alert(1)>xssdraft';
    await draftPost(ident, xss);
    r = await owner.get(`/admin/conversations/${conv.id}`);
    check('xss: thread page escapes the draft (no live img tag)',
      r.text.includes('&lt;img src=x onerror=alert(1)&gt;xssdraft')
      && !r.text.includes('<img src=x onerror'));
    const convEjs = read('chat-service/views/conversation.ejs');
    check('xss: console preview is filled with textContent only',
      convEjs.includes('draftTextEl.textContent = show ? draft :')
      && !/draftTextEl\.innerHTML/.test(convEjs));

    // Console jsdom: live poll renders the draft as inert text,
    // then clears when the server says the draft is gone.
    {
      const dom = new JSDOM(r.text, {
        url: 'https://expert.goince.com/admin/conversations/' + conv.id,
        runScripts: 'outside-only',
      });
      let liveDraft = xss;
      dom.window.fetch = (url) => {
        const u = String(url);
        const body = u.includes('/typing-preview')
          ? { enabled: true, customerTyping: !!liveDraft, customerDraft: liveDraft }
          : u.includes('conversations.json') ? { conversations: [] }
            : u.includes('/messages') ? { messages: [], customerTyping: !!liveDraft, customerDraft: liveDraft, typingPreviewEnabled: true, status: 'open', joined: null }
              : { ok: true };
        return Promise.resolve({ ok: true, status: 200, json: async () => body });
      };
      const scripts = [...dom.window.document.querySelectorAll('script')]
        .map((el) => el.textContent).filter((t) => t.trim());
      for (const code of scripts) {
        try { dom.window.eval(code); } catch (e) { /* alerts script extras */ }
      }
      await sleep(1100);
      const preview = dom.window.document.getElementById('chat-draft-preview');
      check('console jsdom: live poll shows the draft as plain text (no element created)',
        preview && preview.hidden === false
        && preview.textContent.includes(xss)
        && !preview.querySelector('img'),
        preview ? preview.textContent.slice(0, 120) : 'missing');
      liveDraft = null;
      await sleep(1400);
      check('console jsdom: preview clears when the draft is gone',
        preview.hidden === true
        && dom.window.document.getElementById('chat-draft-text').textContent === '');
      dom.window.close();
    }

    // ---------- cap, rate limit, erase ----------
    await sleep(230);
    await draftPost(ident, 'a'.repeat(600));
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('cap: draft preview is capped at 500 chars',
      r.json.customerDraft && r.json.customerDraft.length === 500);
    r = await draftPost(ident, 'too fast second sync');
    const afterFast = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('rate: a sync faster than the widget debounce is dropped, previous draft stands',
      afterFast.json.customerDraft.length === 500);
    await sleep(230);
    await draftPost(ident, 'paced sync lands');
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('rate: the next paced sync lands normally',
      r.json.customerDraft === 'paced sync lands');
    await draftPost(ident, '');
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('erase: clearing the draft clears preview and typing at once',
      r.json.customerDraft === null && r.json.customerTyping === false);

    // ---------- send clears; next-message draft survives ----------
    await draftPost(ident, 'final message here');
    r = await anon.postJson(`/api/conversations/${ident}/messages`, { message: 'final message here' });
    check('send: message lands', r.status === 201, r.text.slice(0, 120));
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('send: the sent message replaces the preview (draft cleared)',
      r.json.customerDraft === null);
    await sleep(230);
    await draftPost(ident, 'next question being typed');
    r = await anon.postJson(`/api/conversations/${ident}/messages`, { message: 'previous in-flight send' });
    const kept = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('send: a newer next-message draft is not wiped by an in-flight send',
      kept.json.customerDraft === 'next question being typed');
    await draftPost(ident, '');

    // ---------- owner toggle ----------
    await sleep(230);
    await draftPost(ident, 'before-off draft');
    let { page, csrf } = await owner.csrfFrom('/admin/settings');
    check('settings: toggle shown, checked, with the plain label',
      page.text.includes('Show what customers are typing (live preview)')
      && /name="typing_preview_enabled" value="1" checked/.test(page.text));
    r = await owner.postForm('/admin/settings',
      { _csrf: csrf, main_settings_present: '1', greeting: 'Hello!' });
    check('settings: turning the preview off saves', r.status === 302, String(r.status));
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('toggle off: held drafts are purged and the poll says disabled',
      r.json.enabled === false && r.json.customerDraft === null);
    r = await anon.get('/api/config');
    check('toggle off: public config tells the widget to stop sending',
      r.json.config.typingPreviewEnabled === false);
    await sleep(230);
    await draftPost(ident, 'sneaky draft while off');
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('toggle off: a draft sent anyway is never stored or shown',
      r.json.customerDraft === null && r.json.typingPreviewEnabled === false
      && !r.text.includes('sneaky draft while off'));
    ({ page, csrf } = await owner.csrfFrom('/admin/settings'));
    check('settings: toggle now renders unchecked',
      /name="typing_preview_enabled" value="1" >/.test(page.text)
      || /name="typing_preview_enabled" value="1"\s*>/.test(page.text));
    r = await owner.postForm('/admin/settings',
      { _csrf: csrf, main_settings_present: '1', greeting: 'Hello!', typing_preview_enabled: '1' });
    check('settings: turning the preview back on saves', r.status === 302);
    await sleep(230);
    await draftPost(ident, 'back on draft');
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('toggle on: drafts flow again', r.json.customerDraft === 'back on draft');

    // ---------- blocked visitor ----------
    ({ csrf } = await owner.csrfFrom(`/admin/conversations/${conv.id}`));
    r = await owner.postForm(`/admin/conversations/${conv.id}/block`,
      { _csrf: csrf, blocked: '1' }, jsonH);
    check('block: visitor blocked', r.status === 200 && r.json.blocked === true);
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('block: draft preview cleared on block',
      r.json.customerDraft === null && r.json.customerTyping === false);
    await sleep(230);
    await draftPost(ident, 'blocked draft attempt');
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('block: blocked visitor drafts are ignored',
      r.json.customerDraft === null && !r.text.includes('blocked draft attempt'));
    ({ csrf } = await owner.csrfFrom(`/admin/conversations/${conv.id}`));
    r = await owner.postForm(`/admin/conversations/${conv.id}/block`,
      { _csrf: csrf, blocked: '0' }, jsonH);
    check('block: visitor unblocked again', r.status === 200 && r.json.blocked === false);

    // ---------- delete clears ----------
    r = await anon.postJson(`/api/conversations/${ident2}/messages`, { message: 'second chat' });
    const conv2 = db.state.conversations.find((c) => c.chat_identifier === ident2);
    await draftPost(ident2, 'draft in doomed chat');
    ({ csrf } = await owner.csrfFrom(`/admin/conversations/${conv2.id}`));
    r = await owner.postForm(`/admin/conversations/${conv2.id}/join`, { _csrf: csrf }, jsonH);
    check('delete setup: owner joins second chat', r.status === 200 && r.json.ok === true, r.text.slice(0, 120));
    ({ csrf } = await owner.csrfFrom(`/admin/conversations/${conv2.id}`));
    r = await owner.postForm(`/admin/conversations/${conv2.id}/delete`, { _csrf: csrf }, jsonH);
    check('delete: conversation deleted', r.status === 200 && r.json.ok === true);
    r = await owner.get(`/admin/conversations/${conv2.id}/typing-preview`);
    check('delete: no draft survives deletion', r.json.customerDraft === null);

    // ---------- closed chat ----------
    await sleep(230);
    await draftPost(ident, 'draft before close');
    r = await anon.postJson(`/api/conversations/${ident}/close`, {});
    check('close: customer closes the chat', r.status === 200, r.text.slice(0, 120));
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('close: preview cleared on close',
      r.json.customerDraft === null && r.json.customerTyping === false);
    await sleep(230);
    await draftPost(ident, 'draft after close');
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('close: drafts for a closed chat are ignored',
      r.json.customerDraft === null && !r.text.includes('draft after close'));

    // ---------- idle expiry (short-TTL instance) ----------
    {
      const db2 = makeDb();
      const webhooks2 = [];
      const short = await boot(db2, webhooks2, { draftTtlMs: 300, typingTtlMs: 300 });
      try {
        const anon2 = short.makeClient();
        const owner2 = short.makeClient();
        await owner2.login(SHOP_OWNER, SHOP_OWNER_PW);
        await anon2.postJson(`/api/conversations/${ident}/messages`, { message: 'hi' });
        const convB = db2.state.conversations[0];
        await anon2.postJson(`/api/conversations/${ident}/typing`, { draft: 'idle draft' });
        let rr = await owner2.get(`/admin/conversations/${convB.id}/typing-preview`);
        check('idle: draft visible while fresh', rr.json.customerDraft === 'idle draft');
        await sleep(450);
        rr = await owner2.get(`/admin/conversations/${convB.id}/typing-preview`);
        check('idle: draft expires after the idle TTL (~10s live)',
          rr.json.customerDraft === null && rr.json.customerTyping === false);
      } finally {
        short.server.close();
      }
    }

    // ---------- widget jsdom: debounce, clear, toggle ----------
    const widget = read('public/js/live-chat.js');
    const widgetEjs = read('views/partials/live-chat-widget.ejs');
    async function widgetDom(previewOn) {
      const dom = new JSDOM(
        `<!DOCTYPE html><body>${widgetEjs.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<%[\s\S]*?%>/g, 'Goince')}</body>`,
        { url: 'https://goince.com/product/9', runScripts: 'outside-only' });
      const calls = [];
      dom.window.fetch = (url, opts) => {
        calls.push({ url: String(url), opts });
        const body = String(url).includes('/api/config')
          ? { config: { greeting: 'Hi', online: true, widgetLanguage: 'en', csatEnabled: true, uploadsEnabled: true, faqs: [], typingPreviewEnabled: previewOn } }
          : String(url).includes('/messages')
            ? { messages: [], status: 'open', conversationId: 7, profile: null }
            : { ok: true };
        return Promise.resolve({ ok: true, status: 200, json: async () => body });
      };
      dom.window.eval(widget);
      await sleep(80);
      const input = dom.window.document.getElementById('glc-input');
      const type = (value) => {
        input.value = value;
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      };
      const draftCalls = () => calls
        .filter((c) => c.url.includes('/typing') && c.opts && c.opts.body
          && JSON.parse(c.opts.body).draft !== undefined)
        .map((c) => JSON.parse(c.opts.body).draft);
      return { dom, calls, type, draftCalls };
    }
    {
      const { dom, type, draftCalls } = await widgetDom(true);
      type('hello');
      await sleep(300);
      type('hello there');
      await sleep(300);
      check('widget: draft sync is debounced (nothing sent mid-typing burst)',
        draftCalls().length === 0, JSON.stringify(draftCalls()));
      await sleep(450);
      check('widget: latest draft sent after the debounce pause',
        JSON.stringify(draftCalls()) === JSON.stringify(['hello there']),
        JSON.stringify(draftCalls()));
      type('');
      await sleep(60);
      check('widget: erasing syncs the clear at once',
        draftCalls()[draftCalls().length - 1] === '', JSON.stringify(draftCalls()));
      type('x'.repeat(600));
      await sleep(700);
      const last = draftCalls()[draftCalls().length - 1];
      check('widget: draft sent is capped at 500 chars', last && last.length === 500);
      dom.window.close();
    }
    {
      const { dom, type, draftCalls } = await widgetDom(false);
      type('never sent draft');
      await sleep(800);
      check('widget: owner toggle off = widget never sends the draft',
        draftCalls().length === 0, JSON.stringify(draftCalls()));
      dom.window.close();
    }
    check('widget: failed draft sync is silent and retries on next change (source)',
      widget.includes('lastDraftSentText = null')
      && widget.includes('queueDraftSync()')
      && widget.includes("JSON.stringify({ draft: text })"));
    check('console: fast poll is lightweight and pauses when hidden/closed (source)',
      convEjs.includes('/typing-preview')
      && convEjs.includes("document.visibilityState === 'hidden'")
      && convEjs.includes('scheduleDraftPoll(800)'));
    check('agent draft preview was NOT built (not requested)',
      !convEjs.includes('draft: input.value')
      && !read('chat-service/server.js').includes('agentDraft'));
  } finally {
    server.close();
  }
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
