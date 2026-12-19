// Client for the SEPARATE live-chat service on chat.goince.com
// (fix/chat-subdomain-service).
//
// The shop NEVER talks to the chat service from the browser: the
// shared secret (CHAT_SERVICE_SECRET) lives only in the shop server's
// environment, and every call below is server-to-server. The widget's
// customer API calls go straight from the customer's browser to
// chat.goince.com (CORS) and carry no secret.
//
// When CHAT_SERVICE_URL is not configured (before the cPanel deploy),
// everything here reports "not configured" and the admin falls back
// to the old local chat list — the service being absent must never
// break an admin page.
'use strict';

const CHAT_SERVICE_TIMEOUT_MS = 1200;
const chatConn = require('./chat-connection');
// DB settings (Admin > Settings > Messages > Live Chat Connection)
// win over .env; refreshed from settings load + on save, no restart.
let dbSettings = {};
let lastRefresh = 0;
function setChatDbSettings(settings) { dbSettings = settings || {}; lastRefresh = Date.now(); }
async function refreshChatConnection(db, force) {
  if (!force && Date.now() - lastRefresh < 3000) return chatConnection();
  try {
    const keys = Object.values(chatConn.KEYS);
    const [rows] = await db.query(
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${keys.map(() => '?').join(',')})`, keys);
    const map = {}; rows.forEach(r => { map[r.setting_key] = r.setting_value || ''; });
    setChatDbSettings(map);
  } catch (e) { /* keep last known / env fallback */ }
  return chatConnection();
}
function chatConnection() { return chatConn.resolveChatConnection(dbSettings, process.env); }
function chatServiceSecret() { return chatConnection().secret; }

function chatServiceBaseUrl() {
  const cfg = chatConnection();
  return cfg.enabled && cfg.url ? cfg.url : null;
}

function isChatServiceConfigured() {
  return !!chatServiceBaseUrl();
}

// The Chat Login card (Settings > Messages) needs BOTH the URL and
// the shared secret — without either, the card shows a plain notice
// instead of a form that can only fail.
function isChatLoginConfigured() {
  return !!chatServiceBaseUrl() && !!chatServiceSecret();
}

// Public admin URL on the chat service (login / list / conversation).
function chatServiceAdminUrl(pathname) {
  const base = chatServiceBaseUrl();
  if (!base) return '/admin/chats';
  const path = String(pathname || '/admin');
  return base + (path.startsWith('/') ? path : '/' + path);
}

async function chatServiceFetch(pathname, options) {
  const base = chatServiceBaseUrl();
  if (!base) return null;
  const secret = chatServiceSecret();
  if (!secret) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHAT_SERVICE_TIMEOUT_MS);
  try {
    const res = await fetch(base + pathname, {
      ...(options || {}),
      headers: {
        'X-Chat-Service-Secret': secret,
        'Accept': 'application/json',
        ...((options && options.headers) || {}),
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Lightweight unread total for the admin bell/menu badge. Returns a
// number, or null when the service is not configured / unreachable —
// callers fall back to the local chat tables then.
async function fetchChatUnreadCount() {
  const data = await chatServiceFetch('/api/admin/unread-count');
  if (!data || typeof data.unread === 'undefined') return null;
  const n = Number(data.unread);
  return Number.isFinite(n) ? n : null;
}

// Push the separate chat login to the chat service
// (feat/chat-login-admin-control): { email, passwordHash } sets it,
// { email: null } removes it. Unlike the badge fetch above this
// reports WHY it failed, because the admin must never be told the
// chat login saved when it did not:
//   { ok: true }                          — service confirmed
//   { ok: false, reason: 'not-configured' } — URL/secret missing
//   { ok: false, reason: 'rejected' }     — service answered non-2xx
//   { ok: false, reason: 'unreachable' }  — network error / timeout
// The wait is longer than the badge's: this is a deliberate save the
// admin is watching, not a background count.
const CHAT_LOGIN_TIMEOUT_MS = 5000;

async function postChatLogin(payload) {
  const base = chatServiceBaseUrl();
  const secret = chatServiceSecret();
  if (!base || !secret) return { ok: false, reason: 'not-configured' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHAT_LOGIN_TIMEOUT_MS);
  try {
    const res = await fetch(base + '/api/admin/chat-login', {
      method: 'POST',
      headers: {
        'X-Chat-Service-Secret': secret,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, reason: 'rejected', status: res.status };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

// Push shop-owned values (delivery charges + shop name) to the chat
// service (feat/chat-full-setup-phase-1) so canned replies using
// {delivery_inside}/{delivery_outside} always show the real current
// amounts. Best-effort: a chat outage must never fail a Settings
// save, so failures resolve { ok: false } and are only logged.
async function postChatShopConfig(payload) {
  const base = chatServiceBaseUrl();
  const secret = chatServiceSecret();
  if (!base || !secret) return { ok: false, reason: 'not-configured' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHAT_LOGIN_TIMEOUT_MS);
  try {
    const res = await fetch(base + '/api/admin/shop-config', {
      method: 'POST',
      headers: {
        'X-Chat-Service-Secret': secret,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, reason: 'rejected', status: res.status };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  chatConnection,
  chatServiceSecret,
  setChatDbSettings,
  refreshChatConnection,
  testChatConnection: (cfg) => chatConn.testChatConnection(cfg || chatConnection()),
  postChatShopConfig,
  CHAT_SERVICE_TIMEOUT_MS,
  CHAT_LOGIN_TIMEOUT_MS,
  chatServiceBaseUrl,
  isChatServiceConfigured,
  isChatLoginConfigured,
  chatServiceAdminUrl,
  chatServiceFetch,
  fetchChatUnreadCount,
  postChatLogin,
};
