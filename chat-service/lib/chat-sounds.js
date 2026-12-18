// Chat alert sounds (feat/chat-agents-join-sounds-video).
//
// Built-in sounds are WebAudio note patterns — no binary assets to
// ship or lose on deploy, and they play in every browser that has an
// AudioContext. The owner can also upload their own mp3/wav/ogg
// (magic-byte sniffed, stored beside the chat uploads in a sounds/
// subfolder so the deploy copy-over cannot wipe them) and pick any
// built-in or uploaded sound for each event separately: (a) the
// new-chat ring that repeats until someone joins, (b) each new
// customer message in the console, (c) each new agent message in
// the customer's widget, and (d) a soft message-sent pop on both
// sides. 'none' is a valid selection for (b)/(c)/(d).
'use strict';

const crypto = require('crypto');

// notes: [frequency Hz, start offset s, duration s, oscillator type]
const BUILTIN_SOUNDS = [
  // Premium pleasant set (owner: old client/message sound not
  // liked) — soft pentatonic WebAudio chimes, gentle attack via
  // the shared envelope, no audio files. Premium ring/message
  // are the defaults; every older sound stays selectable.
  {
    id: 'premium-ring', name: 'Premium ring (recommended)',
    notes: [[784, 0, 0.4, 'triangle'], [988, 0.14, 0.4, 'triangle'],
      [1175, 0.28, 0.45, 'sine'], [1568, 0.44, 0.65, 'sine'],
      [1175, 0.82, 0.45, 'sine'], [988, 0.98, 0.55, 'triangle']],
  },
  {
    id: 'premium-message', name: 'Premium chime (recommended)',
    notes: [[659, 0, 0.4, 'triangle'], [1318, 0.02, 0.5, 'sine'],
      [1760, 0.11, 0.55, 'sine'], [2637, 0.2, 0.7, 'sine']],
  },
  {
    id: 'aurora', name: 'Aurora',
    notes: [[1046, 0, 0.6, 'sine'], [1318, 0.14, 0.6, 'sine'],
      [1568, 0.28, 0.7, 'sine'], [2093, 0.44, 0.9, 'sine']],
  },
  {
    id: 'velvet-bell', name: 'Velvet bell',
    notes: [[880, 0, 0.8, 'triangle'], [1320, 0.04, 0.6, 'sine'],
      [1760, 0.08, 0.5, 'sine']],
  },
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
  // feat/chat-batch2: a bigger beautiful library — chimes, bells,
  // marimba/music-box tones, soft pops and little arpeggios, all
  // synthesized in the browser (no audio files, no CDN).
  {
    id: 'marimba', name: 'Marimba',
    notes: [[659, 0, 0.22, 'triangle'], [880, 0.12, 0.26, 'triangle'], [1318, 0.24, 0.34, 'sine']],
  },
  {
    id: 'wind-chime', name: 'Wind chime',
    notes: [[1568, 0, 0.6, 'sine'], [1975, 0.14, 0.55, 'sine'], [2637, 0.3, 0.5, 'sine'], [2093, 0.46, 0.45, 'sine']],
  },
  {
    id: 'harp-arpeggio', name: 'Harp arpeggio',
    notes: [[523, 0, 0.4, 'triangle'], [659, 0.1, 0.4, 'triangle'], [784, 0.2, 0.42, 'triangle'], [1046, 0.3, 0.55, 'sine']],
  },
  {
    id: 'music-box', name: 'Music box',
    notes: [[1046, 0, 0.5, 'sine'], [784, 0.22, 0.45, 'sine'], [880, 0.44, 0.5, 'sine'], [1046, 0.66, 0.7, 'sine']],
  },
  {
    id: 'bubble-pop', name: 'Bubble pop',
    notes: [[520, 0, 0.08, 'sine'], [780, 0.07, 0.1, 'sine'], [1040, 0.15, 0.14, 'sine']],
  },
  {
    id: 'soft-pop', name: 'Soft pop (sent)',
    notes: [[740, 0, 0.07, 'sine'], [988, 0.06, 0.1, 'sine']],
  },
  {
    id: 'crystal', name: 'Crystal',
    notes: [[2093, 0, 0.55, 'sine'], [2637, 0.08, 0.5, 'sine'], [3136, 0.16, 0.45, 'sine']],
  },
  {
    id: 'doorbell', name: 'Doorbell',
    notes: [[659, 0, 0.35, 'triangle'], [523, 0.32, 0.5, 'triangle']],
  },
  {
    id: 'two-tone', name: 'Two tone',
    notes: [[880, 0, 0.18, 'sine'], [1175, 0.2, 0.28, 'sine']],
  },
  {
    id: 'happy-arpeggio', name: 'Happy arpeggio',
    notes: [[784, 0, 0.18, 'triangle'], [988, 0.11, 0.18, 'triangle'], [1175, 0.22, 0.2, 'triangle'], [1568, 0.33, 0.4, 'sine']],
  },
  {
    id: 'gentle-bell', name: 'Gentle bell',
    notes: [[1318, 0, 0.7, 'triangle'], [1975, 0.03, 0.5, 'sine']],
  },
  {
    id: 'ping', name: 'Ping',
    notes: [[1568, 0, 0.22, 'sine']],
  },
];
const BUILTIN_IDS = BUILTIN_SOUNDS.map((s) => s.id);
const DEFAULT_RING_SOUND = 'builtin:premium-ring';
const DEFAULT_MESSAGE_SOUND = 'builtin:premium-message';
// New agent message in the customer's widget / message-sent pop.
const DEFAULT_WIDGET_SOUND = 'builtin:premium-message';
const DEFAULT_SENT_SOUND = 'builtin:soft-pop';
const SOUND_MAX_BYTES = 2 * 1024 * 1024;

