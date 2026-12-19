// Owner slim-down + group-call effects (feat/chat-slim-effects):
// removed features answer 404/redirect with menus/settings gone
// (DB tables kept), ~120 canvas effects ONLY in call-link group
// calls with Only me / Everyone scope and host on/off control
// (whole call + per person). Normal 1:1 calls: no effects UI,
// effect signals refused, screen share untouched.
// Boots the real chat service on a minimal in-memory DB.
//
// Run:  node scripts/test-chat-slim-effects.js
'use strict';
process.env.NODE_ENV = 'test';
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const failures = []; const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' \u2014 ' + detail : '')); }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const chatCalls = require('../chat-service/lib/chat-calls');
const chatConfig = require('../chat-service/lib/chat-config');
const chatRemoved = require('../chat-service/lib/chat-removed');

// ---------- unit: effects catalog + events ----------
check('effects: ~120 catalog ids, unique, none first',
  chatCalls.EFFECTS.length >= 110
  && new Set(chatCalls.EFFECTS).size === chatCalls.EFFECTS.length
  && chatCalls.EFFECTS[0] === 'none'
  && chatCalls.EFFECTS.includes('fun-hearts')
  && chatCalls.EFFECTS.includes('fx-kaleido'));
check('effects: room client catalog ids match server whitelist',
  (() => {
    const room = read('chat-service/views/call-room.ejs');
    const m = room.match(/var CALL_EFFECT_CATALOG = (\[.*?\]);/s);
    if (!m) return false;
    const ids = JSON.parse(m[1]).map((e) => e.id);
    return JSON.stringify(ids) === JSON.stringify(chatCalls.EFFECTS);
  })());
check('effects: every catalog entry has label + icon + kind',
  (() => {
    const room = read('chat-service/views/call-room.ejs');
    const cat = JSON.parse(room.match(/var CALL_EFFECT_CATALOG = (\[.*?\]);/s)[1]);
    return cat.every((e) => e.label && e.icon && e.kind)
      && cat.filter((e) => e.kind === 'fun').length >= 30
      && cat.filter((e) => e.kind === 'bg').length >= 20
      && cat.filter((e) => e.kind === 'filter').length >= 20
      && cat.filter((e) => e.kind === 'frame').length >= 15;
  })());
check('event: effect-state everyone validated, junk refused',
  chatCalls.cleanCallEvent({ name: 'effect-state', effect: 'fun-cats', scope: 'everyone' }).effect === 'fun-cats'
  && chatCalls.cleanCallEvent({ name: 'effect-state', effect: 'fun-cats', scope: 'me' }) === null
  && chatCalls.cleanCallEvent({ name: 'effect-state', effect: 'hack', scope: 'everyone' }) === null);
check('event: effect-control normalises enabled + target',
  (() => {
    const a = chatCalls.cleanCallEvent({ name: 'effect-control', enabled: false, target: 'p123' });
    const b = chatCalls.cleanCallEvent({ name: 'effect-control', enabled: 'yes' });
    return a.enabled === false && a.target === 'p123'
      && b.enabled === false && b.target === null;
  })());
check('rooms: only link/group kinds remain',
  JSON.stringify(chatCalls.ROOM_KINDS) === JSON.stringify(['link', 'group'])
  && chatCalls.publicCallSettings({}).scheduledEnabled === false
  && chatCalls.publicCallSettings({}).voiceChatEnabled === false
  && chatCalls.publicCallSettings({}).effectsEnabled === true
  && chatCalls.publicCallSettings({}).screenShareEnabled === true);

// ---------- unit: removed routes + config ----------
check('removed: every deleted feature path is guarded',
  ['/help', '/help/3', '/api/help/articles', '/feedback', '/admin/feedback',
   '/admin/pipeline', '/admin/bookings', '/api/booking', '/admin/agent-chat',
   '/admin/agent-chat.json', '/admin/agent-groups', '/admin/organizations',
   '/admin/segments', '/admin/segments/2/delete',
   '/admin/settings/departments', '/admin/settings/triggers/1/delete',
   '/admin/settings/kb', '/admin/settings/automations',
   '/admin/settings/webhooks', '/admin/settings/api-keys',
   '/admin/settings/tabs', '/api/v1/conversations',
   '/admin/calls/voice-chat', '/call/abc12345.ics',
   '/admin/contacts/phone:1/organization',
   '/admin/conversations/5/department']
    .every((p) => chatRemoved.isRemovedPath(p)));
