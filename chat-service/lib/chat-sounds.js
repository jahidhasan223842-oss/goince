// Chat alert sounds (feat/chat-agents-join-sounds-video).
//
// Built-in sounds are WebAudio note patterns — no binary assets to
// ship or lose on deploy, and they play in every browser that has an
// AudioContext. The owner can also upload their own mp3/wav/ogg
// (magic-byte sniffed, stored beside the chat uploads in a sounds/
// subfolder so the deploy copy-over cannot wipe them) and pick any
// built-in or uploaded sound for (a) the new-chat ring that repeats
// until someone joins, and (b) the single new-message sound.
'use strict';

const crypto = require('crypto');

// notes: [frequency Hz, start offset s, duration s, oscillator type]
const BUILTIN_SOUNDS = [
  {
    id: 'classic-ring', name: 'Classic ring',
    notes: [[1046, 0, 0.16, 'sine'], [1046, 0.22, 0.16, 'sine'], [1318, 0.44, 0.24, 'sine']],
  },
  {
    id: 'soft-chime', name: 'Soft chime',
    notes: [[784, 0, 0.28, 'sine'], [1046, 0.18, 0.34, 'sine']],
  },
  {
    id: 'bell', name: 'Bell',
    notes: [[1568, 0, 0.5, 'triangle'], [2093, 0.02, 0.38, 'sine']],
  },
  {
    id: 'pop', name: 'Pop',
    notes: [[660, 0, 0.09, 'sine'], [990, 0.09, 0.12, 'sine']],
  },
  {
    id: 'gentle-ding', name: 'Gentle ding',
    notes: [[1175, 0, 0.36, 'sine']],
  },
  {
    id: 'urgent-triple', name: 'Urgent triple',
    notes: [[880, 0, 0.13, 'square'], [880, 0.18, 0.13, 'square'], [880, 0.36, 0.2, 'square']],
  },
];
const BUILTIN_IDS = BUILTIN_SOUNDS.map((s) => s.id);
const DEFAULT_RING_SOUND = 'builtin:classic-ring';
const DEFAULT_MESSAGE_SOUND = 'builtin:pop';
const SOUND_MAX_BYTES = 2 * 1024 * 1024;

// A stored selection is 'builtin:<id>' or 'upload:<chat_sounds id>'.
function cleanSoundSelection(value, fallback) {
  const v = String(value || '').trim();
  if (v.startsWith('builtin:') && BUILTIN_IDS.includes(v.slice(8))) return v;
  if (/^upload:\d+$/.test(v)) return v;
  return fallback;
}

// ---------- uploaded sound sniffing (magic bytes only) ----------
const AUDIO_TYPES = [
  {
    ext: 'mp3', mime: 'audio/mpeg',
    test: (b) => b.length > 3 && ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) // ID3
      || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)), // MPEG frame sync
  },
  {
    ext: 'wav', mime: 'audio/wav',
    test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF'
      && b.toString('ascii', 8, 12) === 'WAVE',
  },
  {
    ext: 'ogg', mime: 'audio/ogg',
    test: (b) => b.length > 4 && b.toString('ascii', 0, 4) === 'OggS',
  },
];
function sniffAudioType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  for (const t of AUDIO_TYPES) {
    try { if (t.test(buffer)) return { ext: t.ext, mime: t.mime }; } catch (e) { /* keep looking */ }
  }
  return null;
}
const AUDIO_MIME_BY_EXT = Object.fromEntries(AUDIO_TYPES.map((t) => [t.ext, t.mime]));
const STORED_SOUND_RE = /^[a-f0-9]{32}\.(mp3|wav|ogg)$/;
function newStoredSoundName(ext) {
  return crypto.randomBytes(16).toString('hex') + '.' + ext;
}
function cleanSoundName(name) {
  const base = String(name || 'My sound').split(/[\\/]/).pop().trim()
    .replace(/\.(mp3|wav|ogg)$/i, '').slice(0, 80);
  return base || 'My sound';
}

// ---------- alert decision (pure; the console script mirrors this) ----------
// Ring: any OPEN, unblocked conversation nobody has joined yet.
// Message sound: a NEW customer message in a JOINED conversation
// (whoever joined it — the owner asked every later client message to
// sound; unjoined chats are covered by the ring, never both).
// `seen` maps conversation id -> last customer message id / unread
// count already accounted for; returns the ids that should sound now
// plus the next seen map. First sight of a conversation only sets
// the baseline for the message sound (the ring still rings).
function decideAlerts(conversations, seen) {
  const prev = seen || {};
  const next = {};
  let ring = false;
  const messageSoundFor = [];
  for (const c of conversations || []) {
    const id = String(c.id);
    const idMarker = Number(c.last_customer_message_id || c.last_message_id || 0);
    const marker = idMarker || Number(c.unread_admin || 0);
    // Message ids only grow; unread counts fall when read, so only
    // the id marker is kept monotonic.
    next[id] = idMarker ? Math.max(Number(prev[id] || 0), marker) : marker;
    if ((c.status || 'open') !== 'open' || Number(c.blocked || 0)) continue;
    const joined = !!(c.joined_agent_key || c.joined_by_name);
    if (!joined) { ring = true; continue; }
    const isNewCustomer = c.last_sender ? c.last_sender === 'customer' : Number(c.unread_admin || 0) > 0;
    if (isNewCustomer && prev[id] !== undefined && marker > Number(prev[id] || 0)) {
      messageSoundFor.push(c.id);
    }
  }
  return { ring, messageSoundFor, seen: next };
}

module.exports = {
  BUILTIN_SOUNDS, BUILTIN_IDS, DEFAULT_RING_SOUND, DEFAULT_MESSAGE_SOUND,
  SOUND_MAX_BYTES, cleanSoundSelection,
  sniffAudioType, AUDIO_MIME_BY_EXT, STORED_SOUND_RE, newStoredSoundName, cleanSoundName,
  decideAlerts,
};
