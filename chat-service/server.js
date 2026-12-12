// Goince live-chat service — the SEPARATE chat system on
// chat.goince.com, with its own MySQL database.
//
// Donal decided (2026-12-06) the chat system lives here, separate
// from the shop app — NOT the built-in in-app chat — and replies are
// given from this service's own login, NOT from goince.com/admin.
//
// What it does:
//   - Customer JSON API (the shop widget talks to this, CORS): create
//     a conversation, poll messages, send a message. Polling only —
//     NO socket.io, so it stays reliable on cPanel / Passenger.
//   - Admin JSON API (server-to-server only, shared secret in the
//     X-Chat-Service-Secret header): list conversations, messages,
//     reply, mark-read, unread-count. The shop's admin bell badge is
//     fed by /api/admin/unread-count.
//   - Admin UI (its own login, session cookie on chat.goince.com):
//     /admin/login, /admin (conversation list), /admin/conversations/:id
//     (reply view, auto-refreshes every 10s with a visibility guard).
//
// Auth is deliberately separate from the shop's session: the shop's
// admin session and cookies are NOT reused here; this service stands
// alone. The admin LOGIN verifies against the SHOP database's own
// admin accounts (chat-service/lib/shop-auth.js) — the admin signs in
// with the shop admin email + password they already know, and only
// when their effective shop permissions include 'chats.manage'
// (Owner always has every permission, as in the shop). The shop DB is
// read-only for this service (SELECT on admins + roles only), through
// the SHOP_DB_* env vars (chat-service/lib/shop-db.js).
//
// On top of that the owner may set ONE separate chat login (email +
// password) from the shop admin panel (Settings > Messages > Chat
// Login): the shop bcrypt-hashes the password and pushes it here
// (POST /api/admin/chat-login, shared secret); only the hash is
// stored, in this service's own DB (chat_admin_users, one row —
// chat-service/lib/chat-login.js). Either sign-in path succeeding
// logs in, with the same generic error and the same per-IP lockout
// counting failures from both. No env hash anywhere.
//
// Run:  node server.js  (PORT env, default 3001)
// Tests use createApp(db, options) with a stubbed DB. Requiring this
// file DOES start a server (unless NODE_ENV=test) — the LiteSpeed
// launcher loads it with require(), so the listen cannot sit behind
// a `require.main === module` guard; see the startup block below.
'use strict';

const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const path = require('path');
const { verifyShopAdminLogin } = require('./lib/shop-auth');
const chatLogin = require('./lib/chat-login');
const { ensureChatSchema } = require('./lib/schema');
const chatConfig = require('./lib/chat-config');
const { MysqlSessionStore } = require('./lib/session-store');

const DEFAULT_ALLOWED_ORIGINS = ['https://goince.com', 'https://chat.goince.com'];
const MAX_MESSAGE_LENGTH = 2000;
const CUSTOMER_SEND_LIMIT = 20; // messages per identifier per minute
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

function configFromEnv() {
  return {
    serviceSecret: process.env.CHAT_SERVICE_SECRET || '',
    sessionSecret: process.env.CHAT_SESSION_SECRET || '',
    allowedOrigins: DEFAULT_ALLOWED_ORIGINS,
  };
}