check('removed: core paths are NOT guarded',
  ['/admin', '/admin/tickets', '/admin/contacts', '/admin/contacts/phone:1',
   '/admin/reports', '/admin/calls', '/admin/settings', '/call/abc12345',
   '/api/call-rooms/abc12345/join', '/api/conversations/x/order',
   '/api/conversations/x/callback', '/api/conversations/x/human-support']
    .every((p) => !chatRemoved.isRemovedPath(p)));
check('config: removed switches forced off, core stays on',
  (() => {
    const cfg = chatConfig.sanitizeConfig({
      departmentsEnabled: true, kbEnabled: true, bookingEnabled: true,
      feedbackEnabled: true, scheduledCallsEnabled: true,
      voiceChatEnabled: true, autoReplyEnabled: true,
      callEffectsEnabled: true, screenShareEnabled: true,
    });
    return cfg.departmentsEnabled === false && cfg.kbEnabled === false
      && cfg.bookingEnabled === false && cfg.feedbackEnabled === false
      && cfg.scheduledCallsEnabled === false && cfg.voiceChatEnabled === false
      && cfg.autoReplyEnabled === true && cfg.callEffectsEnabled === true
      && cfg.screenShareEnabled === true;
  })());
check('schema: removed feature tables kept (no drops)',
  (() => {
    const schema = read('chat-service/lib/schema.js');
    return !/DROP TABLE/i.test(schema)
      && schema.includes('chat_departments')
      && schema.includes('chat_deals')
      && schema.includes('chat_kb_articles');
  })());

// ---------- static: UI ----------
const head2 = read('chat-service/views/partials/head.ejs');
check('menu: removed pages gone, core pages stay',
  !head2.includes("href: '/admin/agent-chat'")
  && !head2.includes("href: '/admin/pipeline'")
  && !head2.includes("href: '/admin/bookings'")
  && !head2.includes("href: '/admin/feedback'")
  && head2.includes("href: '/admin/tickets'")
  && head2.includes("href: '/admin/calls'")
  && head2.includes("href: '/admin/contacts'")
  && head2.includes("href: '/admin/reports'"));
const settings = read('chat-service/views/settings.ejs');
check('settings: removed cards/sections gone, core stays',
  !settings.includes('data-settings-nav="departments"')
  && !settings.includes('data-settings-nav="knowledge-base"')
  && !settings.includes('data-settings-nav="triggers"')
  && !settings.includes('data-settings-nav="automations"')
  && !settings.includes('data-settings-nav="integrations"')
  && !settings.includes('data-settings-nav="pipeline-booking"')
  && !settings.includes('data-settings-nav="tabs"')
  && !settings.includes('name="scheduled_calls_enabled"')
  && !settings.includes('name="voice_chat_enabled"')
  && !settings.includes('GoinceChat.maximize')
  && settings.includes('data-settings-nav="auto-reply"')
  && settings.includes('data-settings-nav="calls"')
  && settings.includes('name="call_effects_enabled"')
  && settings.includes('name="screen_share_enabled"'));
check('views: removed page templates deleted',
  ['pipeline', 'bookings', 'feedback', 'admin-feedback', 'agent-chat',
   'agent-groups', 'agent-thread', 'help', 'help-article']
    .every((f) => !fs.existsSync(path.join(__dirname, '..',
      'chat-service/views/' + f + '.ejs'))));
const room = read('chat-service/views/call-room.ejs');
check('room: effects picker grid + scope toggle + host toggle',
  room.includes('id="fx-grid"') && room.includes('id="fx-scope-me"')
  && room.includes('id="fx-scope-all"') && room.includes('id="fx-host-toggle"')
  && room.includes('Only me') && room.includes('Everyone')
  && room.includes('শুধু আমার') && room.includes('সবার জন্য')
  && room.includes('.fx-grid') && room.includes('overflow-y: auto')
  && room.includes('@media (max-width: 430px)'));
