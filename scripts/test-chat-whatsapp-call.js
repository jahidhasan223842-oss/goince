// WhatsApp-style calling (feat/chat-whatsapp-call + group): event
// signals (reaction/hand/chat/hold/video-switch/message),
// settings toggles, silence-unknown, call history, and the
// shared client extras. Boots the real chat service on a
// minimal in-memory DB; no network.
//
// Run:  node scripts/test-chat-whatsapp-call.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const chatCalls = require('../chat-service/lib/chat-calls');
const chatConfig = require('../chat-service/lib/chat-config');

// ---------- unit: lib ----------
check('lib: reaction whitelist (WhatsApp set), others refused',
  chatCalls.cleanCallEvent({ name: 'reaction', emoji: '❤️' }).emoji === '❤️'
  && chatCalls.cleanCallEvent({ name: 'reaction', emoji: '💣' }) === null
  && chatCalls.cleanCallEvent({ name: 'hack', x: 1 }) === null
  && chatCalls.cleanCallEvent(null) === null);
check('lib: chat/message cleaned + capped, empty refused',
  chatCalls.cleanCallEvent({ name: 'chat', text: '  hello  ' }).text === 'hello'
  && chatCalls.cleanCallEvent({ name: 'chat', text: '   ' }) === null
  && chatCalls.cleanCallEvent({ name: 'chat', text: 'x'.repeat(900) }).text.length === 500);
check('lib: boolean events normalise strictly',
  chatCalls.cleanCallEvent({ name: 'hand', raised: 'yes' }).raised === false
  && chatCalls.cleanCallEvent({ name: 'hold', on: true }).on === true
  && chatCalls.cleanCallEvent({ name: 'share-state', on: true }).sharing === true
  && chatCalls.cleanCallEvent({ name: 'quality', level: 'great' }) === null);
check('lib: quality classification thresholds',
  chatCalls.classifyQuality({ rttMs: 50, jitterMs: 5, lossPct: 0 }) === 'excellent'
  && chatCalls.classifyQuality({ rttMs: 250 }) === 'good'
  && chatCalls.classifyQuality({ rttMs: 600 }) === 'poor'
  && chatCalls.classifyQuality({ lossPct: 20 }) === 'poor');
check('lib: unknown caller = no real name and no phone',
  chatCalls.isUnknownCaller({ customer_name: 'Guest', customer_phone: null }) === true
  && chatCalls.isUnknownCaller({ customer_name: '', customer_phone: '' }) === true
  && chatCalls.isUnknownCaller({ customer_name: 'Karim', customer_phone: null }) === false
  && chatCalls.isUnknownCaller({ customer_name: 'Guest', customer_phone: '01...' }) === false);
check('lib: public settings carry no secrets, max group clamped to 8',
  chatCalls.publicCallSettings({ maxGroupParticipants: 32 }).maxGroup === 8
  && chatCalls.publicCallSettings({}).ringtone === 'classic'
  && !JSON.stringify(chatCalls.publicCallSettings({ turnApiToken: 'x' })).includes('turn'));
check('config: WhatsApp call defaults on, silence-unknown off',
  (() => {
    const cfg = chatConfig.sanitizeConfig({});
    return cfg.groupCallsEnabled === true && cfg.callLinksEnabled === true
      && cfg.scheduledCallsEnabled === true && cfg.voiceChatEnabled === true
      && cfg.callEffectsEnabled === true && cfg.silenceUnknownCallers === false
      && cfg.callQuality === 'auto' && cfg.maxGroupParticipants === 8;
  })());
check('config: bad quality/ringtone/group values sanitised',
  chatConfig.sanitizeConfig({ callQuality: '4k' }).callQuality === 'auto'
  && chatConfig.sanitizeConfig({ callRingtone: 'loud' }).callRingtone === 'classic'
  && chatConfig.sanitizeConfig({ maxGroupParticipants: 99 }).maxGroupParticipants === 8
  && chatConfig.sanitizeConfig({ maxGroupParticipants: 1 }).maxGroupParticipants === 2);

check('lib: room code unguessable shape + validation',
  chatCalls.isRoomCode(chatCalls.makeRoomCode((n) => Buffer.alloc(n, 7)))
  && !chatCalls.isRoomCode('short') && !chatCalls.isRoomCode('bad code!'));
