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
const RINGTONES = ['classic', 'soft', 'chime', 'none'];
const CALL_QUALITIES = ['auto', 'hd', 'data-saver'];
const EFFECTS = ['none', 'blur', 'bg-teal', 'bg-sunset', 'bg-night',
  'warm', 'mono', 'vivid', 'low-light', 'touch-up'];
const MAX_GROUP_PARTICIPANTS = 8;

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
    scheduledEnabled: c.scheduledCallsEnabled !== false,
    voiceChatEnabled: c.voiceChatEnabled !== false,
    waitingRoomEnabled: c.callWaitingRoomEnabled !== false,
    vibrationEnabled: c.callVibrationEnabled !== false,
    silenceUnknown: c.silenceUnknownCallers === true,
    quality: CALL_QUALITIES.includes(c.callQuality) ? c.callQuality : 'auto',
    ringtone: RINGTONES.includes(c.callRingtone) ? c.callRingtone : 'classic',
    noiseSuppression: c.callNoiseSuppression !== false,
    echoCancellation: c.callEchoCancellation !== false,
    autoGain: c.callAutoGain !== false,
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

// ---- group / link / scheduled / voice-chat rooms ----
const ROOM_KINDS = ['link', 'group', 'scheduled', 'voice-chat'];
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
function publicParticipant(row) {
  if (!row) return null;
  return {
    key: row.participant_key,
    name: row.name || 'Guest',
    role: row.role || 'guest',
    status: row.status,
    muted: Number(row.muted) === 1,
    camOff: Number(row.cam_off) === 1,
    handRaisedAt: row.hand_raised_at || null,
    joinedAt: row.joined_at || null,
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
  CALL_EVENT_NAMES,
  cleanText,
  cleanCallEvent,
  classifyQuality,
  isUnknownCaller,
  publicCallSettings,
  publicHistoryRow,
};