// createApp(chatDb, options): chatDb is this service's OWN database
// (chat_conversations / chat_messages). options.shopDb is the pool
// the admin login reads the SHOP admins + roles tables from; when the
// caller does not pass one, the env pool (./lib/shop-db, SHOP_DB_*)
// is used. Pass shopDb: null to simulate "no shop DB configured" —
// the login then fails closed. Tests pass a stubbed shopDb.
function createApp(db, options) {
  const opts = { ...configFromEnv(), ...(options || {}) };
  const shopDb = Object.prototype.hasOwnProperty.call(options || {}, 'shopDb')
    ? options.shopDb
    : require('./lib/shop-db');
  const allowedOrigins = opts.allowedOrigins || DEFAULT_ALLOWED_ORIGINS;
  const app = express();
  app.set('trust proxy', 1);
  app.set('views', path.join(__dirname, 'views'));
  app.set('view engine', 'ejs');

  // ---------- CORS: only goince.com + chat.goince.com, exactly ----------
  // A foreign origin gets NO Access-Control-Allow-Origin header, so
  // the browser refuses the response. No credentials mode is needed:
  // the widget sends its chat identifier in the request body/header,
  // not in a cross-site cookie.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Chat-Service-Secret');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(session({
    // Persistent sessions (Phase 1): MySQL-backed so an app restart
    // does not sign the admin out; memory fallback inside the store.
    store: new MysqlSessionStore(db),
    name: 'goince_chat_session',
    secret: opts.sessionSecret || crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 12 * 60 * 60 * 1000, // 12 hours
    },
  }));

  // ---------- helpers ----------
  function validIdentifier(value) {
    return typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);
  }
  function newIdentifier() {
    return crypto.randomBytes(16).toString('hex');
  }
  function validMessage(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return { ok: false, error: 'Message cannot be empty' };
    if (text.length > MAX_MESSAGE_LENGTH) return { ok: false, error: 'Message is too long' };
    return { ok: true, text };
  }
  async function getOrCreateConversation(identifier, customerName) {
    const [rows] = await db.query(
      'SELECT * FROM chat_conversations WHERE chat_identifier = ?', [identifier]);
    if (rows.length > 0) return rows[0];
    const [result] = await db.query(
      'INSERT INTO chat_conversations (chat_identifier, customer_name, user_id) VALUES (?, ?, ?)',
      [identifier, customerName || 'Guest', null]);
    return { id: result.insertId, chat_identifier: identifier, customer_name: customerName || 'Guest', user_id: null };
  }
  async function listConversations(filter) {
    const f = filter || {};
    // The last_message subquery keeps the preview on every row; the
    // status / unread / search filters are applied in plain JS on the
    // (small) result set — there are only a handful of conversations,
    // and this keeps one query for every view instead of four.
    const [rows] = await db.query(
      `SELECT chat_conversations.*,
         (SELECT message FROM chat_messages WHERE conversation_id = chat_conversations.id ORDER BY created_at DESC, id DESC LIMIT 1) AS last_message
       FROM chat_conversations
       ORDER BY last_message_at DESC`);
    let out = rows;
    if (f.status === 'open' || f.status === 'resolved') {
      out = out.filter((c) => (c.status || 'open') === f.status);
    }
    if (f.unreadOnly) out = out.filter((c) => Number(c.unread_admin || 0) > 0);
    if (f.q) {
      const q = String(f.q).trim().toLowerCase();
      if (q) {
        // Server-side search over ALL message bodies (not just the
        // last-message preview), plus name / phone / email / tags.
        let messageIds = new Set();
        try {
          const [hits] = await db.query(
            'SELECT DISTINCT conversation_id FROM chat_messages WHERE message LIKE ? LIMIT 500',
            ['%' + q.replace(/[%_\\]/g, '\\$&') + '%']);
          messageIds = new Set(hits.map((h) => Number(h.conversation_id)));
        } catch (e) { /* preview search below still applies */ }
        out = out.filter((c) => messageIds.has(Number(c.id))
          || String(c.customer_name || 'Guest').toLowerCase().includes(q)
          || String(c.customer_phone || '').toLowerCase().includes(q)
          || String(c.customer_email || '').toLowerCase().includes(q)
          || String(c.tags || '').toLowerCase().includes(q)
          || String(c.last_message || '').toLowerCase().includes(q));
      }
    }
    return out;
  }
  // Clean a shop page path the widget reports (last_page): a path
  // only, never a query string or a full URL, capped at 255 chars.
  function cleanPage(value) {
    if (typeof value !== 'string') return null;
    let p = value.trim().split(/[?#]/)[0];
    if (!p.startsWith('/')) return null;
    if (p.length > 255) p = p.slice(0, 255);
    return p || null;
  }
  async function getMessages(conversationId) {
    const [rows] = await db.query(
      'SELECT id, sender, message, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC, id ASC',
      [conversationId]);
    return rows;
  }
  function publicMessage(m) {
    return { id: m.id, sender: m.sender, message: m.message, created_at: m.created_at };
  }
  function secretsMatch(provided, expected) {
    if (!expected || typeof provided !== 'string') return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // ---------- owner config (console Settings page, chat DB) ----------
  // Cached in memory, refreshed from chat_settings; every load is
  // best-effort so a DB without the table yet still serves defaults.
  let configCache = chatConfig.sanitizeConfig({});
  let configLoadedAt = 0;
  async function getConfig(force) {
    if (!force && Date.now() - configLoadedAt < 15000) return configCache;
    try {
      configCache = await chatConfig.loadConfig(db);
      configLoadedAt = Date.now();
    } catch (e) { /* defaults / last known */ }
    return configCache;
  }
  async function updateConfig(patch) {
    const cfg = chatConfig.sanitizeConfig({ ...(await getConfig(true)), ...patch });
    await chatConfig.saveConfig(db, cfg);
    configCache = cfg; configLoadedAt = Date.now();
    return cfg;
  }
  // Canned replies from chat_quick_replies, seeded with the old
  // hardcoded defaults only when the table is empty.
  async function listCanned() {
    try {
      let [rows] = await db.query(
        'SELECT id, title, body, sort_order FROM chat_quick_replies ORDER BY sort_order ASC, id ASC');
      if (!rows.length) {
        for (let i = 0; i < chatConfig.DEFAULT_CANNED.length; i++) {
          const c = chatConfig.DEFAULT_CANNED[i];
          await db.query('INSERT INTO chat_quick_replies (title, body, sort_order) VALUES (?, ?, ?)',
            [c.title, c.body, i]);
        }
        [rows] = await db.query(
          'SELECT id, title, body, sort_order FROM chat_quick_replies ORDER BY sort_order ASC, id ASC');
      }
      return rows;
    } catch (e) {
      return chatConfig.DEFAULT_CANNED.map((c, i) => ({ id: null, title: c.title, body: c.body, sort_order: i }));
    }
  }
  async function presenceState() {
    const cfg = await getConfig();
    const withinHours = chatConfig.isWithinHours(cfg);
    const recentConsole = Math.max(lastAdminSeenAt, Number(cfg.lastAdminSeenAt) || 0);
    const consoleActive = recentConsole > 0 && Date.now() - recentConsole <= PRESENCE_WINDOW_MS;
    const online = cfg.presenceOverride !== 'away' && (withinHours || consoleActive);
    return { online, withinHours, consoleActive, cfg };
  }
  function publicConfig(cfg, presence) {
    return {
      shopName: cfg.shopName,
      greeting: chatConfig.substituteVariables(cfg.greeting, cfg, {}),
      awayMessage: cfg.awayMessage,
      expectedReply: cfg.expectedReply,
      quickChips: (cfg.quickChips || []).map((c) => chatConfig.substituteVariables(c, cfg, {})),
      widgetLanguage: cfg.widgetLanguage,
      online: presence.online,
      withinHours: presence.withinHours,
    };
  }
  async function saveProfile(conversation, body) {
    const name = chatConfig.cleanName(body && (body.customer_name || body.name));
    const phone = chatConfig.cleanPhone(body && body.phone);
    const email = chatConfig.cleanEmail(body && body.email);
    if (!name && !phone && !email) return conversation;
    try {
      await db.query(
        'UPDATE chat_conversations SET customer_name = COALESCE(?, customer_name), customer_phone = COALESCE(?, customer_phone), customer_email = COALESCE(?, customer_email) WHERE id = ?',
        [name, phone, email, conversation.id]);
      if (name) conversation.customer_name = name;
      if (phone) conversation.customer_phone = phone;
      if (email) conversation.customer_email = email;
    } catch (e) { /* columns not migrated yet */ }
    return conversation;
  }

  // Customer send rate limit (in-memory, per identifier).
  const sendCounts = new Map(); // identifier -> { count, resetAt }
  const ipSendCounts = new Map(); // ip hash -> { count, resetAt }
  function ipSendAllowed(ipHash) {
    const now = Date.now();
    const entry = ipSendCounts.get(ipHash);
    if (!entry || now >= entry.resetAt) {
      ipSendCounts.set(ipHash, { count: 1, resetAt: now + 60 * 1000 });
      return true;
    }
    if (entry.count >= CUSTOMER_SEND_LIMIT * 3) return false;
    entry.count += 1;
    return true;
  }
  function sendAllowed(identifier) {
    const now = Date.now();
    const entry = sendCounts.get(identifier);
    if (!entry || now >= entry.resetAt) {
      sendCounts.set(identifier, { count: 1, resetAt: now + 60 * 1000 });
      return true;
    }
    if (entry.count >= CUSTOMER_SEND_LIMIT) return false;
    entry.count += 1;
    return true;
  }

  // Admin login rate limit (in-memory, per IP): 5 wrong passwords in
  // 5 minutes locks the login out for the rest of the window — the
  // correct password is refused while locked, like the shop's admin
  // lockout.
  const loginAttempts = new Map(); // ip -> { count, firstAt }
  function loginLocked(ip) {
    const a = loginAttempts.get(ip);
    if (!a) return false;
    if (Date.now() - a.firstAt > LOGIN_WINDOW_MS) { loginAttempts.delete(ip); return false; }
    return a.count >= LOGIN_MAX_ATTEMPTS;
  }
  // Seconds left in the lockout window (0 when not locked) — the
  // login page ticks this down live instead of showing a static
  // "try again in 5 minutes".
  function loginLockoutSecondsLeft(ip) {
    const a = loginAttempts.get(ip);
    if (!a) return 0;
    const left = LOGIN_WINDOW_MS - (Date.now() - a.firstAt);
    return left > 0 && a.count >= LOGIN_MAX_ATTEMPTS ? Math.ceil(left / 1000) : 0;
  }

  // Admin typing indicator (honest, polling-based): while the admin
  // types a reply in the thread view, the UI pings every ~2s; the
  // entry lives in memory and expires after TYPING_TTL_MS, so a
  // stale ping never leaves the widget showing "typing" forever.
  // opts.typingTtlMs exists only so tests can use a short TTL.
  const TYPING_TTL_MS = (options && options.typingTtlMs) || 8000;
  const typingByConversation = new Map(); // conversationId -> { at }
  function markAdminTyping(conversationId) {
    typingByConversation.set(String(conversationId), { at: Date.now() });
  }
  function isAdminTyping(conversationId) {
    const entry = typingByConversation.get(String(conversationId));
    if (!entry) return false;
    if (Date.now() - entry.at > TYPING_TTL_MS) {
      typingByConversation.delete(String(conversationId));
      return false;
    }
    return true;
  }

  // Presence: "is an admin around right now" — updated whenever a
  // signed-in admin loads any admin UI page. The widget shows
  // "Online" only while this is fresh (10 min); otherwise it says
  // honestly that the shop is away. Server-to-server secret-API calls
  // (the shop bell badge) do NOT count — only a real admin in the
  // console does.
  const PRESENCE_WINDOW_MS = 10 * 60 * 1000;
  let lastAdminSeenAt = 0;
  let lastPresenceWriteAt = 0;
  function isAdminOnline() {
    return lastAdminSeenAt > 0 && Date.now() - lastAdminSeenAt <= PRESENCE_WINDOW_MS;
  }
  function recordAdminSeen() {
    lastAdminSeenAt = Date.now();
    // Persist (throttled) so presence survives an app restart.
    if (Date.now() - lastPresenceWriteAt > 60 * 1000) {
      lastPresenceWriteAt = Date.now();
      updateConfig({ lastAdminSeenAt }).catch(() => { /* best effort */ });
    }
  }
  function recordFailedLogin(ip) {
    const a = loginAttempts.get(ip);
    if (!a || Date.now() - a.firstAt > LOGIN_WINDOW_MS) {
      loginAttempts.set(ip, { count: 1, firstAt: Date.now() });
    } else {
      a.count += 1;
    }
  }

  // CSRF: one token per session, checked on every admin-UI POST.
  function csrfToken(req) {
    if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(16).toString('hex');
    return req.session.csrfToken;
  }
  function requireCsrf(req, res, next) {
    if (req.body && req.session.csrfToken && req.body._csrf === req.session.csrfToken) return next();
    return res.status(403).send('Invalid form token. Please go back and try again.');
  }
  function requireAdminUi(req, res, next) {
    if (req.session && req.session.chatAdmin) {
      recordAdminSeen();
      return next();
    }
    return res.redirect('/admin/login');
  }
  function requireServiceSecret(req, res, next) {
    if (secretsMatch(req.headers['x-chat-service-secret'], opts.serviceSecret)) return next();
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // ---------- health ----------
  app.get('/health', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.redirect('/admin'));

  // ---------- customer JSON API ----------
  // Create (or fetch) a conversation. The widget sends the
  // goince_chat_id cookie value as `identifier`; when it is missing
  // or malformed the service issues one and the widget stores it.
  app.post('/api/conversations', async (req, res) => {
    try {
      const identifier = validIdentifier(req.body && req.body.identifier)
        ? req.body.identifier.toLowerCase() : newIdentifier();
      let conversation = await getOrCreateConversation(identifier, chatConfig.cleanName(req.body && (req.body.customer_name || req.body.name)) || 'Guest');
      conversation = await saveProfile(conversation, req.body || {});
      try { await db.query('UPDATE chat_conversations SET ip_hash = ? WHERE id = ?', [chatConfig.hashIp(req.ip), conversation.id]); } catch (e) { /* ignore */ }
      // The widget reports the shop page the customer is on; store it
      // (best effort — the column may not exist yet on a DB the boot
      // migration has not reached, and the chat must still open).
      const page = cleanPage(req.body && req.body.page);
      if (page) {
        try { await db.query('UPDATE chat_conversations SET last_page = ? WHERE id = ?', [page, conversation.id]); } catch (e) { /* column missing — ignore */ }
      }
      const presence = await presenceState();
      res.json({
        conversation: { id: conversation.id, chat_identifier: conversation.chat_identifier, customer_name: conversation.customer_name, blocked: !!Number(conversation.blocked || 0) },
        identifier, config: publicConfig(presence.cfg, presence),
      });
    } catch (err) {
      console.error('Chat service: create conversation error:', err);
      res.status(500).json({ error: 'Could not open the chat. Please try again.' });
    }
  });

  // Presence: is an admin actually in the console right now? The
  // widget shows "Online" only while this is true — it never claims
  // an admin is around when nobody is signed in.
  app.get('/api/presence', async (req, res) => {
    const presence = await presenceState();
    res.json({ online: presence.online, withinHours: presence.withinHours, expectedReply: presence.cfg.expectedReply, awayMessage: presence.cfg.awayMessage });
  });

  // Public widget config: greeting, chips, language, presence —
  // everything owner-editable, no secret, no customer data.
  app.get('/api/config', async (req, res) => {
    const presence = await presenceState();
    res.json({ config: publicConfig(presence.cfg, presence) });
  });

  // Gentle name/phone/email capture (skippable in the widget).
  app.post('/api/conversations/:identifier/profile', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      let conversation = await getOrCreateConversation(identifier, 'Guest');
      conversation = await saveProfile(conversation, req.body || {});
      res.json({ ok: true, customer_name: conversation.customer_name || 'Guest' });
    } catch (err) {
      res.status(500).json({ error: 'Could not save. Please try again.' });
    }
  });

  // Customer read receipt: the console shows "Seen HH:MM".
  app.post('/api/conversations/:identifier/seen', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      try { await db.query('UPDATE chat_conversations SET customer_seen_at = NOW() WHERE chat_identifier = ?', [identifier]); } catch (e) { /* ignore */ }
      res.json({ ok: true });
    } catch (err) { res.json({ ok: true }); }
  });

  // Real admin typing indicator (polling): the widget polls this
  // alongside messages and shows its typing dots only while the
  // admin is actually typing in the thread view.
  app.get('/api/conversations/:identifier/typing', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      const [rows] = await db.query(
        'SELECT * FROM chat_conversations WHERE chat_identifier = ?', [identifier]);
      if (rows.length === 0) return res.json({ typing: false });
      res.json({ typing: isAdminTyping(rows[0].id) });
    } catch (err) {
      res.json({ typing: false });
    }
  });

  // Poll messages. An unknown identifier sees an empty list — never
  // another conversation's messages (the identifier IS the key).
  app.get('/api/conversations/:identifier/messages', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      const [rows] = await db.query(
        'SELECT * FROM chat_conversations WHERE chat_identifier = ?', [identifier]);
      if (rows.length === 0) return res.json({ messages: [] });
      let messages = (await getMessages(rows[0].id)).filter((m) => m.sender !== 'note');
      const sinceId = parseInt(req.query.since_id, 10);
      if (Number.isFinite(sinceId)) messages = messages.filter((m) => m.id > sinceId);
      res.json({
        messages: messages.map(publicMessage),
        adminSeenAt: rows[0].admin_seen_at || null,
        blocked: !!Number(rows[0].blocked || 0),
      });
    } catch (err) {
      console.error('Chat service: fetch messages error:', err);
      res.status(500).json({ messages: [] });
    }
  });

  // Customer sends a message.
  app.post('/api/conversations/:identifier/messages', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const check = validMessage(req.body && req.body.message);
      if (!check.ok) return res.status(400).json({ error: check.error });
      if (!sendAllowed(identifier)) return res.status(429).json({ error: 'Too many messages. Please wait a minute and try again.' });
      const ipHash = chatConfig.hashIp(req.ip);
      if (!ipSendAllowed(ipHash)) return res.status(429).json({ error: 'Too many messages. Please wait a minute and try again.' });
      let conversation = await getOrCreateConversation(identifier, 'Guest');
      conversation = await saveProfile(conversation, req.body || {});
      // Blocked visitor (by identifier or by IP hash): plain notice,
      // nothing stored.
      let blocked = !!Number(conversation.blocked || 0);
      if (!blocked) {
        try {
          const [hit] = await db.query(
            'SELECT id FROM chat_conversations WHERE ip_hash = ? AND blocked = 1 LIMIT 1', [ipHash]);
          blocked = hit.length > 0;
        } catch (e) { /* column missing — identifier block still applies */ }
      }
      if (blocked) return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      const cfg = await getConfig();
      if (cfg.linkFilter && chatConfig.containsLink(check.text)) {
        return res.status(400).json({ error: 'Links are not allowed in chat messages. Please remove the link and try again.' });
      }
      try { await db.query('UPDATE chat_conversations SET ip_hash = ? WHERE id = ?', [ipHash, conversation.id]); } catch (e) { /* ignore */ }
      const [result] = await db.query(
        'INSERT INTO chat_messages (conversation_id, sender, message) VALUES (?, ?, ?)',
        [conversation.id, 'customer', check.text]);
      try {
        await db.query(
          'UPDATE chat_conversations SET last_message_at = NOW(), unread_admin = unread_admin + 1 WHERE id = ?',
          [conversation.id]);
      } catch (e) {
        await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [conversation.id]);
      }
      // A customer writing back reopens a resolved conversation
      // (Freshchat-style: resolved is a state, not a grave), and the
      // page they are on is recorded for the admin context panel.
      // Both are best-effort — the chat must not fail on an old DB.
      try { await db.query("UPDATE chat_conversations SET status = 'open' WHERE id = ? AND status = 'resolved'", [conversation.id]); } catch (e) { /* column missing — ignore */ }
      const page = cleanPage(req.body && req.body.page);
      if (page) {
        try { await db.query('UPDATE chat_conversations SET last_page = ? WHERE id = ?', [page, conversation.id]); } catch (e) { /* ignore */ }
      }
      const [[saved]] = await db.query(
        'SELECT id, sender, message, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
        [conversation.id]).catch(() => [[null]]);
      res.status(201).json({ message: saved ? publicMessage(saved) : { id: result.insertId, sender: 'customer', message: check.text } });
    } catch (err) {
      console.error('Chat service: send message error:', err);
      res.status(500).json({ error: 'The message could not be sent. Please try again.' });
    }
  });

  // ---------- admin JSON API (shared secret, server-to-server) ----------
  app.get('/api/admin/conversations', requireServiceSecret, async (req, res) => {
    try {
      const rows = await listConversations();
      res.json({ conversations: rows });
    } catch (err) {
      console.error('Chat service: admin list error:', err);
      res.status(500).json({ error: 'Could not load conversations.' });
    }
  });

  app.get('/api/admin/conversations/:id/messages', requireServiceSecret, async (req, res) => {
    try {
      const messages = (await getMessages(req.params.id)).filter((m) => m.sender !== 'note');
      res.json({ messages: messages.map(publicMessage) });
    } catch (err) {
      console.error('Chat service: admin messages error:', err);
      res.status(500).json({ error: 'Could not load messages.' });
    }
  });

  app.post('/api/admin/conversations/:id/reply', requireServiceSecret, async (req, res) => {
    try {
      const check = validMessage(req.body && req.body.message);
      if (!check.ok) return res.status(400).json({ error: check.error });
      const [convRows] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [req.params.id]);
      if (convRows.length === 0) return res.status(404).json({ error: 'Conversation not found' });
      await db.query(
        'INSERT INTO chat_messages (conversation_id, sender, message) VALUES (?, ?, ?)',
        [req.params.id, 'admin', check.text]);
      await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      console.error('Chat service: admin reply error:', err);
      res.status(500).json({ error: 'The reply could not be sent. Please try again.' });
    }
  });

  app.post('/api/admin/conversations/:id/read', requireServiceSecret, async (req, res) => {
    try {
      await db.query('UPDATE chat_conversations SET unread_admin = 0 WHERE id = ?', [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      console.error('Chat service: mark-read error:', err);
      res.status(500).json({ error: 'Could not mark as read.' });
    }
  });

  // Lightweight unread total for the shop admin's bell badge.
  app.get('/api/admin/unread-count', requireServiceSecret, async (req, res) => {
    try {
      const [[row]] = await db.query('SELECT COALESCE(SUM(unread_admin), 0) AS c FROM chat_conversations');
      res.json({ unread: Number((row && row.c) || 0) });
    } catch (err) {
      console.error('Chat service: unread-count error:', err);
      res.status(500).json({ error: 'Could not load unread count.' });
    }
  });

  // Set / clear the separate chat login (feat/chat-login-admin-
  // control). The shop admin panel (Settings > Messages > Chat
  // Login) bcrypt-hashes the password the owner typed and pushes
  // { email, passwordHash } here server-to-server; { email: null }
  // removes it. Only the hash is stored (chat_admin_users, one row).
  // Same shared-secret guard as every admin API route; a body that is
  // not a valid email + bcrypt hash is refused 400 and stores
  // nothing, so a plain password can never land in the DB.
  app.post('/api/admin/chat-login', requireServiceSecret, async (req, res) => {
    try {
      const body = req.body || {};
      if (body.email === null) {
        await chatLogin.clearChatLogin(db);
        return res.json({ success: true, chatLoginEmail: null });
      }
      const email = String(body.email || '').trim().toLowerCase();
      if (!chatLogin.isValidEmail(email)) {
        return res.status(400).json({ error: 'A valid email address is needed.' });
      }
      if (!chatLogin.isBcryptHash(body.passwordHash)) {
        return res.status(400).json({ error: 'The password hash is not valid.' });
      }
      await chatLogin.setChatLogin(db, email, body.passwordHash);
      return res.json({ success: true, chatLoginEmail: email });
    } catch (err) {
      console.error('Chat service: set chat login error:', err);
      return res.status(500).json({ error: 'The chat login could not be saved. Please try again.' });
    }
  });

  // Shop-owned values pushed on Settings save: delivery charges +
  // shop name, so canned replies ({delivery_inside}) always show
  // the real current amounts. Secret-guarded like chat-login.
  app.post('/api/admin/shop-config', requireServiceSecret, async (req, res) => {
    try {
      const body = req.body || {};
      const patch = {};
      if (body.deliveryInside !== undefined) patch.deliveryInside = body.deliveryInside;
      if (body.deliveryOutside !== undefined) patch.deliveryOutside = body.deliveryOutside;
      if (body.shopName !== undefined) patch.shopName = body.shopName;
      const cfg = await updateConfig(patch);
      res.json({ success: true, deliveryInside: cfg.deliveryInside, deliveryOutside: cfg.deliveryOutside, shopName: cfg.shopName });
    } catch (err) {
      console.error('Chat service: shop-config error:', err);
      res.status(500).json({ error: 'Could not save shop config.' });
    }
  });

  // ---------- admin UI (shop admin login, session on chat.goince.com) ----------
  // The login verifies the submitted email + password against the SHOP
  // DB's admins table (see POST /admin/login below) — the admin uses
  // the shop password they already know. Only a shop admin whose
  // effective permissions include 'chats.manage' gets a session here.
  app.get('/admin/login', (req, res) => {
    if (req.session && req.session.chatAdmin) return res.redirect('/admin');
    res.render('login', { error: null, lockoutSeconds: loginLockoutSecondsLeft(req.ip || 'unknown'), csrfToken: csrfToken(req) });
  });

  app.post('/admin/login', requireCsrf, async (req, res) => {
    try {
      const ip = req.ip || 'unknown';
      if (loginLocked(ip)) {
        return res.status(429).render('login', {
          error: 'Too many wrong passwords — please wait and try again.',
          lockoutSeconds: loginLockoutSecondsLeft(ip),
          csrfToken: csrfToken(req),
        });
      }
      const email = String(req.body.email || '').trim().toLowerCase();
      const password = String(req.body.password || '');
      // Two sign-in paths, either one succeeding logs in:
      //   1. The EXISTING shop admin email + password, chats.manage-
      //      gated (verifyShopAdminLogin, reads the shop DB).
      //   2. The separate chat login the owner set from the shop
      //      admin panel (verifyLocalChatLogin, reads only this
      //      service's DB — so it still works when the shop DB is
      //      unreachable from here).
      // Both fail closed on every problem — unknown email, wrong
      // password, no chats.manage permission, DB unreachable, no
      // chat login set — and the SAME generic error covers all of
      // them, so the response never reveals which check failed. The
      // per-IP lockout counts a failure of BOTH paths as one failed
      // attempt, exactly as before.
      let result = await verifyShopAdminLogin(shopDb, email, password);
      if (!result.ok) {
        result = await chatLogin.verifyLocalChatLogin(db, email, password);
      }
      if (!result.ok) {
        recordFailedLogin(ip);
        return res.render('login', { error: 'Email or password is incorrect.', lockoutSeconds: loginLockoutSecondsLeft(ip), csrfToken: csrfToken(req) });
      }
      loginAttempts.delete(ip);
      req.session.chatAdmin = true;
      req.session.chatAdminEmail = result.email;
      req.session.chatAdminRole = result.roleName || null;
      return res.redirect('/admin');
    } catch (err) {
      console.error('Chat service: login error:', err);
      return res.status(500).render('login', { error: 'Could not sign in. Please try again.', csrfToken: csrfToken(req) });
    }
  });

  app.get('/admin/logout', (req, res) => {
    req.session.destroy(() => res.redirect('/admin/login'));
  });

  app.get('/admin', requireAdminUi, async (req, res) => {
    try {
      const all = await listConversations();
      const filter = {
        status: ['open', 'resolved', 'all'].includes(req.query.status) ? req.query.status : 'open',
        unreadOnly: req.query.unread === '1',
        q: String(req.query.q || ''),
      };
      // Default view is Open conversations (resolved ones stay out of
      // the way until the admin asks for them); the counts are always
      // over the whole inbox so the header stays honest.
      const filtered = await listConversations(filter);
      const pageSize = 20;
      const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
      const page = Math.min(pageCount, Math.max(1, parseInt(req.query.page, 10) || 1));
      const conversations = filtered.slice((page - 1) * pageSize, page * pageSize);
      const openCount = all.filter((c) => (c.status || 'open') === 'open').length;
      const unreadCount = all.reduce((n, c) => n + Number(c.unread_admin || 0), 0);
      const presence = await presenceState();
      res.render('conversations', {
        conversations, filter, openCount, unreadCount, totalCount: all.length,
        page, pageCount, filteredCount: filtered.length,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        adminEmail: req.session.chatAdminEmail || '', csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: admin list page error:', err);
      res.status(500).send('Could not load conversations. Please try again.');
    }
  });

  // JSON list for the list page's 10s auto-refresh. The refresh now
  // returns the FULL filtered list (not just updates to rows already
  // on screen) — before this fix a brand-new conversation never
  // appeared until the admin reloaded the page by hand.
  app.get('/admin/conversations.json', requireAdminUi, async (req, res) => {
    try {
      const filter = {
        status: ['open', 'resolved', 'all'].includes(req.query.status) ? req.query.status : 'open',
        unreadOnly: req.query.unread === '1',
        q: String(req.query.q || ''),
      };
      const all = await listConversations();
      const filtered = await listConversations(filter);
      const pageSize = 20;
      const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
      const page = Math.min(pageCount, Math.max(1, parseInt(req.query.page, 10) || 1));
      const conversations = filtered.slice((page - 1) * pageSize, page * pageSize);
      res.json({
        conversations, page, pageCount, filteredCount: filtered.length,
        openCount: all.filter((c) => (c.status || 'open') === 'open').length,
        unreadCount: all.reduce((n, c) => n + Number(c.unread_admin || 0), 0),
        totalCount: all.length,
      });
    } catch (err) {
      res.status(500).json({ conversations: [] });
    }
  });

  app.get('/admin/conversations/:id', requireAdminUi, async (req, res) => {
    try {
      const [[conversation]] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [req.params.id]);
      if (!conversation) return res.redirect('/admin');
      try { await db.query('UPDATE chat_conversations SET unread_admin = 0 WHERE id = ?', [req.params.id]); } catch (e) { /* ignore */ }
      try { await db.query('UPDATE chat_conversations SET admin_seen_at = NOW() WHERE id = ?', [req.params.id]); } catch (e) { /* ignore */ }
      const messages = await getMessages(req.params.id);
      // The thread view is the full console: the conversation list
      // stays on the left so the admin never leaves the page to
      // switch chats, and the right panel shows the customer context.
      const conversations = await listConversations({ status: 'open' });
      const openCount = conversations.length;
      const cfg = await getConfig();
      const canned = (await listCanned()).map((c) => ({
        id: c.id, title: c.title,
        body: chatConfig.substituteVariables(c.body, cfg, { name: conversation.customer_name }),
      }));
      const presence = await presenceState();
      res.render('conversation', {
        conversation, messages, conversations, openCount, canned,
        tags: chatConfig.cleanTags(conversation.tags || ''),
        notes: messages.filter((m) => m.sender === 'note'),
        presenceOnline: presence.online, presenceOverride: cfg.presenceOverride,
        messageCount: messages.filter((m) => m.sender !== 'note').length,
        adminEmail: req.session.chatAdminEmail || '', csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: admin conversation page error:', err);
      res.status(500).send('Could not load this conversation. Please try again.');
    }
  });

  // JSON messages for the reply view's 10s auto-refresh. The status
  // rides along so the thread can show "Reopened" when a customer
  // writes back into a resolved conversation.
  app.get('/admin/conversations/:id/messages', requireAdminUi, async (req, res) => {
    try {
      const [[conversation]] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [req.params.id]);
      const messages = await getMessages(req.params.id);
      try { await db.query('UPDATE chat_conversations SET admin_seen_at = NOW(), unread_admin = 0 WHERE id = ?', [req.params.id]); } catch (e) { /* ignore */ }
      res.json({
        messages: messages.map(publicMessage),
        status: (conversation && conversation.status) || 'open',
        customerSeenAt: (conversation && conversation.customer_seen_at) || null,
        blocked: !!(conversation && Number(conversation.blocked || 0)),
      });
    } catch (err) {
      res.status(500).json({ messages: [] });
    }
  });

  // Open / Resolve a conversation. Resolving only hides it from the
  // default Open list — the customer writing back, or the admin
  // replying, reopens it automatically.
  app.post('/admin/conversations/:id/status', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const status = req.body && req.body.status === 'resolved' ? 'resolved' : 'open';
      try { await db.query('UPDATE chat_conversations SET status = ? WHERE id = ?', [status, req.params.id]); } catch (e) { /* column missing — ignore */ }
      res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: admin status error:', err);
      res.redirect('/admin/conversations/' + req.params.id);
    }
  });

  // The thread view pings this while the admin types, so the widget
  // can show a real "agent is typing" indicator.
  app.post('/admin/conversations/:id/typing', requireAdminUi, requireCsrf, async (req, res) => {
    markAdminTyping(req.params.id);
    res.json({ ok: true });
  });

  app.post('/admin/conversations/:id/reply', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const check = validMessage(req.body && req.body.message);
      const isNote = !!(req.body && (req.body.note === '1' || req.body.note === true));
      if (check.ok) {
        await db.query(
          'INSERT INTO chat_messages (conversation_id, sender, message) VALUES (?, ?, ?)',
          [req.params.id, isNote ? 'note' : 'admin', check.text]);
        if (!isNote) {
          await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [req.params.id]);
          // Replying reopens a resolved conversation (best effort).
          try { await db.query("UPDATE chat_conversations SET status = 'open' WHERE id = ? AND status = 'resolved'", [req.params.id]); } catch (e) { /* ignore */ }
        }
      }
      // The thread's JS sends this as fetch and reads the JSON; a
      // plain form post (no JS) still gets the redirect, as before.
      if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
        return res.json({ ok: !!check.ok, error: check.ok ? null : check.error });
      }
      res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: admin UI reply error:', err);
      if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
        return res.status(500).json({ ok: false, error: 'The reply could not be sent. Please try again.' });
      }
      res.redirect('/admin/conversations/' + req.params.id);
    }
  });

  // Tags editor (context panel).
  app.post('/admin/conversations/:id/tags', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const tags = chatConfig.cleanTags(req.body && req.body.tags);
      await db.query('UPDATE chat_conversations SET tags = ? WHERE id = ?', [tags.join(', '), req.params.id]);
    } catch (err) { console.error('Chat service: tags error:', err); }
    res.redirect('/admin/conversations/' + req.params.id);
  });

  // Block / unblock a visitor (identifier + stored IP hash).
  app.post('/admin/conversations/:id/block', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const blocked = req.body && req.body.blocked === '0' ? 0 : 1;
      await db.query('UPDATE chat_conversations SET blocked = ? WHERE id = ?', [blocked, req.params.id]);
    } catch (err) { console.error('Chat service: block error:', err); }
    res.redirect('/admin/conversations/' + req.params.id);
  });

  // Delete a conversation and its messages (confirm in the UI).
  app.post('/admin/conversations/:id/delete', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      await db.query('DELETE FROM chat_messages WHERE conversation_id = ?', [req.params.id]);
      await db.query('DELETE FROM chat_conversations WHERE id = ?', [req.params.id]);
    } catch (err) { console.error('Chat service: delete error:', err); }
    res.redirect('/admin');
  });

  // Export transcript as a .txt download (internal notes labelled).
  app.get('/admin/conversations/:id/export', requireAdminUi, async (req, res) => {
    try {
      const [[conversation]] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [req.params.id]);
      if (!conversation) return res.redirect('/admin');
      const messages = await getMessages(req.params.id);
      const lines = [
        'Goince live chat transcript — conversation #' + conversation.id,
        'Customer: ' + (conversation.customer_name || 'Guest')
          + (conversation.customer_phone ? ' · ' + conversation.customer_phone : '')
          + (conversation.customer_email ? ' · ' + conversation.customer_email : ''),
        'Started: ' + (conversation.created_at ? new Date(conversation.created_at).toISOString() : ''),
        '',
      ];
      for (const m of messages) {
        const who = m.sender === 'admin' ? 'Goince' : m.sender === 'note' ? '[Internal note]' : (conversation.customer_name || 'Guest');
        lines.push('[' + (m.created_at ? new Date(m.created_at).toISOString() : '') + '] ' + who + ': ' + m.message);
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="chat-' + conversation.id + '.txt"');
      res.send(lines.join('\n') + '\n');
    } catch (err) {
      res.status(500).send('Could not export this conversation.');
    }
  });

  // Presence toggle in the top bar: Auto (hours/console) or Away.
  app.post('/admin/presence', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const cfg = await getConfig(true);
      await updateConfig({ presenceOverride: cfg.presenceOverride === 'away' ? 'auto' : 'away' });
    } catch (err) { console.error('Chat service: presence toggle error:', err); }
    const back = String(req.headers.referer || '/admin');
    res.redirect(back.startsWith('http') ? new URL(back).pathname + new URL(back).search : '/admin');
  });

  // ---------- console Settings page (all owner-editable config) ----------
  app.get('/admin/settings', requireAdminUi, async (req, res) => {
    try {
      const cfg = await getConfig(true);
      const canned = await listCanned();
      const presence = await presenceState();
      res.render('settings', {
        cfg, canned, days: chatConfig.DAYS, dayLabels: chatConfig.DAY_LABELS,
        saved: req.query.saved === '1',
        presenceOnline: presence.online, presenceOverride: cfg.presenceOverride,
        adminEmail: req.session.chatAdminEmail || '', csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: settings page error:', err);
      res.status(500).send('Could not load chat settings. Please try again.');
    }
  });

  app.post('/admin/settings', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const body = req.body || {};
      const hours = {};
      for (const d of chatConfig.DAYS) {
        hours[d] = {
          open: body['hours_' + d + '_open'],
          close: body['hours_' + d + '_close'],
          closed: body['hours_' + d + '_closed'] === '1',
        };
      }
      await updateConfig({
        greeting: body.greeting,
        awayMessage: body.away_message,
        expectedReply: body.expected_reply,
        quickChips: body.quick_chips,
        hours,
        widgetLanguage: body.widget_language,
        linkFilter: body.link_filter === '1',
        proactiveEnabled: body.proactive_enabled === '1',
        proactiveMessage: body.proactive_message,
        proactiveDelaySeconds: body.proactive_delay_seconds,
      });
      res.redirect('/admin/settings?saved=1');
    } catch (err) {
      console.error('Chat service: settings save error:', err);
      res.status(500).send('Could not save chat settings. Please try again.');
    }
  });

  // Canned replies CRUD.
  app.post('/admin/settings/canned', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const title = chatConfig.cleanText(req.body && req.body.title, 120);
      const bodyText = chatConfig.cleanText(req.body && req.body.body, 1000);
      const id = parseInt(req.body && req.body.id, 10);
      if (title && bodyText) {
        if (Number.isFinite(id) && id > 0) {
          await db.query('UPDATE chat_quick_replies SET title = ?, body = ? WHERE id = ?', [title, bodyText, id]);
        } else {
          const [[row]] = await db.query('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_quick_replies').catch(() => [[{ m: 0 }]]);
          await db.query('INSERT INTO chat_quick_replies (title, body, sort_order) VALUES (?, ?, ?)',
            [title, bodyText, Number(row.m) + 1]);
        }
      }
    } catch (err) { console.error('Chat service: canned save error:', err); }
    res.redirect('/admin/settings?saved=1');
  });
  app.post('/admin/settings/canned/:id/delete', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      await db.query('DELETE FROM chat_quick_replies WHERE id = ?', [req.params.id]);
    } catch (err) { console.error('Chat service: canned delete error:', err); }
    res.redirect('/admin/settings?saved=1');
  });

  // ---------- error handler ----------
  app.use((err, req, res, next) => {
    console.error('Chat service error:', err);
    if (String(req.path || '').startsWith('/api/')) {
      return res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
    return res.status(500).send('Something went wrong. Please try again.');
  });

  return app;
}

