// Cloudflare TURN relay for chat voice/video calls
// (feat/chat-cloudflare-turn).
//
// Calls are browser-to-browser WebRTC. Public STUN finds a direct
// path on most networks, but strict NAT / office / mobile networks
// sometimes block it — a TURN relay carries the media then. The
// owner creates a Cloudflare Realtime TURN key in the Cloudflare
// dashboard and pastes the Key ID + secret ("API Token") into
// console Settings > Calls. The secret is stored server-side only
// (chat_settings, like the Telegram token) and is NEVER sent to a
// browser: this module exchanges it server-to-server for
// short-lived ICE credentials (username + credential, 1 hour TTL)
// and only those reach the two call participants.
//
// API (Cloudflare docs, developers.cloudflare.com/realtime/turn):
//   POST https://rtc.live.cloudflare.com/v1/turn/keys/{keyId}/credentials/generate-ice-servers
//   Authorization: Bearer {secret}
//   { "ttl": 3600 }  ->  201 { "iceServers": [ {urls:[stun...]},
//   {urls:[turn...udp, turn...tcp, turns...tls, ...:443, ...:80],
//    username, credential} ] }
//
// Honest fallback: TURN off / not configured / Cloudflare error all
// return the public STUN list the call client used before, so a
// call is still attempted exactly as today — never blocked waiting
// on TURN.
'use strict';

const crypto = require('crypto');

// The public STUN list the call clients hardcoded before TURN.
// Kept as the one fallback so server + clients agree.
const DEFAULT_ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: ['stun:stun2.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
];

// Short-lived on purpose: long enough for any support call,
// short enough that a copied credential is useless soon after.
const TURN_TTL_SECONDS = 3600;
// Regenerate a little before expiry so a call starting near the
// end of the window never gets credentials that die mid-ring.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
// After a Cloudflare failure, serve the STUN fallback for a short
// while instead of hammering Cloudflare on every call attempt.
const ERROR_BACKOFF_MS = 30 * 1000;
const FETCH_TIMEOUT_MS = 5000;

const TURN_ENDPOINT = 'https://rtc.live.cloudflare.com/v1/turn/keys/';

// A Cloudflare TURN Key ID (the dashboard "uid") is a compact
// token; anything with spaces/slashes is a paste mistake, and
// rejecting it here also keeps it safe to put in the API URL.
function cleanTurnKeyId(value) {
  const v = String(value == null ? '' : value).trim();
  return /^[A-Za-z0-9_-]{8,128}$/.test(v) ? v : '';
}
// The TURN secret ("API Token" in Settings). Write-only: stored
// server-side, never rendered back. No whitespace inside.
function cleanTurnToken(value) {
  const v = String(value == null ? '' : value).trim();
  return v && !/\s/.test(v) ? v.slice(0, 512) : '';
}
function turnConfigured(cfg) {
  return !!(cfg && cfg.turnEnabled === true
    && cleanTurnKeyId(cfg.turnKeyId) && cleanTurnToken(cfg.turnApiToken));
}

