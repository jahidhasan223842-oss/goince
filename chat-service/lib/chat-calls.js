// WhatsApp-style call helpers (feat/chat-whatsapp-call).
//
// Pure validation / classification shared by the chat service
// routes and the tests. The browser call client mirrors the
// small lists it needs (reactions, ringtones, quality names) —
// it cannot require() this file — so keep those lists in sync.
//
// Honesty notes baked into the product copy that uses this:
//   - Media is WebRTC DTLS-SRTP encrypted peer-to-peer. That is
//     NOT the WhatsApp/Signal E2EE protocol and the UI must not
//     claim it is; it says "Encrypted connection (DTLS-SRTP)".
//   - Group calls are a browser mesh (every participant sends to
//     every other), so the honest ceiling is ~8 people, not
//     WhatsApp's 32 (they run media servers; we do not).
'use strict';

const REACTIONS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];
const RINGTONES = ['premium', 'aurora', 'classic', 'soft', 'chime', 'none'];
const CALL_QUALITIES = ['auto', 'hd', 'data-saver'];
// Group/link-call effects catalog ids (owner: ~100 funny
// effects, ONLY in call-link group calls — normal 1:1 calls
// have no effects UI). The call-room client carries labels,
// icons and the canvas drawing for each id; this list is the
// server whitelist for effect-state signals. Keep in sync
// (a test compares the two lists).
const EFFECTS = [
  'none',
  'blur',
  'bg-teal',
  'bg-sunset',
  'bg-night',
  'warm',
  'mono',
  'vivid',
  'low-light',
  'touch-up',
  'f-golden',
  'f-rose',
  'f-ocean',
  'f-forest',
  'f-candy',
  'f-neon',
  'f-retro',
  'f-noir',
  'f-silver',
  'f-sunset2',
  'f-mint',
  'f-lavender',
  'f-sky',
  'f-peach',
  'f-berry',
  'f-lemon',
  'f-coffee',
  'f-ice',
  'f-fire',
  'f-dream',
  'f-crisp',
  'f-soft',
  'f-vintage',
  'f-popart',
  'bg-ocean',
  'bg-forest',
  'bg-royal',
  'bg-rose',
  'bg-gold',
  'bg-candy',
  'bg-mint',
  'bg-sky',
  'bg-grape',
  'bg-peach',
  'bg-berry',
  'bg-lime',
  'bg-coral',
  'bg-slate',
  'bg-aurora',
  'bg-magenta',
  'bg-amber',
  'bg-teal2',
  'bg-indigo',
  'bg-ruby',
  'bg-emerald',
  'bg-violet',
  'bg-azure',
  'bg-blush',
  'fun-hearts',
  'fun-laugh',
  'fun-stars',
  'fun-sparkle',
  'fun-balloons',
  'fun-confetti',
  'fun-cats',
  'fun-dogs',
  'fun-flowers',
  'fun-butterfly',
  'fun-snow',
  'fun-rain',
  'fun-fire',
  'fun-music',
  'fun-money',
  'fun-crown',
  'fun-sunglasses',
  'fun-party',
  'fun-rocket',
  'fun-rainbow',
  'fun-lightning',
  'fun-bubbles',
  'fun-leaves',
  'fun-apples',
  'fun-bananas',
  'fun-pizza',
  'fun-coffee',
  'fun-gifts',
  'fun-bells',
  'fun-eyes',
  'fun-ghosts',
  'fun-alien',
  'frame-gold',
  'frame-neon',
  'frame-rose',
  'frame-ocean',
  'frame-forest',
  'frame-candy',
  'frame-royal',
  'frame-fire',
  'frame-ice',
  'frame-lime',
  'frame-star',
  'frame-heart',
  'frame-party',
  'frame-mint',
  'frame-sunset',
  'frame-night',
  'frame-berry',
  'frame-peach',
  'frame-ruby',
  'frame-azure',
  'fx-mirror',
  'fx-zoom',
  'fx-tilt',
  'fx-spin',
  'fx-slices',
  'fx-wave',
  'fx-pixel',
  'fx-kaleido',
  'fx-rgb',
  'fx-fisheye',
  'fx-stretch',
  'fx-swirl',
];
const MAX_GROUP_PARTICIPANTS = 8;
// Reconnect grace (feat/chat-call-always-connected): how long an
// ACCEPTED call waits for a side that disappeared (browser
// killed, phone offline, app switched away for hours). 0 =
// Never expire — the owner default: the call stays open, the
// other side sees Reconnecting with the elapsed time, and
// either side can end it manually at any moment. Finite choices
// exist so the owner can cap a forgotten call if they want to;
// ringing (unanswered) calls still time out as missed either way.
const RECONNECT_GRACE_CHOICES = [0, 60, 360, 1440]; // minutes
function cleanReconnectGraceMinutes(value) {
  const n = parseInt(value, 10);
  return RECONNECT_GRACE_CHOICES.includes(n) ? n : 0;
}
function reconnectGraceMs(cfg) {
  const minutes = cleanReconnectGraceMinutes(
    cfg && cfg.callReconnectGraceMinutes);
  return minutes ? minutes * 60 * 1000 : 0; // 0 = never expire
}
// True only when a finite grace is set AND this side has been
// silent past it. Never-expire (the default) is always false,
// however long the silence — minutes or hours.
function isReconnectExpired(lastSeenMs, nowMs, cfg) {
  const graceMs = reconnectGraceMs(cfg);
  if (!graceMs || !lastSeenMs) return false;
  return (nowMs || Date.now()) - lastSeenMs > graceMs;
}
// Presence for one side of an accepted call, from each side's
// last signal/heartbeat time. peerPresent uses a short window
// (heartbeats land every ~10s while a page lives); past it the
// peer is "reconnecting" — shown with elapsed time, never
// silently ended. Pure, so the tests pin it exactly.
const PEER_PRESENT_MS = 35000;
function callPresence(lastBySender, self, nowMs) {
  const now = nowMs || Date.now();
  const peer = self === 'agent' ? 'customer' : 'agent';
  const peerLast = Number((lastBySender || {})[peer]) || 0;
  const selfLast = Number((lastBySender || {})[self]) || 0;
  const peerPresent = !!peerLast && now - peerLast <= PEER_PRESENT_MS;
  return {
    peerPresent,
    peerLastSeenAt: peerLast || null,
    selfLastSeenAt: selfLast || null,
    reconnecting: !peerPresent,
    reconnectingForSeconds: peerLast && !peerPresent
      ? Math.max(0, Math.round((now - peerLast) / 1000)) : 0,
  };
}