check('lib: scheduled time must be future',
  chatCalls.cleanScheduledAt(new Date(Date.now() + 3600e3).toISOString()) instanceof Date
  && chatCalls.cleanScheduledAt(new Date(Date.now() - 3600e3).toISOString()) === null
  && chatCalls.cleanScheduledAt('nope') === null);
check('lib: ICS has event, join URL and 15-min alarm',
  (() => {
    const ics = chatCalls.buildIcs(
      { code: 'abc12345', title: 'Order; talk', scheduled_at: new Date(Date.now() + 3600e3) },
      'https://expert.goince.com/call/abc12345');
    return ics.includes('BEGIN:VEVENT') && ics.includes('TRIGGER:-PT15M')
      && ics.includes('https://expert.goince.com/call/abc12345')
      && ics.includes('Order\\; talk');
  })());
check('lib: hand queue earliest first',
  JSON.stringify(chatCalls.handQueue([
    { key: 'b', handRaisedAt: '2026-12-16T10:01:00Z' },
    { key: 'a', handRaisedAt: '2026-12-16T10:00:00Z' },
    { key: 'c', handRaisedAt: null },
  ])) === JSON.stringify(['a', 'b']));
check('schema: room tables via probe + plain ADD COLUMN statements',
  (() => {
    const schema = require('../chat-service/lib/schema');
    return schema.SCHEMA_STATEMENTS.some((s) => s.includes('CREATE TABLE IF NOT EXISTS chat_call_rooms'))
      && schema.SCHEMA_STATEMENTS.some((s) => s.includes('CREATE TABLE IF NOT EXISTS chat_call_participants'))
      && schema.CHARSET_TABLES.includes('chat_call_rooms');
  })());
check('room page: mesh grid/speaker/pin/hand/host/chat/share/effects',
  (() => {
    const room = read('chat-service/views/call-room.ejs');
    return ['ensurePeer', 'renderTiles', 'handQueue', 'host-mute',
      'getDisplayMedia({ video: true, audio: true })', 'captureStream',
      'waiting-card', 'preview-video', 'setSinkId', 'requestPictureInPicture']
      .every((s) => room.includes(s));
  })());
check('calls page: link/group/scheduled/voice-chat/history',
  (() => {
    const page = read('chat-service/views/calls.ejs');
    return ['calls-new-link', 'calls-new-group', 'calls-schedule-form',
      '/admin/calls/voice-chat', 'Call history'].every((s) => page.includes(s));
  })());

// ---------- static: shared client ----------
const blockOf = (src) => src.slice(
  src.indexOf('// ==== GLC CALL CLIENT START ===='),
  src.indexOf('// ==== GLC CALL CLIENT END ===='));
const widgetBlock = blockOf(read('public/js/live-chat.js'));
const consoleBlock = blockOf(read('chat-service/views/conversation.ejs'));
check('client: block identical widget + console', widgetBlock === consoleBlock);
check('client: switch/flip/hold/hand/chat/reaction wiring present',
  ['requestVideoSwitch', 'flipCamera', 'toggleHold', 'sendReaction',
    'sendCallChat', "sendEvent('video-request')",
    "sendEvent('hand'", 'handleCallEvent']
    .every((s) => widgetBlock.includes(s)));
check('client: output select (setSinkId) + bluetooth hint + volume',
  widgetBlock.includes('setSinkId')
  && widgetBlock.includes('enumerateDevices')
  && widgetBlock.includes('bluetoothHint')
  && widgetBlock.includes('glc-call-x-volume'));
check('client: audio processing + HD quality constraints',
  widgetBlock.includes('noiseSuppression')
  && widgetBlock.includes('echoCancellation')
  && widgetBlock.includes('autoGainControl')
  && widgetBlock.includes('data-saver')
  && widgetBlock.includes('maxBitrate'));
check('client: effects canvas + performance guard + honest note',
  widgetBlock.includes('captureStream')
  && widgetBlock.includes('slowFrames')
  && widgetBlock.includes('effectsNote')
  && widgetBlock.includes('bg-teal'));
check('client: ringtone choices + vibration + flash',
  widgetBlock.includes('playRingtoneOnce')
  && widgetBlock.includes('navigator.vibrate')
  && widgetBlock.includes('glc-call-flash')
  && widgetBlock.includes('ringtone_chime'));
