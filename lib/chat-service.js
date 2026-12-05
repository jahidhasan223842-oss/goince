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

function chatServiceBaseUrl() {
  const url = String(process.env.CHAT_SERVICE_URL || '').trim().replace(/\/+$/, '');
  return url || null;
}

function isChatServiceConfigured() {
  return !!chatServiceBaseUrl();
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
  const secret = String(process.env.CHAT_SERVICE_SECRET || '');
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

module.exports = {
  CHAT_SERVICE_TIMEOUT_MS,
  chatServiceBaseUrl,
  isChatServiceConfigured,
  chatServiceAdminUrl,
  chatServiceFetch,
  fetchChatUnreadCount,
};