// In-call "event" signals ride the existing call-signal channel
// (chat_call_signals, signal_type 'event', JSON payload). Only
// these names exist; anything else is refused server-side so a
// modified client cannot inject arbitrary payloads at the peer.
const CALL_EVENT_NAMES = [
  'reaction',      // { emoji } from REACTIONS
  'hand',          // { raised: bool }
  'chat',          // { text } in-call chat (also saved to thread)
  'mute-state',    // { muted: bool }
  'cam-state',     // { camOff: bool }
  'hold',          // { on: bool }
  'video-request', // {} ask to switch voice -> video
  'video-accept',  // {} peer agreed to the video switch
  'video-decline', // {} peer declined; call stays voice
  'switch-video',  // { on: bool } my camera track state changed
  'share-state',   // { sharing: bool }
  'message',       // { text } reject-with-message / call-waiting reply
  'quality',       // { level: 'excellent'|'good'|'poor' }
  'effect-state',  // { effect, scope:'everyone' } group calls
  'effect-control', // { enabled, target } host-only, group calls
];

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim().slice(0, max);
}

// Validate + normalise one event payload. Returns the clean
// { name, ... } object to store/relay, or null when invalid.
function cleanCallEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const name = String(payload.name || '');
  if (!CALL_EVENT_NAMES.includes(name)) return null;
  const out = { name };
  if (name === 'reaction') {
    if (!REACTIONS.includes(payload.emoji)) return null;
    out.emoji = payload.emoji;
  } else if (name === 'hand') {
    out.raised = payload.raised === true;
  } else if (name === 'chat' || name === 'message') {
    out.text = cleanText(payload.text, 500);
    if (!out.text) return null;
  } else if (name === 'mute-state') {
    out.muted = payload.muted === true;
  } else if (name === 'cam-state') {
    out.camOff = payload.camOff === true;
  } else if (name === 'hold' || name === 'switch-video'
    || name === 'share-state') {
    out.on = payload.on === true;
    if (name === 'share-state') { out.sharing = out.on; delete out.on; }
  } else if (name === 'quality') {
    if (!['excellent', 'good', 'poor'].includes(payload.level)) return null;
    out.level = payload.level;
  } else if (name === 'effect-state') {
    // "Everyone" scope: peers paint this effect on every tile.
    // Only-me effects never signal (sender canvas carries them).
    if (!EFFECTS.includes(payload.effect)) return null;
    if (payload.scope !== 'everyone') return null;
    out.effect = payload.effect;
    out.scope = 'everyone';
  } else if (name === 'effect-control') {
    // Host turns effects on/off for the whole call (target
    // null) or for one participant (target = participant key).
    out.enabled = payload.enabled === true;
    out.target = payload.target ? cleanText(payload.target, 64) : null;
  }
  return out;
}