check('client: quality stats + poor-connection audio-only prompt',
  widgetBlock.includes('getStats')
  && widgetBlock.includes('classifyCallQuality')
  && widgetBlock.includes('audioOnly'));
check('client: pre-accept mute/camera/preview + missed actions + history',
  widgetBlock.includes('preMute') && widgetBlock.includes('preCamOff')
  && widgetBlock.includes('togglePreview')
  && widgetBlock.includes('glc-call-x-voicenote')
  && widgetBlock.includes("callApi('/history')"));
check('client: call waiting banner actions',
  widgetBlock.includes('holdAndAnswer')
  && widgetBlock.includes('endAndAnswer')
  && widgetBlock.includes('waitingSignal'));
check('client: screen share asks for audio too',
  widgetBlock.includes('getDisplayMedia({ video: true, audio: true })'));
check('client: Bangla widget strings + English console strings',
  widgetBlock.includes('ক্যামেরা ঘোরান')
  && widgetBlock.includes('Flip camera')
  && widgetBlock.includes('এনক্রিপ্টেড সংযোগ (DTLS-SRTP)')
  && widgetBlock.includes('Encrypted connection (DTLS-SRTP)'));
check('client: honest encryption copy, no WhatsApp E2EE claim',
  !/signal protocol|whatsapp.*end-to-end/i.test(widgetBlock));
check('settings UI: all WhatsApp toggles present',
  ['group_calls_enabled', 'call_links_enabled', 'scheduled_calls_enabled',
    'voice_chat_enabled', 'call_waiting_room_enabled', 'call_effects_enabled',
    'call_reactions_enabled', 'call_vibration_enabled',
    'silence_unknown_callers', 'call_quality', 'call_ringtone',
    'max_group_participants', 'whatsapp_calls_present']
    .every((s) => read('chat-service/views/settings.ejs').includes(s)));

