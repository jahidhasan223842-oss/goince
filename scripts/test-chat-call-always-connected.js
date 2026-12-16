// feat/chat-call-always-connected: an accepted voice/video call
// never auto-expires by default. A side that disappears
// (browser killed, phone offline, app switched away) rejoins
// the same call minutes/hours later; the other side sees
// Reconnecting + elapsed and can end manually. Heartbeat, wake
// lock, floating PiP window (document PiP with controls, video
// PiP fallback), persistent Return/End notification, silent
// audio keepalive + Media Session, reconnect on
// online/visibility/pageshow/focus, ICE restart indefinitely
// with backoff. Owner/Admin setting: reconnect grace, Never
// expire default (1h/6h/24h caps). Honest limit in the UI: if
// the phone OS kills the browser, sound pauses until return.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-call-always-connected.js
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
const blockOf = (src) => src.slice(
  src.indexOf('// ==== GLC CALL CLIENT START ===='),
  src.indexOf('// ==== GLC CALL CLIENT END ===='));
const widgetJs = read('public/js/live-chat.js');
const block = blockOf(widgetJs);
const serverSrc = read('chat-service/server.js');
const settingsEjs = read('chat-service/views/settings.ejs');
const alerts = read('chat-service/views/partials/alerts-script.ejs');
const roomEjs = read('chat-service/views/call-room.ejs');
const shopSw = read('public/sw.js');

// ---------- lib: grace + presence ----------
const chatCalls = require('../chat-service/lib/chat-calls');
const chatConfig = require('../chat-service/lib/chat-config');
check('lib: grace choices, Never expire is the clean default',
  JSON.stringify(chatCalls.RECONNECT_GRACE_CHOICES) === '[0,60,360,1440]'
  && chatCalls.cleanReconnectGraceMinutes(undefined) === 0
  && chatCalls.cleanReconnectGraceMinutes('999') === 0
  && chatCalls.cleanReconnectGraceMinutes('1440') === 1440
  && chatConfig.DEFAULT_CONFIG.callReconnectGraceMinutes === 0
  && chatConfig.sanitizeConfig({}).callReconnectGraceMinutes === 0
  && chatConfig.sanitizeConfig({ callReconnectGraceMinutes: 360 })
    .callReconnectGraceMinutes === 360);
const HOUR = 3600 * 1000;
check('lib: never-expire never expires, finite grace caps silence',
  chatCalls.isReconnectExpired(Date.now() - 72 * HOUR, Date.now(), {}) === false
  && chatCalls.isReconnectExpired(Date.now() - 2 * HOUR, Date.now(),
    { callReconnectGraceMinutes: 60 }) === true
  && chatCalls.isReconnectExpired(Date.now() - 30 * 60 * 1000, Date.now(),
    { callReconnectGraceMinutes: 60 }) === false);
const now = Date.now();
const presence = chatCalls.callPresence(
  { agent: now - 5000, customer: now - 3 * HOUR }, 'agent', now);
check('lib: presence = Reconnecting + elapsed for the gone side',
  presence.peerPresent === false && presence.reconnecting === true
  && presence.reconnectingForSeconds >= 3 * 3600 - 5
  && chatCalls.callPresence({ agent: now, customer: now }, 'agent', now)
    .peerPresent === true);
check('lib: public settings expose grace, no secrets',
  chatCalls.publicCallSettings({}).reconnectNeverExpire === true
  && chatCalls.publicCallSettings({ callReconnectGraceMinutes: 60 })
    .reconnectGraceMinutes === 60);
check('lib: joined room participant silent 3h reads Reconnecting',
  chatCalls.publicParticipant(
    { participant_key: 'p1', status: 'joined', last_seen_at: new Date(now - 3 * HOUR) }, now)
    .reconnecting === true);

// ---------- static contracts ----------
check('call client identical widget + console',
  block === blockOf(read('chat-service/views/conversation.ejs')));
check('server: no accepted-call idle expiry; finite grace only via setting',
  !serverSrc.includes('CALL_ACCEPTED_IDLE_MS')
  && serverSrc.includes('chatCalls.reconnectGraceMs(cfg) > 0')
  && serverSrc.includes('presence,')
  && serverSrc.includes("status IN ('ringing', 'accepted')"));