check('room: everyone signalling + per-person host control wired',
  room.includes("sendEvent('effect-state'")
  && room.includes("sendEvent('effect-control'")
  && room.includes('state.personEffects')
  && room.includes('applyTileEffect')
  && room.includes('drawCallEffect'));
check('room: screen share kept, scheduled/voice UI gone',
  room.includes('getDisplayMedia({ video: true, audio: true })')
  && room.includes('ctl-share')
  && !room.includes('scheduled-note') && !room.includes('.ics'));
const blockOf = (src) => src.slice(
  src.indexOf('// ==== GLC CALL CLIENT START ===='),
  src.indexOf('// ==== GLC CALL CLIENT END ===='));
const widget = read('public/js/live-chat.js');
const consoleBlock = blockOf(read('chat-service/views/conversation.ejs'));
check('1:1: no effects UI in shared call client, block identical',
  !consoleBlock.includes('glc-call-x-effects')
  && !consoleBlock.includes('glc-call-x-effectsel')
  && consoleBlock === blockOf(widget));
check('1:1: audio/video + screen share untouched',
  consoleBlock.includes('getDisplayMedia({ video: true, audio: true })')
  && consoleBlock.includes('glc-call-share')
  && consoleBlock.includes('flipCamera'));
check('widget: booking/departments/triggers/KB/JS-API gone',
  !widget.includes('function renderBooking')
  && !widget.includes('function renderDepartments')
  && !widget.includes('function scheduleTriggers')
  && !widget.includes('window.GoinceChat = widgetApi')
  && !read('views/partials/live-chat-widget.ejs').includes('glc-department')
  && !read('views/partials/live-chat-widget.ejs').includes('glc-help-link'));
check('calls page: link/group/history only',
  (() => {
    const page = read('chat-service/views/calls.ejs');
    return page.includes('calls-new-link') && page.includes('calls-new-group')
      && page.includes('Call history')
      && !page.includes('calls-schedule-form')
      && !page.includes('voice-chat');
  })());

// ---------- jsdom: room picker actually renders ----------
try {
  const ejs = require('ejs');
  const { JSDOM } = require('jsdom');
  const html = ejs.render(room, {
    room: { code: 'abc12345', title: 'Fun', hostName: 'Owner', video: true },
    gateError: '', callSettings: { effectsEnabled: true, maxGroup: 8 },
    brand: { name: 'Goince' }, isAdmin: true, csrfToken: 'x',
  });
  const dom = new JSDOM(html, {
    url: 'https://expert.goince.com/call/abc12345',
    runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.fetch = () => Promise.resolve({ json: () => Promise.resolve(
        { ok: true, participants: [], agents: [], room: { status: 'open' } }) });
      w.navigator.mediaDevices = {
        getUserMedia: () => Promise.reject(new Error('no camera in test')),
      };
      w.HTMLMediaElement.prototype.play = function () {
        return Promise.resolve();
      };
    },
  });
  const d = dom.window.document;
  check('jsdom: picker renders every effect with icon + label',
    d.querySelectorAll('.fx-btn').length === chatCalls.EFFECTS.length
    && [...d.querySelectorAll('.fx-btn')].every(
      (b) => b.querySelector('.fx-ico') && b.textContent.trim().length > 1));
  check('jsdom: categories + Bangla scope toggle render',
    d.querySelectorAll('.fx-cat').length === 6
    && d.getElementById('fx-scope-me').textContent.includes('শুধু আমার')
    && d.getElementById('fx-scope-all').textContent.includes('সবার জন্য'));
  dom.window.close();
} catch (err) {
  check('jsdom: room picker renders', false, String(err && err.message));
}

