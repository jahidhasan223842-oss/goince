// Chat cap fix + continuous ring + admin-style Settings tabs
// (fix/chat-capfix).
//
// 1. Size caps save EXACTLY as entered, together: photo 25 +
//    video 200 + voice 50 + file 100 (live bug: video stored as
//    entered minus the photo cap, e.g. 200 -> 175). Each cap is
//    parsed on its own, clamped only to its own range.
// 2. New-client ring plays CONTINUOUSLY (looped back-to-back,
//    no long gaps) until an agent joins; uploaded ring loops.
// 3. Settings tabs like the shop admin panel: clicking a tab
//    shows ONLY that group; Save still posts every tab's values
//    (hidden panels stay in the form, never wiped).
//
// Run:  node scripts/test-chat-capfix-ring-settings-tabs.js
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
const SECRET = 'test-chat-capfix-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-capfix-uploads');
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


const chatConfig = require('../chat-service/lib/chat-config');
const chatSounds = require('../chat-service/lib/chat-sounds');
const { createApp } = require('../chat-service/server');
const shopDb = { query: async () => { throw new Error('no shop db in capfix test'); } };
shopDb.execute = shopDb.query;

async function boot(db) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'capfix-test-session',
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

function capFieldValue(html, name) {
  const m = html.match(new RegExp('name="' + name + '" value="([^"]*)"'));
  return m ? m[1] : null;
}