check('settings: English Never-expire select + honest limit note',
  settingsEjs.includes('name="call_reconnect_grace_minutes"')
  && settingsEjs.includes('Never expire (recommended')
  && settingsEjs.includes('Up to 24 hours')
  && settingsEjs.includes('sound pauses until the person reopens the page')
  && settingsEjs.includes('Only the owner/Admin can change this'));
check('client: heartbeat + wake lock + silent keepalive + Media Session',
  block.includes('startCallHeartbeat()')
  && block.includes('}, 10000);')
  && block.includes("navigator.wakeLock.request('screen')")
  && block.includes('gain.gain.value = 0.0001')
  && block.includes('navigator.mediaSession')
  && block.includes("setActionHandler('hangup'")
  && block.includes("setActionHandler('enterpictureinpicture'"));
check('client: floating window = document PiP controls, video PiP fallback, tap returns',
  block.includes('window.documentPictureInPicture.requestWindow')
  && block.includes('openDocumentPip()')
  && block.includes('openVideoPip()')
  && block.includes('remote.requestPictureInPicture()')
  && block.includes('remote.autoPictureInPicture = true')
  && block.includes('CS.returnToCall')
  && block.includes("endBtn.addEventListener('click'"));
check('client: persistent notification Return/End, requireInteraction',
  block.includes("tag: 'glc-ongoing-call'")
  && block.includes('requireInteraction: true')
  && block.includes("{ action: 'return', title: CS.returnToCall }")
  && block.includes("{ action: 'end', title: CS.end }"));
check('both SWs: Return focuses/reopens, End relays to all call pages',
  shopSw.includes("data.glcCall && event.action === 'end'")
  && shopSw.includes("'glc-call-return'")
  && serverSrc.includes('glc-call-return')
  && serverSrc.includes('glc-call-end'));
check('client: reconnect on online/offline/visibility/pageshow/focus',
  block.includes("window.addEventListener('online'")
  && block.includes("window.addEventListener('offline'")
  && block.includes("window.addEventListener('pageshow'")
  && block.includes("window.addEventListener('focus'")
  && block.includes("document.addEventListener('visibilitychange'")
  && block.includes('handleCallReturn'));
check('client: ICE + resume retry indefinitely with backoff, no caps',
  block.includes('scheduleIceRestart(retryBackoffMs(callState.restartAttempts))')
  && block.includes('scheduleResumeRetry()')
  && !block.includes('restartAttempts < 2')
  && !block.includes('resumeAttempts < 4')
  && block.includes('Math.min(30000'));
check('client: Reconnecting + elapsed, honest note EN + Bangla',
  block.includes("reconnectingFor: 'Reconnecting… {time}'")
  && block.includes("reconnectingFor: 'আবার সংযোগ হচ্ছে… {time}'")
  && block.includes('sound pauses — reopen this page and the same call resumes automatically')
  && block.includes('শব্দ থেমে যাবে — এই পেজ আবার খুললেই একই কল নিজে থেকে আবার শুরু হবে')
  && block.includes('The call stays open until you end it.'));
check('client: popup close resumes inline; no-session call offers rejoin',
  block.includes('goneFor <= 4000')
  && !block.includes('goneFor > 540000')
  && block.includes('No automatic mic prompt, no stealing'));
check('console pill: way back with no time limit + Reconnecting elapsed',
  alerts.includes('var resumable = session && session.hostGoneAt;')
  && alerts.includes("' · Reconnecting · ' + clock"));
check('room: saved seat restore, heartbeat, ICE backoff, PiP on hide',
  roomEjs.includes('glc-room-session-')
  && roomEjs.includes('restoreRoomSession')
  && roomEjs.includes('startRoomHeartbeat()')
  && roomEjs.includes('peer.restartTimer')
  && roomEjs.includes('video.requestPictureInPicture()')
  && roomEjs.includes('আবার সংযোগ হচ্ছে…'));