// ---------- server integration ----------
(async () => {
  const uploadDir = path.join(__dirname, '..', '.test-chat-slim-uploads');
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir, { recursive: true });
function makeDb() {
  const st = {
    settings: new Map(), sessions: new Map(), agents: [],
    conversations: [], calls: [], signals: [], messages: [], rooms: [], participants: [], roomSignals: [], roomMessages: [],
    nextCall: 1, nextId: 100,
  };
  function insertRow(table, s, p) {
    const m = s.match(new RegExp('INSERT INTO ' + table + ' \\(([^)]+)\\)', 'i'));
    const row = { id: st.nextId++ };
    if (m) m[1].split(',').forEach((col, i) => { row[col.trim()] = p[i]; });
    return row;
  }
  function applyUpdate(rows, s, p) {
    const setClause = s.split(/ SET /i)[1].split(/ WHERE /i)[0];
    const where = s.split(/ WHERE /i)[1] || '';
    let pi = 0; const assigns = [];
    for (const part of setClause.split(/,(?![^()]*\))/)) {
      const m = part.trim().match(/^([a-z_]+)\s*=\s*(.+)$/i);
      if (!m) continue;
      const expr = m[2].trim();
      if (expr === '?') assigns.push([m[1], p[pi++]]);
      else if (/^NOW\(\)$/i.test(expr)) assigns.push([m[1], new Date()]);
      else if (/^NULL$/i.test(expr)) assigns.push([m[1], null]);
      else if (/^'[^']*'$/.test(expr)) assigns.push([m[1], expr.slice(1, -1)]);
      else if (/^-?\d+$/.test(expr)) assigns.push([m[1], Number(expr)]);
      else pi += (expr.match(/\?/g) || []).length;
    }
    let affected = 0;
    for (const row of rows) {
      let wi = pi; let ok = true;
      for (const cond of where.split(/ AND /i)) {
        const c = cond.trim(); let m;
        if ((m = c.match(/^([a-z_]+) = \?$/i))) { if (String(row[m[1]]) !== String(p[wi++])) ok = false; }
        else if ((m = c.match(/^([a-z_]+) = '([^']*)'$/i))) { if (String(row[m[1]] || '') !== m[2]) ok = false; }
        else wi += (c.match(/\?/g) || []).length;
      }
      if (ok) { assigns.forEach(([k, v]) => { row[k] = v; }); affected++; }
    }
    return [{ affectedRows: affected }];
  }
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    const p = params || [];
    if (s.includes('INFORMATION_SCHEMA')) return [[]];
    if (/^(CREATE|ALTER) TABLE/i.test(s)) return [{ affectedRows: 0 }];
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
    if (s.includes('FROM chat_admin_users')) return [st.agents.map((a) => ({ ...a }))];
    if (s.startsWith('UPDATE chat_admin_users')) return applyUpdate(st.agents, s, p);
    if (s.startsWith('SELECT * FROM chat_conversations WHERE chat_identifier')) {
      return [st.conversations.filter((c) => c.chat_identifier === p[0] || c.visitor_key === p[0])];
    }
    if (s.startsWith('SELECT * FROM chat_conversations WHERE id = ?')) {
      return [st.conversations.filter((c) => Number(c.id) === Number(p[0]))];
    }
    if (s.startsWith('INSERT INTO chat_conversations')) {
      const row = insertRow('chat_conversations', s, p);
      st.conversations.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations')) return applyUpdate(st.conversations, s, p);
    if (s.includes('FROM chat_calls JOIN chat_conversations')) {
      // incoming / missed / waiting / history joins, filtered in JS
      let rows = st.calls.map((call) => {
        const conv = st.conversations.find((c) => Number(c.id) === Number(call.conversation_id)) || {};
        return { ...call, customer_name: conv.customer_name, customer_phone: conv.customer_phone, joined_agent_key: conv.joined_agent_key };
      });
      if (s.includes("status = 'ringing'")) rows = rows.filter((r) => r.status === 'ringing' && r.started_by === 'customer');
      if (s.includes("status = 'missed'")) rows = rows.filter((r) => r.status === 'missed' && r.started_by === 'customer');
      if (s.includes('conversation_id <> ?')) rows = rows.filter((r) => Number(r.conversation_id) !== Number(p[0]));
      if (s.includes('chat_calls.conversation_id = ?')) rows = rows.filter((r) => Number(r.conversation_id) === Number(p[0]));
      return [rows.sort((a, b) => b.id - a.id)];
    }
    if (s.startsWith('SELECT * FROM chat_calls WHERE conversation_id')) {
      const rows = st.calls.filter((c) => Number(c.conversation_id) === Number(p[0]))
        .sort((a, b) => b.id - a.id);
      return [rows.slice(0, 1)];
    }
    if (s.startsWith('INSERT INTO chat_calls')) {
      const row = insertRow('chat_calls', s, p);
      row.id = st.nextCall++;
      row.started_at = new Date(); row.answered_at = null; row.ended_at = null;
      row.duration_seconds = 0;
      st.calls.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_calls')) return applyUpdate(st.calls, s, p);
    if (s.startsWith('INSERT INTO chat_call_signals')) {
      const row = insertRow('chat_call_signals', s, p);
      row.created_at = new Date();
      st.signals.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, sender, signal_type, payload FROM chat_call_signals')) {
      return [st.signals.filter((r) => Number(r.call_id) === Number(p[0]) && r.id > p[1])
        .map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT sender, MAX(created_at)')) {
      const bySender = {};
      st.signals.filter((r) => Number(r.call_id) === Number(p[0]))
        .forEach((r) => { bySender[r.sender] = r.created_at; });
      return [Object.entries(bySender).map(([sender, last_at]) => ({ sender, last_at }))];
    }
    if (s.startsWith('SELECT sender FROM chat_call_signals')) {
      const offers = st.signals.filter((r) => Number(r.call_id) === Number(p[0]) && r.signal_type === 'offer');
      return [offers.length ? [{ sender: offers[offers.length - 1].sender }] : []];
    }
    if (s.startsWith('INSERT INTO chat_messages')) {
      st.messages.push(p);
      return [{ insertId: st.nextId++, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_call_rooms')) {
      const row = insertRow('chat_call_rooms', s, p);
      row.created_at = new Date(); row.ended_at = null; row.duration_seconds = 0;
      st.rooms.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT * FROM chat_call_rooms WHERE code')) {
      return [st.rooms.filter((r) => r.code === p[0])];
    }
    if (s.startsWith('SELECT * FROM chat_call_rooms')) {
      let rows = st.rooms.slice();
      if (s.includes("kind = 'voice-chat'")) rows = rows.filter((r) => r.kind === 'voice-chat' && r.status === 'open');
      if (s.includes("kind = 'scheduled'")) rows = rows.filter((r) => r.kind === 'scheduled');
      return [rows.sort((a, b) => b.id - a.id)];
    }
    if (s.startsWith('SELECT id, code, title, scheduled_at FROM chat_call_rooms')) {
      return [st.rooms.filter((r) => r.kind === 'scheduled')];
    }
    if (s.startsWith('UPDATE chat_call_rooms')) return applyUpdate(st.rooms, s, p);
    if (s.startsWith('INSERT INTO chat_call_participants')) {
      const row = insertRow('chat_call_participants', s, p);
      row.created_at = new Date();
      if (s.includes('NOW())')) row.last_seen_at = new Date();
      st.participants.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT * FROM chat_call_participants WHERE room_id')) {
      return [st.participants.filter((r) => Number(r.room_id) === Number(p[0]))];
    }
    if (s.includes('FROM chat_call_participants JOIN chat_call_rooms')) {
      let rows = st.participants.map((part) => {
        const room = st.rooms.find((r) => Number(r.id) === Number(part.room_id)) || {};
        return { ...part, code: room.code, title: room.title, host_name: room.host_name, room_status: room.status };
      }).filter((r) => r.status === 'ringing' && r.room_status !== 'ended');
      if (s.includes('agent_key = ?')) rows = rows.filter((r) => r.agent_key === p[0]);
      if (s.includes('conversation_id = ?')) rows = rows.filter((r) => Number(r.conversation_id) === Number(p[0]));
      return [rows];
    }
    if (s.startsWith('UPDATE chat_call_participants')) {
      // WHERE may be id = ? or room_id = ? AND participant_key = ?
      let rows = st.participants;
      if (s.includes('participant_key = ?')) {
        rows = rows.filter((r) => Number(r.room_id) === Number(p[p.length - 2])
          && r.participant_key === p[p.length - 1]);
        const fake = s.replace(/ WHERE .*$/i, '');
        return applyUpdate(rows, fake + ' WHERE id = id', p);
      }
      return applyUpdate(rows, s, p);
    }
    if (s.startsWith('INSERT INTO chat_call_room_signals')) {
      const row = s.includes('NULL')
        ? { id: st.nextId++, room_id: p[0], from_key: p[1], to_key: null, signal_type: p[2], payload: p[3] }
        : insertRow('chat_call_room_signals', s, p);
      row.created_at = new Date();
      st.roomSignals.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, from_key, to_key, signal_type, payload FROM chat_call_room_signals')) {
      return [st.roomSignals.filter((r) => Number(r.room_id) === Number(p[0]) && r.id > p[1])];
    }
    if (s.startsWith('INSERT INTO chat_call_room_messages')) {
      const row = insertRow('chat_call_room_messages', s, p);
      row.created_at = new Date();
      st.roomMessages.push(row);
      return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, from_key, name, body, created_at FROM chat_call_room_messages')) {
      return [st.roomMessages.filter((r) => Number(r.room_id) === Number(p[0]) && r.id > p[1])];
    }
    if (/^INSERT/i.test(s)) return [{ insertId: st.nextId++, affectedRows: 1 }];
    if (/^(UPDATE|DELETE)/i.test(s)) return [{ affectedRows: 1 }];
    if (/SUM\(|COUNT\(/i.test(s)) return [[{ c: 0 }]];
    return [[]];
  }
  return { state: st, query, execute: query };
}
  const db = makeDb();
  const hash = (pw) => bcrypt.hashSync(pw, 4);
  db.state.agents.push({ id: 1, email: 'owner@example.com', password: hash('owner-pass'), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin' });
  const ID_A = 'a'.repeat(32);
  db.state.conversations.push({ id: 1, chat_identifier: ID_A, visitor_key: ID_A, customer_name: 'Karim', customer_phone: '01700000000', status: 'open', blocked: 0, ip_hash: null, human_requested: 0, joined_agent_id: null, joined_agent_key: null, joined_by_name: null, unread_admin: 0, created_at: new Date(), last_message_at: new Date() });
  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'slim-test-secret',
    shopDb: { query: async () => { throw new Error('no shop db'); } },
    sessionSecret: 'slim-test-session',
    allowedOrigins: ['https://goince.com'],
    uploadDir,
    shopApiUrl: 'https://shop.example',
    shopFetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  function makeClient() {
    const jar = {};
    async function req(method, pathname, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
      for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        const pair = c.split(';')[0]; const idx = pair.indexOf('=');
        if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
      const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, headers: res.headers, text, json };
    }
    const client = {
      req,
      get: (p) => req('GET', p),
      postJson: (p, body) => req('POST', p, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      postForm: (p, fields) => req('POST', p, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }),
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
  try {
    const owner = makeClient();
    await owner.login('owner@example.com', 'owner-pass');
    const guest = makeClient();
    const customer = makeClient();

    // Removed console pages redirect to inbox; public/API 404.
    for (const p of ['/admin/pipeline', '/admin/bookings', '/admin/feedback',
      '/admin/agent-chat', '/admin/agent-groups', '/admin/calls/voice-chat']) {
      const r = await owner.get(p);
      check('removed page redirects: ' + p,
        r.status === 302 && String(r.headers.get('location') || '').endsWith('/admin'),
        'status ' + r.status);
    }
    for (const p of ['/help', '/feedback', '/api/help/articles',
      '/api/booking/options', '/api/v1/conversations', '/call/abc12345.ics']) {
      const r = await guest.get(p);
      check('removed public/API 404: ' + p, r.status === 404, 'status ' + r.status);
    }
    let { csrf } = await owner.csrf('/admin/settings');
    let res = await owner.postForm('/admin/settings/departments', { _csrf: csrf, name: 'Sales' });
    check('removed settings POST 404: departments', res.status === 404);
    res = await owner.postJson('/admin/segments', { _csrf: csrf, name: 'VIP' });
    check('removed POST 404: segments', res.status === 404);
    // Core pages still render.
    res = await owner.get('/admin/settings');
    check('core: settings renders without removed cards',
      res.status === 200 && !res.text.includes('data-settings-nav="departments"')
      && res.text.includes('Auto reply'));
    res = await owner.get('/admin/calls');
    check('core: calls page renders link/group/history',
      res.status === 200 && res.text.includes('calls-new-link')
      && !res.text.includes('calls-schedule-form'));
    res = await guest.get('/api/config');
    check('core: widget config has booking/departments/triggers off',
      res.json && res.json.config
      && res.json.config.booking.enabled === false
      && res.json.config.departments.enabled === false
      && Array.isArray(res.json.config.triggers)
      && res.json.config.triggers.length === 0
      && res.json.config.help.enabled === false);

    // Group room + effects signalling.
    ({ csrf } = await owner.csrf('/admin/calls'));
    res = await owner.postJson('/admin/calls/rooms', { _csrf: csrf, kind: 'scheduled', title: 'Nope', scheduledAt: new Date(Date.now() + 3600e3).toISOString() });
    check('room: scheduled kind refused', res.status === 403);
    res = await owner.postJson('/admin/calls/rooms', { _csrf: csrf, kind: 'voice-chat', title: 'Nope' });
    check('room: voice-chat kind refused', res.status === 403);
    res = await owner.postJson('/admin/calls/rooms', { _csrf: csrf, kind: 'group', title: 'Fun call', video: true, waitingRoom: true });
    check('room: group call link created', res.json && res.json.ok);
    const roomCode = res.json.room.code;
    res = await guest.get('/call/' + roomCode);
    check('room: page carries effects picker + scope toggle',
      res.status === 200 && res.text.includes('fx-grid')
      && res.text.includes('fx-scope-all')
      && res.text.includes('fun-hearts'));
    res = await owner.postJson('/admin/calls/rooms/' + roomCode + '/join-host', { _csrf: csrf });
    const host = res.json.participant;
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/join', { name: 'Rahim' });
    const guestP = res.json.participant;
    await owner.postJson('/api/call-rooms/' + roomCode + '/admit',
      { key: host.key, token: host.token, participantKey: guestP.key });
    // Everyone effect from guest reaches host.
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: guestP.key, token: guestP.token, type: 'event',
      payload: { name: 'effect-state', effect: 'fun-hearts', scope: 'everyone' },
    });
    check('effects: everyone signal accepted', res.json && res.json.ok);
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/poll',
      { key: host.key, token: host.token, since: 0, sinceMsg: 0 });
    check('effects: host receives everyone effect-state',
      res.json.signals.some((x) => x.payload
        && x.payload.name === 'effect-state'
        && x.payload.effect === 'fun-hearts'
        && x.from === guestP.key));
    // Junk effect + only-me scope refused server-side.
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: guestP.key, token: guestP.token, type: 'event',
      payload: { name: 'effect-state', effect: 'hack', scope: 'everyone' },
    });
    check('effects: unknown effect refused', res.status === 400);
    // Host-only control: guest cannot, host can (per person + call).
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: guestP.key, token: guestP.token, type: 'event',
      payload: { name: 'effect-control', enabled: false, target: host.key },
    });
    check('effects: guest cannot control effects', res.status === 403);
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: host.key, token: host.token, type: 'event',
      payload: { name: 'effect-control', enabled: false, target: guestP.key },
    });
    check('effects: host disables one person', res.json && res.json.ok);
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: host.key, token: host.token, type: 'event',
      payload: { name: 'effect-control', enabled: false, target: null },
    });
    check('effects: host disables whole call', res.json && res.json.ok);
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/poll',
      { key: guestP.key, token: guestP.token, since: 0, sinceMsg: 0 });
    check('effects: guest receives both host controls',
      res.json.signals.filter((x) => x.payload
        && x.payload.name === 'effect-control').length >= 2);
    // Screen share state event still works in group call.
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: guestP.key, token: guestP.token, type: 'event',
      payload: { name: 'share-state', on: true },
    });
    check('screen share: share-state still accepted', res.json && res.json.ok);

    // 1:1 call: effect signals refused, normal call unaffected.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'video' });
    check('1:1: video call rings', res.json && res.json.ok);
    ({ csrf } = await owner.csrf('/admin/conversations/1'));
    res = await owner.postJson('/admin/conversations/1/call/signal', { _csrf: csrf, type: 'accept' });
    check('1:1: owner accepts', res.json && res.json.ok);
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', {
      type: 'event',
      payload: { name: 'effect-state', effect: 'fun-hearts', scope: 'everyone' },
    });
    check('1:1: effect-state refused (group only)', res.status === 403);
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', {
      type: 'event', payload: { name: 'share-state', on: true },
    });
    check('1:1: screen share state still accepted', res.json && res.json.ok);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) { console.log('FAILURES:\n- ' + failures.join('\n- ')); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
