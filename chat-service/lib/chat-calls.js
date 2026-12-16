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

module.exports = {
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