(async () => {
  // ---------- 1. caps unit: exact, independent ----------
  const exact = chatConfig.sanitizeConfig({
    uploadMaxMb: '25', videoMaxMb: '200', audioMaxMb: '50', fileMaxMb: '100',
  });
  check('caps unit: 25/200/50/100 saved exactly together',
    exact.uploadMaxMb === 25 && exact.videoMaxMb === 200
    && exact.audioMaxMb === 50 && exact.fileMaxMb === 100,
    JSON.stringify([exact.uploadMaxMb, exact.videoMaxMb, exact.audioMaxMb, exact.fileMaxMb]));
  for (const [photo, video] of [[25, 199], [25, 100], [10, 200], [1, 1]]) {
    const c = chatConfig.sanitizeConfig({ uploadMaxMb: String(photo), videoMaxMb: String(video) });
    check(`caps unit: photo ${photo} does not change video ${video}`,
      c.uploadMaxMb === photo && c.videoMaxMb === video,
      JSON.stringify([c.uploadMaxMb, c.videoMaxMb]));
  }
  check('caps unit: each cap clamped only to its own range',
    chatConfig.cleanCapMb('999', 25, 25) === 25
    && chatConfig.cleanCapMb('999', 200, 200) === 200
    && chatConfig.cleanCapMb('0', 50, 50) === 1
    && chatConfig.cleanCapMb('abc', 100, 100) === 100);

  // ---------- 2. ring loop period unit ----------
  const classic = chatSounds.BUILTIN_SOUNDS.find((s) => s.id === 'classic-ring');
  check('ring: loop period is pattern + 150ms breath (no long gap)',
    chatSounds.ringLoopPeriodMs(classic) === 830
    && chatSounds.BUILTIN_SOUNDS.every((s) => chatSounds.ringLoopPeriodMs(s) <= 1700));
  const alertsEjs = read('chat-service/views/partials/alerts-script.ejs');
  check('ring: console loops continuously, upload loops, stop silences nodes',
    alertsEjs.includes('ringLoopPeriodSeconds')
    && alertsEjs.includes('playUpload(selection, true)')
    && alertsEjs.includes('audio.loop = !!loop')
    && alertsEjs.includes('n.gain.disconnect()')
    && !alertsEjs.includes('ringIntervalSeconds'));
  const settingsEjs = read('chat-service/views/settings.ejs');
  check('ring: Settings has no repeat-interval field, wording says continuously',
    !settingsEjs.includes('ring_interval_seconds')
    && settingsEjs.includes('plays continuously until someone joins'));

  // ---------- 3. settings sections source contract (tab pills removed) ----------
  check('sections: no tab pills row, panels + save bar present',
    !settingsEjs.includes('role="tablist"')
    && !settingsEjs.includes('data-settings-tab')
    && !settingsEjs.includes('chat-settings-tablist')
    && settingsEjs.includes('data-settings-panel="features"')
    && settingsEjs.includes('data-settings-panel="sounds"')
    && settingsEjs.includes('hidden sections keep their values')
    && settingsEjs.includes('hashchange'));
  const headEjs = read('chat-service/views/partials/head.ejs');
  check('sections: hidden panels display none, no tab pill CSS',
    headEjs.includes('[data-settings-panel][hidden]')
    && !headEjs.includes('.chat-settings-tab'));
  check('slim menubar: Settings is one direct link, no 14-item dropdown',
    headEjs.includes("href: '/admin/settings', linkLabel:")
    && !headEjs.includes("href: '/admin/settings#messages'")
    && !headEjs.includes('assign=mine'));
  check('settings nav lists every section inside the page (tawk.to style)',
    ['general', 'chat-widget', 'auto-reply', 'departments', 'triggers',
     'shortcuts', 'knowledge-base', 'faq', 'tickets', 'agents',
     'sounds', 'security', 'branding']
      .every((k) => settingsEjs.includes(`data-settings-nav="${k}"`))
    && settingsEjs.includes('data-panels="messages,inactivity,retention,email,delivery"')
    && settingsEjs.includes('data-settings-nav="live-chat-whatsapp" data-panels="onoff,hours"'));
  const qr = require('../chat-service/lib/chat-qr');
  const qrMatrix = qr.buildMatrix('otpauth://totp/Goince:owner@example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Goince');
  check('qr: otpauth matrix version/size + finder pattern',
    qrMatrix.version >= 5 && qrMatrix.size === qrMatrix.version * 4 + 17
    && qrMatrix.modules[0][0] && qrMatrix.modules[0][6] && !qrMatrix.modules[1][1]
    && qr.qrSvg('HELLO').includes('<svg'));

  // ---------- HTTP: save all four caps together, read back ----------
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

    async function saveSettings(caps, extra) {
      const { csrf } = await owner.csrf('/admin/settings');
      return owner.postForm('/admin/settings', {
        _csrf: csrf, greeting: 'Hello!', away_message: 'Away', expected_reply: 'soon',
        quick_chips: '', widget_language: 'en', proactive_message: '',
        proactive_product_message: 'Q?', proactive_delay_seconds: '20',
        uploads_enabled: '1', video_upload_enabled: '1', faq_enabled: '1',
        csat_enabled: '1', order_lookup_enabled: '1', alert_email: '',
        sounds_enabled: '1', ring_sound: 'builtin:classic-ring',
        message_sound: 'builtin:pop', widget_sound: 'builtin:marimba',
        sent_sound: 'builtin:soft-pop', sound_volume: '80', auto_open_enabled: '1',
        upload_max_mb: String(caps.photo), video_max_mb: String(caps.video),
        audio_max_mb: String(caps.voice), file_max_mb: String(caps.file),
        ...(extra || {}),
      });
    }
    async function readCaps() {
      const page = await owner.get('/admin/settings');
      return {
        photo: capFieldValue(page.text, 'upload_max_mb'),
        video: capFieldValue(page.text, 'video_max_mb'),
        voice: capFieldValue(page.text, 'audio_max_mb'),
        file: capFieldValue(page.text, 'file_max_mb'),
        html: page.text,
      };
    }

    r = await saveSettings({ photo: 25, video: 200, voice: 50, file: 100 });
    check('caps save: POST redirects saved', r.status === 302, String(r.status));
    let caps = await readCaps();
    check('caps read back: 25/200/50/100 exactly (not 200-25=175)',
      caps.photo === '25' && caps.video === '200'
      && caps.voice === '50' && caps.file === '100',
      JSON.stringify(caps));
    check('caps stored rows: videoMaxMb row is 200',
      db.state.settings.get('videoMaxMb') === '200'
      && db.state.settings.get('uploadMaxMb') === '25',
      JSON.stringify([...db.state.settings.entries()].filter(([k]) => /MaxMb/.test(k))));

    await saveSettings({ photo: 25, video: 199, voice: 49, file: 99 });
    caps = await readCaps();
    check('caps read back: 25/199/49/99 exactly',
      caps.photo === '25' && caps.video === '199'
      && caps.voice === '49' && caps.file === '99', JSON.stringify(caps));

    await saveSettings({ photo: 25, video: 100, voice: 50, file: 100 });
    caps = await readCaps();
    check('caps read back: video 100 with photo 25 (not 75)',
      caps.video === '100' && caps.photo === '25', JSON.stringify(caps));

    // Hidden-tab values survive: save with a changed greeting
    // (Messages tab) while caps (Features tab) stay as posted.
    await saveSettings({ photo: 25, video: 200, voice: 50, file: 100 },
      { greeting: 'Assalamu Alaikum!' });
    caps = await readCaps();
    check('tabs save: other-tab greeting + caps both persist',
      caps.html.includes('Assalamu Alaikum!') && caps.video === '200');

    // ---------- admin-panel shell on every console page ----------
    for (const [pathName, label] of [['/admin', 'inbox'], ['/admin/settings', 'settings'], ['/admin/reports', 'reports']]) {
      const shellPage = await owner.get(pathName);
      check(`admin shell: ${label} has admin menubar + drawer + breadcrumb + floating cards`,
        shellPage.text.includes('<header class="admin-topbar">')
        && shellPage.text.includes('id="admin-sidebar"')
        && shellPage.text.includes('admin-breadcrumb')
        && shellPage.text.includes('admin-profile-menu')
        && shellPage.text.includes('Waiting to join')
        && (label === 'settings' || !shellPage.text.includes('Saved replies'))
        && shellPage.text.includes('Chat Settings'));
    }
    const loginPage = await anon.get('/admin/login');
    check('admin shell: login page has no menubar/drawer',
      !loginPage.text.includes('<header class="admin-topbar">')
      && !loginPage.text.includes('id="admin-sidebar"'));
    const headSrc = read('chat-service/views/partials/head.ejs');
    check('admin shell: floating card panes + mobile drawer in CSS',
      headSrc.includes('.chat-inbox-list, .chat-thread, .chat-context, .chat-welcome')
      && headSrc.includes('border-radius: 12px; box-shadow: var(--admin-elev)')
      && headSrc.includes('.admin-sidebar { display: flex; flex-direction: column; position: fixed'));

    // ---------- sections behaviour in a DOM (hash-driven) ----------
    const page = await owner.get('/admin/settings');
    const dom = new JSDOM(page.text, {
      url: 'https://expert.goince.com/admin/settings',
      runScripts: 'dangerously',
      pretendToBeVisual: true,
    });
    const doc = dom.window.document;
    const visiblePanels = () => [...doc.querySelectorAll('[data-settings-panel]')]
      .filter((p) => !p.hidden).map((p) => p.getAttribute('data-settings-panel'));
    check('sections dom: no tab pills in page', !doc.querySelector('[data-settings-tab]'));
    check('sections dom: card grid landing on load (9 essential cards, no section open)',
      visiblePanels().length === 0
      && !!doc.getElementById('settings-nav')
      && doc.querySelectorAll("[data-settings-nav]").length === 23
      && doc.querySelectorAll('#settings-essential-cards [data-essential="1"]').length === 9
      && doc.getElementById('settings-advanced').hidden === true
      && doc.getElementById('settings-back').hidden === true,
      visiblePanels().join(','));
    dom.window.location.hash = '#messages';
    dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    check('sections dom: old #messages hash opens General section',
      visiblePanels().length > 0
      && visiblePanels().every((n) => ['messages', 'inactivity', 'retention', 'email', 'delivery'].includes(n))
      && doc.querySelector('[data-settings-nav="general"]').classList.contains('is-active'),
      visiblePanels().join(','));
    dom.window.location.hash = '#features';
    dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    check('sections dom: #features hash shows Chat Widget section',
      visiblePanels().every((n) => ['widget', 'widget-appearance', 'features', 'widget-behavior', 'widget-content', 'widget-profiles'].includes(n))
      && visiblePanels().includes('features')
      && doc.querySelector('[data-settings-nav="chat-widget"]').classList.contains('is-active'),
      visiblePanels().join(','));
    check('sections dom: cap fields still in form while other sections hidden',
      !!doc.querySelector('input[name="video_max_mb"]')
      && !!doc.querySelector('input[name="greeting"]')
      && doc.querySelector('input[name="video_max_mb"]').value === '200');
    dom.window.location.hash = '#sounds';
    dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    check('sections dom: #sounds hash shows only Sounds group',
      visiblePanels().length > 0
      && visiblePanels().every((n) => n === 'sounds'),
      visiblePanels().join(','));
    dom.window.close();

    // ---------- continuous ring behaviour in a DOM ----------
    const script = alertsEjs.slice(alertsEjs.indexOf('>') + 1, alertsEjs.lastIndexOf('</script>'));
    let oscStarts = 0;
    let disconnects = 0;
    const ringDom = new JSDOM(
      '<!DOCTYPE html><body><button id="chat-alert-toggle"></button></body>',
      { url: 'https://expert.goince.com/admin', runScripts: 'dangerously', pretendToBeVisual: true });
    const w = ringDom.window;
    w.localStorage.setItem('glc-admin-alerts', 'on');
    w.AudioContext = class {
      constructor() { this.state = 'running'; this.destination = {}; this._t0 = Date.now(); }
      get currentTime() { return (Date.now() - this._t0) / 1000; }
      resume() { return Promise.resolve(); }
      createOscillator() {
        return {
          type: 'sine', frequency: { value: 0 },
          connect() {}, start() { oscStarts++; }, stop() {},
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime() {}, exponentialRampToValueAtTime() {},
          },
          connect() {}, disconnect() { disconnects++; },
        };
      }
    };
    let joined = false;
    w.fetch = (url) => Promise.resolve({
      json: () => Promise.resolve(String(url).includes('sound-config')
        ? {
          soundsEnabled: true, ringSound: 'builtin:classic-ring',
          messageSound: 'builtin:pop', sentSound: 'builtin:soft-pop',
          soundVolume: 80, builtin: chatSounds.BUILTIN_SOUNDS, uploaded: [],
        }
        : {
          ok: true,
          conversations: [{
            id: 1, status: 'open', blocked: 0, unread_admin: 1,
            last_customer_message_id: 5, last_sender: 'customer',
            customer_name: 'Guest', last_message: 'hi',
            joined_agent_key: joined ? 'agent:1' : null,
            joined_by_name: joined ? 'Owner' : null,
          }],
        }),
    });
    w.eval(script);
    await sleep(1900);
    const startsWhileRinging = oscStarts;
    check('ring dom: unjoined chat rings continuously (multiple cycles, no 4s gap)',
      startsWhileRinging >= 6, 'oscStarts=' + startsWhileRinging);
    check('ring dom: state reports ringing',
      w.glcAdminAlerts._state().ringing === true);
    joined = true;
    w.glcAdminAlerts.stopRingNow();
    const startsAtStop = oscStarts;
    await sleep(900);
    check('ring dom: join stops ring immediately, scheduled notes silenced',
      oscStarts === startsAtStop && disconnects > 0
      && w.glcAdminAlerts._state().ringing === false,
      `starts ${startsAtStop}->${oscStarts} disconnects=${disconnects}`);
    ringDom.window.close();
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch((err) => { console.error(err); process.exit(1); });
