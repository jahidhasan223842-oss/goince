// Chat agents, join + ring sounds, custom sounds, video upload
// (feat/chat-agents-join-sounds-video).
//
// Owner ask: photo AND video sending from the website; a sound that
// rings until someone joins a new chat; a reminder when another
// agent already joined; a normal message sound for later messages;
// multiple agents the owner adds himself; built-in sounds plus his
// own uploads, switchable any time.
//
// Boots the real chat service on an in-memory DB and checks, over
// HTTP: agent CRUD + permissions + last-active/last-owner guards,
// shop Chat Login migration/set/clear preserving other agents,
// join/lock-until-joined/collision 409/takeover/leave/reopen-unjoined,
// system events never reaching the widget/transcript, sound
// defaults/upload sniffing/delete fallback/ring decision logic,
// and MP4/WebM sniffing, MOV refusal, separate caps, range serving.
//
// Run:  node scripts/test-chat-agents-join-sounds-video.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const SECRET = 'test-agents-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

// ---------- in-memory chat DB ----------
function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
  };
  function applySet(row, setClause, params) {
    // Split assignments on commas outside parentheses.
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
      if (expr === '?') { row[col] = params[pi++]; }
      else if (/^NOW\(\)$/i.test(expr)) row[col] = new Date();
      else if (/^NULL$/i.test(expr)) row[col] = null;
      else if (/^'[^']*'$/.test(expr)) row[col] = expr.slice(1, -1);
      else if (/^-?\d+$/.test(expr)) row[col] = Number(expr);
      else if (/^COALESCE\(\?,\s*[a-z_]+\)$/i.test(expr)) { const v = params[pi++]; if (v !== null && v !== undefined) row[col] = v; }
      else if (/^COALESCE\(NULLIF\([a-z_]+,\s*''\),\s*\?\)$/i.test(expr)) { const v = params[pi++]; if (!row[col]) row[col] = v; }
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
      else if ((m = c.match(/^COALESCE\(([a-z_]+), ''\) = ''$/i))) { if (row[m[1]] !== null && row[m[1]] !== undefined && row[m[1]] !== '') return false; }
      else if ((m = c.match(/^([a-z_]+) = '([^']*)'$/i))) { if (String(row[m[1]] || '') !== m[2]) return false; }
      else if ((m = c.match(/^([a-z_]+) = (\d+)$/i))) { if (Number(row[m[1]] || 0) !== Number(m[2])) return false; }
      // ORDER BY / LIMIT tails and anything else: ignore
    }
    return true;
  }
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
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
      return [[...st.canned].map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.nextCanned++, title: p[0], body: p[1], sort_order: p[2] };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) {
      return [[...st.faqs].map((r) => ({ ...r }))];
    }
    // agents
    if (s.includes('FROM chat_admin_users')) {
      if (s.startsWith('SELECT')) return [st.agents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_admin_users (email, password, name, is_active, is_owner, shop_managed)')) {
      const row = { id: st.nextAgent++, email: p[0], password: p[1], name: p[2], is_active: 1, is_owner: p[3] !== undefined ? (s.includes(', 1, 1)') ? 1 : 0) : 0, shop_managed: 0, created_at: new Date() };
      // values are literals in SQL for flags: parse them
      const lit = s.match(/VALUES \(\?, \?, \?, (\d), (\d), (\d)\)/);
      if (lit) { row.is_active = Number(lit[1]); row.is_owner = Number(lit[2]); row.shop_managed = Number(lit[3]); }
      st.agents.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_admin_users (email, password)')) {
      const row = { id: st.nextAgent++, email: p[0], password: p[1] };
      st.agents.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_admin_users SET')) {
      const setClause = s.slice('UPDATE chat_admin_users SET'.length).split(/ WHERE /i)[0];
      let affected = 0;
      for (const row of st.agents) {
        const probe = { ...row };
        const used = applySet(probe, setClause, p);
        if (whereMatches(row, s, p, used)) { Object.assign(row, probe); affected++; }
      }
      return [{ affectedRows: affected }];
    }
    if (s.startsWith('DELETE FROM chat_admin_users WHERE id = ?')) {
      const before = st.agents.length;
      st.agents = st.agents.filter((r) => r.id !== Number(p[0]));
      return [{ affectedRows: before - st.agents.length }];
    }
    if (s.startsWith('DELETE FROM chat_admin_users')) { st.agents = []; return [{ affectedRows: 1 }]; }
    // sounds
    if (s.startsWith('SELECT id, name, stored_name, mime, size, created_at FROM chat_sounds')) {
      return [st.sounds.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_sounds')) {
      const row = { id: st.nextSound++, name: p[0], stored_name: p[1], mime: p[2], size: p[3], created_at: new Date() };
      st.sounds.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_sounds WHERE id = ?')) {
      const before = st.sounds.length;
      st.sounds = st.sounds.filter((r) => r.id !== Number(p[0]));
      return [{ affectedRows: before - st.sounds.length }];
    }
    // conversations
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
        unread_admin: 0, status: 'open', blocked: 0, tags: null, ip_hash: null,
        customer_phone: null, customer_email: null, last_page: null,
        joined_agent_id: null, joined_agent_key: null, joined_by_name: null, joined_at: null,
        csat_rating: null, created_at: new Date(), last_message_at: new Date(),
      };
      st.conversations.push(c); return [{ insertId: c.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_conversations WHERE id = ?')) {
      st.conversations = st.conversations.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations SET')) {
      const setClause = s.slice('UPDATE chat_conversations SET'.length).split(/ WHERE /i)[0];
      let affected = 0;
      for (const row of st.conversations) {
        const probe = { ...row };
        const used = applySet(probe, setClause, p);
        if (whereMatches(row, s, p, used)) { Object.assign(row, probe); affected++; }
      }
      return [{ affectedRows: affected }];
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
const chatAgents = require('../chat-service/lib/chat-agents');
const chatSounds = require('../chat-service/lib/chat-sounds');
const phase2 = require('../chat-service/lib/chat-phase2');
const chatConfig = require('../chat-service/lib/chat-config');

async function boot(db, shopFetch) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'agents-test-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example', shopFetch,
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
      const buf = Buffer.from(await res.arrayBuffer());
      const text = buf.toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, headers: res.headers, text, json, buf };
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
  return { server, base, makeClient };
}

function uploadBody(filename, bytes, caption, extra) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), filename);
  if (caption) form.append('message', caption);
  for (const [k, v] of Object.entries(extra || {})) form.append(k, v);
  return form;
}
const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const mp4Bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(256, 3)]);
const webmBytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('....webm....'), Buffer.alloc(128, 4)]);
const movBytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypqt  '), Buffer.alloc(128, 5)]);
const mkvBytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('....matroska'), Buffer.alloc(64, 6)]);
const mp3Bytes = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(256, 9)]);
const wavBytes = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(128, 2)]);
const oggBytes = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(128, 8)]);
const zipBytes = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(128, 1)]);