// ---------- real server ----------
(async () => {
  const uploadDir = path.join(__dirname, '..', '.test-call-always-uploads');
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir, { recursive: true });
  const wa = read('scripts/test-chat-whatsapp-call.js');
  const makeDbSrc = wa.slice(wa.indexOf('  function makeDb()'),
    wa.indexOf('\n  const db = makeDb();'));
  const makeDb = eval('(' + makeDbSrc.trim() + ')');
  const db = makeDb();
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: bcrypt.hashSync('owner-pass', 4), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin' },
    { id: 2, email: 'agent@example.com', password: bcrypt.hashSync('agent-pass', 4), name: 'Agent', is_active: 1, is_owner: 0, shop_managed: 0, role: 'agent' });
  const ID_A = 'a'.repeat(32);
  db.state.conversations.push(
    { id: 1, chat_identifier: ID_A, visitor_key: ID_A, customer_name: 'Karim', customer_phone: '01700000000', status: 'open', blocked: 0, ip_hash: null, human_requested: 0, joined_agent_id: null, joined_agent_key: null, joined_by_name: null, unread_admin: 0, created_at: new Date(), last_message_at: new Date() });
  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'always-test-secret',
    shopDb: { query: async () => { throw new Error('no shop db'); } },
    sessionSecret: 'always-test-session',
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
      return { status: res.status, text, json };
    }
    const client = {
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

    let res = await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'video' });
    check('server: customer starts video call', res.json && res.json.ok,
      JSON.stringify(res.json));
    let { csrf } = await owner.csrf('/admin/conversations/1');
    res = await owner.postJson('/admin/conversations/1/call/signal', { _csrf: csrf, type: 'accept' });
    check('server: owner accepts', res.json && res.json.ok
      && res.json.call.status === 'accepted', JSON.stringify(res.json));
    res = await customer.get('/api/conversations/' + ID_A + '/call/poll?since=0');
    check('server: poll ships never-expire setting + presence',
      res.json && res.json.callSettings
      && res.json.callSettings.reconnectNeverExpire === true
      && res.json.presence && res.json.presence.peerPresent === true,
      JSON.stringify(res.json && res.json.callSettings));

    // Both sides vanish for 3 hours (browser killed / offline).
    const threeHoursAgo = new Date(Date.now() - 3 * HOUR);
    db.state.calls[0].answered_at = threeHoursAgo;
    db.state.signals.forEach((x) => { x.created_at = threeHoursAgo; });
    res = await owner.get('/admin/conversations/1/call/poll?since=0');
    check('server: 3-hour silence — call still accepted, Reconnecting + elapsed',
      res.json && res.json.call && res.json.call.status === 'accepted'
      && res.json.presence && res.json.presence.reconnecting === true
      && res.json.presence.reconnectingForSeconds >= 3 * 3600 - 10,
      JSON.stringify(res.json && res.json.presence));

    // Customer returns hours later: same call resumes.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', { type: 'resume' });
    check('server: resume after 3 hours accepted', res.json && res.json.ok
      && res.json.call.status === 'accepted', JSON.stringify(res.json));
    res = await owner.get('/admin/conversations/1/call/poll?since=0');
    check('server: other side gets resume, call still accepted',
      res.json && (res.json.signals || []).some((x) => x.type === 'resume')
      && res.json.call && res.json.call.status === 'accepted');

    // Manual end still ends it (the only way, by default).
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', { type: 'end' });
    check('server: manual end ends the call', res.json && res.json.ok
      && res.json.call.status === 'ended', JSON.stringify(res.json));

    // Settings page carries the select for the owner.
    res = await owner.get('/admin/settings');
    check('server: settings page shows Never expire select',
      res.text.includes('call_reconnect_grace_minutes')
      && res.text.includes('Never expire'));

    // Finite grace: owner caps at 1 hour, 2-hour silence ends.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'voice' });
    check('server: second call starts', res.json && res.json.ok);
    ({ csrf } = await owner.csrf('/admin/conversations/1'));
    res = await owner.postJson('/admin/conversations/1/call/signal', { _csrf: csrf, type: 'accept' });
    check('server: second call accepted', res.json && res.json.ok);
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings', {
      _csrf: csrf, calls_present: '1', calls_enabled: '1',
      screen_share_enabled: '1', whatsapp_calls_present: '1',
      group_calls_enabled: '1', call_links_enabled: '1',
      scheduled_calls_enabled: '1', voice_chat_enabled: '1',
      call_waiting_room_enabled: '1', call_effects_enabled: '1',
      call_reactions_enabled: '1', call_vibration_enabled: '1',
      call_noise_suppression: '1', call_echo_cancellation: '1',
      call_auto_gain: '1', call_quality: 'auto', call_ringtone: 'classic',
      max_group_participants: '8', call_reconnect_grace_minutes: '60',
    });
    check('server: owner saves 1-hour grace', res.status === 302,
      String(res.status));
    res = await customer.get('/api/conversations/' + ID_A + '/call/poll?since=0');
    check('server: poll ships finite grace to clients',
      res.json && res.json.callSettings
      && res.json.callSettings.reconnectGraceMinutes === 60
      && res.json.call && res.json.call.status === 'accepted',
      JSON.stringify(res.json && res.json.callSettings));
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR);
    const call2 = db.state.calls[db.state.calls.length - 1];
    call2.answered_at = twoHoursAgo;
    db.state.signals.filter((x) => x.call_id === call2.id)
      .forEach((x) => { x.created_at = twoHoursAgo; });
    res = await customer.get('/api/conversations/' + ID_A + '/call/poll?since=0');
    check('server: finite grace — 2-hour silence past 1-hour cap ends',
      res.json && !res.json.call
      && res.json.lastCall && res.json.lastCall.status === 'ended',
      JSON.stringify(res.json && res.json.lastCall));

    // Agents cannot change settings (owner/Admin only).
    const agent = makeClient();
    await agent.login('agent@example.com', 'agent-pass');
    const agentCsrf = await agent.csrf('/admin/settings');
    res = await agent.postForm('/admin/settings', {
      _csrf: agentCsrf.csrf || '', calls_present: '1',
      whatsapp_calls_present: '1', call_reconnect_grace_minutes: '1440',
    });
    check('server: agent cannot change reconnect grace (403)',
      res.status === 403, String(res.status));

    // Group room seat: joined participant silent 3 hours stays.
    ({ csrf } = await owner.csrf('/admin/calls'));
    res = await owner.postJson('/admin/calls/rooms', {
      _csrf: csrf, kind: 'link', title: 'Always room', waitingRoom: false,
    });
    check('server: room created', res.json && res.json.ok
      && res.json.room && res.json.room.code, JSON.stringify(res.json));
    const code = res.json.room.code;
    res = await customer.postJson('/api/call-rooms/' + code + '/join', { name: 'Karim' });
    check('server: guest joins room', res.json && res.json.ok
      && res.json.participant, JSON.stringify(res.json));
    db.state.participants.forEach((person) => {
      person.last_seen_at = threeHoursAgo;
    });
    // Back to Never expire for the room check.
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings', {
      _csrf: csrf, calls_present: '1', calls_enabled: '1',
      screen_share_enabled: '1', whatsapp_calls_present: '1',
      group_calls_enabled: '1', call_links_enabled: '1',
      scheduled_calls_enabled: '1', voice_chat_enabled: '1',
      call_waiting_room_enabled: '1', call_effects_enabled: '1',
      call_reactions_enabled: '1', call_vibration_enabled: '1',
      call_noise_suppression: '1', call_echo_cancellation: '1',
      call_auto_gain: '1', call_quality: 'auto', call_ringtone: 'classic',
      max_group_participants: '8', call_reconnect_grace_minutes: '0',
    });
    res = await customer.get('/api/call-rooms/' + code);
    check('server: room seat silent 3h still joined + Reconnecting',
      res.json && (res.json.participants || []).some(
        (person) => person.status === 'joined' && person.reconnecting === true),
      JSON.stringify(res.json && res.json.participants));
  } finally {
    server.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }

  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
