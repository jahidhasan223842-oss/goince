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

// fix/process-cause + fix/process-fix3: cap the libuv thread
// pool at 1 (default 4; PR #232 set 2) — threads count toward
// the host's cPanel process limit and multiply by the worker
// count. bcrypt here is bcryptjs (pure JS, no pool), so 1 is
// enough for fs/dns at this traffic. Set before anything uses
// the pool; a host-set value always wins (.env loads too late).
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '1';

const crypto = require('crypto');
const fs = require('fs');
const express = require('express');
const session = require('express-session');
const path = require('path');
const { verifyShopAdminLogin } = require('./lib/shop-auth');
const chatLogin = require('./lib/chat-login');
const chatAgents = require('./lib/chat-agents');
const chatSounds = require('./lib/chat-sounds');
const { ensureChatSchema } = require('./lib/schema');
const chatConfig = require('./lib/chat-config');
const phase2 = require('./lib/chat-phase2');
const consoleUi = require('./lib/chat-console-ui');
const chatRetention = require('./lib/chat-retention');
const chatTwoFactor = require('./lib/chat-two-factor');
const chatQr = require('./lib/chat-qr');
const chatBranding = require('./lib/chat-branding');
const autoReply = require('./lib/chat-auto-reply');
const chatTurn = require('./lib/chat-turn');
const chatCalls = require('./lib/chat-calls');
const chatRemoved = require('./lib/chat-removed');
const tawk = require('./lib/chat-tawk');
const processControl = require('./lib/process-control');
const improvements = require('./lib/chat-improvements');
const bcrypt = require('bcryptjs');
const { MysqlSessionStore } = require('./lib/session-store');

// CORS allowlist (fix/chat-www-cors): the shop answers on BOTH the
// apex and www (www does not redirect to the apex), so the widget's
// origin is https://www.goince.com for every visitor who arrives
// there. www was missing here, so every widget API call from www
// was CORS-blocked and customers could open the panel but never
// send. expert.goince.com is the console's own origin; the old
// chat.goince.com stays allowed for any legacy link/embed.
const DEFAULT_ALLOWED_ORIGINS = [
  'https://goince.com',
  'https://www.goince.com',
  'https://expert.goince.com',
  'https://chat.goince.com',
];
// CHAT_ALLOWED_ORIGINS (comma-separated) may only ADD origins on top
// of the defaults — an env value can never remove www/apex again.
function allowedOriginsFromEnv() {
  const extra = String(process.env.CHAT_ALLOWED_ORIGINS || '')
    .split(',').map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => /^https?:\/\/[^/\s]+$/.test(o));
  return [...new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra])];
}
const MAX_MESSAGE_LENGTH = 2000;
const CUSTOMER_SEND_LIMIT = 20; // messages per identifier per minute
// Per-IP send cap: deliberately generous — BD mobile carriers and
// offices put many real customers behind one NAT IP, and the
// per-identifier cap above is the real anti-spam line.
const IP_SEND_LIMIT = 180; // messages per IP per minute
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

function configFromEnv() {
  return {
    serviceSecret: process.env.CHAT_SERVICE_SECRET || '',
    sessionSecret: process.env.CHAT_SESSION_SECRET || '',
    allowedOrigins: allowedOriginsFromEnv(),
    // Phase 2: the shop's HTTPS base for the order-status webhook
    // (chat -> shop, shared secret). Never a shop-DB connection —
    // delta -> shop MySQL is firewall-blocked.
    shopApiUrl: String(process.env.CHAT_SHOP_API_URL || 'https://goince.com').replace(/\/+$/, ''),
    // Phase 3: this console's own public base, for the "open the
    // conversation" link in away-alert emails.
    consoleUrl: String(process.env.CHAT_CONSOLE_URL || 'https://expert.goince.com').replace(/\/+$/, ''),
    // Uploads live BESIDE the app folder by default
    // (public_html/chat-uploads on delta) so the deploy copy-over of
    // chat-service/ can never wipe customer photos. Override with
    // CHAT_UPLOAD_DIR when the host layout differs.
    uploadDir: process.env.CHAT_UPLOAD_DIR || path.join(__dirname, '..', 'chat-uploads'),
  };
}

// Partial-navigation fragment (fix/chat-partial-nav-blur): the
// console's no-reload inbox swap used to download the WHOLE page
// (head.ejs alone is ~220KB of inline CSS) and throw everything
// except #chat-main away — on shared hosting that made an
// Active/History tab click feel frozen behind the loading dim.
// When the client sends X-Chat-Partial: 1, answer with only the
// #chat-main inner HTML wrapped in a marker div carrying the page
// title + breadcrumb, so the swap parses a few KB instead. Any
// extraction doubt falls back to the full page (the client accepts
// both), and Vary/no-store stop a cache serving one form for the
// other.
function chatPartialFragment(html) {
  const src = String(html || '');
  const mainAt = src.indexOf('id="chat-main"');
  if (mainAt < 0) return null;
  const openEnd = src.indexOf('>', mainAt);
  const closeAt = src.lastIndexOf('</main>');
  if (openEnd < 0 || closeAt <= openEnd) return null;
  const title = (src.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  const crumb = (src.match(/admin-breadcrumb[\s\S]*?aria-current="page"[^>]*>([^<]*)</) || [])[1] || '';
  const attr = (v) => String(v).replace(/"/g, '&quot;');
  return '<div data-chat-partial="1" data-title="' + attr(title)
    + '" data-crumb="' + attr(crumb) + '">'
    + src.slice(openEnd + 1, closeAt) + '</div>';
}
function renderChatPage(req, res, view, locals) {
  res.vary('X-Chat-Partial');
  res.set('Cache-Control', 'private, no-store');
  if (req.headers['x-chat-partial'] !== '1') return res.render(view, locals);
  return res.render(view, locals, (err, html) => {
    if (err) {
      console.error('Chat service: partial render error:', err);
      return res.status(500).send('Could not load this page. Please try again.');
    }
    const fragment = chatPartialFragment(html);
    res.type('html');
    return res.send(fragment || html);
  });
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
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.set('views', path.join(__dirname, 'views'));
  app.set('view engine', 'ejs');
  // Resource fix: cache compiled EJS (incl. the 220 KB console
  // head partial) even when the host does not flag the app
  // production — templates only change on deploy + restart.
  if (process.env.NODE_ENV !== 'development') app.set('view cache', true);

  // ---------- CORS: apex + www + expert (+ legacy chat), exactly ----------
  // A foreign origin gets NO Access-Control-Allow-Origin header, so
  // the browser refuses the response. No credentials mode is needed:
  // the widget sends its chat identifier in the request body/header,
  // not in a cross-site cookie. This middleware runs before every
  // route, so preflight (the widget's JSON POSTs: send, profile,
  // seen, CSAT, order-status) and simple requests (presence, config,
  // poll, typing, multipart upload) are all covered the same way.
  // Note the www failure shape: even the simple GETs were unreadable
  // without ACAO — the presence line customers saw was the widget's
  // static default text, not a loaded answer.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) res.setHeader('Vary', 'Origin');
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, X-Chat-Service-Secret');
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // Baseline security headers (audit): the console must never be
  // framed (clickjacking the Join/Close buttons), and no response
  // may be MIME-sniffed into something else.
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    // HSTS only once the request actually arrived over HTTPS
    // (directly or via the host proxy), so local/http testing and
    // any plain-http preview are never pinned to a broken scheme.
    if (req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    // Console + admin API responses carry customer data: never let
    // a browser/shared cache keep them (back button after logout on
    // a shared computer must not resurrect the inbox). Static PWA
    // icons and uploaded media set their own cache headers later.
    if (req.path === '/admin' || req.path.startsWith('/admin/')
      || req.path.startsWith('/api/admin/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    // CSP (fix/chat-call-audit): the console had none. Inline
    // script/style stay allowed (EJS views use them everywhere);
    // media-src blob: + connect-src 'self' are what the WebRTC
    // call bar needs (remote stream + signaling polls), img-src
    // https: covers shop-hosted customer photos. Framing and
    // off-site form posts are blocked.
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "script-src-attr 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "media-src 'self' blob: https:",
      "connect-src 'self' https://goince.com https://www.goince.com",
      "frame-ancestors 'none'",
      // Owner-configured custom URL tabs embed an https page in
      // the thread panel; without frame-src the default-src 'self'
      // silently blocked every external tab.
      "frame-src 'self' https:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '));
    // Camera/mic/screen-share for the call bar, this origin only.
    res.setHeader('Permissions-Policy',
      'camera=(self), microphone=(self), display-capture=(self), geolocation=()');
    next();
  });
  // Customer attachment JSON endpoint (attach-json): the widget sends
  // files base64-in-JSON because cross-origin multipart POSTs to this
  // host never reach the app (LiteSpeed lsnode dispatch mangles them;
  // text/JSON sends work). It needs a far larger body limit than the
  // global 64kb — base64 inflates ~37% with JSON overhead, and the
  // largest cap (video, owner-set up to 200 MB) is ~267 MB of
  // base64 — so this one path gets its own 280 MB parser BEFORE the
  // global one. Per-kind size caps (photo 25 / video 200 / voice
  // 50 / PDF-file 100 MB at most) are still enforced exactly after
  // decoding/sniffing in the route, with the exact limit in the
  // error. NOTE: a near-200 MB upload is buffered in memory here;
  // shared-hosting request timeouts may still cut very large
  // uploads on slow connections (see chat-service/README.md).
  const attachJsonParser = express.json({ limit: '280mb' });
  app.use((req, res, next) => {
    if (req.method === 'POST'
      && /^\/api\/conversations\/[^/]+\/attach-json$/.test(req.path)) {
      return attachJsonParser(req, res, (err) => {
        if (err) {
          if (err.type === 'entity.too.large') {
            return res.status(413).json({
              error: 'That file is too large. Maximum size is 25 MB for photos, '
                + '200 MB for video, 50 MB for voice notes and 100 MB for PDF files.',
            });
          }
          return res.status(400).json({
            error: 'That file could not be read. Please try again.',
          });
        }
        return next();
      });
    }
    return next();
  });
  // Call signaling (fix/chat-call-audit): an SDP offer/answer JSON
  // body can pass the global 64kb limit on video+screen-share
  // calls; these two paths get 256kb. Payload shape/size is still
  // validated exactly in handleCallSignal.
  const callSignalParser = express.json({ limit: '256kb' });
  app.use((req, res, next) => {
    if (req.method === 'POST'
      && (/^\/api\/conversations\/[^/]+\/call\/(start|signal)$/.test(req.path)
        || /^\/admin\/conversations\/\d+\/call\/(start|signal)$/.test(req.path)
        || /^\/api\/call-rooms\/[A-Za-z0-9_-]+\/signal$/.test(req.path))) {
      return callSignalParser(req, res, (err) => {
        if (err) return res.status(400).json({ ok: false, error: 'Invalid call data.' });
        return next();
      });
    }
    return next();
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
    // Rolling expiry (audit): an agent actively working a long
    // shift was signed out 12h after LOGIN even mid-chat; activity
    // now extends the session, inactivity still ends it.
    rolling: true,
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
  // ---- close-from-both-sides + remembered visitor profile ----
  // A visitor (the goince_chat_id cookie value) can have MANY
  // conversations over time, linked by visitor_key; each row keeps
  // its own unique chat_identifier (the first conversation reuses
  // the visitor identifier, later ones get a fresh one, so the
  // UNIQUE index never has to be dropped). The visitor's CURRENT
  // conversation is their newest row. Legacy rows have no
  // visitor_key yet — they match on chat_identifier, which WAS the
  // visitor identifier before this feature.
  //
  // Closed from both sides: status 'closed' (legacy 'resolved'
  // rows count as closed everywhere), closed_by 'customer' |
  // 'agent'. A customer message or agent reply never reopens a
  // closed chat by itself; the customer starts a NEW conversation,
  // or an agent explicitly reopens the closed chat from History
  // (owner ask, 2026-12-14 — see reopenConversation).
  function isClosedStatus(status) {
    return status === 'closed' || status === 'resolved';
  }
  function isClosedConversation(conversation) {
    return !!conversation && isClosedStatus(conversation.status || 'open');
  }
  function publicStatus(conversation) {
    return isClosedConversation(conversation) ? 'closed' : 'open';
  }
  function visitorKeyOf(conversation) {
    if (!conversation) return null;
    return conversation.visitor_key || conversation.chat_identifier || null;
  }
  async function findVisitorConversations(identifier) {
    try {
      const [rows] = await db.query(
        'SELECT * FROM chat_conversations WHERE chat_identifier = ? OR visitor_key = ? ORDER BY id DESC',
        [identifier, identifier]);
      return [...(rows || [])].sort((a, b) => Number(b.id) - Number(a.id));
    } catch (e) {
      // DB the boot migration has not reached yet (no visitor_key).
      const [rows] = await db.query(
        'SELECT * FROM chat_conversations WHERE chat_identifier = ?', [identifier]);
      return rows || [];
    }
  }
  async function findCurrentConversation(identifier) {
    const rows = await findVisitorConversations(identifier);
    return rows.length ? rows[0] : null;
  }
  // Remembered visitor profile (name / phone / email), keyed to the
  // visitor cookie only — no new tracking. Stored in
  // chat_visitor_profiles; when that table/row is missing (DB not
  // migrated yet, or a customer from before this feature) the
  // profile is derived from their past conversations, so details
  // given once are never asked for again either way.
  // profile_asked records that the gentle ask already happened
  // (saved OR skipped): the widget asks at most once per visitor,
  // ever, unless the customer opens Edit themselves.
  async function loadVisitorProfile(identifier, conversations) {
    let profile = { name: null, phone: null, email: null, asked: false };
    try {
      const [rows] = await db.query(
        'SELECT * FROM chat_visitor_profiles WHERE visitor_key = ?', [identifier]);
      if (rows && rows.length) {
        const r = rows[0];
        profile = {
          name: chatConfig.cleanName(r.customer_name),
          phone: chatConfig.cleanPhone(r.customer_phone),
          email: chatConfig.cleanEmail(r.customer_email),
          asked: !!Number(r.profile_asked || 0),
        };
      }
    } catch (e) { /* table not migrated yet — derivation below */ }
    if (!profile.name || !profile.phone || !profile.email || !profile.asked) {
      const convs = conversations || await findVisitorConversations(identifier).catch(() => []);
      for (const c of convs) {
        if (!profile.name) profile.name = chatConfig.cleanName(c.customer_name);
        if (!profile.phone) profile.phone = chatConfig.cleanPhone(c.customer_phone);
        if (!profile.email) profile.email = chatConfig.cleanEmail(c.customer_email);
        if (profile.name && profile.phone && profile.email) break;
      }
      // Details already on a conversation mean the ask happened.
      if (profile.name || profile.phone || profile.email) profile.asked = true;
    }
    profile.hasDetails = !!(profile.name || profile.phone || profile.email);
    return profile;
  }
  async function saveVisitorProfile(identifier, profile) {
    if (!identifier) return;
    try {
      await db.query(
        'INSERT INTO chat_visitor_profiles (visitor_key, customer_name, customer_phone, customer_email, profile_asked) VALUES (?, ?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE customer_name = VALUES(customer_name), customer_phone = VALUES(customer_phone), '
        + 'customer_email = VALUES(customer_email), profile_asked = VALUES(profile_asked)',
        [identifier, profile.name || null, profile.phone || null,
          profile.email || null, profile.asked ? 1 : 0]);
    } catch (e) { /* table not migrated yet — conversation fields still carry it */ }
  }
  function profilePayload(profile) {
    if (!profile) return null;
    return {
      name: profile.name || null, phone: profile.phone || null,
      email: profile.email || null, asked: !!profile.asked,
      hasDetails: !!profile.hasDetails,
    };
  }
  async function createConversationForVisitor(identifier, customerName, profile, previous) {
    const prof = profile || await loadVisitorProfile(identifier);
    const prev = previous || null;
    // A known signed-in account name wins over a remembered/typed
    // chat name (feat/chat-account-identity); guests keep the
    // remembered name, else Guest.
    const name = (prev && chatConfig.cleanName(prev.shop_customer_name))
      || prof.name || chatConfig.cleanName(customerName)
      || (prev && chatConfig.cleanName(prev.customer_name)) || 'Guest';
    // First conversation keeps chat_identifier = visitor identifier
    // (existing rows/links keep meaning what they meant); a new chat
    // after a close gets a fresh unique identifier.
    const chatIdentifier = prev ? newIdentifier() : identifier;
    const [result] = await db.query(
      'INSERT INTO chat_conversations (chat_identifier, customer_name, user_id) VALUES (?, ?, ?)',
      [chatIdentifier, name, prev && prev.user_id ? prev.user_id : null]);
    const conversation = {
      id: result.insertId, chat_identifier: chatIdentifier, visitor_key: identifier,
      customer_name: name, customer_phone: prof.phone || null,
      customer_email: prof.email || null,
      user_id: prev && prev.user_id ? prev.user_id : null,
      unread_admin: 0, status: 'open',
      // A blocked visitor stays blocked in a new chat — closing and
      // reopening must never be a way around a block.
      blocked: prev && Number(prev.blocked || 0) ? 1 : 0,
      joined_agent_id: null, joined_agent_key: null, joined_by_name: null, joined_at: null,
      csat_rating: null, closed_by: null, closed_at: null, closed_by_name: null,
      created_at: new Date(), last_message_at: new Date(),
    };
    try {
      await db.query(
        'UPDATE chat_conversations SET visitor_key = ?, customer_phone = ?, customer_email = ?, blocked = ? WHERE id = ?',
        [identifier, conversation.customer_phone, conversation.customer_email,
          conversation.blocked, conversation.id]);
    } catch (e) { /* columns not migrated yet */ }
    if (prev && (prev.shop_user_id || prev.shop_customer_name || prev.shop_customer_photo_url || prev.country || prev.city || prev.country_code)) {
      // Carry the signed-in shop identity/context into the new chat
      // so the agent panel does not go blank between conversations.
      conversation.shop_user_id = prev.shop_user_id || null;
      conversation.shop_customer_name = prev.shop_customer_name || null;
      conversation.shop_customer_photo_url =
        phase2.cleanCustomerPhotoPath(prev.shop_customer_photo_url);
      conversation.country = prev.country || null;
      conversation.city = prev.city || null;
      conversation.country_code = prev.country_code || null;
      try {
        await db.query(
          'UPDATE chat_conversations SET shop_user_id = ?, shop_customer_name = ?, shop_customer_photo_url = ?, country = ?, city = ?, country_code = ? WHERE id = ?',
          [conversation.shop_user_id, conversation.shop_customer_name,
            conversation.shop_customer_photo_url,
            conversation.country, conversation.city, conversation.country_code, conversation.id]);
      } catch (e) {
        try {
          await db.query(
            'UPDATE chat_conversations SET shop_user_id = ?, shop_customer_name = ?, country = ?, city = ?, country_code = ? WHERE id = ?',
            [conversation.shop_user_id, conversation.shop_customer_name,
              conversation.country, conversation.city, conversation.country_code, conversation.id]);
        } catch (e2) { /* columns not migrated yet */ }
      }
    }
    return conversation;
  }
  async function getOrCreateConversation(identifier, customerName) {
    const current = await findCurrentConversation(identifier);
    if (current) {
      if (!current.visitor_key) {
        current.visitor_key = identifier;
        try {
          await db.query('UPDATE chat_conversations SET visitor_key = ? WHERE id = ?',
            [identifier, current.id]);
        } catch (e) { /* column not migrated yet */ }
      }
      return current;
    }
    return createConversationForVisitor(identifier, customerName, null, null);
  }
  // Close a conversation (customer or agent). Conditional UPDATE on
  // status='open' so a double-close / race closes exactly once:
  // one system event, one transcript email. Legacy 'resolved' rows
  // are already closed — they are quietly normalised to 'closed'
  // with no second event/transcript. resolved_at is stamped too so
  // stats + transcript keep counting the same moment.
  async function closeConversation(conversation, closedBy, closedByName, identity) {
    // A closed chat shows no typing preview, ever.
    clearCustomerDraft(conversation.id);
    if (isClosedConversation(conversation)) {
      if ((conversation.status || 'open') === 'resolved') {
        try {
          await db.query("UPDATE chat_conversations SET status = 'closed' WHERE id = ? AND status = 'resolved'",
            [conversation.id]);
          conversation.status = 'closed';
        } catch (e) { /* still closed either way */ }
      }
      return { closed: true, alreadyClosed: true };
    }
    let affected = 0;
    try {
      const [result] = await db.query(
        "UPDATE chat_conversations SET status = ?, closed_by = ?, closed_at = NOW(), closed_by_name = ?, resolved_at = NOW(), unread_admin = 0 WHERE id = ? AND status = 'open'",
        ['closed', closedBy, closedByName || null, conversation.id]);
      affected = Number(result.affectedRows || 0);
    } catch (e) {
      try {
        const [result] = await db.query(
          "UPDATE chat_conversations SET status = ?, resolved_at = NOW(), unread_admin = 0 WHERE id = ? AND status = 'open'",
          ['closed', conversation.id]);
        affected = Number(result.affectedRows || 0);
      } catch (e2) {
        const [result] = await db.query(
          'UPDATE chat_conversations SET status = ? WHERE id = ?', ['closed', conversation.id]);
        affected = Number(result.affectedRows || 0);
      }
    }
    if (!affected) {
      const fresh = await getConversationById(conversation.id).catch(() => null);
      if (isClosedConversation(fresh)) return { closed: true, alreadyClosed: true };
      throw new Error('close did not land');
    }
    conversation.status = 'closed';
    conversation.closed_by = closedBy;
    conversation.closed_by_name = closedByName || null;
    conversation.unread_admin = 0;
    const eventText = closedBy === 'customer'
      ? 'Customer closed the chat'
      : closedBy === 'auto'
        ? 'Chat closed automatically due to inactivity'
        : (closedByName || 'An agent') + ' closed the chat';
    try {
      // An auto-close line is the customer's explanation, so it
      // carries no event_type and shows in the widget (event_type
      // rows are console-only). One line total — the sweep used
      // to insert a second, duplicate line before closing.
      await insertChatMessage(conversation.id, 'system', eventText,
        identity || null, closedBy === 'auto' ? null : 'close');
    } catch (e) { /* the close itself already landed */ }
    // Transcript on close (owner control + customer email, as with
    // the old Resolve): fall back to the remembered profile email.
    const forTranscript = { ...conversation };
    if (!forTranscript.customer_email) {
      const prof = await loadVisitorProfile(visitorKeyOf(conversation)).catch(() => null);
      if (prof && prof.email) forTranscript.customer_email = prof.email;
      if (prof && prof.name && !chatConfig.cleanName(forTranscript.customer_name)) {
        forTranscript.customer_name = prof.name;
      }
    }
    maybeSendTranscript(forTranscript).catch(() => { /* logged inside */ });
    return { closed: true, alreadyClosed: false };
  }
  // Reopen a closed chat from History (owner ask, 2026-12-14:
  // closed chats stay readable in History and can be reopened).
  // The reopening agent becomes the joined agent, so their composer
  // unlocks at once; other agents see the usual joined-by state and
  // the Join-anyway rule. Conditional UPDATE on the closed status so
  // a double-reopen lands exactly once. Blocked visitors stay
  // blocked — reopening is refused plainly. If the customer already
  // started a NEWER chat, that newer thread is their current one
  // (the widget follows it), so reopening this older thread would
  // be invisible to them — refuse and say so instead of faking it.
  async function reopenConversation(conversation, identity) {
    if (!isClosedConversation(conversation)) {
      return { ok: true, alreadyOpen: true, joined: joinedState(conversation) };
    }
    if (await isBlockedVisitor(conversation, conversation.ip_hash || '')) {
      return {
        ok: false, status: 403, blocked: true,
        error: 'This visitor is blocked, so the chat cannot be reopened. Unblock the visitor first.',
      };
    }
    const visitorId = visitorKeyOf(conversation);
    if (visitorId) {
      const siblings = await findVisitorConversations(visitorId).catch(() => []);
      if (siblings.length && Number(siblings[0].id) !== Number(conversation.id)) {
        return {
          ok: false, status: 409, newerChat: true,
          error: 'The customer already started a newer chat, so this older chat cannot be reopened. Please use the newer chat instead.',
        };
      }
    }
    const name = String(identity.name || identity.email || 'Agent').slice(0, 120);
    const key = String(identity.key || '').slice(0, 190);
    let affected = 0;
    try {
      const [result] = await db.query(
        "UPDATE chat_conversations SET status = 'open', closed_by = NULL, closed_at = NULL, closed_by_name = NULL, resolved_at = NULL, joined_agent_id = ?, joined_agent_key = ?, joined_by_name = ?, joined_at = NOW(), last_message_at = NOW() WHERE id = ? AND status IN ('closed', 'resolved')",
        [identity.agentId || null, key, name, conversation.id]);
      affected = Number(result.affectedRows || 0);
    } catch (e) {
      // DB the boot migration has not reached yet (no closed_*/
      // joined_* columns): reopen with what exists.
      const [result] = await db.query(
        "UPDATE chat_conversations SET status = 'open', resolved_at = NULL WHERE id = ? AND status IN ('closed', 'resolved')",
        [conversation.id]);
      affected = Number(result.affectedRows || 0);
    }
    if (!affected) {
      const fresh = await getConversationById(conversation.id).catch(() => null);
      if (fresh && !isClosedConversation(fresh)) {
        return { ok: true, alreadyOpen: true, joined: joinedState(fresh) };
      }
      return { ok: false, status: 500, error: 'Could not reopen this chat. Please try again.' };
    }
    conversation.status = 'open';
    conversation.closed_by = null;
    conversation.closed_at = null;
    conversation.closed_by_name = null;
    conversation.resolved_at = null;
    conversation.joined_agent_id = identity.agentId || null;
    conversation.joined_agent_key = key;
    conversation.joined_by_name = name;
    try {
      await insertChatMessage(conversation.id, 'system',
        name + ' reopened the chat', identity, 'reopen');
    } catch (e) { /* the reopen itself already landed */ }
    return {
      ok: true, alreadyOpen: false,
      joined: { agentId: identity.agentId || null, key, name, joinedAt: new Date() },
    };
  }
  // Typing/draft presence maps (declared here, used by the
  // typing endpoints further down and by the auto-close sweep
  // below: a chat someone is typing in right now is not idle).
  const typingByConversation = new Map(); // agent: id -> { at }
  const customerTypingByConversation = new Map(); // customer: id -> { at }
  const customerDraftByConversation = new Map(); // id -> { text, at }
  // Auto-close on inactivity (feat/chat-batch3; owner reports
  // 2026-12-16 "chat did not auto-close after 15 minutes", then
  // "old chats still not closed", clarified: "whether anyone
  // joins or not, no activity within 15 minutes = auto-close.
  // Activity = message/call/typing by either side. NO
  // exceptions except active call in progress.").
  // Scope 'all' (default): EVERY open chat whose last activity
  // is at least the owner's chosen time ago (15m/30m/1h/3h/24h/
  // Never, default 15m) closes — joined or unjoined, bot-only,
  // customer spoke last, human-support requested. Activity is
  // the latest of: any customer/agent/bot message, the
  // conversation's last_message_at / created_at /
  // human_requested_at, and typing/draft presence (typing
  // resets the idle clock; it is activity, not an exception).
  // The ONLY exception is a ringing/accepted call. A pending
  // scheduled message does not block closing: it is cancelled
  // and an internal note says so. A missed human-support
  // request (asked, no agent ever replied) closes too, but a
  // follow-up ticket + task are created first (deduplicated)
  // and an internal note preserves the request, so it is never
  // lost. Scope 'agent' (Settings) is the previous rule: only
  // joined + agent-replied + customer-silent chats, counted
  // from the agent's last reply (typing still resets the clock,
  // an active call still blocks, scheduled still cancels).
  // Idle math compares MySQL UNIX_TIMESTAMP epochs against the
  // DB's own NOW() epoch (PR #206), so DB-session vs Node
  // timezone differences cannot skew it. Typing timestamps are
  // this process's clock (same host as the DB in production).
  // The close goes through closeConversation (History, reopen,
  // transcript email, exactly one customer-visible system
  // line); the widget reflects it on its next poll.
  let lastAutoCloseSweepAt = 0;
  let lastAutoCloseClosedCount = 0;
  let lastAutoCloseError = '';
  let lastAutoCloseReasons = {};
  function autoCloseScopeOf(cfg) {
    return cfg && cfg.autoCloseScope === 'agent' ? 'agent' : 'all';
  }
  function autoCloseStatus() {
    const cfg = configCache || {};
    return {
      minutes: cfg.autoCloseMinutes === undefined
        ? 15 : Number(cfg.autoCloseMinutes),
      scope: autoCloseScopeOf(cfg),
      lastSweepAt: lastAutoCloseSweepAt || 0,
      lastClosedCount: lastAutoCloseClosedCount,
      lastReasons: { ...lastAutoCloseReasons },
      lastError: lastAutoCloseError || '',
    };
  }
  app.chatAutoCloseStatus = autoCloseStatus;
  // Latest typing/draft presence for a chat (either side), or 0.
  // Typing is activity: it resets the idle clock.
  function lastTypingAt(conversationId) {
    const key = String(conversationId);
    let latest = 0;
    for (const map of [customerTypingByConversation,
      customerDraftByConversation, typingByConversation]) {
      const entry = map.get(key);
      if (entry && entry.at > latest) latest = entry.at;
    }
    return latest;
  }
  // Missed human-support request: keep it as a follow-up ticket
  // + due task (existing Tickets/Activities surfaces) before the
  // chat closes. Deduplicated: an existing open/pending ticket
  // for the chat is reused, and an existing open auto-close
  // task is not duplicated, so repeated sweeps (or a reopen +
  // second auto-close) never pile up copies. Throws when the
  // ticket cannot be saved — the caller then leaves the chat
  // open for the next sweep instead of losing the request.
  async function ensureHumanFollowUp(conversation) {
    const name = conversation.customer_name || 'Guest';
    const phone = conversation.customer_phone || null;
    const preview = String(conversation.last_message || '').trim().slice(0, 120);
    let ticketId = null;
    let created = false;
    const [existing] = await db.query(
      "SELECT id FROM chat_tickets WHERE conversation_id = ? AND status IN ('open', 'pending') ORDER BY id DESC",
      [conversation.id]);
    if (existing && existing.length) {
      ticketId = Number(existing[0].id);
    } else {
      const subject = chatConfig.cleanText(
        'Missed human support request: ' + name
        + (phone ? ' (' + phone + ')' : '')
        + (preview ? ' — ' + preview : ''), 255);
      const [result] = await db.query(
        'INSERT INTO chat_tickets (conversation_id, subject, customer_name, customer_phone, '
        + 'customer_email, priority, status, department_id, department_name, source, created_by_name) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [conversation.id, subject, name, phone,
          chatConfig.cleanEmail(conversation.customer_email),
          'high', 'open',
          (configCache && configCache.departmentsEnabled === true)
            ? (conversation.department_id || null) : null,
          (configCache && configCache.departmentsEnabled === true)
            ? (conversation.department_name || null) : null,
          'auto-close', 'Auto-close']);
      ticketId = result.insertId;
      created = true;
      if (typeof mailNotify === 'function') {
        mailNotify('ticket', { subject, ticketId }).catch(() => {});
      }
    }
    // Due task on the Activities page (best-effort: the ticket
    // above is the record that must not be lost).
    try {
      const [tasks] = await db.query(
        "SELECT id FROM chat_activities WHERE conversation_id = ? AND created_by = 'Auto-close' AND done = 0 ORDER BY id DESC",
        [conversation.id]);
      if (!tasks || !tasks.length) {
        await db.query(
          'INSERT INTO chat_activities (contact_key, conversation_id, type, title, due_at, created_by) VALUES (?, ?, ?, ?, ?, ?)',
          [tawk.contactKeyForConversation(conversation), conversation.id, 'task',
            chatConfig.cleanText('Follow up missed human support request from '
              + name + (phone ? ' (' + phone + ')' : ''), 255),
            new Date(Date.now() + 60 * 60 * 1000), 'Auto-close']);
      }
    } catch (e) { /* ticket already saved; task is best-effort */ }
    return { ticketId, created };
  }
  async function maybeAutoCloseInactive(nowMs) {
    try {
      const cfg = await getConfig();
      const minutes = cfg.autoCloseMinutes === undefined
        ? 15 : Number(cfg.autoCloseMinutes);
      if (!minutes) return 0; // Never
      const scope = autoCloseScopeOf(cfg);
      const now = nowMs || Date.now();
      if (now - lastAutoCloseSweepAt < 60 * 1000) return 0;
      lastAutoCloseSweepAt = now;
      const reasons = {
        'idle-all': 0, 'idle-agent-replied': 0,
        'human-requested-followup': 0, 'skipped-call': 0,
        'typing-active': 0, 'scheduled-cancelled': 0,
      };
      lastAutoCloseClosedCount = 0;
      lastAutoCloseReasons = reasons;
      lastAutoCloseError = '';
      const all = await listConversations({ status: 'open' });
      if (!all.length) { lastAutoCloseError = ''; return 0; }
      const ids = all.map((c) => Number(c.id)).filter(Boolean);
      const placeholders = ids.map(() => '?').join(', ');
      // Last customer / agent / bot message epoch per chat, one
      // query. UNIX_TIMESTAMP on a TIMESTAMP column and
      // UNIX_TIMESTAMP(NOW()) are true epochs whatever timezone
      // the DB session or this process runs in. event_type rows
      // (join/leave/close) and notes never count as activity.
      const lastByConv = new Map();
      let dbNowMs = 0;
      try {
        const [rows] = await db.query(
          'SELECT conversation_id, sender, MAX(created_at) AS last_at, '
          + 'UNIX_TIMESTAMP(MAX(created_at)) AS last_unix, '
          + 'UNIX_TIMESTAMP(NOW()) AS db_now_unix '
          + 'FROM chat_messages WHERE conversation_id IN ('
          + placeholders + ') '
          + "AND sender IN ('customer', 'admin', 'bot') AND event_type IS NULL "
          + 'GROUP BY conversation_id, sender', ids);
        for (const row of rows || []) {
          const key = Number(row.conversation_id);
          const entry = lastByConv.get(key) || {};
          entry[row.sender] = Number(row.last_unix) > 0
            ? Number(row.last_unix) * 1000
            : (row.last_at ? new Date(row.last_at).getTime() : 0);
          lastByConv.set(key, entry);
          if (Number(row.db_now_unix) > 0) {
            dbNowMs = Number(row.db_now_unix) * 1000;
          }
        }
      } catch (e) {
        // Without message times we cannot prove a chat is idle —
        // close nothing this sweep.
        lastAutoCloseError = String((e && e.message) || e).slice(0, 200);
        return 0;
      }
      // Conversation-level activity epochs (a chat with no
      // messages yet, a human-support request tap, a reopen):
      // last_message_at is bumped by sends/requests/reopen, so
      // it tracks real activity and never by a timer. Falls
      // back to parsing the list row's dates on a DB/stub that
      // cannot answer the epoch query.
      const convEpoch = new Map();
      try {
        const [rows] = await db.query(
          'SELECT id, UNIX_TIMESTAMP(last_message_at) AS last_message_unix, '
          + 'UNIX_TIMESTAMP(created_at) AS created_unix, '
          + 'UNIX_TIMESTAMP(human_requested_at) AS human_requested_unix, '
          + 'UNIX_TIMESTAMP(NOW()) AS db_now_unix '
          + 'FROM chat_conversations WHERE id IN (' + placeholders + ')', ids);
        for (const row of rows || []) {
          convEpoch.set(Number(row.id), Math.max(
            Number(row.last_message_unix) > 0 ? Number(row.last_message_unix) * 1000 : 0,
            Number(row.created_unix) > 0 ? Number(row.created_unix) * 1000 : 0,
            Number(row.human_requested_unix) > 0 ? Number(row.human_requested_unix) * 1000 : 0));
          if (Number(row.db_now_unix) > 0) {
            dbNowMs = Number(row.db_now_unix) * 1000;
          }
        }
      } catch (e) {
        for (const c of all) {
          convEpoch.set(Number(c.id), Math.max(
            c.last_message_at ? new Date(c.last_message_at).getTime() || 0 : 0,
            c.created_at ? new Date(c.created_at).getTime() || 0 : 0,
            c.human_requested_at ? new Date(c.human_requested_at).getTime() || 0 : 0));
        }
      }
      // "Now" on the same clock as the message epochs: the DB's
      // epoch when we have it (an injected nowMs in tests wins,
      // so simulated time stays exact).
      const effectiveNow = nowMs || dbNowMs || now;
      const cutoff = effectiveNow - minutes * 60 * 1000;
      // Candidates first, then the active-call guard in bulk
      // (the only exception). Typing counts as activity, so a
      // chat someone typed in within the window is not idle.
      const candidates = [];
      for (const c of all) {
        const entry = lastByConv.get(Number(c.id)) || {};
        const lastCustomer = entry.customer || 0;
        const lastAdmin = entry.admin || 0;
        const lastBot = entry.bot || 0;
        const typingAt = lastTypingAt(c.id);
        const messageActivity = Math.max(lastCustomer, lastAdmin, lastBot,
          convEpoch.get(Number(c.id)) || 0);
        const activity = Math.max(messageActivity, typingAt);
        if (scope === 'agent') {
          // Previous rule: joined + agent replied + customer has
          // not answered that reply, idle from the agent's reply.
          // Typing since then is activity and resets the clock.
          if (isUnjoinedRow(c)) continue;
          if (!lastCustomer || !lastAdmin || lastAdmin < lastCustomer) continue;
          if (lastAdmin > cutoff) continue;
          if (typingAt > cutoff) { reasons['typing-active'] += 1; continue; }
        } else {
          if (!activity) continue;
          if (activity > cutoff) {
            // Would have closed on message time alone; typing
            // reset the idle clock.
            if (typingAt > cutoff && messageActivity <= cutoff) {
              reasons['typing-active'] += 1;
            }
            continue;
          }
        }
        candidates.push(c);
      }
      if (!candidates.length) { lastAutoCloseError = ''; return 0; }
      // A ringing/accepted call blocks auto-close — including a
      // RECONNECTING accepted call whose side disappeared hours
      // ago (never-expire grace): status stays 'accepted' until
      // someone ends it, so this guard holds however long the
      // silence lasts. No heartbeat condition here on purpose.
      const onCall = new Set();
      const candIds = candidates.map((c) => Number(c.id)).filter(Boolean);
      try {
        const [calls] = await db.query(
          'SELECT conversation_id FROM chat_calls WHERE conversation_id IN ('
          + candIds.map(() => '?').join(', ')
          + ") AND status IN ('ringing', 'accepted')", candIds);
        for (const r of calls || []) onCall.add(Number(r.conversation_id));
      } catch (e) { /* calls table not migrated yet — no calls to guard */ }
      let closed = 0;
      for (const c of candidates) {
        if (closed >= 50) break; // one sweep never runs away
        if (onCall.has(Number(c.id))) { reasons['skipped-call'] += 1; continue; }
        const fresh = await getConversationById(c.id).catch(() => c);
        if (!fresh || isClosedConversation(fresh)) continue;
        const entry = lastByConv.get(Number(c.id)) || {};
        const missedHuman = Number(fresh.human_requested || c.human_requested || 0)
          && !(entry.admin || 0);
        let followUp = null;
        if (missedHuman) {
          try {
            followUp = await ensureHumanFollowUp({ ...c, ...fresh });
          } catch (e) {
            // Never lose a human-support request: leave the chat
            // open and retry on the next sweep.
            lastAutoCloseError = String((e && e.message) || e).slice(0, 200);
            continue;
          }
        }
        await closeConversation(fresh, 'auto', 'Auto-close', null);
        closed += 1;
        reasons[scope === 'agent' ? 'idle-agent-replied' : 'idle-all'] += 1;
        if (followUp) {
          reasons['human-requested-followup'] += 1;
          try {
            await insertChatMessage(c.id, 'note',
              'Customer requested human support but no agent replied before '
              + 'auto-close. Follow-up ticket'
              + (followUp.ticketId ? ' #' + followUp.ticketId : '')
              + ' created so the request is not lost.',
              { name: 'Auto-close' }, null);
          } catch (e) { /* ticket + task already preserve it */ }
        }
        // A pending scheduled message never blocks closing; it
        // is cancelled (the scheduled sender would fail it for a
        // closed chat anyway) with an internal note, so the
        // agent sees it was not sent.
        try {
          const [result] = await db.query(
            "UPDATE chat_scheduled_messages SET status = 'cancelled' "
            + "WHERE conversation_id = ? AND status = 'pending'", [c.id]);
          const cancelled = Number((result && result.affectedRows) || 0);
          if (cancelled > 0) {
            reasons['scheduled-cancelled'] += cancelled;
            await insertChatMessage(c.id, 'note',
              cancelled + ' scheduled message' + (cancelled === 1 ? '' : 's')
              + ' cancelled because the chat auto-closed due to inactivity.',
              { name: 'Auto-close' }, null).catch(() => {});
          }
        } catch (e) { /* scheduled table not migrated yet */ }
      }
      lastAutoCloseClosedCount = closed;
      return closed;
    } catch (e) {
      lastAutoCloseError = String((e && e.message) || e).slice(0, 200);
      console.error('Chat service: auto-close sweep failed:', e && e.message);
      return 0;
    }
  }
  app.chatAutoCloseRun = maybeAutoCloseInactive;
  function closedRefusal() {
    return {
      ok: false, closed: true, status: 'closed',
      error: 'This chat has been closed. Please start a new chat to message us again.',
    };
  }
  // Resource fix: callers that need both the full inbox (counts)
  // and a filtered view used to run this whole-table query (with
  // 3 correlated subqueries per row) TWICE per request — and the
  // console alert poll does that every 5 seconds per open tab.
  // loadConversationRows() fetches once; listConversations(filter,
  // rawRows) then filters in JS from the same rows (cloned, so
  // decorate* mutations never leak between the two views).
  async function loadConversationRows() {
    try {
      const [rows] = await db.query(
        `SELECT chat_conversations.*,
           (SELECT message FROM chat_messages WHERE conversation_id = chat_conversations.id AND sender <> 'note' AND sender <> 'bot' AND event_type IS NULL ORDER BY created_at DESC, id DESC LIMIT 1) AS last_message,
           (SELECT sender FROM chat_messages WHERE conversation_id = chat_conversations.id AND sender <> 'note' AND sender <> 'bot' AND event_type IS NULL ORDER BY created_at DESC, id DESC LIMIT 1) AS last_sender,
           (SELECT MAX(id) FROM chat_messages WHERE conversation_id = chat_conversations.id AND sender = 'customer') AS last_customer_message_id
         FROM chat_conversations
         ORDER BY last_message_at DESC`);
      return rows;
    } catch (e) {
      const [rows] = await db.query(
        `SELECT chat_conversations.*,
           (SELECT message FROM chat_messages WHERE conversation_id = chat_conversations.id ORDER BY created_at DESC, id DESC LIMIT 1) AS last_message
         FROM chat_conversations
         ORDER BY last_message_at DESC`);
      return rows;
    }
  }
  async function listConversations(filter, rawRows) {
    const f = filter || {};
    // The last_message subquery keeps the preview on every row —
    // the customer's question (or agent reply), never the bot's
    // answer: the Auto reply badge already says the bot replied,
    // and identical fallback previews would hide what was asked.
    // The
    // status / unread / search filters are applied in plain JS on the
    // (small) result set — there are only a handful of conversations,
    // and this keeps one query for every view instead of four.
    const rows = rawRows
      ? rawRows.map((r) => ({ ...r }))
      : await loadConversationRows();
    // Auto-reply state per row (feat/chat-auto-reply): bot_state
    // 'auto' (bot handling, ring silent) | 'human' (customer asked
    // for a human / bot escalated — amber + ring) | 'waiting'
    // (bot off or could not handle — amber + ring, the old rule).
    const cfgForBot = await getConfig().catch(() => configCache);
    for (const c of rows) decorateBotState(c, cfgForBot);
    let out = rows;
    // Inbox views (PR 5): trash/spam are hidden from every normal
    // view; Active still never shows closed chats.
    if (f.view === 'trash') out = out.filter((c) => !!c.deleted_at);
    else if (f.view === 'spam') out = out.filter((c) => Number(c.spam || 0) && !c.deleted_at);
    else out = out.filter((c) => !c.deleted_at && !Number(c.spam || 0));
    if (f.agentName) {
      out = out.filter((c) => String(c.joined_by_name || '').toLowerCase()
        .includes(String(f.agentName).toLowerCase()));
    }
    if (f.rating === 'positive') out = out.filter((c) => Number(c.csat_rating) > 0);
    else if (f.rating === 'negative') out = out.filter((c) => Number(c.csat_rating) < 0);
    else if (f.rating === 'rated') out = out.filter((c) => !!c.csat_rating);
    if (f.tag) {
      out = out.filter((c) => String(c.tags || '').toLowerCase()
        .split(',').map((t) => t.trim()).includes(String(f.tag).toLowerCase()));
    }
    if (f.from) out = out.filter((c) => new Date(c.created_at) >= new Date(f.from));
    if (f.to) out = out.filter((c) => new Date(c.created_at) <= new Date(f.to + 'T23:59:59'));
    if (f.minMessages) {
      try {
        const [counts] = await db.query(
          'SELECT conversation_id, COUNT(*) AS n FROM chat_messages GROUP BY conversation_id');
        const byId = new Map((counts || []).map((r) => [Number(r.conversation_id), Number(r.n)]));
        out = out.filter((c) => (byId.get(Number(c.id)) || 0) >= Number(f.minMessages));
      } catch (e) { /* filter is best-effort on old DBs */ }
    }
    if (f.assign === 'assigned') out = out.filter((c) => !!c.joined_by_name);
    else if (f.assign === 'unassigned') out = out.filter((c) => !c.joined_by_name);
    if (f.status === 'open') {
      // Active NEVER shows a closed chat (owner bug report).
      out = out.filter((c) => !isClosedConversation(c));
    } else if (f.status === 'closed' || f.status === 'resolved') {
      // 'resolved' is the pre-close-flow name for a closed chat;
      // legacy rows keep that status and stay in the Closed list.
      out = out.filter((c) => isClosedConversation(c));
    }
    if (f.unreadOnly) out = out.filter((c) => Number(c.unread_admin || 0) > 0);
    // Join/claim filter: Mine / Unjoined / All joined states. It
    // composes with status/unread/search instead of replacing them.
    if (f.departmentId && cfgForBot.departmentsEnabled === true) {
      out = out.filter((c) => Number(c.department_id || 0) === Number(f.departmentId));
    }
    if (f.assign === 'mine' && f.agentKey) {
      out = out.filter((c) => c.joined_agent_key === f.agentKey);
    } else if (f.assign === 'unjoined') {
      out = out.filter((c) => isUnjoinedRow(c));
    }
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
    if (f.sort === 'created') {
      out = [...out].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    } else if (f.sort === 'priority') {
      const rank = (c) => (Number(c.unread_admin || 0) > 0 ? 0 : isUnjoinedRow(c) ? 1 : 2);
      out = [...out].sort((a, b) => rank(a) - rank(b)
        || new Date(b.last_message_at || 0) - new Date(a.last_message_at || 0));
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
  // Record the customer's live current page. Path only (cleanPage
  // strips any query string / fragment, so no secrets can ride
  // along), title capped. Best-effort with a last_page fallback so
  // a DB the boot migration has not reached still records the page.
  async function saveCurrentPage(conversation, body) {
    const b = body || {};
    const page = cleanPage(b.currentPage || b.page);
    if (!page || !conversation) return null;
    const title = chatConfig.cleanText(b.currentPageTitle || b.pageTitle || b.page_title, 255) || null;
    try {
      await db.query(
        'UPDATE chat_conversations SET current_page = ?, current_page_title = ?, current_page_at = NOW(), last_page = ?, page_title = COALESCE(?, page_title) WHERE id = ?',
        [page, title, page, title, conversation.id]);
    } catch (e) {
      try {
        await db.query('UPDATE chat_conversations SET last_page = ? WHERE id = ?', [page, conversation.id]);
      } catch (e2) { /* column missing — ignore */ }
    }
    conversation.current_page = page;
    conversation.current_page_title = title;
    conversation.current_page_at = new Date();
    conversation.last_page = page;
    if (title) conversation.page_title = title;
    return currentPageOf(conversation);
  }
  // Resource fix: the widget polls every 5 s with since_id, but
  // this used to load the WHOLE history and filter in JS. Push
  // the cursor into SQL so a poll with nothing new costs one
  // indexed empty result instead of the full transcript.
  async function getMessages(conversationId, sinceId) {
    const since = Number.isFinite(Number(sinceId)) && Number(sinceId) > 0
      ? Number(sinceId) : null;
    const sinceSql = since ? ' AND id > ?' : '';
    const params = since ? [conversationId, since] : [conversationId];
    try {
      const [rows] = await db.query(
        'SELECT id, sender, message, created_at, attachment_name, attachment_type, attachment_size, attachment_original, sender_agent_id, sender_name, event_type, meta_json FROM chat_messages WHERE conversation_id = ?' + sinceSql + ' ORDER BY created_at ASC, id ASC',
        params);
      return rows;
    } catch (e) {
      try {
        const [rows] = await db.query(
          'SELECT id, sender, message, created_at, attachment_name, attachment_type, attachment_size, attachment_original FROM chat_messages WHERE conversation_id = ?' + sinceSql + ' ORDER BY created_at ASC, id ASC',
          params);
        return rows;
      } catch (e2) {
        // DB the boot migration has not reached yet: plain messages
        // must still load.
        const [rows] = await db.query(
          'SELECT id, sender, message, created_at FROM chat_messages WHERE conversation_id = ?' + sinceSql + ' ORDER BY created_at ASC, id ASC',
          params);
        return rows;
      }
    }
  }
  // Internal rows the customer must never see: internal notes and
  // join/leave/takeover system events. (Order-status system notes
  // have no event_type and DO show in the widget, as before. A
  // transfer event DOES show: it is the customer's agent-change
  // notice — "Transferred to X" — in widget and transcript alike,
  // while the console renders it as a centred system line.)
  function isInternalMessage(m) {
    return m.sender === 'note'
      || (!!m.event_type && m.event_type !== 'transfer');
  }
  // Card metadata on a message (feat/chat-advanced): product cards
  // + order confirmation, written by this service only. Parsed and
  // re-cleaned on the way out so a corrupt/foreign row can never
  // inject markup, external images or absurd amounts into the
  // widget/console. Text nodes render it — never innerHTML.
  function cleanMessageMeta(raw) {
    let meta = raw;
    if (typeof raw === 'string') {
      try { meta = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!meta || typeof meta !== 'object') return null;
    const cleanCard = (c) => {
      if (!c || typeof c !== 'object') return null;
      const id = Number(c.id); const price = Number(c.price);
      const name = chatConfig.cleanText(c.name, 255);
      if (!Number.isFinite(id) || id <= 0 || !name || !Number.isFinite(price) || price < 0) return null;
      const moneyOrNull = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) || Number(v) < 0)
        ? null : Number(v);
      const shopBase = String(opts.shopApiUrl || 'https://goince.com').replace(/\/+$/, '');
      const safeShopUrl = (v) => {
        const u = String(v || '');
        return u.startsWith(shopBase + '/') && !/[\s"'<>]/.test(u) ? u.slice(0, 500) : null;
      };
      return {
        id, name, price,
        compareAtPrice: moneyOrNull(c.compareAtPrice),
        stock: c.stock === null || c.stock === undefined ? null : Number(c.stock),
        freeDelivery: !!c.freeDelivery,
        codAllowed: c.codAllowed !== false,
        imageUrl: safeShopUrl(c.imageUrl),
        url: safeShopUrl(c.url) || (shopBase + '/product/' + id),
        deliveryInside: moneyOrNull(c.deliveryInside),
        deliveryOutside: moneyOrNull(c.deliveryOutside),
      };
    };
    const out = {};
    if (Array.isArray(meta.cards)) {
      out.cards = meta.cards.map(cleanCard).filter(Boolean).slice(0, 3);
      if (!out.cards.length) delete out.cards;
    }
    if (meta.offerOrder && out.cards) out.offerOrder = true;
    if (meta.order && typeof meta.order === 'object') {
      const o = meta.order;
      const oid = Number(o.id);
      if (Number.isFinite(oid) && oid > 0) {
        out.order = {
          id: oid,
          productName: chatConfig.cleanText(o.productName, 255),
          quantity: Math.min(99, Math.max(1, parseInt(o.quantity, 10) || 1)),
          total: Number.isFinite(Number(o.total)) ? Number(o.total) : null,
          deliveryCharge: Number.isFinite(Number(o.deliveryCharge)) ? Number(o.deliveryCharge) : null,
          status: chatConfig.cleanText(o.status, 50) || 'Pending',
        };
      }
    }
    return Object.keys(out).length ? out : null;
  }
  function publicMessage(m) {
    const out = { id: m.id, sender: m.sender, message: m.message, created_at: m.created_at };
    if (m.sender_name) out.senderName = m.sender_name;
    if (m.sender === 'admin' && m.sender_agent_id) {
      const url = avatarMapCache.map.get('agent:' + m.sender_agent_id);
      if (url) out.senderAvatarUrl = url;
    }
    if (m.event_type) out.eventType = m.event_type;
    const meta = cleanMessageMeta(m.meta_json);
    if (meta) out.meta = meta;
    if (m.attachment_name && phase2.STORED_NAME_RE.test(m.attachment_name)) {
      const type = m.attachment_type || phase2.MIME_BY_EXT[m.attachment_name.split('.').pop()] || 'application/octet-stream';
      out.attachment = {
        url: '/uploads/' + m.attachment_name,
        name: m.attachment_original || 'file',
        type,
        kind: phase2.attachmentKind(type),
        size: Number(m.attachment_size) || null,
      };
    }
    return out;
  }
  // What a conversation row may look like outside the server
  // (audit data-leak fix): the raw row carries chat_identifier +
  // visitor_key (the customer's own key — anyone holding it can
  // read/post as that customer), ip_hash and the shop-context
  // JSON. Console/secret list payloads go through this stripper;
  // the avatar colour seed becomes a plain hue number.
  // Live current page (feat/chat-batch2): the shop page the
  // customer is on right now, as reported by the widget (path +
  // title only, never a query string). Falls back to the older
  // last_page/page_title fields for rows reported before this
  // feature, with no timestamp (freshness then stays unclaimed).
  function currentPageOf(c) {
    if (!c) return null;
    const path = cleanPage(c.current_page) || cleanPage(c.last_page);
    if (!path) return null;
    return {
      path,
      title: chatConfig.cleanText(c.current_page_title || c.page_title, 255) || path,
      at: c.current_page_at || null,
    };
  }
  // Signed-in account identity (feat/chat-account-identity): the
  // stored photo is a validated shop-uploads PATH; the console URL
  // is built from this service's configured shop origin
  // (CHAT_SHOP_API_URL), never from anything the client sent. A
  // stored value that fails validation renders as no photo (flag /
  // initials fallback), even if it somehow reached the DB.
  function customerPhotoUrlOf(c) {
    const path = phase2.cleanCustomerPhotoPath(c && c.shop_customer_photo_url);
    if (!path) return null;
    const base = String(opts.shopApiUrl || 'https://goince.com').replace(/\/+$/, '');
    return /^https?:\/\/[^/\s]+$/i.test(base) ? base + path : null;
  }
  // Display identity for console renders: a known account name wins
  // over the chat's typed/Guest name (also fixes legacy rows where
  // the account name was stored but customer_name stayed Guest),
  // and customerPhotoUrl is the absolute console-ready photo.
  function decorateCustomerIdentity(c) {
    if (!c) return c;
    const accountName = chatConfig.cleanName(c.shop_customer_name);
    if (accountName) c.customer_name = accountName;
    c.customerPhotoUrl = customerPhotoUrlOf(c);
    return c;
  }
  // What the customer's own widget may know about its account
  // identity (their own conversation only): name + RELATIVE photo
  // path (the widget runs on the shop origin), so it can show
  // "Chatting as <name>" with the photo and skip the name form.
  function accountPayload(c) {
    if (!c) return { signedIn: false, name: null, photoUrl: null };
    const name = chatConfig.cleanName(c.shop_customer_name);
    return {
      signedIn: !!(c.shop_user_id || c.user_id),
      name: name || null,
      photoUrl: phase2.cleanCustomerPhotoPath(c.shop_customer_photo_url),
    };
  }
  function publicConversationRow(c) {
    if (!c) return c;
    const out = { ...c };
    const seed = String(c.chat_identifier || c.visitor_key || c.id || '');
    let hash = 0;
    for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) % 360;
    out.avatarHue = hash;
    out.currentPage = currentPageOf(c);
    if (typeof out.needs_human !== 'boolean') decorateBotState(out, configCache);
    out.countryCode = consoleUi.countryCodeFor(c.country_code, c.country);
    out.flag = consoleUi.flagEmoji(c.country_code, c.country);
    decorateCustomerIdentity(out);
    delete out.visited_pages_json;
    delete out.chat_identifier;
    delete out.visitor_key;
    delete out.ip_hash;
    delete out.shop_context_json;
    delete out.shop_customer_photo_url;
    delete out.user_agent;
    return out;
  }
  function joinedState(conversation, avatarByKey) {
    if (!conversation) return null;
    const key = String(conversation.joined_agent_key || '').trim() || null;
    const name = String(conversation.joined_by_name || '').trim() || null;
    if (!key && !name) return null;
    return {
      agentId: conversation.joined_agent_id ? Number(conversation.joined_agent_id) : null,
      key,
      name: name || 'An agent',
      avatarUrl: (avatarByKey && key && avatarByKey.get(key)) || null,
      joinedAt: conversation.joined_at || null,
    };
  }
  // Agent avatar photos by identity key (console redesign). Cached
  // briefly; a DB without the column simply yields initials.
  let avatarMapCache = { at: 0, map: new Map() };
  async function agentAvatarMap(force) {
    if (!force && Date.now() - avatarMapCache.at < 15000) return avatarMapCache.map;
    try {
      const agents = await chatAgents.listAgents(db);
      const map = new Map();
      for (const a of agents) if (a.avatarUrl) map.set(a.key, a.avatarUrl);
      avatarMapCache = { at: Date.now(), map };
    } catch (e) { /* keep last known */ }
    return avatarMapCache.map;
  }
  function isUnjoinedRow(c) {
    return !String((c && c.joined_agent_key) || '').trim()
      && !String((c && c.joined_by_name) || '').trim();
  }
  // Auto-reply / ring state for one conversation row. needs_human
  // is the ONE ring+amber signal the console uses: open, unjoined,
  // unblocked, and (human requested OR auto reply off OR the bot
  // did not handle the customer's latest message — a photo with
  // no caption, an emoji, a bot error). A bot-handled chat
  // (bot_handled=1: answered, or fallback + Human Support button
  // shown) stays silent until the customer taps the button or
  // the bot fails twice and escalates.
  function botStateOf(c, cfg) {
    const none = { bot_state: null, needs_human: false };
    if (!c || isClosedConversation(c) || Number(c.blocked || 0)) return none;
    if (!isUnjoinedRow(c)) return none;
    if (Number(c.human_requested || 0)) return { bot_state: 'human', needs_human: true };
    if (!cfg || cfg.autoReplyEnabled === false) return { bot_state: 'waiting', needs_human: true };
    if (Number(c.last_customer_message_id || 0) > 0 && !Number(c.bot_handled || 0)) {
      return { bot_state: 'waiting', needs_human: true };
    }
    return { bot_state: 'auto', needs_human: false };
  }
  function decorateBotState(c, cfg) {
    const state = botStateOf(c, cfg || configCache);
    c.bot_state = state.bot_state;
    c.needs_human = state.needs_human;
    c.human_requested = Number(c.human_requested || 0) ? 1 : 0;
    c.bot_handled = Number(c.bot_handled || 0) ? 1 : 0;
    c.bot_failures = Number(c.bot_failures || 0);
    return c;
  }
  function needsHumanRow(c) {
    if (c && typeof c.needs_human === 'boolean') return c.needs_human;
    return botStateOf(c, configCache).needs_human;
  }
  // What the customer's widget may know about auto reply on THEIR
  // conversation: whether the Human Support button should show
  // (bot could not answer and nobody has joined / been requested
  // yet) and the owner's labels.
  function autoReplyPayload(conversation, cfg) {
    const c = conversation || {};
    const enabled = !cfg || cfg.autoReplyEnabled !== false;
    const unjoined = isUnjoinedRow(c);
    const humanRequested = !!Number(c.human_requested || 0);
    return {
      enabled,
      name: (cfg && cfg.autoReplyName) || 'অটো রিপ্লাই',
      humanLabel: (cfg && cfg.autoReplyHumanLabel) || 'মানব সাপোর্ট',
      humanRequested,
      joined: !unjoined,
      showHumanButton: enabled && unjoined && !humanRequested
        && !isClosedConversation(c) && Number(c.bot_failures || 0) > 0,
    };
  }

  // ---------- improvements (feat/chat-improvements) ----------
  // Variable values for canned/shortcut/scheduled text on ONE
  // conversation. Order id comes only from the shop context or a
  // number already in the thread — never guessed.
  function variableVarsFor(conversation, identity, messages, shopContext) {
    const c = conversation || {};
    return {
      name: c.customer_name,
      customerName: c.customer_name,
      agentName: identity ? (identity.name || identity.email) : null,
      orderId: improvements.latestOrderId(messages, shopContext),
      customerPhone: c.customer_phone,
      customerEmail: c.customer_email,
    };
  }
  // Queue position for a customer waiting for a human. Waiting =
  // open, unjoined, needs-human (the same signal that rings),
  // oldest human-request / last message first. Departments stay
  // optional: only when the owner enabled them AND this chat has
  // one does the queue count that department's waiting chats.
  async function queuePayloadFor(conversation, cfg) {
    const off = { enabled: false, queued: false, position: null, ahead: 0, waitingCount: 0, estimatedWaitMinutes: null };
    try {
      if (!conversation || !cfg || cfg.queuePositionEnabled === false) return off;
      if (isClosedConversation(conversation) || Number(conversation.blocked || 0)) return { ...off, enabled: true };
      if (!isUnjoinedRow(conversation)) return { ...off, enabled: true };
      const rows = await listConversations({ status: 'open' });
      let waiting = rows.filter((c) => needsHumanRow(c));
      if (cfg.departmentsEnabled === true && conversation.department_id) {
        waiting = waiting.filter((c) => Number(c.department_id || 0) === Number(conversation.department_id));
      }
      waiting.sort((a, b) => {
        const ta = new Date(a.human_requested_at || a.last_message_at || a.created_at || 0).getTime();
        const tb = new Date(b.human_requested_at || b.last_message_at || b.created_at || 0).getTime();
        return ta - tb || Number(a.id) - Number(b.id);
      });
      const agentsAvailable = [...agentPresence.values()]
        .filter((a) => a.status !== 'away' && Date.now() - a.seenAt <= PRESENCE_WINDOW_MS).length;
      return { enabled: true, ...improvements.queueState(waiting, conversation.id, agentsAvailable) };
    } catch (e) {
      return off; // queue display must never break the poll
    }
  }
  // Scheduled follow-ups: rows in chat_scheduled_messages, sent by
  // the minute sweep. Claim first (pending -> sending) so a second
  // sweep/process can never send the same row twice. A closed or
  // blocked chat, or the owner turning the feature off, fails the
  // row with a plain reason — it never reopens anything.
  function publicScheduled(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      conversationId: Number(row.conversation_id),
      body: String(row.body || ''),
      sendAt: row.send_at || null,
      status: String(row.status || 'pending'),
      createdByName: row.created_by_name || null,
      failReason: row.fail_reason || null,
      createdAt: row.created_at || null,
    };
  }
  async function listScheduledForConversation(conversationId) {
    try {
      const [rows] = await db.query(
        'SELECT * FROM chat_scheduled_messages WHERE conversation_id = ? ORDER BY send_at ASC, id ASC',
        [conversationId]);
      return (rows || []).map(publicScheduled).filter(Boolean).slice(-20);
    } catch (e) { return []; }
  }
  let scheduledRunning = false;
  async function runScheduledNow(now) {
    if (scheduledRunning) return { sent: 0, failed: 0, skipped: 'already-running' };
    scheduledRunning = true;
    let sent = 0; let failed = 0;
    try {
      const cfg = await getConfig();
      let rows = [];
      try {
        [rows] = await db.query(
          "SELECT * FROM chat_scheduled_messages WHERE status = 'pending' AND send_at <= ? ORDER BY send_at ASC, id ASC LIMIT 20",
          [now ? new Date(now) : new Date()]);
      } catch (e) { return { sent: 0, failed: 0, skipped: 'no-table' }; }
      for (const row of rows || []) {
        let claimed = false;
        try {
          const [result] = await db.query(
            "UPDATE chat_scheduled_messages SET status = 'sending' WHERE id = ? AND status = 'pending'",
            [row.id]);
          claimed = Number(result.affectedRows || 0) > 0;
        } catch (e) { claimed = false; }
        if (!claimed) continue;
        const fail = async (reason) => {
          failed += 1;
          try {
            await db.query(
              "UPDATE chat_scheduled_messages SET status = 'failed', fail_reason = ? WHERE id = ?",
              [String(reason).slice(0, 255), row.id]);
          } catch (e) { /* row stays sending; never resent */ }
        };
        if (cfg.scheduledMessagesEnabled === false) { await fail('Scheduled messages were turned off in Settings.'); continue; }
        const conversation = await getConversationById(row.conversation_id).catch(() => null);
        if (!conversation) { await fail('Conversation no longer exists.'); continue; }
        if (isClosedConversation(conversation)) { await fail('Chat was closed before the scheduled time.'); continue; }
        if (Number(conversation.blocked || 0)) { await fail('Visitor is blocked.'); continue; }
        const agentIdMatch = String(row.created_by_key || '').match(/^agent:(\d+)$/);
        const identity = {
          agentId: agentIdMatch ? Number(agentIdMatch[1]) : null,
          name: row.created_by_name || 'Agent',
          key: row.created_by_key || null,
        };
        const messages = await getMessages(conversation.id).catch(() => []);
        const text = chatConfig.substituteVariables(row.body, cfg,
          variableVarsFor(conversation, identity, messages, null));
        const check = validMessage(text);
        if (!check.ok) { await fail(check.error); continue; }
        try {
          const messageId = await insertChatMessage(conversation.id, 'admin', check.text, identity, null);
          await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [conversation.id]);
          await db.query(
            "UPDATE chat_scheduled_messages SET status = 'sent', sent_message_id = ? WHERE id = ?",
            [messageId || null, row.id]);
          sent += 1;
        } catch (e) {
          await fail('The message could not be sent.');
        }
      }
      return { sent, failed };
    } catch (err) {
      console.error('Chat service: scheduled messages failed:', err && err.message);
      return { sent, failed, skipped: 'failed' };
    } finally {
      scheduledRunning = false;
    }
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
    // A patch key with value undefined means "not in this form" —
    // it must never overwrite the saved value (sanitizeConfig
    // would otherwise fall back to the factory default). This
    // protects every partial save (e.g. the suggested-messages
    // mini-form) from resetting unrelated settings.
    const cleanPatch = {};
    for (const [key, value] of Object.entries(patch || {})) {
      if (value !== undefined) cleanPatch[key] = value;
    }
    const cfg = chatConfig.sanitizeConfig({ ...(await getConfig(true)), ...cleanPatch });
    await chatConfig.saveConfig(db, cfg);
    configCache = cfg; configLoadedAt = Date.now();
    return cfg;
  }
  // Cloudflare TURN relay (feat/chat-cloudflare-turn): exchanges
  // the owner-saved TURN secret for short-lived ICE credentials
  // server-side (lib/chat-turn.js). Tests inject opts.turnFetch
  // (stubbed Cloudflare); production uses global fetch. The secret
  // itself never leaves this process.
  const turnClient = chatTurn.createTurnClient({
    fetchImpl: opts.turnFetch || fetch,
    now: opts.turnNow,
  });
  // Calls + TURN fields from a Settings form body -> config patch.
  // Marker-gated (calls_present / turn_present) like every other
  // section, so an older form can never wipe the saved TURN key.
  // The token field is write-only: blank keeps the saved secret,
  // the clear checkbox removes it. A malformed Key ID / token is
  // an error the caller shows WITHOUT saving anything.
  function callsPatchFromBody(body, before) {
    const patch = {};
    if (body.calls_present === '1') {
      patch.callsEnabled = body.calls_enabled === '1';
      patch.screenShareEnabled = body.screen_share_enabled === '1';
      // WhatsApp-style call features (feat/chat-whatsapp-call):
      // own marker so an older cached Calls form can never wipe
      // these toggles by omitting their checkboxes.
      if (body.whatsapp_calls_present === '1') {
      patch.groupCallsEnabled = body.group_calls_enabled === '1';
      patch.callLinksEnabled = body.call_links_enabled === '1';
      patch.scheduledCallsEnabled = body.scheduled_calls_enabled === '1';
      patch.voiceChatEnabled = body.voice_chat_enabled === '1';
      patch.callWaitingRoomEnabled = body.call_waiting_room_enabled === '1';
      patch.callEffectsEnabled = body.call_effects_enabled === '1';
      patch.callReactionsEnabled = body.call_reactions_enabled === '1';
      patch.callVibrationEnabled = body.call_vibration_enabled === '1';
      patch.silenceUnknownCallers = body.silence_unknown_callers === '1';
      patch.callNoiseSuppression = body.call_noise_suppression === '1';
      patch.callEchoCancellation = body.call_echo_cancellation === '1';
      patch.callAutoGain = body.call_auto_gain === '1';
      patch.callQuality = chatCalls.CALL_QUALITIES.includes(body.call_quality)
        ? body.call_quality : 'auto';
      patch.callRingtone = chatCalls.RINGTONES.includes(body.call_ringtone)
        ? body.call_ringtone : 'classic';
      patch.maxGroupParticipants = body.max_group_participants;
      // Always-connected grace: only when the form carries the
      // select, so an older cached Calls form can never reset
      // the owner's choice (sanitize clamps to the choices).
      if (body.call_reconnect_grace_minutes !== undefined) {
        patch.callReconnectGraceMinutes =
          body.call_reconnect_grace_minutes;
      }
      }
    }
    let turnChanged = false;
    if (body.turn_present === '1') {
      const keyIdRaw = String(body.turn_key_id || '').trim();
      if (keyIdRaw && !chatTurn.cleanTurnKeyId(keyIdRaw)) {
        return { error: 'That Cloudflare TURN Key ID does not look right — copy the Key ID (uid) from Cloudflare exactly, with no spaces. Nothing was saved.' };
      }
      const tokenRaw = String(body.turn_api_token || '').trim();
      if (tokenRaw && !chatTurn.cleanTurnToken(tokenRaw)) {
        return { error: 'That Cloudflare TURN API Token does not look right — paste the secret exactly, with no spaces. Nothing was saved.' };
      }
      patch.turnEnabled = body.turn_enabled === '1';
      patch.turnKeyId = keyIdRaw;
      if (body.turn_clear_token === '1') patch.turnApiToken = '';
      else if (tokenRaw) patch.turnApiToken = tokenRaw;
      turnChanged = patch.turnEnabled !== (before.turnEnabled === true)
        || patch.turnKeyId !== (before.turnKeyId || '')
        || (patch.turnApiToken !== undefined
          && patch.turnApiToken !== (before.turnApiToken || ''));
    }
    return { patch, turnChanged };
  }
  // Branding for every console/login render (feat/chat-2fa-logo):
  // menubar + sidebar + sign-in page read res.locals.brand, so no
  // route has to pass it by hand. Cached config (15s) — a logo or
  // name change shows on the next page load after the save, which
  // refreshes the cache itself.
  app.use(async (req, res, next) => {
    try {
      const cfg = await getConfig();
      res.locals.brand = chatBranding.brandingPayload(cfg);
      res.locals.departmentsEnabled = cfg.departmentsEnabled === true;
    } catch (e) {
      res.locals.brand = chatBranding.brandingPayload({});
      res.locals.departmentsEnabled = false;
    }
    next();
  });
  // Canned replies from chat_quick_replies, seeded with the old
  // hardcoded defaults only when the table is empty.
  async function listCanned() {
    try {
      let rows;
      try {
        [rows] = await db.query(
          'SELECT id, title, body, sort_order, shortcut, category FROM chat_quick_replies ORDER BY sort_order ASC, id ASC');
      } catch (e) {
        // shortcut column not migrated yet — canned replies still work.
        [rows] = await db.query(
          'SELECT id, title, body, sort_order FROM chat_quick_replies ORDER BY sort_order ASC, id ASC');
      }
      if (!rows.length) {
        for (let i = 0; i < chatConfig.DEFAULT_CANNED.length; i++) {
          const c = chatConfig.DEFAULT_CANNED[i];
          try {
            await db.query('INSERT INTO chat_quick_replies (title, body, sort_order, shortcut) VALUES (?, ?, ?, ?)',
              [c.title, c.body, i, c.shortcut || null]);
          } catch (e) {
            await db.query('INSERT INTO chat_quick_replies (title, body, sort_order) VALUES (?, ?, ?)',
              [c.title, c.body, i]);
          }
        }
        try {
          [rows] = await db.query(
            'SELECT id, title, body, sort_order, shortcut FROM chat_quick_replies ORDER BY sort_order ASC, id ASC');
        } catch (e) {
          [rows] = await db.query(
            'SELECT id, title, body, sort_order FROM chat_quick_replies ORDER BY sort_order ASC, id ASC');
        }
      }
      return rows.map((r) => ({ ...r, shortcut: tawk.cleanShortcut(r.shortcut) || null }));
    } catch (e) {
      return chatConfig.DEFAULT_CANNED.map((c, i) => ({
        id: null, title: c.title, body: c.body, sort_order: i, shortcut: c.shortcut || null,
      }));
    }
  }

  // ---------- tawk.to parity PR 1: departments / triggers / tickets ----------
  // Departments (owner-created in Settings, agents assigned):
  // a chat carries department_id + a name snapshot. Ring routing:
  // only the department's agents ring (owner always); no
  // department, or a department with no agents, rings everyone —
  // an empty department must never silence the inbox.
  async function listDepartments(onlyEnabled) {
    try {
      const [rows] = await db.query(
        'SELECT id, name, enabled, sort_order FROM chat_departments ORDER BY sort_order ASC, id ASC');
      let links = [];
      try {
        [links] = await db.query('SELECT department_id, agent_id FROM chat_department_agents');
      } catch (e) { links = []; }
      const byDept = new Map();
      for (const l of links || []) {
        const key = Number(l.department_id);
        if (!byDept.has(key)) byDept.set(key, []);
        byDept.get(key).push(Number(l.agent_id));
      }
      return (rows || []).map((r) => ({
        id: Number(r.id),
        name: tawk.cleanDepartmentName(r.name),
        enabled: r.enabled === undefined ? true : !!Number(r.enabled),
        sort_order: Number(r.sort_order) || 0,
        agentIds: byDept.get(Number(r.id)) || [],
      })).filter((d) => d.name && (!onlyEnabled || d.enabled));
    } catch (e) {
      return []; // table not migrated yet — chat works without departments
    }
  }
  // Stamp ring_for_me on conversation rows for THIS agent, so the
  // console ring (alerts-script) only sounds for their department.
  async function decorateDepartmentRing(rows, identity) {
    const list = rows || [];
    // Master switch off: no routing, no ring restriction.
    const cfg = await getConfig().catch(() => configCache);
    if (cfg.departmentsEnabled !== true) {
      list.forEach((c) => { if (c) c.ring_for_me = true; });
      return list;
    }
    if (!list.some((c) => c && c.department_id)) {
      list.forEach((c) => { if (c) c.ring_for_me = true; });
      return list;
    }
    const departments = await listDepartments(false).catch(() => []);
    const byId = new Map(departments.map((d) => [d.id, d]));
    list.forEach((c) => {
      if (!c) return;
      const dept = c.department_id ? byId.get(Number(c.department_id)) : null;
      c.ring_for_me = dept ? tawk.ringForAgent(dept.agentIds, identity) : true;
      if (dept && !c.department_name) c.department_name = dept.name;
    });
    return list;
  }
  // Assign a department to a conversation (id null = clear).
  // Validates the department exists; name snapshot keeps display
  // honest after a rename/delete. Returns the department or null.
  async function assignDepartment(conversation, departmentId) {
    // Master switch off: departments do not exist for chats.
    // Returning undefined makes callers refuse/keep as before;
    // stored department data is untouched.
    const cfg = await getConfig().catch(() => configCache);
    if (cfg.departmentsEnabled !== true) return undefined;
    const id = parseInt(departmentId, 10);
    let dept = null;
    if (Number.isFinite(id) && id > 0) {
      dept = (await listDepartments(false)).find((d) => d.id === id) || null;
      if (!dept) return undefined; // unknown department
    }
    await db.query(
      'UPDATE chat_conversations SET department_id = ?, department_name = ? WHERE id = ?',
      [dept ? dept.id : null, dept ? dept.name : null, conversation.id]);
    conversation.department_id = dept ? dept.id : null;
    conversation.department_name = dept ? dept.name : null;
    return dept;
  }
  // Widget department picker: only when the owner turned it on,
  // only an enabled department, and only while the chat has no
  // department yet (an agent's assignment is never overridden by
  // the widget). Best-effort — chat must open regardless.
  async function applyWidgetDepartment(conversation, body) {
    try {
      if (!conversation || conversation.department_id) return;
      const wanted = body && (body.departmentId != null ? body.departmentId : body.department_id);
      if (wanted == null || wanted === '') return;
      const cfg = await getConfig();
      if (cfg.departmentsEnabled !== true || !cfg.departmentPickerEnabled) return;
      const dept = (await listDepartments(true))
        .find((d) => d.id === parseInt(wanted, 10));
      if (dept) await assignDepartment(conversation, dept.id);
    } catch (e) { /* departments are routing help, never a blocker */ }
  }
  // Trigger rules (Settings): condition -> proactive message,
  // shown once per session per rule by the widget.
  async function listTriggers(onlyEnabled) {
    return []; // removed feature (owner slim-down); data kept
    try {
      const [rows] = await db.query(
        'SELECT id, name, condition_type, condition_value, message, enabled, sort_order '
        + 'FROM chat_triggers ORDER BY sort_order ASC, id ASC');
      return (rows || []).map((r) => ({
        id: Number(r.id),
        name: String(r.name || '').slice(0, 80),
        conditionType: String(r.condition_type || ''),
        conditionValue: String(r.condition_value || ''),
        message: String(r.message || ''),
        enabled: r.enabled === undefined ? true : !!Number(r.enabled),
        sort_order: Number(r.sort_order) || 0,
      })).filter((t) => t.name && t.message
        && tawk.TRIGGER_CONDITIONS.includes(t.conditionType)
        && (!onlyEnabled || t.enabled));
    } catch (e) {
      return [];
    }
  }

  // ---------- tawk.to parity PR 2: KB / Contacts / agent chat / visitors ----------
  // Knowledge Base articles (owner-written in Settings). Plain text
  // only; every render escapes it. Best-effort reads: a DB without
  // the table yet simply has no articles.
  async function listKbArticles(onlyPublished) {
    try {
      let rows;
      try {
        [rows] = await db.query(
          'SELECT id, title, category, body, published, is_private, sort_order, created_at, updated_at '
          + 'FROM chat_kb_articles ORDER BY sort_order ASC, id ASC');
      } catch (e) {
        [rows] = await db.query(
          'SELECT id, title, category, body, published, sort_order, created_at, updated_at '
          + 'FROM chat_kb_articles ORDER BY sort_order ASC, id ASC');
      }
      return (rows || []).map((r) => ({
        id: Number(r.id),
        title: String(r.title || '').slice(0, 160),
        category: String(r.category || 'General').slice(0, 80) || 'General',
        body: String(r.body || ''),
        published: r.published === undefined ? true : !!Number(r.published),
        isPrivate: !!Number(r.is_private || 0),
        sort_order: Number(r.sort_order) || 0,
        createdAt: r.created_at || null,
        updatedAt: r.updated_at || null,
      })).filter((a) => a.title && a.body && (!onlyPublished || (a.published && !a.isPrivate)));
    } catch (e) {
      return [];
    }
  }
  // Contacts CRM: grouped from conversations + saved notes/tags.
  async function listContacts() {
    const conversations = await listConversations();
    conversations.forEach((c) => decorateCustomerIdentity(c));
    let saved = {};
    try {
      let rows;
      try {
        [rows] = await db.query('SELECT contact_key, notes, tags, organization FROM chat_contacts');
      } catch (e) {
        [rows] = await db.query('SELECT contact_key, notes, tags FROM chat_contacts');
      }
      for (const r of rows || []) saved[r.contact_key] = r;
    } catch (e) { saved = {}; }
    return tawk.groupContacts(conversations, saved);
  }
  // Agent-to-agent messages. Only the two sides of a thread may
  // read it; unread = messages TO me with no read stamp.
  async function agentUnreadCount(identity) {
    if (!identity || !identity.key) return 0;
    try {
      const [rows] = await db.query(
        'SELECT id FROM chat_agent_messages WHERE to_key = ? AND read_at IS NULL',
        [identity.key]);
      return (rows || []).length;
    } catch (e) { return 0; }
  }
  async function agentThreadMessages(myKey, otherKey) {
    try {
      const [rows] = await db.query(
        'SELECT id, from_key, from_name, to_key, to_name, body, read_at, created_at '
        + 'FROM chat_agent_messages WHERE (from_key = ? AND to_key = ?) '
        + 'OR (from_key = ? AND to_key = ?) ORDER BY created_at ASC, id ASC',
        [myKey, otherKey, otherKey, myKey]);
      return (rows || []).map((r) => ({
        id: Number(r.id), fromKey: r.from_key, fromName: r.from_name || 'Agent',
        toKey: r.to_key, toName: r.to_name || 'Agent',
        body: String(r.body || ''), readAt: r.read_at || null,
        createdAt: r.created_at || null, mine: r.from_key === myKey,
      }));
    } catch (e) { return []; }
  }
  // Who an agent can message: every active agent account, plus any
  // counterpart already in a thread with me (a shop sign-in with no
  // agent row can still be replied to). Presence rides along.
  async function agentChatPeers(identity) {
    const agents = (await chatAgents.listAgents(db).catch(() => []))
      .filter((a) => a.isActive);
    const presenceByKey = new Map(agentStatusList().map((a) => [a.key, a]));
    const peers = new Map();
    for (const a of agents) {
      if (a.key === identity.key) continue;
      const presence = presenceByKey.get(a.key);
      peers.set(a.key, {
        key: a.key, name: a.name, avatarUrl: a.avatarUrl || null,
        isOwner: !!a.isOwner, status: presence ? presence.status : 'offline',
        unread: 0, lastAt: null, lastBody: '',
      });
    }
    try {
      const [rows] = await db.query(
        'SELECT id, from_key, from_name, to_key, to_name, body, read_at, created_at '
        + 'FROM chat_agent_messages WHERE from_key = ? OR to_key = ? '
        + 'ORDER BY created_at DESC, id DESC',
        [identity.key, identity.key]);
      for (const r of rows || []) {
        const otherKey = r.from_key === identity.key ? r.to_key : r.from_key;
        if (!otherKey || otherKey === identity.key) continue;
        if (!peers.has(otherKey)) {
          const presence = presenceByKey.get(otherKey);
          peers.set(otherKey, {
            key: otherKey,
            name: (r.from_key === identity.key ? r.to_name : r.from_name) || 'Agent',
            avatarUrl: null, isOwner: false,
            status: presence ? presence.status : 'offline',
            unread: 0, lastAt: null, lastBody: '',
          });
        }
        const peer = peers.get(otherKey);
        if (!peer.lastAt) {
          peer.lastAt = r.created_at || null;
          peer.lastBody = String(r.body || '').slice(0, 120);
        }
        if (r.to_key === identity.key && !r.read_at) peer.unread += 1;
      }
    } catch (e) { /* table not migrated yet — peers still list */ }
    return [...peers.values()].sort((a, b) =>
      (b.unread - a.unread)
      || (new Date(b.lastAt || 0) - new Date(a.lastAt || 0))
      || a.name.localeCompare(b.name));
  }
  // All-visitors live list: in-memory presence from the widget
  // heartbeat (page path/title, device/browser from the UA,
  // language/timezone, visit count, and country ONLY from the
  // shop-signed context token — the same data the widget already
  // sends for a chat; nothing new is collected, no raw IP is kept,
  // and entries expire after 2 minutes). The visitor identifier
  // stays server-side; the console only gets an opaque row id.
  const liveVisitors = new Map(); // identifier -> visitor row
  const VISITOR_WINDOW_MS = 2 * 60 * 1000;
  function pruneVisitors() {
    const cutoff = Date.now() - VISITOR_WINDOW_MS;
    for (const [key, v] of liveVisitors) {
      if (v.seenAt < cutoff) liveVisitors.delete(key);
    }
    if (liveVisitors.size > 500) {
      const oldest = [...liveVisitors.entries()]
        .sort((a, b) => a[1].seenAt - b[1].seenAt);
      for (const [key] of oldest.slice(0, liveVisitors.size - 500)) {
        liveVisitors.delete(key);
      }
    }
  }
  function recordVisitor(identifier, req, body) {
    if (!validIdentifier(identifier)) return null;
    const b = body || {};
    const page = cleanPage(b.currentPage || b.page);
    if (!page) return null;
    const prev = liveVisitors.get(identifier);
    const parsed = phase2.parseUserAgent(String(req.headers['user-agent'] || '').slice(0, 500));
    let country = prev ? prev.country : null;
    let countryCode = prev ? prev.countryCode : null;
    let customerName = prev ? prev.customerName : null;
    const tokenPayload = phase2.verifyContextToken(b.contextToken, effectiveServiceSecret());
    if (tokenPayload) {
      const shop = phase2.cleanShopContext(tokenPayload);
      if (shop) {
        country = shop.country || country;
        countryCode = shop.countryCode || countryCode;
        customerName = chatConfig.cleanName(shop.customerName) || customerName;
      }
    }
    const now = Date.now();
    const row = {
      identifier,
      rowId: crypto.createHash('sha256').update(identifier).digest('hex').slice(0, 16),
      page,
      pageTitle: chatConfig.cleanText(b.currentPageTitle || b.pageTitle, 255) || page,
      device: parsed.device, browser: parsed.browser,
      language: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(String(b.language || ''))
        ? String(b.language).slice(0, 35) : (prev ? prev.language : null),
      timezone: /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$/.test(String(b.timezone || ''))
        ? String(b.timezone).slice(0, 64) : (prev ? prev.timezone : null),
      visitCount: Math.max(prev ? prev.visitCount : 0,
        Math.min(100000, Math.max(0, parseInt(b.visitCount, 10) || 0))),
      country, countryCode, customerName,
      firstSeenAt: prev ? prev.firstSeenAt : now,
      seenAt: now,
    };
    liveVisitors.set(identifier, row);
    pruneVisitors();
    return row;
  }
  async function liveVisitorList() {
    pruneVisitors();
    const rows = [...liveVisitors.values()]
      .sort((a, b) => b.seenAt - a.seenAt);
    // Link each visitor to their current conversation, if any, so
    // the console can open the chat instead of starting a second.
    const conversations = await listConversations().catch(() => []);
    const byVisitor = new Map();
    for (const c of conversations) {
      const key = visitorKeyOf(c);
      if (key && !byVisitor.has(key)) byVisitor.set(key, c);
      if (c.chat_identifier && !byVisitor.has(c.chat_identifier)) {
        byVisitor.set(c.chat_identifier, c);
      }
    }
    return rows.map((v) => {
      const conv = byVisitor.get(v.identifier) || null;
      return {
        rowId: v.rowId, page: v.page, pageTitle: v.pageTitle,
        device: v.device, browser: v.browser, language: v.language,
        timezone: v.timezone, visitCount: v.visitCount,
        country: v.country, countryCode: v.countryCode,
        flag: consoleUi.flagEmoji(v.countryCode, v.country),
        customerName: v.customerName
          || (conv ? (chatConfig.cleanName(conv.shop_customer_name || conv.customer_name)) : null),
        firstSeenAt: new Date(v.firstSeenAt).toISOString(),
        seenAt: new Date(v.seenAt).toISOString(),
        conversationId: conv ? Number(conv.id) : null,
        conversationOpen: conv ? !isClosedConversation(conv) : false,
        blocked: conv ? !!Number(conv.blocked || 0) : false,
        joinedBy: conv ? (conv.joined_by_name || null) : null,
      };
    });
  }
  // ---------- Ticketing ----------
  function publicTicket(r) {
    if (!r) return null;
    return {
      id: Number(r.id),
      conversationId: r.conversation_id ? Number(r.conversation_id) : null,
      subject: String(r.subject || ''),
      customerName: r.customer_name || 'Guest',
      customerPhone: r.customer_phone || null,
      customerEmail: r.customer_email || null,
      priority: tawk.cleanTicketPriority(r.priority),
      status: tawk.cleanTicketStatus(r.status),
      assigneeAgentId: r.assignee_agent_id ? Number(r.assignee_agent_id) : null,
      assigneeName: r.assignee_name || null,
      departmentId: r.department_id ? Number(r.department_id) : null,
      departmentName: r.department_name || null,
      source: r.source || 'chat',
      createdByName: r.created_by_name || null,
      resolvedAt: r.resolved_at || null,
      createdAt: r.created_at || null,
      updatedAt: r.updated_at || null,
    };
  }
  async function listTickets() {
    try {
      const [rows] = await db.query('SELECT * FROM chat_tickets ORDER BY updated_at DESC, id DESC');
      return (rows || []).map(publicTicket).filter(Boolean)
        .sort((a, b) => {
          const openA = a.status === 'resolved' ? 1 : 0;
          const openB = b.status === 'resolved' ? 1 : 0;
          if (openA !== openB) return openA - openB;
          const rank = tawk.ticketPriorityRank(b.priority) - tawk.ticketPriorityRank(a.priority);
          if (rank) return rank;
          return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
        });
    } catch (e) {
      return [];
    }
  }
  async function getTicket(id) {
    try {
      const [[row]] = await db.query('SELECT * FROM chat_tickets WHERE id = ?', [Number(id) || 0]);
      return publicTicket(row);
    } catch (e) { return null; }
  }
  async function openTicketForConversation(conversationId) {
    try {
      const [rows] = await db.query(
        "SELECT * FROM chat_tickets WHERE conversation_id = ? AND status IN ('open', 'pending') ORDER BY id DESC",
        [conversationId]);
      return publicTicket((rows || [])[0]);
    } catch (e) { return null; }
  }
  // Create a ticket from a conversation (offline auto-ticket and
  // the agent's Convert button share this). One unresolved ticket
  // per conversation: converting again returns the existing one.
  async function createTicketForConversation(conversation, options) {
    const opts = options || {};
    const existing = await openTicketForConversation(conversation.id);
    if (existing) return { ticket: existing, created: false };
    const subject = chatConfig.cleanText(
      opts.subject || ('Chat with ' + (conversation.customer_name || 'Guest')), 255);
    const [result] = await db.query(
      'INSERT INTO chat_tickets (conversation_id, subject, customer_name, customer_phone, '
      + 'customer_email, priority, status, assignee_agent_id, assignee_name, '
      + 'department_id, department_name, source, created_by_name) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [conversation.id, subject,
        conversation.customer_name || 'Guest',
        conversation.customer_phone || null,
        chatConfig.cleanEmail(conversation.customer_email),
        tawk.cleanTicketPriority(opts.priority), 'open',
        opts.assigneeAgentId || null, opts.assigneeName || null,
        (await getConfig().catch(() => configCache)).departmentsEnabled === true
          ? (conversation.department_id || null) : null,
        (await getConfig().catch(() => configCache)).departmentsEnabled === true
          ? (conversation.department_name || null) : null,
        opts.source === 'offline' ? 'offline' : 'chat',
        opts.createdByName || null]);
    const ticket = await getTicket(result.insertId);
    runAutomations('ticket_created', conversation, { ticketId: ticket && ticket.id }).catch(() => {});
    fireWebhooks('ticket_created', { ticketId: ticket && ticket.id, conversationId: conversation.id }).catch(() => {});
    if (typeof mailNotify === 'function') {
      mailNotify('ticket', { subject: ticket && ticket.subject, ticketId: ticket && ticket.id }).catch(() => {});
      if (opts.source === 'offline') mailNotify('offline', { ticketId: ticket && ticket.id }).catch(() => {});
    }
    return { ticket, created: true };
  }
  // Offline/away message -> ticket: the customer wrote while
  // nobody was around and the bot did not answer, so the message
  // becomes an Open ticket instead of sitting unseen. Owner can
  // turn this off in Settings > Tickets. Never blocks the send.
  async function maybeAutoTicketOffline(conversation, previewText) {
    try {
      const cfg = await getConfig();
      if (cfg.autoTicketOfflineEnabled === false) return null;
      if (isClosedConversation(conversation) || Number(conversation.blocked || 0)) return null;
      if (!isUnjoinedRow(conversation)) return null;
      const presence = await presenceState();
      if (presence.online) return null;
      const subject = chatConfig.cleanText(
        'Offline message from ' + (conversation.customer_name || 'Guest')
        + (previewText ? ': ' + String(previewText).slice(0, 120) : ''), 255);
      const { ticket } = await createTicketForConversation(conversation, {
        subject, source: 'offline', createdByName: 'Offline message',
      });
      return ticket;
    } catch (e) {
      return null; // ticketing must never break the customer send
    }
  }
  async function presenceState() {
    const cfg = await getConfig();
    const holiday = chatConfig.isHoliday(cfg);
    // A holiday date is away even inside operating hours; an agent
    // actually active in the console still counts as online.
    const withinHours = cfg.schedulerEnabled !== false && !holiday && chatConfig.isWithinHours(cfg);
    const recentConsole = Math.max(lastAdminSeenAt, Number(cfg.lastAdminSeenAt) || 0);
    const anyAgentOnline = [...agentPresence.values()].some(
      (a) => a.status !== 'away' && Date.now() - a.seenAt <= PRESENCE_WINDOW_MS);
    const consoleActive = anyAgentOnline
      || (recentConsole > 0 && Date.now() - recentConsole <= PRESENCE_WINDOW_MS
        && ![...agentPresence.values()].some((a) => a.status === 'away'
          && Date.now() - a.seenAt <= PRESENCE_WINDOW_MS));
    let online = cfg.presenceOverride !== 'away' && (withinHours || consoleActive);
    // Live Chat OFF (Settings > Live Chat & WhatsApp) is a full
    // off: never online, whatever the scheduler hours or console
    // presence say, so no surface can claim chat is available.
    if (cfg.propertyActive === false) online = false;
    // tawk behaviour: widget offline when all agents are offline,
    // even inside operating hours (owner toggle, default off).
    if (cfg.widgetOfflineWhenAgentsOffline && !consoleActive) online = false;
    if (cfg.widgetStatusEnabled === false) online = false;
    return { online, withinHours: cfg.propertyActive === false ? false : withinHours, consoleActive, holiday, cfg };
  }
  // ---------- Phase 3 email webhook (chat -> shop) ----------
  // Away alerts + email transcripts are SENT BY THE SHOP (its
  // mailer owns EMAIL_USER/EMAIL_PASS); this service only POSTs a
  // secret-guarded webhook. Fire-and-forget with catch + log: a
  // webhook/mail failure must never block or error the chat flow.
  // The shop re-checks mailer config at send time and answers
  // { ok: false, reason: 'email-not-configured' } until the owner
  // sets EMAIL_USER/EMAIL_PASS — nothing sends before then.
  const ALERT_THROTTLE_MS = (options && options.alertThrottleMs) || 15 * 60 * 1000;
  // Live Chat & WhatsApp card -> shop sync: the shop renders the
  // widget script + WhatsApp float from its own settings, so a
  // console save pushes the three values there (secret-guarded,
  // fire-and-forget like the email webhook — a shop hiccup never
  // fails the owner's Settings save; the chat-side off state
  // above still applies immediately either way).
  function postShopSettingsWebhook(cfg) {
    const shopFetch = opts.shopFetch || fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    return Promise.resolve()
      .then(() => shopFetch((opts.shopApiUrl || 'https://goince.com') + '/api/chat/settings-webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Chat-Service-Secret': effectiveServiceSecret(),
        },
        body: JSON.stringify({
          controlSource: cfg.controlSource === 'chat' ? 'chat' : 'shop',
          ...(cfg.controlSource === 'chat' ? {
            liveChatEnabled: cfg.propertyActive !== false,
            whatsappButtonEnabled: cfg.whatsappButtonEnabled !== false,
            whatsappNumber: cfg.whatsappNumber || '',
          } : {}),
        }),
        signal: controller.signal,
      }))
      .then((res) => { if (res && !res.ok) console.error('Chat service: settings webhook answered', res.status); })
      .catch((e) => { console.error('Chat service: settings webhook failed:', e && e.message); })
      .finally(() => clearTimeout(timer));
  }
  function liveChatOff(cfg) { return cfg && cfg.propertyActive === false; }
  const LIVE_CHAT_OFF_ERROR = 'Live chat is turned off right now.';
  function postShopEmailWebhook(payload) {
    const shopFetch = opts.shopFetch || fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    return Promise.resolve()
      .then(() => shopFetch((opts.shopApiUrl || 'https://goince.com') + '/api/chat/email-webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Chat-Service-Secret': effectiveServiceSecret(),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }))
      .then((res) => { if (res && !res.ok) console.error('Chat service: email webhook answered', res.status); })
      .catch((e) => { console.error('Chat service: email webhook failed:', e && e.message); })
      .finally(() => clearTimeout(timer));
  }
  // Away alert: a new customer message while nobody has been active
  // in the console within the presence window (consoleActive — the
  // same signal the widget presence uses; operating hours do not
  // suppress it, the point is the owner is not looking). Throttled
  // to one alert per conversation per 15 minutes via the persisted
  // last_alert_at stamp (stamped BEFORE the webhook, so a failed
  // webhook still counts — no retry spam after a restart).
  async function maybeSendAwayAlert(conversation, previewText) {
    try {
      const presence = await presenceState();
      const cfg = presence.cfg;
      if (!cfg.awayAlertEnabled || !cfg.alertEmail) return;
      if (presence.consoleActive) return;
      const last = conversation.last_alert_at ? new Date(conversation.last_alert_at).getTime() : 0;
      if (last && Date.now() - last < ALERT_THROTTLE_MS) return;
      try {
        await db.query('UPDATE chat_conversations SET last_alert_at = NOW() WHERE id = ?', [conversation.id]);
        conversation.last_alert_at = new Date();
      } catch (e) { /* column not migrated yet — still alert once */ }
      const consoleBase = String(opts.consoleUrl || 'https://expert.goince.com').replace(/\/+$/, '');
      postShopEmailWebhook({
        type: 'away-alert',
        to: cfg.alertEmail,
        shopName: cfg.shopName,
        customerName: conversation.customer_name || 'Guest',
        customerPhone: conversation.customer_phone || null,
        preview: String(previewText || '').slice(0, 300),
        conversationId: conversation.id,
        consoleUrl: consoleBase + '/admin/conversations/' + conversation.id,
      });
    } catch (e) {
      console.error('Chat service: away alert failed:', e && e.message);
    }
  }
  // Email transcript on close (either side closes): only when the
  // customer left an email and the owner control is on. Internal
  // notes (sender 'note'), tags and join/close system events are
  // NEVER included; attachments are noted as "[Photo/file sent]"
  // with no file contents. Sent once per conversation, on the
  // open->closed transition (a closed chat never reopens, so there
  // is no second transcript for the same conversation).
  async function maybeSendTranscript(conversation) {
    runAutomations('chat_closed', conversation).catch(() => {});
    fireWebhooks('chat_ended', { conversationId: conversation.id }).catch(() => {});
    try {
      const cfg = await getConfig();
      if (!cfg.transcriptEnabled || cfg.emailTranscriptEnabled === false) return;
      const to = chatConfig.cleanEmail(conversation.customer_email);
      if (!to) return;
      const all = (await getMessages(conversation.id)).filter((m) => !isInternalMessage(m));
      const messages = all.slice(-100).map((m) => {
        let text = String(m.message || '').slice(0, 500);
        if (m.attachment_name) {
          const kind = phase2.attachmentKind(m.attachment_type || String(m.attachment_name).split('.').pop());
          text = (text ? text + ' ' : '') + (kind === 'video' ? '[Video sent]' : kind === 'image' ? '[Photo sent]' : kind === 'audio' ? '[Voice message sent]' : '[File sent]');
        }
        return {
          sender: m.sender,
          label: m.sender === 'admin' ? (m.sender_name || cfg.shopName || 'Goince')
            : m.sender === 'bot' ? (m.sender_name || cfg.autoReplyName || 'অটো রিপ্লাই')
            : m.sender === 'system' ? 'System'
              : (conversation.customer_name || 'Guest'),
          text,
          createdAt: m.created_at ? new Date(m.created_at).toISOString() : null,
        };
      });
      postShopEmailWebhook({
        type: 'transcript',
        to,
        shopName: cfg.shopName,
        customerName: conversation.customer_name || 'Guest',
        conversationId: conversation.id,
        truncated: all.length > messages.length,
        messages,
      });
    } catch (e) {
      console.error('Chat service: transcript failed:', e && e.message);
    }
  }
  // Owner-written FAQ (widget home). Best-effort: a DB without the
  // table yet simply shows no FAQ.
  async function listFaqs(onlyEnabled) {
    try {
      const [rows] = await db.query(
        'SELECT id, question, answer, sort_order, enabled FROM chat_faqs ORDER BY sort_order ASC, id ASC');
      const clean = (rows || []).map((r) => ({
        id: r.id,
        question: chatConfig.cleanText(r.question, 255),
        answer: chatConfig.cleanText(r.answer, 2000),
        sort_order: Number(r.sort_order) || 0,
        enabled: r.enabled === undefined ? true : !!Number(r.enabled),
      })).filter((r) => r.question && r.answer);
      return onlyEnabled ? clean.filter((r) => r.enabled) : clean;
    } catch (e) {
      return [];
    }
  }
  async function publicConfig(cfg, presence) {
    const brand = chatBranding.brandingPayload(cfg);
    return {
      shopName: cfg.shopName,
      // Branding (feat/chat-2fa-logo): widget header logo + name.
      // brandName is the widget display name (custom brand name, or
      // the shop name when not customised); logoUrl is on this
      // service's origin, null = default mark.
      brandName: brand.widgetName,
      logoUrl: brand.logoUrl,
      branding: brand,
      greeting: chatConfig.substituteVariables(cfg.greeting, cfg, {}),
      // Optional per-page greetings (blank falls back to greeting).
      greetings: {
        product: cfg.greetingProduct
          ? chatConfig.substituteVariables(cfg.greetingProduct, cfg, {}) : null,
        cart: cfg.greetingCart
          ? chatConfig.substituteVariables(cfg.greetingCart, cfg, {}) : null,
        checkout: cfg.greetingCheckout
          ? chatConfig.substituteVariables(cfg.greetingCheckout, cfg, {}) : null,
      },
      awayMessage: presence.holiday && cfg.holidayMessage
        ? cfg.holidayMessage : cfg.awayMessage,
      holiday: !!presence.holiday,
      expectedReply: cfg.expectedReply,
      quickChips: (cfg.quickChips || []).map((c) => chatConfig.substituteVariables(c, cfg, {})),
      widgetLanguage: cfg.widgetLanguage,
      online: presence.online,
      withinHours: presence.withinHours,
      // Phase 2 widget features (all owner-controlled in Settings).
      // One invitation bubble only (merged): the old Attention
      // grabber settings fold into Proactive so an owner who only
      // enabled Attention keeps the same bubble, text and delay.
      proactive: {
        enabled: !!cfg.proactiveEnabled || !!cfg.attentionEnabled,
        message: chatConfig.substituteVariables(
          cfg.proactiveEnabled ? cfg.proactiveMessage
            : (cfg.attentionEnabled ? (cfg.attentionText || cfg.proactiveMessage) : cfg.proactiveMessage), cfg, {}),
        productMessage: chatConfig.substituteVariables(cfg.proactiveProductMessage, cfg, {}),
        delaySeconds: cfg.proactiveEnabled ? cfg.proactiveDelaySeconds
          : (cfg.attentionEnabled && cfg.attentionDelaySeconds != null
            ? cfg.attentionDelaySeconds : cfg.proactiveDelaySeconds),
        animation: cfg.attentionAnimation !== false,
      },
      faqs: cfg.faqEnabled ? (await listFaqs(true)).map((f) => ({ id: f.id, question: f.question, answer: f.answer })) : [],
      csatEnabled: !!cfg.csatEnabled && cfg.chatRatingEnabled !== false,
      // Improvements: queue position, callback form, CSAT reason
      // chips (fixed keys; widget labels them in its language).
      queuePositionEnabled: cfg.queuePositionEnabled !== false,
      callback: { enabled: cfg.callbackEnabled !== false, online: !!presence.online },
      csatReasonsEnabled: cfg.csatReasonsEnabled !== false,
      uploadsEnabled: !!cfg.uploadsEnabled && cfg.fileUploadEnabled !== false,
      uploadMaxMb: cfg.uploadMaxMb,
      photoMaxMb: cfg.uploadMaxMb,
      videoUploadEnabled: cfg.videoUploadEnabled !== false,
      videoMaxMb: cfg.videoMaxMb || 200,
      audioMaxMb: cfg.audioMaxMb || 50,
      fileMaxMb: cfg.fileMaxMb || 100,
      orderLookupEnabled: !!cfg.orderLookupEnabled,
      // Auto reply (feat/chat-auto-reply): owner labels for the
      // bot bubble + Human Support button in the widget.
      autoReply: {
        enabled: cfg.autoReplyEnabled !== false,
        name: cfg.autoReplyName || 'অটো রিপ্লাই',
        humanLabel: cfg.autoReplyHumanLabel || 'মানব সাপোর্ট',
      },
      // Order-from-chat + follow-up (feat/chat-advanced).
      chatOrder: { enabled: cfg.chatOrderEnabled !== false },
      followUp: {
        enabled: cfg.followUpEnabled !== false,
        browseDelaySeconds: cfg.followUpBrowseDelaySeconds || 45,
        browseMessage: chatConfig.substituteVariables(cfg.followUpBrowseMessage || '', cfg, {}),
      },
      // Departments (tawk parity): the picker shows only when the
      // owner turned it on AND departments exist.
      departments: {
        enabled: cfg.departmentsEnabled === true,
        pickerEnabled: cfg.departmentsEnabled === true && !!cfg.departmentPickerEnabled,
        list: cfg.departmentsEnabled === true && cfg.departmentPickerEnabled
          ? (await listDepartments(true)).map((d) => ({ id: d.id, name: d.name }))
          : [],
      },
      // Triggers: enabled rules only; the widget fires each once
      // per session. Message variables are substituted here.
      triggers: (await listTriggers(true)).map((t) => ({
        id: t.id,
        conditionType: t.conditionType,
        conditionValue: t.conditionValue,
        message: chatConfig.substituteVariables(t.message, cfg, {}),
      })),
      typingPreviewEnabled: cfg.typingPreviewEnabled !== false && cfg.visitorTypingShown !== false,
      // Knowledge Base (PR 2): widget FAQ area links to the public
      // help page on this service when articles are published.
      help: await (async () => {
        if (cfg.kbEnabled === false) return { enabled: false, url: null, articleCount: 0 };
        const articles = await listKbArticles(true);
        return {
          enabled: articles.length > 0,
          url: articles.length ? '/help' : null,
          articleCount: articles.length,
        };
      })(),
      // Widget appearance (PR 2): colour theme, position, country
      // rule, attention grabber. Language rides widgetLanguage above.
      widget: {
        theme: tawk.cleanWidgetTheme(cfg.widgetTheme),
        themeColor: tawk.widgetThemeColor(cfg.widgetTheme, cfg.widgetThemeColor),
        position: tawk.cleanWidgetPosition(cfg.widgetPosition),
        countryMode: tawk.cleanCountryMode(cfg.widgetCountryMode),
        countries: tawk.cleanCountryCodes(cfg.widgetCountries),
        // Merged into proactive above; kept disabled for old
        // cached widget scripts so the bubble never shows twice.
        attention: { enabled: false, text: '', animation: cfg.attentionAnimation !== false, delaySeconds: 0 },
      },
      // Auto-open minimized widget on a new agent message (owner
      // toggle, default ON) + the per-event sounds the widget
      // plays. A built-in selection ships its note pattern; an
      // uploaded selection ships the public sound-file URL (the
      // stored name is unguessable; the console copy stays
      // signed-in only). A deleted upload falls back to default.
      booking: { enabled: !!cfg.bookingEnabled, days: cfg.bookingDays || [], times: cfg.bookingTimes || [] },
      allowedDomains: cfg.allowedDomains || [],
      suggestedMessages: (cfg.suggestedMessages || []).slice(0, 4),
      propertyActive: cfg.propertyActive !== false,
      // Full OFF also turns calls off for the widget, even if
      // the Calls switch itself is still on.
      callsEnabled: cfg.callsEnabled !== false && cfg.propertyActive !== false,
      whatsapp: {
        enabled: cfg.whatsappButtonEnabled !== false,
        number: cfg.whatsappNumber || '',
      },
      screenShareEnabled: cfg.screenShareEnabled !== false,
      callSettings: chatCalls.publicCallSettings(cfg),
      feedback: { enabled: cfg.feedbackEnabled !== false, url: '/feedback' },
      autoOpenEnabled: cfg.autoOpenEnabled !== false,
      sounds: await widgetSoundPayload(cfg),
      // Widget behaviour + content (PR 3).
      behavior: {
        statusEnabled: cfg.widgetStatusEnabled !== false,
        hideWhenOffline: !!cfg.hideWidgetWhenOffline,
        hideOnLoadDesktop: !!cfg.hideOnLoadDesktop,
        hideOnLoadMobile: !!cfg.hideOnLoadMobile,
        estimatedWaitEnabled: cfg.estimatedWaitEnabled !== false,
        visitorSoundEnabled: cfg.visitorSoundEnabled !== false,
        messagePreviewDesktop: cfg.messagePreviewDesktop !== false,
        messagePreviewMobile: cfg.messagePreviewMobile !== false,
        agentTypingShown: cfg.agentTypingShown !== false,
        visitorTypingShown: cfg.visitorTypingShown !== false,
        tabTitleNotification: cfg.tabTitleNotification !== false,
        emojiEnabled: cfg.emojiEnabled !== false,
        fileUploadEnabled: cfg.fileUploadEnabled !== false,
        chatRatingEnabled: cfg.chatRatingEnabled !== false,
        emailTranscriptEnabled: cfg.emailTranscriptEnabled !== false,
        clickAction: cfg.widgetClickAction || 'maximize',
        directChatUrl: '/chat',
      },
      content: {
        onlineText: cfg.onlineText, awayText: cfg.awayText, offlineText: cfg.offlineText,
        homeHeading: cfg.homeHeading || '', homeText: cfg.homeText || '',
        cardKb: cfg.cardKbEnabled !== false, cardChat: cfg.cardChatEnabled !== false,
        cardPrevious: cfg.cardPreviousEnabled !== false,
        preChat: {
          name: !!cfg.preChatName, nameRequired: !!cfg.preChatNameRequired,
          phone: !!cfg.preChatPhone, phoneRequired: !!cfg.preChatPhoneRequired,
          email: !!cfg.preChatEmail, emailRequired: !!cfg.preChatEmailRequired,
          department: !!cfg.preChatDepartment, departmentRequired: !!cfg.preChatDepartmentRequired,
          message: !!cfg.preChatMessage, messageRequired: !!cfg.preChatMessageRequired,
        },
        offlineForm: {
          name: !!cfg.offlineName, nameRequired: !!cfg.offlineNameRequired,
          phone: !!cfg.offlinePhone, phoneRequired: !!cfg.offlinePhoneRequired,
          email: !!cfg.offlineEmail, emailRequired: !!cfg.offlineEmailRequired,
          message: !!cfg.offlineMessage, messageRequired: !!cfg.offlineMessageRequired,
        },
        consentEnabled: !!cfg.consentEnabled, consentText: cfg.consentText,
      },
    };
  }
  async function widgetSoundPayload(cfg) {
    const uploaded = await listUploadedSounds().catch(() => []);
    const resolve = (selection, fallback) => {
      if (selection === 'none') return { selection: 'none' };
      if (String(selection || '').startsWith('upload:')) {
        const found = uploaded.find((u) => u.selection === selection);
        if (found) return { selection, url: '/sounds/file/' + found.storedName };
        selection = fallback;
      }
      const id = String(selection || fallback).replace('builtin:', '');
      const builtin = chatSounds.BUILTIN_SOUNDS.find((b) => b.id === id)
        || chatSounds.BUILTIN_SOUNDS.find((b) => b.id === String(fallback).replace('builtin:', ''));
      return builtin
        ? { selection: 'builtin:' + builtin.id, notes: builtin.notes }
        : { selection: 'none' };
    };
    return {
      enabled: cfg.soundsEnabled !== false,
      volume: Math.min(100, Math.max(0, Number(cfg.soundVolume) || 0)),
      widget: resolve(cfg.widgetSound, chatSounds.DEFAULT_WIDGET_SOUND),
      sent: resolve(cfg.sentSound, chatSounds.DEFAULT_SENT_SOUND),
    };
  }

  // ---------- automatic replies (feat/chat-auto-reply) ----------
  // Knowledge engine (lib/chat-auto-reply.js) over LIVE shop data:
  // products/delivery/payment/contact come from the shop's
  // secret-guarded POST /api/chat/knowledge (never the shop DB),
  // cached ~60s so a price/stock change shows within a minute
  // without a shop query per customer message. The bot answers
  // only while NO agent has joined and the customer has not asked
  // for a human; Join stops it at once. Bot messages are stored
  // with sender='bot' and the owner's bot name as sender_name, so
  // widget + console label them clearly and they can never be
  // mistaken for an agent (or trigger the bot itself — only
  // customer text messages are ever answered).
  const KNOWLEDGE_CACHE_MS = (options && options.knowledgeCacheMs) || 60 * 1000;
  let knowledgeCache = { at: 0, data: null };
  let knowledgePromise = null;
  async function fetchShopKnowledge() {
    if (knowledgeCache.data && Date.now() - knowledgeCache.at < KNOWLEDGE_CACHE_MS) {
      return knowledgeCache.data;
    }
    if (knowledgePromise) return knowledgePromise;
    knowledgePromise = (async () => {
      try {
        const shopFetch = opts.shopFetch || fetch;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        let data = null;
        try {
          const shopRes = await shopFetch((opts.shopApiUrl || 'https://goince.com') + '/api/chat/knowledge', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
              'X-Chat-Service-Secret': effectiveServiceSecret(),
            },
            body: '{}',
            signal: controller.signal,
          });
          if (shopRes && shopRes.ok) data = await shopRes.json().catch(() => null);
        } finally { clearTimeout(timer); }
        const cleaned = autoReply.cleanKnowledge(data);
        if (cleaned) {
          knowledgeCache = { at: Date.now(), data: cleaned };
          return cleaned;
        }
      } catch (e) { /* shop unreachable — no knowledge */ }
      // Shop unreachable / bad payload: NO stale prices. The
      // engine answers only what config/FAQ prove, and otherwise
      // sends the fallback + Human Support button.
      return null;
    })().finally(() => { knowledgePromise = null; });
    return knowledgePromise;
  }
  // Shared order-status lookup (widget button + bot): shop API
  // only, exact order+phone match, null for every other outcome.
  async function lookupOrderStatus(orderNumber, phone) {
    const shopFetch = opts.shopFetch || fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let data = null;
    try {
      const shopRes = await shopFetch((opts.shopApiUrl || 'https://goince.com') + '/api/chat/order-status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Chat-Service-Secret': effectiveServiceSecret(),
        },
        body: JSON.stringify({ orderNumber, phone }),
        signal: controller.signal,
      });
      if (shopRes && shopRes.ok) data = await shopRes.json().catch(() => null);
    } catch (e) { data = null; } finally { clearTimeout(timer); }
    if (!data || !data.found) return null;
    return {
      id: Number(data.order && data.order.id) || Number(orderNumber),
      status: chatConfig.cleanText(data.order && data.order.status, 50) || 'Pending',
      estimate: chatConfig.cleanText(data.order && data.order.estimate, 200) || null,
      placedAt: chatConfig.cleanText(data.order && data.order.placedAt, 30) || null,
    };
  }
  // Order-from-chat (feat/chat-advanced): forward the COD form to
  // the shop's secret-guarded create-order API. The shop computes
  // every amount from live rows; this service never touches the
  // shop DB. Returns {ok, order|error, code, status}.
  async function createShopOrder(payload) {
    const shopFetch = opts.shopFetch || fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const shopRes = await shopFetch((opts.shopApiUrl || 'https://goince.com') + '/api/chat/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Chat-Service-Secret': effectiveServiceSecret(),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const data = shopRes ? await shopRes.json().catch(() => null) : null;
      if (data && data.ok && data.order) return { ok: true, order: data.order, duplicate: !!data.duplicate };
      return {
        ok: false,
        status: shopRes ? shopRes.status : 502,
        code: (data && data.code) || 'failed',
        error: (data && data.error) || 'The order could not be placed. Please try again.',
      };
    } catch (e) {
      return { ok: false, status: 502, code: 'shop-unreachable', error: 'The order could not be placed right now. Please try again in a moment.' };
    } finally { clearTimeout(timer); }
  }
  async function updateBotState(conversation, fields) {
    Object.assign(conversation, fields);
    try {
      await db.query(
        'UPDATE chat_conversations SET human_requested = ?, bot_failures = ?, bot_handled = ?, last_message_at = NOW() WHERE id = ?',
        [Number(conversation.human_requested || 0),
          Number(conversation.bot_failures || 0),
          Number(conversation.bot_handled || 0),
          conversation.id]);
    } catch (e) { /* columns not migrated yet — bot still answered */ }
  }
  // Mark waiting-for-human: amber row + continuous ring until an
  // agent joins (existing ring), a system line in the console
  // thread (event_type keeps it out of the widget/transcript),
  // and the away-alert email when nobody is in the console.
  // Idempotent: a second tap / second escalation adds nothing.
  async function escalateToHuman(conversation, reason, previewText) {
    if (Number(conversation.human_requested || 0)) return false;
    conversation.human_requested = 1;
    conversation.bot_handled = 0;
    try {
      await db.query(
        'UPDATE chat_conversations SET human_requested = 1, human_requested_at = NOW(), bot_handled = 0, last_message_at = NOW() WHERE id = ?',
        [conversation.id]);
    } catch (e) { /* columns not migrated yet */ }
    try {
      await insertChatMessage(conversation.id, 'system',
        reason === 'auto-escalate'
          ? 'Auto reply could not answer — human support requested'
          : reason === 'call-request'
            ? 'Customer started a voice/video call — answer from the chat thread'
            : 'Customer requested human support',
        null, 'human-requested');
    } catch (e) { /* the flag itself already landed */ }
    maybeSendAwayAlert(conversation,
      previewText || 'Customer requested human support').catch(() => { /* logged inside */ });
    return true;
  }
  // Bot spam safeguards: at most 30 bot replies per conversation
  // per hour, and the identical question inside 20 seconds is not
  // answered twice (the first answer is already on screen). The
  // customer's own send rate limit still applies on top.
  const botReplyLog = new Map(); // conversationId -> [timestamps]
  const lastOrderKeyByConv = new Map(); // conversationId -> last order idempotency key
  const lastBotQuestion = new Map(); // conversationId -> {text, at}
  const BOT_DUPLICATE_MS = (options && options.botDuplicateMs) || 20 * 1000;
  function botRateAllowed(conversationId, text) {
    const now = Date.now();
    const log = (botReplyLog.get(conversationId) || [])
      .filter((t) => now - t < 60 * 60 * 1000);
    botReplyLog.set(conversationId, log);
    if (log.length >= 30) return false;
    const last = lastBotQuestion.get(conversationId);
    if (last && last.text === text && now - last.at < BOT_DUPLICATE_MS) return false;
    return true;
  }
  function botRateCommit(conversationId, text) {
    const log = botReplyLog.get(conversationId) || [];
    log.push(Date.now());
    botReplyLog.set(conversationId, log.slice(-40));
    lastBotQuestion.set(conversationId, { text, at: Date.now() });
  }
  // Answer one customer text message if the bot is in charge of
  // this chat. Returns { handled, answered, escalated, message,
  // showHumanButton } — handled=false means the bot stayed out
  // (off / joined / human requested / blocked / closed / rate
  // limit / nothing to answer) and the old human flow applies.
  async function maybeAutoReply(conversation, customerText, cfgIn) {
    const idle = { handled: false, answered: false, escalated: false, message: null, showHumanButton: false };
    try {
      const cfg = cfgIn || await getConfig();
      if (cfg.autoReplyEnabled === false) return idle;
      // Fresh row: an agent may have joined (or the customer may
      // have asked for a human) while this message was in flight.
      const fresh = await getConversationById(conversation.id).catch(() => null);
      const conv = fresh || conversation;
      if (isClosedConversation(conv) || Number(conv.blocked || 0)) return idle;
      if (!isUnjoinedRow(conv)) return idle; // agent joined — bot stops
      // Human requested / escalated / agent left, but NOBODY has
      // joined yet (an agent merely viewing/seen does not join):
      // the bot still answers answerable questions so the customer
      // is not left silent while the ring sounds. It never clears
      // human_requested (ring + amber waiting stay until join) and
      // never sends another fallback/escalation in that state.
      const humanRequested = !!Number(conv.human_requested || 0);
      const text = String(customerText || '').trim();
      if (!text) return idle;
      if (!botRateAllowed(conv.id, autoReply.normalize(text))) {
        // Already answered this exact question a moment ago (or
        // the hourly cap): stay silent, but the chat counts as
        // bot-handled so the ring does not sound for a repeat.
        await updateBotState(conv, { bot_handled: humanRequested ? 0 : 1 });
        Object.assign(conversation, {
          bot_handled: humanRequested ? 0 : 1, bot_failures: conv.bot_failures,
          human_requested: conv.human_requested,
        });
        return { ...idle, handled: true, answered: true };
      }
      const [knowledge, faqs] = await Promise.all([
        fetchShopKnowledge(),
        cfg.faqEnabled ? listFaqs(true) : Promise.resolve([]),
      ]);
      // Product the customer is looking at right now, so "order
      // korte chai" / "eta kinbo" offers THAT product's card.
      const pageMatch = String(conv.current_page || conv.last_page || '')
        .match(/^\/product\/(\d+)/);
      const result = autoReply.answerQuestion({
        text,
        knowledge,
        contextProductId: pageMatch ? Number(pageMatch[1]) : null,
        cfg,
        faqs: (faqs || []).map((f) => ({
          question: f.question,
          answer: chatConfig.substituteVariables(f.answer, cfg,
            { name: conv.customer_name }),
        })),
        shopBaseUrl: String(opts.shopApiUrl || 'https://goince.com').replace(/\/+$/, ''),
      });
      if (result.skip) return idle;
      botRateCommit(conv.id, autoReply.normalize(text));
      const botName = cfg.autoReplyName || 'অটো রিপ্লাই';
      const insertBot = async (body, meta) => {
        const id = await insertChatMessage(conv.id, 'bot', body, { name: botName }, null, meta || null);
        return id ? publicMessage({
          id, sender: 'bot', message: body,
          sender_name: botName, created_at: new Date(),
          meta_json: meta ? JSON.stringify(meta) : null,
        }) : null;
      };
      // Product cards ride the bot answer only while order-from-
      // chat is on; off = plain text answer exactly as before.
      const resultMeta = (cfg.chatOrderEnabled !== false && result.cards && result.cards.length)
        ? { cards: result.cards, offerOrder: !!result.offerOrder } : null;
      // Typed "human / agent / মানুষ" — same escalation as the
      // Human Support button, with a bot acknowledgement.
      if (result.escalate) {
        if (humanRequested) return { ...idle, handled: true, answered: true };
        const message = await insertBot(result.text);
        await updateBotState(conv, { bot_failures: 0, bot_handled: 0 });
        const escalated = await escalateToHuman(conv, 'customer-requested', text);
        Object.assign(conversation, conv);
        return { handled: true, answered: true, escalated, message, showHumanButton: false };
      }
      // Order number + phone in the message: real lookup via the
      // shop API, exactly like the Track-my-order button.
      if (result.intent === 'order-lookup') {
        const order = cfg.orderLookupEnabled
          ? await lookupOrderStatus(result.orderNumber, result.phone)
          : null;
        if (order) {
          const body = autoReply.orderStatusText(order);
          const message = await insertBot(body);
          await updateBotState(conv, { bot_failures: 0, bot_handled: humanRequested ? 0 : 1 });
          Object.assign(conversation, conv);
          return { handled: true, answered: true, escalated: false, message, showHumanButton: false };
        }
        if (humanRequested) return idle;
        result.answered = false;
        result.text = 'দুঃখিত, ওই অর্ডার নম্বর ও মোবাইল নম্বরে কোনো অর্ডার পাইনি। অনুগ্রহ করে দুটোই পরীক্ষা করুন, অথবা মানব সাপোর্টে যোগাযোগ করুন।';
        result.showHumanButton = true;
      }
      // Knowledge Base (PR 2): the shop-data engine could not
      // answer — search the owner's published help articles before
      // giving up. A hit is quoted with a Bangla intro (auto
      // replies stay Bangla); no hit keeps the fallback below.
      if (!result.answered && cfg.kbEnabled !== false) {
        const kbHits = tawk.searchKbArticles(await listKbArticles(true), text, 1);
        if (kbHits.length) {
          const message = await insertBot(tawk.kbBotText(kbHits[0]));
          await updateBotState(conv, { bot_failures: 0, bot_handled: humanRequested ? 0 : 1 });
          Object.assign(conversation, conv);
          return { handled: true, answered: true, escalated: false, message, showHumanButton: false };
        }
      }
      if (result.answered) {
        const message = await insertBot(result.text, resultMeta);
        await updateBotState(conv, { bot_failures: 0, bot_handled: humanRequested ? 0 : 1 });
        Object.assign(conversation, conv);
        return { handled: true, answered: true, escalated: false, message, showHumanButton: false };
      }
      if (humanRequested) return idle; // human already coming; no fallback spam
      // Could not answer: owner's fallback message + Human Support
      // button. The second consecutive failure auto-escalates —
      // same message/button for the customer, ring for the agent.
      const failures = Number(conv.bot_failures || 0) + 1;
      const message = await insertBot(result.text || cfg.autoReplyFallback
        || 'দুঃখিত, আমি এই প্রশ্নের উত্তর দিতে পারিনি। অনুগ্রহ করে মানব সাপোর্টে যোগাযোগ করুন।');
      await updateBotState(conv, { bot_failures: failures, bot_handled: 1 });
      let escalated = false;
      if (failures >= 2) {
        escalated = await escalateToHuman(conv, 'auto-escalate', text);
      }
      Object.assign(conversation, conv);
      return {
        handled: true, answered: false, escalated, message,
        showHumanButton: !escalated,
      };
    } catch (err) {
      console.error('Chat service: auto reply failed:', err && err.message);
      return idle;
    }
  }

  // Signed-in account identity (feat/chat-account-identity), from a
  // verified shop token or the secret-guarded shop push ONLY — the
  // widget can never supply a name/photo directly. The account name
  // wins over a typed/Guest chat name (login after starting as a
  // guest updates the console on the next context push), the photo
  // path is stored exactly as validated (null clears a removed
  // photo), and a different account signing in on the same browser
  // replaces the identity — including dropping the previous
  // account's remembered phone/email from the visitor profile.
  // Guests (no user id) change nothing here and stay Guest.
  async function applyShopIdentity(conversation, shop) {
    if (!conversation || !shop || !shop.userId) return;
    const accountName = chatConfig.cleanName(shop.customerName);
    const photoPath = phase2.cleanCustomerPhotoPath(shop.customerPhotoUrl);
    const previousUserId = Number(conversation.shop_user_id || conversation.user_id) || null;
    const switchedAccount = !!(previousUserId && previousUserId !== shop.userId);
    try {
      await db.query(
        'UPDATE chat_conversations SET shop_user_id = ?, user_id = ?, '
        + 'shop_customer_photo_url = ?, '
        + 'shop_customer_name = COALESCE(?, shop_customer_name), '
        + 'customer_name = COALESCE(?, customer_name) WHERE id = ?',
        [shop.userId, shop.userId, photoPath, accountName, accountName, conversation.id]);
    } catch (e) {
      // Photo column not migrated yet — identity name still lands.
      try {
        await db.query(
          'UPDATE chat_conversations SET shop_user_id = ?, user_id = ?, '
          + 'shop_customer_name = COALESCE(?, shop_customer_name), '
          + 'customer_name = COALESCE(?, customer_name) WHERE id = ?',
          [shop.userId, shop.userId, accountName, accountName, conversation.id]);
      } catch (e2) { /* best effort — chat still works */ }
    }
    conversation.shop_user_id = shop.userId;
    conversation.user_id = shop.userId;
    conversation.shop_customer_photo_url = photoPath;
    if (accountName) {
      conversation.shop_customer_name = accountName;
      conversation.customer_name = accountName;
      // Merge into the remembered profile (never overwritten by a
      // blank): the customer is not asked for a name the shop
      // already knows, on this or future chats.
      const identifier = visitorKeyOf(conversation);
      if (identifier) {
        const existing = await loadVisitorProfile(identifier).catch(() => null);
        await saveVisitorProfile(identifier, {
          name: accountName,
          phone: switchedAccount ? null : (existing ? existing.phone : null),
          email: switchedAccount ? null : (existing ? existing.email : null),
          asked: true,
        });
      }
    }
    if (switchedAccount) {
      // The previous account's phone/email must not ride into the
      // new account's chat (console Call/WhatsApp links included).
      conversation.customer_phone = null;
      conversation.customer_email = null;
      try {
        await db.query(
          'UPDATE chat_conversations SET customer_phone = NULL, customer_email = NULL WHERE id = ?',
          [conversation.id]);
      } catch (e) { /* columns not migrated yet */ }
    }
  }
  // Customer context (Phase 2): device/browser parsed HERE from the
  // request UA; page title/referrer/visit count reported by the
  // widget (display-only); country/city + signed-in customer +
  // recent orders ONLY from a shop-signed token verified with the
  // shared secret — a visitor can never inject another customer's
  // orders. Everything is best-effort so an unmigrated DB still
  // chats.
  async function saveContext(conversation, req, body) {
    const b = body || {};
    const ua = String(req.headers['user-agent'] || '').slice(0, 500);
    const parsed = phase2.parseUserAgent(ua);
    const pageTitle = chatConfig.cleanText(b.pageTitle || b.page_title, 255) || null;
    let referrer = chatConfig.cleanText(b.referrer, 500) || null;
    if (referrer) referrer = referrer.split(/[?#]/)[0].slice(0, 500) || null;
    const visitCount = Math.min(100000, Math.max(0, parseInt(b.visitCount, 10) || 0));
    // Visitor language/timezone (display-only context, validated
    // to plain shapes — never trusted for anything else).
    const visitorLanguage = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(String(b.language || ''))
      ? String(b.language).slice(0, 35) : null;
    const visitorTimezone = /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$/.test(String(b.timezone || ''))
      ? String(b.timezone).slice(0, 64) : null;
    if (visitorLanguage || visitorTimezone) {
      try {
        await db.query(
          'UPDATE chat_conversations SET visitor_language = COALESCE(?, visitor_language), visitor_timezone = COALESCE(?, visitor_timezone) WHERE id = ?',
          [visitorLanguage, visitorTimezone, conversation.id]);
      } catch (e) { /* columns not migrated yet */ }
    }
    let firstSeenAt = null;
    const firstSeenMs = Number(b.firstSeenAt);
    if (Number.isFinite(firstSeenMs) && firstSeenMs > 0 && firstSeenMs <= Date.now()) {
      firstSeenAt = new Date(firstSeenMs);
    }
    // Visited-pages trail (console redesign): shop paths + titles
    // the widget recorded before/during the chat. Cleaned + merged
    // + capped in lib/chat-console-ui (paths only, no query strings,
    // last 10). Best-effort like every other context field.
    if (Array.isArray(b.visitedPages) && b.visitedPages.length) {
      try {
        const merged = consoleUi.mergeVisitedPages(
          consoleUi.parseVisitedPages(conversation.visited_pages_json),
          b.visitedPages);
        if (merged.length) {
          await db.query('UPDATE chat_conversations SET visited_pages_json = ? WHERE id = ?',
            [JSON.stringify(merged), conversation.id]);
          conversation.visited_pages_json = JSON.stringify(merged);
        }
      } catch (e) { /* column not migrated yet */ }
    }
    let shop = null;
    const tokenPayload = phase2.verifyContextToken(b.contextToken, effectiveServiceSecret());
    if (tokenPayload) shop = phase2.cleanShopContext(tokenPayload);
    try {
      await db.query(
        `UPDATE chat_conversations SET
           user_agent = COALESCE(?, user_agent), device = COALESCE(?, device),
           browser = COALESCE(?, browser), page_title = COALESCE(?, page_title),
           referrer = COALESCE(?, referrer),
           visit_count = GREATEST(COALESCE(visit_count, 0), ?),
           first_seen_at = COALESCE(first_seen_at, ?)
         WHERE id = ?`,
        [ua || null, parsed.device, parsed.browser, pageTitle, referrer,
          visitCount, firstSeenAt, conversation.id]);
    } catch (e) { /* columns not migrated yet */ }
    if (shop) {
      try {
        await db.query(
          `UPDATE chat_conversations SET
             country = COALESCE(?, country), city = COALESCE(?, city),
             country_code = COALESCE(?, country_code),
             shop_user_id = COALESCE(?, shop_user_id),
             shop_customer_name = COALESCE(?, shop_customer_name),
             shop_context_json = ?, shop_context_at = NOW(),
             user_id = COALESCE(?, user_id)
           WHERE id = ?`,
          [shop.country, shop.city, shop.countryCode, shop.userId, shop.customerName,
            JSON.stringify({
              customerName: shop.customerName,
              customerPhotoUrl: shop.customerPhotoUrl || null,
              orders: shop.orders,
            }),
            shop.userId, conversation.id]);
      } catch (e) { /* columns not migrated yet */ }
    }
    await applyShopIdentity(conversation, shop);
    return shop;
  }
  // Save name/phone/email to BOTH the current conversation (what
  // the agent sees now, incl. Call/WhatsApp links) and the
  // remembered visitor profile (what every future chat inherits,
  // so the customer is never asked again). Blank fields never
  // overwrite a known value — Edit corrects details by sending the
  // new value; clearing a field keeps the old one. A skip
  // (skipped:true) records profile_asked so the ask never repeats.
  async function saveProfile(conversation, body) {
    const name = chatConfig.cleanName(body && (body.customer_name || body.name));
    const phone = chatConfig.cleanPhone(body && body.phone);
    const email = chatConfig.cleanEmail(body && body.email);
    const skipped = !!(body && (body.skipped === true || body.skipped === '1'
      || body.profile_skipped === true || body.profile_skipped === '1'));
    if (!name && !phone && !email && !skipped) return conversation;
    const identifier = visitorKeyOf(conversation);
    if (identifier) {
      const existing = await loadVisitorProfile(identifier).catch(() => null);
      await saveVisitorProfile(identifier, {
        name: name || (existing && existing.name) || null,
        phone: phone || (existing && existing.phone) || null,
        email: email || (existing && existing.email) || null,
        asked: true,
      });
    }
    if (name || phone || email) {
      try {
        await db.query(
          'UPDATE chat_conversations SET customer_name = COALESCE(?, customer_name), customer_phone = COALESCE(?, customer_phone), customer_email = COALESCE(?, customer_email) WHERE id = ?',
          [name, phone, email, conversation.id]);
        if (name) conversation.customer_name = name;
        if (phone) conversation.customer_phone = phone;
        if (email) conversation.customer_email = email;
      } catch (e) { /* columns not migrated yet */ }
    }
    return conversation;
  }

  // Customer send rate limit (in-memory, per identifier + per IP).
  // Peek/commit: a refused attempt (blocked, link-filtered, or the
  // OTHER bucket full) must not eat the customer's quota, so checks
  // never increment — only a send that actually goes ahead commits.
  const sendCounts = new Map(); // identifier -> { count, resetAt }
  const ipSendCounts = new Map(); // ip hash -> { count, resetAt }
  function pruneCounts(map) {
    if (map.size < 5000) return;
    const now = Date.now();
    for (const [k, v] of map) if (now >= v.resetAt) map.delete(k);
  }
  function bucketAllows(map, key, limit) {
    const entry = map.get(key);
    return !entry || Date.now() >= entry.resetAt || entry.count < limit;
  }
  function bucketCommit(map, key, windowMs) {
    pruneCounts(map);
    const now = Date.now();
    const entry = map.get(key);
    if (!entry || now >= entry.resetAt) map.set(key, { count: 1, resetAt: now + windowMs });
    else entry.count += 1;
  }
  function sendAllowed(identifier, ipHash) {
    return bucketAllows(sendCounts, identifier, CUSTOMER_SEND_LIMIT)
      && bucketAllows(ipSendCounts, ipHash, IP_SEND_LIMIT);
  }
  function sendCommit(identifier, ipHash) {
    bucketCommit(sendCounts, identifier, 60 * 1000);
    bucketCommit(ipSendCounts, ipHash, 60 * 1000);
  }
  // Generic fixed-window limiter for Phase 2 actions (uploads,
  // order-status lookups) — separate buckets per action + key.
  const actionCounts = new Map();
  function actionAllowed(bucket, key, limit) {
    return bucketAllows(actionCounts, bucket + ':' + key, limit);
  }
  function actionCommit(bucket, key, windowMs) {
    bucketCommit(actionCounts, bucket + ':' + key, windowMs);
  }

  // ---------- uploads (Phase 2, no new dependency) ----------
  const uploadDir = opts.uploadDir || path.join(__dirname, '..', 'chat-uploads');
  try { fs.mkdirSync(uploadDir, { recursive: true }); } catch (e) { /* surfaced on first upload */ }
  // ---------- auto-clear / retention (feat/chat-batch3) ----------
  // Closed chats older than the owner's retention setting (default
  // 30 days; 7/30/90/Forever in console Settings) are deleted with
  // their messages + uploaded files; open chats are never deleted
  // and block records are kept (lib/chat-retention.js). Runs once
  // shortly after boot and then daily. Timers are unref'd so they
  // never keep a process (or a test) alive; on a host that restarts
  // the app often, the boot run is the one that matters. Counts
  // only are logged, and the last run is stamped into config so
  // Settings can show last/next cleanup honestly.
  let retentionRunning = false;
  async function runRetentionNow(now) {
    if (retentionRunning) return { deleted: 0, skipped: 'already-running' };
    retentionRunning = true;
    try {
      const cfg = await getConfig(true);
      const result = await chatRetention.runRetentionCleanup({
        db, uploadDir, retentionDays: cfg.retentionDays, now,
      });
      try {
        await updateConfig({
          lastRetentionCleanupAt: now ? new Date(now).getTime() : Date.now(),
          lastRetentionDeleted: result.deleted || 0,
        });
      } catch (e) { /* stamp is display-only; cleanup already ran */ }
      return result;
    } catch (e) {
      console.error('Chat service: retention cleanup failed:', e && e.message);
      return { deleted: 0, skipped: 'failed' };
    } finally {
      retentionRunning = false;
    }
  }
  // Abandoned-chat follow-up (feat/chat-advanced): ONE gentle bot
  // reminder when a customer asked for a human (or the bot could
  // not answer twice) and nobody has joined within the owner's
  // delay. Claim-first stamp (followup_sent_at) so it can never
  // repeat for the same wait; a new human request after an agent
  // joined+left can earn one more after 24h. Never on closed /
  // blocked / joined chats, never when the owner turned it off.
  // If the customer was viewing a product, the reminder carries
  // that product's order card.
  let followUpRunning = false;
  async function runFollowUpNow(now) {
    if (followUpRunning) return { sent: 0, skipped: 'already-running' };
    followUpRunning = true;
    let sent = 0;
    try {
      const cfg = await getConfig();
      if (cfg.followUpEnabled === false) return { sent: 0, skipped: 'off' };
      const nowMs = now ? new Date(now).getTime() : Date.now();
      const delayMs = (cfg.followUpDelayMinutes || 3) * 60 * 1000;
      const rows = await listConversations({ status: 'open' }).catch(() => []);
      for (const conv of rows) {
        if (sent >= 10) break; // one sweep never runs away
        if (isClosedConversation(conv) || Number(conv.blocked || 0)) continue;
        if (!isUnjoinedRow(conv)) continue;
        if (!Number(conv.human_requested || 0)) continue;
        const askedAt = conv.human_requested_at
          ? new Date(conv.human_requested_at).getTime()
          : new Date(conv.last_message_at || conv.created_at || 0).getTime();
        if (!askedAt || nowMs - askedAt < delayMs) continue;
        const lastFollow = conv.followup_sent_at
          ? new Date(conv.followup_sent_at).getTime() : 0;
        if (lastFollow && nowMs - lastFollow < 24 * 60 * 60 * 1000) continue;
        // Claim first: only the sweep that stamps the row sends.
        let claimed = false;
        try {
          const [result] = await db.query(
            `UPDATE chat_conversations SET followup_sent_at = NOW()
              WHERE id = ? AND (followup_sent_at IS NULL
                OR followup_sent_at < DATE_SUB(NOW(), INTERVAL 24 HOUR))`,
            [conv.id]);
          claimed = Number(result.affectedRows || 0) > 0;
        } catch (e) { claimed = false; }
        if (!claimed) continue;
        let meta = null;
        if (cfg.chatOrderEnabled !== false) {
          const m = String(conv.current_page || conv.last_page || '')
            .match(/^\/product\/(\d+)/);
          if (m) {
            const knowledge = await fetchShopKnowledge().catch(() => null);
            const product = knowledge
              ? knowledge.products.find((x) => Number(x.id) === Number(m[1])) : null;
            if (product && (product.stock === null || product.stock > 0)) {
              meta = {
                cards: [autoReply.productCard(product, knowledge,
                  String(opts.shopApiUrl || 'https://goince.com').replace(/\/+$/, ''))],
                offerOrder: true,
              };
            }
          }
        }
        const text = chatConfig.substituteVariables(
          cfg.followUpMessage || '', cfg, { name: conv.customer_name });
        const botName = cfg.autoReplyName || 'অটো রিপ্লাই';
        const id = await insertChatMessage(conv.id, 'bot', text, { name: botName }, null, meta)
          .catch(() => null);
        if (id) {
          sent += 1;
          try {
            await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [conv.id]);
          } catch (e) { /* message already landed */ }
        }
      }
      return { sent };
    } catch (err) {
      console.error('Chat service: follow-up sweep failed:', err && err.message);
      return { sent, skipped: 'failed' };
    } finally {
      followUpRunning = false;
    }
  }
  app.chatRetentionRun = runRetentionNow;
  app.chatScheduledRun = runScheduledNow;
  app.chatFollowUpRun = runFollowUpNow;
  if (!opts.disableFollowUpTimer) {
    const followUpTimer = setInterval(
      () => { runFollowUpNow().catch(() => {}); }, opts.followUpIntervalMs || 60 * 1000);
    if (followUpTimer.unref) followUpTimer.unref();
  }
  if (!opts.disableScheduledTimer) {
    const scheduledBoot = setTimeout(() => { runScheduledNow().catch(() => {}); },
      opts.scheduledBootDelayMs === undefined ? 20000 : opts.scheduledBootDelayMs);
    if (scheduledBoot.unref) scheduledBoot.unref();
    const scheduledTimer = setInterval(
      () => { runScheduledNow().catch(() => {}); }, opts.scheduledIntervalMs || 60 * 1000);
    if (scheduledTimer.unref) scheduledTimer.unref();
  }
  if (!opts.disableRetentionTimer) {
    const bootTimer = setTimeout(() => { runRetentionNow().catch(() => {}); },
      opts.retentionBootDelayMs === undefined ? 30000 : opts.retentionBootDelayMs);
    if (bootTimer.unref) bootTimer.unref();
    const dailyTimer = setInterval(() => { runRetentionNow().catch(() => {}); },
      opts.retentionIntervalMs || 24 * 60 * 60 * 1000);
    if (dailyTimer.unref) dailyTimer.unref();
  }
  // Client-inactivity auto-close: its OWN timer, independent of
  // traffic and of the retention timer (it used to live inside
  // the retention block, so disabling retention silently
  // disabled auto-close, and it never ran at boot — after a
  // restart an already-idle chat waited for traffic). Runs once
  // shortly after boot, then every minute; the sweep itself
  // throttles to once a minute and is also lazy-triggered by
  // widget/console traffic. unref'd so it never keeps a process
  // (or a test) alive. opts.disableAutoCloseTimer is for tests.
  if (!opts.disableAutoCloseTimer) {
    const autoCloseBoot = setTimeout(
      () => { maybeAutoCloseInactive().catch(() => {}); },
      opts.autoCloseBootDelayMs === undefined ? 30000 : opts.autoCloseBootDelayMs);
    if (autoCloseBoot.unref) autoCloseBoot.unref();
    const inactivityTimer = setInterval(
      () => { maybeAutoCloseInactive().catch(() => {}); },
      opts.autoCloseIntervalMs || 60 * 1000);
    if (inactivityTimer.unref) inactivityTimer.unref();
  }
  // Parse + validate + store one uploaded file; returns the message
  // attachment metadata, or throws {status, message} for the route
  // to render as a plain notice. Type comes from magic bytes only.
  // Per-type caps (feat/chat-batch3): photo / video / voice-audio /
  // PDF-file, equal on the widget and console sides, owner-lowerable
  // in Settings. Defaults are the maximums (25 / 200 / 50 / 100 MB).
  function uploadCapsMb(cfg) {
    return {
      image: cfg.uploadMaxMb || 25,
      video: cfg.videoMaxMb || 200,
      audio: cfg.audioMaxMb || 50,
      pdf: cfg.fileMaxMb || 100,
      file: cfg.fileMaxMb || 100,
    };
  }
  function uploadCapsText(cfg) {
    const caps = uploadCapsMb(cfg);
    return 'Maximum size is ' + caps.image + ' MB for photos, '
      + caps.video + ' MB for video, ' + caps.audio
      + ' MB for voice notes and ' + caps.pdf + ' MB for PDF files.';
  }
  function uploadParseCapBytes(cfg) {
    const caps = uploadCapsMb(cfg);
    const kinds = [caps.image, caps.audio, caps.pdf];
    if (cfg.videoUploadEnabled !== false) kinds.push(caps.video);
    return Math.max(...kinds) * 1024 * 1024;
  }
  async function receiveUpload(req, cfg) {
    // The multipart cap must fit the largest allowed kind; each
    // kind's own cap is enforced exactly after sniffing, so a big
    // photo cannot ride in under the video cap (or vice versa).
    // The parser buffers in memory up to this cap and stops storing
    // beyond it — with the default 200 MB video cap that is the
    // documented memory bound per upload.
    const parseCap = uploadParseCapBytes(cfg);
    let parsed;
    try {
      parsed = await phase2.parseMultipart(req, parseCap + 64 * 1024);
    } catch (e) {
      if (e && e.status === 413) {
        e.message = 'That file is too large. ' + uploadCapsText(cfg);
      }
      throw e;
    }
    if (!parsed.file || !parsed.file.data.length) {
      const err = new Error('Please choose a photo, video, PDF or voice note to send.');
      err.status = 400;
      throw err;
    }
    return storeUploadedFile(parsed.file.data, parsed.file.filename, parsed.fields, cfg);
  }
  // JSON twin of receiveUpload (attach-json): { fileName, dataBase64,
  // voice, message }. Same validation/storage below; only the wire
  // format differs. Base64 is validated strictly — garbage is a plain
  // 400, never a crash or a silently truncated file.
  async function receiveJsonUpload(body, cfg) {
    const b = body && typeof body === 'object' ? body : {};
    const dataBase64 = typeof b.dataBase64 === 'string' ? b.dataBase64.trim() : '';
    if (!dataBase64) {
      const err = new Error('Please choose a photo, video, PDF or voice note to send.');
      err.status = 400;
      throw err;
    }
    const parseCap = uploadParseCapBytes(cfg);
    // Reject before decoding when even the encoded length proves the
    // file is over the largest cap (decoded is ~3/4 of encoded).
    if (Math.floor(dataBase64.length * 3 / 4) > parseCap + 3) {
      // Sniff just the header bytes so the refusal names the exact
      // per-type limit, without decoding the whole file.
      let message = 'That file is too large. ' + uploadCapsText(cfg);
      try {
        const head = Buffer.from(dataBase64.slice(0, 128), 'base64');
        let sniffed = phase2.sniffFileType(head);
        const isVoice = b.voice === true || b.voice === '1' || b.voice === 1;
        if (sniffed && isVoice && (sniffed.ext === 'webm' || sniffed.ext === 'mp4')) {
          sniffed = { kind: 'audio' };
        }
        if (sniffed) {
          const caps = uploadCapsMb(cfg);
          const label = sniffed.kind === 'video' ? 'video'
            : sniffed.kind === 'audio' ? 'voice note'
            : sniffed.kind === 'image' ? 'photo' : 'file';
          message = 'That ' + label + ' is too large. Maximum size is '
            + (caps[sniffed.kind] || caps.file) + ' MB.';
        }
      } catch (e) { /* generic caps text above */ }
      const err = new Error(message);
      err.status = 413;
      throw err;
    }
    if (dataBase64.length % 4 !== 0
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
      const err = new Error('That file could not be read. Please try again.');
      err.status = 400;
      throw err;
    }
    const data = Buffer.from(dataBase64, 'base64');
    // Canonical round-trip: catches non-canonical padding bits that
    // Buffer.from would otherwise silently accept.
    if (!data.length || data.toString('base64') !== dataBase64) {
      const err = new Error('That file could not be read. Please try again.');
      err.status = 400;
      throw err;
    }
    const fields = {
      message: typeof b.message === 'string' ? b.message : '',
      voice: (b.voice === true || b.voice === '1' || b.voice === 1) ? '1' : undefined,
    };
    return storeUploadedFile(data, typeof b.fileName === 'string' ? b.fileName : 'file', fields, cfg);
  }
  // Validate (magic-byte sniff, voice downgrade, per-kind caps) and
  // store one uploaded file's bytes. Shared by multipart /upload and
  // JSON /attach-json so the two paths can never drift apart.
  async function storeUploadedFile(data, filename, fields, cfg) {
    const capsMb = uploadCapsMb(cfg);
    const videoEnabled = cfg.videoUploadEnabled !== false;
    let type = phase2.sniffFileType(data);
    // Voice note recorded in the browser: Chrome's MediaRecorder
    // produces audio/webm — the same EBML container the sniffer
    // reads as video/webm. When the sender declares a voice note
    // (fields.voice) and the container really is WebM, store it as
    // audio (.weba, audio/webm) so it plays in an <audio> player.
    // The declaration can only downgrade video->audio, never
    // smuggle another type past the magic-byte sniff.
    if (type && fields && fields.voice === '1') {
      // Safari/iOS records audio/mp4 whose ftyp brand is often
      // isom/mp42, which the sniffer reads as video/mp4 — the same
      // downgrade as WebM, or the voice note lands as a "video"
      // (wrong player, wrong cap, refused when video is off).
      if (type.ext === 'webm') type = { ext: 'weba', mime: 'audio/webm', kind: 'audio' };
      else if (type.ext === 'mp4') type = { ext: 'm4a', mime: 'audio/mp4', kind: 'audio' };
      else if (type.kind !== 'audio') {
        const err = new Error('That voice note could not be read. Please record it again.');
        err.status = 400;
        throw err;
      }
    }
    if (!type) {
      const unsupported = phase2.unsupportedVideoKind(data);
      const err = new Error(unsupported === 'mov'
        ? 'MOV videos cannot be played in chat. Please send the video as MP4 or WebM instead.'
        : unsupported === 'mkv'
          ? 'MKV videos cannot be played in chat. Please send the video as MP4 or WebM instead.'
          : 'Only photos (JPG, PNG, GIF, WebP), videos (MP4, WebM), voice notes and PDF files can be sent.');
      err.status = 400;
      throw err;
    }
    if (type.kind === 'video' && !videoEnabled) {
      const err = new Error('Video sending is turned off right now. Photos and PDF files can still be sent.');
      err.status = 403;
      throw err;
    }
    const maxMb = capsMb[type.kind] || capsMb.file;
    if (data.length > maxMb * 1024 * 1024) {
      const label = type.kind === 'video' ? 'video'
        : type.kind === 'audio' ? 'voice note'
        : type.kind === 'image' ? 'photo' : 'file';
      const err = new Error('That ' + label
        + ' is too large. Maximum size is ' + maxMb + ' MB.');
      err.status = 413;
      throw err;
    }
    const storedName = phase2.newStoredName(type.ext);
    await fs.promises.mkdir(uploadDir, { recursive: true });
    await fs.promises.writeFile(path.join(uploadDir, storedName), data);
    return {
      fields: fields || {},
      attachment: {
        name: storedName,
        type: type.mime,
        kind: type.kind,
        size: data.length,
        original: phase2.cleanOriginalName(filename),
      },
    };
  }
  // One insert path for every message so the sender snapshot
  // (agent id + name) and join-event type are never forgotten.
  // Falls back to the pre-agent column list on a DB the boot
  // migration has not reached yet.
  async function insertChatMessage(conversationId, sender, text, identity, eventType, meta) {
    let insertId;
    try {
      const metaJson = meta ? JSON.stringify(cleanMessageMeta(meta) || meta).slice(0, 4000) : null;
      const [result] = await db.query(
        'INSERT INTO chat_messages (conversation_id, sender, message, sender_agent_id, sender_name, event_type, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [conversationId, sender, text || '',
          identity && identity.agentId ? identity.agentId : null,
          identity ? (identity.name || identity.email || null) : null,
          eventType || null, metaJson]);
      insertId = result.insertId;
    } catch (e) {
      // Join/leave events must NEVER fall back to a plain system
      // message: without event_type they would leak to the widget
      // and transcripts. On an unmigrated DB the event is skipped.
      if (eventType) return null;
      try {
        // meta_json column not migrated yet — keep sender snapshot.
        const [result] = await db.query(
          'INSERT INTO chat_messages (conversation_id, sender, message, sender_agent_id, sender_name, event_type) VALUES (?, ?, ?, ?, ?, ?)',
          [conversationId, sender, text || '',
            identity && identity.agentId ? identity.agentId : null,
            identity ? (identity.name || identity.email || null) : null,
            eventType || null]);
        insertId = result.insertId;
      } catch (e2) {
        const [result] = await db.query(
          'INSERT INTO chat_messages (conversation_id, sender, message) VALUES (?, ?, ?)',
          [conversationId, sender, text || '']);
        insertId = result.insertId;
      }
    }
    // Sent = no longer a draft: the real message replaces the
    // live preview in the console.
    if (sender === 'customer') clearCustomerDraftIfSent(conversationId, text);
    return insertId;
  }
  async function insertAttachmentMessage(conversationId, sender, caption, attachment, identity) {
    let insertId;
    try {
      const [result] = await db.query(
        `INSERT INTO chat_messages
           (conversation_id, sender, message, attachment_name, attachment_type, attachment_size, attachment_original, sender_agent_id, sender_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [conversationId, sender, caption || '', attachment.name, attachment.type,
          attachment.size, attachment.original,
          identity && identity.agentId ? identity.agentId : null,
          identity ? (identity.name || identity.email || null) : null]);
      insertId = result.insertId;
    } catch (e) {
      const [result] = await db.query(
        `INSERT INTO chat_messages
           (conversation_id, sender, message, attachment_name, attachment_type, attachment_size, attachment_original)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [conversationId, sender, caption || '', attachment.name, attachment.type,
          attachment.size, attachment.original]);
      insertId = result.insertId;
    }
    if (sender === 'customer' && caption) {
      clearCustomerDraftIfSent(conversationId, caption);
    }
    return insertId;
  }
  async function getConversationById(id) {
    const [[row]] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [id]);
    return row || null;
  }
  // Join/claim + lock-until-joined (fix/chat-join-lock).
  //
  // Owner's rule: without joining, an agent cannot text or do
  // anything — reply, internal note, attach, close, tags
  // and delete are all refused 409 until the requester has joined.
  // Reading (thread, list, export), Join itself, and Block/Unblock
  // (spam) stay allowed while unjoined. There is NO auto-join on
  // reply any more.
  //
  // The claim UPDATE is conditional (only while unjoined, or only
  // from the exact agent being taken over from), so two agents
  // joining at the same moment cannot both win. Conditions use
  // COALESCE(col,'')='' so legacy rows with '' instead of NULL (or
  // a name with no key) can never wedge the button.
  //
  // A claim that does not land is NEVER reported as success: the
  // old code swallowed claim errors as "unmigrated" and answered
  // ok:true with joinedBy:null, so the Join button just stayed with
  // no error and the ring never stopped. Now a failed claim is a
  // plain 500, a lost race is a 409 reminder, and a claim error
  // first retries once after running the (portable) schema
  // migration, in case the joined_* columns are missing on the DB.
  let schemaRetryDone = false;
  async function tryClaimConversation(conversation, identity, joined) {
    const name = String(identity.name || identity.email || 'Agent').slice(0, 120);
    const key = String(identity.key || '').slice(0, 190);
    let sql;
    let params;
    if (!joined) {
      sql = "UPDATE chat_conversations SET joined_agent_id = ?, joined_agent_key = ?, joined_by_name = ?, joined_at = NOW() WHERE id = ? AND COALESCE(joined_agent_key, '') = '' AND COALESCE(joined_by_name, '') = ''";
      params = [identity.agentId || null, key, name, conversation.id];
    } else if (joined.key) {
      sql = 'UPDATE chat_conversations SET joined_agent_id = ?, joined_agent_key = ?, joined_by_name = ?, joined_at = NOW() WHERE id = ? AND joined_agent_key = ?';
      params = [identity.agentId || null, key, name, conversation.id, joined.key];
    } else {
      // Name-only legacy row: take over only from that exact name.
      sql = "UPDATE chat_conversations SET joined_agent_id = ?, joined_agent_key = ?, joined_by_name = ?, joined_at = NOW() WHERE id = ? AND COALESCE(joined_agent_key, '') = '' AND joined_by_name = ?";
      params = [identity.agentId || null, key, name, conversation.id, joined.name];
    }
    try {
      const [result] = await db.query(sql, params);
      return { claimed: Number(result.affectedRows || 0) > 0 };
    } catch (err) {
      if (!schemaRetryDone) {
        schemaRetryDone = true;
        console.error('Chat service: join claim failed, running schema migration and retrying once:',
          err && err.message ? err.message : err);
        await ensureChatSchema(db).catch(() => { /* logged inside */ });
        const [result] = await db.query(sql, params);
        return { claimed: Number(result.affectedRows || 0) > 0 };
      }
      throw err;
    }
  }
  async function insertJoinEvent(conversationId, identity, eventType, text) {
    try {
      await insertChatMessage(conversationId, 'system', text, identity, eventType);
    } catch (e) { /* the claim itself already landed */ }
  }
  // Join this chat. Already mine -> harmless success. Someone
  // else's -> 409 reminder unless takeover was explicitly chosen
  // (Join anyway). Any other failure -> plain error, never a
  // silent "ok" that leaves the button sitting there.
  async function claimJoin(conversation, identity, takeover) {
    const joined = joinedState(conversation);
    if (joined && joined.key && joined.key === identity.key) {
      return { ok: true, joined, alreadyJoined: true };
    }
    if (joined && !takeover) return { ok: false, status: 409, joined };
    let attempt;
    try {
      attempt = await tryClaimConversation(conversation, identity, joined);
    } catch (err) {
      console.error('Chat service: join claim error:', err);
      return {
        ok: false, status: 500, joined,
        error: 'Could not join this chat. Please try again.',
      };
    }
    if (!attempt.claimed) {
      const fresh = await getConversationById(conversation.id).catch(() => null);
      const nowJoined = joinedState(fresh);
      if (nowJoined && nowJoined.key === identity.key) {
        return { ok: true, joined: nowJoined, alreadyJoined: true };
      }
      if (nowJoined) return { ok: false, status: 409, joined: nowJoined };
      console.error('Chat service: join claim affected 0 rows for conversation', conversation.id);
      return {
        ok: false, status: 500, joined: null,
        error: 'Could not join this chat. Please try again.',
      };
    }
    const name = String(identity.name || identity.email || 'Agent').slice(0, 120);
    if (joined) {
      await insertJoinEvent(conversation.id, identity, 'takeover',
        name + ' joined the chat (took over from ' + joined.name + ')');
    } else {
      await insertJoinEvent(conversation.id, identity, 'join', name + ' joined the chat');
    }
    return {
      ok: true,
      joined: { agentId: identity.agentId || null, key: identity.key, name, joinedAt: new Date() },
      tookOver: !!joined,
    };
  }
  // Gate for every acting route: only the agent who joined may act.
  function requireJoined(conversation, identity) {
    const joined = joinedState(conversation);
    if (joined && joined.key && joined.key === identity.key) return { ok: true, joined };
    if (joined) return { ok: false, status: 409, joined };
    return { ok: false, status: 409, joined: null, needsJoin: true };
  }
  // Close rule: the joined agent may close; the owner may close any
  // chat (even unjoined or joined by someone else) — nobody else.
  function requireJoinedOrOwner(conversation, identity) {
    const gate = requireJoined(conversation, identity);
    if (gate.ok || identity.isOwner) return { ok: true, joined: gate.joined };
    return gate;
  }
  // Housekeeping on a CLOSED chat (tags/delete/internal note): the
  // joined agent, or the owner when the customer closed an
  // unjoined chat and nobody can join it any more.
  function requireJoinedOrClosedOwner(conversation, identity) {
    const gate = requireJoined(conversation, identity);
    if (gate.ok) return gate;
    if (identity.isOwner && isClosedConversation(conversation)) {
      return { ok: true, joined: gate.joined };
    }
    return gate;
  }
  // When an agent is deleted/disabled (or the shop-managed login
  // cleared), their open chats return to unjoined so the ring
  // sounds again instead of staying claimed by a former agent.
  async function unassignAgentChats(agentKey) {
    if (!agentKey) return;
    try {
      await db.query(
        "UPDATE chat_conversations SET joined_agent_id = NULL, joined_agent_key = NULL, joined_by_name = NULL, joined_at = NULL, human_requested = 1, human_requested_at = NOW(), bot_handled = 0 WHERE joined_agent_key = ? AND status = 'open'",
        [agentKey]);
    } catch (e) { /* join columns not migrated yet */ }
  }
  function joinConflictBody(joined) {
    if (!joined) {
      return {
        ok: false,
        error: 'Join this chat first — you cannot reply or make changes until you have joined.',
        joinedBy: null,
        needsJoin: true,
      };
    }
    return {
      ok: false,
      error: joined.name + ' has already joined this chat.',
      joinedBy: joined,
      needsTakeover: true,
    };
  }
  function gateErrorBody(gate) {
    if (gate && gate.error && gate.status === 500) {
      return { ok: false, error: gate.error, joinedBy: gate.joined || null };
    }
    return joinConflictBody(gate ? gate.joined : null);
  }
  // Open, unblocked, unjoined chats — the ring reason. Join/leave
  // responses carry it so the UI can honestly say the ring
  // continues for other waiting chats instead of looking broken.
  async function unjoinedOpenCount() {
    try {
      const all = await listConversations();
      // "Waiting" now means needs a human (feat/chat-auto-reply):
      // bot-handled chats are unjoined too, but they must not
      // count as waiting or keep the ring sounding.
      return all.filter((c) => needsHumanRow(c)).length;
    } catch (e) { return null; }
  }
  async function isBlockedVisitor(conversation, ipHash) {
    if (Number(conversation.blocked || 0)) return true;
    // Blocked in an earlier conversation = still blocked: closing
    // and starting a new chat is not a way around a block.
    const identifier = visitorKeyOf(conversation);
    if (identifier) {
      try {
        const rows = await findVisitorConversations(identifier);
        if (rows.some((c) => Number(c.blocked || 0))) return true;
      } catch (e) { /* fall through to the IP check */ }
    }
    try {
      const [hit] = await db.query(
        'SELECT id FROM chat_conversations WHERE ip_hash = ? AND blocked = 1 LIMIT 1', [ipHash]);
      if (hit.length > 0) return true;
    } catch (e) { /* fall through to the kept block records */ }
    // Kept block records (feat/chat-batch3): retention deletes old
    // closed chats, but their blocks were copied here first — a
    // cleared browser or a new chat must not undo a block. This is
    // spam control only; it never restores any chat history.
    try {
      const [kept] = await db.query(
        'SELECT id FROM chat_blocked_visitors WHERE visitor_key = ? OR ip_hash = ? LIMIT 1',
        [identifier || '', ipHash || '']);
      if (kept.length > 0) return true;
    } catch (e) { /* fall through to ban list */ }
    // Ban list (PR 3): owner-managed visitor/IP bans in Settings.
    try {
      const [bans] = await db.query(
        "SELECT id FROM chat_bans WHERE (kind = 'visitor' AND value = ?) OR (kind = 'ip' AND value = ?) LIMIT 1",
        [identifier || '', ipHash || '']);
      return bans.length > 0;
    } catch (e) { return false; }
  }

  // Admin login rate limit (in-memory, per IP + email): 5 wrong
  // passwords in 5 minutes locks that account from that IP out for
  // the rest of the window — the correct password is refused while
  // locked, like the shop's admin lockout. Scoped to the email so a
  // staff member's typos on the shared office IP cannot lock the
  // owner out of his own chat (fix/chat-www-cors); brute force
  // against any one account is still capped at 5 per 5 minutes.
  const loginAttempts = new Map(); // ip|email -> { count, firstAt }
  function loginKey(ip, email) {
    return String(ip || 'unknown') + '|' + String(email || '').trim().toLowerCase();
  }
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
  function markAdminTyping(conversationId) {
    typingByConversation.set(String(conversationId), { at: Date.now() });
  }
  // Customer typing (completion build — the console had a dead
  // typing bubble with nothing feeding it): the widget pings while
  // the customer types; same TTL honesty as admin typing.
  function markCustomerTyping(conversationId) {
    customerTypingByConversation.set(String(conversationId), { at: Date.now() });
  }
  function isCustomerTyping(conversationId) {
    const entry = customerTypingByConversation.get(String(conversationId));
    if (entry && Date.now() - entry.at <= TYPING_TTL_MS) return true;
    if (entry) customerTypingByConversation.delete(String(conversationId));
    // A fresh unsent draft also means the customer was just
    // typing (they may have paused to think) — the inbox pill
    // stays honest for the draft's slightly longer life.
    return !!customerDraft(conversationId);
  }
  // Live typing preview (owner ask: "what the client is typing
  // should be visible in real time"). The widget sends the
  // customer's UNSENT draft text here, debounced; the agent
  // console thread shows it live. Storage choice: IN MEMORY
  // ONLY, like the typing indicators above — a draft is
  // transient by nature, must survive the console's polling,
  // and must NEVER reach the database, transcripts, exports,
  // search, stats or emails, so it is never written anywhere
  // durable and a service restart simply forgets it. It expires
  // after DRAFT_TTL_MS without a newer sync (customer idle),
  // and is cleared on send / erase / close / block / delete /
  // owner turning the feature off. opts.draftTtlMs is for tests.
  const DRAFT_TTL_MS = (options && options.draftTtlMs) || 10000;
  const DRAFT_MAX_CHARS = 500;
  const draftRateByConversation = new Map(); // id -> { windowAt, count, lastAt }
  function cleanCustomerDraft(value) {
    if (typeof value !== 'string') return null;
    const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .slice(0, DRAFT_MAX_CHARS);
    return text.trim() ? text : '';
  }
  function setCustomerDraft(conversationId, text) {
    const key = String(conversationId);
    if (!text) {
      // Erased everything: no preview, and no typing dots either.
      customerDraftByConversation.delete(key);
      customerTypingByConversation.delete(key);
      return;
    }
    customerDraftByConversation.set(key, { text, at: Date.now() });
    markCustomerTyping(conversationId);
    // Opportunistic prune so abandoned drafts can never grow
    // the map without bound on a long-lived process.
    if (customerDraftByConversation.size > 5000) {
      const cutoff = Date.now() - DRAFT_TTL_MS;
      for (const [k, v] of customerDraftByConversation) {
        if (v.at < cutoff) customerDraftByConversation.delete(k);
      }
    }
  }
  function customerDraft(conversationId) {
    const entry = customerDraftByConversation.get(String(conversationId));
    if (!entry) return null;
    if (Date.now() - entry.at > DRAFT_TTL_MS) {
      customerDraftByConversation.delete(String(conversationId));
      return null;
    }
    return entry.text;
  }
  function clearCustomerDraft(conversationId) {
    customerDraftByConversation.delete(String(conversationId));
    customerTypingByConversation.delete(String(conversationId));
    draftRateByConversation.delete(String(conversationId));
  }
  // The customer sent a message: clear the preview only when it
  // IS that message (the draft may already be their NEXT
  // message, typed while the send was in flight — that one is
  // kept and its next sync refreshes it). A draft capped at
  // DRAFT_MAX_CHARS is a prefix of a longer sent message.
  function clearCustomerDraftIfSent(conversationId, sentText) {
    const draft = customerDraft(conversationId);
    if (!draft) return;
    const sent = String(sentText || '').trim();
    const draftTrimmed = draft.trim();
    if (sent && (sent.startsWith(draftTrimmed) || draftTrimmed.startsWith(sent))) {
      clearCustomerDraft(conversationId);
    }
  }
  // Per-visitor draft rate limit: the widget syncs at most about
  // twice a second (500ms debounce); anything much faster, or a
  // flood over a minute, is dropped silently (the next honest
  // sync still lands). Clearing the draft is always allowed so
  // an erase/send can never be rate-limited into a stale preview.
  function draftRateAllowed(conversationId, isClear) {
    if (isClear) return true;
    const key = String(conversationId);
    const now = Date.now();
    let rate = draftRateByConversation.get(key);
    if (!rate || now - rate.windowAt > 60000) {
      rate = { windowAt: now, count: 0, lastAt: 0 };
      draftRateByConversation.set(key, rate);
    }
    if (rate.lastAt && now - rate.lastAt < 200) return false;
    rate.count += 1;
    if (rate.count > 180) return false;
    rate.lastAt = now;
    return true;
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
  // Per-agent online/away status (completion build): heartbeat from
  // any signed-in console request; an agent may set THEMSELVES away
  // (top-bar toggle for non-owners) without forcing the whole shop
  // away. The owner's toggle keeps the global override meaning.
  const agentPresence = new Map(); // key -> { name, status, seenAt }
  function recordAgentPresence(identity) {
    if (!identity || !identity.key) return;
    const prev = agentPresence.get(identity.key);
    agentPresence.set(identity.key, {
      name: identity.name || identity.email || 'Agent',
      isOwner: !!identity.isOwner,
      avatarUrl: identity.avatarUrl || (prev && prev.avatarUrl) || null,
      status: prev && prev.status === 'away' ? 'away' : 'online',
      seenAt: Date.now(),
    });
    if (agentPresence.size > 200) {
      for (const [k, v] of agentPresence) {
        if (Date.now() - v.seenAt > 24 * 60 * 60 * 1000) agentPresence.delete(k);
      }
    }
  }
  function agentStatusList() {
    return [...agentPresence.entries()].map(([key, a]) => ({
      key, name: a.name, isOwner: !!a.isOwner, avatarUrl: a.avatarUrl || null,
      status: Date.now() - a.seenAt > PRESENCE_WINDOW_MS ? 'offline' : a.status,
      seenAt: a.seenAt,
    })).sort((x, y) => x.name.localeCompare(y.name));
  }
  // Agents panel (console redesign): who is around right now, with
  // avatar + "(you)" marker. Presence only — an agent who has never
  // opened the console is not invented here.
  function agentsPanel(identity) {
    const list = agentStatusList().filter((a) => a.status !== 'offline');
    return {
      agents: list.map((a) => ({ ...a, isYou: !!(identity && a.key === identity.key) })),
      onlineCount: list.filter((a) => a.status === 'online').length,
    };
  }
  // Transfer picker list (feat/chat-transfer-panel-close): every
  // ACTIVE agent account (the only identities a chat can be handed
  // to — shop sign-ins without an agent row cannot receive one),
  // online first, then away, then offline, name order inside each
  // group, with photo + presence for the picker.
  async function transferAgentList(identity, joined) {
    let agents = [];
    try { agents = await chatAgents.listAgents(db); } catch (e) { agents = []; }
    const presenceByKey = new Map(agentStatusList().map((a) => [a.key, a]));
    const rank = { online: 0, away: 1, offline: 2 };
    return agents.filter((a) => a.isActive).map((a) => {
      const presence = presenceByKey.get(a.key);
      return {
        id: a.id, key: a.key, name: a.name, avatarUrl: a.avatarUrl || null,
        isOwner: !!a.isOwner,
        status: presence ? presence.status : 'offline',
        isYou: !!(identity && a.key === identity.key),
        isJoined: !!(joined && joined.key && a.key === joined.key),
      };
    }).sort((x, y) => (rank[x.status] - rank[y.status])
      || x.name.localeCompare(y.name));
  }
  // Opening the thread acknowledges a transfer to me: the ring
  // flag clears so my console stops ringing for this chat.
  async function ackTransferPending(conversation, identity) {
    if (!conversation || !identity || !identity.key
      || conversation.transfer_pending_agent_key !== identity.key) return false;
    try {
      await db.query(
        'UPDATE chat_conversations SET transfer_pending_agent_key = NULL, transfer_pending_at = NULL WHERE id = ? AND transfer_pending_agent_key = ?',
        [conversation.id, identity.key]);
      conversation.transfer_pending_agent_key = null;
      conversation.transfer_pending_at = null;
      return true;
    } catch (e) { return false; /* columns not migrated yet */ }
  }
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
    if (loginAttempts.size >= 5000) {
      const now = Date.now();
      for (const [k, v] of loginAttempts) if (now - v.firstAt > LOGIN_WINDOW_MS) loginAttempts.delete(k);
    }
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
    // Body token normally; multipart uploads cannot be read before
    // the route runs, so those carry the token in the query string
    // or the x-csrf-token header (same pattern as the shop).
    const sent = (req.body && req.body._csrf) || req.query._csrf || req.headers['x-csrf-token'];
    if (req.session.csrfToken && sent && sent === req.session.csrfToken) return next();
    if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
      return res.status(403).json({
        ok: false,
        error: 'Your session token expired. Please reload the page and try again.',
      });
    }
    return res.status(403).send('Invalid form token. Please go back and try again.');
  }
  // Who is signed in to the console. New sessions carry agent id +
  // name + owner flag + source ('agent' local row | 'shop' shop
  // admin). Sessions from before agents existed carry only email +
  // role: they resolve gracefully (shop Owner stays owner; a legacy
  // Chat login resolves to the migrated owner agent by email, or
  // must sign in again — never a crash).
  function currentIdentity(req) {
    const sess = (req && req.session) || {};
    if (req && req.chatIdentity) return req.chatIdentity;
    const email = String(sess.chatAdminEmail || '').trim().toLowerCase();
    const role = sess.chatAdminRole || null;
    const source = sess.chatSource || (role === 'Chat login' ? 'agent' : 'shop');
    const identity = {
      agentId: sess.chatAgentId ? Number(sess.chatAgentId) : null,
      name: sess.chatAgentName || email || 'Agent',
      email,
      roleName: role,
      source,
      isOwner: typeof sess.chatIsOwner === 'boolean' ? sess.chatIsOwner : role === 'Owner',
      avatarUrl: sess.chatAgentAvatar || null,
      key: sess.chatAgentKey || null,
    };
    if (!identity.key) identity.key = chatAgents.identityKey(identity);
    return identity;
  }
  function storeIdentityInSession(req, identity) {
    req.session.chatAdmin = true;
    req.session.chatAdminEmail = identity.email;
    req.session.chatAdminRole = identity.roleName || null;
    req.session.chatAgentId = identity.agentId || null;
    req.session.chatAgentName = identity.name || identity.email;
    req.session.chatAgentKey = identity.key || chatAgents.identityKey(identity);
    req.session.chatIsOwner = !!identity.isOwner;
    req.session.chatSource = identity.source || 'shop';
    req.session.chatAgentAvatar = identity.avatarUrl || null;
    req.chatIdentity = { ...identity, key: req.session.chatAgentKey };
  }
  async function resolveSessionIdentity(req) {
    const identity = currentIdentity(req);
    if (identity.source !== 'agent' && !identity.agentId) return identity;
    let agents;
    try {
      agents = await chatAgents.listAgents(db);
    } catch (e) {
      return identity; // DB hiccup: last-known session stands
    }
    const found = agents.find((a) => (identity.agentId && a.id === identity.agentId)
      || (!identity.agentId && a.email === identity.email));
    if (!found || !found.isActive) return null; // deleted/disabled: sign out
    const resolved = {
      agentId: found.id, name: found.name, email: found.email,
      roleName: found.isOwner ? 'Owner' : (found.role === 'admin' ? 'Admin' : 'Agent'), source: 'agent',
      isOwner: found.isOwner, isAdmin: found.isOwner || found.role === 'admin',
      role: found.role || 'agent', key: found.key, avatarUrl: found.avatarUrl || null,
    };
    storeIdentityInSession(req, resolved);
    return resolved;
  }
  function requireAdminUi(req, res, next) {
    if (!(req.session && req.session.chatAdmin)) return res.redirect('/admin/login');
    resolveSessionIdentity(req).then((identity) => {
      if (!identity) {
        return req.session.destroy(() => res.redirect('/admin/login'));
      }
      req.chatIdentity = identity;
      recordAdminSeen();
      recordAgentPresence(identity);
      return next();
    }).catch(() => {
      req.chatIdentity = currentIdentity(req);
      recordAdminSeen();
      recordAgentPresence(req.chatIdentity);
      next();
    });
  }
  function requireOwnerUi(req, res, next) {
    const identity = currentIdentity(req);
    if (identity.isOwner) return next();
    if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
      return res.status(403).json({ ok: false, error: 'Only the owner can do that.' });
    }
    return res.status(403).send('Only the owner can do that. Please ask the owner.');
  }

  // Admin role (PR 3): Admins can change settings; Agents cannot.
  // Agent management itself stays owner-only.
  function requireSettingsUi(req, res, next) {
    const identity = currentIdentity(req);
    if (identity.isOwner || identity.isAdmin) return next();
    if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
      return res.status(403).json({ ok: false, error: 'Only an Admin can change chat settings.' });
    }
    return res.status(403).send('Only an Admin can change chat settings. Please ask the owner.');
  }

  // ---------- alert sound library ----------
  // Uploaded sounds live in <uploadDir>/sounds (beside the app, like
  // chat uploads) so deploy copy-over never wipes them. Metadata in
  // chat_sounds; files served only to signed-in console users under
  // unguessable stored names.
  const soundDir = path.join(uploadDir, 'sounds');
  async function listUploadedSounds() {
    try {
      const [rows] = await db.query(
        'SELECT id, name, stored_name, mime, size, created_at FROM chat_sounds ORDER BY id ASC');
      return (rows || []).filter((r) => chatSounds.STORED_SOUND_RE.test(r.stored_name || ''))
        .map((r) => ({
          id: Number(r.id), name: r.name || 'My sound', storedName: r.stored_name,
          mime: r.mime, size: Number(r.size) || null,
          url: '/admin/sounds/file/' + r.stored_name,
          selection: 'upload:' + r.id,
        }));
    } catch (e) {
      return [];
    }
  }
  async function soundConfigPayload() {
    const cfg = await getConfig();
    const uploaded = await listUploadedSounds();
    const known = new Set([
      ...chatSounds.BUILTIN_SOUNDS.map((s) => 'builtin:' + s.id),
      ...uploaded.map((s) => s.selection),
    ]);
    // A selection pointing at a deleted upload falls back to the
    // default instead of silently playing nothing.
    const ringSound = known.has(cfg.ringSound) ? cfg.ringSound : chatSounds.DEFAULT_RING_SOUND;
    const pick = (selection, fallback) => (selection === 'none' || known.has(selection)
      ? selection : fallback);
    const messageSound = pick(cfg.messageSound, chatSounds.DEFAULT_MESSAGE_SOUND);
    const widgetSound = pick(cfg.widgetSound, chatSounds.DEFAULT_WIDGET_SOUND);
    const sentSound = pick(cfg.sentSound, chatSounds.DEFAULT_SENT_SOUND);
    return {
      soundsEnabled: cfg.soundsEnabled !== false,
      ringSound, messageSound, widgetSound, sentSound,
      soundVolume: Math.min(100, Math.max(0, Number(cfg.soundVolume) || 0)),
      booking: { enabled: !!cfg.bookingEnabled, days: cfg.bookingDays || [], times: cfg.bookingTimes || [] },
      feedback: { enabled: cfg.feedbackEnabled !== false, url: '/feedback' },
      autoOpenEnabled: cfg.autoOpenEnabled !== false,
      ringIntervalSeconds: cfg.ringIntervalSeconds || 4,
      builtin: chatSounds.BUILTIN_SOUNDS,
      uploaded,
    };
  }
  // Effective shop<->chat secret: the owner-set console secret wins
  // for outbound calls; inbound accepts EITHER it or the env secret
  // so a mismatch can always be repaired from either side.
  function effectiveServiceSecret() {
    return (configCache && configCache.shopConnectionSecret) || opts.serviceSecret || '';
  }
  function serviceSecretOk(provided) {
    return secretsMatch(provided, opts.serviceSecret)
      || (!!configCache.shopConnectionSecret && secretsMatch(provided, configCache.shopConnectionSecret));
  }
  function requireServiceSecret(req, res, next) {
    if (serviceSecretOk(req.headers['x-chat-service-secret'])) return next();
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // ---------- health ----------
  // Removed features: old routes 404 / redirect to the inbox
  // (lib/chat-removed.js). Registered before every feature
  // route so the dead handlers below are unreachable.
  app.use(chatRemoved.removedFeatureGuard);
  app.get('/health', (req, res) => res.json({ ok: true }));
  // Installable console PWA (feat/chat-improvements): manifest +
  // icons + a network-only service worker. Authenticated console
  // pages/API are NEVER cached (private, live data); offline
  // navigations get a plain retry page. No web-push/VAPID here —
  // that needs push subscription storage + payload encryption;
  // the existing ring/sound + browser notifications stay as-is.
  app.get('/manifest.webmanifest', async (req, res) => {
    const cfg = await getConfig().catch(() => configCache);
    const brand = chatBranding.brandingPayload(cfg);
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.json({
      name: brand.name,
      short_name: 'Goince Chat',
      description: 'Goince live chat console for agents',
      start_url: '/admin',
      scope: '/',
      display: 'standalone',
      theme_color: '#0f766e',
      background_color: '#0a0e13',
      icons: [
        { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      ],
    });
  });
  app.get('/pwa/:name', (req, res) => {
    const name = String(req.params.name || '');
    if (!['icon-192.png', 'icon-512.png'].includes(name)) return res.status(404).send('Not found');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.sendFile(path.join(__dirname, 'public', name));
  });
  app.get('/sw.js', (req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Service-Worker-Allowed', '/');
    const offlineHtml = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width, initial-scale=1">'
      + '<title>Offline — Goince Live Chat</title></head>'
      + '<body style="font-family:sans-serif;margin:60px auto;max-width:420px;padding:0 16px;text-align:center">'
      + '<h1>You are offline</h1><p>The chat console needs an internet connection. '
      + 'Reconnect, then reload this page.</p></body></html>';
    return res.send([
      "'use strict';",
      'var OFFLINE_HTML = ' + JSON.stringify(offlineHtml) + ';',
      "self.addEventListener('install', function () { self.skipWaiting(); });",
      "self.addEventListener('activate', function (event) { event.waitUntil(self.clients.claim()); });",
      "self.addEventListener('fetch', function (event) {",
      "  if (event.request.method !== 'GET') return;",
      "  event.respondWith(fetch(event.request).catch(function () {",
      "    if (event.request.mode === 'navigate') {",
      "      return new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });",
      "    }",
      "    return new Response('', { status: 503 });",
      "  }));",
      "});",
      "self.addEventListener('notificationclick', function (event) {",
      "  var data = (event.notification && event.notification.data) || {};",
      "  var target = data.url || '/admin';",
      "  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {",
      "    // Ongoing-call notification (feat/chat-call-always-connected):",
      "    // End relays to every call page and closes the notification",
      "    // without stealing focus; Return (or a plain tap) focuses",
      "    // the call page — or reopens it, which auto-resumes the",
      "    // same call — and keeps the notification while it lives.",
      "    if (data.glcCall && event.action === 'end') {",
      "      event.notification.close();",
      "      for (var i = 0; i < list.length; i++) list[i].postMessage({ type: 'glc-call-end' });",
      "      return null;",
      "    }",
      "    if (data.glcCall) {",
      "      for (var j = 0; j < list.length; j++) {",
      "        if (list[j].url.indexOf(target) >= 0 && 'focus' in list[j]) { list[j].postMessage({ type: 'glc-call-return' }); return list[j].focus(); }",
      "      }",
      "      if (list.length && 'focus' in list[0]) { list[0].postMessage({ type: 'glc-call-return', url: target }); return list[0].focus(); }",
      "      if (self.clients.openWindow) return self.clients.openWindow(target);",
      "      return null;",
      "    }",
      "    event.notification.close();",
      "    for (var k = 0; k < list.length; k++) {",
      "      if (data.glcChat) { list[k].postMessage({ type: 'glc-open-chat', url: target }); if ('focus' in list[k]) return list[k].focus(); }",
      "      if (list[k].url.indexOf(target) >= 0 && 'focus' in list[k]) return list[k].focus();",
      "    }",
      "    if (self.clients.openWindow) return self.clients.openWindow(target);",
      "    return null;",
      "  }));",
      "});",
      "",
    ].join('\n'));
  });
  app.get('/', (req, res) => res.redirect('/admin'));

  // ---------- Knowledge Base public help page (PR 2) ----------
  // Searchable, branded, no sign-in. Published articles only;
  // article text is plain text rendered escaped (never raw HTML).
  app.get('/help', async (req, res) => {
    try {
      const cfg = await getConfig();
      const brand = chatBranding.brandingPayload(cfg);
      const q = String(req.query.q || '').trim().slice(0, 200);
      const category = String(req.query.category || '').trim().slice(0, 80);
      const all = cfg.kbEnabled === false ? [] : await listKbArticles(true);
      const categories = [...new Set(all.map((a) => a.category))].sort();
      let articles = all;
      if (category) articles = articles.filter((a) => a.category === category);
      if (q) {
        const hits = new Set(tawk.searchKbArticles(articles, q, 20).map((a) => a.id));
        articles = articles.filter((a) => hits.has(a.id));
      }
      res.render('help', {
        title: 'Help', brand, shopName: cfg.shopName,
        articles, categories, q, category,
        kbEnabled: cfg.kbEnabled !== false,
      });
    } catch (err) {
      console.error('Chat service: help page error:', err);
      res.status(500).send('Could not load the help page. Please try again.');
    }
  });
  app.get('/help/:id', async (req, res) => {
    try {
      const cfg = await getConfig();
      const brand = chatBranding.brandingPayload(cfg);
      const all = cfg.kbEnabled === false ? [] : await listKbArticles(true);
      const article = all.find((a) => a.id === parseInt(req.params.id, 10)) || null;
      if (!article) return res.redirect('/help');
      recordKbEvent(article.id, 'view', null);
      res.render('help-article', {
        title: article.title, brand, shopName: cfg.shopName, article,
        related: all.filter((a) => a.category === article.category && a.id !== article.id).slice(0, 5),
      });
    } catch (err) {
      console.error('Chat service: help article error:', err);
      res.status(500).send('Could not load this article. Please try again.');
    }
  });
  // Public KB search JSON (widget / help page live search).
  app.get('/api/help/articles', async (req, res) => {
    try {
      const cfg = await getConfig();
      if (cfg.kbEnabled === false) return res.json({ articles: [] });
      const q = String(req.query.q || '').trim().slice(0, 200);
      const all = await listKbArticles(true);
      if (q) recordKbEvent(null, 'search', q);
      const articles = q ? tawk.searchKbArticles(all, q, 10) : all.slice(0, 20);
      res.json({
        articles: articles.map((a) => ({
          id: a.id, title: a.title, category: a.category,
          excerpt: String(a.body || '').replace(/\s+/g, ' ').slice(0, 200),
          url: '/help/' + a.id,
        })),
      });
    } catch (err) {
      res.json({ articles: [] });
    }
  });
  // Visitor heartbeat (PR 2): the widget reports the page it is on
  // every ~30s while visible, conversation or not, so the console
  // Visitors view shows who is on the site now. Same fields the
  // chat context already sends; stored in memory only, expires in
  // 2 minutes, identifier never leaves the server.
  app.post('/api/visitors/heartbeat', async (req, res) => {
    try {
      const identifier = String((req.body && req.body.identifier) || '').toLowerCase();
      const row = recordVisitor(identifier, req, req.body || {});
      res.json({ ok: true, tracked: !!row });
    } catch (err) {
      res.json({ ok: true, tracked: false });
    }
  });


  // ---------- customer JSON API ----------
  // Create (or fetch) a conversation. The widget sends the
  // goince_chat_id cookie value as `identifier`; when it is missing
  // or malformed the service issues one and the widget stores it.
  app.post('/api/conversations', async (req, res) => {
    try {
      if (liveChatOff(await getConfig())) {
        return res.status(403).json({ error: LIVE_CHAT_OFF_ERROR, liveChatOff: true });
      }
      const identifier = validIdentifier(req.body && req.body.identifier)
        ? req.body.identifier.toLowerCase() : newIdentifier();
      // Conversation-creation spam guard (audit): minting random
      // identifiers must not fill the inbox/DB. Existing visitors
      // (the normal widget open) are never limited; only a brand
      // new conversation counts, per IP, generous for shared NAT.
      const existingConv = await findCurrentConversation(identifier).catch(() => null);
      if (!existingConv) {
        const createIpHash = chatConfig.hashIp(req.ip);
        if (!actionAllowed('create-conv-ip', createIpHash, 60)) {
          return res.status(429).json({ error: 'Too many new chats. Please wait a while and try again.' });
        }
        actionCommit('create-conv-ip', createIpHash, 60 * 60 * 1000);
      }
      let conversation = await getOrCreateConversation(identifier, chatConfig.cleanName(req.body && (req.body.customer_name || req.body.name)) || 'Guest');
      conversation = await saveProfile(conversation, req.body || {});
      await applyWidgetDepartment(conversation, req.body || {});
      try { await db.query('UPDATE chat_conversations SET ip_hash = ? WHERE id = ?', [configCache.recordVisitorIp === false ? null : chatConfig.hashIp(req.ip), conversation.id]); } catch (e) { /* ignore */ }
      // The widget reports the shop page the customer is on; store it
      // (best effort — the column may not exist yet on a DB the boot
      // migration has not reached, and the chat must still open).
      await saveCurrentPage(conversation, req.body || {});
      await saveContext(conversation, req, req.body || {});
      if (!existingConv) {
        runAutomations('new_chat', conversation).catch(() => {});
        autoAssignConversation(conversation).catch(() => {});
        fireWebhooks('chat_started', { conversationId: conversation.id }).catch(() => {});
        telegramNotify('New chat started on ' + 'Goince' + ' (#' + conversation.id + ')').catch(() => {});
      }
      const presence = await presenceState();
      res.json({
        conversation: {
          id: conversation.id, chat_identifier: conversation.chat_identifier,
          customer_name: conversation.customer_name,
          blocked: !!Number(conversation.blocked || 0),
          departmentId: conversation.department_id || null,
          departmentName: conversation.department_name || null,
          status: publicStatus(conversation),
          closedBy: conversation.closed_by || null,
          csatRating: conversation.csat_rating ? Number(conversation.csat_rating) : null,
        },
        identifier,
        profile: profilePayload(await loadVisitorProfile(identifier).catch(() => null)),
        config: await publicConfig(presence.cfg, presence),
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
    maybeAutoCloseInactive().catch(() => {});
    maybeNoReplyAutomations().catch(() => {});
    maybeWeeklyRoundup().catch(() => {});
    const presence = await presenceState();
    res.json({ online: presence.online, propertyActive: presence.cfg.propertyActive !== false, withinHours: presence.withinHours, holiday: !!presence.holiday, expectedReply: presence.cfg.expectedReply, awayMessage: presence.holiday && presence.cfg.holidayMessage ? presence.cfg.holidayMessage : presence.cfg.awayMessage });
  });

  // Public widget config: greeting, chips, language, presence —
  // everything owner-editable, no secret, no customer data.
  app.get('/api/config', async (req, res) => {
    const presence = await presenceState();
    res.json({ config: await publicConfig(presence.cfg, presence) });
  });

  // Gentle name/phone/email capture (skippable in the widget) +
  // Edit-details. Saved to the remembered visitor profile, so it
  // is asked at most once per visitor — a skip is remembered too.
  // Works on a closed chat as well (editing details must not reopen
  // it, and the next new chat inherits the correction).
  app.post('/api/conversations/:identifier/profile', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      // Plain validation (audit): an invalid email/phone used to be
      // silently dropped while the widget said "saved".
      const rawEmail = String((req.body && req.body.email) || '').trim();
      if (rawEmail && !chatConfig.cleanEmail(rawEmail)) {
        return res.status(400).json({ error: 'That email address does not look valid. Please check it and try again.' });
      }
      const rawPhone = String((req.body && req.body.phone) || '').trim();
      if (rawPhone && !chatConfig.normalizeBdPhone(rawPhone)
        && rawPhone.replace(/\D/g, '').length < 7) {
        return res.status(400).json({ error: 'That mobile number does not look valid. Please check it and try again.' });
      }
      let conversation = await getOrCreateConversation(identifier, 'Guest');
      conversation = await saveProfile(conversation, req.body || {});
      res.json({
        ok: true, customer_name: conversation.customer_name || 'Guest',
        status: publicStatus(conversation),
        profile: profilePayload(await loadVisitorProfile(identifier).catch(() => null)),
      });
    } catch (err) {
      res.status(500).json({ error: 'Could not save. Please try again.' });
    }
  });

  // Identity/context refresh (feat/chat-account-identity): the
  // widget pushes its shop-signed context token here when it opens
  // (and after a login page-load), so a customer who started as a
  // guest and then signed in shows their account name/photo in the
  // console on the next poll — without having to send another
  // message. Only an EXISTING conversation is updated (opening the
  // widget alone never creates an inbox row); identity inside the
  // token is trusted only after signature verification in
  // saveContext, exactly like a send. Returns the account identity
  // + remembered profile so the widget can skip the name form.
  app.post('/api/conversations/:identifier/context', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const current = await findCurrentConversation(identifier).catch(() => null);
      if (!current) {
        return res.json({
          ok: true, tracked: false, conversationId: null,
          account: { signedIn: false, name: null, photoUrl: null },
          profile: profilePayload(await loadVisitorProfile(identifier).catch(() => null)),
        });
      }
      await saveCurrentPage(current, req.body || {});
      await saveContext(current, req, req.body || {});
      res.json({
        ok: true, tracked: true, conversationId: current.id,
        account: accountPayload(current),
        profile: profilePayload(await loadVisitorProfile(identifier).catch(() => null)),
      });
    } catch (err) {
      res.status(500).json({ error: 'Could not save. Please try again.' });
    }
  });

  // Customer closes the chat. Closed from BOTH sides: the console
  // sees it closed on its next poll (ring stops, composer locks),
  // and this customer must explicitly start a new chat — sending
  // into the closed one is refused, never a silent reopen.
  // Idempotent: closing an already-closed chat is a plain ok.
  app.post('/api/conversations/:identifier/close', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const conversation = await findCurrentConversation(identifier);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
      const result = await closeConversation(conversation, 'customer', null, null);
      res.json({
        ok: true, status: 'closed', closedBy: conversation.closed_by || 'customer',
        alreadyClosed: !!result.alreadyClosed,
        conversationId: conversation.id,
        csatRating: conversation.csat_rating ? Number(conversation.csat_rating) : null,
        profile: profilePayload(await loadVisitorProfile(identifier).catch(() => null)),
      });
    } catch (err) {
      console.error('Chat service: customer close error:', err);
      res.status(500).json({ error: 'The chat could not be closed. Please try again.' });
    }
  });

  // Customer explicitly starts a NEW chat after a close. The new
  // conversation is a fresh unjoined thread in the console (ring
  // sounds), linked to the same visitor: remembered name/phone/
  // email and history carry over, details are NOT asked again.
  // If the current chat is still open this is a no-op returning it
  // (double-tap safe). Blocked visitors cannot start one.
  app.post('/api/conversations/:identifier/new', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const current = await findCurrentConversation(identifier);
      if (current && !isClosedConversation(current)) {
        return res.json({
          ok: true, created: false, status: 'open', conversationId: current.id,
          profile: profilePayload(await loadVisitorProfile(identifier).catch(() => null)),
        });
      }
      const ipHash = chatConfig.hashIp(req.ip);
      if (current && await isBlockedVisitor(current, ipHash)) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      // Creating conversations is rate-limited (close/new spam);
      // generous for a real customer, and quota commits only on an
      // actual create.
      if (!actionAllowed('new-chat', identifier, 20)
        || !actionAllowed('new-chat-ip', ipHash, 120)) {
        return res.status(429).json({ error: 'Too many new chats. Please wait a while and try again.' });
      }
      actionCommit('new-chat', identifier, 60 * 60 * 1000);
      actionCommit('new-chat-ip', ipHash, 60 * 60 * 1000);
      const profile = await loadVisitorProfile(identifier).catch(() => null);
      let conversation = await createConversationForVisitor(
        identifier, req.body && (req.body.customer_name || req.body.name), profile, current);
      conversation = await saveProfile(conversation, req.body || {});
      await applyWidgetDepartment(conversation, req.body || {});
      try { await db.query('UPDATE chat_conversations SET ip_hash = ? WHERE id = ?', [configCache.recordVisitorIp === false ? null : ipHash, conversation.id]); } catch (e) { /* ignore */ }
      await saveCurrentPage(conversation, req.body || {});
      await saveContext(conversation, req, req.body || {});
      const presence = await presenceState();
      res.status(201).json({
        ok: true, created: true, status: 'open', conversationId: conversation.id,
        conversation: {
          id: conversation.id, chat_identifier: conversation.chat_identifier,
          customer_name: conversation.customer_name, status: 'open', csatRating: null,
        },
        profile: profilePayload(await loadVisitorProfile(identifier).catch(() => null)),
        config: await publicConfig(presence.cfg, presence),
      });
    } catch (err) {
      console.error('Chat service: new chat error:', err);
      res.status(500).json({ error: 'A new chat could not be started. Please try again.' });
    }
  });

  // Customer read receipt: the console shows "Seen HH:MM".
  app.post('/api/conversations/:identifier/seen', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      const current = await findCurrentConversation(identifier).catch(() => null);
      if (current) {
        try { await db.query('UPDATE chat_conversations SET customer_seen_at = NOW() WHERE id = ?', [current.id]); } catch (e) { /* ignore */ }
      }
      res.json({ ok: true });
    } catch (err) { res.json({ ok: true }); }
  });

  // Live current page: the widget reports the shop page the
  // customer is on (navigation + heartbeat). Only an EXISTING
  // conversation is updated — browsing alone never creates a chat
  // or an inbox row. Path + title only; cleanPage strips any
  // query string, so no secrets are stored. The visited trail
  // rides along and merges exactly like the context save.
  app.post('/api/conversations/:identifier/page', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.json({ ok: true, tracked: false });
      const current = await findCurrentConversation(identifier).catch(() => null);
      if (!current) return res.json({ ok: true, tracked: false });
      const page = await saveCurrentPage(current, req.body || {});
      const visited = req.body && req.body.visitedPages;
      if (Array.isArray(visited) && visited.length) {
        try {
          const merged = consoleUi.mergeVisitedPages(
            consoleUi.parseVisitedPages(current.visited_pages_json), visited);
          if (merged.length) {
            await db.query('UPDATE chat_conversations SET visited_pages_json = ? WHERE id = ?',
              [JSON.stringify(merged), current.id]);
          }
        } catch (e) { /* column not migrated yet */ }
      }
      res.json({ ok: true, tracked: !!page, currentPage: page });
    } catch (e) {
      res.json({ ok: true, tracked: false });
    }
  });

  // Real admin typing indicator (polling): the widget polls this
  // alongside messages and shows its typing dots only while the
  // admin is actually typing in the thread view.
  app.get('/api/conversations/:identifier/typing', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      const current = await findCurrentConversation(identifier);
      if (!current || isClosedConversation(current)) return res.json({ typing: false });
      res.json({ typing: isAdminTyping(current.id) });
    } catch (err) {
      res.json({ typing: false });
    }
  });

  // Customer is typing (widget pings while composing; console
  // thread + inbox show the dots). Blocked/closed chats never
  // report typing. Live preview: the widget may include the
  // current UNSENT draft text ({ draft: '...' }, debounced,
  // capped) — stored in memory only for the agent console,
  // never echoed back to the widget and never persisted. The
  // owner toggle gates it here too, so even a widget that has
  // not reloaded its config cannot sneak a draft in while off.
  app.post('/api/conversations/:identifier/typing', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.json({ ok: true });
      const current = await findCurrentConversation(identifier);
      if (current && !isClosedConversation(current)
        && !Number(current.blocked || 0)) {
        const draft = cleanCustomerDraft(req.body && req.body.draft);
        if (draft === null) {
          markCustomerTyping(current.id);
        } else {
          const cfg = await getConfig();
          if (cfg.typingPreviewEnabled === false) {
            customerDraftByConversation.delete(String(current.id));
            if (draft) markCustomerTyping(current.id);
          } else if (draftRateAllowed(current.id, draft === '')) {
            setCustomerDraft(current.id, draft);
          } else if (draft) {
            // Rate-dropped sync: still honestly typing; the
            // previous draft stands until the next sync lands.
            markCustomerTyping(current.id);
          }
        }
      } else if (current) {
        clearCustomerDraft(current.id);
      }
    } catch (e) { /* typing is best-effort */ }
    res.json({ ok: true });
  });

  // Customer transcript download (completion build): their OWN
  // current (or just-closed) chat as a .txt — public messages
  // only, internal notes/events never included. The identifier
  // is the key, exactly like polling.
  app.get('/api/conversations/:identifier/transcript', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const wantedId = parseInt(req.query.conversationId, 10);
      let conversation = null;
      if (Number.isFinite(wantedId) && wantedId > 0) {
        const rows = await findVisitorConversations(identifier);
        conversation = rows.find((c) => Number(c.id) === wantedId) || null;
      } else {
        conversation = await findCurrentConversation(identifier);
      }
      if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
      const cfg = await getConfig();
      const messages = (await getMessages(conversation.id))
        .filter((m) => !isInternalMessage(m));
      const lines = [
        (cfg.shopName || 'Goince') + ' live chat transcript — conversation #' + conversation.id,
        'Customer: ' + (conversation.customer_name || 'Guest'),
        'Started: ' + (conversation.created_at
          ? new Date(conversation.created_at).toISOString() : ''),
        '',
      ];
      for (const m of messages) {
        const who = m.sender === 'admin' ? (m.sender_name || cfg.shopName || 'Goince')
          : m.sender === 'bot' ? (m.sender_name || cfg.autoReplyName || 'অটো রিপ্লাই')
          : m.sender === 'system' ? 'System'
            : (conversation.customer_name || 'Guest');
        const attachment = m.attachment_name
          ? ' [' + (phase2.attachmentKind(m.attachment_type || '') === 'video'
            ? 'Video sent' : phase2.attachmentKind(m.attachment_type || '') === 'image'
              ? 'Photo sent' : 'File sent') + ']' : '';
        lines.push('[' + (m.created_at ? new Date(m.created_at).toISOString() : '')
          + '] ' + who + ': ' + m.message + attachment);
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition',
        'attachment; filename="goince-chat-' + conversation.id + '.txt"');
      res.send(lines.join('\n') + '\n');
    } catch (err) {
      console.error('Chat service: transcript download error:', err);
      res.status(500).json({ error: 'The transcript could not be downloaded. Please try again.' });
    }
  });

  // Poll messages. An unknown identifier sees an empty list — never
  // another conversation's messages (the identifier IS the key).
  app.get('/api/conversations/:identifier/messages', async (req, res) => {
    // Lazy auto-close tick: the customer's own poll is traffic
    // too, so an idle chat closes even if the console is shut
    // and the host slept the timer. Throttled inside the sweep;
    // the closed state shows on this or the next poll.
    maybeAutoCloseInactive().catch(() => {});
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      const current = validIdentifier(identifier)
        ? await findCurrentConversation(identifier) : null;
      // Status + remembered profile ride every poll: the widget
      // learns about an agent-side close (and that details are
      // already known, so it never asks again) without a reload.
      const profile = validIdentifier(identifier)
        ? profilePayload(await loadVisitorProfile(identifier).catch(() => null)) : null;
      if (!current) {
        return res.json({
          messages: [], status: 'open', conversationId: null, profile,
          account: { signedIn: false, name: null, photoUrl: null },
        });
      }
      const sinceId = parseInt(req.query.since_id, 10);
      let messages = (await getMessages(current.id,
        Number.isFinite(sinceId) ? sinceId : null))
        .filter((m) => !isInternalMessage(m));
      res.json({
        messages: messages.map(publicMessage),
        adminSeenAt: current.admin_seen_at || null,
        blocked: !!Number(current.blocked || 0),
        status: publicStatus(current),
        closedBy: current.closed_by || null,
        conversationId: current.id,
        csatRating: current.csat_rating ? Number(current.csat_rating) : null,
        csatReason: improvements.cleanCsatReason(current.csat_reason, current.csat_rating),
        queue: await queuePayloadFor(current, await getConfig()),
        callbackEnabled: (await getConfig()).callbackEnabled !== false,
        // Auto-open setting rides the poll too, so toggling it in
        // Settings reaches an already-open shop page without a
        // reload (the widget also gets it from /api/config).
        autoOpenEnabled: (await getConfig()).autoOpenEnabled !== false,
        propertyActive: (await getConfig()).propertyActive !== false,
        // Auto-reply state rides the poll: the Human Support
        // button survives a reload, and hides once a human is
        // requested or an agent joins.
        autoReply: autoReplyPayload(current, await getConfig()),
        profile,
        // Account identity rides the poll too: after signing in,
        // the widget shows "Chatting as <account name>" + photo and
        // never asks for a name the shop already knows.
        account: accountPayload(current),
      });
    } catch (err) {
      console.error('Chat service: fetch messages error:', err);
      res.status(500).json({ messages: [], error: 'Could not load messages. Please try again.' });
    }
  });

  // Customer sends a message.
  app.post('/api/conversations/:identifier/messages', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      if (liveChatOff(await getConfig())) {
        return res.status(403).json({ error: LIVE_CHAT_OFF_ERROR, liveChatOff: true });
      }
      const check = validMessage(req.body && req.body.message);
      if (!check.ok) return res.status(400).json({ error: check.error });
      const ipHash = chatConfig.hashIp(req.ip);
      let conversation = await getOrCreateConversation(identifier, 'Guest');
      conversation = await saveProfile(conversation, req.body || {});
      // Blocked visitor (by identifier or by IP hash): plain notice,
      // nothing stored.
      if (await isBlockedVisitor(conversation, ipHash)) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      // A message never reopens a closed chat by itself. The
      // widget replaces the composer with Start new chat; a stale
      // composer gets this plain refusal (and no quota is eaten).
      if (isClosedConversation(conversation)) {
        return res.status(409).json({ ...closedRefusal(), conversationId: conversation.id });
      }
      const cfg = await getConfig();
      if (cfg.linkFilter && chatConfig.containsLink(check.text)) {
        return res.status(400).json({ error: 'Links are not allowed in chat messages. Please remove the link and try again.' });
      }
      // Rate limit AFTER the blocked/link refusals, and only a send
      // that goes ahead commits quota (fix/chat-www-cors) — a
      // customer told "remove the link" can retry straight away
      // instead of also hitting "too many messages".
      if (!sendAllowed(identifier, ipHash)) return res.status(429).json({ error: 'Too many messages. Please wait a minute and try again.' });
      sendCommit(identifier, ipHash);
      try { await db.query('UPDATE chat_conversations SET ip_hash = ? WHERE id = ?', [configCache.recordVisitorIp === false ? null : ipHash, conversation.id]); } catch (e) { /* ignore */ }
      const insertId = await insertChatMessage(conversation.id, 'customer', check.text, null, null);
      const result = { insertId };
      try {
        await db.query(
          'UPDATE chat_conversations SET last_message_at = NOW(), unread_admin = unread_admin + 1 WHERE id = ?',
          [conversation.id]);
      } catch (e) {
        await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [conversation.id]);
      }
      // The page they are on is recorded for the admin context
      // panel (best-effort — the chat must not fail on an old DB).
      await saveCurrentPage(conversation, req.body || {});
      await saveContext(conversation, req, req.body || {});
      // Automatic reply (feat/chat-auto-reply): while no agent
      // has joined, the bot answers from live shop data (or sends
      // the fallback + Human Support button). Awaited so the
      // widget can render the answer at once; the poll dedupes by
      // message id. A bot failure never fails the customer's send.
      const bot = await maybeAutoReply(conversation, check.text, cfg)
        .catch(() => ({ handled: false, answered: false, message: null, showHumanButton: false }));
      // Phase 3 away alert (fire-and-forget; never blocks the
      // send). Suppressed when the bot answered — the owner does
      // not need an email for a handled question. Escalation
      // alerts inside escalateToHuman (throttled either way).
      if (!bot.answered) {
        maybeSendAwayAlert(conversation, check.text).catch(() => { /* logged inside */ });
        // Offline/away message -> Open ticket (owner toggle in
        // Settings > Tickets), so it is never lost unseen.
        await maybeAutoTicketOffline(conversation, check.text).catch(() => null);
      }
      await applyWidgetDepartment(conversation, req.body || {});
      // The saved CUSTOMER message by id — the latest row may now
      // be the bot's answer, which rides separately below.
      const [savedRows] = await db.query(
        'SELECT id, sender, message, created_at FROM chat_messages WHERE conversation_id = ? AND id = ?',
        [conversation.id, insertId]).catch(() => [[]]);
      const saved = (savedRows || []).find((m) => Number(m.id) === Number(insertId)) || null;
      res.status(201).json({
        message: saved ? publicMessage(saved) : { id: result.insertId, sender: 'customer', message: check.text },
        autoReply: {
          message: bot.message || null,
          showHumanButton: !!bot.showHumanButton,
          humanRequested: !!Number(conversation.human_requested || 0),
          name: cfg.autoReplyName || 'অটো রিপ্লাই',
          humanLabel: cfg.autoReplyHumanLabel || 'মানব সাপোর্ট',
        },
      });
    } catch (err) {
      console.error('Chat service: send message error:', err);
      res.status(500).json({ error: 'The message could not be sent. Please try again.' });
    }
  });

  // Customer sends a photo/video/PDF/voice note. Two wire formats,
  // one handler: multipart /upload (kept working; console/API clients)
  // and JSON /attach-json { fileName, dataBase64, voice, message },
  // which the website widget uses because cross-origin multipart
  // POSTs to this host never reach the app (LiteSpeed lsnode
  // dispatch), while JSON sends work. Blocked visitors cannot
  // upload; type is sniffed from magic bytes; size is capped by the
  // owner setting (default 5 MB photos/PDF, 20 MB video).
  async function handleCustomerUpload(req, res, receive) {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const cfg = await getConfig();
      if (liveChatOff(cfg)) return res.status(403).json({ error: LIVE_CHAT_OFF_ERROR, liveChatOff: true });
      if (!cfg.uploadsEnabled) return res.status(403).json({ error: 'File sending is turned off right now.' });
      const uploadIpHash = chatConfig.hashIp(req.ip);
      let conversation = await getOrCreateConversation(identifier, 'Guest');
      if (await isBlockedVisitor(conversation, uploadIpHash)) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      if (isClosedConversation(conversation)) {
        return res.status(409).json({ ...closedRefusal(), conversationId: conversation.id });
      }
      // IP cap is generous (shared carrier/office NAT); the
      // per-identifier cap is the anti-spam line. Quota commits
      // only once the file itself has validated, so a wrong-type
      // or too-large pick does not eat the customer's allowance.
      if (!actionAllowed('upload', identifier, 10)
        || !actionAllowed('upload-ip', uploadIpHash, 60)) {
        return res.status(429).json({ error: 'Too many files. Please wait a minute and try again.' });
      }
      const { fields, attachment } = await receive(req, cfg);
      actionCommit('upload', identifier, 60 * 1000);
      actionCommit('upload-ip', uploadIpHash, 60 * 1000);
      const caption = chatConfig.cleanText(fields.message, MAX_MESSAGE_LENGTH);
      if (cfg.linkFilter && caption && chatConfig.containsLink(caption)) {
        try { await fs.promises.unlink(path.join(uploadDir, attachment.name)); } catch (e) { /* ignore */ }
        return res.status(400).json({ error: 'Links are not allowed in chat messages. Please remove the link and try again.' });
      }
      let id;
      try {
        id = await insertAttachmentMessage(conversation.id, 'customer', caption, attachment);
      } catch (e) {
        try { await fs.promises.unlink(path.join(uploadDir, attachment.name)); } catch (e2) { /* ignore */ }
        throw e;
      }
      try {
        await db.query(
          'UPDATE chat_conversations SET last_message_at = NOW(), unread_admin = unread_admin + 1, ip_hash = ? WHERE id = ?',
          [configCache.recordVisitorIp === false ? null : chatConfig.hashIp(req.ip), conversation.id]);
      } catch (e) { /* best effort */ }
      // Auto reply: a caption is a question the bot can try; a
      // bare photo/voice/video needs human eyes/ears, so the chat
      // counts as not bot-handled and the ring sounds (until an
      // agent joins or the customer asks something answerable).
      let bot = { handled: false, answered: false, message: null, showHumanButton: false };
      if (caption) {
        bot = await maybeAutoReply(conversation, caption, cfg).catch(() => bot);
      } else if (cfg.autoReplyEnabled !== false && isUnjoinedRow(conversation)
        && !Number(conversation.human_requested || 0)) {
        await updateBotState(conversation, { bot_handled: 0 }).catch(() => {});
      }
      // A photo/PDF is a customer message too — same away alert
      // (suppressed when the bot answered the caption).
      if (!bot.answered) {
        maybeSendAwayAlert(conversation, caption || (attachment.kind === 'video' ? '[Video sent]' : attachment.kind === 'image' ? '[Photo sent]' : attachment.kind === 'audio' ? '[Voice message sent]' : '[File sent]')).catch(() => { /* logged inside */ });
      }
      res.status(201).json({
        message: publicMessage({
          id, sender: 'customer', message: caption, created_at: new Date(),
          attachment_name: attachment.name, attachment_type: attachment.type,
          attachment_size: attachment.size, attachment_original: attachment.original,
        }),
        autoReply: {
          message: bot.message || null,
          showHumanButton: !!bot.showHumanButton,
          humanRequested: !!Number(conversation.human_requested || 0),
          name: cfg.autoReplyName || 'অটো রিপ্লাই',
          humanLabel: cfg.autoReplyHumanLabel || 'মানব সাপোর্ট',
        },
      });
    } catch (err) {
      if (err && err.status) return res.status(err.status).json({ error: err.message });
      console.error('Chat service: customer upload error:', err);
      res.status(500).json({ error: 'The file could not be sent. Please try again.' });
    }
  }
  app.post('/api/conversations/:identifier/upload',
    (req, res) => handleCustomerUpload(req, res, receiveUpload));
  app.post('/api/conversations/:identifier/attach-json',
    (req, res) => handleCustomerUpload(req, res,
      (r, cfg) => receiveJsonUpload(r.body, cfg)));


  // Human Support button (feat/chat-auto-reply): shown under a
  // bot fallback message. Clicking marks the chat waiting-for-
  // human — amber row + continuous ring in the console until an
  // agent joins — and leaves a system line in the thread. The bot
  // stops answering this chat from here on. Idempotent: repeated
  // taps add nothing; an already-joined chat just reports joined.
  app.post('/api/conversations/:identifier/human-support', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const cfg = await getConfig();
      if (liveChatOff(cfg)) return res.status(403).json({ error: LIVE_CHAT_OFF_ERROR, liveChatOff: true });
      const conversation = await findCurrentConversation(identifier);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
      if (await isBlockedVisitor(conversation, chatConfig.hashIp(req.ip))) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      if (isClosedConversation(conversation)) {
        return res.status(409).json({ ...closedRefusal(), conversationId: conversation.id });
      }
      if (!isUnjoinedRow(conversation)) {
        return res.json({
          ok: true, joined: true, humanRequested: false,
          autoReply: autoReplyPayload(conversation, cfg),
        });
      }
      if (!actionAllowed('human-support', identifier, 5)) {
        return res.status(429).json({ error: 'Too many requests. Please wait a few minutes and try again.' });
      }
      actionCommit('human-support', identifier, 10 * 60 * 1000);
      const already = !!Number(conversation.human_requested || 0);
      let message = null;
      if (!already) {
        const botName = cfg.autoReplyName || 'অটো রিপ্লাই';
        const ackId = await insertChatMessage(conversation.id, 'bot',
          'ঠিক আছে, আমি আপনাকে মানব সাপোর্টের সাথে যুক্ত করছি। অনুগ্রহ করে একটু অপেক্ষা করুন — একজন এজেন্ট এই চ্যাটে যোগ দেবেন।',
          { name: botName }, null).catch(() => null);
        if (ackId) {
          message = publicMessage({
            id: ackId, sender: 'bot', sender_name: botName,
            message: 'ঠিক আছে, আমি আপনাকে মানব সাপোর্টের সাথে যুক্ত করছি। অনুগ্রহ করে একটু অপেক্ষা করুন — একজন এজেন্ট এই চ্যাটে যোগ দেবেন।',
            created_at: new Date(),
          });
        }
        await escalateToHuman(conversation, 'customer-requested',
          'Customer requested human support');
      }
      res.json({
        ok: true, joined: false, humanRequested: true, message,
        autoReply: autoReplyPayload(conversation, cfg),
        queue: await queuePayloadFor(
          { ...conversation, human_requested: 1 }, cfg),
      });
    } catch (err) {
      console.error('Chat service: human support error:', err);
      res.status(500).json({ error: 'Human support could not be requested right now. Please try again.' });
    }
  });


  // Callback request (feat/chat-improvements): when offline or
  // busy, the customer leaves a mobile number + preferred time.
  // Creates a Callback ticket + a due activity/task (both existing
  // console surfaces), saves the phone to the profile, and leaves
  // a system line in the thread. One open callback per chat —
  // repeat taps return the existing request instead of duplicates.
  // Rate limited per visitor + IP; a bad number eats no quota.
  app.post('/api/conversations/:identifier/callback', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const cfg = await getConfig();
      if (cfg.callbackEnabled === false) {
        return res.status(403).json({ error: 'Callback requests are turned off right now. Please send us a message instead.' });
      }
      const clean = improvements.cleanCallback(req.body || {}, chatConfig.normalizeBdPhone);
      if (!clean.ok) return res.status(400).json({ error: clean.error });
      let conversation = await findCurrentConversation(identifier);
      if (conversation && await isBlockedVisitor(conversation, chatConfig.hashIp(req.ip))) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      if (!conversation || isClosedConversation(conversation)) {
        conversation = await createConversationForVisitor(
          identifier, clean.name || 'Guest', null, conversation);
      }
      if (Number(conversation.blocked || 0)) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      // Existing open callback on this chat: report it, do not
      // create a second ticket/task for the same request.
      try {
        const [existing] = await db.query(
          "SELECT id FROM chat_tickets WHERE conversation_id = ? AND source = 'callback' AND status IN ('open', 'pending') ORDER BY id DESC",
          [conversation.id]);
        if (existing && existing.length) {
          return res.json({ ok: true, alreadyRequested: true, ticketId: Number(existing[0].id), conversationId: conversation.id });
        }
      } catch (e) { /* tickets table not migrated yet — insert below reports honestly */ }
      const ipHash = chatConfig.hashIp(req.ip);
      if (!actionAllowed('callback', identifier, 3)
        || !actionAllowed('callback-ip', ipHash, 10)) {
        return res.status(429).json({ error: 'Too many callback requests. Please wait a while and try again.' });
      }
      actionCommit('callback', identifier, 60 * 60 * 1000);
      actionCommit('callback-ip', ipHash, 60 * 60 * 1000);
      await saveProfile(conversation, { name: clean.name, phone: clean.phone });
      const subject = chatConfig.cleanText(
        'Callback request: ' + (clean.name || conversation.customer_name || 'Guest')
        + ' (' + clean.phone + ') — ' + clean.preferredTimeLabel
        + (clean.note ? ': ' + clean.note : ''), 255);
      let ticketId = null;
      try {
        const [result] = await db.query(
          'INSERT INTO chat_tickets (conversation_id, subject, customer_name, customer_phone, '
          + 'customer_email, priority, status, department_id, department_name, source, created_by_name) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [conversation.id, subject,
            clean.name || conversation.customer_name || 'Guest', clean.phone,
            chatConfig.cleanEmail(conversation.customer_email),
            'high', 'open',
            cfg.departmentsEnabled === true ? (conversation.department_id || null) : null,
            cfg.departmentsEnabled === true ? (conversation.department_name || null) : null,
            'callback', 'Callback request']);
        ticketId = result.insertId;
      } catch (e) {
        console.error('Chat service: callback ticket error:', e && e.message);
        return res.status(500).json({ error: 'The callback request could not be saved. Please try again.' });
      }
      // Due task on the Activities page. Preferred slot in Dhaka
      // time (UTC+6, no DST): today if still ahead, else tomorrow.
      try {
        const slotHour = { asap: null, morning: 10, afternoon: 14, evening: 19 }[clean.preferredTime];
        let dueAt;
        if (slotHour === null) dueAt = new Date(Date.now() + 60 * 60 * 1000);
        else {
          const dhaka = new Date(Date.now() + 6 * 60 * 60 * 1000);
          dhaka.setUTCHours(slotHour, 0, 0, 0);
          dueAt = new Date(dhaka.getTime() - 6 * 60 * 60 * 1000);
          if (dueAt.getTime() <= Date.now()) dueAt = new Date(dueAt.getTime() + 24 * 60 * 60 * 1000);
        }
        await db.query(
          'INSERT INTO chat_activities (contact_key, conversation_id, type, title, due_at, created_by) VALUES (?, ?, ?, ?, ?, ?)',
          [tawk.contactKeyForConversation(conversation), conversation.id, 'call',
            chatConfig.cleanText('Call back ' + (clean.name || conversation.customer_name || 'Guest')
              + ' on ' + clean.phone + ' — ' + clean.preferredTimeLabel
              + (clean.note ? ' (' + clean.note + ')' : ''), 255),
            dueAt, 'Callback request']);
      } catch (e) { /* ticket already saved; task is best-effort */ }
      try {
        await insertChatMessage(conversation.id, 'system',
          'কলব্যাক অনুরোধ: ' + clean.phone + ' নম্বরে ফোন করতে বলা হয়েছে।',
          null, null);
        await db.query(
          'UPDATE chat_conversations SET last_message_at = NOW(), unread_admin = unread_admin + 1 WHERE id = ?',
          [conversation.id]);
      } catch (e) { /* ticket + task already saved */ }
      if (typeof mailNotify === 'function') {
        mailNotify('ticket', { subject, ticketId }).catch(() => {});
      }
      return res.status(201).json({
        ok: true, ticketId, conversationId: conversation.id,
        preferredTime: clean.preferredTime,
      });
    } catch (err) {
      console.error('Chat service: callback error:', err);
      return res.status(500).json({ error: 'The callback request could not be saved. Please try again.' });
    }
  });

  // CSAT: one thumbs up/down after the conversation is closed
  // (either side closed it; legacy resolved counts). A second
  // vote, or a vote on an open conversation, is refused — the
  // first rating stands. The widget may name the conversation it
  // is rating, so starting a new chat first cannot steal the vote.
  app.post('/api/conversations/:identifier/csat', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const rating = Number(req.body && req.body.rating);
      if (rating !== 1 && rating !== -1) return res.status(400).json({ error: 'Please choose thumbs up or thumbs down.' });
      const cfg = await getConfig();
      if (!cfg.csatEnabled || cfg.chatRatingEnabled === false) return res.status(403).json({ error: 'Rating is turned off right now.' });
      let conversation = null;
      const wantedId = parseInt(req.body && req.body.conversationId, 10);
      if (Number.isFinite(wantedId) && wantedId > 0) {
        const rows = await findVisitorConversations(identifier);
        conversation = rows.find((c) => Number(c.id) === wantedId) || null;
      } else {
        conversation = await findCurrentConversation(identifier);
      }
      if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
      if (!isClosedConversation(conversation)) {
        return res.status(409).json({ error: 'You can rate this chat after it is closed.' });
      }
      const comment = chatConfig.cleanText(req.body && req.body.comment, 500) || null;
      // Reason chip (fixed keys only, must match the rating).
      const reasonRaw = req.body && req.body.reason;
      const reason = cfg.csatReasonsEnabled === false ? null
        : improvements.cleanCsatReason(reasonRaw, rating);
      if (reasonRaw && cfg.csatReasonsEnabled !== false && !reason) {
        return res.status(400).json({ error: 'Please choose a valid reason for your rating.' });
      }
      if (conversation.csat_rating) {
        // Same rating + a comment/reason not saved yet: accept
        // them (the widget sends rating first, details after).
        if (Number(conversation.csat_rating) === rating
          && ((comment && !conversation.csat_comment)
            || (reason && !conversation.csat_reason))) {
          try {
            await db.query(
              'UPDATE chat_conversations SET csat_comment = COALESCE(csat_comment, ?), csat_reason = COALESCE(csat_reason, ?) WHERE id = ?',
              [comment, reason, conversation.id]);
          } catch (e) {
            try {
              await db.query(
                'UPDATE chat_conversations SET csat_comment = ? WHERE id = ? AND csat_comment IS NULL',
                [comment, conversation.id]);
            } catch (e2) { /* column not migrated yet */ }
          }
          return res.json({ ok: true, csatRating: rating, csatComment: comment, csatReason: reason });
        }
        return res.status(409).json({ error: 'Thanks — you have already rated this chat.', csatRating: Number(conversation.csat_rating) });
      }
      try {
        await db.query(
          'UPDATE chat_conversations SET csat_rating = ?, csat_at = NOW(), csat_comment = ?, csat_reason = ? WHERE id = ? AND csat_rating IS NULL',
          [rating, comment, reason, conversation.id]);
      } catch (e) {
        try {
          await db.query(
            'UPDATE chat_conversations SET csat_rating = ?, csat_at = NOW(), csat_comment = ? WHERE id = ? AND csat_rating IS NULL',
            [rating, comment, conversation.id]);
        } catch (e2) {
          await db.query(
            'UPDATE chat_conversations SET csat_rating = ?, csat_at = NOW() WHERE id = ? AND csat_rating IS NULL',
            [rating, conversation.id]);
        }
      }
      res.json({ ok: true, csatRating: rating, csatComment: comment, csatReason: reason });
    } catch (err) {
      console.error('Chat service: csat error:', err);
      res.status(500).json({ error: 'The rating could not be saved. Please try again.' });
    }
  });

  // Order-status lookup (Phase 2): the customer gives order number
  // + phone in the widget; this service asks the SHOP over HTTPS
  // (shared secret) — never the shop DB. The shop answers only an
  // exact order+phone match; every other outcome gets the same
  // generic message, so order numbers cannot be enumerated.
  app.post('/api/conversations/:identifier/order-status', async (req, res) => {
    const generic = 'We could not find an order with that number and phone. Please check both and try again.';
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const cfg = await getConfig();
      if (!cfg.orderLookupEnabled) return res.status(403).json({ error: 'Order lookup is turned off right now. Please send us a message instead.' });
      let conversation = await getOrCreateConversation(identifier, 'Guest');
      if (await isBlockedVisitor(conversation, chatConfig.hashIp(req.ip))) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      if (isClosedConversation(conversation)) {
        return res.status(409).json({ ...closedRefusal(), conversationId: conversation.id });
      }
      // Per-identifier 5/10min is the anti-enumeration line; the IP
      // cap is generous because BD carriers share one NAT IP across
      // many real customers.
      if (!actionAllowed('order-status', identifier, 5)
        || !actionAllowed('order-status-ip', chatConfig.hashIp(req.ip), 45)) {
        return res.status(429).json({ error: 'Too many tries. Please wait a few minutes and try again.' });
      }
      const orderNumber = String((req.body && (req.body.orderNumber || req.body.order_number)) || '').replace(/\D/g, '');
      const phone = String((req.body && req.body.phone) || '').trim();
      // Empty fields do not eat the anti-enumeration quota (audit).
      if (!orderNumber || !phone) return res.status(400).json({ error: generic });
      actionCommit('order-status', identifier, 10 * 60 * 1000);
      actionCommit('order-status-ip', chatConfig.hashIp(req.ip), 10 * 60 * 1000);
      const order = await lookupOrderStatus(orderNumber, phone);
      if (!order) return res.status(404).json({ error: generic });
      // Leave a system note in the thread so the admin sees what the
      // customer already checked (closed chats are refused above).
      const noteText = 'Order #' + order.id + ' status: ' + order.status
        + (order.estimate ? ' — ' + order.estimate : '');
      let messageId = null;
      try {
        messageId = await insertChatMessage(conversation.id, 'system', noteText, null, null);
        await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [conversation.id]);
      } catch (e) { /* the card still shows */ }
      res.json({
        ok: true, order,
        message: messageId ? { id: messageId, sender: 'system', message: noteText, created_at: new Date() } : null,
      });
    } catch (err) {
      console.error('Chat service: order-status error:', err);
      res.status(500).json({ error: 'Order status could not be checked right now. Please try again.' });
    }
  });

  // Product card for the order form (feat/chat-advanced): the
  // widget asks for the product on the page it is on (or a card it
  // already holds, to refresh price/stock). Live knowledge only —
  // the shop re-validates everything at order submit.
  app.post('/api/conversations/:identifier/order-product', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const cfg = await getConfig();
      if (cfg.chatOrderEnabled === false) {
        return res.status(403).json({ error: 'Ordering from chat is turned off right now.' });
      }
      const productId = parseInt(req.body && req.body.productId, 10);
      if (!Number.isFinite(productId) || productId <= 0) {
        return res.status(400).json({ error: 'Please choose a product first.' });
      }
      if (!actionAllowed('order-product', identifier, 30)) {
        return res.status(429).json({ error: 'Too many tries. Please wait a few minutes and try again.' });
      }
      actionCommit('order-product', identifier, 10 * 60 * 1000);
      const knowledge = await fetchShopKnowledge();
      const product = knowledge
        ? knowledge.products.find((x) => Number(x.id) === productId) : null;
      if (!product) return res.status(404).json({ error: 'This product is not available right now.' });
      const card = autoReply.productCard(product, knowledge,
        String(opts.shopApiUrl || 'https://goince.com').replace(/\/+$/, ''));
      return res.json({ ok: true, card: cleanMessageMeta({ cards: [card] }).cards[0] });
    } catch (err) {
      console.error('Chat service: order-product error:', err);
      return res.status(500).json({ error: 'Product could not be loaded right now.' });
    }
  });

  // Place a COD order from chat (feat/chat-advanced). The widget
  // form posts here; validation + rate limits run here AND on the
  // shop. On success: confirmation message with order card in the
  // thread (customer + agent both see it), the conversation is
  // stamped for the inbox badge + thread order panel, and the
  // customer's name/phone is remembered like the profile form.
  // (No sales accounting/report — owner removed it as clutter;
  // the shop order itself is the record.)
  app.post('/api/conversations/:identifier/order', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const cfg = await getConfig();
      if (cfg.chatOrderEnabled === false) {
        return res.status(403).json({ error: 'Ordering from chat is turned off right now. Please order from the website or send us a message.' });
      }
      let conversation = await getOrCreateConversation(identifier, 'Guest');
      if (await isBlockedVisitor(conversation, chatConfig.hashIp(req.ip))) {
        return res.status(403).json({ error: 'Messaging is unavailable for this visitor.', blocked: true });
      }
      if (isClosedConversation(conversation)) {
        return res.status(409).json({ ...closedRefusal(), conversationId: conversation.id });
      }
      const body = req.body || {};
      const productId = parseInt(body.productId, 10);
      const quantity = parseInt(body.quantity, 10);
      const customerName = chatConfig.cleanText(body.customerName, 80);
      const phone = chatConfig.normalizeBdPhone(body.phone);
      const address = chatConfig.cleanText(body.address, 500);
      const deliveryZone = body.deliveryZone === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka';
      const idempotencyKey = /^[A-Za-z0-9_-]{8,64}$/.test(String(body.idempotencyKey || ''))
        ? String(body.idempotencyKey) : null;
      if (!Number.isFinite(productId) || productId <= 0) {
        return res.status(400).json({ error: 'Please choose a product first.' });
      }
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 5) {
        return res.status(400).json({ error: 'Quantity must be between 1 and 5 for a chat order.' });
      }
      if (customerName.length < 2) return res.status(400).json({ error: 'Please write your full name.' });
      if (!phone) return res.status(400).json({ error: 'Please give a valid Bangladeshi mobile number (01XXXXXXXXX).' });
      if (address.length < 8) {
        return res.status(400).json({ error: 'Please write your full address (house/road, area, district).' });
      }
      // Rate limits: per chat visitor, per phone, per IP (generous —
      // BD carriers share NAT IPs). A duplicate retry with the same
      // idempotency key is answered by the shop, not blocked here,
      // only when it is the same key as the last attempt.
      const lastKey = lastOrderKeyByConv.get(conversation.id);
      const isRetry = !!(idempotencyKey && lastKey === idempotencyKey);
      if (!isRetry) {
        if (!actionAllowed('chat-order', identifier, 3)
          || !actionAllowed('chat-order-phone', phone, 3)
          || !actionAllowed('chat-order-ip', chatConfig.hashIp(req.ip), 30)) {
          return res.status(429).json({ error: 'Too many orders from this chat. Please wait a few minutes, or message us and we will help.' });
        }
        actionCommit('chat-order', identifier, 60 * 60 * 1000);
        actionCommit('chat-order-phone', phone, 60 * 60 * 1000);
        actionCommit('chat-order-ip', chatConfig.hashIp(req.ip), 60 * 60 * 1000);
        if (idempotencyKey) lastOrderKeyByConv.set(conversation.id, idempotencyKey);
      }
      const result = await createShopOrder({
        productId, quantity, customerName, phone, address, deliveryZone,
        chatConversationId: conversation.id,
        userId: conversation.shop_user_id || conversation.user_id || null,
        idempotencyKey,
      });
      if (!result.ok) {
        return res.status(result.status >= 400 && result.status < 500 ? result.status : 502)
          .json({ ok: false, code: result.code, error: result.error });
      }
      const order = result.order;
      // Remember name/phone on the conversation + visitor profile,
      // exactly like the profile form (never the address — the shop
      // order owns it).
      try {
        await db.query(
          'UPDATE chat_conversations SET customer_name = ?, customer_phone = ? WHERE id = ?',
          [customerName, phone, conversation.id]);
        const existing = await loadVisitorProfile(identifier).catch(() => null);
        await saveVisitorProfile(identifier, {
          name: customerName, phone,
          email: existing ? existing.email : null, asked: true,
        });
      } catch (e) { /* order already placed */ }
      if (!result.duplicate) {
        try {
          await db.query(
            `UPDATE chat_conversations
                SET last_chat_order_id = ?, last_chat_order_total = ?,
                    last_chat_order_at = NOW(), chat_order_count = COALESCE(chat_order_count, 0) + 1,
                    unread_admin = COALESCE(unread_admin, 0) + 1, last_message_at = NOW()
              WHERE id = ?`,
            [order.id, order.total || 0, conversation.id]);
        } catch (e) {
          try {
            await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?',
              [conversation.id]);
          } catch (e2) { /* ignore */ }
        }
      }
      const money = autoReply.money;
      const confirmText = result.duplicate
        ? `আপনার অর্ডারটি আগেই নেওয়া হয়েছে — অর্ডার #${order.id}। মোট ${money(order.total)} (ক্যাশ অন ডেলিভারি)। ধন্যবাদ!`
        : `✅ অর্ডার সম্পন্ন হয়েছে! অর্ডার #${order.id}\n`
          + `${order.productName || 'পণ্য'} × ${order.quantity || quantity} — ${money(order.subtotal)}\n`
          + `ডেলিভারি চার্জ: ${Number(order.deliveryCharge) > 0 ? money(order.deliveryCharge) : 'ফ্রি'}\n`
          + `সর্বমোট: ${money(order.total)} (ক্যাশ অন ডেলিভারি — পণ্য হাতে পেয়ে টাকা দেবেন)\n`
          + 'আমরা শীঘ্রই ফোনে অর্ডারটি নিশ্চিত করব। ধন্যবাদ!';
      const meta = { order: {
        id: order.id, productName: order.productName || '',
        quantity: order.quantity || quantity, total: order.total,
        deliveryCharge: order.deliveryCharge, status: order.status || 'Pending',
      } };
      let message = null;
      if (!result.duplicate) {
        const botName = cfg.autoReplyName || 'অটো রিপ্লাই';
        const messageId = await insertChatMessage(
          conversation.id, 'bot', confirmText, { name: botName }, null, meta)
          .catch(() => null);
        if (messageId) {
          message = publicMessage({
            id: messageId, sender: 'bot', message: confirmText,
            sender_name: botName, created_at: new Date(),
            meta_json: JSON.stringify(meta),
          });
        }
        // Agent heads-up email when nobody is in the console (same
        // throttled away-alert path as a customer message).
        maybeSendAwayAlert(conversation,
          'New chat order #' + order.id + ' — ' + (order.productName || '')
          + ' — total ' + money(order.total)).catch(() => {});
      }
      return res.json({ ok: true, duplicate: !!result.duplicate, order, message });
    } catch (err) {
      console.error('Chat service: chat order error:', err);
      return res.status(500).json({ error: 'The order could not be placed. Please try again.' });
    }
  });

  // Serve an uploaded file. Only the unguessable stored-name shape
  // is served, with the sniffed type and nosniff — never a path the
  // caller controls.
  app.get('/uploads/:name', (req, res) => {
    const name = String(req.params.name || '');
    if (!phase2.STORED_NAME_RE.test(name)) return res.status(404).send('Not found');
    const ext = name.split('.').pop();
    // Explicit audio/video types (never octet-stream for a known
    // extension — with nosniff an octet-stream voice note is a
    // silent player), inline disposition and byte ranges so every
    // browser can play/seek voice notes and videos.
    res.setHeader('Content-Type', phase2.MIME_BY_EXT[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(path.join(uploadDir, name), (err) => {
      if (err && !res.headersSent) res.status(404).send('Not found');
    });
  });

  // ---------- admin JSON API (shared secret, server-to-server) ----------
  app.get('/api/admin/conversations', requireServiceSecret, async (req, res) => {
    try {
      const rows = await listConversations();
      res.json({ conversations: rows.map(publicConversationRow) });
    } catch (err) {
      console.error('Chat service: admin list error:', err);
      res.status(500).json({ error: 'Could not load conversations.' });
    }
  });

  app.get('/api/admin/conversations/:id/messages', requireServiceSecret, async (req, res) => {
    try {
      const messages = (await getMessages(req.params.id)).filter((m) => !isInternalMessage(m));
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
      if (isClosedConversation(convRows[0])) {
        return res.status(409).json({ ...closedRefusal(), conversationId: convRows[0].id });
      }
      const cfg = await getConfig();
      const identity = {
        agentId: null, name: cfg.shopName || 'Goince', email: '', source: 'shop',
        isOwner: true, key: 'shop-api',
      };
      // Same lock-until-joined rule as the console: the secret API
      // never silently steals a chat. takeover:true is the explicit
      // claim-then-reply; anything else on an unjoined/other-joined
      // chat is a plain 409.
      const takeover = !!(req.body && (req.body.takeover === true || req.body.takeover === '1'));
      const gate = takeover
        ? await claimJoin(convRows[0], identity, true)
        : requireJoined(convRows[0], identity);
      if (!gate.ok) return res.status(gate.status || 409).json(gateErrorBody(gate));
      await insertChatMessage(req.params.id, 'admin', check.text, identity, null);
      await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [req.params.id]);
      res.json({ success: true, joinedBy: gate.joined });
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
      const [[row]] = await db.query("SELECT COALESCE(SUM(unread_admin), 0) AS c FROM chat_conversations WHERE status = 'open'");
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
        const cleared = await chatLogin.clearChatLogin(db);
        if (cleared && cleared.key) await unassignAgentChats(cleared.key);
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
      if (err && err.status === 409) {
        return res.status(409).json({ error: err.message });
      }
      console.error('Chat service: set chat login error:', err);
      return res.status(500).json({ error: 'The chat login could not be saved. Please try again.' });
    }
  });

  // Messaging-keys status for the shop admin Messages tab: which
  // keys are saved here + the non-secret ids, so the shop cards
  // show the real state. Secret VALUES never leave this service.
  function messagingKeysStatus(cfg) {
    return {
      turnEnabled: cfg.turnEnabled === true,
      turnKeyId: cfg.turnKeyId || '',
      turnTokenSet: !!cfg.turnApiToken,
      telegramTokenSet: !!cfg.telegramBotToken,
      telegramChatId: cfg.telegramChatId || '',
      alertEmail: cfg.alertEmail || '',
      messengerPageId: cfg.messengerPageId || '',
      messengerTokenSet: !!cfg.messengerAccessToken,
      instagramUsername: cfg.instagramUsername || '',
      instagramTokenSet: !!cfg.instagramAccessToken,
      lineId: cfg.lineId || '',
      widgetSecretSet: !!cfg.widgetApiSecret,
    };
  }
  app.get('/api/admin/messaging-keys-status', requireServiceSecret, async (req, res) => {
    try {
      const cfg = await getConfig(true);
      res.json({ success: true, keys: messagingKeysStatus(cfg) });
    } catch (err) {
      console.error('Chat service: messaging-keys-status error:', err && err.message);
      res.status(500).json({ error: 'Could not read messaging keys status.' });
    }
  });
  // Test a saved key from the shop admin (TURN / Telegram). Uses
  // the values saved in THIS service's DB — exactly what calls and
  // alerts will use. No secret is returned or logged.
  app.post('/api/admin/messaging-keys/test', requireServiceSecret, async (req, res) => {
    try {
      const kind = String((req.body || {}).kind || '');
      const cfg = await getConfig(true);
      if (kind === 'turn') {
        if (!cfg.turnKeyId || !cfg.turnApiToken) {
          return res.json({ success: true, ok: false, reason: 'No Cloudflare TURN Key ID / Secret is saved yet.' });
        }
        const result = await turnClient.testConnection({ ...cfg, turnEnabled: true });
        return res.json({ success: true, ok: !!result.ok,
          reason: result.ok ? 'Cloudflare accepted the TURN key. Calls can use the relay on strict networks.'
            : 'Cloudflare did not accept the TURN key. Check the Key ID and Secret, then test again.' });
      }
      if (kind === 'telegram') {
        if (!cfg.telegramBotToken || !cfg.telegramChatId) {
          return res.json({ success: true, ok: false, reason: 'Telegram Bot Token and Chat ID are both needed first.' });
        }
        const ok = await telegramNotify('Goince live chat: Telegram test message.');
        return res.json({ success: true, ok: !!ok,
          reason: ok ? 'Telegram works — a test message was sent.'
            : 'Telegram test message could not be sent. Check the Bot Token and Chat ID.' });
      }
      return res.status(400).json({ error: 'Unknown test.' });
    } catch (err) {
      console.error('Chat service: messaging-keys test error:', err && err.message);
      res.status(500).json({ error: 'The test could not run.' });
    }
  });

  // Shop-owned values pushed on Settings save: delivery charges +
  // shop name, so canned replies ({delivery_inside}) always show
  // the real current amounts. Secret-guarded like chat-login.
  // Also every messaging key edited in shop Admin > Settings >
  // Messages (TURN, Telegram, alert email, Messenger/Instagram,
  // widget secret): saved into this service's DB config, which is
  // what calls/alerts/channels actually read. A field that is not
  // sent keeps its saved value; '' clears it.
  app.post('/api/admin/shop-config', requireServiceSecret, async (req, res) => {
    try {
      const body = req.body || {};
      const patch = {};
      if (body.deliveryInside !== undefined) patch.deliveryInside = body.deliveryInside;
      if (body.deliveryOutside !== undefined) patch.deliveryOutside = body.deliveryOutside;
      if (body.shopName !== undefined) patch.shopName = body.shopName;
      // Phase 3: whether the shop mailer is configured, so the
      // console Settings page can show the not-configured notice.
      if (body.emailConfigured !== undefined) patch.emailConfigured = body.emailConfigured;
      // Shop admin Messages tick is the same switch as the
      // console Live Chat & WhatsApp card — keep them in step.
      if (body.controlSource !== undefined) patch.controlSource = body.controlSource === 'chat' ? 'chat' : 'shop';
      const _shopControls = patch.controlSource !== 'chat';
      if (_shopControls && typeof body.liveChatEnabled === 'boolean') patch.propertyActive = body.liveChatEnabled;
      if (_shopControls && body.whatsappNumber !== undefined) patch.whatsappNumber = String(body.whatsappNumber || '');
      if (_shopControls && typeof body.whatsappButtonEnabled === 'boolean') patch.whatsappButtonEnabled = body.whatsappButtonEnabled;
      // Messaging keys (sanitizeConfig cleans/clamps each one).
      for (const key of ['turnEnabled', 'turnKeyId', 'turnApiToken',
        'telegramBotToken', 'telegramChatId', 'alertEmail',
        'messengerPageId', 'messengerAccessToken',
        'instagramUsername', 'instagramAccessToken', 'lineId',
        'widgetApiSecret']) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
      const before = await getConfig(true);
      if (patch.telegramBotToken && !before.telegramWebhookSecret
        && patch.telegramWebhookSecret === undefined) {
        patch.telegramWebhookSecret = crypto.randomBytes(16).toString('hex');
      }
      const cfg = await updateConfig(patch);
      if (patch.turnEnabled !== undefined || patch.turnKeyId !== undefined
        || patch.turnApiToken !== undefined) turnClient.clearCache();
      res.json({ success: true, deliveryInside: cfg.deliveryInside, deliveryOutside: cfg.deliveryOutside, shopName: cfg.shopName, emailConfigured: cfg.emailConfigured, keys: messagingKeysStatus(cfg) });
    } catch (err) {
      console.error('Chat service: shop-config error:', err);
      res.status(500).json({ error: 'Could not save shop config.' });
    }
  });

  // Shop-pushed customer context (Phase 2): the shop may also push
  // the signed-in customer + recent orders + country server-to-
  // server for a known chat identifier (same payload the signed
  // widget token carries). Secret-guarded; unknown identifier is a
  // plain 404 and nothing is stored.
  app.post('/api/admin/customer-context', requireServiceSecret, async (req, res) => {
    try {
      const identifier = String((req.body && req.body.identifier) || '').toLowerCase();
      if (!validIdentifier(identifier)) return res.status(400).json({ error: 'Invalid chat identifier' });
      const current = await findCurrentConversation(identifier);
      if (!current) return res.status(404).json({ error: 'Conversation not found' });
      const rows = [current];
      const shop = phase2.cleanShopContext(req.body || {});
      await db.query(
        `UPDATE chat_conversations SET
           country = COALESCE(?, country), city = COALESCE(?, city),
           country_code = COALESCE(?, country_code),
           shop_user_id = COALESCE(?, shop_user_id),
           shop_customer_name = COALESCE(?, shop_customer_name),
           shop_context_json = ?, shop_context_at = NOW(),
           user_id = COALESCE(?, user_id)
         WHERE id = ?`,
        [shop.country, shop.city, shop.countryCode, shop.userId, shop.customerName,
          JSON.stringify({
            customerName: shop.customerName,
            customerPhotoUrl: shop.customerPhotoUrl || null,
            orders: shop.orders,
          }),
          shop.userId, rows[0].id]);
      await applyShopIdentity(rows[0], shop);
      res.json({ success: true });
    } catch (err) {
      console.error('Chat service: customer-context error:', err);
      res.status(500).json({ error: 'Could not save customer context.' });
    }
  });

  // ---------- two-factor sign-in (feat/chat-2fa-logo) ----------
  // Per chat agent (chat_admin_users row incl. owner Chat Login).
  // After a correct password, an agent with 2FA on does NOT get a
  // session yet: the proven identity waits in the session as
  // chatPendingTwoFactor (5 minutes) and only the code step
  // (POST /admin/login/two-factor) turns it into a sign-in. A shop
  // sign-in whose email matches a 2FA-enabled agent is held to the
  // same code — the shop password path must not bypass chat 2FA.
  async function agentRowForIdentity(identity) {
    try {
      const rows = await chatAgents.ensureLegacyOwnerAgent(db);
      const email = String((identity && identity.email) || '').trim().toLowerCase();
      return rows.find((r) => (identity && identity.agentId
        && Number(r.id) === Number(identity.agentId))
        || (email && String(r.email || '').trim().toLowerCase() === email)) || null;
    } catch (e) { return null; }
  }
  function twoFactorLockSeconds(row) {
    const lock = chatTwoFactor.twoFactorLockState(row);
    if (!lock.locked) return 0;
    return Math.max(1, Math.ceil((new Date(row.two_factor_locked_until).getTime() - Date.now()) / 1000));
  }
  function renderLogin(req, res, extra) {
    return res.render('login', {
      error: null, lockoutSeconds: 0, lockoutKind: 'password',
      step: 'password', twoFactorEmail: null,
      csrfToken: csrfToken(req), ...(extra || {}),
    });
  }
  async function renderTwoFactorStep(req, res, pending, extra) {
    const row = await agentRowForIdentity({ agentId: pending.twoFactorAgentId, email: pending.email });
    return renderLogin(req, res, {
      step: 'two-factor', twoFactorEmail: pending.email,
      lockoutSeconds: row ? twoFactorLockSeconds(row) : 0,
      lockoutKind: 'code', ...(extra || {}),
    });
  }

  // ---------- admin UI (shop admin login, session on chat.goince.com) ----------
  // The login verifies the submitted email + password against the SHOP
  // DB's admins table (see POST /admin/login below) — the admin uses
  // the shop password they already know. Only a shop admin whose
  // effective permissions include 'chats.manage' gets a session here.
  app.get('/admin/login', (req, res) => {
    if (req.session && req.session.chatAdmin) return res.redirect('/admin');
    // Countdown for THIS browser's last attempted account only
    // (lockout is per IP+email; a fresh browser on the same office
    // IP sees a clean form).
    const attempted = req.session && req.session.chatLoginAttemptEmail;
    renderLogin(req, res, {
      lockoutSeconds: attempted ? loginLockoutSecondsLeft(loginKey(req.ip, attempted)) : 0,
    });
  });

  app.post('/admin/login', requireCsrf, async (req, res) => {
    try {
      const loginCfg = await getConfig().catch(() => null);
      if (loginCfg && Array.isArray(loginCfg.consoleIpAllowlist)
        && loginCfg.consoleIpAllowlist.length
        && !loginCfg.consoleIpAllowlist.includes(String(req.ip || ''))) {
        res.status(403);
        return renderLogin(req, res, {
          error: 'Console login is not allowed from this IP address.',
        });
      }
      const email = String(req.body.email || '').trim().toLowerCase();
      if (req.session) req.session.chatLoginAttemptEmail = email;
      const ip = loginKey(req.ip, email);
      if (loginLocked(ip)) {
        res.status(429);
        return renderLogin(req, res, {
          error: 'Too many wrong passwords — please wait and try again.',
          lockoutSeconds: loginLockoutSecondsLeft(ip),
        });
      }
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
        return renderLogin(req, res, { error: 'Email or password is incorrect.', lockoutSeconds: loginLockoutSecondsLeft(ip) });
      }
      loginAttempts.delete(ip);
      // Session-fixation guard (audit): a fresh session id on
      // sign-in, so an id planted before login cannot be reused.
      await new Promise((resolve) => {
        if (req.session && req.session.regenerate) {
          req.session.regenerate(() => resolve());
        } else resolve();
      });
      // 2FA gate (feat/chat-2fa-logo): password proven, code next.
      const identity = {
        agentId: result.agentId || null,
        name: result.name || result.email,
        email: result.email,
        roleName: result.roleName || null,
        source: result.source || 'shop',
        isOwner: !!result.isOwner,
        key: result.key || null,
        avatarUrl: result.avatarUrl || null,
      };
      const agentRow = await agentRowForIdentity(identity);
      if (agentRow && chatTwoFactor.isTwoFactorEnabled(agentRow)
        && chatAgents.publicAgent(agentRow).isActive) {
        const pending = {
          ...identity,
          // The row whose code must verify; identity.agentId stays
          // as the sign-in path gave it (shop sign-in keeps its
          // shop identity/owner flag, it just cannot skip the code).
          twoFactorAgentId: Number(agentRow.id),
          expiresAt: Date.now() + 5 * 60 * 1000,
        };
        req.session.chatPendingTwoFactor = pending;
        return renderTwoFactorStep(req, res, pending, {});
      }
      storeIdentityInSession(req, {
        agentId: result.agentId || null,
        name: result.name || result.email,
        email: result.email,
        roleName: result.roleName || null,
        source: result.source || 'shop',
        isOwner: !!result.isOwner,
        key: result.key || null,
      });
      recordAdminSeen(); // signing in is console activity (presence + away alerts)
      return res.redirect('/admin');
    } catch (err) {
      console.error('Chat service: login error:', err);
      res.status(500);
      return renderLogin(req, res, { error: 'Could not sign in. Please try again.' });
    }
  });

  app.get('/admin/login/two-factor', async (req, res) => {
    if (req.session && req.session.chatAdmin) return res.redirect('/admin');
    const pending = req.session && req.session.chatPendingTwoFactor;
    if (!pending || pending.expiresAt < Date.now()) {
      if (req.session) delete req.session.chatPendingTwoFactor;
      return res.redirect('/admin/login');
    }
    return renderTwoFactorStep(req, res, pending, {});
  });

  app.post('/admin/login/two-factor', requireCsrf, async (req, res) => {
    try {
      const pending = req.session && req.session.chatPendingTwoFactor;
      if (!pending || pending.expiresAt < Date.now()) {
        if (req.session) delete req.session.chatPendingTwoFactor;
        return renderLogin(req, res, {
          error: 'That sign-in step expired. Please sign in again.',
        });
      }
      const body = req.body || {};
      const code = String(body.backup_code || '').trim()
        || String(body.code || '').trim();
      const row = await agentRowForIdentity({ agentId: pending.twoFactorAgentId, email: pending.email });
      if (!row || !chatTwoFactor.isTwoFactorEnabled(row)
        || !chatAgents.publicAgent(row).isActive) {
        delete req.session.chatPendingTwoFactor;
        return renderLogin(req, res, {
          error: 'That sign-in step expired. Please sign in again.',
        });
      }
      const result = await chatTwoFactor.verifyLoginCode(db, row, code);
      if (!result.ok) {
        const fresh = await agentRowForIdentity({ agentId: pending.twoFactorAgentId, email: pending.email });
        const error = result.error === 'locked'
          ? 'Too many wrong codes — sign-in is locked. Please wait and try again.'
          : 'That code is not correct. Please check your authenticator app and try again.'
            + (result.attemptsLeft !== undefined
              ? ' (' + result.attemptsLeft + ' attempt(s) left before a 10-minute lock.)' : '');
        return renderTwoFactorStep(req, res, pending, {
          error,
          lockoutSeconds: fresh ? twoFactorLockSeconds(fresh) : 0,
        });
      }
      delete req.session.chatPendingTwoFactor;
      await new Promise((resolve) => {
        if (req.session && req.session.regenerate) {
          req.session.regenerate(() => resolve());
        } else resolve();
      });
      storeIdentityInSession(req, {
        agentId: pending.agentId || null,
        name: pending.name || pending.email,
        email: pending.email,
        roleName: pending.roleName || null,
        source: pending.source || 'agent',
        isOwner: !!pending.isOwner,
        key: pending.key || null,
        avatarUrl: pending.avatarUrl || null,
      });
      recordAdminSeen();
      return res.redirect('/admin');
    } catch (err) {
      console.error('Chat service: two-factor login error:', err);
      res.status(500);
      return renderLogin(req, res, { error: 'Could not sign in. Please try again.' });
    }
  });

  app.post('/admin/login/two-factor/cancel', requireCsrf, (req, res) => {
    if (req.session) delete req.session.chatPendingTwoFactor;
    return res.redirect('/admin/login');
  });

  // Logout: POST + CSRF from the profile menu (final audit — a GET
  // link can be triggered cross-site). GET kept for old bookmarks.
  app.post('/admin/logout', requireCsrf, (req, res) => {
    req.session.destroy(() => res.redirect('/admin/login'));
  });
  app.get('/admin/logout', (req, res) => {
    req.session.destroy(() => res.redirect('/admin/login'));
  });

  app.get('/admin', requireAdminUi, async (req, res) => {
    try {
      const rawRows = await loadConversationRows();
      const all = await listConversations(null, rawRows);
      const identity = currentIdentity(req);
      if (req.query.view === 'tickets') return res.redirect('/admin/tickets');
      // Inbox default view is Chats (fix/chat-activestate): only an
      // explicit ?view= in the URL selects All/Trash/Spam. Nothing
      // is remembered (no cookie/session/localStorage view), so a
      // fresh landing on /admin can never reopen an empty Spam
      // view; an explicit ?view=spam link is still honoured.
      const filter = {
        status: req.query.status === 'all' ? 'all' : (req.query.status === 'closed' || req.query.status === 'resolved') ? 'closed' : 'open',
        unreadOnly: req.query.unread === '1',
        assign: ['mine', 'unjoined', 'assigned', 'unassigned'].includes(req.query.assign) ? req.query.assign : 'all',
        agentKey: identity.key,
        departmentId: parseInt(req.query.department, 10) || null,
        q: String(req.query.q || ''),
        view: ['all', 'chats', 'trash', 'spam'].includes(req.query.view) ? req.query.view : 'chats',
        agentName: String(req.query.agent || '').slice(0, 120),
        rating: ['positive', 'negative', 'rated'].includes(req.query.rating) ? req.query.rating : '',
        tag: String(req.query.tag || '').slice(0, 60),
        minMessages: parseInt(req.query.min_messages, 10) || null,
        from: /\d{4}-\d{2}-\d{2}/.test(req.query.from || '') ? req.query.from : '',
        to: /\d{4}-\d{2}-\d{2}/.test(req.query.to || '') ? req.query.to : '',
        sort: ['created', 'updated', 'priority'].includes(req.query.sort) ? req.query.sort : 'updated',
      };
      // Default view is Open conversations (closed ones stay out of
      // the way until the admin asks for them; ?status=resolved is
      // accepted as the old name for Closed); the counts are always
      // over the whole inbox so the header stays honest.
      const filtered = await listConversations(filter, rawRows);
      const pageSize = 20;
      const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
      const page = Math.min(pageCount, Math.max(1, parseInt(req.query.page, 10) || 1));
      const conversations = filtered.slice((page - 1) * pageSize, page * pageSize);
      const openCount = all.filter((c) => !isClosedConversation(c)).length;
      const unreadCount = all.reduce((n, c) => n + Number(c.unread_admin || 0), 0);
      const presence = await presenceState();
      const avatarByKey = await agentAvatarMap();
      await decorateDepartmentRing(all, identity);
      conversations.forEach((c) => {
        c.flag = consoleUi.flagEmoji(c.country_code, c.country);
        decorateCustomerIdentity(c);
        c.joinedAvatarUrl = (c.joined_agent_key && avatarByKey.get(c.joined_agent_key)) || null;
      });
      renderChatPage(req, res, 'conversations', {
        departments: await listDepartments(false),
        conversations, filter, openCount, unreadCount, totalCount: all.length,
        agentsPanel: agentsPanel(identity),
        closedCount: all.filter((c) => isClosedConversation(c)).length,
        mineCount: all.filter((c) => (c.status || 'open') === 'open' && c.joined_agent_key === identity.key).length,
        unjoinedCount: all.filter((c) => needsHumanRow(c) && c.ring_for_me !== false).length,
        page, pageCount, filteredCount: filtered.length,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        adminEmail: req.session.chatAdminEmail || '', adminName: currentIdentity(req).name, isOwner: currentIdentity(req).isOwner, isAdmin: !!currentIdentity(req).isAdmin, currentAgent: currentIdentity(req), csrfToken: csrfToken(req),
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
      maybeAutoCloseInactive().catch(() => {});
      const identity = currentIdentity(req);
      if (req.query.view === 'tickets') return res.redirect('/admin/tickets');
      const filter = {
        status: req.query.status === 'all' ? 'all' : (req.query.status === 'closed' || req.query.status === 'resolved') ? 'closed' : 'open',
        unreadOnly: req.query.unread === '1',
        assign: ['mine', 'unjoined', 'assigned', 'unassigned'].includes(req.query.assign) ? req.query.assign : 'all',
        agentKey: identity.key,
        departmentId: parseInt(req.query.department, 10) || null,
        q: String(req.query.q || ''),
        view: ['all', 'chats', 'trash', 'spam'].includes(req.query.view) ? req.query.view : 'chats',
        agentName: String(req.query.agent || '').slice(0, 120),
        rating: ['positive', 'negative', 'rated'].includes(req.query.rating) ? req.query.rating : '',
        tag: String(req.query.tag || '').slice(0, 60),
        minMessages: parseInt(req.query.min_messages, 10) || null,
        from: /\d{4}-\d{2}-\d{2}/.test(req.query.from || '') ? req.query.from : '',
        to: /\d{4}-\d{2}-\d{2}/.test(req.query.to || '') ? req.query.to : '',
        sort: ['created', 'updated', 'priority'].includes(req.query.sort) ? req.query.sort : 'updated',
      };
      const all = await listConversations();
      const filtered = await listConversations(filter, rawRows);
      const pageSize = 20;
      const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
      const page = Math.min(pageCount, Math.max(1, parseInt(req.query.page, 10) || 1));
      // The alert script polls with all=1 so an unjoined chat past
      // page 1 still rings (capped; this inbox is small).
      const conversations = req.query.all === '1'
        ? filtered.slice(0, 200)
        : filtered.slice((page - 1) * pageSize, page * pageSize);
      const avatarByKey = await agentAvatarMap();
      await decorateDepartmentRing(all, identity);
      await decorateDepartmentRing(conversations, identity);
      const withTyping = conversations.map((c) => ({
        ...publicConversationRow(c),
        joinedAvatarUrl: (c.joined_agent_key && avatarByKey.get(c.joined_agent_key)) || null,
        customerTyping: isCustomerTyping(c.id),
      }));
      res.json({
        conversations: withTyping, page, pageCount, filteredCount: filtered.length,
        agents: agentsPanel(identity).agents,
        agentsOnlineCount: agentsPanel(identity).onlineCount,
        openCount: all.filter((c) => !isClosedConversation(c)).length,
        closedCount: all.filter((c) => isClosedConversation(c)).length,
        unreadCount: all.reduce((n, c) => n + Number(c.unread_admin || 0), 0),
        totalCount: all.length,
        mineCount: all.filter((c) => (c.status || 'open') === 'open' && c.joined_agent_key === identity.key).length,
        unjoinedCount: all.filter((c) => needsHumanRow(c) && c.ring_for_me !== false).length,
        currentAgent: { key: identity.key, name: identity.name, isOwner: identity.isOwner },
        agentUnreadCount: 0, // agent chat removed
        // Ringing customer calls (fix/chat-call-audit): the alert
        // script rings + banners on EVERY console page, not only
        // inside the thread. Guarded: a DB without the call tables
        // yet simply reports none.
        incomingCalls: await (async () => {
          try {
            const [rows] = await db.query(
              "SELECT chat_calls.id, chat_calls.conversation_id, chat_calls.kind, chat_calls.started_at, chat_conversations.customer_name, chat_conversations.customer_phone, chat_conversations.joined_agent_key FROM chat_calls JOIN chat_conversations ON chat_conversations.id = chat_calls.conversation_id WHERE chat_calls.status = 'ringing' AND chat_calls.started_by = 'customer' AND chat_conversations.status = 'open' ORDER BY chat_calls.id DESC LIMIT 5");
            const now = Date.now();
            const cfg = await getConfig();
            return (rows || [])
              .filter((r) => !r.started_at
                || now - new Date(r.started_at).getTime() < 45000)
              .filter((r) => !r.joined_agent_key
                || r.joined_agent_key === identity.key || identity.isOwner)
              .map((r) => ({
                id: Number(r.id), conversationId: Number(r.conversation_id),
                kind: r.kind, customerName: r.customer_name || 'Guest',
                startedAt: r.started_at,
                // Silence unknown callers: banner yes, ring no.
                silent: cfg.silenceUnknownCallers === true
                  && chatCalls.isUnknownCaller(r),
              }));
          } catch (e) { return []; }
        })(),
        // Missed customer calls from the last 15 minutes: the
        // alert script banners them once (dismissed locally)
        // with a one-tap callback into the thread.
        // Scheduled calls removed (owner slim-down).
        callReminders: [],
        roomInvites: await (async () => {
          try {
            const [rows] = await db.query(
              "SELECT chat_call_participants.id, chat_call_participants.name, chat_call_rooms.code, chat_call_rooms.title, chat_call_rooms.host_name FROM chat_call_participants JOIN chat_call_rooms ON chat_call_rooms.id = chat_call_participants.room_id WHERE chat_call_participants.agent_key = ? AND chat_call_participants.status = 'ringing' AND chat_call_rooms.status <> 'ended' ORDER BY chat_call_participants.id DESC LIMIT 5",
              [identity.key]);
            return (rows || []).map((r) => ({
              id: Number(r.id), code: r.code,
              title: r.title || 'Group call', hostName: r.host_name || '',
            }));
          } catch (e) { return []; }
        })(),
        missedCalls: await (async () => {
          try {
            const [rows] = await db.query(
              "SELECT chat_calls.id, chat_calls.conversation_id, chat_calls.kind, chat_calls.ended_at, chat_conversations.customer_name FROM chat_calls JOIN chat_conversations ON chat_conversations.id = chat_calls.conversation_id WHERE chat_calls.status = 'missed' AND chat_calls.started_by = 'customer' ORDER BY chat_calls.id DESC LIMIT 5");
            const now = Date.now();
            return (rows || [])
              .filter((r) => r.ended_at
                && now - new Date(r.ended_at).getTime() < 15 * 60 * 1000)
              .map((r) => ({
                id: Number(r.id), conversationId: Number(r.conversation_id),
                kind: r.kind, customerName: r.customer_name || 'Guest',
                endedAt: r.ended_at,
              }));
          } catch (e) { return []; }
        })(),
      });
    } catch (err) {
      console.error('Chat service: conversations.json error:', err);
      res.status(500).json({ ok: false, error: 'Could not load conversations. Please try again.' });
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
      // The sidebar keeps the inbox context (Active vs History):
      // opening a closed chat from History keeps the History list
      // with that row present/highlighted instead of resetting to
      // Active (live-found inconsistency). An explicit ?status=
      // wins; otherwise the thread's own state decides.
      const identityForList = currentIdentity(req);
      const sideFilter = {
        status: req.query.status === 'all' ? 'all'
          : (req.query.status === 'closed' || req.query.status === 'resolved') ? 'closed'
            : req.query.status === 'open' ? 'open'
              : (isClosedConversation(conversation) ? 'closed' : 'open'),
        unreadOnly: req.query.unread === '1',
        assign: ['mine', 'unjoined'].includes(req.query.assign) ? req.query.assign : 'all',
        agentKey: identityForList.key,
        q: '',
      };
      const rawRows = await loadConversationRows();
      const allConversations = await listConversations(null, rawRows);
      let conversations = await listConversations(sideFilter, rawRows);
      if (!conversations.some((c) => Number(c.id) === Number(conversation.id))) {
        // Keep the open thread's row highlighted ONLY when it
        // belongs in this view. A closed thread viewed with the
        // Active tab selected must NOT appear in Active (owner
        // screenshot bug), and an open thread must not appear in
        // History. The thread itself stays open in the main pane
        // either way; switching tabs brings its row back.
        const self = allConversations.find((c) => Number(c.id) === Number(conversation.id));
        const selfBelongs = self && (sideFilter.status === 'all'
          || (sideFilter.status === 'closed' && isClosedConversation(self))
          || (sideFilter.status === 'open' && !isClosedConversation(self)));
        if (selfBelongs) conversations = [self, ...conversations];
      }
      const openCount = allConversations.filter((c) => !isClosedConversation(c)).length;
      const cfg = await getConfig();
      const canned = (await listCanned()).map((c) => ({
        id: c.id, title: c.title, shortcut: c.shortcut || null,
        // {{customer_name}} / {{agent_name}} / {{order_id}} etc.
        // expand for THIS chat + agent (feat/chat-improvements).
        body: chatConfig.substituteVariables(c.body, cfg,
          variableVarsFor(conversation, currentIdentity(req), messages, null)),
      }));
      const presence = await presenceState();
      // Shop context snapshot (signed token / secret push): recent
      // orders for the panel. Bad JSON renders as "no orders", never
      // as invented data.
      let shopContext = null;
      try {
        shopContext = conversation.shop_context_json
          ? phase2.cleanShopContext({
            userId: conversation.shop_user_id,
            customerName: conversation.shop_customer_name,
            customerPhotoUrl: conversation.shop_customer_photo_url,
            country: conversation.country, city: conversation.city,
            orders: (JSON.parse(conversation.shop_context_json) || {}).orders,
          })
          : null;
      } catch (e) { shopContext = null; }
      // Earlier chats from this same visitor (history/context for
      // the agent; each closed chat stays its own thread).
      let previousChats = [];
      try {
        const visitorId = visitorKeyOf(conversation);
        if (visitorId) {
          previousChats = (await findVisitorConversations(visitorId))
            .filter((c) => Number(c.id) !== Number(conversation.id))
            .slice(0, 20);
        }
      } catch (e) { previousChats = []; }
      const avatarByKey = await agentAvatarMap();
      conversations.forEach((c) => {
        c.flag = consoleUi.flagEmoji(c.country_code, c.country);
        decorateCustomerIdentity(c);
        c.joinedAvatarUrl = (c.joined_agent_key && avatarByKey.get(c.joined_agent_key)) || null;
      });
      decorateCustomerIdentity(conversation);
      // Product/order cards for the thread render (cleaned meta).
      messages.forEach((m) => { m.meta = cleanMessageMeta(m.meta_json); });
      const identity = currentIdentity(req);
      // Opening the thread acknowledges a transfer to me (ring off).
      const transferAcked = await ackTransferPending(conversation, identity);
      renderChatPage(req, res, 'conversation', {
        departments: await listDepartments(false),
        conversationTicket: await openTicketForConversation(conversation.id),
        transferAcked,
        transferAgents: await transferAgentList(identity, joinedState(conversation)),
        conversation, messages, conversations, openCount, canned, shopContext, previousChats,
        aliases: await listAliases(identity.key),
        customTabs: await listCustomTabs(true),
        contactAttributes: await (async () => {
          const key = tawk.contactKeyForConversation(conversation);
          if (!key) return {};
          try {
            const [rows] = await db.query(
              'SELECT attr_key, value FROM chat_contact_attributes WHERE contact_key = ?', [key]);
            const out = {};
            for (const r of rows || []) out[r.attr_key] = r.value;
            return out;
          } catch (e) { return {}; }
        })(),
        sideFilter,
        totalCount: allConversations.length,
        closedCount: allConversations.filter((c) => isClosedConversation(c)).length,
        unreadCount: allConversations.reduce((n, c) => n + Number(c.unread_admin || 0), 0),
        mineCount: allConversations.filter((c) => (c.status || 'open') === 'open' && c.joined_agent_key === identityForList.key).length,
        unjoinedCount: allConversations.filter((c) => needsHumanRow(c)).length,
        visitedPages: consoleUi.parseVisitedPages(conversation.visited_pages_json),
        currentPage: currentPageOf(conversation),
        visitorFlag: consoleUi.flagEmoji(conversation.country_code, conversation.country),
        guideNotes: cfg.guideNotes || '',
        chatSummary: cfg.chatSummaryEnabled === false ? null
          : improvements.summarizeConversation(conversation, messages),
        scheduledMessages: cfg.scheduledMessagesEnabled === false ? []
          : await listScheduledForConversation(conversation.id),
        smartRepliesEnabled: cfg.smartRepliesEnabled !== false,
        scheduledMessagesEnabled: cfg.scheduledMessagesEnabled !== false,
        agentsPanel: agentsPanel(identity),
        agentAvatarByKey: Object.fromEntries(avatarByKey),
        uploadsEnabled: !!cfg.uploadsEnabled && cfg.fileUploadEnabled !== false, uploadMaxMb: cfg.uploadMaxMb,
        photoMaxMb: cfg.uploadMaxMb, audioMaxMb: cfg.audioMaxMb || 50,
        fileMaxMb: cfg.fileMaxMb || 100,
        // Live typing preview first paint (the fast poll below
        // keeps it current); gated exactly like the poll payload.
        typingPreviewEnabled: cfg.typingPreviewEnabled !== false && cfg.visitorTypingShown !== false,
      // Knowledge Base (PR 2): widget FAQ area links to the public
      // help page on this service when articles are published.
      help: await (async () => {
        if (cfg.kbEnabled === false) return { enabled: false, url: null, articleCount: 0 };
        const articles = await listKbArticles(true);
        return {
          enabled: articles.length > 0,
          url: articles.length ? '/help' : null,
          articleCount: articles.length,
        };
      })(),
      // Widget appearance (PR 2): colour theme, position, country
      // rule, attention grabber. Language rides widgetLanguage above.
      widget: {
        theme: tawk.cleanWidgetTheme(cfg.widgetTheme),
        themeColor: tawk.widgetThemeColor(cfg.widgetTheme, cfg.widgetThemeColor),
        position: tawk.cleanWidgetPosition(cfg.widgetPosition),
        countryMode: tawk.cleanCountryMode(cfg.widgetCountryMode),
        countries: tawk.cleanCountryCodes(cfg.widgetCountries),
        // Merged into proactive above; kept disabled for old
        // cached widget scripts so the bubble never shows twice.
        attention: { enabled: false, text: '', animation: cfg.attentionAnimation !== false, delaySeconds: 0 },
      },
        customerDraft: cfg.typingPreviewEnabled !== false
          && !isClosedConversation(conversation)
          && !Number(conversation.blocked || 0)
          ? customerDraft(conversation.id) : null,
        videoUploadEnabled: cfg.videoUploadEnabled !== false, videoMaxMb: cfg.videoMaxMb || 200,
        joined: joinedState(conversation, avatarByKey),
        pageError: req.query.error ? String(req.query.error).slice(0, 300) : null,
        tags: chatConfig.cleanTags(conversation.tags || ''),
        notes: messages.filter((m) => m.sender === 'note'),
        presenceOnline: presence.online, presenceOverride: cfg.presenceOverride,
        messageCount: messages.filter((m) => !isInternalMessage(m)).length,
        adminEmail: req.session.chatAdminEmail || '', adminName: currentIdentity(req).name, isOwner: currentIdentity(req).isOwner, currentAgent: currentIdentity(req), csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: admin conversation page error:', err);
      res.status(500).send('Could not load this conversation. Please try again.');
    }
  });

  // JSON messages for the reply view's 10s auto-refresh. The status
  // rides along so the thread shows Closed (and locks) within one
  // poll when the customer closes the chat from the widget.
  app.get('/admin/conversations/:id/messages', requireAdminUi, async (req, res) => {
    try {
      // Console thread poll also drives the auto-close sweep
      // (fix/chat-sync-notify): the widget poll closing a chat
      // while this endpoint never swept left the console showing
      // Open until some other surface happened to sweep.
      maybeAutoCloseInactive().catch(() => {});
      const [[conversation]] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [req.params.id]);
      let messages = await getMessages(req.params.id);
      // since_id (audit poll payload): the thread poll used to
      // re-download the whole history every 10 seconds.
      const sinceId = parseInt(req.query.since_id, 10);
      if (Number.isFinite(sinceId) && sinceId > 0) {
        messages = messages.filter((m) => Number(m.id) > sinceId);
      }
      try { await db.query('UPDATE chat_conversations SET admin_seen_at = NOW(), unread_admin = 0 WHERE id = ?', [req.params.id]); } catch (e) { /* ignore */ }
      const identity = currentIdentity(req);
      const cfg = await getConfig();
      // Already watching this thread when it was transferred to me:
      // the poll acknowledges it (ring off) and flags it once so
      // the thread can say "transferred to you" + sound.
      const transferPendingForMe = await ackTransferPending(conversation, identity);
      res.json({
        transferPendingForMe,
        transferAgents: await transferAgentList(identity, joinedState(conversation)),
        messages: messages.map(publicMessage),
        customerTyping: conversation ? isCustomerTyping(conversation.id) : false,
        // Draft text is console-thread-only: it is deliberately
        // NOT in the inbox list payload, widget payloads,
        // transcripts, exports or search.
        typingPreviewEnabled: cfg.typingPreviewEnabled !== false && cfg.visitorTypingShown !== false,
      // Knowledge Base (PR 2): widget FAQ area links to the public
      // help page on this service when articles are published.
      help: await (async () => {
        if (cfg.kbEnabled === false) return { enabled: false, url: null, articleCount: 0 };
        const articles = await listKbArticles(true);
        return {
          enabled: articles.length > 0,
          url: articles.length ? '/help' : null,
          articleCount: articles.length,
        };
      })(),
      // Widget appearance (PR 2): colour theme, position, country
      // rule, attention grabber. Language rides widgetLanguage above.
      widget: {
        theme: tawk.cleanWidgetTheme(cfg.widgetTheme),
        themeColor: tawk.widgetThemeColor(cfg.widgetTheme, cfg.widgetThemeColor),
        position: tawk.cleanWidgetPosition(cfg.widgetPosition),
        countryMode: tawk.cleanCountryMode(cfg.widgetCountryMode),
        countries: tawk.cleanCountryCodes(cfg.widgetCountries),
        // Merged into proactive above; kept disabled for old
        // cached widget scripts so the bubble never shows twice.
        attention: { enabled: false, text: '', animation: cfg.attentionAnimation !== false, delaySeconds: 0 },
      },
        customerDraft: conversation && cfg.typingPreviewEnabled !== false
          && !isClosedConversation(conversation)
          && !Number(conversation.blocked || 0)
          ? customerDraft(conversation.id) : null,
        status: conversation ? publicStatus(conversation) : 'open',
        closedBy: (conversation && conversation.closed_by) || null,
        closedByName: (conversation && conversation.closed_by_name) || null,
        customerSeenAt: (conversation && conversation.customer_seen_at) || null,
        blocked: !!(conversation && Number(conversation.blocked || 0)),
        // Account identity rides the thread poll: a guest who signs
        // in mid-chat becomes their account name/photo here within
        // one poll, no console reload needed.
        customer: conversation ? {
          name: chatConfig.cleanName(conversation.shop_customer_name)
            || conversation.customer_name || 'Guest',
          photoUrl: customerPhotoUrlOf(conversation),
          signedIn: !!(conversation.shop_user_id || conversation.user_id),
        } : null,
        currentPage: currentPageOf(conversation),
        joined: joinedState(conversation, await agentAvatarMap()),
        agents: agentsPanel(identity).agents,
        agentsOnlineCount: agentsPanel(identity).onlineCount,
        currentAgent: { key: identity.key, name: identity.name, isOwner: identity.isOwner },
      });
    } catch (err) {
      res.status(500).json({ messages: [] });
    }
  });

  // Live typing preview fast poll: the thread page polls ONLY
  // this (typing dots + unsent draft) about every 1-1.5s while
  // visible, instead of tightening the heavy 10s message/list
  // refresh. Reading is allowed pre-join, exactly like reading
  // the messages themselves; the join gate still locks acting.
  app.get('/admin/conversations/:id/typing-preview', requireAdminUi, async (req, res) => {
    try {
      const cfg = await getConfig();
      // Status rides the FAST poll too (fix/chat-sync-notify):
      // an auto-close (or customer/agent close) must flip the
      // console thread to Closed within ~1.5s, not wait for the
      // 10s message/list refresh — owner screenshot showed the
      // widget closed while the console still said Open/Active.
      maybeAutoCloseInactive().catch(() => {});
      if (cfg.typingPreviewEnabled === false) {
        const convOff = await getConversationById(req.params.id).catch(() => null);
        return res.json({
          enabled: false,
          customerTyping: isCustomerTyping(req.params.id),
          customerDraft: null,
          currentPage: currentPageOf(convOff),
          status: convOff ? publicStatus(convOff) : 'open',
          closedBy: (convOff && convOff.closed_by) || null,
          closedByName: (convOff && convOff.closed_by_name) || null,
        });
      }
      const conversation = await getConversationById(req.params.id).catch(() => null);
      if (!conversation || isClosedConversation(conversation)
        || Number(conversation.blocked || 0)) {
        if (conversation) clearCustomerDraft(conversation.id);
        return res.json({
          enabled: true, customerTyping: false, customerDraft: null,
          currentPage: currentPageOf(conversation),
          status: conversation ? publicStatus(conversation) : 'open',
          closedBy: (conversation && conversation.closed_by) || null,
          closedByName: (conversation && conversation.closed_by_name) || null,
        });
      }
      res.json({
        enabled: true,
        status: publicStatus(conversation),
        closedBy: conversation.closed_by || null,
        closedByName: conversation.closed_by_name || null,
        customerTyping: isCustomerTyping(conversation.id),
        customerDraft: customerDraft(conversation.id),
        // Live current page on the fast poll, so "Now viewing"
        // follows the customer within ~1.5s, not the 10s refresh.
        currentPage: currentPageOf(conversation),
      });
    } catch (err) {
      res.json({ enabled: true, customerTyping: false, customerDraft: null });
    }
  });

  // Bulk close / tag from the inbox (completion build). Join
  // rules are respected per chat: close needs joined-by-me or
  // owner; tag needs joined-by-me (or owner on a closed chat).
  // Chats the agent may not touch are skipped and counted in the
  // answer — never silently claimed.
  app.post('/admin/conversations/bulk', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const action = String((req.body && req.body.action) || '');
      const ids = [...new Set((Array.isArray(req.body && req.body.ids)
        ? req.body.ids : []).map((v) => parseInt(v, 10))
        .filter((v) => Number.isFinite(v) && v > 0))].slice(0, 100);
      if (!['close', 'tag', 'delete', 'restore', 'purge', 'spam', 'unspam', 'export'].includes(action) || !ids.length) {
        return res.status(400).json({ ok: false, error: 'Choose at least one conversation and an action.' });
      }
      const tagList = action === 'tag'
        ? chatConfig.cleanTags(req.body && req.body.tag) : [];
      if (action === 'tag' && !tagList.length) {
        return res.status(400).json({ ok: false, error: 'Type a tag first.' });
      }
      if (action === 'export') {
        const out = [];
        for (const id of ids) {
          const conv = await getConversationById(id).catch(() => null);
          if (!conv) continue;
          // Same joined-or-owner rule the bulk bar promises; an
          // agent must not export chats they never joined.
          if (!requireJoinedOrOwner(conv, identity).ok) continue;
          out.push({
            id: conv.id, name: conv.customer_name, phone: conv.customer_phone,
            email: conv.customer_email, status: conv.status, tags: conv.tags,
            messages: (await getMessages(id)).filter((m) => !isInternalMessage(m))
              .map((m) => ({ sender: m.sender, name: m.sender_name, message: m.message, at: m.created_at })),
          });
        }
        res.setHeader('Content-Disposition', 'attachment; filename="chats-export.json"');
        return res.json({ ok: true, chats: out });
      }
      let done = 0;
      let skipped = 0;
      for (const id of ids) {
        const conversation = await getConversationById(id).catch(() => null);
        if (!conversation) { skipped += 1; continue; }
        if (action === 'close') {
          if (isClosedConversation(conversation)) { skipped += 1; continue; }
          const gate = requireJoinedOrOwner(conversation, identity);
          if (!gate.ok) { skipped += 1; continue; }
          await closeConversation(conversation, 'agent',
            identity.name || identity.email || 'An agent', identity);
          done += 1;
        } else if (['delete', 'restore', 'purge', 'spam', 'unspam'].includes(action)) {
          if (action === 'purge' && !identity.isOwner) { skipped += 1; continue; }
          if (action !== 'purge'
            && !requireJoinedOrOwner(conversation, identity).ok) {
            skipped += 1; continue;
          }
          if (action === 'delete') {
            await db.query('UPDATE chat_conversations SET deleted_at = NOW() WHERE id = ?', [id]).catch(() => {});
          } else if (action === 'restore') {
            await db.query('UPDATE chat_conversations SET deleted_at = NULL WHERE id = ?', [id]).catch(() => {});
          } else if (action === 'purge') {
            await db.query('DELETE FROM chat_messages WHERE conversation_id = ?', [id]).catch(() => {});
            await db.query('DELETE FROM chat_conversations WHERE id = ?', [id]).catch(() => {});
          } else if (action === 'spam') {
            await db.query('UPDATE chat_conversations SET spam = 1 WHERE id = ?', [id]).catch(() => {});
          } else {
            await db.query('UPDATE chat_conversations SET spam = 0 WHERE id = ?', [id]).catch(() => {});
          }
          done += 1;
        } else {
          const gate = requireJoinedOrClosedOwner(conversation, identity);
          if (!gate.ok) { skipped += 1; continue; }
          const merged = chatConfig.cleanTags(
            [...chatConfig.cleanTags(conversation.tags || ''), ...tagList].join(', '));
          await db.query('UPDATE chat_conversations SET tags = ? WHERE id = ?',
            [merged.join(', '), id]);
          done += 1;
        }
      }
      res.json({
        ok: true, action, done, skipped,
        unjoinedCount: await unjoinedOpenCount(),
      });
    } catch (err) {
      console.error('Chat service: bulk action error:', err);
      res.status(500).json({ ok: false, error: 'The bulk action could not be done. Please try again.' });
    }
  });

  // Close / reopen a conversation. Only the joined agent — or the
  // owner — can close. Reopening (status=open on a closed chat, or
  // the /reopen twin the History button posts to) is an explicit
  // agent action: the reopening agent becomes joined. Blocked
  // visitors and older threads superseded by a newer chat are
  // refused plainly (see reopenConversation). The legacy status
  // value 'resolved' is still accepted as "close" for old clients.
  app.post('/admin/conversations/:id/status', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'That could not be done. Please try again.'));
    };
    try {
      const wanted = req.body && (req.body.status === 'closed' || req.body.status === 'resolved')
        ? 'closed' : 'open';
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      const identity = currentIdentity(req);
      if (wanted === 'open') {
        if (!isClosedConversation(conversation)) {
          if (wantsJson) return res.json({ ok: true, status: 'open', joinedBy: joinedState(conversation) });
          return res.redirect('/admin/conversations/' + req.params.id + '?status=open');
        }
        const reopened = await reopenConversation(conversation, identity);
        if (!reopened.ok) {
          return fail(reopened.status || 409, {
            ok: false, closed: true, status: 'closed',
            blocked: !!reopened.blocked, newerChat: !!reopened.newerChat,
            error: reopened.error, joinedBy: joinedState(conversation),
          });
        }
        if (wantsJson) {
          return res.json({
            ok: true, status: 'open', reopened: !reopened.alreadyOpen,
            joinedBy: reopened.joined,
            unjoinedCount: await unjoinedOpenCount(),
          });
        }
        return res.redirect('/admin/conversations/' + req.params.id + '?status=open');
      }
      const gate = requireJoinedOrOwner(conversation, identity);
      if (!gate.ok) return fail(409, gateErrorBody(gate));
      const result = await closeConversation(
        conversation, 'agent', identity.name || identity.email || 'An agent', identity);
      if (wantsJson) {
        return res.json({
          ok: true, status: 'closed', closedBy: conversation.closed_by || 'agent',
          alreadyClosed: !!result.alreadyClosed, joinedBy: gate.joined,
          unjoinedCount: await unjoinedOpenCount(),
        });
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: admin status error:', err);
      return fail(500, { ok: false, error: 'Could not close the chat. Please try again.' });
    }
  });

  // Reopen a closed chat from History (button in the thread head /
  // closed banner). Same handler logic as status=open above.
  app.post('/admin/conversations/:id/reopen', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?status=closed&error=' + encodeURIComponent(body.error || 'That could not be done. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin?status=closed');
      }
      const identity = currentIdentity(req);
      const reopened = await reopenConversation(conversation, identity);
      if (!reopened.ok) {
        return fail(reopened.status || 409, {
          ok: false, closed: true, status: 'closed',
          blocked: !!reopened.blocked, newerChat: !!reopened.newerChat,
          error: reopened.error, joinedBy: joinedState(conversation),
        });
      }
      if (wantsJson) {
        return res.json({
          ok: true, status: 'open', reopened: !reopened.alreadyOpen,
          joinedBy: reopened.joined,
          unjoinedCount: await unjoinedOpenCount(),
        });
      }
      return res.redirect('/admin/conversations/' + req.params.id + '?status=open');
    } catch (err) {
      console.error('Chat service: admin reopen error:', err);
      return fail(500, { ok: false, error: 'Could not reopen this chat. Please try again.' });
    }
  });

  // The thread view pings this while the admin types, so the widget
  // can show a real "agent is typing" indicator.
  app.post('/admin/conversations/:id/typing', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const conversation = await getConversationById(req.params.id);
      if (conversation && !isClosedConversation(conversation)
        && requireJoined(conversation, currentIdentity(req)).ok) {
        markAdminTyping(req.params.id);
      }
    } catch (e) { /* typing is best-effort */ }
    res.json({ ok: true });
  });

  // Join this chat (claim it; stops the new-chat ring for it).
  // Joining a chat someone else already joined needs an explicit
  // takeover — the reminder banner's "Join anyway" — never a silent
  // steal, and never a silent failure either: every outcome is a
  // verified joinedBy or a plain error the UI shows in the banner.
  app.post('/admin/conversations/:id/join', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'Could not join this chat. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      if (isClosedConversation(conversation)) {
        return fail(409, {
          ok: false, closed: true, status: 'closed',
          error: 'This chat has been closed and cannot be joined. The customer can start a new chat.',
          joinedBy: joinedState(conversation),
        });
      }
      const identity = currentIdentity(req);
      const takeover = !!(req.body && (req.body.takeover === '1' || req.body.takeover === true));
      const gate = await claimJoin(conversation, identity, takeover);
      if (!gate.ok) return fail(gate.status || 409, gateErrorBody(gate));
      if (wantsJson) {
        return res.json({
          ok: true, joinedBy: gate.joined,
          unjoinedCount: await unjoinedOpenCount(),
        });
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: join error:', err);
      return fail(500, { ok: false, error: 'Could not join this chat. Please try again.' });
    }
  });

  // Leave a chat (back to unjoined + locked; the ring sounds again
  // while it stays open). You can leave your own chat; only the
  // owner may unassign someone else's.
  app.post('/admin/conversations/:id/leave', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'Could not leave this chat. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      const identity = currentIdentity(req);
      const joined = joinedState(conversation);
      if (!joined) {
        if (wantsJson) {
          return res.json({ ok: true, joinedBy: null, unjoinedCount: await unjoinedOpenCount() });
        }
        return res.redirect('/admin/conversations/' + req.params.id);
      }
      const mine = joined.key && joined.key === identity.key;
      if (!mine && !identity.isOwner) {
        return fail(403, {
          ok: false,
          error: joined.name + ' has joined this chat. Only ' + joined.name + ' or the owner can unassign it.',
          joinedBy: joined,
        });
      }
      const [result] = joined.key
        ? await db.query(
          'UPDATE chat_conversations SET joined_agent_id = NULL, joined_agent_key = NULL, joined_by_name = NULL, joined_at = NULL WHERE id = ? AND joined_agent_key = ?',
          [req.params.id, joined.key])
        : await db.query(
          "UPDATE chat_conversations SET joined_agent_id = NULL, joined_agent_key = NULL, joined_by_name = NULL, joined_at = NULL WHERE id = ? AND COALESCE(joined_agent_key, '') = '' AND joined_by_name = ?",
          [req.params.id, joined.name]);
      if (Number(result.affectedRows || 0) === 0) {
        const fresh = await getConversationById(req.params.id).catch(() => null);
        const nowJoined = joinedState(fresh);
        if (nowJoined && nowJoined.key === joined.key && nowJoined.name === joined.name) {
          return fail(500, { ok: false, error: 'Could not leave this chat. Please try again.', joinedBy: nowJoined });
        }
        if (nowJoined) {
          return fail(409, {
            ok: false,
            error: nowJoined.name + ' has already joined this chat.',
            joinedBy: nowJoined, needsTakeover: true,
          });
        }
      } else {
        // A human was handling this chat: leaving hands it back
        // to the waiting queue (amber + ring) and the bot does
        // not silently take over a human conversation.
        try {
          await db.query(
            "UPDATE chat_conversations SET human_requested = 1, human_requested_at = NOW(), bot_handled = 0 WHERE id = ? AND status = 'open'",
            [req.params.id]);
        } catch (e) { /* columns not migrated yet */ }
        const who = identity.name || identity.email;
        await insertJoinEvent(req.params.id, identity, 'leave',
          mine ? who + ' left the chat' : who + ' unassigned ' + joined.name + ' from the chat');
      }
      if (wantsJson) {
        return res.json({ ok: true, joinedBy: null, unjoinedCount: await unjoinedOpenCount() });
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: leave error:', err);
      return fail(500, { ok: false, error: 'Could not leave this chat. Please try again.' });
    }
  });

  // Transfer this chat to another agent (owner screenshot option).
  // Only the joined agent — or the owner — may transfer, and only
  // an open chat. The receiving agent becomes the joined/assignee
  // agent at once (previous agent leaves; their composer locks via
  // the usual joined state on the next poll), a "Transferred to X"
  // system line lands in the thread (customer-visible agent-change
  // notice), and transfer_pending_agent_key rings the receiving
  // agent's console until they open the thread. The UPDATE is
  // conditional on the exact joined state read first, so a race
  // (takeover/leave in between) is a plain 409, never a silent
  // steal. Transferring to yourself as owner (assigning yourself)
  // sets no ring flag — you already know.
  app.post('/admin/conversations/:id/transfer', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'Could not transfer this chat. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      if (isClosedConversation(conversation)) {
        return fail(409, {
          ok: false, closed: true, status: 'closed',
          error: 'This chat has been closed and cannot be transferred. Reopen it first.',
          joinedBy: joinedState(conversation),
        });
      }
      const identity = currentIdentity(req);
      const joined = joinedState(conversation);
      const mine = !!(joined && joined.key && joined.key === identity.key);
      if (!mine && !identity.isOwner) {
        return fail(403, {
          ok: false,
          error: joined
            ? joined.name + ' has joined this chat. Only ' + joined.name + ' or the owner can transfer it.'
            : 'Join this chat first — only the joined agent or the owner can transfer it.',
          joinedBy: joined,
          needsJoin: !joined,
        });
      }
      const targetId = parseInt(req.body && (req.body.agent_id || req.body.agentId), 10);
      if (!Number.isFinite(targetId) || targetId <= 0) {
        return fail(400, { ok: false, error: 'Choose an agent to transfer this chat to.', joinedBy: joined });
      }
      const agents = await chatAgents.listAgents(db).catch(() => []);
      const target = agents.find((a) => a.id === targetId) || null;
      if (!target) {
        return fail(404, { ok: false, error: 'That agent was not found. Please choose another agent.', joinedBy: joined });
      }
      if (!target.isActive) {
        return fail(409, {
          ok: false,
          error: target.name + ' is disabled and cannot receive chats. Please choose another agent.',
          joinedBy: joined,
        });
      }
      if (joined && joined.key && joined.key === target.key) {
        return fail(409, {
          ok: false,
          error: target.name + ' has already joined this chat.',
          joinedBy: joined,
        });
      }
      // Transfer may also change the department: 'keep' (or no
      // field) leaves it, ''/'0' clears it, an id moves the chat
      // to that department (validated before anything changes).
      const deptField = req.body && (req.body.department_id != null
        ? req.body.department_id : req.body.departmentId);
      let transferDept; // undefined = keep, null = clear, object = set
      const deptCfg = await getConfig().catch(() => configCache);
      if (deptCfg.departmentsEnabled === true
        && deptField != null && String(deptField) !== 'keep') {
        if (String(deptField) === '' || String(deptField) === '0') {
          transferDept = null;
        } else {
          transferDept = (await listDepartments(false))
            .find((d) => d.id === parseInt(deptField, 10)) || undefined;
          if (transferDept === undefined) {
            return fail(400, {
              ok: false, error: 'That department was not found. Please choose another department.',
              joinedBy: joined,
            });
          }
        }
      }
      const targetName = String(target.name || 'Agent').slice(0, 120);
      const pendingKey = target.key === identity.key ? null : target.key;
      const setClause = 'joined_agent_id = ?, joined_agent_key = ?, joined_by_name = ?, joined_at = NOW(), '
        + 'transfer_pending_agent_key = ?, transfer_pending_at = '
        + (pendingKey ? 'NOW()' : 'NULL');
      const setParams = [target.id, target.key, targetName, pendingKey];
      let sql;
      let params;
      if (!joined) {
        sql = 'UPDATE chat_conversations SET ' + setClause
          + " WHERE id = ? AND COALESCE(joined_agent_key, '') = '' AND COALESCE(joined_by_name, '') = '' AND status = 'open'";
        params = [...setParams, conversation.id];
      } else if (joined.key) {
        sql = 'UPDATE chat_conversations SET ' + setClause
          + " WHERE id = ? AND joined_agent_key = ? AND status = 'open'";
        params = [...setParams, conversation.id, joined.key];
      } else {
        sql = 'UPDATE chat_conversations SET ' + setClause
          + " WHERE id = ? AND COALESCE(joined_agent_key, '') = '' AND joined_by_name = ? AND status = 'open'";
        params = [...setParams, conversation.id, joined.name];
      }
      let result;
      try {
        [result] = await db.query(sql, params);
      } catch (err) {
        // Transfer columns not migrated yet: run the portable
        // schema migration once and retry (join-claim pattern).
        if (!schemaRetryDone) {
          schemaRetryDone = true;
          console.error('Chat service: transfer failed, running schema migration and retrying once:',
            err && err.message ? err.message : err);
          await ensureChatSchema(db).catch(() => { /* logged inside */ });
          [result] = await db.query(sql, params);
        } else throw err;
      }
      if (Number(result.affectedRows || 0) === 0) {
        const fresh = await getConversationById(conversation.id).catch(() => null);
        const nowJoined = joinedState(fresh);
        if (fresh && isClosedConversation(fresh)) {
          return fail(409, {
            ok: false, closed: true, status: 'closed',
            error: 'This chat has been closed and cannot be transferred. Reopen it first.',
            joinedBy: nowJoined,
          });
        }
        return fail(409, {
          ok: false,
          error: nowJoined
            ? nowJoined.name + ' has already joined this chat. Please reload and try again.'
            : 'This chat changed while transferring. Please reload and try again.',
          joinedBy: nowJoined,
        });
      }
      if (transferDept !== undefined) {
        try { await assignDepartment(conversation, transferDept ? transferDept.id : null); }
        catch (e) { /* transfer itself already landed */ }
      }
      const actorName = String(identity.name || identity.email || 'An agent').slice(0, 120);
      await insertJoinEvent(conversation.id, identity, 'transfer',
        'Transferred to ' + targetName + ' by ' + actorName
        + (transferDept !== undefined
          ? ' · Department: ' + (transferDept ? transferDept.name : 'None') : ''));
      const newJoined = {
        agentId: target.id, key: target.key, name: targetName,
        avatarUrl: target.avatarUrl || null, joinedAt: new Date(),
      };
      if (wantsJson) {
        return res.json({
          ok: true, joinedBy: newJoined,
          transferredTo: { id: target.id, key: target.key, name: targetName },
          department: transferDept !== undefined
            ? (transferDept ? { id: transferDept.id, name: transferDept.name } : null)
            : (conversation.department_id
              ? { id: Number(conversation.department_id), name: conversation.department_name || null }
              : null),
          transferPending: !!pendingKey,
          unjoinedCount: await unjoinedOpenCount(),
        });
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: transfer error:', err);
      return fail(500, { ok: false, error: 'Could not transfer this chat. Please try again.' });
    }
  });

  app.post('/admin/conversations/:id/reply', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    try {
      const check = validMessage(req.body && req.body.message);
      const isNote = !!(req.body && (req.body.note === '1' || req.body.note === true));
      const identity = currentIdentity(req);
      // Lock-until-joined: reply AND internal note both need the
      // requester to have joined. No auto-join, no takeover-by-
      // reply — Join / Join anyway is the only way in, so the ring
      // and the reminder always mean what they say.
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      // No customer-visible reply into a closed chat (reopen first):
      // chat (the composer is locked in the UI; this is the server
      // saying the same). An internal note is still allowed for
      // the joined agent / owner — it never reaches the customer
      // and never reopens anything.
      if (isClosedConversation(conversation) && !isNote) {
        const body = { ...closedRefusal(), joinedBy: joinedState(conversation) };
        if (wantsJson) return res.status(409).json(body);
        return res.redirect('/admin/conversations/' + req.params.id
          + '?error=' + encodeURIComponent(body.error));
      }
      const gate = isNote
        ? requireJoinedOrClosedOwner(conversation, identity)
        : requireJoined(conversation, identity);
      if (!gate.ok) {
        const body = gateErrorBody(gate);
        if (wantsJson) return res.status(409).json(body);
        return res.redirect('/admin/conversations/' + req.params.id
          + '?error=' + encodeURIComponent(body.error));
      }
      if (check.ok) {
        await insertChatMessage(req.params.id, isNote ? 'note' : 'admin', check.text, identity, null);
        if (!isNote) {
          await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [req.params.id]);
        }
      }
      // The thread's JS sends this as fetch and reads the JSON; a
      // plain form post (no JS) still gets the redirect, as before.
      if (wantsJson) {
        return res.json({ ok: !!check.ok, error: check.ok ? null : check.error, joinedBy: gate.joined });
      }
      if (!check.ok) {
        return res.redirect('/admin/conversations/' + req.params.id
          + '?error=' + encodeURIComponent(check.error));
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: admin UI reply error:', err);
      if (wantsJson) {
        return res.status(500).json({ ok: false, error: 'The reply could not be sent. Please try again.' });
      }
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent('The reply could not be sent. Please try again.'));
    }
  });


  // Smart reply suggestions (feat/chat-improvements): for the
  // customer's latest message, the auto-reply engine's own answer
  // (live shop knowledge + FAQ, Bangla) plus scored saved replies
  // and Knowledge Base articles. One-click INSERT into the
  // composer only — the agent reviews and sends; nothing here
  // sends anything. No external AI service.
  app.get('/admin/conversations/:id/smart-replies', requireAdminUi, async (req, res) => {
    try {
      const cfg = await getConfig();
      if (cfg.smartRepliesEnabled === false) {
        return res.json({ ok: true, enabled: false, suggestions: [] });
      }
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      const messages = await getMessages(conversation.id);
      const customerMessages = messages.filter(
        (m) => m.sender === 'customer' && String(m.message || '').trim());
      const latest = customerMessages[customerMessages.length - 1];
      if (!latest) return res.json({ ok: true, enabled: true, suggestions: [], basedOn: null });
      const identity = currentIdentity(req);
      const vars = variableVarsFor(conversation, identity, messages, null);
      const [knowledge, faqs, canned, kb] = await Promise.all([
        fetchShopKnowledge().catch(() => null),
        listFaqs(true).catch(() => []),
        listCanned().catch(() => []),
        listKbArticles(false).catch(() => []),
      ]);
      const expandedFaqs = (faqs || []).map((f) => ({
        question: f.question,
        answer: chatConfig.substituteVariables(f.answer, cfg, vars),
      }));
      const botAnswer = autoReply.answerQuestion({
        text: latest.message,
        knowledge,
        cfg,
        faqs: expandedFaqs,
        shopBaseUrl: String(opts.shopApiUrl || 'https://goince.com').replace(/\/+$/, ''),
      });
      const suggestions = improvements.buildSuggestions({
        customerText: latest.message,
        botAnswer,
        canned: (canned || []).map((c) => ({
          title: c.title, shortcut: c.shortcut, category: c.category,
          body: chatConfig.substituteVariables(c.body, cfg, vars),
        })),
        // Published articles only (private ones included — this is
        // the signed-in console, never the customer widget).
        kbArticles: (kb || []).filter((a) => a.published).map((a) => ({
          title: a.title, category: a.category,
          body: chatConfig.substituteVariables(a.body, cfg, vars),
        })),
        faqs: expandedFaqs,
        limit: 4,
      });
      return res.json({
        ok: true, enabled: true, suggestions,
        basedOn: String(latest.message).slice(0, 200),
      });
    } catch (err) {
      console.error('Chat service: smart replies error:', err);
      return res.status(500).json({ ok: false, error: 'Suggestions could not be loaded.' });
    }
  });

  // Scheduled follow-up message (feat/chat-improvements): the
  // joined agent parks a reply for later (delay choice or an exact
  // time); the minute sweep sends it as that agent. Variables
  // expand at send time. Cancel any time before it sends.
  app.post('/admin/conversations/:id/schedule', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, error) => {
      if (wantsJson) return res.status(status).json({ ok: false, error });
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(error));
    };
    try {
      const cfg = await getConfig();
      if (cfg.scheduledMessagesEnabled === false) {
        return fail(403, 'Scheduled messages are turned off in Settings.');
      }
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return fail(404, 'Conversation not found');
      if (isClosedConversation(conversation)) {
        return fail(409, 'This chat is closed — reopen it before scheduling a message.');
      }
      const identity = currentIdentity(req);
      const gate = requireJoined(conversation, identity);
      if (!gate.ok) return fail(409, gateErrorBody(gate).error);
      const check = validMessage(req.body && req.body.message);
      if (!check.ok) return fail(400, check.error);
      let sendAt;
      const delay = parseInt(req.body && req.body.delay_minutes, 10);
      if (improvements.SCHEDULE_DELAYS.includes(delay)) {
        sendAt = new Date(Date.now() + delay * 60 * 1000);
      } else {
        const clean = improvements.cleanScheduleTime(req.body && req.body.send_at);
        if (!clean.ok) return fail(400, clean.error);
        sendAt = clean.sendAt;
      }
      try {
        const [pending] = await db.query(
          "SELECT id FROM chat_scheduled_messages WHERE conversation_id = ? AND status = 'pending'",
          [conversation.id]);
        if ((pending || []).length >= 10) {
          return fail(409, 'This chat already has 10 scheduled messages waiting. Cancel one first.');
        }
      } catch (e) { /* table not migrated yet — insert below reports */ }
      let insertId;
      try {
        const [result] = await db.query(
          'INSERT INTO chat_scheduled_messages (conversation_id, body, send_at, status, created_by_key, created_by_name) VALUES (?, ?, ?, ?, ?, ?)',
          [conversation.id, check.text, sendAt, 'pending',
            identity.key || null, identity.name || identity.email || null]);
        insertId = result.insertId;
      } catch (e) {
        return fail(500, 'The scheduled message could not be saved. Please try again.');
      }
      if (wantsJson) {
        return res.status(201).json({
          ok: true,
          scheduled: publicScheduled({
            id: insertId, conversation_id: conversation.id, body: check.text,
            send_at: sendAt, status: 'pending', created_by_name: identity.name,
          }),
        });
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: schedule error:', err);
      return fail(500, 'The scheduled message could not be saved. Please try again.');
    }
  });
  app.post('/admin/conversations/:id/scheduled/:scheduledId/cancel',
    requireAdminUi, requireCsrf, async (req, res) => {
      const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
      const fail = (status, error) => {
        if (wantsJson) return res.status(status).json({ ok: false, error });
        return res.redirect('/admin/conversations/' + req.params.id
          + '?error=' + encodeURIComponent(error));
      };
      try {
        const conversation = await getConversationById(req.params.id);
        if (!conversation) return fail(404, 'Conversation not found');
        let row = null;
        try {
          const [[found]] = await db.query(
            'SELECT * FROM chat_scheduled_messages WHERE id = ? AND conversation_id = ?',
            [parseInt(req.params.scheduledId, 10) || 0, conversation.id]);
          row = found || null;
        } catch (e) { row = null; }
        if (!row) return fail(404, 'Scheduled message not found');
        const identity = currentIdentity(req);
        const mine = row.created_by_key && row.created_by_key === identity.key;
        const gate = requireJoined(conversation, identity);
        if (!mine && !identity.isOwner && !gate.ok) {
          return fail(403, 'Only the agent who scheduled it, the joined agent, or the owner can cancel it.');
        }
        const [result] = await db.query(
          "UPDATE chat_scheduled_messages SET status = 'cancelled' WHERE id = ? AND status = 'pending'",
          [row.id]);
        if (!Number(result.affectedRows || 0)) {
          return fail(409, 'That scheduled message is no longer waiting — it may already have been sent.');
        }
        if (wantsJson) return res.json({ ok: true, cancelled: true, id: Number(row.id) });
        return res.redirect('/admin/conversations/' + req.params.id);
      } catch (err) {
        console.error('Chat service: scheduled cancel error:', err);
        return fail(500, 'The scheduled message could not be cancelled. Please try again.');
      }
    });

  // Admin sends a photo/video/PDF from the composer. Multipart body
  // cannot carry the CSRF token where requireCsrf reads it before
  // parsing, so the console sends ?_csrf=... (shop pattern). The
  // join gate runs BEFORE the file is received, so a locked
  // composer never stores an orphan file.
  app.post('/admin/conversations/:id/upload', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const cfg = await getConfig();
      if (!cfg.uploadsEnabled) return res.status(403).json({ ok: false, error: 'File sending is turned off in Settings.' });
      const [[conversation]] = await db.query('SELECT * FROM chat_conversations WHERE id = ?', [req.params.id]);
      if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      if (isClosedConversation(conversation)) {
        return res.status(409).json({ ...closedRefusal(), joinedBy: joinedState(conversation) });
      }
      const identity = currentIdentity(req);
      const gate = requireJoined(conversation, identity);
      if (!gate.ok) return res.status(409).json(gateErrorBody(gate));
      const { fields, attachment } = await receiveUpload(req, cfg);
      const caption = chatConfig.cleanText(fields.message, MAX_MESSAGE_LENGTH);
      let id;
      try {
        id = await insertAttachmentMessage(req.params.id, 'admin', caption, attachment, identity);
      } catch (e) {
        try { await fs.promises.unlink(path.join(uploadDir, attachment.name)); } catch (e2) { /* ignore */ }
        throw e;
      }
      await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [req.params.id]);
      res.json({
        ok: true,
        message: publicMessage({
          id, sender: 'admin', message: caption, created_at: new Date(),
          attachment_name: attachment.name, attachment_type: attachment.type,
          attachment_size: attachment.size, attachment_original: attachment.original,
          sender_name: identity.name,
        }),
        joinedBy: gate.joined,
      });
    } catch (err) {
      if (err && err.status) return res.status(err.status).json({ ok: false, error: err.message });
      console.error('Chat service: admin upload error:', err);
      res.status(500).json({ ok: false, error: 'The file could not be sent. Please try again.' });
    }
  });

  // Tags editor (context panel). Locked until joined (on a closed
  // chat the owner may still tag — housekeeping, not reopening).
  app.post('/admin/conversations/:id/tags', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'That could not be done. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      const gate = requireJoinedOrClosedOwner(conversation, currentIdentity(req));
      if (!gate.ok) return fail(409, gateErrorBody(gate));
      const tags = chatConfig.cleanTags(req.body && req.body.tags);
      await db.query('UPDATE chat_conversations SET tags = ? WHERE id = ?', [tags.join(', '), req.params.id]);
      conversation.tags = tags.join(', ');
      runAutomations('chat_tagged', conversation).catch(() => {});
      if (wantsJson) return res.json({ ok: true, tags, joinedBy: gate.joined });
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: tags error:', err);
      return fail(500, { ok: false, error: 'Could not save the tags. Please try again.' });
    }
  });

  // Block / unblock a visitor (identifier + stored IP hash). This is
  // the one action allowed before joining, so spam can be stopped
  // without claiming the chat first.
  app.post('/admin/conversations/:id/block', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    try {
      const blocked = req.body && req.body.blocked === '0' ? 0 : 1;
      const [result] = await db.query('UPDATE chat_conversations SET blocked = ? WHERE id = ?', [blocked, req.params.id]);
      // A blocked visitor's draft is never shown.
      if (blocked) clearCustomerDraft(req.params.id);
      // Block/unblock the VISITOR, not just this thread: every past
      // and future conversation of theirs follows (new chats also
      // inherit the flag at creation).
      try {
        const conversation = await getConversationById(req.params.id);
        const visitorId = visitorKeyOf(conversation);
        if (visitorId) {
          try {
            await db.query('UPDATE chat_conversations SET blocked = ? WHERE visitor_key = ?',
              [blocked, visitorId]);
          } catch (e) { /* column not migrated yet */ }
          await db.query('UPDATE chat_conversations SET blocked = ? WHERE chat_identifier = ?',
            [blocked, visitorId]);
        }
        // Kept block record (feat/chat-batch3): blocking writes it
        // now so retention can delete the chats later without
        // unblocking; unblocking removes this visitor's record (a
        // different blocked visitor on the same IP keeps theirs).
        try {
          if (blocked && visitorId) {
            await db.query(
              'INSERT INTO chat_blocked_visitors (visitor_key, ip_hash) VALUES (?, ?) '
              + 'ON DUPLICATE KEY UPDATE ip_hash = VALUES(ip_hash)',
              [visitorId, (conversation && conversation.ip_hash) || null]);
          } else if (!blocked && visitorId) {
            await db.query('DELETE FROM chat_blocked_visitors WHERE visitor_key = ?',
              [visitorId]);
          }
        } catch (e) { /* table not migrated yet — flag above still applies */ }
      } catch (e) { /* the row itself already updated */ }
      if (wantsJson) {
        if (Number(result.affectedRows || 0) === 0) {
          const conversation = await getConversationById(req.params.id).catch(() => null);
          if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        }
        return res.json({ ok: true, blocked: !!blocked });
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: block error:', err);
      if (wantsJson) return res.status(500).json({ ok: false, error: 'Could not change the block. Please try again.' });
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent('Could not change the block. Please try again.'));
    }
  });

  // Delete a conversation and its messages (confirm in the UI).
  // Locked until joined — block spam instead of deleting unjoined
  // (on a closed chat the owner may delete: nobody can join it).
  app.post('/admin/conversations/:id/delete', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'That could not be done. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      const gate = requireJoinedOrClosedOwner(conversation, currentIdentity(req));
      if (!gate.ok) return fail(409, gateErrorBody(gate));
      // Remove attachment files with the conversation (best effort).
      try {
        const [files] = await db.query(
          'SELECT attachment_name FROM chat_messages WHERE conversation_id = ? AND attachment_name IS NOT NULL',
          [req.params.id]);
        for (const f of files || []) {
          if (phase2.STORED_NAME_RE.test(f.attachment_name || '')) {
            await fs.promises.unlink(path.join(uploadDir, f.attachment_name)).catch(() => {});
          }
        }
      } catch (e) { /* unmigrated DB — nothing to remove */ }
      await db.query('DELETE FROM chat_messages WHERE conversation_id = ?', [req.params.id]);
      await db.query('DELETE FROM chat_conversations WHERE id = ?', [req.params.id]);
      clearCustomerDraft(req.params.id);
      if (wantsJson) return res.json({ ok: true });
      return res.redirect('/admin');
    } catch (err) {
      console.error('Chat service: delete error:', err);
      return fail(500, { ok: false, error: 'Could not delete this conversation. Please try again.' });
    }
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
        'Status: ' + (isClosedConversation(conversation)
          ? 'Closed' + (conversation.closed_by === 'customer'
            ? ' by the customer'
            : conversation.closed_by_name ? ' by ' + conversation.closed_by_name : '')
          : 'Open'),
        '',
      ];
      for (const m of messages) {
        const who = m.sender === 'admin' ? (m.sender_name || 'Goince') : m.sender === 'bot' ? (m.sender_name || 'অটো রিপ্লাই') : m.sender === 'note' ? '[Internal note' + (m.sender_name ? ' by ' + m.sender_name : '') + ']' : m.sender === 'system' ? '[System]' : (conversation.customer_name || 'Guest');
        const attachment = m.attachment_name ? ' [attachment: ' + (m.attachment_original || m.attachment_name) + ']' : '';
        lines.push('[' + (m.created_at ? new Date(m.created_at).toISOString() : '') + '] ' + who + ': ' + m.message + attachment);
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="chat-' + conversation.id + '.txt"');
      res.send(lines.join('\n') + '\n');
    } catch (err) {
      res.status(500).send('Could not export this conversation.');
    }
  });

  // Change a chat's department without transferring the agent.
  // Same gate as tags: the joined agent, or the owner on a closed
  // chat (housekeeping). Ring routing follows the new department.
  app.post('/admin/conversations/:id/department', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'That could not be done. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      const gate = requireJoinedOrClosedOwner(conversation, currentIdentity(req));
      if (!gate.ok) return fail(409, gateErrorBody(gate));
      const field = req.body && (req.body.department_id != null
        ? req.body.department_id : req.body.departmentId);
      const dept = await assignDepartment(
        conversation, (field === '' || field === '0' || field == null) ? null : field);
      if (dept === undefined) {
        return fail(400, { ok: false, error: 'That department was not found. Please choose another department.' });
      }
      const identity = currentIdentity(req);
      await insertJoinEvent(conversation.id, identity, 'department',
        'Department changed to ' + (dept ? dept.name : 'None')
        + ' by ' + String(identity.name || identity.email || 'An agent').slice(0, 120));
      if (wantsJson) {
        return res.json({ ok: true, department: dept ? { id: dept.id, name: dept.name } : null });
      }
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) {
      console.error('Chat service: department change error:', err);
      return fail(500, { ok: false, error: 'Could not change the department. Please try again.' });
    }
  });

  // Convert a chat (open or closed) to a ticket. One unresolved
  // ticket per conversation — converting again opens the existing
  // ticket instead of making a duplicate.
  app.post('/admin/conversations/:id/ticket', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/conversations/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'That could not be done. Please try again.'));
    };
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        return res.redirect('/admin');
      }
      const identity = currentIdentity(req);
      const gate = requireJoinedOrClosedOwner(conversation, identity);
      if (!gate.ok) return fail(409, gateErrorBody(gate));
      const { ticket, created } = await createTicketForConversation(conversation, {
        priority: req.body && req.body.priority,
        subject: req.body && req.body.subject,
        assigneeAgentId: identity.agentId || null,
        assigneeName: identity.name || identity.email || null,
        source: 'chat',
        createdByName: identity.name || identity.email || null,
      });
      if (wantsJson) return res.json({ ok: true, ticket, created });
      return res.redirect('/admin/tickets/' + ticket.id);
    } catch (err) {
      console.error('Chat service: convert to ticket error:', err);
      return fail(500, { ok: false, error: 'Could not create the ticket. Please try again.' });
    }
  });

  // ---------- Tickets view (menubar) ----------
  app.get('/admin/tickets', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const all = await listTickets();
      const filter = {
        status: tawk.TICKET_STATUSES.includes(req.query.status) ? req.query.status : 'all',
        priority: tawk.TICKET_PRIORITIES.includes(req.query.priority) ? req.query.priority : 'all',
        mine: req.query.mine === '1',
      };
      let tickets = all;
      if (filter.status !== 'all') tickets = tickets.filter((t) => t.status === filter.status);
      if (filter.priority !== 'all') tickets = tickets.filter((t) => t.priority === filter.priority);
      if (filter.mine) {
        tickets = tickets.filter((t) => identity.agentId
          && t.assigneeAgentId === Number(identity.agentId));
      }
      const presence = await presenceState();
      res.render('tickets', {
        tickets, filter,
        counts: {
          all: all.length,
          open: all.filter((t) => t.status === 'open').length,
          pending: all.filter((t) => t.status === 'pending').length,
          resolved: all.filter((t) => t.status === 'resolved').length,
        },
        priorityLabels: tawk.TICKET_PRIORITY_LABELS,
        statusLabels: tawk.TICKET_STATUS_LABELS,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0,
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: tickets page error:', err);
      res.status(500).send('Could not load tickets. Please try again.');
    }
  });

  app.get('/admin/tickets/:id', requireAdminUi, async (req, res) => {
    try {
      const ticket = await getTicket(req.params.id);
      if (!ticket) return res.redirect('/admin/tickets');
      const identity = currentIdentity(req);
      const conversation = ticket.conversationId
        ? await getConversationById(ticket.conversationId).catch(() => null) : null;
      const messages = conversation
        ? (await getMessages(conversation.id)).filter((m) => !isInternalMessage(m)) : [];
      let replies = [];
      try {
        const [rows] = await db.query(
          'SELECT id, ticket_id, agent_name, channel, body, created_at FROM chat_ticket_replies WHERE ticket_id = ? ORDER BY created_at ASC, id ASC',
          [ticket.id]);
        replies = rows || [];
      } catch (e) { replies = []; }
      const agents = (await chatAgents.listAgents(db).catch(() => []))
        .filter((a) => a.isActive);
      const presence = await presenceState();
      res.render('ticket', {
        ticket, conversation, messages, replies, agents,
        departments: await listDepartments(false),
        priorityLabels: tawk.TICKET_PRIORITY_LABELS,
        statusLabels: tawk.TICKET_STATUS_LABELS,
        conversationClosed: conversation ? isClosedConversation(conversation) : false,
        pageError: req.query.error ? String(req.query.error).slice(0, 300) : null,
        saved: req.query.saved === '1',
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0,
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: ticket page error:', err);
      res.status(500).send('Could not load this ticket. Please try again.');
    }
  });

  // Ticket housekeeping: priority / status / assignee / department.
  // Owner or the assignee may change it; an unassigned ticket may
  // be taken by any agent (assigning it to themselves).
  function canManageTicket(ticket, identity) {
    if (identity.isOwner) return true;
    if (!ticket.assigneeAgentId) return true;
    return !!(identity.agentId && ticket.assigneeAgentId === Number(identity.agentId));
  }
  app.post('/admin/tickets/:id/update', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/tickets/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'That could not be saved. Please try again.'));
    };
    try {
      const ticket = await getTicket(req.params.id);
      if (!ticket) return fail(404, { ok: false, error: 'Ticket not found.' });
      const identity = currentIdentity(req);
      if (!canManageTicket(ticket, identity)) {
        return fail(403, {
          ok: false,
          error: 'This ticket is assigned to ' + (ticket.assigneeName || 'another agent')
            + '. Only they or the owner can change it.',
        });
      }
      const body = req.body || {};
      const status = body.status != null ? tawk.cleanTicketStatus(body.status) : ticket.status;
      const priority = body.priority != null
        ? tawk.cleanTicketPriority(body.priority) : ticket.priority;
      let assigneeAgentId = ticket.assigneeAgentId;
      let assigneeName = ticket.assigneeName;
      if (body.assignee_agent_id != null) {
        const wanted = parseInt(body.assignee_agent_id, 10);
        if (!Number.isFinite(wanted) || wanted <= 0) {
          assigneeAgentId = null; assigneeName = null;
        } else {
          const agents = await chatAgents.listAgents(db).catch(() => []);
          const target = agents.find((a) => a.id === wanted && a.isActive);
          if (!target) return fail(400, { ok: false, error: 'That agent was not found. Please choose another agent.' });
          assigneeAgentId = target.id; assigneeName = target.name;
        }
      }
      let departmentId = ticket.departmentId;
      let departmentName = ticket.departmentName;
      const ticketDeptCfg = await getConfig().catch(() => configCache);
      if (ticketDeptCfg.departmentsEnabled === true && body.department_id != null) {
        if (String(body.department_id) === '' || String(body.department_id) === '0') {
          departmentId = null; departmentName = null;
        } else {
          const dept = (await listDepartments(false))
            .find((d) => d.id === parseInt(body.department_id, 10));
          if (!dept) return fail(400, { ok: false, error: 'That department was not found. Please choose another department.' });
          departmentId = dept.id; departmentName = dept.name;
        }
      }
      await db.query(
        'UPDATE chat_tickets SET priority = ?, status = ?, assignee_agent_id = ?, '
        + 'assignee_name = ?, department_id = ?, department_name = ?, '
        + 'resolved_at = ' + (status === 'resolved' ? 'NOW()' : 'NULL')
        + ' WHERE id = ?',
        [priority, status, assigneeAgentId, assigneeName,
          departmentId, departmentName, ticket.id]);
      if (wantsJson) return res.json({ ok: true, ticket: await getTicket(ticket.id) });
      return res.redirect('/admin/tickets/' + ticket.id + '?saved=1');
    } catch (err) {
      console.error('Chat service: ticket update error:', err);
      return fail(500, { ok: false, error: 'Could not save the ticket. Please try again.' });
    }
  });

  // Reply to a ticket: through the linked chat while it is open
  // (join rules still apply — an unassigned/unjoined chat is
  // claimed by the replying assignee/owner), or by email through
  // the shop mailer webhook when the chat is closed. Every reply
  // is recorded on the ticket.
  app.post('/admin/tickets/:id/reply', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, body) => {
      if (wantsJson) return res.status(status).json(body);
      return res.redirect('/admin/tickets/' + req.params.id
        + '?error=' + encodeURIComponent(body.error || 'The reply could not be sent. Please try again.'));
    };
    try {
      const ticket = await getTicket(req.params.id);
      if (!ticket) return fail(404, { ok: false, error: 'Ticket not found.' });
      const identity = currentIdentity(req);
      const check = validMessage(req.body && req.body.message);
      if (!check.ok) return fail(400, { ok: false, error: check.error });
      const conversation = ticket.conversationId
        ? await getConversationById(ticket.conversationId).catch(() => null) : null;
      const joined = conversation ? joinedState(conversation) : null;
      const mine = !!(joined && joined.key && joined.key === identity.key);
      const isAssignee = !!(identity.agentId && ticket.assigneeAgentId === Number(identity.agentId));
      if (!identity.isOwner && !isAssignee && !mine) {
        return fail(403, {
          ok: false,
          error: ticket.assigneeName
            ? 'This ticket is assigned to ' + ticket.assigneeName + '. Only they or the owner can reply.'
            : 'Assign this ticket to yourself first, then reply.',
        });
      }
      const wantedChannel = String((req.body && req.body.channel) || 'auto');
      const chatOpen = !!(conversation && !isClosedConversation(conversation));
      const channel = wantedChannel === 'email' ? 'email'
        : wantedChannel === 'chat' ? 'chat'
          : (chatOpen ? 'chat' : 'email');
      if (channel === 'chat') {
        if (!conversation) return fail(400, { ok: false, error: 'This ticket has no linked chat. Reply by email instead.' });
        if (!chatOpen) return fail(409, { ok: false, closed: true, error: 'This chat has been closed. Reply by email, or reopen the chat first.' });
        if (!mine) {
          if (joined) {
            return fail(409, {
              ok: false,
              error: joined.name + ' has already joined this chat. Join anyway in the chat first, then reply.',
              joinedBy: joined,
            });
          }
          const claim = await claimJoin(conversation, identity, false);
          if (!claim.ok) return fail(claim.status || 409, gateErrorBody(claim));
        }
        await insertChatMessage(conversation.id, 'admin', check.text,
          conversation.joined_alias_name ? { ...identity, name: conversation.joined_alias_name } : identity, null);
        await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?',
          [conversation.id]).catch(() => {});
      } else {
        const cfg = await getConfig();
        let to = chatConfig.cleanEmail(ticket.customerEmail)
          || (conversation ? chatConfig.cleanEmail(conversation.customer_email) : null);
        if (!to && conversation) {
          const prof = await loadVisitorProfile(visitorKeyOf(conversation)).catch(() => null);
          if (prof) to = chatConfig.cleanEmail(prof.email);
        }
        if (!to) {
          return fail(400, {
            ok: false,
            error: 'The customer did not leave an email address, so an email reply cannot be sent. Reply in the chat instead.',
          });
        }
        postShopEmailWebhook({
          type: 'ticket-reply',
          to,
          shopName: cfg.shopName,
          customerName: ticket.customerName,
          subject: ticket.subject,
          message: check.text,
          agentName: identity.name || identity.email || cfg.shopName,
          ticketId: ticket.id,
          conversationId: ticket.conversationId,
        });
        if (conversation) {
          // Keep the email reply visible in the chat history as an
          // internal note (never sent to the widget).
          await insertChatMessage(conversation.id, 'note',
            'Ticket reply sent by email: ' + check.text, identity, null).catch(() => {});
        }
      }
      try {
        await db.query(
          'INSERT INTO chat_ticket_replies (ticket_id, agent_name, channel, body) VALUES (?, ?, ?, ?)',
          [ticket.id, identity.name || identity.email || 'Agent', channel, check.text]);
      } catch (e) { /* reply already sent; record is best-effort on old DBs */ }
      // A reply means we are waiting on the customer: Open -> Pending.
      if (ticket.status === 'open') {
        await db.query(
          "UPDATE chat_tickets SET status = 'pending', resolved_at = NULL WHERE id = ? AND status = 'open'",
          [ticket.id]).catch(() => {});
      }
      if (wantsJson) return res.json({ ok: true, channel, ticket: await getTicket(ticket.id) });
      return res.redirect('/admin/tickets/' + ticket.id + '?saved=1');
    } catch (err) {
      console.error('Chat service: ticket reply error:', err);
      return fail(500, { ok: false, error: 'The reply could not be sent. Please try again.' });
    }
  });


  // ---------- Contacts CRM (PR 2) ----------
  app.get('/admin/contacts', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const q = String(req.query.q || '').trim().slice(0, 200);
      const all = await listContacts();
      let segments = []; let organizations = [];
      try {
        const [segRows] = await db.query('SELECT id, name, tag, country, last_chat_days FROM chat_segments ORDER BY id ASC');
        segments = segRows || [];
      } catch (e) { segments = []; }
      try {
        const [orgRows] = await db.query('SELECT id, name, domain FROM chat_organizations ORDER BY name ASC');
        organizations = orgRows || [];
      } catch (e) { organizations = []; }
      const segmentId = parseInt(req.query.segment, 10) || null;
      const segment = segments.find((x) => Number(x.id) === segmentId) || null;
      let contacts = all.filter((c) => tawk.contactMatches(c, q));
      if (segment) contacts = contacts.filter((c) => tawk.segmentMatches(segment, c));
      contacts.forEach((c) => { c.flag = consoleUi.flagEmoji(c.countryCode, c.country); });
      const presence = await presenceState();
      res.render('contacts', {
        contacts, q, totalCount: all.length, segments, organizations, segmentId,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: contacts page error:', err);
      res.status(500).send('Could not load contacts. Please try again.');
    }
  });
  app.get('/admin/contacts/:key', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const key = tawk.cleanContactKey(decodeURIComponent(req.params.key || ''));
      const contacts = await listContacts();
      const contact = key ? contacts.find((c) => c.key === key) : null;
      if (!contact) return res.redirect('/admin/contacts');
      contact.flag = consoleUi.flagEmoji(contact.countryCode, contact.country);
      const conversations = (await listConversations())
        .filter((c) => contact.conversationIds.includes(Number(c.id)));
      conversations.forEach((c) => decorateCustomerIdentity(c));
      const presence = await presenceState();
      const cfg = await getConfig();
      let attributeValues = {};
      try {
        const [attrRows] = await db.query(
          'SELECT attr_key, value FROM chat_contact_attributes WHERE contact_key = ?', [key]);
        for (const r of attrRows || []) attributeValues[r.attr_key] = r.value;
      } catch (e) { attributeValues = {}; }
      res.render('contact', {
        contact, conversations,
        attributeFields: cfg.customAttributeFields || [], attributeValues,
        deals: (await listDeals()).filter((d) => d.contact_key === key
          || contact.conversationIds.includes(Number(d.conversation_id))),
        activities: (await listActivities()).filter((a) => a.contact_key === key
          || contact.conversationIds.includes(Number(a.conversation_id))),
        tickets: await (async () => { try {
          const [rows] = await db.query('SELECT id, subject, status, conversation_id, created_at FROM chat_tickets ORDER BY id DESC LIMIT 500');
          return (rows || []).filter((t) => contact.conversationIds.includes(Number(t.conversation_id)));
        } catch (e) { return []; } })(),
        saved: req.query.saved === '1',
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: contact page error:', err);
      res.status(500).send('Could not load this contact. Please try again.');
    }
  });
  // Save contact notes/tags (any signed-in agent; the contact must
  // be a real grouped customer — a forged key saves nothing).
  app.post('/admin/contacts/:key', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    try {
      const key = tawk.cleanContactKey(decodeURIComponent(req.params.key || ''));
      if (!key) {
        if (wantsJson) return res.status(400).json({ ok: false, error: 'Contact not found.' });
        return res.redirect('/admin/contacts');
      }
      const contacts = await listContacts();
      if (!contacts.some((c) => c.key === key)) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'Contact not found.' });
        return res.redirect('/admin/contacts');
      }
      const notes = String((req.body && req.body.notes) || '').slice(0, 4000);
      const tags = chatConfig.cleanTags(req.body && req.body.tags).join(', ');
      await db.query(
        'INSERT INTO chat_contacts (contact_key, notes, tags) VALUES (?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE notes = ?, tags = ?',
        [key, notes, tags, notes, tags]);
      if (wantsJson) return res.json({ ok: true, key, notes, tags });
      return res.redirect('/admin/contacts/' + encodeURIComponent(key) + '?saved=1');
    } catch (err) {
      console.error('Chat service: contact save error:', err);
      if (wantsJson) return res.status(500).json({ ok: false, error: 'Could not save this contact. Please try again.' });
      return res.redirect('/admin/contacts');
    }
  });

  // ---------- Agent-to-agent chat (PR 2) ----------
  // Internal messages between agents — completely separate from
  // customer chats. List agents + unread, open a thread (marks it
  // read), send. Only the two sides can read a thread.
  app.get('/admin/agent-chat', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const peers = await agentChatPeers(identity);
      const presence = await presenceState();
      res.render('agent-chat', {
        peers,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: agent chat page error:', err);
      res.status(500).send('Could not load agent chat. Please try again.');
    }
  });
  app.get('/admin/agent-chat.json', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      res.json({
        ok: true,
        peers: await agentChatPeers(identity),
        agentUnreadCount: await agentUnreadCount(identity),
        currentAgent: { key: identity.key, name: identity.name },
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: 'Could not load agent chat.' });
    }
  });
  async function resolveAgentPeer(identity, rawKey) {
    const key = tawk.cleanAgentKey(decodeURIComponent(String(rawKey || '')));
    if (!key || key === identity.key) return null;
    const peers = await agentChatPeers(identity);
    return peers.find((peer) => peer.key === key) || null;
  }
  app.get('/admin/agent-chat/:key', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const peer = await resolveAgentPeer(identity, req.params.key);
      if (!peer) return res.redirect('/admin/agent-chat');
      const messages = await agentThreadMessages(identity.key, peer.key);
      // Opening the thread marks their messages to me as read.
      try {
        await db.query(
          'UPDATE chat_agent_messages SET read_at = NOW() WHERE to_key = ? AND from_key = ? AND read_at IS NULL',
          [identity.key, peer.key]);
      } catch (e) { /* table not migrated yet */ }
      const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
      if (wantsJson) {
        return res.json({
          ok: true, peer, messages,
          agentUnreadCount: await agentUnreadCount(identity),
        });
      }
      const presence = await presenceState();
      res.render('agent-thread', {
        peer, messages,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: agent thread error:', err);
      res.status(500).send('Could not load this agent chat. Please try again.');
    }
  });
  app.post('/admin/agent-chat/:key', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    try {
      const identity = currentIdentity(req);
      const peer = await resolveAgentPeer(identity, req.params.key);
      if (!peer) {
        if (wantsJson) return res.status(404).json({ ok: false, error: 'That agent was not found.' });
        return res.redirect('/admin/agent-chat');
      }
      const check = validMessage(req.body && req.body.message);
      if (!check.ok) {
        if (wantsJson) return res.status(400).json({ ok: false, error: check.error });
        return res.redirect('/admin/agent-chat/' + encodeURIComponent(peer.key));
      }
      const [result] = await db.query(
        'INSERT INTO chat_agent_messages (from_key, from_name, to_key, to_name, body) VALUES (?, ?, ?, ?, ?)',
        [identity.key, identity.name || identity.email || 'Agent',
          peer.key, peer.name, check.text]);
      if (wantsJson) {
        return res.json({
          ok: true,
          message: {
            id: result.insertId, fromKey: identity.key,
            fromName: identity.name || identity.email || 'Agent',
            toKey: peer.key, toName: peer.name, body: check.text,
            createdAt: new Date().toISOString(), mine: true,
          },
        });
      }
      return res.redirect('/admin/agent-chat/' + encodeURIComponent(peer.key));
    } catch (err) {
      console.error('Chat service: agent chat send error:', err);
      if (wantsJson) return res.status(500).json({ ok: false, error: 'Could not send. Please try again.' });
      return res.redirect('/admin/agent-chat');
    }
  });

  // ---------- All-visitors live list (PR 2) ----------
  app.get('/admin/visitors', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const visitors = await liveVisitorList();
      const presence = await presenceState();
      const nowMs = Date.now();
      visitors.forEach((v) => {
        const seenMs = v.seenAt ? new Date(v.seenAt).getTime() : nowMs;
        v.group = v.conversationId && !v.joinedBy ? 'unanswered'
          : v.conversationId ? 'served'
          : nowMs - seenMs <= 60000 ? 'active' : 'idle';
      });
      const visitorGroups = { unanswered: 0, served: 0, active: 0, idle: 0 };
      visitors.forEach((v) => { visitorGroups[v.group] += 1; });
      res.render('visitors', {
        visitors, visitorGroups,
        inviteError: req.query.error ? String(req.query.error).slice(0, 300) : null,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: visitors page error:', err);
      res.status(500).send('Could not load visitors. Please try again.');
    }
  });
  app.get('/admin/visitors.json', requireAdminUi, async (req, res) => {
    try {
      res.json({ ok: true, visitors: await liveVisitorList() });
    } catch (err) {
      res.status(500).json({ ok: false, error: 'Could not load visitors.' });
    }
  });
  // Start/open a chat with a live visitor (proactive invite): the
  // agent joins and sends the invite message, so the customer's
  // widget badges/auto-opens with it. An existing open chat joined
  // by someone else is never taken over silently — it just opens.
  app.post('/admin/visitors/:rowId/invite', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, message) => {
      if (wantsJson) return res.status(status).json({ ok: false, error: message });
      return res.redirect('/admin/visitors?error=' + encodeURIComponent(message));
    };
    try {
      const identity = currentIdentity(req);
      pruneVisitors();
      const visitor = [...liveVisitors.values()]
        .find((v) => v.rowId === String(req.params.rowId || ''));
      if (!visitor) {
        return fail(404, 'That visitor is no longer on the site. Please refresh the Visitors list.');
      }
      const check = validMessage((req.body && req.body.message)
        || 'Hello! How can I help you?');
      if (!check.ok) return fail(400, check.error);
      let conversation = await findCurrentConversation(visitor.identifier).catch(() => null);
      if (conversation && Number(conversation.blocked || 0)) {
        return fail(409, 'This visitor is blocked, so a chat cannot be started with them.');
      }
      if (!conversation) {
        conversation = await getOrCreateConversation(
          visitor.identifier, visitor.customerName || 'Guest');
      } else if (isClosedConversation(conversation)) {
        // Closed chats stay closed — the invite starts the
        // visitor's next conversation, like the widget's
        // Start new chat.
        const profile = await loadVisitorProfile(visitor.identifier).catch(() => null);
        conversation = await createConversationForVisitor(
          visitor.identifier, visitor.customerName, profile, conversation);
      }
      const joined = joinedState(conversation);
      if (joined && joined.key && joined.key !== identity.key) {
        if (wantsJson) {
          return res.json({
            ok: true, conversationId: conversation.id, invited: false,
            joinedBy: joined,
          });
        }
        return res.redirect('/admin/conversations/' + conversation.id);
      }
      if (!joined) {
        const claim = await claimJoin(conversation, identity, false);
        if (!claim.ok) {
          if (wantsJson) {
            return res.json({
              ok: true, conversationId: conversation.id, invited: false,
              joinedBy: claim.joined || null,
            });
          }
          return res.redirect('/admin/conversations/' + conversation.id);
        }
      }
      await insertChatMessage(conversation.id, 'admin', check.text,
          conversation.joined_alias_name ? { ...identity, name: conversation.joined_alias_name } : identity, null);
      await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?',
        [conversation.id]).catch(() => {});
      if (wantsJson) {
        return res.json({ ok: true, conversationId: conversation.id, invited: true });
      }
      return res.redirect('/admin/conversations/' + conversation.id);
    } catch (err) {
      console.error('Chat service: visitor invite error:', err);
      return fail(500, 'Could not start the chat. Please try again.');
    }
  });

  // Presence toggle in the top bar: Auto (hours/console) or Away.
  app.post('/admin/presence', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      if (identity.isOwner) {
        // Owner toggle = the global override, as before.
        const cfg = await getConfig(true);
        await updateConfig({ presenceOverride: cfg.presenceOverride === 'away' ? 'auto' : 'away' });
      } else {
        // A non-owner agent sets only THEIR OWN status (audit:
        // one agent used to force the whole shop away).
        recordAgentPresence(identity);
        const entry = agentPresence.get(identity.key);
        if (entry) entry.status = entry.status === 'away' ? 'online' : 'away';
      }
    } catch (err) { console.error('Chat service: presence toggle error:', err); }
    const back = String(req.headers.referer || '/admin');
    res.redirect(back.startsWith('http') ? new URL(back).pathname + new URL(back).search : '/admin');
  });

  // ---------- console Settings page (all owner-editable config) ----------
  // ---------- tawk.to parity PR 3 ----------
  async function listBans() {
    try {
      const [rows] = await db.query(
        'SELECT id, kind, value, label, created_by, created_at FROM chat_bans ORDER BY id DESC LIMIT 500');
      return (rows || []).map((r) => ({
        id: Number(r.id), kind: r.kind === 'ip' ? 'ip' : 'visitor',
        value: String(r.value || ''), label: r.label || '',
        createdBy: r.created_by || '', createdAt: r.created_at || null,
      }));
    } catch (e) { return []; }
  }
  async function listInvites() {
    try {
      const [rows] = await db.query(
        'SELECT id, email, role, expires_at, used_at, created_at FROM chat_agent_invites ORDER BY id DESC LIMIT 100');
      return (rows || []).map((r) => ({
        id: Number(r.id), email: r.email, role: r.role === 'admin' ? 'admin' : 'agent',
        expiresAt: r.expires_at || null, usedAt: r.used_at || null, createdAt: r.created_at || null,
      }));
    } catch (e) { return []; }
  }
  function recordKbEvent(articleId, kind, query) {
    db.query('INSERT INTO chat_kb_events (article_id, kind, query) VALUES (?, ?, ?)',
      [articleId || null, kind, query ? String(query).slice(0, 190) : null]).catch(() => {});
  }

  // Stats numbers (formerly the separate Stats page, now part of
  // Reports): real numbers from this service's own DB, Asia/Dhaka
  // dates, last 7/14/30 days.
  async function statsData(days) {
    let conversations = [];
    let messages = [];
    try {
      [conversations] = await db.query(
        `SELECT id, created_at, status, csat_rating, csat_comment, csat_reason, customer_name, resolved_at, closed_at
           FROM chat_conversations
          WHERE created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)`,
        [days + 1]);
    } catch (e) {
      try {
        [conversations] = await db.query(
          'SELECT id, created_at, status FROM chat_conversations WHERE created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)',
          [days + 1]);
      } catch (e2) { conversations = []; }
    }
    try {
      [messages] = await db.query(
        `SELECT conversation_id, sender, created_at FROM chat_messages
          WHERE sender IN ('customer', 'admin')
            AND created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
          ORDER BY conversation_id ASC, created_at ASC, id ASC`,
        [days + 1]);
    } catch (e) { messages = []; }
    const cfg = await getConfig();
    const stats = phase2.computeStats(conversations, messages, days, new Date(),
      cfg.firstResponseTargetMinutes);
    const csatComments = conversations
      .filter((c) => c.csat_comment)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 20)
      .map((c) => ({
        id: c.id, name: c.customer_name || 'Guest',
        rating: Number(c.csat_rating) || 0, comment: c.csat_comment,
      }));
    return {
      stats, statsDays: days, csatComments,
      formatDuration: phase2.formatDuration,
      maxPerDay: Math.max(1, ...stats.perDay.map((d) => d.count)),
    };
  }

  // Reporting: volume, missed, offline, satisfaction, first
  // response, tickets, KB views/searches. Date presets + custom,
  // agent/tag filters, CSV download, simple bar chart in the view.
  async function reportData(req) {
    // Normalise so the preset select's selected option always
    // matches the range actually computed (an unknown preset
    // used to compute 30 days while the select showed Today).
    const preset = ['today', '7d', '30d', '90d', 'custom'].includes(req.query.preset)
      ? req.query.preset : '30d';
    const now = Date.now();
    let from = now - 30 * 86400000; let to = now;
    if (preset === 'today') from = now - 86400000;
    else if (preset === '7d') from = now - 7 * 86400000;
    else if (preset === '90d') from = now - 90 * 86400000;
    else if (preset === 'custom') {
      const f = Date.parse(req.query.from || ''); const t = Date.parse(req.query.to || '');
      if (Number.isFinite(f)) from = f;
      if (Number.isFinite(t)) to = t + 86400000;
    }
    const agent = String(req.query.agent || '').trim().slice(0, 120);
    const tag = String(req.query.tag || '').trim().slice(0, 60).toLowerCase();
    const inRange = (d) => { const t = new Date(d).getTime(); return t >= from && t <= to; };
    let convs = (await listConversations({ status: 'all' }).catch(() => []))
      .filter((c) => inRange(c.created_at));
    if (agent) convs = convs.filter((c) => String(c.joined_by_name || '').toLowerCase().includes(agent.toLowerCase()));
    if (tag) convs = convs.filter((c) => String(c.tags || '').toLowerCase().includes(tag));
    const ids = new Set(convs.map((c) => c.id));
    let messages = [];
    try {
      const [rows] = await db.query(
        'SELECT conversation_id, sender, created_at FROM chat_messages ORDER BY id DESC LIMIT 20000');
      messages = (rows || []).filter((m) => ids.has(m.conversation_id));
    } catch (e) { messages = []; }
    let tickets = [];
    try {
      const [rows] = await db.query('SELECT id, status, created_at FROM chat_tickets ORDER BY id DESC LIMIT 5000');
      tickets = (rows || []).filter((t) => inRange(t.created_at));
    } catch (e) { tickets = []; }
    let kbEvents = [];
    try {
      const [rows] = await db.query('SELECT article_id, kind, created_at FROM chat_kb_events ORDER BY id DESC LIMIT 20000');
      kbEvents = (rows || []).filter((e) => inRange(e.created_at));
    } catch (e) { kbEvents = []; }
    return {
      preset, from: new Date(from).toISOString().slice(0, 10),
      to: new Date(to).toISOString().slice(0, 10), agent, tag,
      report: tawk.buildReport({ conversations: convs, messages, tickets, kbEvents }),
      csatReasons: improvements.csatReasonCounts(convs),
    };
  }
  app.get('/admin/reports', requireAdminUi, async (req, res) => {
    try {
      const data = await reportData(req);
      const statsDays = req.query.days === '7' ? 7 : req.query.days === '14' ? 14 : 30;
      const statsInfo = await statsData(statsDays);
      if (req.query.format === 'csv') {
        const r = data.report;
        const csv = tawk.toCsv(['metric', 'value'], [
          ['from', data.from], ['to', data.to], ['chats', r.chats], ['missed', r.missed],
          ['offline_messages', r.offlineMessages],
          ['satisfaction_percent', r.satisfaction == null ? '' : r.satisfaction],
          ['rated_chats', r.rated],
          ['avg_first_response_minutes', r.avgFirstResponseMinutes == null ? '' : r.avgFirstResponseMinutes],
          ['tickets_new', r.ticketsNew], ['tickets_solved', r.ticketsSolved],
          ['kb_views', r.kbViews], ['kb_searches', r.kbSearches],
          ['csat_comments', data.csatReasons.withComment],
          ...data.csatReasons.reasons.map((x) => ['csat_reason_' + x.key, x.count]),
          ...Object.entries(r.byDay).sort().map(([day, n]) => ['chats_' + day, n]),
          ['stats_days', statsInfo.statsDays],
          ['stats_chats_started', statsInfo.stats.totalChats],
          ['stats_closed', statsInfo.stats.resolvedCount],
          ['stats_first_response_median_seconds', statsInfo.stats.firstResponseMedianSeconds == null ? '' : statsInfo.stats.firstResponseMedianSeconds],
          ['stats_first_response_average_seconds', statsInfo.stats.firstResponseAverageSeconds == null ? '' : statsInfo.stats.firstResponseAverageSeconds],
          ['stats_first_response_within_target_percent', statsInfo.stats.firstResponseWithinTargetPercent == null ? '' : statsInfo.stats.firstResponseWithinTargetPercent],
          ['stats_time_to_close_median_seconds', statsInfo.stats.resolutionMedianSeconds == null ? '' : statsInfo.stats.resolutionMedianSeconds],
          ['stats_time_to_close_average_seconds', statsInfo.stats.resolutionAverageSeconds == null ? '' : statsInfo.stats.resolutionAverageSeconds],
          ['stats_unanswered', statsInfo.stats.unansweredCount || 0],
          ['stats_csat_percent', statsInfo.stats.csatPercent == null ? '' : statsInfo.stats.csatPercent],
        ]);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="chat-report.csv"');
        return res.send(csv);
      }
      const identity = currentIdentity(req);
      return res.render('reports', {
        ...data, ...statsInfo,
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: reports error:', err);
      return res.status(500).send('Could not load reports. Please try again.');
    }
  });

  // Lead capture records: customers who left a phone/email.
  app.get('/admin/leads', requireAdminUi, async (req, res) => {
    try {
      const convs = await listConversations({ status: 'all' }).catch(() => []);
      const leads = tawk.leadRows(convs);
      if (req.query.format === 'csv') {
        const csv = tawk.toCsv(
          ['chat_id', 'name', 'phone', 'email', 'source', 'status', 'tags', 'created_at', 'last_message_at'],
          leads.map((l) => [l.id, l.name, l.phone, l.email, l.source, l.status, l.tags,
            l.createdAt ? new Date(l.createdAt).toISOString() : '',
            l.lastMessageAt ? new Date(l.lastMessageAt).toISOString() : '']));
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="chat-leads.csv"');
        return res.send(csv);
      }
      const identity = currentIdentity(req);
      return res.render('leads', {
        leads,
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: leads error:', err);
      return res.status(500).send('Could not load leads. Please try again.');
    }
  });

  // Ban list management (Settings > Ban List).
  app.post('/admin/settings/bans', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const kind = req.body.kind === 'ip' ? 'ip' : 'visitor';
      let value = String(req.body.value || '').trim().slice(0, 190);
      const label = String(req.body.label || '').trim().slice(0, 190);
      if (!value) return res.redirect('/admin/settings?error=' + encodeURIComponent('Please enter a visitor ID or IP address to ban.') + '#ban-list');
      // IP bans store only the hash, same as blocked-visitor records.
      if (kind === 'ip' && !/^[a-f0-9]{64}$/.test(value)) value = chatConfig.hashIp(value);
      await db.query(
        'INSERT INTO chat_bans (kind, value, label, created_by) VALUES (?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE label = VALUES(label)',
        [kind, value, label || null, currentIdentity(req).name || null]);
      return res.redirect('/admin/settings?saved=1#ban-list');
    } catch (err) {
      console.error('Chat service: ban error:', err);
      return res.redirect('/admin/settings?error=' + encodeURIComponent('Could not save the ban. Please try again.') + '#ban-list');
    }
  });
  app.post('/admin/settings/bans/:id/delete', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try { await db.query('DELETE FROM chat_bans WHERE id = ?', [parseInt(req.params.id, 10) || 0]); }
    catch (e) { /* already gone */ }
    return res.redirect('/admin/settings?saved=1#ban-list');
  });

  // Agent role + invite by email (code shown to owner; emailed via
  // the shop mailer webhook when configured).
  app.post('/admin/settings/agents/:id/role', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await chatAgents.setAgentRole(db, currentIdentity(req), req.params.id, req.body.role);
      return res.redirect('/admin/settings?saved=1#agents');
    } catch (err) {
      return res.redirect('/admin/settings?error=' + encodeURIComponent(err.message || 'Could not change the role.') + '#agents');
    }
  });
  app.post('/admin/settings/agents/invite', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const email = chatConfig.cleanEmail(req.body.email);
      if (!email) return res.redirect('/admin/settings?error=' + encodeURIComponent('That email address does not look valid.') + '#agents');
      const role = req.body.role === 'admin' ? 'admin' : 'agent';
      const code = crypto.randomBytes(6).toString('hex').toUpperCase();
      const codeHash = crypto.createHash('sha256').update(code).digest('hex');
      await db.query(
        'INSERT INTO chat_agent_invites (email, code_hash, role, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
        [email, codeHash, role]);
      const cfg = await getConfig();
      if (cfg.emailConfigured) {
        postShopEmailWebhook({
          type: 'agent-invite', to: email, shopName: cfg.shopName,
          inviteCode: code, role,
          consoleUrl: String(opts.consoleUrl || 'https://expert.goince.com').replace(/\/+$/, '') + '/admin/accept-invite',
        });
      }
      // The code is a credential: session flash, never the URL
      // (browser history / server logs must not carry it).
      req.session.inviteFlash = { code, email };
      return res.redirect('/admin/settings?saved=1#agents');
    } catch (err) {
      console.error('Chat service: invite error:', err);
      return res.redirect('/admin/settings?error=' + encodeURIComponent('Could not create the invite. Please try again.') + '#agents');
    }
  });
  app.get('/admin/accept-invite', (req, res) => {
    res.render('accept-invite', { error: req.query.error || null, csrfToken: csrfToken(req) });
  });
  app.post('/admin/accept-invite', requireCsrf, async (req, res) => {
    try {
      const inviteIp = chatConfig.hashIp(req.ip);
      if (!actionAllowed('accept-invite-ip', inviteIp, 10)) {
        return res.redirect('/admin/accept-invite?error='
          + encodeURIComponent('Too many attempts. Please wait a while and try again.'));
      }
      actionCommit('accept-invite-ip', inviteIp, 60 * 60 * 1000);
      const email = chatConfig.cleanEmail(req.body.email);
      const code = String(req.body.code || '').trim().toUpperCase();
      const name = String(req.body.name || '').trim().slice(0, 120);
      const password = String(req.body.password || '');
      if (!email || !code || !name || password.length < 8) {
        return res.redirect('/admin/accept-invite?error=' + encodeURIComponent('Please fill every field; password must be at least 8 characters.'));
      }
      const codeHash = crypto.createHash('sha256').update(code).digest('hex');
      const [rows] = await db.query(
        'SELECT id, role, expires_at, used_at FROM chat_agent_invites WHERE email = ? AND code_hash = ? ORDER BY id DESC LIMIT 1',
        [email, codeHash]);
      const invite = rows && rows[0];
      if (!invite || invite.used_at
        || (invite.expires_at && new Date(invite.expires_at).getTime() < Date.now())) {
        return res.redirect('/admin/accept-invite?error=' + encodeURIComponent('That invite code is not valid or has expired. Please ask the owner for a new one.'));
      }
      await chatAgents.createAgent(db, { isOwner: true }, { name, email, password, role: invite.role });
      await db.query('UPDATE chat_agent_invites SET used_at = NOW() WHERE id = ?', [invite.id]);
      return res.redirect('/admin/login');
    } catch (err) {
      return res.redirect('/admin/accept-invite?error=' + encodeURIComponent(err.message || 'Could not accept the invite.'));
    }
  });

  // Previous conversations for this visitor (widget home card).
  app.get('/api/conversations/:identifier/previous', async (req, res) => {
    try {
      const identifier = String(req.params.identifier || '');
      if (!/^[a-f0-9]{32}$/.test(identifier)) return res.json({ conversations: [] });
      const rows = await findVisitorConversations(identifier).catch(() => []);
      return res.json({
        conversations: (rows || []).slice(0, 10).map((c) => ({
          id: c.id, status: isClosedConversation(c) ? 'closed' : 'open',
          createdAt: c.created_at || null, lastMessageAt: c.last_message_at || c.created_at || null,
          lastMessage: String(c.last_message || '').slice(0, 120),
        })),
      });
    } catch (err) { return res.json({ conversations: [] }); }
  });

  // Custom attributes on a contact (owner-defined fields).
  app.post('/api/conversations/:identifier/attributes', async (req, res) => {
    try {
      if (!actionAllowed('attributes', String(req.params.identifier || ''), 30)) {
        return res.status(429).json({ error: 'Too many updates. Please wait a minute.' });
      }
      actionCommit('attributes', String(req.params.identifier || ''), 60 * 1000);
      const cfg = await getConfig();
      const fields = cfg.customAttributeFields || [];
      if (!fields.length) return res.json({ ok: true, attributes: {} });
      const identifier = String(req.params.identifier || '');
      if (!/^[a-f0-9]{32}$/.test(identifier)) return res.status(400).json({ error: 'Invalid visitor.' });
      const rows = await findVisitorConversations(identifier).catch(() => []);
      const conv = rows && rows[0];
      if (!conv) return res.status(404).json({ error: 'Conversation not found.' });
      const key = tawk.contactKeyForConversation(conv);
      const values = tawk.cleanAttributeValues(req.body && req.body.attributes, fields);
      for (const [attrKey, value] of Object.entries(values)) {
        await db.query(
          'INSERT INTO chat_contact_attributes (contact_key, attr_key, value) VALUES (?, ?, ?) '
          + 'ON DUPLICATE KEY UPDATE value = VALUES(value)', [key, attrKey, value]);
      }
      return res.json({ ok: true, attributes: values });
    } catch (err) {
      console.error('Chat service: attributes error:', err);
      return res.status(500).json({ error: 'Could not save attributes.' });
    }
  });
  app.post('/admin/contacts/:key/attributes', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const cfg = await getConfig();
      const key = tawk.cleanContactKey(decodeURIComponent(req.params.key));
      if (!key) return res.redirect('/admin/contacts');
      const values = tawk.cleanAttributeValues(req.body, cfg.customAttributeFields || []);
      for (const field of cfg.customAttributeFields || []) {
        if (values[field.key]) {
          await db.query(
            'INSERT INTO chat_contact_attributes (contact_key, attr_key, value) VALUES (?, ?, ?) '
            + 'ON DUPLICATE KEY UPDATE value = VALUES(value)', [key, field.key, values[field.key]]);
        } else {
          await db.query('DELETE FROM chat_contact_attributes WHERE contact_key = ? AND attr_key = ?',
            [key, field.key]).catch(() => {});
        }
      }
      return res.redirect('/admin/contacts/' + encodeURIComponent(key) + '?saved=1');
    } catch (err) {
      console.error('Chat service: contact attributes error:', err);
      return res.redirect('/admin/contacts');
    }
  });

  // Direct chat page (shareable URL, branding): a standalone page
  // on the chat service where anyone can start a chat.
  app.get('/chat', async (req, res) => {
    try {
      const cfg = await getConfig();
      const presence = await presenceState();
      res.render('direct-chat', {
        brand: chatBranding.brandingPayload(cfg), shopName: cfg.shopName,
        online: presence.online, greeting: cfg.greeting,
        onlineText: cfg.onlineText, offlineText: cfg.offlineText,
        consentEnabled: !!cfg.consentEnabled, consentText: cfg.consentText,
      });
    } catch (err) {
      console.error('Chat service: direct chat error:', err);
      res.status(500).send('Chat is unavailable right now.');
    }
  });

  // ---------- tawk.to parity PR 4 ----------
  async function listDeals() {
    try {
      const [rows] = await db.query(
        'SELECT id, title, stage, value, contact_key, conversation_id, assigned_name, created_at, updated_at FROM chat_deals ORDER BY id DESC LIMIT 1000');
      return (rows || []).map((r) => ({ ...r, id: Number(r.id), value: Number(r.value) || 0 }));
    } catch (e) { return []; }
  }
  async function listActivities() {
    try {
      const [rows] = await db.query(
        'SELECT id, contact_key, conversation_id, type, title, due_at, done, assigned_key, assigned_name, created_by, created_at FROM chat_activities ORDER BY done ASC, due_at ASC, id DESC LIMIT 1000');
      return (rows || []).map((r) => ({ ...r, id: Number(r.id), done: !!Number(r.done) }));
    } catch (e) { return []; }
  }
  async function listFeedback(kind) {
    try {
      const [rows] = await db.query(
        'SELECT id, kind, title, body, author_name, status, votes, published, created_at FROM chat_feedback ORDER BY votes DESC, id DESC LIMIT 500');
      return (rows || []).filter((r) => !kind || r.kind === kind)
        .map((r) => ({ ...r, id: Number(r.id), votes: Number(r.votes) || 0, published: !!Number(r.published) }));
    } catch (e) { return []; }
  }
  async function listAutomations() {
    return []; // removed feature (owner slim-down); data kept
    try {
      const [rows] = await db.query(
        'SELECT id, name, event, condition_type, condition_value, action_type, action_value, enabled, created_at FROM chat_automations ORDER BY id ASC LIMIT 200');
      return (rows || []).map((r) => ({ ...r, id: Number(r.id), enabled: !!Number(r.enabled) }));
    } catch (e) { return []; }
  }
  async function listWebhooks() {
    return []; // removed feature (owner slim-down); data kept
    try {
      const [rows] = await db.query(
        'SELECT id, url, secret, events, enabled, created_at FROM chat_webhooks ORDER BY id ASC LIMIT 10');
      return (rows || []).map((r) => ({ ...r, id: Number(r.id), enabled: !!Number(r.enabled) }));
    } catch (e) { return []; }
  }
  // Outgoing webhooks (integrations): signed with HMAC when a
  // secret is set. Fire-and-forget; never blocks chat.
  async function fireWebhooks(event, payload) {
    try {
      const hooks = (await listWebhooks()).filter((h) => h.enabled
        && String(h.events || '').split(',').map((e) => e.trim()).includes(event));
      for (const hook of hooks) {
        const body = JSON.stringify({ event, at: new Date().toISOString(), data: payload || {} });
        const headers = { 'Content-Type': 'application/json' };
        if (hook.secret) {
          headers['X-Goince-Signature'] = crypto.createHmac('sha256', hook.secret).update(body).digest('hex');
        }
        const shopFetch = opts.shopFetch || fetch;
        Promise.resolve().then(() => shopFetch(hook.url, { method: 'POST', headers, body }))
          .catch(() => {});
      }
    } catch (e) { /* webhooks never break chat */ }
  }
  async function telegramNotify(text) {
    try {
      const cfg = await getConfig();
      if (!cfg.telegramBotToken || !cfg.telegramChatId) return false;
      const shopFetch = opts.shopFetch || fetch;
      const res = await shopFetch(
        'https://api.telegram.org/bot' + cfg.telegramBotToken + '/sendMessage', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: cfg.telegramChatId, text: String(text).slice(0, 1000) }),
        });
      return !!(res && res.ok);
    } catch (e) { return false; }
  }
  // Automations/workflow engine. Each run is logged; a failing
  // action never breaks the chat flow that triggered it.
  async function runAutomations(event, conversation, extra) {
    try {
      const rules = (await listAutomations()).filter((r) => r.event === event);
      for (const rule of rules) {
        if (!tawk.automationMatches(rule, conversation || {})) continue;
        let result = 'done';
        try {
          const value = String(rule.action_value || '').trim();
          if (rule.action_type === 'add_tag' && conversation) {
            const tags = chatConfig.cleanTags(
              String(conversation.tags || '') + ',' + value);
            await db.query('UPDATE chat_conversations SET tags = ? WHERE id = ?',
              [tags.join(', '), conversation.id]);
            conversation.tags = tags.join(', ');
          } else if (rule.action_type === 'assign_department' && conversation) {
            const dept = (await listDepartments(false))
              .find((d) => d.name.toLowerCase() === value.toLowerCase() || String(d.id) === value);
            if (dept) await assignDepartment(conversation, dept.id);
            else result = 'department not found';
          } else if (rule.action_type === 'assign_agent' && conversation) {
            const agents = await chatAgents.listAgents(db).catch(() => []);
            const agent = agents.find((a) => a.isActive
              && (a.name.toLowerCase() === value.toLowerCase() || a.email === value.toLowerCase()));
            if (agent) {
              await db.query(
                'UPDATE chat_conversations SET joined_agent_id = ?, joined_agent_key = ?, joined_by_name = ?, joined_at = NOW() WHERE id = ?',
                [agent.id, agent.key, agent.name, conversation.id]);
            } else result = 'agent not found';
          } else if (rule.action_type === 'create_ticket' && conversation) {
            await createTicketForConversation(conversation, {
              subject: value || undefined, createdByName: 'Automation: ' + rule.name,
            });
          } else if (rule.action_type === 'create_deal') {
            const cfg = await getConfig();
            await db.query(
              'INSERT INTO chat_deals (title, stage, value, contact_key, conversation_id) VALUES (?, ?, 0, ?, ?)',
              [value || 'New deal', (cfg.dealStages || ['New'])[0],
                conversation ? tawk.contactKeyForConversation(conversation) : null,
                conversation ? conversation.id : null]);
          } else if (rule.action_type === 'create_task') {
            await db.query(
              'INSERT INTO chat_activities (contact_key, conversation_id, type, title, created_by) VALUES (?, ?, ?, ?, ?)',
              [conversation ? tawk.contactKeyForConversation(conversation) : null,
                conversation ? conversation.id : null, 'task',
                value || rule.name, 'Automation']);
          } else if (rule.action_type === 'send_message' && conversation && value) {
            const cfg = await getConfig();
            await insertChatMessage(conversation.id, 'admin',
              chatConfig.substituteVariables(value, cfg,
                { name: conversation.customer_name }),
              { name: cfg.shopName || 'Goince' }, null);
          } else if (rule.action_type === 'webhook' && value) {
            const shopFetch = opts.shopFetch || fetch;
            Promise.resolve().then(() => shopFetch(value, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                event, automation: rule.name,
                conversationId: conversation ? conversation.id : null, extra: extra || null,
              }),
            })).catch(() => {});
          }
        } catch (e) { result = 'error: ' + String(e && e.message || e).slice(0, 160); }
        await db.query(
          'INSERT INTO chat_automation_runs (automation_id, conversation_id, result) VALUES (?, ?, ?)',
          [rule.id, conversation ? conversation.id : null, result]).catch(() => {});
      }
    } catch (e) { /* automations never break chat */ }
  }
  // No-reply automations: checked opportunistically on presence
  // polls; each automation fires once per conversation.
  let lastNoReplyCheck = 0;
  async function maybeNoReplyAutomations() {
    if (Date.now() - lastNoReplyCheck < 60000) return;
    lastNoReplyCheck = Date.now();
    try {
      const rules = (await listAutomations()).filter((r) => r.event === 'no_reply' && r.enabled);
      const rescuerTriggers = (await listTriggers(true).catch(() => []))
        .filter((t) => t.conditionType === 'chat_rescuer');
      if (!rules.length && !rescuerTriggers.length) return;
      if (rescuerTriggers.length) {
        const openConvs = await listConversations({ status: 'open' }).catch(() => []);
        for (const trigger of rescuerTriggers) {
          const minutes = Math.max(1, parseInt(trigger.conditionValue, 10) || 5);
          for (const c of openConvs) {
            if (c.joined_by_name) continue;
            const last = c.last_message_at ? new Date(c.last_message_at).getTime() : 0;
            if (!last || Date.now() - last < minutes * 60000) continue;
            const cfg = await getConfig();
            const msgs = await getMessages(c.id).catch(() => []);
            if (msgs.some((m) => m.sender === 'admin' && String(m.message || '').includes(trigger.message.slice(0, 40)))) continue;
            await insertChatMessage(c.id, 'admin', trigger.message,
              { name: cfg.shopName || 'Goince' }, null).catch(() => {});
          }
        }
      }
      if (!rules.length) return;
      const convs = await listConversations({ status: 'open' }).catch(() => []);
      for (const rule of rules) {
        const minutes = Math.max(1, parseInt(rule.condition_value, 10) || 10);
        for (const c of convs) {
          if (c.joined_by_name || Number(c.bot_handled || 0)) continue;
          const last = c.last_message_at ? new Date(c.last_message_at).getTime() : 0;
          if (!last || Date.now() - last < minutes * 60000) continue;
          const [runs] = await db.query(
            'SELECT id FROM chat_automation_runs WHERE automation_id = ? AND conversation_id = ? LIMIT 1',
            [rule.id, c.id]).catch(() => [[]]);
          if (runs.length) continue;
          await runAutomations('no_reply', c);
        }
      }
    } catch (e) { /* best effort */ }
  }

  function adminLocals(req, identity) {
    return {
      adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
      isOwner: identity.isOwner, isAdmin: !!identity.isAdmin,
      currentAgent: identity, csrfToken: csrfToken(req),
    };
  }

  // Pipeline / deals board.
  app.get('/admin/pipeline', requireAdminUi, async (req, res) => {
    try {
      const cfg = await getConfig();
      let deals = await listDeals();
      // Normalise so the stage select never shows "All stages"
      // while an unknown stage filters the board to empty.
      const stage = (cfg.dealStages || []).includes(req.query.stage) ? req.query.stage : '';
      const q = String(req.query.q || '').trim().toLowerCase();
      if (stage) deals = deals.filter((d) => d.stage === stage);
      if (q) deals = deals.filter((d) => d.title.toLowerCase().includes(q));
      const identity = currentIdentity(req);
      return res.render('pipeline', {
        deals, stages: cfg.dealStages || ['New'],
        totals: tawk.dealStageTotals(await listDeals(), cfg.dealStages || []),
        stage, q, ...adminLocals(req, identity),
      });
    } catch (err) {
      console.error('Chat service: pipeline error:', err);
      return res.status(500).send('Could not load the pipeline. Please try again.');
    }
  });
  app.post('/admin/pipeline', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const cfg = await getConfig();
      const title = String(req.body.title || '').trim().slice(0, 190);
      if (!title) return res.redirect('/admin/pipeline');
      const stage = (cfg.dealStages || []).includes(req.body.stage)
        ? req.body.stage : (cfg.dealStages || ['New'])[0];
      await db.query(
        'INSERT INTO chat_deals (title, stage, value, contact_key, conversation_id, assigned_name) VALUES (?, ?, ?, ?, ?, ?)',
        [title, stage, Math.max(0, Number(req.body.value) || 0),
          tawk.cleanContactKey(req.body.contact_key || '') || null,
          parseInt(req.body.conversation_id, 10) || null,
          currentIdentity(req).name || null]);
      return res.redirect('/admin/pipeline');
    } catch (err) { return res.redirect('/admin/pipeline'); }
  });
  app.post('/admin/pipeline/:id/stage', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const cfg = await getConfig();
      const stage = String(req.body.stage || '');
      if (!(cfg.dealStages || []).includes(stage)) return res.redirect('/admin/pipeline');
      await db.query('UPDATE chat_deals SET stage = ? WHERE id = ?',
        [stage, parseInt(req.params.id, 10) || 0]);
      const deal = (await listDeals()).find((d) => d.id === parseInt(req.params.id, 10));
      if (deal && deal.conversation_id) {
        const conv = await getConversationById(deal.conversation_id).catch(() => null);
        if (conv) runAutomations('deal_stage_changed', conv, { dealId: deal.id, stage }).catch(() => {});
      }
      return res.redirect('/admin/pipeline');
    } catch (err) { return res.redirect('/admin/pipeline'); }
  });
  app.post('/admin/pipeline/:id/delete', requireAdminUi, requireCsrf, async (req, res) => {
    await db.query('DELETE FROM chat_deals WHERE id = ?', [parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin/pipeline');
  });

  // Activities / my tasks.
  app.get('/admin/activities', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      let activities = await listActivities();
      if (req.query.mine === '1') {
        activities = activities.filter((a) => a.assigned_key === identity.key
          || a.assigned_name === identity.name || !a.assigned_key);
      }
      return res.render('activities', {
        activities, mine: req.query.mine === '1', now: Date.now(),
        ...adminLocals(req, identity),
      });
    } catch (err) {
      console.error('Chat service: activities error:', err);
      return res.status(500).send('Could not load activities. Please try again.');
    }
  });
  app.post('/admin/activities', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const type = ['task', 'reminder', 'note', 'call'].includes(req.body.type) ? req.body.type : 'task';
      const title = String(req.body.title || '').trim().slice(0, 255);
      if (!title) return res.redirect('/admin/activities');
      await db.query(
        'INSERT INTO chat_activities (contact_key, conversation_id, type, title, due_at, assigned_key, assigned_name, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [tawk.cleanContactKey(req.body.contact_key || '') || null,
          parseInt(req.body.conversation_id, 10) || null, type, title,
          req.body.due_at ? new Date(req.body.due_at) : null,
          identity.key || null, identity.name || null, identity.name || null]);
      const back = String(req.body.back || '/admin/activities');
      return res.redirect(back.startsWith('/admin/') ? back : '/admin/activities');
    } catch (err) { return res.redirect('/admin/activities'); }
  });
  app.post('/admin/activities/:id/done', requireAdminUi, requireCsrf, async (req, res) => {
    await db.query('UPDATE chat_activities SET done = ? WHERE id = ?',
      [req.body.done === '0' ? 0 : 1, parseInt(req.params.id, 10) || 0]).catch(() => {});
    const back = String(req.body.back || '/admin/activities');
    return res.redirect(back.startsWith('/admin/') ? back : '/admin/activities');
  });

  // Feedback: public ideas board + roadmap/changelog, moderation.
  app.get('/feedback', async (req, res) => {
    try {
      const cfg = await getConfig();
      const brand = chatBranding.brandingPayload(cfg);
      const all = cfg.feedbackEnabled === false ? [] : await listFeedback();
      return res.render('feedback', {
        brand, shopName: cfg.shopName, enabled: cfg.feedbackEnabled !== false,
        ideas: all.filter((f) => f.kind === 'idea' && f.published),
        roadmap: all.filter((f) => f.kind === 'roadmap' && f.published),
        changelog: all.filter((f) => f.kind === 'changelog' && f.published),
        saved: req.query.saved === '1',
      });
    } catch (err) {
      console.error('Chat service: feedback error:', err);
      return res.status(500).send('Feedback is unavailable right now.');
    }
  });
  app.post('/feedback', async (req, res) => {
    try {
      const fbIp = chatConfig.hashIp(req.ip);
      if (!actionAllowed('feedback-ip', fbIp, 5)) return res.redirect('/feedback');
      actionCommit('feedback-ip', fbIp, 60 * 60 * 1000);
      const cfg = await getConfig();
      if (cfg.feedbackEnabled === false) return res.redirect('/feedback');
      const title = String(req.body.title || '').trim().slice(0, 190);
      if (!title) return res.redirect('/feedback');
      await db.query(
        'INSERT INTO chat_feedback (kind, title, body, author_name, status, published) VALUES (?, ?, ?, ?, ?, 1)',
        ['idea', title, String(req.body.body || '').trim().slice(0, 2000) || null,
          String(req.body.name || '').trim().slice(0, 120) || 'Guest', 'open']);
      return res.redirect('/feedback?saved=1');
    } catch (err) { return res.redirect('/feedback'); }
  });
  app.post('/feedback/:id/vote', async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10) || 0;
      const voter = chatConfig.hashIp(req.ip);
      const [existing] = await db.query(
        'SELECT feedback_id FROM chat_feedback_votes WHERE feedback_id = ? AND voter_key = ?',
        [id, voter]).catch(() => [[]]);
      if (!existing.length) {
        await db.query('INSERT INTO chat_feedback_votes (feedback_id, voter_key) VALUES (?, ?)', [id, voter]);
        await db.query('UPDATE chat_feedback SET votes = votes + 1 WHERE id = ?', [id]);
      }
      if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
        const item = (await listFeedback()).find((f) => f.id === id);
        return res.json({ ok: true, votes: item ? item.votes : 0, alreadyVoted: !!existing.length });
      }
      return res.redirect('/feedback');
    } catch (err) { return res.redirect('/feedback'); }
  });
  app.get('/admin/feedback', requireAdminUi, async (req, res) => {
    const identity = currentIdentity(req);
    return res.render('admin-feedback', {
      items: await listFeedback(), ...adminLocals(req, identity),
    });
  });
  app.post('/admin/feedback', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const kind = ['idea', 'roadmap', 'changelog'].includes(req.body.kind) ? req.body.kind : 'roadmap';
      const title = String(req.body.title || '').trim().slice(0, 190);
      if (title) {
        await db.query(
          'INSERT INTO chat_feedback (kind, title, body, author_name, status, published) VALUES (?, ?, ?, ?, ?, ?)',
          [kind, title, String(req.body.body || '').trim().slice(0, 2000) || null,
            currentIdentity(req).name || null,
            String(req.body.status || 'planned').slice(0, 30),
            req.body.published === '1' ? 1 : 0]);
      }
      return res.redirect('/admin/feedback');
    } catch (err) { return res.redirect('/admin/feedback'); }
  });
  app.post('/admin/feedback/:id', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      if (req.body.action === 'delete') {
        await db.query('DELETE FROM chat_feedback WHERE id = ?', [parseInt(req.params.id, 10) || 0]);
      } else {
        await db.query('UPDATE chat_feedback SET status = ?, published = ? WHERE id = ?',
          [String(req.body.status || 'open').slice(0, 30),
            req.body.published === '1' ? 1 : 0, parseInt(req.params.id, 10) || 0]);
      }
      return res.redirect('/admin/feedback');
    } catch (err) { return res.redirect('/admin/feedback'); }
  });

  // Automations CRUD + run log (Settings > Automations).
  app.post('/admin/settings/automations', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const name = String(req.body.name || '').trim().slice(0, 160);
      const event = tawk.AUTOMATION_EVENTS.includes(req.body.event) ? req.body.event : 'new_chat';
      const action = tawk.AUTOMATION_ACTIONS.includes(req.body.action_type) ? req.body.action_type : 'add_tag';
      if (name) {
        await db.query(
          'INSERT INTO chat_automations (name, event, condition_type, condition_value, action_type, action_value, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [name, event,
            ['none', 'tag', 'department', 'page'].includes(req.body.condition_type) ? req.body.condition_type : 'none',
            String(req.body.condition_value || '').trim().slice(0, 190) || null,
            action, String(req.body.action_value || '').trim().slice(0, 1000) || null,
            req.body.enabled === '1' ? 1 : 0]);
      }
      return res.redirect('/admin/settings?saved=1#automations');
    } catch (err) { return res.redirect('/admin/settings#automations'); }
  });
  app.post('/admin/settings/automations/:id', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      if (req.body.action === 'delete') {
        await db.query('DELETE FROM chat_automations WHERE id = ?', [parseInt(req.params.id, 10) || 0]);
      } else {
        await db.query('UPDATE chat_automations SET enabled = ? WHERE id = ?',
          [req.body.enabled === '1' ? 1 : 0, parseInt(req.params.id, 10) || 0]);
      }
      return res.redirect('/admin/settings?saved=1#automations');
    } catch (err) { return res.redirect('/admin/settings#automations'); }
  });

  // Channels: Telegram bot (real), others status/setup fields.
  app.post('/admin/settings/channels', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const cfg = await getConfig(true);
      const patch = { ...cfg };
      // Token field is write-only: blank keeps the stored token.
      if (String(req.body.telegram_bot_token || '').trim()) {
        patch.telegramBotToken = String(req.body.telegram_bot_token).trim();
      }
      if (req.body.telegram_clear === '1') patch.telegramBotToken = '';
      if (req.body.telegram_chat_id !== undefined) patch.telegramChatId = String(req.body.telegram_chat_id || '').trim();
      // WhatsApp number lives in the Live Chat & WhatsApp card
      // now; a legacy channels post carrying it still saves +
      // syncs, and a channels save without it never wipes it.
      if (cfg.controlSource === 'chat' && req.body.whatsapp_number !== undefined) patch.whatsappNumber = String(req.body.whatsapp_number || '').trim();
      if (req.body.messenger_page_id !== undefined) patch.messengerPageId = String(req.body.messenger_page_id || '').trim();
      if (req.body.instagram_username !== undefined) patch.instagramUsername = String(req.body.instagram_username || '').trim();
      if (req.body.sms_number !== undefined) patch.smsNumber = String(req.body.sms_number || '').trim();
      if (req.body.line_id !== undefined) patch.lineId = String(req.body.line_id || '').trim();
      if (!patch.telegramWebhookSecret) {
        patch.telegramWebhookSecret = crypto.randomBytes(16).toString('hex');
      }
      const savedChannelsCfg = await updateConfig(patch);
      if (req.body.whatsapp_number !== undefined) postShopSettingsWebhook(savedChannelsCfg);
      if (req.body.action === 'test') {
        const ok = await telegramNotify('Goince live chat: Telegram connected ✅');
        return res.redirect('/admin/settings?saved=1&telegramTest=' + (ok ? 'ok' : 'fail') + '#channels');
      }
      return res.redirect('/admin/settings?saved=1#channels');
    } catch (err) {
      console.error('Chat service: channels error:', err);
      return res.redirect('/admin/settings#channels');
    }
  });
  // Telegram incoming webhook: messages become tickets.
  app.post('/api/telegram/webhook/:secret', async (req, res) => {
    try {
      const cfg = await getConfig();
      if (!cfg.telegramWebhookSecret || req.params.secret !== cfg.telegramWebhookSecret) {
        return res.status(403).json({ ok: false });
      }
      const msg = req.body && req.body.message;
      const text = msg && String(msg.text || '').trim();
      if (text) {
        const from = msg.from || {};
        await db.query(
          'INSERT INTO chat_tickets (conversation_id, subject, customer_name, priority, status, source, created_by_name) VALUES (NULL, ?, ?, ?, ?, ?, ?)',
          [text.slice(0, 255),
            [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Telegram user',
            'normal', 'open', 'telegram', 'Telegram']);
      }
      return res.json({ ok: true });
    } catch (err) { return res.json({ ok: true }); }
  });
  // Email-to-ticket: shop mailer / forwarder posts here with the
  // service secret; creates a ticket.
  app.post('/api/email-to-ticket', async (req, res) => {
    try {
      if (!serviceSecretOk(req.headers['x-chat-service-secret'])) {
        return res.status(401).json({ ok: false, error: 'Unauthorized' });
      }
      const subject = String(req.body.subject || 'Email enquiry').trim().slice(0, 255);
      const [result] = await db.query(
        'INSERT INTO chat_tickets (conversation_id, subject, customer_name, customer_email, priority, status, source, created_by_name) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)',
        [subject, String(req.body.name || '').trim().slice(0, 120) || null,
          chatConfig.cleanEmail(req.body.email), 'normal', 'open', 'email', 'Email']);
      return res.json({ ok: true, ticketId: result.insertId });
    } catch (err) {
      console.error('Chat service: email-to-ticket error:', err);
      return res.status(500).json({ ok: false });
    }
  });

  // Integrations: webhooks + API keys.
  app.post('/admin/settings/webhooks', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const url = String(req.body.url || '').trim().slice(0, 500);
      if (/^https?:\/\//.test(url) && (await listWebhooks()).length < 10) {
        const events = ['chat_started', 'chat_ended', 'ticket_created', 'transcript']
          .filter((e) => req.body['event_' + e] === '1');
        await db.query(
          'INSERT INTO chat_webhooks (url, secret, events, enabled) VALUES (?, ?, ?, 1)',
          [url, String(req.body.secret || '').trim().slice(0, 128) || null,
            (events.length ? events : ['chat_started']).join(',')]);
      }
      return res.redirect('/admin/settings?saved=1#integrations');
    } catch (err) { return res.redirect('/admin/settings#integrations'); }
  });
  app.post('/admin/settings/webhooks/:id/delete', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    await db.query('DELETE FROM chat_webhooks WHERE id = ?', [parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin/settings?saved=1#integrations');
  });
  app.post('/admin/settings/api-keys', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const name = String(req.body.name || 'API key').trim().slice(0, 120);
      const key = 'glc_' + crypto.randomBytes(24).toString('hex');
      await db.query(
        'INSERT INTO chat_api_keys (name, key_hash, prefix) VALUES (?, ?, ?)',
        [name, crypto.createHash('sha256').update(key).digest('hex'), key.slice(0, 12)]);
      req.session.apiKeyFlash = key;
      return res.redirect('/admin/settings?saved=1#integrations');
    } catch (err) { return res.redirect('/admin/settings#integrations'); }
  });
  app.post('/admin/settings/api-keys/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    await db.query('DELETE FROM chat_api_keys WHERE id = ?', [parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin/settings?saved=1#integrations');
  });
  // Chat API (API-key auth): list conversations, create ticket.
  async function requireApiKey(req, res, next) {
    try {
      const key = String(req.headers['x-api-key'] || '');
      if (!key) return res.status(401).json({ ok: false, error: 'API key required' });
      const hash = crypto.createHash('sha256').update(key).digest('hex');
      const [rows] = await db.query(
        'SELECT id FROM chat_api_keys WHERE key_hash = ? LIMIT 1', [hash]);
      if (!rows.length) return res.status(401).json({ ok: false, error: 'Invalid API key' });
      db.query('UPDATE chat_api_keys SET last_used_at = NOW() WHERE id = ?', [rows[0].id]).catch(() => {});
      return next();
    } catch (err) { return res.status(500).json({ ok: false }); }
  }
  app.get('/api/v1/conversations', requireApiKey, async (req, res) => {
    const convs = await listConversations({ status: 'all' }).catch(() => []);
    return res.json({
      ok: true,
      conversations: convs.slice(0, 100).map((c) => ({
        id: c.id, name: c.customer_name, phone: c.customer_phone,
        email: c.customer_email, status: c.status, tags: c.tags,
        createdAt: c.created_at, lastMessageAt: c.last_message_at,
      })),
    });
  });
  app.post('/api/v1/tickets', requireApiKey, async (req, res) => {
    try {
      const [result] = await db.query(
        'INSERT INTO chat_tickets (conversation_id, subject, customer_name, customer_email, priority, status, source, created_by_name) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?)',
        [String(req.body.subject || 'API ticket').slice(0, 255),
          String(req.body.name || '').slice(0, 120) || null,
          chatConfig.cleanEmail(req.body.email),
          tawk.cleanTicketPriority(req.body.priority), 'open', 'api', 'API']);
      return res.json({ ok: true, ticketId: result.insertId });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });

  // Widget profiles (named configs + embed snippet).
  app.post('/admin/settings/widget-profiles', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const name = String(req.body.name || '').trim().slice(0, 120);
      if (name) {
        await db.query(
          'INSERT INTO chat_widget_profiles (name, theme, color, position, language, greeting) VALUES (?, ?, ?, ?, ?, ?)',
          [name, tawk.cleanWidgetTheme(req.body.theme),
            tawk.cleanHexColor(req.body.color, '#7c3aed'),
            tawk.cleanWidgetPosition(req.body.position),
            req.body.language === 'bn' ? 'bn' : 'en',
            String(req.body.greeting || '').trim().slice(0, 500) || null]);
      }
      return res.redirect('/admin/settings?saved=1#widget-profiles');
    } catch (err) { return res.redirect('/admin/settings#widget-profiles'); }
  });
  app.post('/admin/settings/widget-profiles/:id/delete', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    await db.query('DELETE FROM chat_widget_profiles WHERE id = ?', [parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin/settings?saved=1#widget-profiles');
  });
  app.get('/api/widget-profile/:id', async (req, res) => {
    try {
      const [rows] = await db.query(
        'SELECT id, name, theme, color, position, language, greeting FROM chat_widget_profiles WHERE id = ?',
        [parseInt(req.params.id, 10) || 0]);
      if (!rows.length) return res.status(404).json({ ok: false });
      const p = rows[0];
      return res.json({
        ok: true,
        profile: {
          id: Number(p.id), name: p.name, theme: p.theme,
          themeColor: tawk.widgetThemeColor(p.theme, p.color),
          position: p.position, language: p.language, greeting: p.greeting,
        },
      });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });

  // Calendar / appointment booking.
  app.get('/api/booking/options', async (req, res) => {
    const cfg = await getConfig();
    return res.json({
      enabled: !!cfg.bookingEnabled, days: cfg.bookingDays || [], times: cfg.bookingTimes || [],
    });
  });
  app.post('/api/booking', async (req, res) => {
    try {
      const cfg = await getConfig();
      if (!cfg.bookingEnabled) return res.status(403).json({ ok: false, error: 'Booking is turned off.' });
      const date = String(req.body.date || '');
      const time = String(req.body.time || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(cfg.bookingTimes || []).includes(time)) {
        return res.status(400).json({ ok: false, error: 'Please choose a valid date and time.' });
      }
      const dayKey = chatConfig.DAYS[new Date(date + 'T12:00:00Z').getUTCDay()];
      if (!(cfg.bookingDays || []).includes(dayKey)) {
        return res.status(400).json({ ok: false, error: 'That day is not available for booking.' });
      }
      // No bookings in the past (Dhaka date), and a booking without
      // a reachable name + mobile number is useless to the shop.
      const todayDhaka = new Date(Date.now() + 6 * 60 * 60 * 1000)
        .toISOString().slice(0, 10);
      if (date < todayDhaka) {
        return res.status(400).json({ ok: false, error: 'Please choose a date from today onwards.' });
      }
      const bookName = String(req.body.name || '').trim().slice(0, 120);
      const bookPhone = chatConfig.normalizeBdPhone(req.body.phone);
      if (!bookName || !bookPhone) {
        return res.status(400).json({ ok: false, error: 'Please give your name and a valid mobile number (01...).' });
      }
      const bookIp = chatConfig.hashIp(req.ip);
      if (!actionAllowed('booking-ip', bookIp, 5)) {
        return res.status(429).json({ ok: false, error: 'Too many bookings from this connection. Please try again later.' });
      }
      actionCommit('booking-ip', bookIp, 60 * 60 * 1000);
      const [result] = await db.query(
        'INSERT INTO chat_bookings (name, phone, email, booking_date, booking_time, note, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [bookName, bookPhone,
          chatConfig.cleanEmail(req.body.email), date, time,
          String(req.body.note || '').trim().slice(0, 500) || null, 'pending']);
      telegramNotify('New booking: ' + date + ' ' + time + ' — '
        + (String(req.body.name || 'Guest'))).catch(() => {});
      return res.json({ ok: true, bookingId: result.insertId });
    } catch (err) {
      console.error('Chat service: booking error:', err);
      return res.status(500).json({ ok: false, error: 'Could not book. Please try again.' });
    }
  });
  app.get('/admin/bookings', requireAdminUi, async (req, res) => {
    try {
      const [rows] = await db.query(
        'SELECT id, name, phone, email, booking_date, booking_time, note, status, created_at FROM chat_bookings ORDER BY booking_date ASC, booking_time ASC LIMIT 500')
        .catch(() => [[]]);
      const identity = currentIdentity(req);
      return res.render('bookings', { bookings: rows || [], ...adminLocals(req, identity) });
    } catch (err) { return res.status(500).send('Could not load bookings.'); }
  });
  app.post('/admin/bookings/:id', requireAdminUi, requireCsrf, async (req, res) => {
    const status = ['pending', 'confirmed', 'cancelled', 'done'].includes(req.body.status)
      ? req.body.status : 'pending';
    await db.query('UPDATE chat_bookings SET status = ? WHERE id = ?',
      [status, parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin/bookings');
  });

  // Organizations + segments.
  app.post('/admin/organizations', requireAdminUi, requireCsrf, async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 160);
    if (name) {
      await db.query('INSERT INTO chat_organizations (name, domain) VALUES (?, ?)',
        [name, String(req.body.domain || '').trim().slice(0, 190) || null]).catch(() => {});
    }
    return res.redirect('/admin/contacts');
  });
  app.post('/admin/contacts/:key/organization', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const key = tawk.cleanContactKey(decodeURIComponent(req.params.key));
      if (!key) return res.redirect('/admin/contacts');
      const org = String(req.body.organization || '').trim().slice(0, 160);
      await db.query(
        'INSERT INTO chat_contacts (contact_key, organization) VALUES (?, ?) '
        + 'ON DUPLICATE KEY UPDATE organization = VALUES(organization)',
        [key, org || null]);
      return res.redirect('/admin/contacts/' + encodeURIComponent(key) + '?saved=1');
    } catch (err) { return res.redirect('/admin/contacts'); }
  });
  app.post('/admin/segments', requireAdminUi, requireCsrf, async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 120);
    if (name) {
      await db.query(
        'INSERT INTO chat_segments (name, tag, country, last_chat_days) VALUES (?, ?, ?, ?)',
        [name, String(req.body.tag || '').trim().slice(0, 60) || null,
          String(req.body.country || '').trim().slice(0, 80) || null,
          parseInt(req.body.last_chat_days, 10) || null]).catch(() => {});
    }
    return res.redirect('/admin/contacts');
  });
  app.post('/admin/segments/:id/delete', requireAdminUi, requireCsrf, async (req, res) => {
    await db.query('DELETE FROM chat_segments WHERE id = ?', [parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin/contacts');
  });

  // Agent public profile page.
  app.get('/agents/:id', async (req, res) => {
    try {
      const agents = await chatAgents.listAgents(db).catch(() => []);
      const agent = agents.find((a) => a.id === parseInt(req.params.id, 10) && a.isActive);
      if (!agent) return res.status(404).send('Agent not found.');
      const cfg = await getConfig();
      const presence = await presenceState();
      return res.render('agent-profile', {
        agent, brand: chatBranding.brandingPayload(cfg),
        shopName: cfg.shopName, online: presence.online,
      });
    } catch (err) { return res.status(500).send('Profile unavailable.'); }
  });

  // ---------- tawk.to parity PR 5 ----------
  // Bulk actions + trash/spam.
    app.post('/admin/conversations/:id/trash', requireAdminUi, requireCsrf, async (req, res) => {
    await db.query('UPDATE chat_conversations SET deleted_at = NOW() WHERE id = ?',
      [parseInt(req.params.id, 10) || 0]).catch(() => {});
    // Back to the default Chats inbox (fix/chat-activestate):
    // landing on ?view=trash/spam trapped the owner on a view he
    // never picked — empty whenever the chat was closed, since
    // the status filter still defaults to Active — while the
    // Active count showed chats waiting. Trash/Spam stay one
    // explicit tab click away.
    return res.redirect('/admin');
  });
  app.post('/admin/conversations/:id/spam', requireAdminUi, requireCsrf, async (req, res) => {
    await db.query('UPDATE chat_conversations SET spam = ? WHERE id = ?',
      [req.body.spam === '0' ? 0 : 1, parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin');
  });

  // Exports: chats/tickets JSON, contacts CSV.
  app.get('/admin/export/chats.json', requireAdminUi, requireSettingsUi, async (req, res) => {
    const convs = await listConversations({ status: 'all' }).catch(() => []);
    const out = [];
    for (const c of convs.slice(0, 200)) {
      out.push({
        id: c.id, name: c.customer_name, phone: c.customer_phone, email: c.customer_email,
        status: c.status, tags: c.tags, createdAt: c.created_at,
        messages: (await getMessages(c.id)).filter((m) => !isInternalMessage(m))
          .map((m) => ({ sender: m.sender, name: m.sender_name, message: m.message, at: m.created_at })),
      });
    }
    res.setHeader('Content-Disposition', 'attachment; filename="chats.json"');
    return res.json({ chats: out });
  });
  app.get('/admin/export/tickets.json', requireAdminUi, requireSettingsUi, async (req, res) => {
    let tickets = [];
    try {
      const [rows] = await db.query('SELECT * FROM chat_tickets ORDER BY id DESC LIMIT 1000');
      tickets = rows || [];
    } catch (e) { tickets = []; }
    res.setHeader('Content-Disposition', 'attachment; filename="tickets.json"');
    return res.json({ tickets });
  });
  app.get('/admin/export/contacts.csv', requireAdminUi, requireSettingsUi, async (req, res) => {
    const contacts = await listContacts().catch(() => []);
    const csv = tawk.toCsv(
      ['name', 'phone', 'email', 'organization', 'chats', 'tags', 'notes', 'last_chat'],
      contacts.map((c) => [c.name, c.phone || '', c.email || '', c.organization || '',
        c.chats, (c.tags || []).join(' '), c.notes || '',
        c.lastChatAt ? new Date(c.lastChatAt).toISOString() : '']));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="contacts.csv"');
    return res.send(csv);
  });

  // Merge duplicate contacts: notes/tags/attributes/organization
  // move to the target; source is marked merged.
  app.post('/admin/contacts/:key/merge', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const source = tawk.cleanContactKey(decodeURIComponent(req.params.key));
      const target = tawk.cleanContactKey(req.body.target_key || '');
      if (!source || !target || source === target) return res.redirect('/admin/contacts');
      const contacts = await listContacts();
      const src = contacts.find((c) => c.key === source);
      const dst = contacts.find((c) => c.key === target);
      if (!src || !dst) return res.redirect('/admin/contacts');
      const notes = [dst.notes, src.notes].filter(Boolean).join('\n');
      const tags = [...new Set([...(dst.tags || []), ...(src.tags || [])])].slice(0, 10);
      await db.query(
        'INSERT INTO chat_contacts (contact_key, notes, tags, organization) VALUES (?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE notes = VALUES(notes), tags = VALUES(tags), '
        + 'organization = COALESCE(VALUES(organization), organization)',
        [target, notes || null, tags.join(', ') || null, dst.organization || src.organization || null])
        .catch(async () => {
          await db.query(
            'INSERT INTO chat_contacts (contact_key, notes, tags) VALUES (?, ?, ?) '
            + 'ON DUPLICATE KEY UPDATE notes = VALUES(notes), tags = VALUES(tags)',
            [target, notes || null, tags.join(', ') || null]);
        });
      await db.query(
        'UPDATE chat_contact_attributes SET contact_key = ? WHERE contact_key = ?',
        [target, source]).catch(() => {});
      await db.query(
        'INSERT INTO chat_contacts (contact_key, merged_into) VALUES (?, ?) '
        + 'ON DUPLICATE KEY UPDATE merged_into = VALUES(merged_into)',
        [source, target]).catch(() => {});
      return res.redirect('/admin/contacts/' + encodeURIComponent(target) + '?saved=1');
    } catch (err) {
      console.error('Chat service: merge error:', err);
      return res.redirect('/admin/contacts');
    }
  });

  // Agent aliases + job title.
  async function listAliases(agentKey) {
    try {
      const [rows] = await db.query(
        'SELECT id, agent_key, name, photo_name, job_title FROM chat_agent_aliases WHERE agent_key = ? ORDER BY id ASC',
        [agentKey || '']);
      return rows || [];
    } catch (e) { return []; }
  }
  app.post('/admin/profile/aliases', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const name = String(req.body.name || '').trim().slice(0, 120);
      if (name) {
        await db.query(
          'INSERT INTO chat_agent_aliases (agent_key, name, job_title) VALUES (?, ?, ?)',
          [identity.key, name, String(req.body.job_title || '').trim().slice(0, 120) || null]);
      }
      if (req.body.job_title !== undefined && identity.agentId) {
        await db.query('UPDATE chat_admin_users SET job_title = ? WHERE id = ?',
          [String(req.body.job_title || '').trim().slice(0, 120) || null, identity.agentId]).catch(() => {});
      }
      return res.redirect('/admin/profile?saved=1');
    } catch (err) { return res.redirect('/admin/profile'); }
  });
  app.post('/admin/profile/aliases/:id/delete', requireAdminUi, requireCsrf, async (req, res) => {
    await db.query('DELETE FROM chat_agent_aliases WHERE id = ? AND agent_key = ?',
      [parseInt(req.params.id, 10) || 0, currentIdentity(req).key]).catch(() => {});
    return res.redirect('/admin/profile?saved=1');
  });
  app.post('/admin/conversations/:id/alias', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const conversation = await getConversationById(req.params.id).catch(() => null);
      if (!conversation
        || !requireJoinedOrOwner(conversation, identity).ok) {
        return res.redirect('/admin/conversations/' + req.params.id
          + '?error=' + encodeURIComponent('Join this chat first to change its alias.'));
      }
      const aliases = await listAliases(identity.key);
      const alias = aliases.find((a) => a.id === parseInt(req.body.alias_id, 10));
      await db.query('UPDATE chat_conversations SET joined_alias_name = ? WHERE id = ?',
        [alias ? alias.name : null, parseInt(req.params.id, 10) || 0]).catch(() => {});
      return res.redirect('/admin/conversations/' + req.params.id);
    } catch (err) { return res.redirect('/admin/conversations/' + req.params.id); }
  });

  // Per-agent notification preferences.
  const NOTIFICATION_EVENTS = ['new_chat', 'new_message', 'assigned', 'agent_message', 'new_visitor'];
  async function notificationPrefs(agentKey) {
    const out = {};
    for (const event of NOTIFICATION_EVENTS) {
      out[event] = { sound: true, preview: true, volume: 80, repeat: 1, desktop: false, email: false };
    }
    try {
      const [rows] = await db.query(
        'SELECT event, sound, preview, volume, repeat_count, desktop, email FROM chat_notification_prefs WHERE agent_key = ?',
        [agentKey || '']);
      for (const r of rows || []) {
        if (out[r.event]) {
          out[r.event] = {
            sound: !!Number(r.sound), preview: !!Number(r.preview),
            volume: Number(r.volume) || 80, repeat: Number(r.repeat_count) || 1,
            desktop: !!Number(r.desktop), email: !!Number(r.email),
          };
        }
      }
    } catch (e) { /* defaults */ }
    return out;
  }
  app.post('/admin/profile/notifications', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      for (const event of NOTIFICATION_EVENTS) {
        await db.query(
          'INSERT INTO chat_notification_prefs (agent_key, event, sound, preview, volume, repeat_count, desktop, email) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE sound = VALUES(sound), '
          + 'preview = VALUES(preview), volume = VALUES(volume), repeat_count = VALUES(repeat_count), '
          + 'desktop = VALUES(desktop), email = VALUES(email)',
          [identity.key, event,
            req.body[event + '_sound'] === '1' ? 1 : 0,
            req.body[event + '_preview'] === '1' ? 1 : 0,
            Math.min(100, Math.max(0, parseInt(req.body[event + '_volume'], 10) || 80)),
            Math.min(10, Math.max(1, parseInt(req.body[event + '_repeat'], 10) || 1)),
            req.body[event + '_desktop'] === '1' ? 1 : 0,
            req.body[event + '_email'] === '1' ? 1 : 0]).catch(() => {});
      }
      return res.redirect('/admin/profile?saved=1');
    } catch (err) { return res.redirect('/admin/profile'); }
  });

  // Weekly roundup email (sent via shop mailer when configured).
  async function maybeWeeklyRoundup() {
    try {
      const cfg = await getConfig();
      if (!cfg.weeklyRoundupEnabled || !cfg.emailConfigured) return;
      const to = cfg.roundupEmail || cfg.alertEmail;
      if (!to) return;
      if (Date.now() - (Number(cfg.lastRoundupAt) || 0) < 7 * 86400000) return;
      const convs = await listConversations({ status: 'all' }).catch(() => []);
      const weekAgo = Date.now() - 7 * 86400000;
      const recent = convs.filter((c) => new Date(c.created_at).getTime() >= weekAgo);
      postShopEmailWebhook({
        type: 'weekly-roundup', to, shopName: cfg.shopName,
        chats: recent.length,
        open: recent.filter((c) => !isClosedConversation(c)).length,
        rated: recent.filter((c) => c.csat_rating).length,
      });
      await updateConfig({ lastRoundupAt: Date.now() });
    } catch (e) { /* best effort */ }
  }

  // ---------- tawk.to parity PR 6 ----------
  // Widget JS API server side: tags, events, secure-mode verify.
  app.post('/api/conversations/:identifier/tags', async (req, res) => {
    try {
      if (!actionAllowed('widget-tags', String(req.params.identifier || ''), 20)) {
        return res.status(429).json({ ok: false, error: 'Too many updates. Please wait a minute.' });
      }
      actionCommit('widget-tags', String(req.params.identifier || ''), 60 * 1000);
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      const add = chatConfig.cleanTags(Array.isArray(req.body && req.body.add)
        ? req.body.add.join(', ') : '');
      const remove = new Set(chatConfig.cleanTags(Array.isArray(req.body && req.body.remove)
        ? req.body.remove.join(', ') : '').map((t) => t.toLowerCase()));
      const merged = chatConfig.cleanTags([
        ...chatConfig.cleanTags(conversation.tags || '')
          .filter((t) => !remove.has(t.toLowerCase())), ...add,
      ].join(', ')).slice(0, 10);
      await db.query('UPDATE chat_conversations SET tags = ? WHERE id = ?',
        [merged.join(', '), conversation.id]).catch(() => {});
      return res.json({ ok: true, tags: merged });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Tags could not be saved.' });
    }
  });
  app.post('/api/conversations/:identifier/event', async (req, res) => {
    try {
      // Widget events land as internal notes; without a limit a
      // visitor could flood the thread with thousands of notes.
      if (!actionAllowed('widget-event', String(req.params.identifier || ''), 30)) {
        return res.status(429).json({ ok: false, error: 'Too many events. Please wait a minute.' });
      }
      actionCommit('widget-event', String(req.params.identifier || ''), 60 * 1000);
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      const name = String((req.body && req.body.name) || '').trim().slice(0, 80);
      if (!name) return res.status(400).json({ ok: false, error: 'Event name is required.' });
      await insertChatMessage(conversation.id, 'note',
        'Widget event: ' + name, { name: 'Widget API' }, null).catch(() => {});
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Event could not be saved.' });
    }
  });
  app.post('/api/widget/verify', async (req, res) => {
    try {
      const cfg = await getConfig();
      if (!cfg.widgetApiSecret) {
        return res.json({ ok: true, secureMode: false, verified: false });
      }
      const identifier = String((req.body && req.body.identifier) || '');
      const hash = String((req.body && req.body.hash) || '');
      const expected = crypto.createHmac('sha256', cfg.widgetApiSecret)
        .update(identifier).digest('hex');
      const verified = hash.length === expected.length
        && crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(expected));
      return res.json({ ok: true, secureMode: true, verified });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Verification failed.' });
    }
  });

  // Custom tabs (thread right panel).
  async function listCustomTabs(onlyEnabled) {
    try {
      const [rows] = await db.query(
        'SELECT id, name, kind, url, body, enabled, sort_order FROM chat_custom_tabs ORDER BY sort_order ASC, id ASC');
      return (rows || []).filter((t) => !onlyEnabled || Number(t.enabled));
    } catch (e) { return []; }
  }
  app.post('/admin/settings/tabs', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const tabs = await listCustomTabs(false);
      if (tabs.length >= 10) return res.redirect('/admin/settings#tabs');
      const kind = ['url', 'text', 'menu', 'chat', 'kb', 'shortcuts', 'history'].includes(req.body.kind)
        ? req.body.kind : 'text';
      await db.query(
        'INSERT INTO chat_custom_tabs (name, kind, url, body, enabled, sort_order) VALUES (?, ?, ?, ?, 1, ?)',
        [String(req.body.name || 'Tab').trim().slice(0, 80) || 'Tab', kind,
          String(req.body.url || '').trim().slice(0, 500) || null,
          String(req.body.body || '').slice(0, 5000) || null, tabs.length]).catch(() => {});
      return res.redirect('/admin/settings?saved=1#tabs');
    } catch (err) { return res.redirect('/admin/settings#tabs'); }
  });
  app.post('/admin/settings/tabs/:id/toggle', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    const tabs = await listCustomTabs(false);
    const tab = tabs.find((t) => t.id === parseInt(req.params.id, 10));
    if (tab) {
      await db.query('UPDATE chat_custom_tabs SET enabled = ? WHERE id = ?',
        [Number(tab.enabled) ? 0 : 1, tab.id]).catch(() => {});
    }
    return res.redirect('/admin/settings?saved=1#tabs');
  });
  app.post('/admin/settings/tabs/:id/delete', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    await db.query('DELETE FROM chat_custom_tabs WHERE id = ?',
      [parseInt(req.params.id, 10) || 0]).catch(() => {});
    return res.redirect('/admin/settings?saved=1#tabs');
  });

  // Agent group chats.
  async function agentGroupsFor(identity) {
    try {
      const [groups] = await db.query(
        'SELECT id, name, created_by, created_at FROM chat_agent_groups ORDER BY id DESC');
      const [members] = await db.query(
        'SELECT group_id, agent_key, agent_name, last_read_id FROM chat_agent_group_members');
      const [messages] = await db.query(
        'SELECT id, group_id, sender_key, sender_name, message, created_at FROM chat_agent_group_messages ORDER BY id DESC LIMIT 500');
      return (groups || [])
        .filter((g) => (members || []).some((m) => m.group_id === g.id && m.agent_key === identity.key))
        .map((g) => {
          const mine = (members || []).find((m) => m.group_id === g.id && m.agent_key === identity.key);
          const msgs = (messages || []).filter((m) => m.group_id === g.id);
          return {
            ...g,
            members: (members || []).filter((m) => m.group_id === g.id),
            unread: msgs.filter((m) => m.id > Number(mine.last_read_id || 0)
              && m.sender_key !== identity.key).length,
            lastMessage: msgs[0] || null,
          };
        });
    } catch (e) { return []; }
  }
  app.get('/admin/agent-groups', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const presence = await presenceState();
      const groups = await agentGroupsFor(identity);
      const groupId = parseInt(req.query.group, 10) || (groups[0] && groups[0].id) || null;
      let messages = [];
      if (groupId && groups.some((g) => g.id === groupId)) {
        const [rows] = await db.query(
          'SELECT id, group_id, sender_key, sender_name, message, created_at FROM chat_agent_group_messages WHERE group_id = ? ORDER BY id ASC LIMIT 200',
          [groupId]).catch(() => [[]]);
        messages = rows || [];
        const lastId = messages.length ? messages[messages.length - 1].id : 0;
        if (lastId) {
          await db.query(
            'UPDATE chat_agent_group_members SET last_read_id = ? WHERE group_id = ? AND agent_key = ?',
            [lastId, groupId, identity.key]).catch(() => {});
        }
      }
      const agents = await chatAgents.listAgents(db).catch(() => []);
      res.render('agent-groups', {
        groups, groupId, messages, agents,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: agent groups error:', err);
      res.status(500).send('Could not load group chats.');
    }
  });
  app.post('/admin/agent-groups', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const name = String(req.body.name || '').trim().slice(0, 120) || 'Agent group';
      const [result] = await db.query(
        'INSERT INTO chat_agent_groups (name, created_by) VALUES (?, ?)', [name, identity.key]);
      const groupId = result.insertId;
      await db.query(
        'INSERT INTO chat_agent_group_members (group_id, agent_key, agent_name) VALUES (?, ?, ?)',
        [groupId, identity.key, identity.name || null]).catch(() => {});
      const memberIds = (Array.isArray(req.body.members) ? req.body.members : [req.body.members])
        .map((x) => parseInt(x, 10)).filter(Boolean);
      const agents = await chatAgents.listAgents(db).catch(() => []);
      for (const id of memberIds) {
        const agent = agents.find((a) => a.id === id);
        if (!agent) continue;
        await db.query(
          'INSERT INTO chat_agent_group_members (group_id, agent_key, agent_name) VALUES (?, ?, ?)',
          [groupId, chatAgents.agentKeyFor(agent), agent.name || null]).catch(() => {});
      }
      return res.redirect('/admin/agent-groups?group=' + groupId);
    } catch (err) { return res.redirect('/admin/agent-groups'); }
  });
  app.post('/admin/agent-groups/:id/message', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const groups = await agentGroupsFor(identity);
      const groupId = parseInt(req.params.id, 10) || 0;
      if (!groups.some((g) => g.id === groupId)) return res.status(404).send('Group not found');
      const text = String(req.body.message || '').trim().slice(0, 2000);
      if (text) {
        await db.query(
          'INSERT INTO chat_agent_group_messages (group_id, sender_key, sender_name, message) VALUES (?, ?, ?, ?)',
          [groupId, identity.key, identity.name || null, text]);
      }
      return res.redirect('/admin/agent-groups?group=' + groupId);
    } catch (err) { return res.redirect('/admin/agent-groups'); }
  });

  // Privacy: delete contact + export visitor data.
  app.get('/admin/contacts/:key/export.json', requireAdminUi, async (req, res) => {
    try {
      const key = tawk.cleanContactKey(decodeURIComponent(req.params.key));
      const contacts = await listContacts();
      const contact = contacts.find((c) => c.key === key);
      if (!contact) return res.status(404).json({ ok: false, error: 'Contact not found' });
      const chats = [];
      for (const cid of contact.conversationIds || []) {
        const c = await getConversationById(cid).catch(() => null);
        if (!c) continue;
        chats.push({
          id: c.id, status: c.status, createdAt: c.created_at,
          messages: (await getMessages(c.id)).filter((m) => !isInternalMessage(m))
            .map((m) => ({ sender: m.sender, message: m.message, at: m.created_at })),
        });
      }
      res.setHeader('Content-Disposition', 'attachment; filename="visitor-data.json"');
      return res.json({
        contact: {
          key: contact.key, name: contact.name, phone: contact.phone,
          email: contact.email, organization: contact.organization,
          tags: contact.tags, notes: contact.notes, attributes: contact.attributes || {},
        },
        chats,
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Export failed.' });
    }
  });
  app.post('/admin/contacts/:key/delete', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const key = tawk.cleanContactKey(decodeURIComponent(req.params.key));
      if (!key) return res.redirect('/admin/contacts');
      await db.query('DELETE FROM chat_contacts WHERE contact_key = ?', [key]).catch(() => {});
      await db.query('DELETE FROM chat_contact_attributes WHERE contact_key = ?', [key]).catch(() => {});
      const contacts = await listContacts();
      const contact = contacts.find((c) => c.key === key);
      for (const cid of (contact && contact.conversationIds) || []) {
        const c = { id: cid };
        await db.query(
          "UPDATE chat_conversations SET customer_name = 'Deleted visitor', customer_phone = NULL, customer_email = NULL, deleted_at = NOW() WHERE id = ?",
          [c.id]).catch(() => {});
      }
      return res.redirect('/admin/contacts?saved=1');
    } catch (err) { return res.redirect('/admin/contacts'); }
  });

  // Mail notifications helper (shop mailer webhook).
  async function mailNotify(kind, payload) {
    try {
      const cfg = await getConfig();
      if (!cfg.emailConfigured) return;
      const to = {
        transcript: cfg.mailNotifyTranscript, ticket: cfg.mailNotifyTicket,
        offline: cfg.mailNotifyOffline, missed: cfg.mailNotifyMissed,
      }[kind];
      if (!to) return;
      postShopEmailWebhook({ type: 'mail-notification-' + kind, to, shopName: cfg.shopName, ...(payload || {}) });
    } catch (e) { /* best effort */ }
  }

  // Multi-chat window view: up to 4 conversations side by side.
  app.get('/admin/multi', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const presence = await presenceState();
      const ids = String(req.query.ids || '').split(',')
        .map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 4);
      let conversations = [];
      if (ids.length) {
        for (const id of ids) {
          const conv = await getConversationById(id).catch(() => null);
          if (conv) conversations.push({ ...conv, messages: await getMessages(id) });
        }
      } else {
        const open = await listConversations({ status: 'open' }).catch(() => []);
        for (const conv of open.slice(0, 4)) {
          conversations.push({ ...conv, messages: await getMessages(conv.id) });
        }
      }
      res.render('multi-chat', {
        conversations,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: multi-chat error:', err);
      res.status(500).send('Could not load multi-chat view.');
    }
  });

  // ---------- tawk.to parity PR 8 ----------
  // Dashboard Overview home.
  app.get('/admin/dashboard', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const presence = await presenceState();
      const days = req.query.days === '30' ? 30 : 7;
      const all = await listConversations({ status: 'all' }).catch(() => []);
      let messages = [];
      try {
        [messages] = await db.query(
          `SELECT conversation_id, sender, created_at, sender_name FROM chat_messages
            WHERE sender IN ('customer', 'admin')
              AND created_at >= DATE_SUB(NOW(), INTERVAL 31 DAY)
            ORDER BY conversation_id ASC, created_at ASC, id ASC`);
      } catch (e) { messages = []; }
      const agents = await transferAgentList(identity, null).catch(() => []);
      const dash = improvements.buildDashboard({
        conversations: all.map((c) => ({ ...c, needs_human: needsHumanRow(c) })),
        messages, agents, days, now: new Date(),
      });
      let ticketsOpen = 0;
      try {
        const [rows] = await db.query('SELECT status FROM chat_tickets');
        ticketsOpen = (rows || []).filter((t) => !['solved', 'closed'].includes(t.status)).length;
      } catch (e) { ticketsOpen = 0; }
      res.render('dashboard', {
        dash, days, ticketsOpen,
        formatDuration: phase2.formatDuration,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: dashboard error:', err);
      res.status(500).send('Could not load dashboard.');
    }
  });

  // Global search: chats / tickets / contacts / articles.
  app.get('/admin/search', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const presence = await presenceState();
      const q = String(req.query.q || '').trim().slice(0, 120);
      let chats = []; let tickets = []; let contacts = []; let articles = [];
      if (q) {
        chats = (await listConversations({ status: 'all', q }).catch(() => [])).slice(0, 20);
        try {
          const [rows] = await db.query('SELECT * FROM chat_tickets ORDER BY id DESC LIMIT 500');
          tickets = (rows || []).filter((t) => JSON.stringify(t).toLowerCase()
            .includes(q.toLowerCase())).slice(0, 20);
        } catch (e) { tickets = []; }
        contacts = (await listContacts().catch(() => []))
          .filter((c) => tawk.contactMatches(c, q)).slice(0, 20);
        articles = (await listKbArticles(false).catch(() => []))
          .filter((a) => (a.title + ' ' + a.category + ' ' + a.body).toLowerCase()
            .includes(q.toLowerCase())).slice(0, 20);
      }
      res.render('global-search', {
        q, chats, tickets, contacts, articles,
        presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
        unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: global search error:', err);
      res.status(500).send('Search failed.');
    }
  });

  // Keyboard shortcuts page (working shortcuts in head partial).
  app.get('/admin/shortcuts-help', requireAdminUi, async (req, res) => {
    const identity = currentIdentity(req);
    const presence = await presenceState();
    res.render('shortcuts-help', {
      presenceOnline: presence.online, presenceOverride: presence.cfg.presenceOverride,
      unreadCount: 0, agentUnreadCount: await agentUnreadCount(identity),
      adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
      isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
    });
  });

  // Agent status Online/Away/Invisible + max concurrent chats.
  app.post('/admin/profile/status', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const status = ['online', 'away', 'invisible'].includes(req.body.agent_status)
        ? req.body.agent_status : 'online';
      if (identity.agentId) {
        await db.query('UPDATE chat_admin_users SET agent_status = ? WHERE id = ?',
          [status, identity.agentId]).catch(() => {});
        if (req.body.max_chats !== undefined) {
          await db.query('UPDATE chat_admin_users SET max_chats = ? WHERE id = ?',
            [Math.min(50, Math.max(0, parseInt(req.body.max_chats, 10) || 0)), identity.agentId])
            .catch(() => {});
        }
      }
      if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
        return res.json({ ok: true, status });
      }
      return res.redirect('/admin/profile?saved=1');
    } catch (err) { return res.redirect('/admin/profile'); }
  });

  // KB helpful rating.
  app.post('/help/:id/feedback', async (req, res) => {
    try {
      const articleId = parseInt(req.params.id, 10) || 0;
      const helpful = req.body.helpful === '0' ? 0 : 1;
      const voter = crypto.createHash('sha256').update(String(req.ip || '')).digest('hex').slice(0, 40);
      // One vote per visitor per article (repeat clicks used to
      // inflate the helpful counts without limit).
      const [prior] = await db.query(
        'SELECT id FROM chat_kb_feedback WHERE article_id = ? AND voter_key = ? LIMIT 1',
        [articleId, voter]).catch(() => [[]]);
      if (!prior.length) {
        await db.query(
          'INSERT INTO chat_kb_feedback (article_id, helpful, voter_key) VALUES (?, ?, ?)',
          [articleId, helpful, voter]).catch(() => {});
      }
      if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
        return res.json({ ok: true, helpful: !!helpful });
      }
      return res.redirect('/help/' + articleId + '?thanks=1');
    } catch (err) { return res.redirect('/help'); }
  });

  // Auto-assign: pick agent by mode (department-aware when on).
  let roundRobinCursor = 0;
  async function autoAssignConversation(conversation) {
    try {
      const cfg = await getConfig();
      if (!cfg.autoAssignMode || cfg.autoAssignMode === 'manual') return null;
      if (conversation.joined_by_name) return null;
      const agents = (await chatAgents.listAgents(db).catch(() => []))
        .map((a) => ({ row: a, pub: chatAgents.publicAgent(a) }))
        .filter(({ pub }) => pub.isActive);
      if (!agents.length) return null;
      const open = await listConversations({ status: 'open' }).catch(() => []);
      const load = new Map();
      for (const c of open) {
        if (c.joined_agent_key) load.set(c.joined_agent_key, (load.get(c.joined_agent_key) || 0) + 1);
      }
      let pool = agents.filter(({ row, pub }) => {
        if (row.agent_status === 'invisible' || row.agent_status === 'away') return false;
        const max = Number(row.max_chats || 0);
        return !max || (load.get(chatAgents.agentKeyFor(row)) || 0) < max;
      });
      if (cfg.departmentsEnabled && conversation.department_id) {
        try {
          const [rows] = await db.query(
            'SELECT agent_id FROM chat_department_agents WHERE department_id = ?',
            [conversation.department_id]);
          const ids = new Set((rows || []).map((r) => Number(r.agent_id)));
          const deptPool = pool.filter(({ pub }) => ids.has(pub.id));
          if (deptPool.length) pool = deptPool;
        } catch (e) { /* department table optional */ }
      }
      if (!pool.length) return null;
      let chosen;
      if (cfg.autoAssignMode === 'least_busy') {
        chosen = pool.sort((a, b) => (load.get(chatAgents.agentKeyFor(a.row)) || 0)
          - (load.get(chatAgents.agentKeyFor(b.row)) || 0))[0];
      } else {
        chosen = pool[roundRobinCursor % pool.length];
        roundRobinCursor += 1;
      }
      const key = chatAgents.agentKeyFor(chosen.row);
      await db.query(
        'UPDATE chat_conversations SET joined_by_name = ?, joined_agent_key = ?, joined_at = NOW() WHERE id = ?',
        [chosen.pub.name, key, conversation.id]).catch(() => {});
      return chosen.pub.name;
    } catch (e) { return null; }
  }

  // ---------- WebRTC voice/video calls (PR 9, fix/chat-call-audit) ----------
  // Browser-to-browser only (no PSTN). Signaling via polling on the
  // chat service; media is peer-to-peer with public STUN. Some
  // strict networks may need a TURN server (not included — see the
  // Settings note). Audit fixes baked into this section:
  //   - A ringing call expires to 'missed' after 45s (nobody
  //     answered). An ACCEPTED call never auto-expires by default
  //     (owner: always connected, feat/chat-call-always-connected):
  //     a side that disappears — browser killed, phone offline,
  //     app switched away for hours — rejoins the same call on
  //     return, the other side sees Reconnecting + elapsed time
  //     meanwhile, and either side can end it manually. The owner
  //     may cap the wait in Settings > Calls (1h/6h/24h); only
  //     then does silence past the cap end the call.
  //   - Starting while the OTHER side already rings is 'busy' (409),
  //     never a silent hand-back of their call that made both sides
  //     offer at once (glare). Same-side re-start is idempotent.
  //   - Offer/ICE are only relayed AFTER accept, so media can never
  //     flow (or a camera prompt appear) before the callee accepts.
  //   - Accept/reject only from the non-starter; answer only from
  //     the side that did not send the latest offer; 'missed' is
  //     server-only. Transitions are conditional UPDATEs, so two
  //     racing accepts/ends land exactly once.
  //   - Poll also returns the latest terminal call (lastCall) plus
  //     its signals, so reject/end/missed actually reaches the other
  //     side with a reason instead of the call just vanishing.
  //   - A customer call before any agent joined escalates like
  //     Human Support (amber + continuous ring + away email), and
  //     the agent who accepts it is joined to the chat by accepting.
  const CALL_TRANSITIONS = {
    ringing: ['accepted', 'rejected', 'ended', 'missed', 'cancelled'],
    accepted: ['ended'],
    rejected: [], ended: [], missed: [], cancelled: [],
  };
  const CALL_RING_TIMEOUT_MS = 45 * 1000;
  // No accepted-call idle expiry constant any more: the wait is
  // the owner setting callReconnectGraceMinutes (0 = Never
  // expire, the default — see lib/chat-calls.js). The old 600s
  // expiry killed calls whose phone browser was killed or
  // backgrounded past 9 minutes, exactly what the owner asked
  // to remove. Presence (Reconnecting display) is separate and
  // short: chatCalls.PEER_PRESENT_MS.
  // 'resume' MUST be here: without it the server refused every
  // auto-resume after navigation/refresh (400 Unknown call
  // signal) and the call died - the client sent it, the
  // accepted-only gate below already knew about it, but this
  // whitelist did not (fix/chat-call-mobile-clean).
  const CALL_SIGNAL_TYPES = ['offer', 'answer', 'ice', 'accept', 'reject', 'end', 'ping', 'ice-restart', 'event', 'resume'];
  async function latestCallFor(conversationId) {
    try {
      const [rows] = await db.query(
        'SELECT * FROM chat_calls WHERE conversation_id = ? ORDER BY id DESC LIMIT 1',
        [conversationId]);
      return (rows && rows[0]) || null;
    } catch (e) { return null; }
  }
  async function callSignalsSince(callId, sinceId, forSender) {
    try {
      const [rows] = await db.query(
        'SELECT id, sender, signal_type, payload FROM chat_call_signals WHERE call_id = ? AND id > ? AND signal_type <> \'ping\' ORDER BY id ASC LIMIT 100',
        [callId, sinceId || 0]);
      return (rows || [])
        .filter((r) => r.sender !== forSender && r.signal_type !== 'ping')
        .map((r) => {
          let payload = null;
          // One corrupt/truncated payload must not drop every other
          // signal in the batch (the old JSON.parse threw for all).
          try { payload = r.payload ? JSON.parse(r.payload) : null; } catch (e) { payload = null; }
          return { id: r.id, sender: r.sender, type: r.signal_type, payload };
        });
    } catch (e) { return []; }
  }
  async function transitionCall(call, nextStatus, conversationId) {
    const allowed = CALL_TRANSITIONS[call.status] || [];
    if (!allowed.includes(nextStatus)) {
      return { ok: false, status: 409, error: 'Call is already ' + call.status + '.' };
    }
    let duration = 0;
    let affected = 0;
    try {
      if (nextStatus === 'accepted') {
        const [result] = await db.query(
          "UPDATE chat_calls SET status = 'accepted', answered_at = NOW() WHERE id = ? AND status = 'ringing'",
          [call.id]);
        affected = Number(result.affectedRows || 0);
      } else {
        if (call.answered_at) {
          duration = Math.max(0, Math.round((Date.now() - new Date(call.answered_at).getTime()) / 1000));
        }
        const [result] = await db.query(
          'UPDATE chat_calls SET status = ?, ended_at = NOW(), duration_seconds = ? WHERE id = ? AND status = ?',
          [nextStatus, duration, call.id, call.status]);
        affected = Number(result.affectedRows || 0);
      }
    } catch (e) { affected = 0; }
    if (!affected) {
      // Lost a race (double accept, accept vs timeout, ...): the
      // other transition already landed, exactly once.
      return { ok: false, status: 409, error: 'Call already changed state.' };
    }
    if (nextStatus !== 'accepted') {
      const label = nextStatus === 'rejected' ? 'Call rejected'
        : nextStatus === 'missed' ? 'Missed call'
        : nextStatus === 'cancelled' ? 'Call cancelled'
        : 'Call ended' + (duration ? ' · ' + Math.floor(duration / 60) + 'm ' + (duration % 60) + 's' : '');
      await insertChatMessage(conversationId, 'note', '📞 ' + label,
        { name: 'Call' }, null).catch(() => {});
    }
    return { ok: true, status: nextStatus, durationSeconds: duration };
  }
  // Last signal/heartbeat time per side (answered_at is the
  // floor, so a just-accepted call reads as present both sides).
  async function callLastSeenBySender(call) {
    const answeredAt = call.answered_at
      ? new Date(call.answered_at).getTime() : 0;
    const lastBySender = { agent: answeredAt, customer: answeredAt };
    try {
      const [rows] = await db.query(
        'SELECT sender, MAX(created_at) AS last_at FROM chat_call_signals WHERE call_id = ? GROUP BY sender',
        [call.id]);
      (rows || []).forEach((r) => {
        if (r.last_at && lastBySender[r.sender] !== undefined) {
          lastBySender[r.sender] = new Date(r.last_at).getTime();
        }
      });
    } catch (e) { /* signals table shape unknown — answered_at stands */ }
    return lastBySender;
  }
  // Lazy expiry, checked wherever a call is read: no cron needed on
  // shared hosting, and the next poll/start always sees the truth.
  // Ringing still expires to 'missed'. Accepted expires ONLY when
  // the owner set a finite reconnect grace and a side has been
  // silent past it; with Never expire (default) an accepted call
  // stays accepted while either side is present — and even while
  // both are away, so whoever returns first (minutes or hours
  // later) resumes the same call and the other side's screen
  // shows Reconnecting until they return or someone ends it.
  async function expireStaleCall(call, conversationId) {
    if (!call) return null;
    const now = Date.now();
    if (call.status === 'ringing' && call.started_at
      && now - new Date(call.started_at).getTime() > CALL_RING_TIMEOUT_MS) {
      const done = await transitionCall(call, 'missed', conversationId);
      if (done.ok) return { ...call, status: 'missed', ended_at: new Date() };
      return latestCallFor(conversationId);
    }
    if (call.status === 'accepted') {
      const cfg = await getConfig();
      if (chatCalls.reconnectGraceMs(cfg) > 0) {
        const lastBySender = await callLastSeenBySender(call);
        const staleSide = ['agent', 'customer'].some(
          (side) => chatCalls.isReconnectExpired(
            lastBySender[side], now, cfg));
        if (staleSide) {
          const done = await transitionCall(call, 'ended', conversationId);
          if (done.ok) return { ...call, status: 'ended', ended_at: new Date() };
          return latestCallFor(conversationId);
        }
      }
    }
    return call;
  }
  async function activeCallFor(conversationId) {
    const call = await expireStaleCall(await latestCallFor(conversationId), conversationId);
    return call && ['ringing', 'accepted'].includes(call.status) ? call : null;
  }
  async function startCall(conversation, kind, startedBy, startedByName) {
    const cfg = await getConfig();
    if (liveChatOff(cfg)) return { ok: false, status: 403, error: LIVE_CHAT_OFF_ERROR };
    if (cfg.callsEnabled === false) return { ok: false, status: 403, error: 'Calls are turned off.' };
    if (isClosedConversation(conversation)) {
      return { ok: false, status: 409, error: 'This chat is closed.' };
    }
    const existing = await activeCallFor(conversation.id);
    if (existing) {
      if (existing.started_by === startedBy) {
        return { ok: true, call: existing, existing: true };
      }
      // Glare/busy: the other side is already ringing — say so
      // plainly instead of returning their call as if it were ours.
      return {
        ok: false, status: 409, busy: true,
        error: 'The other side is already calling.',
        call: publicCall(existing),
      };
    }
    const cleanKind = kind === 'video' ? 'video' : 'voice';
    const [result] = await db.query(
      'INSERT INTO chat_calls (conversation_id, kind, status, started_by, started_by_name) VALUES (?, ?, ?, ?, ?)',
      [conversation.id, cleanKind, 'ringing', startedBy, startedByName || null]);
    const call = await activeCallFor(conversation.id);
    await insertChatMessage(conversation.id, 'note',
      (cleanKind === 'video' ? '📹 Video' : '📞 Voice') + ' call started by '
      + (startedByName || startedBy), { name: 'Call' }, null).catch(() => {});
    // Customer calling before an agent joined rings the console
    // exactly like a Human Support request (amber + ring + away
    // email) until an agent joins — accepting the call joins.
    if (startedBy === 'customer' && !joinedState(conversation)) {
      await escalateToHuman(conversation, 'call-request',
        (startedByName || 'Customer') + ' is calling — open the chat to answer').catch(() => {});
    }
    return {
      ok: true,
      call: call || {
        id: result.insertId, kind: cleanKind, status: 'ringing',
        started_by: startedBy, started_by_name: startedByName || null,
      },
    };
  }
  function publicCall(call) {
    if (!call) return null;
    return {
      id: Number(call.id), kind: call.kind, status: call.status,
      startedBy: call.started_by, startedByName: call.started_by_name,
      startedAt: call.started_at, answeredAt: call.answered_at,
      endedAt: call.ended_at || null,
      durationSeconds: Number(call.duration_seconds) || 0,
    };
  }
  async function callPollPayload(conversation, since, forSender) {
    const latest = await expireStaleCall(
      await latestCallFor(conversation.id), conversation.id);
    const active = latest && ['ringing', 'accepted'].includes(latest.status)
      ? latest : null;
    // Signals ride for the active call, and briefly for a terminal
    // one so reject/end/missed reaches the other side with its
    // reason. An old terminal call delivers nothing on page load.
    const terminalFresh = latest && !active && latest.ended_at
      && Date.now() - new Date(latest.ended_at).getTime() < 2 * 60 * 1000;
    const signals = latest && (active || terminalFresh)
      ? await callSignalsSince(latest.id, since, forSender) : [];
    const cfg = await getConfig();
    // Call waiting (agent side): another customer ringing on a
    // different conversation while this call is live. The client
    // offers hold-and-answer / end-and-answer / reject / message.
    let waitingCalls = [];
    if (forSender === 'agent' && active && active.status === 'accepted') {
      try {
        const [rows] = await db.query(
          "SELECT chat_calls.id, chat_calls.conversation_id, chat_calls.kind, chat_calls.started_at, chat_conversations.customer_name, chat_conversations.customer_phone FROM chat_calls JOIN chat_conversations ON chat_conversations.id = chat_calls.conversation_id WHERE chat_calls.status = 'ringing' AND chat_calls.started_by = 'customer' AND chat_calls.conversation_id <> ? ORDER BY chat_calls.id DESC LIMIT 3",
          [conversation.id]);
        const now = Date.now();
        waitingCalls = (rows || [])
          .filter((r) => !r.started_at
            || now - new Date(r.started_at).getTime() < CALL_RING_TIMEOUT_MS)
          .map((r) => ({
            id: Number(r.id), conversationId: Number(r.conversation_id),
            kind: r.kind, customerName: r.customer_name || 'Guest',
            silent: cfg.silenceUnknownCallers === true
              && chatCalls.isUnknownCaller(r),
          }));
      } catch (e) { waitingCalls = []; }
    }
    // Presence: is the other side's page still alive? Past the
    // short presence window they read as Reconnecting (with how
    // long), which the client shows instead of ending anything.
    const presence = active && active.status === 'accepted'
      ? chatCalls.callPresence(
        await callLastSeenBySender(active), forSender, Date.now())
      : null;
    return {
      ok: true,
      call: publicCall(active),
      lastCall: publicCall(latest),
      presence,
      signals,
      callsEnabled: cfg.callsEnabled !== false && cfg.propertyActive !== false,
      screenShareEnabled: cfg.screenShareEnabled !== false,
      callSettings: chatCalls.publicCallSettings(cfg),
      // Silence unknown callers, for the ringing side's own UI.
      // Group-call invite ringing this conversation (customer
      // side banner with one-tap join).
      roomInvite: await (async () => {
        if (forSender !== 'customer') return null;
        try {
          const [rows] = await db.query(
            "SELECT chat_call_participants.id, chat_call_rooms.code, chat_call_rooms.title FROM chat_call_participants JOIN chat_call_rooms ON chat_call_rooms.id = chat_call_participants.room_id WHERE chat_call_participants.conversation_id = ? AND chat_call_participants.status = 'ringing' AND chat_call_rooms.status <> 'ended' ORDER BY chat_call_participants.id DESC LIMIT 1",
            [conversation.id]);
          const row = rows && rows[0];
          return row ? { id: Number(row.id), code: row.code, title: row.title || 'Group call' } : null;
        } catch (e) { return null; }
      })(),
      silentIncoming: !!(active && active.status === 'ringing'
        && active.started_by === 'customer'
        && cfg.silenceUnknownCallers === true
        && chatCalls.isUnknownCaller(conversation)),
      waitingCalls,
      ringTimeoutSeconds: CALL_RING_TIMEOUT_MS / 1000,
    };
  }
  async function callHistoryRows(conversationId, limit) {
    try {
      const [rows] = conversationId
        ? await db.query(
          'SELECT chat_calls.*, chat_conversations.customer_name FROM chat_calls JOIN chat_conversations ON chat_conversations.id = chat_calls.conversation_id WHERE chat_calls.conversation_id = ? ORDER BY chat_calls.id DESC LIMIT ?',
          [conversationId, limit || 30])
        : await db.query(
          'SELECT chat_calls.*, chat_conversations.customer_name FROM chat_calls JOIN chat_conversations ON chat_conversations.id = chat_calls.conversation_id ORDER BY chat_calls.id DESC LIMIT ?',
          [limit || 50]);
      return (rows || []).map(chatCalls.publicHistoryRow);
    } catch (e) { return []; }
  }
  // Agent side. Starting needs the joined agent (or owner); seeing
  // and answering a CUSTOMER call does not — accept joins the chat.
  app.post('/admin/conversations/:id/call/start', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      const identity = currentIdentity(req);
      const gate = requireJoinedOrOwner(conversation, identity);
      if (!gate.ok) return res.status(403).json({ ok: false, error: 'Join this chat first to call.' });
      const result = await startCall(conversation, req.body && req.body.kind, 'agent', identity.name);
      if (!result.ok) return res.status(result.status).json(result);
      return res.json({ ok: true, call: publicCall(result.call) });
    } catch (err) { return res.status(500).json({ ok: false, error: 'Call could not start.' }); }
  });
  app.get('/admin/conversations/:id/call/poll', requireAdminUi, async (req, res) => {
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ ok: false });
      return res.json(await callPollPayload(
        conversation, parseInt(req.query.since, 10) || 0, 'agent'));
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/admin/conversations/:id/call/signal', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ ok: false });
      const identity = currentIdentity(req);
      const type = String((req.body || {}).type || '');
      if (!requireJoinedOrOwner(conversation, identity).ok) {
        // Unjoined agent: only answering/refusing a customer call
        // is allowed, and accepting joins them to the chat first.
        const call = await activeCallFor(conversation.id);
        const answeringCustomer = call && call.started_by === 'customer'
          && call.status === 'ringing' && ['accept', 'reject'].includes(type);
        if (!answeringCustomer) {
          return res.status(403).json({ ok: false, error: 'Join this chat first.' });
        }
        if (type === 'accept') {
          const claim = await claimJoin(conversation, identity, false);
          if (!claim.ok) {
            return res.status(claim.status || 409).json({
              ok: false,
              error: claim.joined
                ? claim.joined.name + ' has already joined this chat.'
                : 'Could not join this chat to answer the call.',
            });
          }
          conversation.joined_agent_key = identity.key;
          conversation.joined_by_name = identity.name;
        }
      } else if (type === 'accept') {
        // Owner (or joined agent) accepting a customer call while
        // nobody is joined: accepting joins, so the composer and
        // ring state agree with the call.
        const call = await activeCallFor(conversation.id);
        if (call && call.started_by === 'customer' && !joinedState(conversation)) {
          await claimJoin(conversation, identity, false).catch(() => null);
        }
      }
      const result = await handleCallSignal(conversation, 'agent', req.body || {}, identity);
      return res.status(result.ok ? 200 : (result.status || 400)).json(result);
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  // Customer side (identifier must own the conversation). No agent
  // needs to have joined first — the call itself rings the console.
  app.post('/api/conversations/:identifier/call/start', async (req, res) => {
    try {
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      if (await isBlockedVisitor(conversation, conversation.ip_hash || '')) {
        return res.status(403).json({ ok: false, error: 'Blocked.' });
      }
      const result = await startCall(conversation, req.body && req.body.kind,
        'customer', conversation.customer_name || 'Customer');
      if (!result.ok) return res.status(result.status).json(result);
      return res.json({ ok: true, call: publicCall(result.call) });
    } catch (err) { return res.status(500).json({ ok: false, error: 'Call could not start.' }); }
  });
  app.get('/api/conversations/:identifier/call/poll', async (req, res) => {
    try {
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false });
      return res.json(await callPollPayload(
        conversation, parseInt(req.query.since, 10) || 0, 'customer'));
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/conversations/:identifier/call/signal', async (req, res) => {
    try {
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false });
      if (await isBlockedVisitor(conversation, conversation.ip_hash || '')) {
        return res.status(403).json({ ok: false, error: 'Blocked.' });
      }
      const result = await handleCallSignal(conversation, 'customer', req.body || {});
      return res.status(result.ok ? 200 : (result.status || 400)).json(result);
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  // ICE servers for a live call (feat/chat-cloudflare-turn): the
  // short-lived Cloudflare TURN credentials (or the public STUN
  // fallback) go ONLY to an authorized participant of an active
  // call — never to a visitor who merely opened the widget, and
  // the TURN secret itself never leaves the server. No active
  // call = no credentials (the client falls back to STUN).
  async function iceServersPayload(res) {
    const cfg = await getConfig();
    const result = await turnClient.getIceServers(cfg);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      ok: true, iceServers: result.iceServers,
      turn: result.turn, status: result.status,
    });
  }
  app.get('/admin/conversations/:id/call/ice-servers', requireAdminUi, async (req, res) => {
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ ok: false });
      const call = await activeCallFor(conversation.id);
      if (!call) return res.status(409).json({ ok: false, error: 'No active call.' });
      const identity = currentIdentity(req);
      // The joined agent / owner, or an agent about to answer a
      // ringing customer call (accepting joins them) — nobody else.
      const mayAnswer = call.started_by === 'customer' && call.status === 'ringing';
      if (!requireJoinedOrOwner(conversation, identity).ok && !mayAnswer) {
        return res.status(403).json({ ok: false, error: 'Join this chat first.' });
      }
      return await iceServersPayload(res);
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.get('/api/conversations/:identifier/call/ice-servers', async (req, res) => {
    try {
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false });
      if (await isBlockedVisitor(conversation, conversation.ip_hash || '')) {
        return res.status(403).json({ ok: false, error: 'Blocked.' });
      }
      const call = await activeCallFor(conversation.id);
      if (!call) return res.status(409).json({ ok: false, error: 'No active call.' });
      return await iceServersPayload(res);
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  // Call history (WhatsApp Calls tab): this conversation's calls
  // for the widget/console panel, and every call for the console
  // Calls page. Callback = the existing call/start on that
  // conversation; missed rows are flagged for one-tap callback.
  app.get('/admin/conversations/:id/call/history', requireAdminUi, async (req, res) => {
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ ok: false });
      return res.json({ ok: true, history: await callHistoryRows(conversation.id, 30) });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.get('/api/conversations/:identifier/call/history', async (req, res) => {
    try {
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false });
      if (await isBlockedVisitor(conversation, conversation.ip_hash || '')) {
        return res.status(403).json({ ok: false, error: 'Blocked.' });
      }
      return res.json({ ok: true, history: await callHistoryRows(conversation.id, 30) });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.get('/admin/calls/history.json', requireAdminUi, async (req, res) => {
    try {
      return res.json({ ok: true, history: await callHistoryRows(null, 50) });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  // ---------- Group calls / call links / scheduled / voice chat ----------
  // (feat/chat-whatsapp-group) One room table for all four.
  // Media is a browser MESH (each participant peer-connects to
  // every other), so the honest ceiling is the owner-set limit
  // (max 8) — not WhatsApp's 32, which needs media servers.
  // Guests join with a name; the participant token (hashed at
  // rest) is their credential. Waiting-room guests get no media
  // signaling until the host admits them.
  function roomUrl(req, code) {
    const host = req && req.get ? req.get('host') : '';
    const proto = req && req.protocol ? req.protocol : 'https';
    return (host ? proto + '://' + host : '') + '/call/' + code;
  }
  async function roomByCode(code) {
    if (!chatCalls.isRoomCode(code)) return null;
    try {
      const [rows] = await db.query(
        'SELECT * FROM chat_call_rooms WHERE code = ? LIMIT 1', [code]);
      return (rows && rows[0]) || null;
    } catch (e) { return null; }
  }
  async function roomParticipants(roomId) {
    try {
      const [rows] = await db.query(
        'SELECT * FROM chat_call_participants WHERE room_id = ? ORDER BY id ASC',
        [roomId]);
      return rows || [];
    } catch (e) { return []; }
  }
  // Lazy presence: a JOINED participant follows the same
  // always-connected grace as a 1:1 call — Never expire by
  // default, so a killed/backgrounded browser rejoins the same
  // seat on return (shown Reconnecting meanwhile, host can
  // remove them); a finite owner grace caps the silence.
  // Waiting guests (not yet admitted) get 10 minutes and
  // ringing/invited 2 minutes, as before.
  async function expireRoomParticipants(room) {
    const now = Date.now();
    const cfg = await getConfig();
    const graceMs = chatCalls.reconnectGraceMs(cfg);
    const people = await roomParticipants(room.id);
    for (const person of people) {
      const seen = person.last_seen_at
        ? new Date(person.last_seen_at).getTime() : 0;
      const limit = person.status === 'joined' ? graceMs
        : person.status === 'waiting' ? 10 * 60 * 1000
        : person.status === 'ringing' || person.status === 'invited'
          ? 2 * 60 * 1000 : 0;
      if (limit && seen && now - seen > limit) {
        person.status = person.status === 'joined' ? 'left' : 'declined';
        await db.query(
          'UPDATE chat_call_participants SET status = ? WHERE id = ?',
          [person.status, person.id]).catch(() => {});
      }
    }
    return people;
  }
  function tokenHash(token) {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex');
  }
  async function participantByToken(room, key, token) {
    if (!key || !token) return null;
    const people = await roomParticipants(room.id);
    const person = people.find((p) => p.participant_key === key);
    if (!person || person.token_hash !== tokenHash(token)) return null;
    return person;
  }
  async function createRoom({ kind, title, hostName, hostKey, conversationId, scheduledAt, waitingRoom, video }) {
    const cfg = await getConfig();
    if (cfg.callsEnabled === false) {
      return { ok: false, status: 403, error: 'Calls are turned off.' };
    }
    if (kind === 'scheduled' || kind === 'voice-chat') {
      return { ok: false, status: 403, error: 'That call type was removed. Use a call link or group call.' };
    }
    const cleanKind = chatCalls.cleanRoomKind(kind);
    if (cleanKind === 'group' && cfg.groupCallsEnabled === false) {
      return { ok: false, status: 403, error: 'Group calls are turned off.' };
    }
    if (cleanKind === 'link' && cfg.callLinksEnabled === false) {
      return { ok: false, status: 403, error: 'Call links are turned off.' };
    }
    if (cleanKind === 'scheduled' && cfg.scheduledCallsEnabled === false) {
      return { ok: false, status: 403, error: 'Scheduled calls are turned off.' };
    }
    if (cleanKind === 'voice-chat' && cfg.voiceChatEnabled === false) {
      return { ok: false, status: 403, error: 'Voice chat is turned off.' };
    }
    let when = null;
    if (cleanKind === 'scheduled') {
      when = chatCalls.cleanScheduledAt(scheduledAt);
      if (!when) {
        return { ok: false, status: 400, error: 'Pick a future date and time for the scheduled call.' };
      }
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = chatCalls.makeRoomCode((n) => crypto.randomBytes(n));
      try {
        const [result] = await db.query(
          'INSERT INTO chat_call_rooms (code, kind, title, host_name, host_key, conversation_id, scheduled_at, status, waiting_room, video) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [code, cleanKind, chatCalls.cleanText(title, 160) || null,
            chatCalls.cleanText(hostName, 120) || null, hostKey || null,
            conversationId || null, when,
            cleanKind === 'scheduled' ? 'scheduled' : 'open',
            waitingRoom === false ? 0 : 1, video === false ? 0 : 1]);
        const room = await roomByCode(code);
        return { ok: true, room: room || { id: result.insertId, code, kind: cleanKind } };
      } catch (e) { /* code collision: retry with a fresh code */ }
    }
    return { ok: false, status: 500, error: 'Call room could not be created.' };
  }
  async function joinRoom(room, { name, role, agentKey, conversationId, direct }) {
    const cfg = await getConfig();
    const people = await expireRoomParticipants(room);
    const active = people.filter((p) => ['joined', 'waiting'].includes(p.status));
    const maxGroup = chatCalls.publicCallSettings(cfg).maxGroup;
    const status = direct || room.kind === 'voice-chat'
      || Number(room.waiting_room) === 0 ? 'joined' : 'waiting';
    if (status === 'joined'
      && active.filter((p) => p.status === 'joined').length >= maxGroup) {
      return { ok: false, status: 409, error: 'This call is full (max ' + maxGroup + ' people).' };
    }
    const key = 'p' + crypto.randomBytes(8).toString('hex');
    const token = crypto.randomBytes(24).toString('hex');
    const [result] = await db.query(
      'INSERT INTO chat_call_participants (room_id, participant_key, token_hash, name, role, status, agent_key, conversation_id, joined_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())',
      [room.id, key, tokenHash(token),
        chatCalls.cleanText(name, 120) || 'Guest', role || 'guest',
        status, agentKey || null, conversationId || null,
        status === 'joined' ? new Date() : null]);
    if (room.status === 'scheduled' && status === 'joined') {
      await db.query(
        "UPDATE chat_call_rooms SET status = 'open' WHERE id = ? AND status = 'scheduled'",
        [room.id]).catch(() => {});
      room.status = 'open';
    }
    return {
      ok: true,
      participant: {
        id: result.insertId, key, token, status,
        name: chatCalls.cleanText(name, 120) || 'Guest',
        role: role || 'guest',
      },
    };
  }
  async function roomBroadcast(room, fromKey, event) {
    await db.query(
      'INSERT INTO chat_call_room_signals (room_id, from_key, to_key, signal_type, payload) VALUES (?, ?, NULL, ?, ?)',
      [room.id, fromKey, 'event', JSON.stringify(event)]).catch(() => {});
  }
  function roomGate(cfg, room) {
    if (cfg.callsEnabled === false) return 'Calls are turned off.';
    if (room.kind === 'group' && cfg.groupCallsEnabled === false) return 'Group calls are turned off.';
    if (room.kind === 'link' && cfg.callLinksEnabled === false) return 'Call links are turned off.';
    if (room.kind === 'voice-chat') return 'The voice chat room was removed. Use a call link or group call.';
    return null;
  }

  // Console Calls page: history + links + scheduled + voice chat.
  app.get('/admin/calls', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const cfg = await getConfig();
      let rooms = [];
      try {
        const [rows] = await db.query(
          'SELECT * FROM chat_call_rooms ORDER BY id DESC LIMIT 50');
        rooms = rows || [];
      } catch (e) { rooms = []; }
      const withCounts = [];
      for (const room of rooms) {
        const people = await expireRoomParticipants(room);
        withCounts.push({
          ...chatCalls.publicRoom(room),
          url: roomUrl(req, room.code),
          joinedCount: people.filter((p) => p.status === 'joined').length,
          waitingCount: people.filter((p) => p.status === 'waiting').length,
        });
      }
      res.render('calls', {
        rooms: withCounts,
        history: await callHistoryRows(null, 50),
        callSettings: chatCalls.publicCallSettings(cfg),
        agents: agentsPanel(identity).agents,
        ...adminLocals(req, identity),
      });
    } catch (err) {
      console.error('Chat service: calls page error:', err);
      res.status(500).send('Could not load calls.');
    }
  });
  app.post('/admin/calls/rooms', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      const body = req.body || {};
      const result = await createRoom({
        kind: body.kind, title: body.title,
        hostName: identity.name, hostKey: identity.key,
        conversationId: body.conversationId
          ? Number(body.conversationId) : null,
        scheduledAt: body.scheduledAt,
        waitingRoom: body.waitingRoom !== false && body.waitingRoom !== '0',
        video: body.video !== false && body.video !== '0',
      });
      if (!result.ok) return res.status(result.status).json(result);
      return res.json({
        ok: true, room: chatCalls.publicRoom(result.room),
        url: roomUrl(req, result.room.code),
      });
    } catch (err) { return res.status(500).json({ ok: false, error: 'Call room could not be created.' }); }
  });
  app.get('/admin/calls/agents.json', requireAdminUi, async (req, res) => {
    const identity = currentIdentity(req);
    return res.json({ ok: true, agents: agentsPanel(identity).agents });
  });
  app.get('/admin/calls/rooms.json', requireAdminUi, async (req, res) => {
    try {
      const [rows] = await db.query(
        'SELECT * FROM chat_call_rooms ORDER BY id DESC LIMIT 50');
      return res.json({
        ok: true,
        rooms: (rows || []).map((room) => ({
          ...chatCalls.publicRoom(room), url: roomUrl(req, room.code),
        })),
      });
    } catch (err) { return res.json({ ok: true, rooms: [] }); }
  });
  // The pinned voice-chat room: one permanent room, join without
  // ringing anyone (WhatsApp voice chat). Created on first use.
  app.get('/admin/calls/voice-chat', requireAdminUi, async (req, res) => {
    try {
      const identity = currentIdentity(req);
      let room = null;
      try {
        const [rows] = await db.query(
          "SELECT * FROM chat_call_rooms WHERE kind = 'voice-chat' AND status = 'open' ORDER BY id ASC LIMIT 1");
        room = rows && rows[0];
      } catch (e) { room = null; }
      if (!room) {
        const created = await createRoom({
          kind: 'voice-chat', title: 'Voice chat',
          hostName: identity.name, hostKey: identity.key,
          waitingRoom: false, video: false,
        });
        if (!created.ok) return res.status(created.status).send(created.error);
        room = created.room;
      }
      return res.redirect('/call/' + room.code);
    } catch (err) { return res.status(500).send('Voice chat could not open.'); }
  });
  // Host joins their own room (signed-in agent): direct join, no
  // waiting room, host role for admit/mute/remove.
  app.post('/admin/calls/rooms/:code/join-host', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const room = await roomByCode(req.params.code);
      if (!room || room.status === 'ended') {
        return res.status(404).json({ ok: false, error: 'Call not found or already ended.' });
      }
      const identity = currentIdentity(req);
      const result = await joinRoom(room, {
        name: identity.name, role: 'host', agentKey: identity.key,
        direct: true,
      });
      if (!result.ok) return res.status(result.status).json(result);
      return res.json({ ok: true, participant: result.participant, room: chatCalls.publicRoom(room) });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  // Invite an agent (rings their console) or a customer
  // conversation (link lands in their thread + widget banner).
  app.post('/admin/calls/rooms/:code/invite', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const room = await roomByCode(req.params.code);
      if (!room || room.status === 'ended') {
        return res.status(404).json({ ok: false, error: 'Call not found or already ended.' });
      }
      const identity = currentIdentity(req);
      const body = req.body || {};
      const url = roomUrl(req, room.code);
      if (body.agentKey) {
        const agent = agentsPanel(identity).agents
          .find((a) => a.key === body.agentKey);
        const key = 'p' + crypto.randomBytes(8).toString('hex');
        await db.query(
          'INSERT INTO chat_call_participants (room_id, participant_key, token_hash, name, role, status, agent_key, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
          [room.id, key, tokenHash(crypto.randomBytes(24).toString('hex')),
            (agent && agent.name) || 'Agent', 'agent', 'ringing',
            body.agentKey]);
        return res.json({ ok: true, invited: 'agent', url });
      }
      if (body.conversationId) {
        const conversation = await getConversationById(body.conversationId);
        if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
        const key = 'p' + crypto.randomBytes(8).toString('hex');
        await db.query(
          'INSERT INTO chat_call_participants (room_id, participant_key, token_hash, name, role, status, conversation_id, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
          [room.id, key, tokenHash(crypto.randomBytes(24).toString('hex')),
            conversation.customer_name || 'Customer', 'customer',
            'ringing', conversation.id]);
        await insertChatMessage(conversation.id, 'admin',
          '📞 Join the group call: ' + url, identity, null).catch(() => {});
        return res.json({ ok: true, invited: 'customer', url });
      }
      return res.status(400).json({ ok: false, error: 'Pick an agent or a customer to invite.' });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/admin/calls/rooms/:code/end', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const room = await roomByCode(req.params.code);
      if (!room) return res.status(404).json({ ok: false });
      await endRoom(room);
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  async function endRoom(room) {
    const people = await roomParticipants(room.id);
    const firstJoin = people
      .filter((p) => p.joined_at)
      .map((p) => new Date(p.joined_at).getTime())
      .sort((a, b) => a - b)[0];
    const duration = firstJoin
      ? Math.max(0, Math.round((Date.now() - firstJoin) / 1000)) : 0;
    await db.query(
      "UPDATE chat_call_rooms SET status = 'ended', ended_at = NOW(), duration_seconds = ? WHERE id = ? AND status <> 'ended'",
      [duration, room.id]).catch(() => {});
    await roomBroadcast(room, 'host', { name: 'room-ended' });
    if (room.conversation_id) {
      await insertChatMessage(room.conversation_id, 'note',
        '📞 Group call ended' + (duration
          ? ' · ' + Math.floor(duration / 60) + 'm ' + (duration % 60) + 's'
          : ''), { name: 'Call' }, null).catch(() => {});
    }
  }
  // Add a participant mid-1:1-call: creates a group room linked
  // to the conversation, invites the other side with the link,
  // and returns the room for the adder to open as host.
  app.post('/admin/conversations/:id/call/add-participant', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const conversation = await getConversationById(req.params.id);
      if (!conversation) return res.status(404).json({ ok: false });
      const identity = currentIdentity(req);
      const created = await createRoom({
        kind: 'group', title: 'Group call with '
          + (conversation.customer_name || 'Customer'),
        hostName: identity.name, hostKey: identity.key,
        conversationId: conversation.id, waitingRoom: true, video: true,
      });
      if (!created.ok) return res.status(created.status).json(created);
      const url = roomUrl(req, created.room.code);
      await insertChatMessage(conversation.id, 'admin',
        '📞 Join the group call: ' + url, identity, null).catch(() => {});
      if (req.body && req.body.agentKey) {
        const agent = agentsPanel(identity).agents
          .find((a) => a.key === req.body.agentKey);
        await db.query(
          'INSERT INTO chat_call_participants (room_id, participant_key, token_hash, name, role, status, agent_key, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
          [created.room.id, 'p' + crypto.randomBytes(8).toString('hex'),
            tokenHash(crypto.randomBytes(24).toString('hex')),
            (agent && agent.name) || 'Agent', 'agent', 'ringing',
            req.body.agentKey]).catch(() => {});
      }
      return res.json({ ok: true, room: chatCalls.publicRoom(created.room), url });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/conversations/:identifier/call/add-participant', async (req, res) => {
    try {
      const conversation = await findCurrentConversation(String(req.params.identifier || ''));
      if (!conversation) return res.status(404).json({ ok: false });
      if (await isBlockedVisitor(conversation, conversation.ip_hash || '')) {
        return res.status(403).json({ ok: false, error: 'Blocked.' });
      }
      const created = await createRoom({
        kind: 'group', title: 'Group call',
        hostName: conversation.customer_name || 'Customer',
        hostKey: null, conversationId: conversation.id,
        waitingRoom: true, video: true,
      });
      if (!created.ok) return res.status(created.status).json(created);
      const url = roomUrl(req, created.room.code);
      await insertChatMessage(conversation.id, 'customer',
        '📞 Join the group call: ' + url,
        { name: conversation.customer_name || 'Customer' }, null).catch(() => {});
      return res.json({ ok: true, room: chatCalls.publicRoom(created.room), url });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });

  // Public call-link page + guest API.
  app.get('/call/:code.ics', async (req, res) => {
    try {
      const room = await roomByCode(req.params.code);
      if (!room || !room.scheduled_at) return res.status(404).send('Not a scheduled call.');
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition',
        'attachment; filename="goince-call-' + room.code + '.ics"');
      return res.send(chatCalls.buildIcs(room, roomUrl(req, room.code)));
    } catch (err) { return res.status(500).send('Calendar file failed.'); }
  });
  app.get('/call/:code', async (req, res) => {
    try {
      const room = await roomByCode(req.params.code);
      if (!room) return res.status(404).send('Call link not found.');
      const cfg = await getConfig();
      const gate = roomGate(cfg, room);
      res.render('call-room', {
        room: chatCalls.publicRoom(room),
        gateError: gate || '',
        callSettings: chatCalls.publicCallSettings(cfg),
        brand: chatBranding.brandingPayload(cfg),
        isAdmin: !!(req.session && req.session.chatAdmin),
        csrfToken: (req.session && req.session.csrfToken) || '',
      });
    } catch (err) { return res.status(500).send('Call page could not load.'); }
  });
  app.get('/api/call-rooms/:code', async (req, res) => {
    try {
      const room = await roomByCode(req.params.code);
      if (!room) return res.status(404).json({ ok: false, error: 'Call link not found.' });
      const cfg = await getConfig();
      const people = await expireRoomParticipants(room);
      return res.json({
        ok: true, room: chatCalls.publicRoom(room),
        gateError: roomGate(cfg, room),
        callSettings: chatCalls.publicCallSettings(cfg),
        // Participant preview before joining (WhatsApp).
        participants: people
          .filter((p) => ['joined', 'waiting'].includes(p.status))
          .map((person) => chatCalls.publicParticipant(person)),
      });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/join', async (req, res) => {
    try {
      const room = await roomByCode(req.params.code);
      if (!room || room.status === 'ended') {
        return res.status(404).json({ ok: false, error: 'Call not found or already ended.' });
      }
      const cfg = await getConfig();
      const gate = roomGate(cfg, room);
      if (gate) return res.status(403).json({ ok: false, error: gate });
      if (!actionAllowed('room-join', room.code, 30)) {
        return res.status(429).json({ ok: false, error: 'Too many join attempts. Please wait.' });
      }
      actionCommit('room-join', room.code, 60 * 1000);
      const result = await joinRoom(room, {
        name: (req.body || {}).name, role: 'guest',
      });
      if (!result.ok) return res.status(result.status).json(result);
      // Join notification for the host (sound + banner in room).
      await roomBroadcast(room, result.participant.key, {
        name: 'join-request', participantName: result.participant.name,
        status: result.participant.status,
      });
      return res.json({
        ok: true, participant: result.participant,
        room: chatCalls.publicRoom(room),
      });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  async function roomParticipantGate(req, res) {
    const room = await roomByCode(req.params.code);
    if (!room) {
      res.status(404).json({ ok: false, error: 'Call not found.' });
      return null;
    }
    const body = req.body || {};
    const key = body.key || req.query.key;
    const token = body.token || req.query.token;
    const person = await participantByToken(room, key, token);
    if (!person) {
      res.status(403).json({ ok: false, error: 'Not a participant of this call.' });
      return null;
    }
    return { room, person };
  }
  app.post('/api/call-rooms/:code/poll', async (req, res) => {
    try {
      const gate = await roomParticipantGate(req, res);
      if (!gate) return;
      const { room, person } = gate;
      await db.query(
        'UPDATE chat_call_participants SET last_seen_at = NOW() WHERE id = ?',
        [person.id]).catch(() => {});
      const freshRoom = await roomByCode(room.code) || room;
      const people = await expireRoomParticipants(freshRoom);
      const me = people.find((p) => p.id === person.id) || person;
      const since = parseInt((req.body || {}).since, 10) || 0;
      const sinceMsg = parseInt((req.body || {}).sinceMsg, 10) || 0;
      let signals = [];
      let messages = [];
      if (me.status === 'joined') {
        try {
          const [rows] = await db.query(
            'SELECT id, from_key, to_key, signal_type, payload FROM chat_call_room_signals WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 100',
            [room.id, since]);
          signals = (rows || [])
            .filter((r) => r.from_key !== me.participant_key
              && (!r.to_key || r.to_key === me.participant_key))
            .map((r) => {
              let payload = null;
              try { payload = r.payload ? JSON.parse(r.payload) : null; } catch (e) { payload = null; }
              return { id: r.id, from: r.from_key, type: r.signal_type, payload };
            });
          const [msgRows] = await db.query(
            'SELECT id, from_key, name, body, created_at FROM chat_call_room_messages WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 100',
            [room.id, sinceMsg]);
          messages = (msgRows || []).map((m) => ({
            id: m.id, from: m.from_key, name: m.name, body: m.body,
            createdAt: m.created_at,
          }));
        } catch (e) { signals = []; messages = []; }
      }
      const cfg = await getConfig();
      return res.json({
        ok: true,
        room: chatCalls.publicRoom(freshRoom),
        me: chatCalls.publicParticipant(me),
        participants: people
          .filter((p) => ['joined', 'waiting', 'ringing', 'invited'].includes(p.status))
          .map((person) => chatCalls.publicParticipant(person)),
        handQueue: chatCalls.handQueue(
          people.map((person) => chatCalls.publicParticipant(person))),
        signals, messages,
        callSettings: chatCalls.publicCallSettings(cfg),
      });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/signal', async (req, res) => {
    try {
      const gate = await roomParticipantGate(req, res);
      if (!gate) return;
      const { room, person } = gate;
      if (person.status !== 'joined') {
        return res.status(403).json({ ok: false, error: 'Waiting for the host to admit you.' });
      }
      const body = req.body || {};
      const type = String(body.type || '');
      if (!chatCalls.ROOM_SIGNAL_TYPES.includes(type)) {
        return res.status(400).json({ ok: false, error: 'Unknown call signal.' });
      }
      let payloadJson = null;
      if (type === 'offer' || type === 'answer') {
        const p = body.payload || {};
        if (p.type !== type || typeof p.sdp !== 'string' || !p.sdp
          || p.sdp.length > 60000) {
          return res.status(400).json({ ok: false, error: 'Invalid call description.' });
        }
        payloadJson = JSON.stringify({ type: p.type, sdp: p.sdp });
      } else if (type === 'ice') {
        const p = body.payload || {};
        if (typeof p.candidate !== 'string' || p.candidate.length > 2000) {
          return res.status(400).json({ ok: false, error: 'Invalid ICE candidate.' });
        }
        payloadJson = JSON.stringify({
          candidate: p.candidate,
          sdpMid: p.sdpMid != null ? String(p.sdpMid).slice(0, 64) : null,
          sdpMLineIndex: Number.isFinite(p.sdpMLineIndex) ? p.sdpMLineIndex : null,
          usernameFragment: p.usernameFragment
            ? String(p.usernameFragment).slice(0, 128) : null,
        });
      } else if (type === 'event') {
        const ev = body.payload || {};
        // Host-only control events + the shared in-call events.
        if (['host-mute', 'host-remove', 'room-ended',
          'effect-control'].includes(ev.name)) {
          if (person.role !== 'host') {
            return res.status(403).json({ ok: false, error: 'Only the host can do that.' });
          }
          payloadJson = JSON.stringify(ev.name === 'effect-control'
            ? chatCalls.cleanCallEvent(ev)
            : {
              name: ev.name,
              target: chatCalls.cleanText(ev.target, 64) || null,
            });
        } else {
          const clean = chatCalls.cleanCallEvent(ev);
          if (!clean) return res.status(400).json({ ok: false, error: 'Unknown call event.' });
          payloadJson = JSON.stringify(clean);
        }
      }
      const toKey = body.to ? chatCalls.cleanText(body.to, 64) : null;
      await db.query(
        'INSERT INTO chat_call_room_signals (room_id, from_key, to_key, signal_type, payload) VALUES (?, ?, ?, ?, ?)',
        [room.id, person.participant_key, toKey, type, payloadJson]);
      await db.query(
        'UPDATE chat_call_participants SET last_seen_at = NOW() WHERE id = ?',
        [person.id]).catch(() => {});
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/chat', async (req, res) => {
    try {
      const gate = await roomParticipantGate(req, res);
      if (!gate) return;
      const { room, person } = gate;
      if (person.status !== 'joined') {
        return res.status(403).json({ ok: false, error: 'Waiting for the host to admit you.' });
      }
      const text = chatCalls.cleanText((req.body || {}).text, 500);
      if (!text) return res.status(400).json({ ok: false, error: 'Write a message first.' });
      const [result] = await db.query(
        'INSERT INTO chat_call_room_messages (room_id, from_key, name, body) VALUES (?, ?, ?, ?)',
        [room.id, person.participant_key, person.name, text]);
      return res.json({ ok: true, id: result.insertId });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/state', async (req, res) => {
    try {
      const gate = await roomParticipantGate(req, res);
      if (!gate) return;
      const { room, person } = gate;
      const body = req.body || {};
      const muted = body.muted === true ? 1 : 0;
      const camOff = body.camOff === true ? 1 : 0;
      if (body.hand === true && !person.hand_raised_at) {
        await db.query(
          'UPDATE chat_call_participants SET muted = ?, cam_off = ?, hand_raised_at = NOW(), last_seen_at = NOW() WHERE id = ?',
          [muted, camOff, person.id]);
      } else if (body.hand === false) {
        await db.query(
          'UPDATE chat_call_participants SET muted = ?, cam_off = ?, hand_raised_at = NULL, last_seen_at = NOW() WHERE id = ?',
          [muted, camOff, person.id]);
      } else {
        await db.query(
          'UPDATE chat_call_participants SET muted = ?, cam_off = ?, last_seen_at = NOW() WHERE id = ?',
          [muted, camOff, person.id]);
      }
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/leave', async (req, res) => {
    try {
      const gate = await roomParticipantGate(req, res);
      if (!gate) return;
      const { room, person } = gate;
      await db.query(
        "UPDATE chat_call_participants SET status = 'left' WHERE id = ?",
        [person.id]).catch(() => {});
      await roomBroadcast(room, person.participant_key, { name: 'left' });
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  // Host controls: admit from waiting room, mute, remove, end.
  async function hostGate(req, res) {
    const gate = await roomParticipantGate(req, res);
    if (!gate) return null;
    if (gate.person.role !== 'host') {
      res.status(403).json({ ok: false, error: 'Only the host can do that.' });
      return null;
    }
    return gate;
  }
  app.post('/api/call-rooms/:code/admit', async (req, res) => {
    try {
      const gate = await hostGate(req, res);
      if (!gate) return;
      const { room } = gate;
      const cfg = await getConfig();
      const people = await expireRoomParticipants(room);
      const target = people.find(
        (p) => p.participant_key === (req.body || {}).participantKey);
      if (!target || target.status !== 'waiting') {
        return res.status(404).json({ ok: false, error: 'That person is not waiting.' });
      }
      const maxGroup = chatCalls.publicCallSettings(cfg).maxGroup;
      if (people.filter((p) => p.status === 'joined').length >= maxGroup) {
        return res.status(409).json({ ok: false, error: 'This call is full (max ' + maxGroup + ' people).' });
      }
      await db.query(
        "UPDATE chat_call_participants SET status = 'joined', joined_at = NOW(), last_seen_at = NOW() WHERE id = ?",
        [target.id]);
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/remove', async (req, res) => {
    try {
      const gate = await hostGate(req, res);
      if (!gate) return;
      const { room, person } = gate;
      const targetKey = chatCalls.cleanText((req.body || {}).participantKey, 64);
      await db.query(
        "UPDATE chat_call_participants SET status = 'removed' WHERE room_id = ? AND participant_key = ?",
        [room.id, targetKey]).catch(() => {});
      await roomBroadcast(room, person.participant_key,
        { name: 'host-remove', target: targetKey });
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/mute', async (req, res) => {
    try {
      const gate = await hostGate(req, res);
      if (!gate) return;
      const { room, person } = gate;
      const targetKey = chatCalls.cleanText((req.body || {}).participantKey, 64);
      await db.query(
        'UPDATE chat_call_participants SET muted = 1 WHERE room_id = ? AND participant_key = ?',
        [room.id, targetKey]).catch(() => {});
      await roomBroadcast(room, person.participant_key,
        { name: 'host-mute', target: targetKey });
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.post('/api/call-rooms/:code/end', async (req, res) => {
    try {
      const gate = await hostGate(req, res);
      if (!gate) return;
      await endRoom(gate.room);
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  app.get('/api/call-rooms/:code/ice-servers', async (req, res) => {
    try {
      const gate = await roomParticipantGate(req, res);
      if (!gate) return;
      if (gate.person.status !== 'joined') {
        return res.status(403).json({ ok: false, error: 'Waiting for the host to admit you.' });
      }
      return await iceServersPayload(res);
    } catch (err) { return res.status(500).json({ ok: false }); }
  });
  async function handleCallSignal(conversation, sender, body, identity) {
    const call = await activeCallFor(conversation.id);
    if (!call) return { ok: false, status: 409, error: 'No active call.' };
    const type = String(body.type || '');
    if (!CALL_SIGNAL_TYPES.includes(type)) {
      return { ok: false, status: 400, error: 'Unknown call signal.' };
    }
    const isStarter = call.started_by === sender;
    // Who may send what, and when. Media signals (offer/answer/ice)
    // only exist after accept — a camera/mic prompt or media flow
    // before the callee accepts is impossible by construction.
    if ((type === 'accept' || type === 'reject') && (isStarter || call.status !== 'ringing')) {
      return { ok: false, status: 409, error: 'Only the side being called can answer.' };
    }
    if (['offer', 'answer', 'ice', 'ice-restart', 'resume'].includes(type)
      && call.status !== 'accepted') {
      return { ok: false, status: 409, error: 'Call is not accepted yet.' };
    }
    // WhatsApp in-call events (reaction / hand / chat / hold /
    // video switch / state sync). Validated against a whitelist
    // in lib/chat-calls.js; only 'message' (reject-with-message,
    // call-waiting reply) may travel while still ringing, and
    // only from the side being called.
    let callEvent = null;
    if (type === 'event') {
      callEvent = chatCalls.cleanCallEvent(body.payload);
      if (!callEvent) {
        return { ok: false, status: 400, error: 'Unknown call event.' };
      }
      const cfg = await getConfig();
      if (callEvent.name === 'effect-state'
        || callEvent.name === 'effect-control') {
        return { ok: false, status: 403, error: 'Effects are only in group call links.' };
      }
      if (callEvent.name === 'reaction' && cfg.callReactionsEnabled === false) {
        return { ok: false, status: 403, error: 'Reactions are turned off.' };
      }
      if (callEvent.name === 'message') {
        if (call.status !== 'ringing' || isStarter) {
          return { ok: false, status: 409, error: 'Message reply is only for an incoming call.' };
        }
      } else if (call.status !== 'accepted') {
        return { ok: false, status: 409, error: 'Call is not accepted yet.' };
      }
    }
    if (type === 'answer') {
      // Answer only the other side's latest offer, never our own.
      let offerSender = null;
      try {
        const [rows] = await db.query(
          "SELECT sender FROM chat_call_signals WHERE call_id = ? AND signal_type = 'offer' ORDER BY id DESC LIMIT 1",
          [call.id]);
        offerSender = rows && rows[0] ? rows[0].sender : null;
      } catch (e) { offerSender = null; }
      if (!offerSender || offerSender === sender) {
        return { ok: false, status: 409, error: 'No offer to answer.' };
      }
    }
    // Payload shape/size: reject a malformed or oversized SDP whole
    // instead of truncating it into unparseable JSON (old bug).
    let payloadJson = null;
    if (type === 'offer' || type === 'answer') {
      const p = body.payload || {};
      if (p.type !== type || typeof p.sdp !== 'string' || !p.sdp
        || p.sdp.length > 60000) {
        return { ok: false, status: 400, error: 'Invalid call description.' };
      }
      payloadJson = JSON.stringify({ type: p.type, sdp: p.sdp });
    } else if (type === 'ice') {
      const p = body.payload || {};
      if (typeof p.candidate !== 'string' || p.candidate.length > 2000) {
        return { ok: false, status: 400, error: 'Invalid ICE candidate.' };
      }
      payloadJson = JSON.stringify({
        candidate: p.candidate,
        sdpMid: p.sdpMid != null ? String(p.sdpMid).slice(0, 64) : null,
        sdpMLineIndex: Number.isFinite(p.sdpMLineIndex) ? p.sdpMLineIndex : null,
        usernameFragment: p.usernameFragment
          ? String(p.usernameFragment).slice(0, 128) : null,
      });
    } else if (type === 'event') {
      payloadJson = JSON.stringify(callEvent);
      // In-call chat and reject-with-message land in the thread
      // too (WhatsApp keeps them in the chat), as real messages
      // from that side — never as a hidden note.
      if (callEvent.name === 'chat' || callEvent.name === 'message') {
        await insertChatMessage(conversation.id,
          sender === 'agent' ? 'admin' : 'customer', callEvent.text,
          sender === 'agent' ? (identity || { name: 'Agent' })
            : { name: conversation.customer_name || 'Customer' },
          null).catch(() => {});
      }
    }
    if (['accept', 'reject', 'end'].includes(type)) {
      const next = type === 'accept' ? 'accepted'
        : type === 'reject' ? 'rejected'
        : (call.status === 'ringing' && isStarter) ? 'cancelled' : 'ended';
      const result = await transitionCall(call, next, conversation.id);
      if (!result.ok) return result;
    }
    await db.query(
      'INSERT INTO chat_call_signals (call_id, sender, signal_type, payload) VALUES (?, ?, ?, ?)',
      [call.id, sender, type, payloadJson]).catch(() => {});
    const fresh = await latestCallFor(conversation.id);
    return { ok: true, call: publicCall(fresh || { ...call, status: 'ended' }) };
  }

  // Server / Process (owner only): status, Restart App, stop helper
  // jobs this app spawned. No PID from request; host-level stuck
  // processes only host support can kill (card says so).
  app.post('/admin/settings/process/kill-children', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    const killed = await processControl.killTrackedChildren();
    console.log('Chat service: owner stopped helper jobs:', killed.length,
      killed.map((k) => k.label + ' #' + k.pid + ' ' + k.signal).join(', '));
    return res.redirect('/admin/settings?process=' + (killed.length ? 'killed-' + killed.length : 'none') + '#server-process');
  });
  app.post('/admin/settings/process/restart', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    console.log('Chat service: owner restarted app, pid', process.pid);
    processControl.restartApp({});
    return res.redirect('/admin/settings?process=restarting#server-process');
  });

  app.get('/admin/settings', requireAdminUi, async (req, res) => {
    try {
      const cfg = await getConfig(true);
      const canned = await listCanned();
      const faqs = await listFaqs(false);
      const presence = await presenceState();
      const identity = currentIdentity(req);
      const agents = (identity.isOwner || identity.isAdmin) ? await chatAgents.listAgents(db).catch(() => []) : [];
      const statusByKey = new Map(agentStatusList().map((a) => [a.key, a.status]));
      agents.forEach((a) => { a.presenceStatus = statusByKey.get(a.key) || 'offline'; });
      const soundCfg = await soundConfigPayload().catch(() => null);
      const security = await securityStateFor(req, identity);
      const inviteFlash = req.session.inviteFlash || null;
      delete req.session.inviteFlash;
      const apiKeyFlash = req.session.apiKeyFlash || null;
      delete req.session.apiKeyFlash;
      res.render('settings', {
        // The TURN secret is write-only: it is stripped before the
        // page is rendered, so it can never appear in the HTML.
        cfg: { ...cfg, turnApiToken: '' },
        autoCloseStatus: autoCloseStatus(),
        turnStatus: turnClient.status(cfg),
        turnTokenSaved: !!cfg.turnApiToken,
        turnTest: req.query.turnTest || null,
        canned, faqs, days: chatConfig.DAYS, dayLabels: chatConfig.DAY_LABELS,
        departments: await listDepartments(false),
        triggers: await listTriggers(false),
        kbArticles: await listKbArticles(false),
        widgetThemes: tawk.WIDGET_THEMES,
        triggerConditionLabels: tawk.TRIGGER_CONDITION_LABELS,
        agents, soundCfg, security,
        branding: chatBranding.brandingPayload(cfg),
        saved: req.query.saved === '1',
        settingsError: req.query.error === 'alert-email'
          ? 'That alert email address does not look valid — please check it and save again. Nothing was changed.'
          : (req.query.error ? String(req.query.error).slice(0, 300) : null),
        presenceOnline: presence.online, presenceOverride: cfg.presenceOverride,
        adminEmail: req.session.chatAdminEmail || '', adminName: currentIdentity(req).name,
        isOwner: currentIdentity(req).isOwner || !!currentIdentity(req).isAdmin,
        isRealOwner: currentIdentity(req).isOwner,
        bans: await listBans(), invites: await listInvites(),
        automations: await listAutomations(),
        automationRuns: await (async () => { try {
          const [rows] = await db.query('SELECT id, automation_id, conversation_id, result, created_at FROM chat_automation_runs ORDER BY id DESC LIMIT 50');
          return rows || [];
        } catch (e) { return []; } })(),
        automationTemplates: tawk.AUTOMATION_TEMPLATES,
        webhooks: await listWebhooks(),
        apiKeys: await (async () => { try {
          const [rows] = await db.query('SELECT id, name, prefix, last_used_at, created_at FROM chat_api_keys ORDER BY id DESC LIMIT 50');
          return rows || [];
        } catch (e) { return []; } })(),
        apiKeyFlash,
        telegramTest: req.query.telegramTest || null,
        widgetProfiles: await (async () => { try {
          const [rows] = await db.query('SELECT id, name, theme, color, position, language, greeting FROM chat_widget_profiles ORDER BY id ASC LIMIT 50');
          return rows || [];
        } catch (e) { return []; } })(),
        inviteCode: inviteFlash ? inviteFlash.code : null,
        inviteEmail: inviteFlash ? inviteFlash.email : null,
        processStatus: processControl.appStatus(), processFlash: req.query.process || '',
        currentAgent: currentIdentity(req), csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: settings page error:', err);
      res.status(500).send('Could not load chat settings. Please try again.');
    }
  });

  app.post('/admin/settings', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const body = req.body || {};
      // Phase 3: a non-empty alert email must be a real address —
      // reject the whole save (nothing half-changed) rather than
      // silently dropping it and leaving alerts going nowhere.
      const alertEmailRaw = String(body.alert_email || '').trim();
      if (alertEmailRaw && !chatConfig.cleanEmail(alertEmailRaw)) {
        return res.redirect('/admin/settings?error=alert-email');
      }
      const hours = {};
      for (const d of chatConfig.DAYS) {
        hours[d] = {
          open: body['hours_' + d + '_open'],
          close: body['hours_' + d + '_close'],
          closed: body['hours_' + d + '_closed'] === '1',
        };
      }
      const identity = currentIdentity(req);
      // Base sections (greeting, hours, feature toggles, email,
      // retention, ...) are patched ONLY when the post is the main
      // Settings form (main_settings_present marker) or a legacy
      // form carrying the greeting field. Before this gate, the
      // suggested-messages mini-form — which posts here with only
      // its own field — silently reset the greeting, operating
      // hours, every base toggle and the alert email to defaults.
      const isMainSettingsForm = body.main_settings_present === '1';
      const patch = (isMainSettingsForm || body.greeting !== undefined) ? {
        greeting: body.greeting,
        awayMessage: body.away_message,
        expectedReply: body.expected_reply,
        quickChips: body.quick_chips,
        hours,
        widgetLanguage: body.widget_language,
        linkFilter: body.link_filter === '1',
        proactiveEnabled: body.proactive_enabled === '1',
        proactiveMessage: body.proactive_message,
        proactiveProductMessage: body.proactive_product_message,
        proactiveDelaySeconds: body.proactive_delay_seconds,
        faqEnabled: body.faq_enabled === '1',
        csatEnabled: body.csat_enabled === '1',
        uploadsEnabled: body.uploads_enabled === '1',
        uploadMaxMb: body.upload_max_mb,
        orderLookupEnabled: body.order_lookup_enabled === '1',
        typingPreviewEnabled: body.typing_preview_enabled === '1',
        awayAlertEnabled: body.away_alert_enabled === '1',
        alertEmail: alertEmailRaw,
        transcriptEnabled: body.transcript_enabled === '1',
        videoUploadEnabled: body.video_upload_enabled === '1',
        videoMaxMb: body.video_max_mb,
        audioMaxMb: body.audio_max_mb,
        fileMaxMb: body.file_max_mb,
        retentionDays: body.retention_days,
        holidayDates: body.holiday_dates,
        holidayMessage: body.holiday_message,
        greetingProduct: body.greeting_product,
        greetingCart: body.greeting_cart,
        greetingCheckout: body.greeting_checkout,
        // New inactivity select; the legacy auto_close_hours field
        // (old form/tests) maps onto the nearest choice.
        autoCloseMinutes: body.auto_close_minutes !== undefined
          ? body.auto_close_minutes
          : (body.auto_close_hours !== undefined
            ? (Number(body.auto_close_hours) > 0
              ? [15, 30, 60, 180, 1440].reduce((best, v) =>
                (Math.abs(v - Number(body.auto_close_hours) * 60)
                  < Math.abs(best - Number(body.auto_close_hours) * 60) ? v : best), 60)
              : 0)
            : undefined),
        firstResponseTargetMinutes: body.first_response_target_minutes,
        guideNotes: body.guide_notes,
      } : {};
      if (!isMainSettingsForm && body.greeting !== undefined) {
        // Legacy/partial form: patch only fields actually sent, so
        // an absent checkbox/text field keeps its saved value
        // instead of reading as "off"/blank. (The main form sends
        // every field, hidden sections included, so absence there
        // really means an unticked checkbox.)
        const baseFields = [
          ['greeting', 'greeting'], ['awayMessage', 'away_message'],
          ['expectedReply', 'expected_reply'], ['quickChips', 'quick_chips'],
          ['widgetLanguage', 'widget_language'], ['linkFilter', 'link_filter'],
          ['proactiveEnabled', 'proactive_enabled'],
          ['proactiveMessage', 'proactive_message'],
          ['proactiveProductMessage', 'proactive_product_message'],
          ['proactiveDelaySeconds', 'proactive_delay_seconds'],
          ['faqEnabled', 'faq_enabled'], ['csatEnabled', 'csat_enabled'],
          ['uploadsEnabled', 'uploads_enabled'], ['uploadMaxMb', 'upload_max_mb'],
          ['orderLookupEnabled', 'order_lookup_enabled'],
          ['typingPreviewEnabled', 'typing_preview_enabled'],
          ['awayAlertEnabled', 'away_alert_enabled'],
          ['alertEmail', 'alert_email'],
          ['transcriptEnabled', 'transcript_enabled'],
          ['videoUploadEnabled', 'video_upload_enabled'],
          ['videoMaxMb', 'video_max_mb'], ['audioMaxMb', 'audio_max_mb'],
          ['fileMaxMb', 'file_max_mb'], ['retentionDays', 'retention_days'],
          ['holidayDates', 'holiday_dates'], ['holidayMessage', 'holiday_message'],
          ['greetingProduct', 'greeting_product'], ['greetingCart', 'greeting_cart'],
          ['greetingCheckout', 'greeting_checkout'],
          ['firstResponseTargetMinutes', 'first_response_target_minutes'],
          ['guideNotes', 'guide_notes'],
        ];
        for (const [key, field] of baseFields) {
          if (body[field] === undefined) delete patch[key];
        }
        if (!chatConfig.DAYS.some((d) => body['hours_' + d + '_open'] !== undefined
          || body['hours_' + d + '_close'] !== undefined)) delete patch.hours;
      }
      // Auto-close scope: only patched when the form carries the
      // select, so an older form/test post can never silently
      // reset the owner's scope choice back to the default.
      if (body.auto_close_scope !== undefined) {
        patch.autoCloseScope = body.auto_close_scope;
      }
      // Auto reply (feat/chat-auto-reply): only patched when the
      // form carries the section marker, so an older form / test
      // post without these fields can never silently turn the bot
      // off or blank its labels. Each option is separate.
      if (body.auto_reply_present === '1') {
        patch.autoReplyEnabled = body.auto_reply_enabled === '1';
        patch.autoReplyName = body.auto_reply_name;
        patch.autoReplyFallback = body.auto_reply_fallback;
        patch.autoReplyHumanLabel = body.auto_reply_human_label;
        if (body.chat_order_present === '1') {
          patch.chatOrderEnabled = body.chat_order_enabled === '1';
          patch.followUpEnabled = body.follow_up_enabled === '1';
          patch.followUpDelayMinutes = body.follow_up_delay_minutes;
          patch.followUpBrowseDelaySeconds = body.follow_up_browse_delay_seconds;
          patch.followUpMessage = body.follow_up_message;
          patch.followUpBrowseMessage = body.follow_up_browse_message;
        }
      }
      // Departments / Tickets toggles: only patched when the form
      // carries the section marker, so an older form can never
      // silently turn the picker or auto-ticket off.
      if (body.departments_present === '1') {
        patch.departmentsEnabled = body.departments_enabled === '1';
        patch.departmentPickerEnabled = body.department_picker_enabled === '1';
      }
      if (body.tickets_present === '1') {
        patch.autoTicketOfflineEnabled = body.auto_ticket_offline_enabled === '1';
      }
      // Knowledge Base on/off + widget appearance (PR 2): marker-
      // gated like the sections above, so an older form can never
      // silently reset the theme/position/country rule.
      if (body.kb_present === '1') {
        patch.kbEnabled = body.kb_enabled === '1';
      }
      if (body.widget_appearance_present === '1') {
        patch.widgetTheme = body.widget_theme;
        patch.widgetThemeColor = body.widget_theme_color;
        patch.widgetPosition = body.widget_position;
        patch.widgetCountryMode = body.widget_country_mode;
        patch.widgetCountries = body.widget_countries;
        // Attention grabber merged into Proactive: the animation
        // toggle now lives there. Legacy posts carrying the old
        // attention fields still save them (folded into Proactive
        // at read time); the new form sends none, so a save also
        // clears the legacy switch - Proactive alone decides.
        if (body.attention_animation !== undefined || isMainSettingsForm) {
          patch.attentionAnimation = body.attention_animation === '1';
        }
        if (body.attention_enabled !== undefined) {
          patch.attentionEnabled = body.attention_enabled === '1';
          patch.attentionText = body.attention_text;
          patch.attentionDelaySeconds = body.attention_delay_seconds;
        } else if (isMainSettingsForm) {
          patch.attentionEnabled = false;
        }
      }
      if (body.widget_behavior_present === '1') {
        for (const [field, key] of [
          ['widget_status_enabled','widgetStatusEnabled'],
          ['widget_offline_agents','widgetOfflineWhenAgentsOffline'],
          ['hide_widget_offline','hideWidgetWhenOffline'],
          ['hide_on_load_desktop','hideOnLoadDesktop'],
          ['hide_on_load_mobile','hideOnLoadMobile'],
          ['estimated_wait_enabled','estimatedWaitEnabled'],
          ['visitor_sound_enabled','visitorSoundEnabled'],
          ['message_preview_desktop','messagePreviewDesktop'],
          ['message_preview_mobile','messagePreviewMobile'],
          ['agent_typing_shown','agentTypingShown'],
          ['tab_title_notification','tabTitleNotification'],
          ['emoji_enabled','emojiEnabled'],
          ['scheduler_enabled','schedulerEnabled'],
        ]) patch[key] = body[field] === '1';
        patch.widgetClickAction = body.widget_click_action;
        // Widget on/off moved here from the old Overview section
        // (Overview is summary-only now).
        if (body.property_active !== undefined || isMainSettingsForm) {
          patch.propertyActive = body.property_active === '1';
        }
        // Legacy duplicate switches: honoured only when an old
        // form actually sends them.
        if (body.visitor_typing_shown !== undefined) patch.visitorTypingShown = body.visitor_typing_shown === '1';
        if (body.file_upload_enabled !== undefined) patch.fileUploadEnabled = body.file_upload_enabled === '1';
        if (body.chat_rating_enabled !== undefined) patch.chatRatingEnabled = body.chat_rating_enabled === '1';
        if (body.email_transcript_enabled !== undefined) patch.emailTranscriptEnabled = body.email_transcript_enabled === '1';
      }
      // Live Chat & WhatsApp card (essential Settings): the ONE
      // place for Live Chat on/off, WhatsApp button on/off +
      // number, and the scheduler switch. Marker-gated like the
      // other sections; handled after widget-behavior so this
      // card's values win over any legacy duplicate field.
      if (body.onoff_present === '1') {
        patch.controlSource = body.control_source === 'chat' ? 'chat' : 'shop';
        if (patch.controlSource === 'chat') {
          patch.propertyActive = body.property_active === '1';
          patch.whatsappButtonEnabled = body.whatsapp_button_enabled === '1';
          patch.whatsappNumber = body.whatsapp_number;
        }
        patch.schedulerEnabled = body.scheduler_enabled === '1';
        if (body.shop_connection_secret) patch.shopConnectionSecret = body.shop_connection_secret;
        if (body.clear_shop_connection_secret === '1') patch.shopConnectionSecret = '';
      }
      if (body.widget_content_present === '1') {
        patch.onlineText = body.online_text; patch.awayText = body.away_text;
        patch.offlineText = body.offline_text;
        patch.homeHeading = body.home_heading; patch.homeText = body.home_text;
        for (const [field, key] of [
          ['card_kb','cardKbEnabled'],['card_chat','cardChatEnabled'],
          ['card_previous','cardPreviousEnabled'],
          ['pre_name','preChatName'],['pre_name_required','preChatNameRequired'],
          ['pre_phone','preChatPhone'],['pre_phone_required','preChatPhoneRequired'],
          ['pre_email','preChatEmail'],['pre_email_required','preChatEmailRequired'],
          ['pre_department','preChatDepartment'],['pre_department_required','preChatDepartmentRequired'],
          ['pre_message','preChatMessage'],['pre_message_required','preChatMessageRequired'],
          ['off_name','offlineName'],['off_name_required','offlineNameRequired'],
          ['off_phone','offlinePhone'],['off_phone_required','offlinePhoneRequired'],
          ['off_email','offlineEmail'],['off_email_required','offlineEmailRequired'],
          ['off_message','offlineMessage'],['off_message_required','offlineMessageRequired'],
          ['consent_enabled','consentEnabled'],
        ]) patch[key] = body[field] === '1';
        patch.consentText = body.consent_text;
        patch.customAttributeFields = body.custom_attribute_fields;
      }
      if (body.pipeline_present === '1') {
        patch.dealStages = body.deal_stages;
        patch.feedbackEnabled = body.feedback_enabled === '1';
        patch.bookingEnabled = body.booking_enabled === '1';
        patch.bookingDays = body.booking_days;
        patch.bookingTimes = body.booking_times;
      }
      if (body.roundup_present === '1') {
        patch.weeklyRoundupEnabled = body.weekly_roundup_enabled === '1';
        patch.roundupEmail = body.roundup_email;
      }
      if (body.mail_notifications_present === '1') {
        patch.mailNotifyTranscript = body.mail_notify_transcript;
        patch.mailNotifyTicket = body.mail_notify_ticket;
        patch.mailNotifyOffline = body.mail_notify_offline;
        patch.mailNotifyMissed = body.mail_notify_missed;
        // Ticket forwarding merged into this one address.
        patch.ticketForwardingEmail = body.mail_notify_ticket;
      }
      if (body.privacy_present === '1') {
        patch.allowedDomains = body.allowed_domains;
        patch.consoleIpAllowlist = body.console_ip_allowlist;
        patch.recordVisitorIp = body.record_visitor_ip === '1';
        if (body.widget_api_secret) patch.widgetApiSecret = body.widget_api_secret;
        if (body.clear_widget_api_secret === '1') patch.widgetApiSecret = '';
      }
      if (body.overview_present === '1') {
        patch.propertyName = body.property_name;
        patch.propertyUrl = body.property_url;
        patch.propertyActive = body.property_active === '1';
        patch.propertyTimezone = body.property_timezone;
        patch.propertyLanguage = body.property_language;
        patch.ticketForwardingEmail = body.ticket_forwarding_email;
      }
      if (body.improvements_present === '1') {
        patch.smartRepliesEnabled = body.smart_replies_enabled === '1';
        patch.queuePositionEnabled = body.queue_position_enabled === '1';
        patch.callbackEnabled = body.callback_enabled === '1';
        patch.csatReasonsEnabled = body.csat_reasons_enabled === '1';
        patch.chatSummaryEnabled = body.chat_summary_enabled === '1';
        patch.scheduledMessagesEnabled = body.scheduled_messages_enabled === '1';
      }
      if (body.suggested_present === '1') {
        patch.suggestedMessages = body.suggested_messages;
      }
      if (body.auto_assign_present === '1') {
        patch.autoAssignMode = body.auto_assign_mode;
        patch.ticketCustomFields = body.ticket_custom_fields;
      }
      let turnChanged = false;
      if (body.calls_present === '1' || body.turn_present === '1') {
        const callsPatch = callsPatchFromBody(body, await getConfig(true));
        if (callsPatch.error) {
          return res.redirect('/admin/settings?error='
            + encodeURIComponent(callsPatch.error) + '#calls');
        }
        Object.assign(patch, callsPatch.patch);
        turnChanged = callsPatch.turnChanged;
      }
      // Global sound selections are owner-only; a non-owner save
      // (whose form has no sound fields) leaves them untouched.
      if (identity.isOwner && body.ring_sound !== undefined) {
        patch.soundsEnabled = body.sounds_enabled === '1';
        patch.ringSound = body.ring_sound;
        patch.messageSound = body.message_sound;
        patch.widgetSound = body.widget_sound;
        patch.sentSound = body.sent_sound;
        patch.soundVolume = body.sound_volume;
        patch.autoOpenEnabled = body.auto_open_enabled === '1';
        // Ring is continuous now (no repeat-interval field in
        // Settings); keep the stored value if an old form sends it.
        if (body.ring_interval_seconds !== undefined) {
          patch.ringIntervalSeconds = body.ring_interval_seconds;
        }
      }
      if (isMainSettingsForm) {
        // One control each: legacy duplicate switches follow the
        // canonical toggle the owner actually sees.
        if (patch.uploadsEnabled !== undefined && body.file_upload_enabled === undefined) patch.fileUploadEnabled = patch.uploadsEnabled;
        if (patch.csatEnabled !== undefined && body.chat_rating_enabled === undefined) patch.chatRatingEnabled = patch.csatEnabled;
        if (patch.transcriptEnabled !== undefined && body.email_transcript_enabled === undefined) patch.emailTranscriptEnabled = patch.transcriptEnabled;
        if (patch.typingPreviewEnabled !== undefined && body.visitor_typing_shown === undefined) patch.visitorTypingShown = patch.typingPreviewEnabled;
      }
      // feat/control-source: shop controls => console cannot change
      // live chat / WhatsApp values (master switch itself can).
      const _curCfg = await getConfig(true).catch(() => ({}));
      const _effSrc = patch.controlSource || _curCfg.controlSource || 'shop';
      if (_effSrc !== 'chat') { delete patch.propertyActive; delete patch.whatsappButtonEnabled; delete patch.whatsappNumber; }
      const savedCfg = await updateConfig(patch);
      // Push Live Chat / WhatsApp on/off + number to the shop so
      // its widget script and WhatsApp float match this card.
      if (body.onoff_present === '1') postShopSettingsWebhook(savedCfg);
      // A changed TURN key/token/toggle forgets the cached
      // credential + status, so Settings never claims the old key.
      if (turnChanged) turnClient.clearCache();
      // Turning the live preview off forgets every draft at once
      // (only when this save actually turned it off — a partial
      // save that never mentions it must not clear drafts).
      if (patch.typingPreviewEnabled === false) {
        customerDraftByConversation.clear();
        draftRateByConversation.clear();
      }
      res.redirect('/admin/settings?saved=1');
    } catch (err) {
      console.error('Chat service: settings save error:', err);
      res.status(500).send('Could not save chat settings. Please try again.');
    }
  });

  // TURN "Test connection" (Settings > Calls): saves the Calls
  // section first (same fields, owner/Admin only), then makes one
  // fresh server-side call to Cloudflare with the saved key. The
  // result lands back on the Calls section as Connected / Error /
  // Not configured. Testing works even with the toggle still off,
  // so the owner can check the key before turning TURN on.
  app.post('/admin/settings/calls/turn-test', requireAdminUi, requireSettingsUi, requireCsrf, async (req, res) => {
    try {
      const body = req.body || {};
      const callsPatch = callsPatchFromBody(body, await getConfig(true));
      if (callsPatch.error) {
        return res.redirect('/admin/settings?error='
          + encodeURIComponent(callsPatch.error) + '#calls');
      }
      const cfg = await updateConfig(callsPatch.patch);
      if (callsPatch.turnChanged) turnClient.clearCache();
      const result = await turnClient.testConnection({ ...cfg, turnEnabled: true });
      const state = result.ok ? 'ok'
        : (result.status.state === 'not-configured' ? 'not-configured' : 'fail');
      return res.redirect('/admin/settings?turnTest=' + state + '#calls');
    } catch (err) {
      console.error('Chat service: TURN test error:', err && err.message);
      return res.redirect('/admin/settings?turnTest=fail#calls');
    }
  });

  // Canned replies CRUD (+ /shortcut keyword for the composer).
  app.post('/admin/settings/canned', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const title = chatConfig.cleanText(req.body && req.body.title, 120);
      const bodyText = chatConfig.cleanText(req.body && req.body.body, 1000);
      const id = parseInt(req.body && req.body.id, 10);
      const shortcut = tawk.cleanShortcut(req.body && req.body.shortcut);
      const category = chatConfig.cleanText(req.body && req.body.category, 80) || null;
      if (shortcut === undefined) {
        return res.redirect('/admin/settings?error='
          + encodeURIComponent('A shortcut must be one word: letters, numbers, - or _ (for example delivery). Nothing was saved.')
          + '#canned');
      }
      if (shortcut) {
        const clash = (await listCanned()).find((c) => c.shortcut === shortcut
          && Number(c.id) !== (Number.isFinite(id) ? id : -1));
        if (clash) {
          return res.redirect('/admin/settings?error='
            + encodeURIComponent('The shortcut /' + shortcut + ' is already used by "' + clash.title + '". Choose another shortcut. Nothing was saved.')
            + '#canned');
        }
      }
      if (title && bodyText) {
        if (Number.isFinite(id) && id > 0) {
          try {
            await db.query('UPDATE chat_quick_replies SET title = ?, body = ?, shortcut = ? WHERE id = ?',
              [title, bodyText, shortcut, id]);
            await db.query('UPDATE chat_quick_replies SET category = ? WHERE id = ?', [category, id]).catch(() => {});
          } catch (e) {
            await db.query('UPDATE chat_quick_replies SET title = ?, body = ? WHERE id = ?', [title, bodyText, id]);
          }
        } else {
          const [[row]] = await db.query('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_quick_replies').catch(() => [[{ m: 0 }]]);
          try {
            await db.query('INSERT INTO chat_quick_replies (title, body, sort_order, shortcut) VALUES (?, ?, ?, ?)',
              [title, bodyText, Number(row.m) + 1, shortcut]);
          } catch (e) {
            await db.query('INSERT INTO chat_quick_replies (title, body, sort_order) VALUES (?, ?, ?)',
              [title, bodyText, Number(row.m) + 1]);
          }
        }
      }
    } catch (err) { console.error('Chat service: canned save error:', err); }
    res.redirect('/admin/settings?saved=1#canned');
  });
  app.post('/admin/settings/canned/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await db.query('DELETE FROM chat_quick_replies WHERE id = ?', [req.params.id]);
    } catch (err) { console.error('Chat service: canned delete error:', err); }
    res.redirect('/admin/settings?saved=1');
  });

  // FAQ CRUD + reorder (Phase 2): shown on the widget home in
  // sort_order; Move up/down swaps with the neighbour.
  app.post('/admin/settings/faq', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const question = chatConfig.cleanText(req.body && req.body.question, 255);
      const answer = chatConfig.cleanText(req.body && req.body.answer, 2000);
      const id = parseInt(req.body && req.body.id, 10);
      // Edit form carries a Show checkbox (absent = hidden); the
      // add form has none and new FAQs start visible.
      const enabled = Number.isFinite(id) && id > 0
        ? !!(req.body && req.body.enabled === '1')
        : true;
      if (question && answer) {
        if (Number.isFinite(id) && id > 0) {
          await db.query(
            'UPDATE chat_faqs SET question = ?, answer = ?, enabled = ? WHERE id = ?',
            [question, answer, enabled ? 1 : 0, id]);
        } else {
          const [[row]] = await db.query('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_faqs').catch(() => [[{ m: 0 }]]);
          await db.query(
            'INSERT INTO chat_faqs (question, answer, sort_order, enabled) VALUES (?, ?, ?, ?)',
            [question, answer, Number(row.m) + 1, enabled ? 1 : 0]);
        }
      }
    } catch (err) { console.error('Chat service: faq save error:', err); }
    res.redirect('/admin/settings?saved=1');
  });
  app.post('/admin/settings/faq/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await db.query('DELETE FROM chat_faqs WHERE id = ?', [req.params.id]);
    } catch (err) { console.error('Chat service: faq delete error:', err); }
    res.redirect('/admin/settings?saved=1');
  });
  app.post('/admin/settings/faq/:id/move', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const dir = req.body && req.body.dir === 'up' ? -1 : 1;
      const faqs = await listFaqs(false);
      const idx = faqs.findIndex((f) => String(f.id) === String(req.params.id));
      const swap = idx + dir;
      if (idx >= 0 && swap >= 0 && swap < faqs.length) {
        await db.query('UPDATE chat_faqs SET sort_order = ? WHERE id = ?', [faqs[swap].sort_order, faqs[idx].id]);
        await db.query('UPDATE chat_faqs SET sort_order = ? WHERE id = ?', [faqs[idx].sort_order, faqs[swap].id]);
        // Equal sort_orders (legacy rows) would make the swap a
        // no-op; renumber when that happens.
        if (faqs[swap].sort_order === faqs[idx].sort_order) {
          const reordered = [...faqs];
          [reordered[idx], reordered[swap]] = [reordered[swap], reordered[idx]];
          for (let i = 0; i < reordered.length; i++) {
            await db.query('UPDATE chat_faqs SET sort_order = ? WHERE id = ?', [i, reordered[i].id]);
          }
        }
      }
    } catch (err) { console.error('Chat service: faq move error:', err); }
    res.redirect('/admin/settings?saved=1');
  });

  // ---------- departments (owner only) ----------
  // Create/edit a department and tick which agents belong to it.
  // Only real, active agent ids are stored (checked server-side).
  async function saveDepartmentAgents(departmentId, wantedIds) {
    const agents = await chatAgents.listAgents(db).catch(() => []);
    const valid = new Set(agents.filter((a) => a.isActive).map((a) => a.id));
    const ids = tawk.cleanAgentIds(wantedIds).filter((id) => valid.has(id));
    await db.query('DELETE FROM chat_department_agents WHERE department_id = ?', [departmentId]);
    for (const agentId of ids) {
      await db.query(
        'INSERT INTO chat_department_agents (department_id, agent_id) VALUES (?, ?)',
        [departmentId, agentId]);
    }
    return ids;
  }
  function departmentRedirect(res, err) {
    if (err) {
      return res.redirect('/admin/settings?error='
        + encodeURIComponent(err.message || 'That could not be saved.') + '#departments');
    }
    return res.redirect('/admin/settings?saved=1#departments');
  }
  app.post('/admin/settings/departments', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const name = tawk.cleanDepartmentName(req.body && req.body.name);
      if (!name) {
        const err = new Error('Give the department a name (for example Sales or Support).');
        return departmentRedirect(res, err);
      }
      const id = parseInt(req.body && req.body.id, 10);
      const enabledRaw = req.body && req.body.enabled;
      const enabledValue = Array.isArray(enabledRaw)
        ? enabledRaw[enabledRaw.length - 1] : enabledRaw;
      const enabled = String(enabledValue == null ? '1' : enabledValue) !== '0';
      const clash = (await listDepartments(false)).find((d) =>
        d.name.toLowerCase() === name.toLowerCase()
        && d.id !== (Number.isFinite(id) ? id : -1));
      if (clash) {
        return departmentRedirect(res,
          new Error('A department named "' + clash.name + '" already exists.'));
      }
      let departmentId;
      if (Number.isFinite(id) && id > 0) {
        const existing = (await listDepartments(false)).find((d) => d.id === id);
        if (!existing) return departmentRedirect(res, new Error('That department was not found.'));
        await db.query('UPDATE chat_departments SET name = ?, enabled = ? WHERE id = ?',
          [name, enabled ? 1 : 0, id]);
        departmentId = id;
        // Keep the name snapshot on chats/tickets in step.
        await db.query('UPDATE chat_conversations SET department_name = ? WHERE department_id = ?',
          [name, id]).catch(() => {});
        await db.query('UPDATE chat_tickets SET department_name = ? WHERE department_id = ?',
          [name, id]).catch(() => {});
      } else {
        const [[row]] = await db.query(
          'SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_departments').catch(() => [[{ m: 0 }]]);
        const [result] = await db.query(
          'INSERT INTO chat_departments (name, enabled, sort_order) VALUES (?, ?, ?)',
          [name, enabled ? 1 : 0, Number(row.m) + 1]);
        departmentId = result.insertId;
      }
      await saveDepartmentAgents(departmentId, req.body && req.body.agent_ids);
      return departmentRedirect(res, null);
    } catch (err) {
      console.error('Chat service: department save error:', err);
      return departmentRedirect(res, new Error('Could not save the department. Please try again.'));
    }
  });
  app.post('/admin/settings/departments/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      await db.query('DELETE FROM chat_department_agents WHERE department_id = ?', [id]).catch(() => {});
      // Chats/tickets keep their name snapshot; only the link goes.
      await db.query('UPDATE chat_conversations SET department_id = NULL WHERE department_id = ?', [id]).catch(() => {});
      await db.query('UPDATE chat_tickets SET department_id = NULL WHERE department_id = ?', [id]).catch(() => {});
      await db.query('DELETE FROM chat_departments WHERE id = ?', [id]);
      return departmentRedirect(res, null);
    } catch (err) {
      console.error('Chat service: department delete error:', err);
      return departmentRedirect(res, new Error('Could not delete the department. Please try again.'));
    }
  });

  // ---------- triggers (owner only) ----------
  function triggerRedirect(res, err) {
    if (err) {
      return res.redirect('/admin/settings?error='
        + encodeURIComponent(err.message || 'That could not be saved.') + '#triggers');
    }
    return res.redirect('/admin/settings?saved=1#triggers');
  }
  app.post('/admin/settings/triggers', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const body = req.body || {};
      const checked = tawk.cleanTrigger({
        name: body.name,
        conditionType: body.condition_type,
        conditionValue: body.condition_value,
        message: body.message,
        enabled: body.enabled === '1',
      });
      if (!checked.ok) return triggerRedirect(res, new Error(checked.error));
      const rule = checked.rule;
      const id = parseInt(body.id, 10);
      if (Number.isFinite(id) && id > 0) {
        await db.query(
          'UPDATE chat_triggers SET name = ?, condition_type = ?, condition_value = ?, message = ?, enabled = ? WHERE id = ?',
          [rule.name, rule.conditionType, rule.conditionValue, rule.message,
            rule.enabled ? 1 : 0, id]);
      } else {
        const [[row]] = await db.query(
          'SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_triggers').catch(() => [[{ m: 0 }]]);
        await db.query(
          'INSERT INTO chat_triggers (name, condition_type, condition_value, message, enabled, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
          [rule.name, rule.conditionType, rule.conditionValue, rule.message,
            rule.enabled ? 1 : 0, Number(row.m) + 1]);
      }
      return triggerRedirect(res, null);
    } catch (err) {
      console.error('Chat service: trigger save error:', err);
      return triggerRedirect(res, new Error('Could not save the trigger. Please try again.'));
    }
  });
  app.post('/admin/settings/triggers/:id/toggle', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const rule = (await listTriggers(false)).find((t) => t.id === id);
      if (rule) {
        await db.query('UPDATE chat_triggers SET enabled = ? WHERE id = ?',
          [rule.enabled ? 0 : 1, id]);
      }
      return triggerRedirect(res, null);
    } catch (err) {
      return triggerRedirect(res, new Error('Could not change the trigger. Please try again.'));
    }
  });
  app.post('/admin/settings/triggers/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await db.query('DELETE FROM chat_triggers WHERE id = ?', [parseInt(req.params.id, 10)]);
      return triggerRedirect(res, null);
    } catch (err) {
      return triggerRedirect(res, new Error('Could not delete the trigger. Please try again.'));
    }
  });


  // ---------- Knowledge Base articles (owner only) ----------
  function kbRedirect(res, err) {
    if (err) {
      return res.redirect('/admin/settings?error='
        + encodeURIComponent(err.message || 'That could not be saved.') + '#knowledge-base');
    }
    return res.redirect('/admin/settings?saved=1#knowledge-base');
  }
  app.post('/admin/settings/kb', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const body = req.body || {};
      const checked = tawk.cleanKbArticle({
        title: body.title, category: body.category, body: body.body,
        published: body.published === '1',
      });
      if (!checked.ok) return kbRedirect(res, new Error(checked.error));
      const article = checked.article;
      const id = parseInt(body.id, 10);
      if (Number.isFinite(id) && id > 0) {
        const existing = (await listKbArticles(false)).find((a) => a.id === id);
        if (!existing) return kbRedirect(res, new Error('That article was not found.'));
        await db.query(
          'UPDATE chat_kb_articles SET title = ?, category = ?, body = ?, published = ? WHERE id = ?',
          [article.title, article.category, article.body, article.published ? 1 : 0, id]);
      } else {
        const [[row]] = await db.query(
          'SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_kb_articles').catch(() => [[{ m: 0 }]]);
        await db.query(
          'INSERT INTO chat_kb_articles (title, category, body, published, sort_order) VALUES (?, ?, ?, ?, ?)',
          [article.title, article.category, article.body,
            article.published ? 1 : 0, Number(row.m) + 1]);
      }
      const savedId = Number.isFinite(id) && id > 0 ? id
        : (await listKbArticles(false)).slice(-1)[0]?.id;
      if (savedId) {
        await db.query('UPDATE chat_kb_articles SET is_private = ? WHERE id = ?',
          [body.is_private === '1' ? 1 : 0, savedId]).catch(() => {});
      }
      return kbRedirect(res, null);
    } catch (err) {
      console.error('Chat service: kb save error:', err);
      return kbRedirect(res, new Error('Could not save the article. Please try again.'));
    }
  });
  app.post('/admin/settings/kb/:id/toggle', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const article = (await listKbArticles(false)).find((a) => a.id === id);
      if (article) {
        await db.query('UPDATE chat_kb_articles SET published = ? WHERE id = ?',
          [article.published ? 0 : 1, id]);
      }
      return kbRedirect(res, null);
    } catch (err) {
      return kbRedirect(res, new Error('Could not change the article. Please try again.'));
    }
  });
  app.post('/admin/settings/kb/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await db.query('DELETE FROM chat_kb_articles WHERE id = ?', [parseInt(req.params.id, 10)]);
      return kbRedirect(res, null);
    } catch (err) {
      return kbRedirect(res, new Error('Could not delete the article. Please try again.'));
    }
  });

  // ---------- agents (owner only) ----------
  function settingsRedirect(res, err) {
    if (err) {
      return res.redirect('/admin/settings?error=' + encodeURIComponent(err.message || 'That could not be saved.'));
    }
    return res.redirect('/admin/settings?saved=1#agents');
  }
  app.post('/admin/settings/agents', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await chatAgents.createAgent(db, currentIdentity(req), {
        name: req.body && req.body.name,
        email: req.body && req.body.email,
        password: req.body && req.body.password,
      });
      return settingsRedirect(res, null);
    } catch (err) {
      return settingsRedirect(res, err);
    }
  });
  app.post('/admin/settings/agents/:id/rename', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await chatAgents.renameAgent(db, currentIdentity(req), req.params.id, req.body && req.body.name);
      return settingsRedirect(res, null);
    } catch (err) { return settingsRedirect(res, err); }
  });
  app.post('/admin/settings/agents/:id/password', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await chatAgents.resetAgentPassword(db, currentIdentity(req), req.params.id, req.body && req.body.password);
      return settingsRedirect(res, null);
    } catch (err) { return settingsRedirect(res, err); }
  });
  app.post('/admin/settings/agents/:id/active', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const updated = await chatAgents.setAgentActive(
        db, currentIdentity(req), req.params.id, !!(req.body && req.body.active === '1'));
      if (!updated.isActive) await unassignAgentChats(updated.key);
      return settingsRedirect(res, null);
    } catch (err) { return settingsRedirect(res, err); }
  });
  app.post('/admin/settings/agents/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const deleted = await chatAgents.deleteAgent(db, currentIdentity(req), req.params.id);
      await unassignAgentChats(deleted.key);
      return settingsRedirect(res, null);
    } catch (err) { return settingsRedirect(res, err); }
  });

  // Owner rescue: an agent who lost phone + backup codes can be
  // reset by the owner (who can already reset their password /
  // delete them). Clears only that agent's 2FA columns.
  app.post('/admin/settings/agents/:id/two-factor/reset', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await db.query(
        'UPDATE chat_admin_users SET two_factor_secret = NULL, two_factor_enabled = 0, '
        + 'two_factor_backup_codes = NULL, two_factor_failed_attempts = 0, '
        + 'two_factor_locked_until = NULL WHERE id = ?', [Number(req.params.id) || 0]);
      return settingsRedirect(res, null);
    } catch (err) { return settingsRedirect(res, err); }
  });

  // ---------- My Profile + security: own account & 2FA ----------
  // Profile menu > My Profile (feat/chat-profile-page) is a
  // dedicated page (/admin/profile) — photo, name, email change,
  // password change and the full 2FA manage card — NOT Chat
  // Settings. Settings > Security keeps working too: both surfaces
  // share the handlers below and differ only in where they
  // redirect back to. Every agent manages ONLY their own account
  // (owner included — the Chat Login agent); email/password/2FA
  // changes need the current password (a shop sign-in whose email
  // matches an agent row manages that row, and its password
  // confirm accepts the shop password too).
  async function securityStateFor(req, identity) {
    // The signed-in agent's OWN 2FA state. Pending setup secret +
    // freshly minted backup codes ride the session and are shown
    // once, to their owner only — never in any list/API payload.
    const ownRow = await agentRowForIdentity(identity);
    const pendingSetup = req.session.chatTwoFactorSetup;
    const setup = (ownRow && pendingSetup
      && Number(pendingSetup.agentId) === Number(ownRow.id)
      && pendingSetup.expiresAt > Date.now()
      && !chatTwoFactor.isTwoFactorEnabled(ownRow))
      ? {
        secret: pendingSetup.secret,
        secretGrouped: String(pendingSetup.secret).replace(/(.{4})/g, '$1 ').trim(),
        otpauthUrl: chatTwoFactor.buildOtpAuthUrl(pendingSetup.secret, ownRow.email),
        qrSvg: (() => { try { return chatQr.qrSvg(chatTwoFactor.buildOtpAuthUrl(pendingSetup.secret, ownRow.email), 220); } catch (e) { return ''; } })(),
      } : null;
    if (pendingSetup && !setup) delete req.session.chatTwoFactorSetup;
    const newBackupCodes = Array.isArray(req.session.chatTwoFactorBackupCodes)
      ? req.session.chatTwoFactorBackupCodes : null;
    if (newBackupCodes) delete req.session.chatTwoFactorBackupCodes;
    return {
      hasAgent: !!ownRow,
      email: ownRow ? ownRow.email : identity.email,
      enabled: ownRow ? chatTwoFactor.isTwoFactorEnabled(ownRow) : false,
      backupCodesLeft: ownRow ? chatTwoFactor.backupCodeCount(ownRow) : 0,
      setup,
      newBackupCodes,
      recoverySql: chatTwoFactor.recoverySqlFor(ownRow ? ownRow.email : identity.email),
    };
  }
  function securityRedirectFor(back) {
    // back: 'settings' (Settings > Security) | 'profile' (My Profile)
    return (res, err) => {
      if (back === 'profile') {
        if (err) {
          return res.redirect('/admin/profile?error='
            + encodeURIComponent(err.message || 'That could not be saved.') + '#two-factor');
        }
        return res.redirect('/admin/profile?saved='
          + encodeURIComponent('Two-factor authentication updated.') + '#two-factor');
      }
      if (err) {
        return res.redirect('/admin/settings?error='
          + encodeURIComponent(err.message || 'That could not be saved.') + '#security');
      }
      return res.redirect('/admin/settings?saved=1#security');
    };
  }
  async function ownAgentRowOrFail(req) {
    const row = await agentRowForIdentity(currentIdentity(req));
    if (!row) {
      const err = new Error('This is for chat agent accounts. '
        + 'You signed in with a shop admin account that has no chat agent — '
        + 'ask the owner to add you in Settings > Agents, or use My Profile '
        + 'in the shop admin panel for your shop account.');
      err.status = 400;
      throw err;
    }
    return row;
  }
  async function verifyOwnPassword(req, row, password) {
    const submitted = String(password || '');
    if (!submitted) return false;
    try {
      if (await bcrypt.compare(submitted, row.password || '')) return true;
    } catch (e) { /* fall through to the shop check */ }
    const identity = currentIdentity(req);
    if (identity.source === 'shop') {
      const shop = await verifyShopAdminLogin(shopDb, row.email, submitted);
      return !!shop.ok;
    }
    return false;
  }

  // ---------- My Profile page ----------
  app.get('/admin/profile', requireAdminUi, async (req, res) => {
    try {
      const cfg = await getConfig(true);
      const presence = await presenceState();
      const identity = currentIdentity(req);
      const ownRow = await agentRowForIdentity(identity);
      const pub = ownRow ? chatAgents.publicAgent(ownRow) : null;
      const profile = {
        hasAgent: !!ownRow,
        agentId: pub ? pub.id : null,
        name: pub ? pub.name : identity.name,
        email: pub ? pub.email : identity.email,
        isOwner: pub ? pub.isOwner : identity.isOwner,
        shopManaged: pub ? pub.shopManaged : false,
        avatarUrl: pub ? pub.avatarUrl : (identity.avatarUrl || null),
        source: identity.source || 'shop',
        twoFactorEnabled: pub ? pub.twoFactorEnabled : false,
      };
      res.render('profile', {
        profile,
        aliases: await listAliases(identity.key),
        customTabs: await listCustomTabs(true),
        notificationPrefs: await notificationPrefs(identity.key),
        notificationEvents: NOTIFICATION_EVENTS,
        jobTitle: ownRow ? (ownRow.job_title || '') : '',
        security: await securityStateFor(req, identity),
        saved: req.query.saved ? String(req.query.saved).slice(0, 300) : null,
        profileError: req.query.error ? String(req.query.error).slice(0, 300) : null,
        presenceOnline: presence.online, presenceOverride: cfg.presenceOverride,
        adminEmail: req.session.chatAdminEmail || '', adminName: identity.name,
        isOwner: identity.isOwner, currentAgent: identity, csrfToken: csrfToken(req),
      });
    } catch (err) {
      console.error('Chat service: profile page error:', err);
      res.status(500).send('Could not load your profile. Please try again.');
    }
  });
  function profileRedirect(res, err, savedMessage, anchor) {
    if (err) {
      return res.redirect('/admin/profile?error='
        + encodeURIComponent(err.message || 'That could not be saved.')
        + (anchor ? '#' + anchor : ''));
    }
    return res.redirect('/admin/profile?saved='
      + encodeURIComponent(savedMessage || 'Profile saved.')
      + (anchor ? '#' + anchor : ''));
  }
  app.post('/admin/profile/name', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const row = await ownAgentRowOrFail(req);
      const updated = await chatAgents.renameOwnAgent(db, row.id, req.body && req.body.name);
      const identity = currentIdentity(req);
      if (identity.agentId && Number(identity.agentId) === Number(row.id)) {
        identity.name = updated.name;
        storeIdentityInSession(req, identity);
        recordAgentPresence(identity);
      }
      return profileRedirect(res, null, 'Your name was saved.', 'name');
    } catch (err) { return profileRedirect(res, err, null, 'name'); }
  });
  app.post('/admin/profile/email', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const row = await ownAgentRowOrFail(req);
      if (!(await verifyOwnPassword(req, row, req.body && req.body.password))) {
        return profileRedirect(res, new Error('That password is not correct — your email was not changed.'), null, 'email');
      }
      const updated = await chatAgents.changeAgentEmail(db, row.id, req.body && req.body.email);
      // Keep this session signed in under the new email (agent
      // sign-ins re-read the row by id on every request anyway; a
      // shop sign-in keeps its shop email — see the page note).
      const identity = currentIdentity(req);
      if (identity.source === 'agent'
        && identity.agentId && Number(identity.agentId) === Number(row.id)) {
        identity.email = updated.email;
        storeIdentityInSession(req, identity);
        recordAgentPresence(identity);
      }
      return profileRedirect(res, null,
        'Your email was changed to ' + updated.email
        + '. Sign in with this email (and your same password) from now on — the old email no longer signs in.',
        'email');
    } catch (err) { return profileRedirect(res, err, null, 'email'); }
  });
  app.post('/admin/profile/password', requireAdminUi, requireCsrf, async (req, res) => {
    try {
      const row = await ownAgentRowOrFail(req);
      const next = String((req.body && req.body.new_password) || '');
      const confirm = String((req.body && req.body.new_password_confirm) || '');
      if (next !== confirm) {
        return profileRedirect(res, new Error('The new passwords do not match — your password was not changed.'), null, 'password');
      }
      if (!(await verifyOwnPassword(req, row, req.body && req.body.password))) {
        return profileRedirect(res, new Error('That current password is not correct — your password was not changed.'), null, 'password');
      }
      await chatAgents.changeAgentPassword(db, row.id, next);
      return profileRedirect(res, null,
        'Your password was changed. Use the new password from the next sign-in.', 'password');
    } catch (err) { return profileRedirect(res, err, null, 'password'); }
  });

  // ---------- two-factor handlers (Settings + My Profile) ----------
  async function twoFactorStart(req, res, back) {
    const redirect = securityRedirectFor(back);
    try {
      const row = await ownAgentRowOrFail(req);
      if (chatTwoFactor.isTwoFactorEnabled(row)) {
        return redirect(res, new Error('Two-factor authentication is already on for your account.'));
      }
      if (!(await verifyOwnPassword(req, row, req.body && req.body.password))) {
        return redirect(res, new Error('That password is not correct — 2FA setup was not started.'));
      }
      req.session.chatTwoFactorSetup = {
        agentId: Number(row.id),
        secret: chatTwoFactor.generateSecret(),
        expiresAt: Date.now() + 10 * 60 * 1000,
      };
      return res.redirect(back === 'profile' ? '/admin/profile#two-factor' : '/admin/settings#security');
    } catch (err) { return redirect(res, err); }
  }
  function twoFactorCancel(req, res, back) {
    if (req.session) delete req.session.chatTwoFactorSetup;
    return res.redirect(back === 'profile' ? '/admin/profile#two-factor' : '/admin/settings#security');
  }
  async function twoFactorConfirm(req, res, back) {
    const redirect = securityRedirectFor(back);
    try {
      const row = await ownAgentRowOrFail(req);
      const pending = req.session.chatTwoFactorSetup;
      if (!pending || Number(pending.agentId) !== Number(row.id)
        || pending.expiresAt < Date.now()) {
        return redirect(res, new Error('That setup expired. Please start again.'));
      }
      const result = await chatTwoFactor.confirmTwoFactorSetup(
        db, row.id, pending.secret, req.body && req.body.code);
      if (!result.ok) {
        return redirect(res, new Error('That code is not correct — check the app and try again. 2FA is not on yet.'));
      }
      delete req.session.chatTwoFactorSetup;
      req.session.chatTwoFactorBackupCodes = result.backupCodes;
      return redirect(res, null);
    } catch (err) { return redirect(res, err); }
  }
  async function twoFactorDisable(req, res, back) {
    const redirect = securityRedirectFor(back);
    try {
      const row = await ownAgentRowOrFail(req);
      if (!chatTwoFactor.isTwoFactorEnabled(row)) return redirect(res, null);
      if (!(req.body && req.body.confirm_disable === '1')) {
        return redirect(res, new Error('Please tick the confirmation box to turn off 2FA.'));
      }
      // Password is checked here (shop password accepted for a shop
      // sign-in); the lib re-checks the agent password, so hand it
      // a row whose check we have already proven by verifying the
      // code path with the submitted password when it matches the
      // agent row, else verify the code directly below.
      const password = String((req.body && req.body.password) || '');
      if (!(await verifyOwnPassword(req, row, password))) {
        return redirect(res, new Error('That password is not correct — 2FA is still on.'));
      }
      let agentPasswordOk = false;
      try { agentPasswordOk = await bcrypt.compare(password, row.password || ''); } catch (e) { /* shop password path */ }
      const result = agentPasswordOk
        ? await chatTwoFactor.disableTwoFactor(db, row, password, req.body && req.body.code)
        : await chatTwoFactor.verifyLoginCode(db, row, req.body && req.body.code)
          .then(async (codeResult) => {
            if (!codeResult.ok) return codeResult;
            await db.query(
              'UPDATE chat_admin_users SET two_factor_secret = NULL, two_factor_enabled = 0, '
              + 'two_factor_backup_codes = NULL, two_factor_failed_attempts = 0, '
              + 'two_factor_locked_until = NULL WHERE id = ?', [row.id]);
            return { ok: true };
          });
      if (!result.ok) {
        return redirect(res, new Error(result.error === 'locked'
          ? 'Too many wrong codes — 2FA changes are locked for 10 minutes.'
          : 'That code is not correct — 2FA is still on.'));
      }
      return redirect(res, null);
    } catch (err) { return redirect(res, err); }
  }
  async function twoFactorRegenerate(req, res, back) {
    const redirect = securityRedirectFor(back);
    try {
      const row = await ownAgentRowOrFail(req);
      if (!chatTwoFactor.isTwoFactorEnabled(row)) {
        return redirect(res, new Error('Turn on 2FA first, then you can get backup codes.'));
      }
      const password = String((req.body && req.body.password) || '');
      if (!(await verifyOwnPassword(req, row, password))) {
        return redirect(res, new Error('That password is not correct — backup codes were not changed.'));
      }
      let agentPasswordOk = false;
      try { agentPasswordOk = await bcrypt.compare(password, row.password || ''); } catch (e) { /* shop password path */ }
      let result;
      if (agentPasswordOk) {
        result = await chatTwoFactor.regenerateBackupCodes(db, row, password, req.body && req.body.code);
      } else {
        // Shop-password sign-in: same rule (password + app code,
        // never a backup code) via the login-code verifier would
        // accept a backup code, so check TOTP + lockout directly.
        const lock = chatTwoFactor.twoFactorLockState(row);
        if (lock.locked) {
          result = { ok: false, error: 'locked' };
        } else if (!chatTwoFactor.verifyTotp(row.two_factor_secret, req.body && req.body.code)) {
          const next = chatTwoFactor.nextTwoFactorFailedState(row);
          await db.query('UPDATE chat_admin_users SET two_factor_failed_attempts = ?, two_factor_locked_until = ? WHERE id = ?',
            [next.attempts, next.lockedUntil, row.id]);
          result = { ok: false, error: 'code' };
        } else {
          const backupCodes = chatTwoFactor.generateBackupCodes();
          const hashes = await chatTwoFactor.hashBackupCodes(backupCodes);
          await db.query('UPDATE chat_admin_users SET two_factor_backup_codes = ?, two_factor_failed_attempts = 0, two_factor_locked_until = NULL WHERE id = ?',
            [JSON.stringify(hashes), row.id]);
          result = { ok: true, backupCodes };
        }
      }
      if (!result.ok) {
        return redirect(res, new Error(result.error === 'locked'
          ? 'Too many wrong codes — 2FA changes are locked for 10 minutes.'
          : 'That code is not correct — backup codes were not changed.'));
      }
      req.session.chatTwoFactorBackupCodes = result.backupCodes;
      return redirect(res, null);
    } catch (err) { return redirect(res, err); }
  }
  for (const [prefix, back] of [
    ['/admin/settings/security', 'settings'],
    ['/admin/profile', 'profile'],
  ]) {
    app.post(prefix + '/two-factor/start', requireAdminUi, requireCsrf,
      (req, res) => twoFactorStart(req, res, back));
    app.post(prefix + '/two-factor/cancel', requireAdminUi, requireCsrf,
      (req, res) => twoFactorCancel(req, res, back));
    app.post(prefix + '/two-factor/confirm', requireAdminUi, requireCsrf,
      (req, res) => twoFactorConfirm(req, res, back));
    app.post(prefix + '/two-factor/disable', requireAdminUi, requireCsrf,
      (req, res) => twoFactorDisable(req, res, back));
    app.post(prefix + '/two-factor/backup-codes/regenerate', requireAdminUi, requireCsrf,
      (req, res) => twoFactorRegenerate(req, res, back));
  }

  // ---------- branding: logo + brand name (owner only) ----------
  // Settings > Branding (feat/chat-2fa-logo). File beside the app
  // in chat-uploads/branding/ under an unguessable name, served
  // publicly at /branding/<name> for the widget + login page.
  // PNG/JPG/WebP only (sniffed, max 2 MB) — no SVG (script risk).
  const brandingDir = path.join(uploadDir, 'branding');
  app.get('/branding/:name', (req, res) => {
    const name = String(req.params.name || '');
    if (!chatBranding.LOGO_NAME_RE.test(name)) return res.status(404).send('Not found');
    const ext = name.split('.').pop();
    res.setHeader('Content-Type', phase2.MIME_BY_EXT[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(brandingDir, name), (err) => {
      if (err && !res.headersSent) res.status(404).send('Not found');
    });
  });
  function brandingRedirect(res, err) {
    if (err) {
      return res.redirect('/admin/settings?error='
        + encodeURIComponent(err.message || 'That could not be saved.') + '#branding');
    }
    return res.redirect('/admin/settings?saved=1#branding');
  }
  app.post('/admin/settings/branding/name', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      await updateConfig({ brandName: req.body && req.body.brand_name });
      return brandingRedirect(res, null);
    } catch (err) { return brandingRedirect(res, err); }
  });
  app.post('/admin/settings/branding/logo', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fail = (status, message) => (wantsJson
      ? res.status(status).json({ ok: false, error: message })
      : brandingRedirect(res, new Error(message)));
    try {
      const parsed = await phase2.parseMultipart(
        req, chatBranding.LOGO_MAX_BYTES + 64 * 1024);
      if (!parsed.file || !parsed.file.data.length) {
        return fail(400, 'Please choose a logo image (PNG, JPG or WebP).');
      }
      if (parsed.file.data.length > chatBranding.LOGO_MAX_BYTES) {
        return fail(413, 'That logo is too large. Maximum size is 2 MB.');
      }
      const type = phase2.sniffFileType(parsed.file.data);
      if (!type || !chatBranding.LOGO_EXTS.includes(type.ext)) {
        return fail(400, 'Only PNG, JPG or WebP logo images can be uploaded. SVG is not accepted for safety — please export it as PNG.');
      }
      const storedName = phase2.newStoredName(type.ext);
      await fs.promises.mkdir(brandingDir, { recursive: true });
      await fs.promises.writeFile(path.join(brandingDir, storedName), parsed.file.data);
      const before = chatBranding.brandingPayload(await getConfig(true));
      const patch = { brandLogoName: storedName };
      if (parsed.fields && parsed.fields.brand_name !== undefined) {
        patch.brandName = parsed.fields.brand_name;
      }
      try {
        await updateConfig(patch);
      } catch (e) {
        try { await fs.promises.unlink(path.join(brandingDir, storedName)); } catch (e2) { /* ignore */ }
        throw e;
      }
      if (before.logoName && before.logoName !== storedName) {
        try { await fs.promises.unlink(path.join(brandingDir, before.logoName)); } catch (e) { /* ignore */ }
      }
      if (wantsJson) return res.json({ ok: true, logoUrl: '/branding/' + storedName });
      return brandingRedirect(res, null);
    } catch (err) {
      return fail(err.status || 500, err.message || 'That logo could not be saved.');
    }
  });
  app.post('/admin/settings/branding/logo/remove', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const before = chatBranding.brandingPayload(await getConfig(true));
      await updateConfig({ brandLogoName: '' });
      if (before.logoName) {
        try { await fs.promises.unlink(path.join(brandingDir, before.logoName)); } catch (e) { /* ignore */ }
      }
      return brandingRedirect(res, null);
    } catch (err) { return brandingRedirect(res, err); }
  });

  // ---------- agent avatar photos (console redesign) ----------
  // Owner can set any agent's photo; an agent can set their own.
  // Sniffed image only (magic bytes), max 2 MB, stored beside the
  // app in chat-uploads/avatars/ under an unguessable name and
  // served at /avatars/<name> (the widget shows agent avatars too,
  // so the file route is public like /uploads — the name is the
  // secret, and only the exact stored shape is ever served).
  const avatarDir = path.join(uploadDir, 'avatars');
  const AVATAR_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|gif|webp)$/;
  app.get('/avatars/:name', (req, res) => {
    const name = String(req.params.name || '');
    if (!AVATAR_NAME_RE.test(name)) return res.status(404).send('Not found');
    const ext = name.split('.').pop();
    res.setHeader('Content-Type', phase2.MIME_BY_EXT[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(avatarDir, name), (err) => {
      if (err && !res.headersSent) res.status(404).send('Not found');
    });
  });
  function canManageAvatar(req, targetId) {
    const identity = currentIdentity(req);
    return identity.isOwner
      || (identity.agentId && Number(identity.agentId) === Number(targetId));
  }
  app.post('/admin/settings/agents/:id/avatar', requireAdminUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    const fromProfile = String(req.query.from || '') === 'profile';
    const fail = (status, message) => (wantsJson
      ? res.status(status).json({ ok: false, error: message })
      : res.redirect(fromProfile
        ? '/admin/profile?error=' + encodeURIComponent(message) + '#photo'
        : '/admin/settings?error=' + encodeURIComponent(message) + '#agents'));
    try {
      if (!canManageAvatar(req, req.params.id)) {
        return fail(403, 'Only the owner, or the agent themselves, can change this photo.');
      }
      const agents = await chatAgents.listAgents(db);
      const target = agents.find((a) => a.id === Number(req.params.id));
      if (!target) return fail(404, 'Agent not found.');
      const parsed = await phase2.parseMultipart(req, 2 * 1024 * 1024 + 64 * 1024);
      if (!parsed.file || !parsed.file.data.length) {
        return fail(400, 'Please choose a photo (JPG, PNG, GIF or WebP).');
      }
      if (parsed.file.data.length > 2 * 1024 * 1024) {
        return fail(413, 'That photo is too large. Maximum size is 2 MB.');
      }
      const type = phase2.sniffFileType(parsed.file.data);
      if (!type || type.kind !== 'image') {
        return fail(400, 'Only photos (JPG, PNG, GIF or WebP) can be used as an agent avatar.');
      }
      const storedName = phase2.newStoredName(type.ext);
      await fs.promises.mkdir(avatarDir, { recursive: true });
      await fs.promises.writeFile(path.join(avatarDir, storedName), parsed.file.data);
      try {
        await db.query('UPDATE chat_admin_users SET avatar_name = ? WHERE id = ?',
          [storedName, target.id]);
      } catch (e) {
        try { await fs.promises.unlink(path.join(avatarDir, storedName)); } catch (e2) { /* ignore */ }
        throw e;
      }
      if (target.avatarName && target.avatarName !== storedName) {
        try { await fs.promises.unlink(path.join(avatarDir, target.avatarName)); } catch (e) { /* ignore */ }
      }
      await agentAvatarMap(true);
      const identity = currentIdentity(req);
      if (identity.agentId && Number(identity.agentId) === target.id) {
        identity.avatarUrl = '/avatars/' + storedName;
        storeIdentityInSession(req, identity);
        recordAgentPresence(identity);
      }
      if (wantsJson) return res.json({ ok: true, avatarUrl: '/avatars/' + storedName });
      if (fromProfile) {
        return res.redirect('/admin/profile?saved='
          + encodeURIComponent('Your photo was saved.') + '#photo');
      }
      return res.redirect('/admin/settings?saved=1#agents');
    } catch (err) {
      return fail(err.status || 500, err.message || 'That photo could not be saved.');
    }
  });
  app.post('/admin/settings/agents/:id/avatar/remove', requireAdminUi, requireCsrf, async (req, res) => {
    const fromProfile = String((req.body && req.body.from) || '') === 'profile';
    try {
      if (!canManageAvatar(req, req.params.id)) {
        return res.redirect(fromProfile
          ? '/admin/profile?error='
            + encodeURIComponent('Only the owner, or the agent themselves, can change this photo.') + '#photo'
          : '/admin/settings?error='
            + encodeURIComponent('Only the owner, or the agent themselves, can change this photo.') + '#agents');
      }
      const agents = await chatAgents.listAgents(db);
      const target = agents.find((a) => a.id === Number(req.params.id));
      if (target) {
        await db.query('UPDATE chat_admin_users SET avatar_name = NULL WHERE id = ?', [target.id]);
        if (target.avatarName) {
          try { await fs.promises.unlink(path.join(avatarDir, target.avatarName)); } catch (e) { /* ignore */ }
        }
        await agentAvatarMap(true);
      }
      if (fromProfile) {
        return res.redirect('/admin/profile?saved='
          + encodeURIComponent('Your photo was removed.') + '#photo');
      }
      return res.redirect('/admin/settings?saved=1#agents');
    } catch (err) {
      return res.redirect(fromProfile
        ? '/admin/profile?error='
          + encodeURIComponent('That photo could not be removed.') + '#photo'
        : '/admin/settings?error='
          + encodeURIComponent('That photo could not be removed.') + '#agents');
    }
  });

  // ---------- alert sounds ----------
  // Config for the console alert script (any signed-in agent: their
  // browser needs to know what to ring/play). Changing the library
  // or selections is owner-only (Settings save + upload/delete).
  app.get('/admin/sound-config.json', requireAdminUi, async (req, res) => {
    try {
      const payload = await soundConfigPayload();
      const identity = currentIdentity(req);
      res.json({ ...payload, currentAgent: { key: identity.key, name: identity.name, isOwner: identity.isOwner } });
    } catch (err) {
      res.status(500).json({ error: 'Could not load sound settings.' });
    }
  });
  app.get('/admin/sounds/file/:name', requireAdminUi, (req, res) => {
    const name = String(req.params.name || '');
    if (!chatSounds.STORED_SOUND_RE.test(name)) return res.status(404).send('Not found');
    const ext = name.split('.').pop();
    res.setHeader('Content-Type', chatSounds.AUDIO_MIME_BY_EXT[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(path.join(soundDir, name), (err) => {
      if (err && !res.headersSent) res.status(404).send('Not found');
    });
  });
  // Public copy for the customer widget: an owner-uploaded sound
  // chosen for widget/sent events must be playable on the shop
  // page, where there is no console session. The stored name is
  // 32 hex chars (unguessable) and the file is an owner-chosen
  // alert tone; the console route above stays signed-in only.
  app.get('/sounds/file/:name', (req, res) => {
    const name = String(req.params.name || '');
    if (!chatSounds.STORED_SOUND_RE.test(name)) return res.status(404).send('Not found');
    const ext = name.split('.').pop();
    res.setHeader('Content-Type', chatSounds.AUDIO_MIME_BY_EXT[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(soundDir, name), (err) => {
      if (err && !res.headersSent) res.status(404).send('Not found');
    });
  });
  app.post('/admin/settings/sounds/upload', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    const wantsJson = req.headers.accept && String(req.headers.accept).includes('application/json');
    try {
      const parsed = await phase2.parseMultipart(req, chatSounds.SOUND_MAX_BYTES + 64 * 1024);
      if (!parsed.file || !parsed.file.data.length) {
        const err = new Error('Please choose a sound file (MP3, WAV or OGG) to upload.');
        err.status = 400;
        throw err;
      }
      if (parsed.file.data.length > chatSounds.SOUND_MAX_BYTES) {
        const err = new Error('That sound is too large. Maximum size is 2 MB.');
        err.status = 413;
        throw err;
      }
      const type = chatSounds.sniffAudioType(parsed.file.data);
      if (!type) {
        const err = new Error('Only MP3, WAV and OGG sound files can be uploaded.');
        err.status = 400;
        throw err;
      }
      const storedName = chatSounds.newStoredSoundName(type.ext);
      await fs.promises.mkdir(soundDir, { recursive: true });
      await fs.promises.writeFile(path.join(soundDir, storedName), parsed.file.data);
      const name = chatSounds.cleanSoundName(parsed.fields.name || parsed.file.filename);
      let insertId = null;
      try {
        const [result] = await db.query(
          'INSERT INTO chat_sounds (name, stored_name, mime, size) VALUES (?, ?, ?, ?)',
          [name, storedName, type.mime, parsed.file.data.length]);
        insertId = result.insertId;
      } catch (e) {
        try { await fs.promises.unlink(path.join(soundDir, storedName)); } catch (e2) { /* ignore */ }
        throw e;
      }
      if (wantsJson) {
        return res.json({
          ok: true,
          sound: { id: insertId, name, selection: 'upload:' + insertId, url: '/admin/sounds/file/' + storedName },
        });
      }
      return res.redirect('/admin/settings?saved=1#sounds');
    } catch (err) {
      if (wantsJson) {
        return res.status(err.status || 500).json({ ok: false, error: err.message || 'The sound could not be uploaded.' });
      }
      return res.redirect('/admin/settings?error=' + encodeURIComponent(err.message || 'The sound could not be uploaded.'));
    }
  });
  app.post('/admin/settings/sounds/:id/delete', requireAdminUi, requireOwnerUi, requireCsrf, async (req, res) => {
    try {
      const uploaded = await listUploadedSounds();
      const target = uploaded.find((s) => s.id === Number(req.params.id));
      if (target) {
        await db.query('DELETE FROM chat_sounds WHERE id = ?', [target.id]);
        try { await fs.promises.unlink(path.join(soundDir, target.storedName)); } catch (e) { /* ignore */ }
        // If the deleted sound was selected, fall back to a default.
        const cfg = await getConfig(true);
        const patch = {};
        if (cfg.ringSound === target.selection) patch.ringSound = chatSounds.DEFAULT_RING_SOUND;
        if (cfg.messageSound === target.selection) patch.messageSound = chatSounds.DEFAULT_MESSAGE_SOUND;
        if (cfg.widgetSound === target.selection) patch.widgetSound = chatSounds.DEFAULT_WIDGET_SOUND;
        if (cfg.sentSound === target.selection) patch.sentSound = chatSounds.DEFAULT_SENT_SOUND;
        if (Object.keys(patch).length) await updateConfig(patch);
      }
      return res.redirect('/admin/settings?saved=1#sounds');
    } catch (err) {
      return res.redirect('/admin/settings?error=' + encodeURIComponent('That sound could not be deleted.'));
    }
  });

  // Stats merged into Reports (one page): old Stats links and
  // bookmarks land on Reports with the same period preserved.
  app.get('/admin/stats', requireAdminUi, (req, res) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query || {})) {
      if (typeof value === 'string') params.set(key, value);
    }
    params.set('days', req.query.days === '7' ? '7' : req.query.days === '14' ? '14' : '30');
    return res.redirect('/admin/reports?' + params.toString() + '#stats');
  });

  // ---------- 404 (professional, no Express default) ----------
  app.use((req, res) => {
    if (String(req.path || '').startsWith('/api/')) {
      return res.status(404).json({ ok: false, error: 'Not found.' });
    }
    return res.status(404).send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width, initial-scale=1">'
      + '<title>Page not found</title></head>'
      + '<body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;'
      + 'margin:60px auto;max-width:480px;padding:0 16px;text-align:center;color:#1a1a2e;">'
      + '<h1 style="font-size:22px;">Page not found</h1>'
      + '<p style="color:#5d7180;">This page does not exist or has moved.</p>'
      + '<p><a href="/admin" style="color:#2563eb;font-weight:600;">Go to the chat console</a></p>'
      + '</body></html>');
  });

  // ---------- error handler ----------
  app.use((err, req, res, next) => {
    console.error('Chat service error:', err);
    if (String(req.path || '').startsWith('/api/')) {
      // Body-parser refusals (oversized / malformed JSON) are the
      // customer's to fix — say so plainly instead of a bare 500.
      if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'That message is too long. Please shorten it and try again.' });
      }
      if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'The message could not be read. Please try again.' });
      }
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

module.exports = { createApp, chatPartialFragment, renderChatPage, getServer: () => chatServer, DEFAULT_ALLOWED_ORIGINS, allowedOriginsFromEnv };
