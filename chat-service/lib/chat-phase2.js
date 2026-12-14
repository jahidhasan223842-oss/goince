// Chat Phase 2 helpers (feat/chat-full-setup-phase-2): uploads,
// customer context, CSAT/stats, proactive bubble, FAQ, order status.
//
// No new dependency anywhere: the multipart parser below handles the
// one shape the widget/console send (a single file field plus small
// text fields), file types are sniffed from magic bytes (the
// client-supplied name/type are never trusted), and the shop-signed
// context token is plain HMAC-SHA256 with the shared service secret.
'use strict';

const crypto = require('crypto');

// ---------- user-agent parsing (device / browser for the panel) ----------
// Deliberately small and honest: anything unrecognised stays null and
// the panel shows "Not available" rather than a guess.
function parseUserAgent(ua) {
  const s = String(ua || '');
  if (!s) return { device: null, browser: null };
  let device = null;
  if (/iPad|Tablet|PlayBook|Silk/i.test(s)) device = 'Tablet';
  else if (/Mobi|Android|iPhone|iPod|Windows Phone/i.test(s)) device = 'Mobile';
  else if (/Windows|Macintosh|Linux|X11|CrOS/i.test(s)) device = 'Desktop';
  let browser = null;
  const pick = (re, name) => {
    const m = s.match(re);
    return m ? name + (m[1] ? ' ' + m[1].split('.')[0] : '') : null;
  };
  browser = pick(/Edg(?:e|A|iOS)?\/([\d.]+)/, 'Edge')
    || pick(/OPR\/([\d.]+)/, 'Opera')
    || pick(/SamsungBrowser\/([\d.]+)/, 'Samsung Internet')
    || pick(/Firefox\/([\d.]+)/, 'Firefox')
    || pick(/CriOS\/([\d.]+)/, 'Chrome')
    || pick(/Chrome\/([\d.]+)/, 'Chrome')
    || pick(/Version\/([\d.]+).*Safari\//, 'Safari')
    || null;
  // Operating system rides along with the device when recognisable.
  let os = null;
  if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(s)) os = 'macOS';
  else if (/CrOS/i.test(s)) os = 'ChromeOS';
  else if (/Linux/i.test(s)) os = 'Linux';
  if (device && os) device = device + ' · ' + os;
  return { device, browser };
}