// Network quality from RTCPeerConnection.getStats() numbers.
// Thresholds are deliberately plain so the UI can explain them:
// poor = high round-trip, jitter or packet loss.
function classifyQuality(stats) {
  const s = stats || {};
  const rtt = Number(s.rttMs) || 0;
  const jitter = Number(s.jitterMs) || 0;
  const loss = Number(s.lossPct) || 0;
  if (rtt > 400 || jitter > 60 || loss > 8) return 'poor';
  if (rtt > 180 || jitter > 30 || loss > 3) return 'good';
  return 'excellent';
}

// "Silence unknown callers" (WhatsApp): a customer call from a
// conversation with no name and no phone is unknown. The call
// still arrives (banner + history) but does not ring.
function isUnknownCaller(conversation) {
  if (!conversation) return true;
  const name = cleanText(conversation.customer_name, 120);
  const phone = cleanText(conversation.customer_phone, 32);
  const generic = !name || /^(guest|visitor|customer)$/i.test(name);
  return generic && !phone;
}

// The call settings a browser may see (never any secret).
function publicCallSettings(cfg) {
  const c = cfg || {};
  return {
    callsEnabled: c.callsEnabled !== false,
    screenShareEnabled: c.screenShareEnabled !== false,
    effectsEnabled: c.callEffectsEnabled !== false,
    reactionsEnabled: c.callReactionsEnabled !== false,
    groupEnabled: c.groupCallsEnabled !== false,
    linksEnabled: c.callLinksEnabled !== false,
    // Scheduled calls + voice-chat room removed (owner slim-down).
    scheduledEnabled: false,
    voiceChatEnabled: false,
    waitingRoomEnabled: c.callWaitingRoomEnabled !== false,
    vibrationEnabled: c.callVibrationEnabled !== false,
    silenceUnknown: c.silenceUnknownCallers === true,
    quality: CALL_QUALITIES.includes(c.callQuality) ? c.callQuality : 'auto',
    ringtone: RINGTONES.includes(c.callRingtone) ? c.callRingtone : 'premium',
    noiseSuppression: c.callNoiseSuppression !== false,
    echoCancellation: c.callEchoCancellation !== false,
    autoGain: c.callAutoGain !== false,
    reconnectGraceMinutes: cleanReconnectGraceMinutes(
      c.callReconnectGraceMinutes),
    reconnectNeverExpire: cleanReconnectGraceMinutes(
      c.callReconnectGraceMinutes) === 0,
    maxGroup: Math.min(MAX_GROUP_PARTICIPANTS,
      Math.max(2, parseInt(c.maxGroupParticipants, 10) || MAX_GROUP_PARTICIPANTS)),
  };
}

function publicHistoryRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    conversationId: row.conversation_id != null
      ? Number(row.conversation_id) : null,
    roomCode: row.room_code || null,
    kind: row.kind === 'video' ? 'video' : 'voice',
    status: row.status || 'ended',
    startedBy: row.started_by || null,
    startedByName: row.started_by_name || null,
    customerName: row.customer_name || null,
    startedAt: row.started_at || null,
    answeredAt: row.answered_at || null,
    endedAt: row.ended_at || null,
    durationSeconds: Number(row.duration_seconds) || 0,
    missed: row.status === 'missed',
  };
}

// ---- group / link rooms (scheduled + voice-chat removed) ----
const ROOM_KINDS = ['link', 'group'];
const ROOM_SIGNAL_TYPES = ['offer', 'answer', 'ice', 'event', 'ping'];