// One ICE url, strictly shaped: scheme + host + optional port +
// optional transport. Anything else from the API is dropped, so a
// malformed/compromised response can never smuggle an arbitrary
// URL into RTCPeerConnection. Port 53 is dropped too — browsers
// block it and the URL would only time out (Cloudflare docs).
const ICE_URL_RE = /^(stun|stuns|turn|turns):([A-Za-z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/;
function cleanIceUrl(value) {
  const v = String(value == null ? '' : value).trim();
  const m = ICE_URL_RE.exec(v);
  if (!m) return null;
  if (m[3] && Number(m[3]) === 53) return null;
  return v;
}

// Validate a generate-ice-servers response into a browser-safe
// iceServers array, or null when it carries no usable TURN entry
// (a STUN-only answer is not a relay — treat it as an error so
// the status stays honest and the fallback is used).
function sanitizeIceServers(payload) {
  const list = payload && Array.isArray(payload.iceServers)
    ? payload.iceServers : null;
  if (!list) return null;
  const out = [];
  let hasTurn = false;
  for (const entry of list.slice(0, 8)) {
    if (!entry || typeof entry !== 'object') continue;
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
      .map(cleanIceUrl).filter(Boolean).slice(0, 12);
    if (!urls.length) continue;
    const server = { urls };
    const username = typeof entry.username === 'string'
      ? entry.username.slice(0, 512) : '';
    const credential = typeof entry.credential === 'string'
      ? entry.credential.slice(0, 512) : '';
    if (username && credential) {
      server.username = username;
      server.credential = credential;
      if (urls.some((u) => u.startsWith('turn:') || u.startsWith('turns:'))) {
        hasTurn = true;
      }
    }
    out.push(server);
  }
  return hasTurn && out.length ? out : null;
}

function fingerprint(keyId, token) {
  return crypto.createHash('sha256').update(keyId + ':' + token).digest('hex');
}

// createTurnClient({ fetchImpl, now }) — one per app instance.
// fetchImpl/now are injected by tests (stubbed Cloudflare, fake
// clock); production uses global fetch + Date.now.
function createTurnClient(options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || fetch;
  const now = opts.now || (() => Date.now());
  let cache = null; // { fingerprint, iceServers, expiresAt }
  let inFlight = null; // { fingerprint, promise }
  let lastResult = null; // { fingerprint, ok, at, detail }
  let errorUntil = 0;

  function status(cfg) {
    const keyId = cleanTurnKeyId(cfg && cfg.turnKeyId);
    const hasToken = !!cleanTurnToken(cfg && cfg.turnApiToken);
    if (!cfg || cfg.turnEnabled !== true) {
      return {
        state: 'not-configured',
        label: 'Not configured',
        detail: (keyId || hasToken)
          ? 'TURN is saved but turned off — calls use public STUN only.'
          : 'Calls use public STUN only. Add a Cloudflare TURN key below to help calls on strict networks.',
      };
    }
    if (!keyId || !hasToken) {
      return {
        state: 'not-configured',
        label: 'Not configured',
        detail: 'TURN is on, but the '
          + (!keyId && !hasToken ? 'Key ID and API Token are' : !keyId ? 'Key ID is' : 'API Token is')
          + ' missing — calls use public STUN only.',
      };
    }
    const fp = fingerprint(keyId, cleanTurnToken(cfg.turnApiToken));
    if (lastResult && lastResult.fingerprint === fp) {
      if (lastResult.ok) {
        return {
          state: 'connected',
          label: 'Connected',
          detail: 'Cloudflare accepted the TURN key'
            + (lastResult.at ? ' (checked ' + new Date(lastResult.at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC)' : '')
            + '. Calls can use the TURN relay when a direct path fails.',
        };
      }
      return {
        state: 'error',
        label: 'Error',
        detail: 'Cloudflare did not accept the TURN key'
          + (lastResult.detail ? ' (' + lastResult.detail + ')' : '')
          + '. Calls still try public STUN. Check the Key ID and API Token, then test again.',
      };
    }
    return {
      state: 'configured',
      label: 'Configured — not tested yet',
      detail: 'Press “Test connection” to check the Key ID and API Token with Cloudflare.',
    };
  }

  async function generate(cfg) {
    const keyId = cleanTurnKeyId(cfg.turnKeyId);
    const token = cleanTurnToken(cfg.turnApiToken);
    const fp = fingerprint(keyId, token);
    let timer = null;
    let signal;
    if (typeof AbortController !== 'undefined') {
      const controller = new AbortController();
      signal = controller.signal;
      timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      if (timer.unref) timer.unref();
    }
    try {
      const res = await fetchImpl(
        TURN_ENDPOINT + encodeURIComponent(keyId) + '/credentials/generate-ice-servers',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: TURN_TTL_SECONDS, customIdentifier: 'goince-chat' }),
          signal,
        });
      let payload = null;
      try { payload = res && typeof res.json === 'function' ? await res.json() : null; } catch (e) { payload = null; }
      const iceServers = res && res.ok ? sanitizeIceServers(payload) : null;
      if (!iceServers) {
        // Cloudflare rejecting the key (bad/rotated secret) also
        // invalidates the cached credential; a transient 5xx does
        // not — still-valid cached credentials keep serving.
        if (res && [400, 401, 403, 404].includes(res.status)
          && cache && cache.fingerprint === fp) cache = null;
        const detail = res && res.status ? 'HTTP ' + res.status : 'no answer';
        lastResult = { fingerprint: fp, ok: false, at: now(), detail };
        errorUntil = now() + ERROR_BACKOFF_MS;
        return { ok: false, detail };
      }
      cache = {
        fingerprint: fp,
        iceServers,
        expiresAt: now() + TURN_TTL_SECONDS * 1000,
      };
      lastResult = { fingerprint: fp, ok: true, at: now(), detail: '' };
      errorUntil = 0;
      return { ok: true, iceServers };
    } catch (e) {
      // Network error / timeout / abort: honest error status,
      // STUN fallback for the call. The token is never logged.
      lastResult = { fingerprint: fp, ok: false, at: now(), detail: 'could not reach Cloudflare' };
      errorUntil = now() + ERROR_BACKOFF_MS;
      return { ok: false, detail: lastResult.detail };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // getIceServers(cfg, { force }) ->
  //   { iceServers, turn: bool, status: state }
  // Never throws: every failure is the STUN fallback.
  async function getIceServers(cfg, options2) {
    const force = !!(options2 && options2.force);
    if (!turnConfigured(cfg)) {
      return { iceServers: DEFAULT_ICE_SERVERS, turn: false, status: 'not-configured' };
    }
    const fp = fingerprint(cleanTurnKeyId(cfg.turnKeyId), cleanTurnToken(cfg.turnApiToken));
    if (!force && cache && cache.fingerprint === fp
      && cache.expiresAt - now() > REFRESH_MARGIN_MS) {
      return { iceServers: cache.iceServers, turn: true, status: 'connected' };
    }
    if (!force && now() < errorUntil
      && lastResult && lastResult.fingerprint === fp && !lastResult.ok) {
      return { iceServers: DEFAULT_ICE_SERVERS, turn: false, status: 'error' };
    }
    // One Cloudflare call at a time per key: both call sides (and
    // every other live call) share the cached credential.
    if (!inFlight || inFlight.fingerprint !== fp) {
      const promise = generate(cfg).finally(() => {
        if (inFlight && inFlight.promise === promise) inFlight = null;
      });
      inFlight = { fingerprint: fp, promise };
    }
    const result = await inFlight.promise;
    if (result.ok) {
      return { iceServers: result.iceServers, turn: true, status: 'connected' };
    }
    return { iceServers: DEFAULT_ICE_SERVERS, turn: false, status: 'error' };
  }

  // Test connection (Settings button): always a fresh Cloudflare
  // call with the saved key, so the status proves the CURRENT
  // Key ID + token — a warm cache from an older key proves nothing.
  async function testConnection(cfg) {
    if (!turnConfigured(cfg)) {
      return { ok: false, status: status(cfg) };
    }
    const result = await getIceServers(cfg, { force: true });
    return { ok: result.turn === true, status: status(cfg) };
  }

  // Settings saved a different key/token/toggle: forget the cached
  // credential + last result so status never claims the old key.
  function clearCache() {
    cache = null;
    inFlight = null;
    lastResult = null;
    errorUntil = 0;
  }

  return { getIceServers, testConnection, status, clearCache };
}

module.exports = {
  DEFAULT_ICE_SERVERS, TURN_TTL_SECONDS,
  cleanTurnKeyId, cleanTurnToken, turnConfigured,
  sanitizeIceServers, createTurnClient,
};