// ---------- upload type sniffing (magic bytes only) ----------
// Images, PDF and browser-playable video (MP4/WebM) only. The stored extension and served Content-Type
// come from THIS table, never from the upload's filename or the
// multipart Content-Type, so a renamed script can never be stored
// or served as one.
// MP4 brands browsers actually play. 'qt  ' (QuickTime MOV) is
// deliberately NOT here: most browsers cannot play MOV inline, so
// it gets an honest refusal instead of a broken player. M4A/M4B
// (audio-only brands) are excluded too.
const MP4_BRANDS = ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'avc1', 'mp41', 'mp42', 'dash', 'M4V ', 'mp4v', '3gp4', '3gp5'];
function mp4Brand(b) {
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  if (b.toString('ascii', 4, 8) !== 'ftyp') return null;
  return b.toString('ascii', 8, 12);
}
const FILE_TYPES = [
  { ext: 'jpg', mime: 'image/jpeg', kind: 'image', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', mime: 'image/png', kind: 'image', test: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: 'gif', mime: 'image/gif', kind: 'image', test: (b) => b.length > 6 && b.toString('ascii', 0, 6).match(/^GIF8[79]a$/) !== null },
  { ext: 'webp', mime: 'image/webp', kind: 'image', test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  { ext: 'pdf', mime: 'application/pdf', kind: 'pdf', test: (b) => b.length > 5 && b.toString('ascii', 0, 5) === '%PDF-' },
  { ext: 'mp4', mime: 'video/mp4', kind: 'video', test: (b) => MP4_BRANDS.includes(mp4Brand(b)) },
  // Voice notes (console/widget MediaRecorder): OGG/Opus (Firefox),
  // M4A (Safari audio/mp4), MP3 and WAV. Chrome records audio/webm —
  // the same EBML container as video/webm — so receiveUpload maps a
  // declared voice note to the 'weba' audio type below; the sniffed
  // container is still what decides, never the filename.
  { ext: 'ogg', mime: 'audio/ogg', kind: 'audio', test: (b) => b.length > 4 && b.toString('ascii', 0, 4) === 'OggS' },
  { ext: 'm4a', mime: 'audio/mp4', kind: 'audio', test: (b) => ['M4A ', 'M4B ', 'M4P '].includes(mp4Brand(b)) },
  { ext: 'mp3', mime: 'audio/mpeg', kind: 'audio', test: (b) => b.length > 3 && (b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) },
  { ext: 'wav', mime: 'audio/wav', kind: 'audio', test: (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE' },
  {
    ext: 'webm', mime: 'video/webm', kind: 'video',
    // EBML header + a 'webm' DocType near the start. A Matroska
    // (.mkv) file shares the EBML magic but says 'matroska', and
    // browsers cannot play it inline — refused like MOV.
    test: (b) => b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3
      && b.toString('ascii', 0, Math.min(b.length, 128)).includes('webm'),
  },
];
function sniffFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  for (const t of FILE_TYPES) {
    try { if (t.test(buffer)) return { ext: t.ext, mime: t.mime, kind: t.kind }; } catch (e) { /* keep looking */ }
  }
  return null;
}
// Recognisable-but-unplayable video, so the refusal can say why
// instead of a generic type error.
function unsupportedVideoKind(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  if (mp4Brand(buffer) === 'qt  ') return 'mov';
  if (buffer.length > 4 && buffer[0] === 0x1a && buffer[1] === 0x45
    && buffer.toString('ascii', 0, Math.min(buffer.length, 128)).includes('matroska')) return 'mkv';
  return null;
}
function attachmentKind(mimeOrExt) {
  const v = String(mimeOrExt || '').toLowerCase();
  if (v.startsWith('image/') || ['jpg', 'png', 'gif', 'webp'].includes(v)) return 'image';
  if (v.startsWith('video/') || ['mp4', 'webm'].includes(v)) return 'video';
  if (v === 'application/pdf' || v === 'pdf') return 'pdf';
  if (v.startsWith('audio/') || ['ogg', 'm4a', 'mp3', 'wav', 'weba'].includes(v)) return 'audio';
  return 'file';
}
const MIME_BY_EXT = Object.fromEntries(FILE_TYPES.map((t) => [t.ext, t.mime]));
MIME_BY_EXT.weba = 'audio/webm'; // voice-note WebM (see FILE_TYPES note)
// Stored names are 32 hex chars + a sniffed extension — unguessable
// and the ONLY shape the download route will ever serve.
const STORED_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|gif|webp|pdf|mp4|webm|ogg|m4a|mp3|wav|weba)$/;
function newStoredName(ext) {
  return crypto.randomBytes(16).toString('hex') + '.' + ext;
}
function cleanOriginalName(name) {
  const base = String(name || 'file').split(/[\\/]/).pop().trim().slice(0, 120);
  return base || 'file';
}

// ---------- minimal multipart/form-data parser ----------
// Reads the request body with a hard byte cap (aborts as soon as the
// cap is crossed, so a huge upload never fills memory/disk), then
// splits on the boundary. Returns { fields, file } where file is
// { filename, data:Buffer } for the first part carrying a filename,
// or throws an Error with .status set (400/413).
function parseMultipart(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '');
    const m = contentType.match(/multipart\/form-data\s*;\s*boundary=(?:"([^"]+)"|([^;]+))/i);
    if (!m) {
      const err = new Error('Expected a file upload.');
      err.status = 400;
      return reject(err);
    }
    const boundary = Buffer.from('--' + (m[1] || m[2]).trim());
    const chunks = [];
    let total = 0;
    let settled = false;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        // Stop storing (memory stays capped) but keep draining so
        // the client gets a clean 413 instead of a reset socket.
        // A body far beyond the cap is cut off outright.
        tooLarge = true;
        chunks.length = 0;
        if (total > maxBytes + 8 * 1024 * 1024) {
          settled = true;
          const err = new Error('That file is too large.');
          err.status = 413;
          try { req.destroy(); } catch (e) { /* already gone */ }
          return reject(err);
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (tooLarge) {
        const err = new Error('That file is too large.');
        err.status = 413;
        return reject(err);
      }
      try {
        resolve(splitMultipart(Buffer.concat(chunks), boundary));
      } catch (e) {
        e.status = e.status || 400;
        reject(e);
      }
    });
    req.on('error', (e) => {
      if (settled) return;
      settled = true;
      e.status = e.status || 400;
      reject(e);
    });
  });
}

