// Chat batch 2 (feat/chat-batch2-livepage-sounds-settings):
// live current page, close both ways + reopen + agent message,
// auto-open minimized widget, per-event sounds (18 built-ins,
// volume, uploads), attachment preview before send (batch 3
// superseded batch-2 direct send; expectations updated),
// copy-paste photo both sides, settings tidy.
//
// Boots the real chat service on an in-memory DB + widget jsdom.
//
// Run:  node scripts/test-chat-batch2-livepage-sounds.js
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
const SECRET = 'test-chat-batch2-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-batch2-uploads');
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
    serviceSecret: SECRET, shopDb, sessionSecret: 'chat-batch2-test-session',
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
  const widgetJs = read('public/js/live-chat.js');
  const widgetEjs = read('views/partials/live-chat-widget.ejs');
  const threadEjs = read('chat-service/views/conversation.ejs');
  const settingsEjs = read('chat-service/views/settings.ejs');
  const alertsEjs = read('chat-service/views/partials/alerts-script.ejs');

  // ---------- 4. sound library ----------
  check('sounds: at least 16 built-in tones, all with notes',
    chatSounds.BUILTIN_SOUNDS.length >= 16
    && chatSounds.BUILTIN_SOUNDS.every((s) => s.id && s.name && s.notes.length >= 1),
    String(chatSounds.BUILTIN_SOUNDS.length));
  check('sounds: ids unique, defaults exist in library',
    new Set(chatSounds.BUILTIN_IDS).size === chatSounds.BUILTIN_IDS.length
    && chatSounds.BUILTIN_IDS.includes(chatSounds.DEFAULT_WIDGET_SOUND.replace('builtin:', ''))
    && chatSounds.BUILTIN_IDS.includes(chatSounds.DEFAULT_SENT_SOUND.replace('builtin:', '')));
  check('sounds: none selection valid, junk falls back',
    chatSounds.cleanSoundSelection('none', 'builtin:pop') === 'none'
    && chatSounds.cleanSoundSelection('builtin:nope', 'builtin:pop') === 'builtin:pop');
  let d = chatSounds.decideAlerts(
    [{ id: 1, status: 'open', joined_agent_key: 'agent:2', last_customer_message_id: 12, last_sender: 'admin' }],
    { 1: 11 });
  check('sounds: customer message sounds even if agent replied in same poll',
    d.messageSoundFor.length === 1 && d.ring === false);
  check('sounds: alerts script mirrors decide + volume + sent pop + stagger',
    alertsEjs.includes('var isNewCustomer = idMarker ? true')
    && alertsEjs.includes('cfg.soundVolume')
    && alertsEjs.includes('sent: function')
    && alertsEjs.includes('Math.min(3, decision.messageFor.length)'));

  // ---------- 5/6. preview-before-send + paste (source contracts;
  // batch 3 superseded direct send) ----------
  check('preview: widget preview bar + stage + Send/Cancel, no caption field',
    widgetEjs.includes('glc-attach-preview')
    && widgetJs.includes('function stageWidgetFile')
    && widgetJs.includes('function sendWidgetFile')
    && !widgetEjs.includes('glc-attach-caption'));
  check('preview: console preview bar + stage + Stop recording',
    threadEjs.includes('chat-attach-preview')
    && threadEjs.includes('function stageChatFile')
    && threadEjs.includes('function sendChatFile')
    && threadEjs.includes('Stop recording'));
  check('paste: widget composer + anywhere-while-open, items fallback',
    widgetJs.includes('function pasteFileFromEvent')
    && widgetJs.includes("input.addEventListener('paste'")
    && widgetJs.includes("document.addEventListener('paste'")
    && widgetJs.includes('getAsFile'));
  check('paste: console composer + anywhere on thread, items fallback',
    threadEjs.includes('function pasteFileFromEvent')
    && threadEjs.includes("input.addEventListener('paste'")
    && threadEjs.includes("document.addEventListener('paste'")
    && threadEjs.includes('getAsFile'));
  check('drag-drop kept both sides',
    widgetJs.includes("panel.addEventListener('drop'")
    && threadEjs.includes("composerEl.addEventListener('drop'"));

  // ---------- 1/3. live page + auto-open (source contracts) ----------
  check('live page: widget reports path+title, heartbeat, navigation',
    widgetJs.includes("'/page'")
    && widgetJs.includes('function reportCurrentPage')
    && widgetJs.includes("window.addEventListener('popstate'")
    && widgetJs.includes('currentPage: window.location.pathname'));
  check('auto-open: widget baseline guard + toggle + sound on new agent message',
    widgetJs.includes('pollBaselineDone')
    && widgetJs.includes('autoOpenEnabled')
    && widgetJs.includes("playWidgetSound('widget')")
    && widgetJs.includes("playWidgetSound('sent')"));
  check('settings: grouped sections render in source, no tab pills row',
    !settingsEjs.includes('chat-settings-tablist')
    && settingsEjs.includes('data-settings-panel="sounds"')
    && ['messages', 'hours', 'widget', 'features', 'email', 'sounds', 'agents', 'canned', 'faq']
      .every((k) => settingsEjs.includes(`data-settings-section="${k}"`)));
  check('settings: per-event sound pickers + volume + auto-open toggle',
    ['ring_sound', 'message_sound', 'widget_sound', 'sent_sound']
      .every((n) => settingsEjs.includes(`name: '${n}'`))
    && ['sound_volume', 'auto_open_enabled']
      .every((n) => settingsEjs.includes(`name="${n}"`))
    && settingsEjs.includes('data-preview-sound'));
  const schema = require('../chat-service/lib/schema');
  check('schema: current_page columns in guarded migration',
    ['current_page VARCHAR', 'current_page_title VARCHAR', 'current_page_at DATETIME']
      .every((c) => schema.SCHEMA_STATEMENTS.some((s) => s.includes(c))));

  // ---------- end-to-end over HTTP ----------
  const db = makeDb();
  const webhooks = [];
  const { server, makeClient } = await boot(db, webhooks);
  try {
    const visitor = makeClient();
    const owner = makeClient();
    const manager = makeClient();
    await owner.login(SHOP_OWNER, SHOP_OWNER_PW);
    await manager.login(SHOP_MANAGER, SHOP_MANAGER_PW);

    // Config defaults: auto-open ON, widget/sent sounds with notes.
    let r = await visitor.get('/api/config', { headers: origin });
    check('config: auto-open default ON, widget+sent sounds shipped with notes',
      r.json.config.autoOpenEnabled === true
      && r.json.config.sounds.enabled === true
      && r.json.config.sounds.widget.selection === chatSounds.DEFAULT_WIDGET_SOUND
      && Array.isArray(r.json.config.sounds.widget.notes)
      && r.json.config.sounds.sent.selection === chatSounds.DEFAULT_SENT_SOUND
      && r.json.config.sounds.volume === 80,
      JSON.stringify(r.json.config.sounds));

    // Customer starts a chat from a product page.
    const id = 'a'.repeat(32);
    r = await visitor.postJson(`/api/conversations/${id}/messages`,
      { message: 'hello, price?', page: '/product/7?token=secret', pageTitle: 'Sewing Machine' },
      { headers: origin });
    check('live page: first message accepted', r.status === 201, r.text.slice(0, 160));
    const conv = db.state.conversations[0];
    check('live page: query string stripped, path+title stored',
      conv.current_page === '/product/7'
      && conv.current_page_title === 'Sewing Machine'
      && !!conv.current_page_at
      && !JSON.stringify(conv).includes('token=secret'),
      JSON.stringify({ p: conv.current_page, t: conv.current_page_title }));

    // Navigation report updates the live page.
    r = await visitor.postJson(`/api/conversations/${id}/page`,
      { page: '/cart?coupon=XYZ', pageTitle: 'Your Cart',
        visitedPages: [{ title: 'Your Cart', path: '/cart', ts: Date.now() }] },
      { headers: origin });
    check('live page: navigation report tracked, query stripped',
      r.json.tracked === true && r.json.currentPage.path === '/cart'
      && r.json.currentPage.title === 'Your Cart' && !!r.json.currentPage.at,
      r.text.slice(0, 200));
    check('live page: stored row follows navigation',
      conv.current_page === '/cart' && conv.last_page === '/cart');
    // Browsing with no conversation never creates one.
    const before = db.state.conversations.length;
    r = await visitor.postJson(`/api/conversations/${'9'.repeat(32)}/page`,
      { page: '/product/1', pageTitle: 'X' }, { headers: origin });
    check('live page: unknown visitor not tracked, no chat created',
      r.json.tracked === false && db.state.conversations.length === before);

    // Console surfaces: list JSON, thread page, fast poll.
    r = await owner.get('/admin/conversations.json?status=all&all=1');
    const row = r.json.conversations.find((c) => c.id === conv.id);
    check('live page: console list row carries currentPage',
      !!row && row.currentPage && row.currentPage.path === '/cart'
      && row.currentPage.title === 'Your Cart');
    r = await owner.get('/admin?status=open');
    check('live page: inbox row shows Now viewing with freshness',
      r.text.includes('data-now-viewing') && r.text.includes('Now viewing:')
      && r.text.includes('Your Cart') && r.text.includes('/cart'));
    r = await owner.get(`/admin/conversations/${conv.id}`);
    check('live page: thread bar + context show Now viewing',
      r.text.includes('id="chat-now-viewing"') && r.text.includes('Now viewing:')
      && r.text.includes('id="chat-context-now-viewing"')
      && r.text.includes('Your Cart (/cart)'));
    r = await owner.get(`/admin/conversations/${conv.id}/typing-preview`);
    check('live page: fast poll carries currentPage',
      r.json.currentPage && r.json.currentPage.path === '/cart');
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('live page: thread messages poll carries currentPage',
      r.json.currentPage && r.json.currentPage.path === '/cart');

    // Widget poll carries the auto-open flag.
    r = await visitor.get(`/api/conversations/${id}/messages`, { headers: origin });
    check('auto-open: flag rides widget poll (default ON)',
      r.json.autoOpenEnabled === true && r.json.status === 'open');

    // ---------- 2. close both ways + reopen + agent message ----------
    let { csrf } = await manager.csrfFrom(`/admin/conversations/${conv.id}`);
    await manager.postForm(`/admin/conversations/${conv.id}/join`,
      { _csrf: csrf, takeover: '0' }, jsonH);
    r = await manager.postForm(`/admin/conversations/${conv.id}/reply`,
      { _csrf: csrf, message: 'Hello! How can I help?', note: '0' }, jsonH);
    check('close/reopen: agent reply lands', r.status === 200 && r.json.ok === true, r.text.slice(0, 160));
    // Agent closes -> widget sees closed.
    r = await manager.postForm(`/admin/conversations/${conv.id}/status`,
      { _csrf: csrf, status: 'closed' }, jsonH);
    check('close: agent close succeeds', r.status === 200 && conv.status === 'closed');
    r = await visitor.get(`/api/conversations/${id}/messages`, { headers: origin });
    check('close: widget poll sees agent-side close',
      r.json.status === 'closed' && r.json.closedBy === 'agent');
    // Reopen from History -> agent message -> widget sees it, open.
    ({ csrf } = await manager.csrfFrom(`/admin/conversations/${conv.id}`));
    r = await manager.postForm(`/admin/conversations/${conv.id}/reopen`, { _csrf: csrf }, jsonH);
    check('reopen: History reopen succeeds, agent joined',
      r.status === 200 && conv.status === 'open' && !!conv.joined_by_name);
    r = await manager.postForm(`/admin/conversations/${conv.id}/reply`,
      { _csrf: csrf, message: 'We are back — still need help?', note: '0' }, jsonH);
    check('reopen: agent message after reopen lands', r.status === 200 && r.json.ok === true);
    r = await visitor.get(`/api/conversations/${id}/messages`, { headers: origin });
    check('reopen: widget sees reopened chat + agent message (auto-open case)',
      r.json.status === 'open'
      && r.json.messages.some((m) => m.sender === 'admin' && /still need help/.test(m.message)));
    // Customer ends -> console sees closed.
    r = await visitor.postJson(`/api/conversations/${id}/close`, {}, { headers: origin });
    check('close: customer End chat succeeds', r.status === 200 && conv.status === 'closed');
    r = await owner.get(`/admin/conversations/${conv.id}/messages`);
    check('close: console thread poll sees customer-side close',
      r.json.status === 'closed' && r.json.closedBy === 'customer');

    // ---------- settings save: sounds per event + auto-open off ----------
    ({ csrf } = await owner.csrfFrom('/admin/settings'));
    r = await owner.get('/admin/settings');
    check('settings page: sections + 4 sound pickers + previews render, no tab pills',
      !r.text.includes('chat-settings-tablist')
      && r.text.includes('/admin/settings#sounds')
      && r.text.includes('data-settings-section="sounds"')
      && r.text.includes('name="widget_sound"') && r.text.includes('name="sent_sound"')
      && r.text.includes('name="sound_volume"') && r.text.includes('name="auto_open_enabled"')
      && (r.text.match(/data-preview-sound=/g) || []).length >= 4
      && r.text.includes('Marimba') && r.text.includes('Wind chime'));
    const settingsForm = {
      _csrf: csrf, greeting: 'Hello!', away_message: 'Away', expected_reply: 'soon',
      quick_chips: '', widget_language: 'en', proactive_message: '', proactive_product_message: 'Q?',
      proactive_delay_seconds: '20', upload_max_mb: '5', video_upload_enabled: '1', video_max_mb: '20',
      uploads_enabled: '1', faq_enabled: '1', csat_enabled: '1', order_lookup_enabled: '1',
      typing_preview_enabled: '1', alert_email: '',
      sounds_enabled: '1', ring_sound: 'builtin:doorbell', message_sound: 'builtin:crystal',
      widget_sound: 'builtin:music-box', sent_sound: 'none', sound_volume: '55',
      ring_interval_seconds: '6',
      // auto_open_enabled absent = owner turned it OFF
    };
    r = await owner.postForm('/admin/settings', settingsForm);
    check('settings save: redirects saved', r.status === 302, String(r.status));
    r = await owner.get('/admin/sound-config.json');
    check('sounds: per-event selections + volume persist for console',
      r.json.ringSound === 'builtin:doorbell' && r.json.messageSound === 'builtin:crystal'
      && r.json.widgetSound === 'builtin:music-box' && r.json.sentSound === 'none'
      && r.json.soundVolume === 55 && r.json.autoOpenEnabled === false
      && r.json.builtin.length >= 16,
      JSON.stringify({ w: r.json.widgetSound, s: r.json.sentSound, v: r.json.soundVolume }));
    r = await visitor.get('/api/config', { headers: origin });
    check('config: owner choices reach widget (music-box, sent none, vol 55, auto-open off)',
      r.json.config.autoOpenEnabled === false
      && r.json.config.sounds.widget.selection === 'builtin:music-box'
      && r.json.config.sounds.sent.selection === 'none'
      && r.json.config.sounds.volume === 55);
    // Turn auto-open back on.
    ({ csrf } = await owner.csrfFrom('/admin/settings'));
    await owner.postForm('/admin/settings', { ...settingsForm, _csrf: csrf, auto_open_enabled: '1' });
    r = await visitor.get('/api/config', { headers: origin });
    check('auto-open: toggle back ON reaches widget', r.json.config.autoOpenEnabled === true);

    // Uploaded sound chosen for widget: public file URL in config.
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)]);
    const form = new FormData();
    form.append('name', 'My widget tone');
    form.append('file', new Blob([mp3], { type: 'audio/mpeg' }), 'tone.mp3');
    ({ csrf } = await owner.csrfFrom('/admin/settings'));
    r = await owner.req('POST', `/admin/settings/sounds/upload?_csrf=${csrf}`,
      { headers: { Accept: 'application/json' }, body: form });
    check('sounds: upload still works', r.status === 200 && r.json.ok === true, r.text.slice(0, 160));
    const uploadedSelection = r.json.sound.selection;
    ({ csrf } = await owner.csrfFrom('/admin/settings'));
    await owner.postForm('/admin/settings',
      { ...settingsForm, _csrf: csrf, auto_open_enabled: '1', widget_sound: uploadedSelection });
    r = await visitor.get('/api/config', { headers: origin });
    check('sounds: uploaded widget sound ships public URL to widget',
      r.json.config.sounds.widget.selection === uploadedSelection
      && /^\/sounds\/file\/[a-f0-9]{32}\.mp3$/.test(r.json.config.sounds.widget.url || ''),
      JSON.stringify(r.json.config.sounds.widget));
    const anon = makeClient();
    r = await anon.get(r.json.config.sounds.widget.url);
    check('sounds: widget sound file plays without console login',
      r.status === 200 && /audio\/mpeg/.test(r.headers.get('content-type') || ''));
    r = await anon.get('/sounds/file/not-a-sound.mp3');
    check('sounds: junk sound name refused', r.status === 404);
  } finally {
    server.close();
  }

  // ---------- widget jsdom: auto-open, sound, direct paste send ----------
  {
    const html = widgetEjs.replace(/<%[\s\S]*?%>/g, 'https://expert.goince.com');
    const dom = new JSDOM('<!DOCTYPE html><body>' + html + '</body>',
      { url: 'https://www.goince.com/product/7', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    let pollMessages = [{ id: 1, sender: 'customer', message: 'hi', created_at: new Date().toISOString() }];
    const calls = [];
    w.fetch = (url, opts) => {
      calls.push({ url: String(url), method: (opts && opts.method) || 'GET', body: opts && opts.body });
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => (String(url).includes('/api/config')
          ? { ok: true, config: { uploadsEnabled: true, greeting: 'Hi', autoOpenEnabled: true,
              sounds: { enabled: true, volume: 80,
                widget: { selection: 'builtin:marimba', notes: [[659, 0, 0.2, 'triangle']] },
                sent: { selection: 'builtin:soft-pop', notes: [[740, 0, 0.07, 'sine']] } } } }
          : String(url).includes('/attach-json')
            ? { ok: true, message: { id: 99, sender: 'customer', message: '', created_at: new Date().toISOString() } }
            : String(url).includes('/page')
              ? { ok: true, tracked: true }
              : { messages: pollMessages, status: 'open', conversationId: 5, autoOpenEnabled: true, profile: null }),
      });
    };
    let tonesPlayed = 0;
    w.AudioContext = class {
      constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      resume() { return Promise.resolve(); }
      createOscillator() { tonesPlayed++; return { type: '', frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    };
    w.eval(widgetJs);
    await sleep(60);
    const panel = w.document.getElementById('glc-panel');
    check('widget jsdom: history on first load does not auto-open',
      !panel.classList.contains('glc-open'));
    check('widget jsdom: live page reported for existing conversation',
      calls.some((c) => c.url.includes('/page') && JSON.parse(c.body).page === '/product/7'));
    // Agent message arrives while minimized -> auto-open + sound.
    pollMessages = [{ id: 2, sender: 'admin', message: 'Hello!', created_at: new Date().toISOString() }];
    await w.GoinceLiveChat.refresh();
    // Sound plays after the cross-tab claim settles (~180ms,
    // fix/chat-sync-notify) so several shop tabs sound once.
    await sleep(300);
    check('widget jsdom: new agent message auto-opens minimized widget',
      panel.classList.contains('glc-open'));
    check('widget jsdom: widget sound played for agent message', tonesPlayed >= 1,
      String(tonesPlayed));
    // Paste a photo into composer -> preview first, then Send.
    const input = w.document.getElementById('glc-input');
    const file = new w.File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
    const paste = new w.Event('paste', { bubbles: true, cancelable: true });
    paste.clipboardData = { files: [file], items: [] };
    input.dispatchEvent(paste);
    await sleep(40);
    const previewBar = w.document.getElementById('glc-attach-preview');
    check('widget jsdom: pasted photo shows preview, nothing sent yet',
      !!previewBar && !previewBar.hidden
      && !calls.some((c) => c.url.includes('/attach-json')));
    w.document.getElementById('glc-attach-send').click();
    await sleep(40);
    const upload = calls.find((c) => c.url.includes('/attach-json'));
    check('widget jsdom: preview Send uploads via attach-json, preview hides',
      !!upload && JSON.parse(upload.body).fileName === 'shot.png'
      && previewBar.hidden);
    dom.window.close();
  }

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