// A stored selection is 'builtin:<id>', 'upload:<chat_sounds id>'
// or 'none' (that event stays silent).
function cleanSoundSelection(value, fallback) {
  const v = String(value || '').trim();
  if (v === 'none') return 'none';
  if (v.startsWith('builtin:') && BUILTIN_IDS.includes(v.slice(8))) return v;
  if (/^upload:\d+$/.test(v)) return v;
  return fallback;
}


// Continuous ring loop: a built-in pattern repeats back-to-back
// with only this short breath between cycles, until an agent
// joins (or the chat closes). Uploaded ring sounds loop with
// audio.loop instead. The console script mirrors this period.
const RING_LOOP_GAP_MS = 150;
function ringLoopPeriodMs(sound) {
  const notes = (sound && sound.notes) || [];
  let end = 0;
  for (const note of notes) end = Math.max(end, (note[1] || 0) + (note[2] || 0));
  return Math.round(end * 1000) + RING_LOOP_GAP_MS;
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
// Ring: any OPEN, unblocked conversation that NEEDS A HUMAN —
// unjoined and (human requested / auto reply off / bot could not
// handle it). A bot-handled chat (bot_state 'auto', needs_human
// false — feat/chat-auto-reply) never rings until the customer
// taps Human Support or the bot escalates. Rows without the bot
// fields (older payloads) keep the plain unjoined rule.
// Message sound: a NEW customer message in a JOINED conversation
// (whoever joined it — the owner asked every later client message to
// sound; unjoined chats are covered by the ring, never both).
// Transfer: a chat transferred to the signed-in agent
// (transfer_pending_agent_key === currentAgentKey, still joined by
// them) rings until they open the thread.
// `seen` maps conversation id -> last customer message id / unread
// count already accounted for; returns the ids that should sound now
// plus the next seen map. First sight of a conversation only sets
// the baseline for the message sound (the ring still rings).
function decideAlerts(conversations, seen, currentAgentKey) {
  const prev = seen || {};
  const next = {};
  let ring = false;
  const messageSoundFor = [];
  const transferFor = [];
  for (const c of conversations || []) {
    const id = String(c.id);
    const idMarker = Number(c.last_customer_message_id || c.last_message_id || 0);
    const marker = idMarker || Number(c.unread_admin || 0);
    // Message ids only grow; unread counts fall when read, so only
    // the id marker is kept monotonic.
    next[id] = idMarker ? Math.max(Number(prev[id] || 0), marker) : marker;
    if ((c.status || 'open') !== 'open' || Number(c.blocked || 0)) continue;
    // Transfer ring (feat/chat-transfer-panel-close): a chat just
    // transferred TO ME rings until I open it (opening clears the
    // flag server-side). It only rings while I am still the joined
    // agent, so a stale flag after a takeover/leave never rings.
    if (currentAgentKey && c.transfer_pending_agent_key
      && c.transfer_pending_agent_key === currentAgentKey
      && c.joined_agent_key === currentAgentKey) {
      ring = true; transferFor.push(c.id); continue;
    }
    const joined = !!(c.joined_agent_key || c.joined_by_name);
    if (!joined) {
      if (c.needs_human === false || c.bot_state === 'auto') continue;
      // Department routing (tawk parity): the server stamps
      // ring_for_me=false for chats in another department, so
      // only that department's agents (and the owner) ring.
      if (c.ring_for_me === false) continue;
      ring = true; continue;
    }
    // The marker is the last CUSTOMER message id, so an increase
    // is a new customer message even when the agent already
    // replied after it within the same poll window (last_sender
    // would hide that message's sound). Without an id marker the
    // unread count is the fallback signal.
    const isNewCustomer = idMarker ? true : Number(c.unread_admin || 0) > 0;
    if (isNewCustomer && prev[id] !== undefined && marker > Number(prev[id] || 0)) {
      messageSoundFor.push(c.id);
    }
  }
  return { ring, messageSoundFor, transferFor, seen: next };
}

module.exports = {
  BUILTIN_SOUNDS, BUILTIN_IDS, DEFAULT_RING_SOUND, DEFAULT_MESSAGE_SOUND,
  DEFAULT_WIDGET_SOUND, DEFAULT_SENT_SOUND,
  SOUND_MAX_BYTES, cleanSoundSelection, RING_LOOP_GAP_MS, ringLoopPeriodMs,
  sniffAudioType, AUDIO_MIME_BY_EXT, STORED_SOUND_RE, newStoredSoundName, cleanSoundName,
  decideAlerts,
};
