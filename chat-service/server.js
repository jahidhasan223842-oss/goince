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
// alone. But the admin LOGIN verifies against the SHOP database's own
// admin accounts (chat-service/lib/shop-auth.js) — the admin signs in
// with the shop admin email + password they already know, and only
// when their effective shop permissions include 'chats.manage'
// (Owner always has every permission, as in the shop). There is no
// second chat password and no env hash to generate. The shop DB is
// read-only for this service (SELECT on admins + roles only), through
// the SHOP_DB_* env vars (chat-service/lib/shop-db.js).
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
  async function listConversations() {
    const [rows] = await db.query(
      `SELECT chat_conversations.*,
         (SELECT message FROM chat_messages WHERE conversation_id = chat_conversations.id ORDER BY created_at DESC, id DESC LIMIT 1) AS last_message
       FROM chat_conversations
       ORDER BY last_message_at DESC`);
    return rows;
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

  // Customer send rate limit (in-memory, per identifier).
  const sendCounts = new Map(); // identifier -> { count, resetAt }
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
    if (req.session && req.session.chatAdmin) return next();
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
      const conversation = await getOrCreateConversation(identifier, req.body && req.body.customer_name);
      res.json({ conversation: { id: conversation.id, chat_identifier: conversation.chat_identifier, customer_name: conversation.customer_name }, identifier });
    } catch (err) {
      console.error('Chat service: create conversation error:', err);
      res.status(500).json({ error: 'Could not open the chat. Please try again.' });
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
      let messages = await getMessages(rows[0].id);
      const sinceId = parseInt(req.query.since_id, 10);
      if (Number.isFinite(sinceId)) messages = messages.filter((m) => m.id > sinceId);
      res.json({ messages: messages.map(publicMessage) });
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
      const conversation = await getOrCreateConversation(identifier, 'Guest');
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
      const messages = await getMessages(req.params.id);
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

  // ---------- admin UI (shop admin login, session on chat.goince.com) ----------
  // The login verifies the submitted email + password against the SHOP
  // DB's admins table (see POST /admin/login below) — the admin uses
  // the shop password they already know. Only a shop admin whose
  // effective permissions include 'chats.manage' gets a session here.
  app.get('/admin/login', (req, res) => {
    if (req.session && req.session.chatAdmin) return res.redirect('/admin');
    res.render('login', { error: null, csrfToken: csrfToken(req) });
  });

  app.post('/admin/login', requireCsrf, async (req, res) => {
    try {
      const ip = req.ip || 'unknown';
      if (loginLocked(ip)) {
        return res.status(429).render('login', {
          error: 'Too many wrong passwords — please wait 5 minutes and try again.',
          csrfToken: csrfToken(req),
        });
      }
      const email = String(req.body.email || '').trim().toLowerCase();
      const password = String(req.body.password || '');
      // The admin signs in with their EXISTING shop admin password.
      // verifyShopAdminLogin fails closed on every problem — unknown
      // email, wrong password, no chats.manage permission, shop DB
      // unreachable — and the caller shows the SAME generic error for
      // all of them, so the response never reveals which check failed.
      const result = await verifyShopAdminLogin(shopDb, email, password);
      if (!result.ok) {
        recordFailedLogin(ip);
        return res.render('login', { error: 'Email or password is incorrect.', csrfToken: csrfToken(req) });
      }
      loginAttempts.delete(ip);
      req.session.chatAdmin = true;
      req.session.chatAdminEmail = result.email;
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
      const conversations = await listConversations();
      res.render('conversations', { conversations, csrfToken: csrfToken(req) });
    } catch (err) {
      console.error('Chat service: admin list page error:', err);
      res.status(500).send('Could not load conversations. Please try again.');
    }
  });

  // JSON list for the list page's 10s auto-refresh.
  app.get('/admin/conversations.json', requireAdminUi, async (req, res) => {
    try {
      const conversations = await listConversations();
      res.json({ conversations });
    } catch (err) {
      res.status(500).json({ conversations: [] });
    }
  });

  app.get('/admin/conversations/:id', requireAdminUi, async (req, res) => {
    try {
      const [[conversation]] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [req.params.id]);
      if (!conversation) return res.redirect('/admin');
      try { await db.query('UPDATE chat_conversations SET unread_admin = 0 WHERE id = ?', [req.params.id]); } catch (e) { /* ignore */ }
      const messages = await getMessages(req.params.id);
      res.render('conversation', { conversation, messages, csrfToken: csrfToken(req) });
    } catch (err) {
      console.error('Chat service: admin conversation page error:', err);
      res.status(500).send('Could not load this conversation. Please try again.');
    }
  });

  // JSON messages for the reply view's 10s auto-refresh.
  app.get('/admin/conversations/:id/messages', requireAdminUi, async (req, res) => {
    try {
      const messages = await getMessages(req.params.id);
      res.json({ messages: messages.map(publicMessage) });
    } catch (err) {
      res.status(500).json({ messages: [] });
    }
  });

  app.post('/admin/conversations/:id/reply', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const check = validMessage(req.body && req.body.message);
      if (check.ok) {
        await db.query(
          'INSERT INTO chat_messages (conversation_id, sender, message) VALUES (?, ?, ?)',
          [req.params.id, 'admin', check.text]);
        await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [req.params.id]);
      }
      res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: admin UI reply error:', err);
      res.redirect('/admin/conversations/' + req.params.id);
    }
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
  chatServer = app.listen(port, '0.0.0.0', () => {
    console.log(`Goince chat service listening on port ${port}`);
  });
}

module.exports = { createApp, getServer: () => chatServer };