// ---------- startup ----------
// LiteSpeed's launcher (lsnode.js) loads this file with require() and
// binds the resulting server to its socket — it does NOT run the file
// as the main script, so `require.main === module` is false under the
// launcher. The old guard therefore meant the app never listened: the
// process exited cleanly with no error and every request 503'd (the
// "Cannot find module 'express'" crashes in stderr.log predate the
// NPM install finishing and are unrelated noise). The shop app
// listens unconditionally for the same reason (server.js line ~1294).
// Listen here too, except under NODE_ENV=test, where the suites
// require this file for createApp() and must not bind a port.
// getServer() exposes the bound server for the launcher-simulation
// test (scripts/test-chat-subdomain-service.js) — null under test.
let chatServer = null;
if (process.env.NODE_ENV !== 'test') {
  const db = require('./lib/db');
  const shopDb = require('./lib/shop-db');
  const app = createApp(db, { ...configFromEnv(), shopDb });
  const port = process.env.PORT ? Number(process.env.PORT) : 3001;
  // Guarded schema upgrades (status + last_page columns) run in the
  // background — deliberately NOT awaited before listen: LiteSpeed's
  // launcher requires this module and expects a listening server
  // right away (see scripts/chat-launcher-probe.js), and every route
  // that uses the new columns tolerates a DB that does not have them
  // yet. A failure is logged inside ensureChatSchema.
  ensureChatSchema(db).catch(() => { /* logged inside */ });
  chatServer = app.listen(port, '0.0.0.0', () => {
    console.log(`Goince chat service listening on port ${port}`);
  });
}

module.exports = { createApp, getServer: () => chatServer };