(async () => {
  // ---------- unit: sniffing / sounds / config ----------
  check('video sniff: mp4 + webm accepted as video',
    phase2.sniffFileType(mp4Bytes).kind === 'video' && phase2.sniffFileType(webmBytes).ext === 'webm');
  check('video sniff: mov + mkv refused, recognised for honest error',
    phase2.sniffFileType(movBytes) === null && phase2.unsupportedVideoKind(movBytes) === 'mov'
    && phase2.sniffFileType(mkvBytes) === null && phase2.unsupportedVideoKind(mkvBytes) === 'mkv');
  check('video sniff: renamed zip/script refused',
    phase2.sniffFileType(zipBytes) === null && phase2.sniffFileType(Buffer.from('<script>alert(1)</script>')) === null);
  check('sound sniff: mp3/wav/ogg accepted, zip refused',
    chatSounds.sniffAudioType(mp3Bytes).ext === 'mp3'
    && chatSounds.sniffAudioType(wavBytes).ext === 'wav'
    && chatSounds.sniffAudioType(oggBytes).ext === 'ogg'
    && chatSounds.sniffAudioType(zipBytes) === null);
  check('sounds: at least 4 built-in defaults with patterns',
    chatSounds.BUILTIN_SOUNDS.length >= 4
    && chatSounds.BUILTIN_SOUNDS.every((s) => s.name && s.notes.length));
  const cfgSan = chatConfig.sanitizeConfig({ videoMaxMb: 999, ringSound: 'bogus', messageSound: 'upload:3', ringIntervalSeconds: 1 });
  check('config: video cap clamped, bad sound falls back, interval clamped',
    cfgSan.videoMaxMb === 200 && cfgSan.ringSound === chatSounds.DEFAULT_RING_SOUND
    && cfgSan.messageSound === 'upload:3' && cfgSan.ringIntervalSeconds === 2);
  // decideAlerts: ring unjoined, message joined, no double, baseline
  let d = chatSounds.decideAlerts([{ id: 1, status: 'open', unread_admin: 1, last_customer_message_id: 10, last_sender: 'customer' }], {});
  check('alerts: unjoined open chat rings, no message sound', d.ring === true && d.messageSoundFor.length === 0);
  d = chatSounds.decideAlerts([{ id: 1, status: 'open', joined_agent_key: 'agent:2', joined_by_name: 'Rahim', last_customer_message_id: 10, last_sender: 'customer' }], {});
  check('alerts: joined chat first sight is baseline only', d.ring === false && d.messageSoundFor.length === 0);
  const seen1 = d.seen;
  d = chatSounds.decideAlerts([{ id: 1, status: 'open', joined_agent_key: 'agent:2', joined_by_name: 'Rahim', last_customer_message_id: 11, last_sender: 'customer' }], seen1);
  check('alerts: later customer message in joined chat sounds once', d.messageSoundFor.length === 1 && d.ring === false);
  d = chatSounds.decideAlerts([{ id: 1, status: 'open', joined_agent_key: 'agent:2', last_customer_message_id: 11, last_sender: 'customer' }], d.seen);
  check('alerts: same message does not sound again', d.messageSoundFor.length === 0);
  d = chatSounds.decideAlerts([
    { id: 2, status: 'resolved', last_customer_message_id: 5, last_sender: 'customer' },
    { id: 3, status: 'open', blocked: 1, last_customer_message_id: 6, last_sender: 'customer' },
  ], {});
  check('alerts: resolved/blocked unjoined chats do not ring', d.ring === false);

  // legacy migration unit
  const legacyDb = makeDb();
  legacyDb.state.agents.push({ id: 1, email: 'legacy@goince.example', password: bcrypt.hashSync('LegacyPass-1', 8) });
  legacyDb.state.nextAgent = 2;
  const legacyLogin = await chatAgents.verifyLocalChatLogin(legacyDb, 'LEGACY@goince.example', 'LegacyPass-1');
  check('legacy: sole old Chat Login migrates to owner agent',
    legacyLogin.ok && legacyLogin.isOwner && legacyLogin.name === 'Owner'
    && legacyDb.state.agents[0].shop_managed === 1 && legacyDb.state.agents[0].is_owner === 1);

  // guard units (last active / last owner / self)
  const guardDb = makeDb();
  guardDb.state.agents.push(
    { id: 1, email: 'o@x.example', password: 'x', name: 'Owner2', is_active: 1, is_owner: 1, shop_managed: 0 },
    { id: 2, email: 'a@x.example', password: 'x', name: 'Agent', is_active: 0, is_owner: 0, shop_managed: 0 });
  guardDb.state.nextAgent = 3;
  let guardErr = null;
  try { await chatAgents.deleteAgent(guardDb, { isOwner: true, agentId: 99 }, 1); } catch (e) { guardErr = e; }
  check('guards: deleting last active owner refused', !!guardErr && /owner/.test(guardErr.message), guardErr && guardErr.message);
  guardErr = null;
  try { await chatAgents.setAgentActive(guardDb, { isOwner: true, agentId: 1 }, 1, false); } catch (e) { guardErr = e; }
  check('guards: disabling yourself refused', !!guardErr && /your own/.test(guardErr.message));
  guardErr = null;
  try { await chatAgents.createAgent(guardDb, { isOwner: false }, { name: 'X', email: 'x@x.example', password: 'Password-1' }); } catch (e) { guardErr = e; }
  check('guards: non-owner cannot create agents', !!guardErr && guardErr.status === 403);

  // ---------- HTTP flow ----------
  const emailWebhooks = [];
  const shopFetch = async (url, opts) => {
    emailWebhooks.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const db = makeDb();
  const { server, makeClient } = await boot(db, shopFetch);
  const anon = makeClient();
  const owner = makeClient();
  const rahim = makeClient();
  const manager = makeClient();
  const secretH = { 'x-chat-service-secret': SECRET };
  try {
    // Shop sets the Chat Login -> owner agent created
    let r = await anon.postJson('/api/admin/chat-login',
      { email: 'Owner@Goince.Example', passwordHash: bcrypt.hashSync('OwnerPass-123', 8) }, { headers: secretH });
    check('shop set: creates shop-managed owner agent',
      r.status === 200 && db.state.agents.length === 1
      && db.state.agents[0].is_owner === 1 && db.state.agents[0].shop_managed === 1
      && db.state.agents[0].email === 'owner@goince.example', r.text.slice(0, 160));
    r = await owner.login('owner@goince.example', 'OwnerPass-123');
    check('login: owner agent signs in', r.status === 302, String(r.status));
    let settings = await owner.get('/admin/settings');
    check('settings: Agents + Sounds sections with built-in sounds',
      settings.text.includes('id="agents"') && settings.text.includes('New chat ring')
      && settings.text.includes('Classic ring') && settings.text.includes('Soft chime')
      && settings.text.includes('data-preview-sound'), settings.text.slice(0, 120));
    check('settings: video controls present',
      settings.text.includes('video_upload_enabled') && settings.text.includes('Maximum video size'));

    // Add agent Rahim; duplicate + short password refused
    let { csrf } = await owner.csrf('/admin/settings');
    r = await owner.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Rahim', email: 'Rahim@Goince.Example', password: 'RahimPass-123' });
    check('agents: owner adds agent', r.status === 302 && db.state.agents.length === 2
      && db.state.agents[1].is_owner === 0, r.headers.get('location'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    r = await owner.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Copy', email: 'rahim@goince.example', password: 'CopyPass-123' });
    check('agents: duplicate email (case-insensitive) refused plainly',
      /already exists/.test(decodeURIComponent(r.headers.get('location') || ''))
      && db.state.agents.length === 2, r.headers.get('location'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    r = await owner.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Short', email: 'short@goince.example', password: 'abc' });
    check('agents: short password refused', /at least 8/.test(decodeURIComponent(r.headers.get('location') || '')));

    r = await rahim.login('rahim@goince.example', 'RahimPass-123');
    check('login: added agent signs in', r.status === 302, String(r.status));
    settings = await rahim.get('/admin/settings');
    check('settings: non-owner sees no agent management',
      settings.text.includes('Only the owner can add agents') && !settings.text.includes('Add an agent'));
    ({ csrf } = await rahim.csrf('/admin/settings'));
    r = await rahim.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Evil', email: 'evil@goince.example', password: 'EvilPass-123' });
    check('agents: non-owner create -> 403', r.status === 403 && db.state.agents.length === 2, String(r.status));
    const rahimId = db.state.agents.find((a) => a.email === 'rahim@goince.example').id;
    ({ csrf } = await rahim.csrf('/admin/settings'));
    r = await rahim.postForm(`/admin/settings/agents/1/password`, { _csrf: csrf, password: 'Hacked-1234' });
    check('agents: non-owner cannot reset owner password', r.status === 403, String(r.status));

    // Shop manager signs in as non-owner with display name
    r = await manager.login(SHOP_MANAGER, SHOP_MANAGER_PW);
    const mgrList = await manager.get('/admin/conversations.json?status=all');
    check('login: shop manager is non-owner agent identity',
      r.status === 302 && mgrList.json.currentAgent.name === 'Mina Manager'
      && mgrList.json.currentAgent.isOwner === false, JSON.stringify(mgrList.json.currentAgent));

    // Customer message -> unjoined, ring state via list API
    const ident = 'a'.repeat(32);
    r = await anon.postJson(`/api/conversations/${ident}/messages`, { message: 'Hello, need help', name: 'Karim' });
    check('customer: message sent', r.status === 201, r.text.slice(0, 120));
    const convId = db.state.conversations[0].id;
    let list = await owner.get('/admin/conversations.json?status=open&assign=unjoined');
    // feat/chat-auto-reply: the bot answered/fell back, so the
    // chat is unjoined but NOT waiting (no ring, waiting count 0).
    check('join: new chat is Unjoined and in Unjoined filter',
      list.json.conversations.length === 1 && !list.json.conversations[0].joined_by_name
      && list.json.conversations[0].bot_state === 'auto'
      && list.json.unjoinedCount === 0);
    list = await owner.get('/admin/conversations.json?status=open&assign=mine');
    check('join: Mine filter empty before joining', list.json.conversations.length === 0);
    const thread = await rahim.get(`/admin/conversations/${convId}`);
    check('join: thread shows Join chat banner',
      thread.text.includes('chat-join-banner') && thread.text.includes('Join chat'));

    // Lock-until-joined (fix/chat-join-lock): replying no longer
    // auto-joins — Rahim must join first, then reply.
    ({ csrf } = await rahim.csrf(`/admin/conversations/${convId}`));
    r = await rahim.postForm(`/admin/conversations/${convId}/reply`,
      { _csrf: csrf, message: 'Hello Karim, I can help' },
      { headers: { Accept: 'application/json' } });
    check('join: reply before joining -> 409 needsJoin, nothing stored',
      r.status === 409 && r.json.needsJoin === true
      && !db.state.messages.some((m) => m.message === 'Hello Karim, I can help'), r.text.slice(0, 160));
    r = await rahim.postForm(`/admin/conversations/${convId}/join`,
      { _csrf: csrf, takeover: '0' }, { headers: { Accept: 'application/json' } });
    check('join: Rahim joins in one click',
      r.status === 200 && r.json.joinedBy && r.json.joinedBy.name === 'Rahim', r.text.slice(0, 160));
    r = await rahim.postForm(`/admin/conversations/${convId}/reply`,
      { _csrf: csrf, message: 'Hello Karim, I can help' },
      { headers: { Accept: 'application/json' } });
    check('join: reply works after joining',
      r.status === 200 && r.json.joinedBy && r.json.joinedBy.name === 'Rahim', r.text.slice(0, 160));
    const adminMsg = db.state.messages.find((m) => m.sender === 'admin');
    check('agents: sender name snapshot on message',
      adminMsg.sender_name === 'Rahim' && adminMsg.sender_agent_id === rahimId);
    check('join: system join event recorded',
      db.state.messages.some((m) => m.event_type === 'join' && /Rahim joined/.test(m.message)));
    r = await anon.get(`/api/conversations/${ident}/messages`);
    check('join: widget never sees join event or notes',
      r.json.messages.every((m) => !m.eventType) && !r.text.includes('joined the chat'), r.text.slice(0, 200));
    check('agents: widget API carries sender name', r.json.messages.some((m) => m.senderName === 'Rahim'));
    list = await rahim.get('/admin/conversations.json?status=open&assign=mine');
    check('join: Mine filter shows joined chat', list.json.conversations.length === 1);

    // Owner collision: reminder data + 409, then Join anyway takeover
    const ownerThread = await owner.get(`/admin/conversations/${convId}/messages`);
    check('collision: thread API says who joined',
      ownerThread.json.joined && ownerThread.json.joined.name === 'Rahim');
    ({ csrf } = await owner.csrf(`/admin/conversations/${convId}`));
    r = await owner.postForm(`/admin/conversations/${convId}/reply`,
      { _csrf: csrf, message: 'Owner jumping in' }, { headers: { Accept: 'application/json' } });
    check('collision: reply without takeover -> 409 with joinedBy',
      r.status === 409 && r.json.needsTakeover === true && r.json.joinedBy.name === 'Rahim'
      && /already joined/.test(r.json.error), r.text.slice(0, 200));
    check('collision: refused reply was not stored',
      !db.state.messages.some((m) => m.message === 'Owner jumping in'));
    // Internal note is locked too (owner: "cannot do anything"
    // without joining) — it needs Join anyway like a reply.
    r = await owner.postForm(`/admin/conversations/${convId}/reply`,
      { _csrf: csrf, message: 'internal note here', note: '1' }, { headers: { Accept: 'application/json' } });
    check('collision: internal note also locked until Join anyway',
      r.status === 409 && r.json.needsTakeover === true
      && !db.state.messages.some((m) => m.message === 'internal note here'), r.text.slice(0, 120));
    ({ csrf } = await owner.csrf(`/admin/conversations/${convId}`));
    r = await owner.postForm(`/admin/conversations/${convId}/join`,
      { _csrf: csrf, takeover: '1' }, { headers: { Accept: 'application/json' } });
    check('collision: Join anyway takes over explicitly',
      r.status === 200 && r.json.joinedBy.name === 'Owner'
      && db.state.messages.some((m) => m.event_type === 'takeover'), r.text.slice(0, 160));
    ({ csrf } = await rahim.csrf(`/admin/conversations/${convId}`));
    r = await rahim.postForm(`/admin/conversations/${convId}/reply`,
      { _csrf: csrf, message: 'Rahim again' }, { headers: { Accept: 'application/json' } });
    check('collision: previous agent now gets 409', r.status === 409 && r.json.joinedBy.name === 'Owner');
    // Rahim cannot unassign owner's chat; owner leaves
    r = await rahim.postForm(`/admin/conversations/${convId}/leave`,
      { _csrf: csrf }, { headers: { Accept: 'application/json' } });
    check('leave: non-owner cannot unassign another agent', r.status === 403, String(r.status));
    ({ csrf } = await owner.csrf(`/admin/conversations/${convId}`));
    r = await owner.postForm(`/admin/conversations/${convId}/leave`,
      { _csrf: csrf }, { headers: { Accept: 'application/json' } });
    check('leave: joined agent leaves, chat unjoined again',
      r.status === 200 && r.json.joinedBy === null
      && !db.state.conversations[0].joined_agent_key
      && db.state.messages.some((m) => m.event_type === 'leave'));

    // Race: simultaneous joins, one winner
    const ident2 = 'b'.repeat(32);
    await anon.postJson(`/api/conversations/${ident2}/messages`, { message: 'Race chat' });
    const conv2 = db.state.conversations.find((c) => c.chat_identifier === ident2);
    const csrfOwner = (await owner.csrf(`/admin/conversations/${conv2.id}`)).csrf;
    const csrfRahim = (await rahim.csrf(`/admin/conversations/${conv2.id}`)).csrf;
    const race = await Promise.all([
      owner.postForm(`/admin/conversations/${conv2.id}/join`, { _csrf: csrfOwner, takeover: '0' }, { headers: { Accept: 'application/json' } }),
      rahim.postForm(`/admin/conversations/${conv2.id}/join`, { _csrf: csrfRahim, takeover: '0' }, { headers: { Accept: 'application/json' } }),
    ]);
    check('join race: exactly one winner, other gets reminder',
      race.filter((x) => x.status === 200).length === 1
      && race.filter((x) => x.status === 409).length === 1,
      race.map((x) => x.status).join(','));

    // Close + customer writes back -> refused (closed is final); transcript excludes events
    db.state.conversations[0].customer_email = 'karim@example.com';
    ({ csrf } = await owner.csrf(`/admin/conversations/${convId}`));
    // Close is locked until joined for non-owners: join first anyway.
    await owner.postForm(`/admin/conversations/${convId}/join`,
      { _csrf: csrf, takeover: '0' }, { headers: { Accept: 'application/json' } });
    await owner.postForm(`/admin/conversations/${convId}/status`, { _csrf: csrf, status: 'closed' });
    await new Promise((res) => setTimeout(res, 50));
    const transcript = emailWebhooks.find((w) => w.type === 'transcript');
    check('transcript: join events and notes excluded, agent named',
      !!transcript && transcript.messages.every((m) => !/joined the chat|internal note/.test(m.text))
      && transcript.messages.some((m) => m.label === 'Rahim'),
      JSON.stringify(transcript && transcript.messages));
    const back = await anon.postJson(`/api/conversations/${ident}/messages`, { message: 'I am back' });
    check('closed: customer message does not reopen a closed chat',
      back.status === 409 && db.state.conversations[0].status === 'closed');

    // ---------- sounds ----------
    let soundCfg = await owner.get('/admin/sound-config.json');
    check('sounds: defaults pre-selected with built-ins',
      soundCfg.json.ringSound === 'builtin:premium-ring'
      && soundCfg.json.messageSound === 'builtin:premium-message'
      && soundCfg.json.builtin.length >= 4 && soundCfg.json.soundsEnabled === true);
    ({ csrf } = await owner.csrf('/admin/settings'));
    r = await owner.req('POST', `/admin/settings/sounds/upload?_csrf=${csrf}`, {
      headers: { Accept: 'application/json' }, body: uploadBody('my-ring.mp3', mp3Bytes, null, { name: 'My ringtone' }),
    });
    check('sounds: owner uploads own mp3', r.status === 200 && r.json.sound.selection.startsWith('upload:'), r.text.slice(0, 160));
    const uploadedSelection = r.json.sound.selection;
    const uploadedId = r.json.sound.id;
    check('sounds: uploaded file stored under sounds/ beside uploads',
      fs.existsSync(path.join(uploadDir, 'sounds', db.state.sounds[0].stored_name)));
    r = await owner.get(db.state.sounds[0] ? '/admin/sounds/file/' + db.state.sounds[0].stored_name : '/nope');
    check('sounds: file served to signed-in agent with audio type',
      r.status === 200 && /audio\/mpeg/.test(r.headers.get('content-type') || ''));
    r = await anon.get('/admin/sounds/file/' + db.state.sounds[0].stored_name);
    check('sounds: file not public (redirect to login)', r.status === 302, String(r.status));
    ({ csrf } = await owner.csrf('/admin/settings'));
    r = await owner.req('POST', `/admin/settings/sounds/upload?_csrf=${csrf}`, {
      headers: { Accept: 'application/json' }, body: uploadBody('evil.mp3', zipBytes),
    });
    check('sounds: disguised non-audio refused', r.status === 400, String(r.status));
    ({ csrf } = await rahim.csrf('/admin/settings'));
    r = await rahim.req('POST', `/admin/settings/sounds/upload?_csrf=${csrf}`, {
      headers: { Accept: 'application/json' }, body: uploadBody('x.mp3', mp3Bytes),
    });
    check('sounds: non-owner upload -> 403', r.status === 403, String(r.status));
    // Select uploaded ring via settings save
    ({ csrf } = await owner.csrf('/admin/settings'));
    r = await owner.postForm('/admin/settings', {
      _csrf: csrf, greeting: 'Hello!', away_message: 'Away', expected_reply: 'soon',
      quick_chips: '', widget_language: 'en', proactive_message: '', proactive_product_message: 'Q?',
      proactive_delay_seconds: '20', upload_max_mb: '5', video_upload_enabled: '1', video_max_mb: '20',
      uploads_enabled: '1', faq_enabled: '1', csat_enabled: '1', order_lookup_enabled: '1',
      alert_email: '', sounds_enabled: '1', ring_sound: uploadedSelection,
      message_sound: 'builtin:bell', ring_interval_seconds: '6',
    });
    soundCfg = await owner.get('/admin/sound-config.json');
    check('sounds: owner selection persists (uploaded ring, builtin message)',
      soundCfg.json.ringSound === uploadedSelection && soundCfg.json.messageSound === 'builtin:bell'
      && soundCfg.json.ringIntervalSeconds === 6, JSON.stringify(soundCfg.json.ringSound));
    // Delete selected upload -> fallback default
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm(`/admin/settings/sounds/${uploadedId}/delete`, { _csrf: csrf });
    soundCfg = await owner.get('/admin/sound-config.json');
    check('sounds: deleting selected upload falls back to default',
      soundCfg.json.ringSound === 'builtin:premium-ring' && db.state.sounds.length === 0);

    // ---------- video ----------
    const ident3 = 'c'.repeat(32);
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('damage.mp4', mp4Bytes, 'See the damage') });
    check('video: customer MP4 accepted with kind + caption',
      r.status === 201 && r.json.message.attachment.kind === 'video'
      && r.json.message.attachment.type === 'video/mp4' && r.json.message.message === 'See the damage',
      r.text.slice(0, 200));
    const videoName = r.json.message.attachment.url.split('/').pop();
    r = await anon.get('/uploads/' + videoName, { headers: { Range: 'bytes=0-9' } });
    check('video: range request served 206 for playback',
      r.status === 206 && r.buf.length === 10, String(r.status));
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('clip.webm', webmBytes) });
    check('video: WebM accepted', r.status === 201 && r.json.message.attachment.type === 'video/webm');
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('iphone.mov', movBytes, 'my caption') });
    check('video: MOV refused honestly', r.status === 400 && /MOV/.test(r.json.error) && /MP4 or WebM/.test(r.json.error));
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('fake.mp4', zipBytes) });
    check('video: disguised file refused', r.status === 400, String(r.status));
    // Separate caps: photo cap 1MB, video cap 20MB -> 2MB photo refused, 2MB video ok
    async function saveCaps(uploadMb, videoMb) {
      const c = (await owner.csrf('/admin/settings')).csrf;
      await owner.postForm('/admin/settings', {
        _csrf: c, greeting: 'Hello!', away_message: 'Away', expected_reply: 'soon',
        quick_chips: '', widget_language: 'en', proactive_message: '', proactive_product_message: 'Q?',
        proactive_delay_seconds: '20', upload_max_mb: String(uploadMb), video_max_mb: String(videoMb),
        uploads_enabled: '1', video_upload_enabled: '1', faq_enabled: '1', csat_enabled: '1',
        order_lookup_enabled: '1', alert_email: '',
      });
    }
    await saveCaps(1, 20);
    const bigPng = Buffer.concat([pngBytes, Buffer.alloc(2 * 1024 * 1024, 1)]);
    const bigMp4 = Buffer.concat([mp4Bytes, Buffer.alloc(2 * 1024 * 1024, 1)]);
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('big.png', bigPng) });
    check('caps: photo over photo cap refused even under video cap', r.status === 413, String(r.status));
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('big.mp4', bigMp4) });
    check('caps: video under video cap accepted', r.status === 201, String(r.status));
    await saveCaps(1, 1);
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('big2.mp4', bigMp4) });
    check('caps: video over video cap refused', r.status === 413 && /too large/i.test(r.json.error));
    await saveCaps(5, 20);
    // Blocked visitor cannot upload
    const conv3 = db.state.conversations.find((c) => c.chat_identifier === ident3);
    conv3.blocked = 1;
    r = await anon.req('POST', `/api/conversations/${ident3}/upload`, { body: uploadBody('x.mp4', mp4Bytes) });
    check('video: blocked visitor cannot upload', r.status === 403, String(r.status));
    conv3.blocked = 0;
    // Agent video upload: locked until joined, then works + sender name
    const ident4 = 'd'.repeat(32);
    await anon.postJson(`/api/conversations/${ident4}/messages`, { message: 'video please' });
    const conv4 = db.state.conversations.find((c) => c.chat_identifier === ident4);
    ({ csrf } = await rahim.csrf(`/admin/conversations/${conv4.id}`));
    r = await rahim.req('POST', `/admin/conversations/${conv4.id}/upload?_csrf=${csrf}`, {
      body: uploadBody('product.mp4', mp4Bytes, 'Here it is'),
    });
    check('video: agent upload before joining -> 409 needsJoin',
      r.status === 409 && r.json.needsJoin === true, r.text.slice(0, 160));
    await rahim.postForm(`/admin/conversations/${conv4.id}/join`,
      { _csrf: csrf, takeover: '0' }, { headers: { Accept: 'application/json' } });
    r = await rahim.req('POST', `/admin/conversations/${conv4.id}/upload?_csrf=${csrf}`, {
      body: uploadBody('product.mp4', mp4Bytes, 'Here it is'),
    });
    check('video: agent upload after joining, with sender name',
      r.status === 200 && r.json.joinedBy.name === 'Rahim'
      && r.json.message.attachment.kind === 'video' && r.json.message.senderName === 'Rahim',
      r.text.slice(0, 200));
    // Upload rate limit (10/min per identifier)
    const ident5 = 'e'.repeat(32);
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const rr = await anon.req('POST', `/api/conversations/${ident5}/upload`, { body: uploadBody('p.png', pngBytes) });
      lastStatus = rr.status;
    }
    check('video: upload rate limit applies', lastStatus === 429, String(lastStatus));

    // ---------- disable / delete agent ----------
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm(`/admin/settings/agents/${rahimId}/active`, { _csrf: csrf, active: '0' });
    const rahim2 = makeClient();
    r = await rahim2.login('rahim@goince.example', 'RahimPass-123');
    check('agents: disabled agent cannot sign in', r.status === 200 && /incorrect/.test(r.text), String(r.status));
    r = await rahim.get('/admin');
    check('agents: disabling signs out existing session', r.status === 302, String(r.status));
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm(`/admin/settings/agents/${rahimId}/active`, { _csrf: csrf, active: '1' });
    r = await rahim.login('rahim@goince.example', 'RahimPass-123');
    check('agents: re-enabled agent signs in again', r.status === 302);
    // Rename + reset password
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm(`/admin/settings/agents/${rahimId}/rename`, { _csrf: csrf, name: 'Rahim Uddin' });
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm(`/admin/settings/agents/${rahimId}/password`, { _csrf: csrf, password: 'NewRahim-456' });
    const rahim3 = makeClient();
    r = await rahim3.login('rahim@goince.example', 'NewRahim-456');
    const rahimList = await rahim3.get('/admin/conversations.json?status=all');
    check('agents: rename + password reset work',
      r.status === 302 && rahimList.json.currentAgent.name === 'Rahim Uddin');
    // Delete agent: past messages keep name
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm(`/admin/settings/agents/${rahimId}/delete`, { _csrf: csrf });
    check('agents: deleted agent messages keep sender name',
      !db.state.agents.some((a) => a.id === rahimId)
      && db.state.messages.some((m) => m.sender_name === 'Rahim'));
    check('agents: deleted agent open chats return to unjoined (ring again)',
      !db.state.conversations.find((c) => c.id === conv4.id).joined_agent_key);
    // Shop-managed owner cannot be deleted from console (tried as
    // the shop Owner, a different identity than the agent itself)
    const shopOwner = makeClient();
    await shopOwner.login(SHOP_OWNER, SHOP_OWNER_PW);
    ({ csrf } = await shopOwner.csrf('/admin/settings'));
    r = await shopOwner.postForm('/admin/settings/agents/1/delete', { _csrf: csrf });
    check('agents: shop-managed owner delete refused with direction',
      /shop Settings/.test(decodeURIComponent(r.headers.get('location') || ''))
      && db.state.agents.some((a) => a.id === 1), r.headers.get('location'));

    // ---------- shop set/clear preserves other agents ----------
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/agents',
      { _csrf: csrf, name: 'Sadia', email: 'sadia@goince.example', password: 'SadiaPass-123' });
    r = await anon.postJson('/api/admin/chat-login',
      { email: 'sadia@goince.example', passwordHash: bcrypt.hashSync('Whatever-123', 8) }, { headers: secretH });
    check('shop set: email of another agent -> 409, agent untouched',
      r.status === 409 && db.state.agents.find((a) => a.email === 'sadia@goince.example').name === 'Sadia',
      String(r.status));
    r = await anon.postJson('/api/admin/chat-login',
      { email: 'newowner@goince.example', passwordHash: bcrypt.hashSync('NewOwner-123', 8) }, { headers: secretH });
    check('shop set: updates owner identity, other agents preserved',
      r.status === 200 && db.state.agents.length === 2
      && db.state.agents.some((a) => a.email === 'newowner@goince.example' && a.shop_managed === 1)
      && db.state.agents.some((a) => a.email === 'sadia@goince.example'));
    r = await anon.postJson('/api/admin/chat-login', { email: null }, { headers: secretH });
    check('shop clear: removes only shop-managed identity',
      r.status === 200 && db.state.agents.length === 1
      && db.state.agents[0].email === 'sadia@goince.example');
    const sadia = makeClient();
    r = await sadia.login('sadia@goince.example', 'SadiaPass-123');
    check('shop clear: remaining agent still signs in', r.status === 302);
  } finally {
    server.close();
  }

  // ---------- static: widget/console/alerts wiring ----------
  const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8');
  const widgetEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8');
  const alerts = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'views', 'partials', 'alerts-script.ejs'), 'utf8');
  const convEjs = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'views', 'conversation.ejs'), 'utf8');
  check('widget: attach accepts video, label says photo/video',
    widgetEjs.includes('video/mp4,video/webm') && widgetEjs.includes('Send a photo, video or PDF'));
  check('widget: inline video player + Bangla video strings',
    widgetJs.includes("document.createElement('video')") && widgetJs.includes('playsInline')
    && widgetJs.includes('ভিডিও পাঠানো হচ্ছে') && widgetJs.includes('ছবি, ভিডিও বা PDF পাঠান'));
  check('widget: preview before send, no caption (typed text stays in the box)',
    widgetJs.includes('function stageWidgetFile')
    && widgetJs.includes('text typed in the composer stays untouched'));
  check('console: inline video player + Join anyway reminder',
    convEjs.includes('<video controls preload="metadata" playsinline')
    && convEjs.includes('has already joined this chat') && convEjs.includes('Join anyway'));
  check('alerts: one ring loop, autoplay tap state, no stacking',
    alerts.includes('ringTimer !== null') && alerts.includes('Sound: Tap to enable')
    && alerts.includes('pagehide'));
  const schema = require('../chat-service/lib/schema');
  check('schema: agent/join/sound columns in guarded migration',
    schema.SCHEMA_STATEMENTS.some((s) => s.includes('joined_agent_key'))
    && schema.SCHEMA_STATEMENTS.some((s) => s.includes('CREATE TABLE IF NOT EXISTS chat_sounds'))
    && schema.SCHEMA_STATEMENTS.some((s) => s.includes('sender_name'))
    && schema.SCHEMA_STATEMENTS.every((s) => /IF NOT EXISTS/.test(s)));

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failures:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