// ---------- server integration ----------
(async () => {
  const uploadDir = path.join(__dirname, '..', '.test-chat-whatsapp-uploads');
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
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: hash('owner-pass'), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin' });
  const ID_A = 'a'.repeat(32);
  const ID_B = 'b'.repeat(32);
  db.state.conversations.push(
    { id: 1, chat_identifier: ID_A, visitor_key: ID_A, customer_name: 'Karim', customer_phone: '01700000000', status: 'open', blocked: 0, ip_hash: null, human_requested: 0, joined_agent_id: null, joined_agent_key: null, joined_by_name: null, unread_admin: 0, created_at: new Date(), last_message_at: new Date() },
    { id: 2, chat_identifier: ID_B, visitor_key: ID_B, customer_name: 'Guest', customer_phone: null, status: 'open', blocked: 0, ip_hash: null, human_requested: 0, joined_agent_id: null, joined_agent_key: null, joined_by_name: null, unread_admin: 0, created_at: new Date(), last_message_at: new Date() });

  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'whatsapp-test-secret',
    shopDb: { query: async () => { throw new Error('no shop db'); } },
    sessionSecret: 'whatsapp-test-session',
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
      postJson: (p, body) => req('POST', p, {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }),
      postForm: (p, fields) => req('POST', p, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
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

  try {
    const owner = makeClient();
    await owner.login('owner@example.com', 'owner-pass');
    const customer = makeClient();
    const guest = makeClient();

    // Settings save: WhatsApp toggles + quality/ringtone/group limit.
    let { csrf } = await owner.csrf('/admin/settings');
    let res = await owner.postForm('/admin/settings', {
      _csrf: csrf, calls_present: '1', calls_enabled: '1',
      screen_share_enabled: '1', whatsapp_calls_present: '1',
      group_calls_enabled: '1', call_links_enabled: '1',
      scheduled_calls_enabled: '1', voice_chat_enabled: '1',
      call_waiting_room_enabled: '1', call_effects_enabled: '1',
      call_reactions_enabled: '1', call_vibration_enabled: '1',
      silence_unknown_callers: '1', call_noise_suppression: '1',
      call_echo_cancellation: '1', call_auto_gain: '1',
      call_quality: 'hd', call_ringtone: 'chime',
      max_group_participants: '6',
    });
    check('settings: WhatsApp call section saves', res.status === 302);

    // Unknown guest rings: silenced in poll + console payload.
    res = await guest.postJson('/api/conversations/' + ID_B + '/call/start', { kind: 'voice' });
    check('call: unknown guest can still call', res.json && res.json.ok);
    res = await guest.get('/api/conversations/' + ID_B + '/call/poll?since=0');
    check('poll: silentIncoming for unknown caller + call settings shipped',
      res.json.silentIncoming === true
      && res.json.callSettings.quality === 'hd'
      && res.json.callSettings.ringtone === 'chime'
      && res.json.callSettings.maxGroup === 6);
    // Reject-with-message while ringing (callee side only).
    ({ csrf } = await owner.csrf('/admin/conversations/2'));
    res = await owner.postJson('/admin/conversations/2/call/signal', {
      _csrf: csrf, type: 'event',
      payload: { name: 'message', text: 'Please message instead' },
    });
    check('event: reject-with-message accepted while ringing',
      res.json && res.json.ok
      && db.state.messages.some((m) => m.includes('Please message instead')));
    res = await guest.postJson('/api/conversations/' + ID_B + '/call/signal', {
      type: 'event', payload: { name: 'message', text: 'me too' },
    });
    check('event: caller cannot message-reply own call', res.status === 409);
    res = await owner.postJson('/admin/conversations/2/call/signal', {
      _csrf: csrf, type: 'reject',
    });
    check('call: guest call rejected', res.json && res.json.ok);

    // Known customer call: events only after accept.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'video' });
    check('call: known customer video call rings', res.json && res.json.ok);
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', {
      type: 'event', payload: { name: 'reaction', emoji: '❤️' },
    });
    check('event: reaction refused before accept', res.status === 409);
    ({ csrf } = await owner.csrf('/admin/conversations/1'));
    res = await owner.postJson('/admin/conversations/1/call/signal', {
      _csrf: csrf, type: 'accept',
    });
    check('call: owner accepts', res.json && res.json.ok
      && res.json.call.status === 'accepted');
    // REGRESSION (fix/chat-call-mobile-clean): 'resume' must be
    // accepted by the REAL server after accept - it was missing
    // from CALL_SIGNAL_TYPES, so every navigation/refresh
    // auto-resume was refused and the call died. The mock-hub
    // suite allowed it, which is why this slipped through.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', {
      type: 'resume',
    });
    check('resume: accepted by real server after accept (navigation auto-resume)',
      res.json && res.json.ok, JSON.stringify(res.json));
    res = await owner.get('/admin/conversations/1/call/poll?since=0');
    check('resume: relayed to the other side (shows Reconnecting, not ended)',
      res.json && res.json.ok
      && (res.json.signals || []).some((x) => x.type === 'resume')
      && res.json.call && res.json.call.status === 'accepted');
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', {
      type: 'event', payload: { name: 'reaction', emoji: '💣' },
    });
    check('event: non-WhatsApp reaction refused', res.status === 400);
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', {
      type: 'event', payload: { name: 'reaction', emoji: '😂' },
    });
    check('event: reaction relayed after accept', res.json && res.json.ok);
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', {
      type: 'event', payload: { name: 'chat', text: 'Order number 123' },
    });
    check('event: in-call chat saved to thread as customer message',
      res.json && res.json.ok
      && db.state.messages.some((m) => m[1] === 'customer' && m.includes('Order number 123')));
    res = await owner.postJson('/admin/conversations/1/call/signal', {
      _csrf: csrf, type: 'event', payload: { name: 'hand', raised: true },
    });
    check('event: raise hand from agent', res.json && res.json.ok);
    res = await customer.get('/api/conversations/' + ID_A + '/call/poll?since=0');
    check('poll: events delivered to peer with payloads',
      res.json.signals.some((s) => s.type === 'event'
        && s.payload && s.payload.name === 'hand' && s.payload.raised === true));
    check('poll: known caller not silenced', res.json.silentIncoming === false);

    // Call waiting: second customer rings during the live call.
    res = await guest.postJson('/api/conversations/' + ID_B + '/call/start', { kind: 'voice' });
    check('waiting: second call rings', res.json && res.json.ok);
    res = await owner.get('/admin/conversations/1/call/poll?since=0');
    check('waiting: agent poll lists the waiting call (silenced unknown)',
      Array.isArray(res.json.waitingCalls)
      && res.json.waitingCalls.length === 1
      && res.json.waitingCalls[0].conversationId === 2
      && res.json.waitingCalls[0].silent === true);
    ({ csrf } = await owner.csrf('/admin/conversations/2'));
    res = await owner.postJson('/admin/conversations/2/call/signal', {
      _csrf: csrf, type: 'reject',
    });
    check('waiting: reject from waiting banner endpoint works',
      res.json && res.json.ok);

    // End + history both sides.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', { type: 'end' });
    check('call: end lands', res.json && res.json.ok);
    res = await customer.get('/api/conversations/' + ID_A + '/call/history');
    check('history: widget history lists the call',
      res.json && res.json.ok && res.json.history.length >= 1
      && res.json.history[0].kind === 'video');
    res = await owner.get('/admin/calls/history.json');
    check('history: console history lists all calls with customer names',
      res.json && res.json.ok && res.json.history.length >= 3
      && res.json.history.some((h) => h.customerName === 'Karim'));
    res = await guest.get('/admin/calls/history.json');
    check('history: signed-out console history refused', res.status === 302);
    // ---- group / link / scheduled / voice chat ----
    ({ csrf } = await owner.csrf('/admin/calls'));
    res = await owner.get('/admin/calls');
    check('calls page: renders with create/schedule/voice-chat/history',
      res.status === 200 && res.text.includes('calls-new-link')
      && res.text.includes('Voice chat') && res.text.includes('Call history'));
    res = await owner.postJson('/admin/calls/rooms', {
      _csrf: csrf, kind: 'link', title: 'Support call', video: true, waitingRoom: true,
    });
    check('room: call link created with unguessable code',
      res.json && res.json.ok && /^[A-Za-z0-9_-]{8,24}$/.test(res.json.room.code)
      && res.json.url.includes('/call/' + res.json.room.code));
    const roomCode = res.json.room.code;
    res = await guest.get('/call/' + roomCode);
    check('room: public join page renders (Bangla first)',
      res.status === 200 && res.text.includes('কলে যোগ দিন'));
    res = await guest.get('/api/call-rooms/' + roomCode);
    check('room: preview info before joining',
      res.json && res.json.ok && Array.isArray(res.json.participants));
    // Host joins direct; guest waits; no signaling while waiting.
    res = await owner.postJson('/admin/calls/rooms/' + roomCode + '/join-host', { _csrf: csrf });
    check('room: host joins direct as host',
      res.json && res.json.ok && res.json.participant.status === 'joined'
      && res.json.participant.role === 'host');
    const host = res.json.participant;
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/join', { name: 'Rahim' });
    check('room: guest lands in waiting room',
      res.json && res.json.ok && res.json.participant.status === 'waiting');
    const guestP = res.json.participant;
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: guestP.key, token: guestP.token, type: 'offer',
      payload: { type: 'offer', sdp: 'v=0' },
    });
    check('room: waiting guest gets no media signaling', res.status === 403);
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/poll', {
      key: guestP.key, token: 'wrong-token', since: 0,
    });
    check('room: wrong participant token refused', res.status === 403);
    // Non-host cannot admit; host admits.
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/admit', {
      key: guestP.key, token: guestP.token, participantKey: guestP.key,
    });
    check('room: guest cannot admit themselves', res.status === 403);
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/admit', {
      key: host.key, token: host.token, participantKey: guestP.key,
    });
    check('room: host admits guest', res.json && res.json.ok);
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/poll', {
      key: guestP.key, token: guestP.token, since: 0, sinceMsg: 0,
    });
    check('room: admitted guest sees participants incl host',
      res.json && res.json.me.status === 'joined'
      && res.json.participants.length >= 2);
    // Mesh signaling addressed per participant + broadcast event.
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: guestP.key, token: guestP.token, to: host.key, type: 'offer',
      payload: { type: 'offer', sdp: 'v=0 guest-offer' },
    });
    check('room: addressed offer accepted', res.json && res.json.ok);
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/signal', {
      key: guestP.key, token: guestP.token, type: 'event',
      payload: { name: 'reaction', emoji: '👍' },
    });
    check('room: broadcast reaction accepted', res.json && res.json.ok);
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/poll', {
      key: host.key, token: host.token, since: 0, sinceMsg: 0,
    });
    check('room: host receives offer + reaction, join notification seen',
      res.json.signals.some((s) => s.type === 'offer' && s.from === guestP.key)
      && res.json.signals.some((s) => s.type === 'event'
        && s.payload && s.payload.name === 'reaction'));
    // In-call chat + hand state + host mute/remove.
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/chat', {
      key: guestP.key, token: guestP.token, text: 'Hello everyone',
    });
    check('room: in-call chat saved', res.json && res.json.ok);
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/state', {
      key: guestP.key, token: guestP.token, muted: false, camOff: false, hand: true,
    });
    check('room: raise hand state saved', res.json && res.json.ok);
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/poll', {
      key: host.key, token: host.token, since: 0, sinceMsg: 0,
    });
    check('room: host sees chat + hand queue',
      res.json.messages.some((m) => m.body === 'Hello everyone')
      && res.json.handQueue.includes(guestP.key));
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/mute', {
      key: host.key, token: host.token, participantKey: guestP.key,
    });
    check('room: host mutes guest', res.json && res.json.ok);
    res = await guest.postJson('/api/call-rooms/' + roomCode + '/poll', {
      key: guestP.key, token: guestP.token, since: 0, sinceMsg: 0,
    });
    check('room: guest receives host-mute event',
      res.json.signals.some((s) => s.payload && s.payload.name === 'host-mute'
        && s.payload.target === guestP.key));
    // Invite agent (rings console) + customer (thread link).
    res = await owner.postJson('/admin/calls/rooms/' + roomCode + '/invite', {
      _csrf: csrf, conversationId: 1,
    });
    check('room: invite customer sends thread link',
      res.json && res.json.ok
      && db.state.messages.some((m) => String(m[2] || '').includes('/call/' + roomCode)));
    res = await customer.get('/api/conversations/' + ID_A + '/call/poll?since=0');
    check('room: widget poll carries group invite banner data',
      res.json.roomInvite && res.json.roomInvite.code === roomCode);
    // Scheduled call + ICS + reminder payload.
    const soon = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    res = await owner.postJson('/admin/calls/rooms', {
      _csrf: csrf, kind: 'scheduled', title: 'Order talk', scheduledAt: soon, video: true,
    });
    check('scheduled: created in scheduled state',
      res.json && res.json.ok && res.json.room.status === 'scheduled');
    const schedCode = res.json.room.code;
    res = await guest.get('/call/' + schedCode + '.ics');
    check('scheduled: ICS download with join link + alarm',
      res.status === 200 && res.text.includes('BEGIN:VEVENT')
      && res.text.includes('/call/' + schedCode)
      && res.text.includes('TRIGGER:-PT15M'));
    res = await owner.postJson('/admin/calls/rooms', {
      _csrf: csrf, kind: 'scheduled', title: 'Past',
      scheduledAt: new Date(Date.now() - 3600e3).toISOString(),
    });
    check('scheduled: past time refused', res.status === 400);
    // Voice chat: pinned room, direct join, no waiting.
    res = await owner.get('/admin/calls/voice-chat');
    check('voice chat: redirects to pinned room',
      res.status === 302 && String(res.headers.get('location') || '').startsWith('/call/'));
    const voiceCode = String(res.headers.get('location')).split('/call/')[1];
    res = await guest.postJson('/api/call-rooms/' + voiceCode + '/join', { name: 'Sakib' });
    check('voice chat: guest joins directly without ringing/waiting',
      res.json && res.json.ok && res.json.participant.status === 'joined');
    // Add participant from 1:1 (agent + customer paths).
    ({ csrf } = await owner.csrf('/admin/conversations/1'));
    res = await owner.postJson('/admin/conversations/1/call/add-participant', { _csrf: csrf });
    check('add participant: agent creates group room + thread link',
      res.json && res.json.ok && res.json.room.kind === 'group');
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/add-participant', {});
    check('add participant: customer creates group room',
      res.json && res.json.ok && res.json.room.kind === 'group');
    // Host ends room for all.
    res = await owner.postJson('/api/call-rooms/' + roomCode + '/end', {
      key: host.key, token: host.token,
    });
    check('room: host ends for all', res.json && res.json.ok);
    res = await guest.get('/api/call-rooms/' + roomCode);
    check('room: ended status visible', res.json.room.status === 'ended');
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) { console.log('FAILURES:\n- ' + failures.join('\n- ')); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