function splitMultipart(body, boundary) {
  const fields = {};
  let file = null;
  let pos = body.indexOf(boundary);
  if (pos === -1) throw new Error('Malformed upload.');
  pos += boundary.length;
  while (pos < body.length) {
    // End marker "--" right after a boundary.
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break;
    // Skip the CRLF after the boundary.
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;
    else if (body[pos] === 0x0a) pos += 1;
    const headerEnd = body.indexOf('\r\n\r\n', pos);
    if (headerEnd === -1) break;
    const headers = body.toString('utf8', pos, headerEnd);
    const dataStart = headerEnd + 4;
    const next = body.indexOf(boundary, dataStart);
    if (next === -1) break;
    // Part data ends just before the CRLF preceding the boundary.
    let dataEnd = next;
    if (body[dataEnd - 2] === 0x0d && body[dataEnd - 1] === 0x0a) dataEnd -= 2;
    else if (body[dataEnd - 1] === 0x0a) dataEnd -= 1;
    const disp = headers.match(/content-disposition:\s*form-data;([^\r\n]*)/i);
    const params = disp ? disp[1] : '';
    const nameM = params.match(/name="([^"]*)"/);
    const fileM = params.match(/filename="([^"]*)"/);
    const fieldName = nameM ? nameM[1] : '';
    if (fileM && fileM[1]) {
      if (!file) file = { field: fieldName, filename: fileM[1], data: body.slice(dataStart, dataEnd) };
    } else if (fieldName) {
      fields[fieldName] = body.toString('utf8', dataStart, dataEnd).slice(0, 4000);
    }
    pos = next + boundary.length;
  }
  return { fields, file };
}

// ---------- shop-signed customer-context token ----------
// The shop (which owns the session, the GeoIP database and the
// orders table) signs a short-lived payload with the shared service
// secret; the widget carries it here and this service verifies it
// before trusting ANY of it (country, signed-in customer, recent
// orders). Format: base64url(JSON) + '.' + hex(HMAC-SHA256).
// The shop side signs with the identical scheme
// (lib/chat-shop-api.js in the shop root).
function verifyContextToken(token, secret, nowMs) {
  if (!secret || typeof token !== 'string' || token.length > 8192) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const payloadPart = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(payloadPart).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch (e) { return null; }
  if (!payload || typeof payload !== 'object') return null;
  const now = nowMs || Date.now();
  if (!payload.exp || Number(payload.exp) < now) return null;
  return payload;
}

// A signed-in customer's profile photo is only ever a shop-uploads
// image PATH (/uploads/customer-photo-<id>-<ts>.webp, written by the
// shop's profile-photo upload). The shop signs the relative path;
// this service re-validates the exact shape here (defence in depth —
// even a correctly-signed or secret-pushed payload cannot smuggle an
// external URL) and the console URL is built from the configured
// shop origin, never from client input. Absolute/protocol-relative
// URLs, traversal, queries and non-images are all dropped.
const CUSTOMER_PHOTO_PATH_RE = /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*\.(webp|jpg|jpeg|png|gif)$/i;
function cleanCustomerPhotoPath(value) {
  const path = String(value == null ? '' : value).trim();
  if (!path || path.length > 255 || path.includes('..')) return null;
  return CUSTOMER_PHOTO_PATH_RE.test(path) ? path : null;
}

// Sanitise a verified token payload (or a secret-guarded push body)
// into the exact context shape the panel renders. Orders are capped
// at 5 and reduced to number/date/total/status — nothing else about
// the customer ever reaches this service. Account identity (name +
// photo) is kept ONLY with a user id: a guest payload can never
// carry a name/photo, so the console's account identity always
// traces to a signed-in shop account.
function cleanShopContext(payload) {
  const p = payload || {};
  const text = (v, max) => {
    const s = String(v == null ? '' : v).trim().slice(0, max);
    return s || null;
  };
  const orders = (Array.isArray(p.orders) ? p.orders : []).slice(0, 5).map((o) => ({
    id: Number(o && o.id) || null,
    date: text(o && o.date, 30),
    total: Number.isFinite(Number(o && o.total)) ? Number(o.total) : null,
    status: text(o && o.status, 50),
  })).filter((o) => o.id);
  const userId = Number(p.userId) || null;
  return {
    userId,
    customerName: userId ? text(p.customerName, 120) : null,
    customerPhotoUrl: userId ? cleanCustomerPhotoPath(p.customerPhotoUrl) : null,
    country: text(p.country, 100),
    countryCode: /^[A-Z]{2}$/.test(String(p.countryCode || '').trim().toUpperCase())
      ? String(p.countryCode).trim().toUpperCase() : null,
    city: text(p.city, 100),
    orders,
  };
}