// Unguessable room code (the link is the invitation, like
// WhatsApp call links). randomBytes is injected for tests.
function makeRoomCode(randomBytes) {
  const bytes = randomBytes(9);
  return Buffer.from(bytes).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function isRoomCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9_-]{8,24}$/.test(code);
}
function cleanRoomKind(kind) {
  return ROOM_KINDS.includes(kind) ? kind : 'link';
}
// Scheduled time: must parse and be in the future (5 min grace
// for clock skew / "starting now"). Returns Date or null.
function cleanScheduledAt(value, nowMs) {
  if (!value) return null;
  const date = new Date(value);
  if (isNaN(date.getTime())) return null;
  if (date.getTime() < (nowMs || Date.now()) - 5 * 60 * 1000) return null;
  if (date.getTime() > (nowMs || Date.now()) + 366 * 24 * 3600 * 1000) return null;
  return date;
}
function icsEscape(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;')
    .replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function icsDate(date) {
  return new Date(date).toISOString().replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}
// Calendar file for a scheduled call (30 min block, reminder
// 15 min before — mirrors the console reminder window).
function buildIcs(room, joinUrl) {
  const start = room.scheduled_at || room.scheduledAt || new Date();
  const end = new Date(new Date(start).getTime() + 30 * 60 * 1000);
  const title = room.title || 'Goince call';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Goince//Live Chat Calls//EN',
    'BEGIN:VEVENT',
    'UID:' + (room.code || 'call') + '@goince.com',
    'DTSTAMP:' + icsDate(new Date()),
    'DTSTART:' + icsDate(start),
    'DTEND:' + icsDate(end),
    'SUMMARY:' + icsEscape(title),
    'DESCRIPTION:' + icsEscape('Join the call: ' + (joinUrl || '')),
    'URL:' + (joinUrl || ''),
    'BEGIN:VALARM',
    'TRIGGER:-PT15M',
    'ACTION:DISPLAY',
    'DESCRIPTION:' + icsEscape(title + ' starts in 15 minutes'),
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
function publicRoom(room) {
  if (!room) return null;
  return {
    code: room.code,
    kind: room.kind,
    title: room.title || '',
    hostName: room.host_name || '',
    conversationId: room.conversation_id != null
      ? Number(room.conversation_id) : null,
    scheduledAt: room.scheduled_at || null,
    status: room.status,
    waitingRoom: Number(room.waiting_room) !== 0,
    video: Number(room.video) !== 0,
    durationSeconds: Number(room.duration_seconds) || 0,
    createdAt: room.created_at || null,
    endedAt: room.ended_at || null,
  };
}
function publicParticipant(row, nowMs) {
  if (!row) return null;
  const lastSeen = row.last_seen_at
    ? new Date(row.last_seen_at).getTime() : 0;
  return {
    key: row.participant_key,
    name: row.name || 'Guest',
    role: row.role || 'guest',
    status: row.status,
    muted: Number(row.muted) === 1,
    camOff: Number(row.cam_off) === 1,
    handRaisedAt: row.hand_raised_at || null,
    joinedAt: row.joined_at || null,
    lastSeenAt: row.last_seen_at || null,
    // Joined but silent past the presence window: still in the
    // call (never-expire grace), shown as Reconnecting.
    reconnecting: row.status === 'joined' && !!lastSeen
      && (nowMs > 1000000000000 ? nowMs : Date.now()) - lastSeen
        > PEER_PRESENT_MS,
  };
}
// Raise-hand queue: earliest hand first (WhatsApp order).
function handQueue(participants) {
  return (participants || [])
    .filter((p) => p.handRaisedAt)
    .sort((a, b) => new Date(a.handRaisedAt) - new Date(b.handRaisedAt))
    .map((p) => p.key);
}

module.exports = {
  ROOM_KINDS,
  ROOM_SIGNAL_TYPES,
  makeRoomCode,
  isRoomCode,
  cleanRoomKind,
  cleanScheduledAt,
  buildIcs,
  publicRoom,
  publicParticipant,
  handQueue,
  REACTIONS,
  RINGTONES,
  CALL_QUALITIES,
  EFFECTS,
  MAX_GROUP_PARTICIPANTS,
  RECONNECT_GRACE_CHOICES,
  cleanReconnectGraceMinutes,
  reconnectGraceMs,
  isReconnectExpired,
  PEER_PRESENT_MS,
  callPresence,
  CALL_EVENT_NAMES,
  cleanText,
  cleanCallEvent,
  classifyQuality,
  isUnknownCaller,
  publicCallSettings,
  publicHistoryRow,
};
