'use strict';
// Easy Live Chat connection (Admin > Settings > Messages).
// DB settings first, .env fallback. Secret is write-only in admin.
const KEYS = {
  url: 'chat_service_url',
  secret: 'chat_service_secret',
  enabled: 'live_chat_enabled',
  status: 'chat_connection_status',
  statusAt: 'chat_connection_status_at',
};
function normalizeChatUrl(v) {
  let s = String(v || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) return null;
    if (u.hostname !== 'localhost' && !u.hostname.includes('.')) return null;
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch (e) { return null; }
}
function resolveChatConnection(dbSettings, env) {
  const d = dbSettings || {}; const e = env || process.env;
  const dbUrl = normalizeChatUrl(d[KEYS.url]);
  const envUrl = normalizeChatUrl(e.CHAT_SERVICE_URL);
  const url = dbUrl || envUrl || '';
  const dbSecret = String(d[KEYS.secret] || '');
  const secret = dbSecret || String(e.CHAT_SERVICE_SECRET || '');
  const enabledRaw = d[KEYS.enabled];
  // CHAT_WIDGET_ENABLED=0 in .env is an explicit kill switch and
  // wins over the Admin/DB setting (a restored DB copy carries
  // live_chat_enabled=1 from the live shop). Unset/'1' leaves the
  // Admin setting in control, exactly as before.
  const enabled = String(e.CHAT_WIDGET_ENABLED || '') === '0'
    ? false
    : (enabledRaw === undefined || enabledRaw === null || enabledRaw === ''
      ? String(e.CHAT_WIDGET_ENABLED || '1') !== '0'
      : String(enabledRaw) !== '0');
  return {
    url, secret, enabled,
    // Internal only (never in publicChatConnection): both secret
    // sources, so a wrong saved secret can self-heal back to the
    // server .env secret that the chat server actually accepts.
    dbSecret, envSecret: String(e.CHAT_SERVICE_SECRET || ''),
    urlSource: dbUrl ? 'settings' : (envUrl ? 'env' : 'none'),
    secretSource: dbSecret ? 'settings' : (secret ? 'env' : 'none'),
    secretSet: !!secret,
    configured: !!url && !!secret,
  };
}
async function testChatConnection(cfg, fetchImpl, timeoutMs) {
  const f = fetchImpl || fetch;
  const timeout = timeoutMs || 5000;
  if (!cfg || !cfg.url) return { ok: false, status: 'not-connected', reason: 'Chat service URL is not set.', code: 'no-url' };
  if (!cfg.secret) return { ok: false, status: 'not-connected', reason: 'Connection secret is not set.', code: 'no-secret' };
  const call = async (path, headers) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeout);
    try { return await f(cfg.url + path, { headers: headers || {}, signal: c.signal }); }
    finally { clearTimeout(t); }
  };
  let health;
  try { health = await call('/health'); }
  catch (e) { return { ok: false, status: 'not-connected', reason: 'Chat service could not be reached. Check the URL and that the chat server is running.', code: 'unreachable' }; }
  if (!health.ok) return { ok: false, status: 'not-connected', reason: 'Chat service answered with error ' + health.status + ' on /health.' };
  let signed;
  try {
    signed = await call('/api/admin/unread-count', {
      'X-Chat-Service-Secret': cfg.secret, Accept: 'application/json',
    });
  } catch (e) { return { ok: false, status: 'not-connected', reason: 'Chat service stopped answering during the signed test.' }; }
  if (signed.status === 401 || signed.status === 403) {
    return { ok: false, status: 'not-connected', code: 'secret-mismatch', reason: 'Secret does not match the chat server. Press Repair Connection, or paste the same secret that is set in the chat console (Settings > Live Chat & WhatsApp > Shop Connection Secret).' };
  }
  if (!signed.ok) return { ok: false, status: 'not-connected', reason: 'Signed test failed with error ' + signed.status + '.' };
  return { ok: true, status: 'connected', reason: 'Connected. The shop and live chat can talk to each other.' };
}
function publicChatConnection(cfg, storedStatus) {
  return {
    url: cfg.url || '',
    enabled: !!cfg.enabled,
    secretSet: !!cfg.secretSet,
    // A saved secret is overriding a different server .env secret:
    // one-click Repair can drop the wrong saved one and reconnect.
    repairAvailable: !!(cfg.dbSecret && cfg.envSecret && cfg.dbSecret !== cfg.envSecret),
    secretSource: cfg.secretSource,
    urlSource: cfg.urlSource,
    configured: !!cfg.configured,
    status: storedStatus && storedStatus.status ? storedStatus.status : (cfg.configured ? 'not-tested' : 'not-connected'),
    reason: storedStatus && storedStatus.reason ? storedStatus.reason
      : (cfg.configured ? 'Saved. Press Test Connection to verify.' : 'Not connected yet. Add the chat URL and secret, save, then test.'),
    statusAt: storedStatus && storedStatus.at ? storedStatus.at : '',
  };
}
module.exports = { KEYS, normalizeChatUrl, resolveChatConnection, testChatConnection, publicChatConnection };