// ---------- stats (real numbers only, Asia/Dhaka dates) ----------
function dhakaDateKey(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date instanceof Date ? date : new Date(date));
}
// conversations: [{created_at, status, csat_rating, resolved_at}]
// messages: [{conversation_id, sender, created_at}] (customer/admin)
// Returns per-day counts for the last `days` Dhaka days (oldest
// first, zero-filled), first-response median/average in seconds
// (first admin reply after the first customer message, per
// conversation started in the window), resolved count and CSAT.
function computeStats(conversations, messages, days, now, targetMinutes) {
  const nowDate = now instanceof Date ? now : new Date(now || Date.now());
  const dayKeys = [];
  for (let i = days - 1; i >= 0; i--) {
    dayKeys.push(dhakaDateKey(new Date(nowDate.getTime() - i * 24 * 60 * 60 * 1000)));
  }
  const windowStart = dayKeys[0];
  const perDay = new Map(dayKeys.map((k) => [k, 0]));
  let totalChats = 0;
  let resolvedCount = 0;
  let csatUp = 0;
  let csatDown = 0;
  const inWindow = new Set();
  for (const c of conversations || []) {
    if (!c || !c.created_at) continue;
    const key = dhakaDateKey(c.created_at);
    if (key < windowStart || !perDay.has(key)) continue;
    perDay.set(key, perDay.get(key) + 1);
    totalChats += 1;
    inWindow.add(Number(c.id));
    // Closed chats (legacy 'resolved' included) — the stats label
    // is Closed; resolvedCount stays as the field name.
    if ((c.status || 'open') === 'closed' || (c.status || 'open') === 'resolved') resolvedCount += 1;
    if (Number(c.csat_rating) === 1) csatUp += 1;
    else if (Number(c.csat_rating) === -1) csatDown += 1;
  }
  // First response per conversation in the window.
  const byConv = new Map();
  for (const m of messages || []) {
    const cid = Number(m && m.conversation_id);
    if (!inWindow.has(cid)) continue;
    if (!byConv.has(cid)) byConv.set(cid, []);
    byConv.get(cid).push(m);
  }
  const responses = [];
  let unansweredCount = 0;
  for (const list of byConv.values()) {
    const sorted = [...list].sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
    const firstCustomer = sorted.find((m) => m.sender === 'customer');
    if (!firstCustomer) continue;
    const firstAdmin = sorted.find(
      (m) => m.sender === 'admin' && new Date(m.created_at) >= new Date(firstCustomer.created_at));
    if (!firstAdmin) { unansweredCount += 1; continue; }
    responses.push((new Date(firstAdmin.created_at) - new Date(firstCustomer.created_at)) / 1000);
  }
  responses.sort((a, b) => a - b);
  const median = responses.length
    ? (responses.length % 2
      ? responses[(responses.length - 1) / 2]
      : (responses[responses.length / 2 - 1] + responses[responses.length / 2]) / 2)
    : null;
  const average = responses.length
    ? responses.reduce((n, v) => n + v, 0) / responses.length
    : null;
  // Resolution time: created -> closed (closed_at, else the
  // legacy resolved_at stamp), for chats started in the window.
  const resolutions = [];
  for (const c of conversations || []) {
    if (!c || !inWindow.has(Number(c.id))) continue;
    const closedAt = c.closed_at || c.resolved_at;
    if (!closedAt || !c.created_at) continue;
    const secs = (new Date(closedAt) - new Date(c.created_at)) / 1000;
    if (Number.isFinite(secs) && secs >= 0) resolutions.push(secs);
  }
  resolutions.sort((a, b) => a - b);
  const medianOf = (arr) => (arr.length
    ? (arr.length % 2 ? arr[(arr.length - 1) / 2]
      : (arr[arr.length / 2 - 1] + arr[arr.length / 2]) / 2)
    : null);
  const avgOf = (arr) => (arr.length
    ? arr.reduce((n, v) => n + v, 0) / arr.length : null);
  const targetSecs = Math.max(60, (Number(targetMinutes) || 5) * 60);
  const withinTarget = responses.filter((v) => v <= targetSecs).length;
  const csatTotal = csatUp + csatDown;
  return {
    days,
    perDay: dayKeys.map((date) => ({ date, count: perDay.get(date) })),
    totalChats,
    resolvedCount,
    closedCount: resolvedCount,
    csatUp,
    csatDown,
    csatPercent: csatTotal ? Math.round((csatUp / csatTotal) * 100) : null,
    firstResponseCount: responses.length,
    firstResponseMedianSeconds: median,
    firstResponseAverageSeconds: average,
    firstResponseTargetMinutes: Math.round(targetSecs / 60),
    firstResponseWithinTargetPercent: responses.length
      ? Math.round((withinTarget / responses.length) * 100) : null,
    unansweredCount,
    resolutionCount: resolutions.length,
    resolutionMedianSeconds: medianOf(resolutions),
    resolutionAverageSeconds: avgOf(resolutions),
  };
}

function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return 'Not available yet';
  const s = Math.round(seconds);
  if (s < 60) return s + ' sec';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' min' + (s % 60 ? ' ' + (s % 60) + ' sec' : '');
  const h = Math.floor(m / 60);
  return h + ' hr' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
}

module.exports = {
  parseUserAgent,
  sniffFileType, unsupportedVideoKind, attachmentKind, MIME_BY_EXT, STORED_NAME_RE, newStoredName, cleanOriginalName,
  parseMultipart,
  verifyContextToken, cleanShopContext, cleanCustomerPhotoPath,
  dhakaDateKey, computeStats, formatDuration,
};
