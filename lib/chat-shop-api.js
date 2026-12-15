// Shop-side chat API (feat/chat-full-setup-phase-2).
//
// Two endpoints, both designed so the chat service NEVER queries
// the shop DB (delta -> shop MySQL is firewall-blocked):
//
// 1. GET /api/chat/context (customer's own browser, shop session):
//    returns a short-lived HMAC-signed token carrying what the chat
//    console may know about this visitor — country/city from the
//    shop's GeoIP database and, only when signed in, their account
//    name + profile-photo path + recent orders
//    (number/date/total/status). The widget carries the token to
//    the chat service, which verifies the signature with the shared
//    CHAT_SERVICE_SECRET before trusting any of it. A visitor only
//    ever receives their OWN token, so nobody can present another
//    customer's name/photo: identity comes from the shop session +
//    the signed-in user's own row, never from client input.
//
// 2. POST /api/chat/email-webhook (Phase 3, chat service -> shop,
//    shared secret): away-alert + transcript payloads in, email out
//    through the shop mailer (config/email.js) — the chat service
//    has no mail credentials of its own. Gated on mailer config:
//    until EMAIL_USER/EMAIL_PASS are set, it answers
//    { ok: false, reason: 'email-not-configured' } and sends
//    nothing. CSRF-exempt in server.js like order-status; the
//    secret is the guard.
//
// 3. POST /api/chat/knowledge (chat service -> shop, shared
//    secret): the live website facts the chat auto-reply engine
//    answers from — published products (name/price/stock/free
//    delivery/link), delivery charges + day windows, active
//    payment methods + COD switch, contact phone/email/address
//    and the 24h return policy. Read-only, secret-guarded and
//    rate-limited like order-status; the chat service caches it
//    briefly, so prices/stock stay current without a query per
//    customer message. Nothing here is customer data.
//
// 4. POST /api/chat/order-status (chat service -> shop, shared
//    secret header): order number + phone in, status + delivery
//    estimate out — ONLY on an exact order+phone match. Every
//    other outcome (wrong phone, no such order, bad input) returns
//    the identical { found: false }, so order numbers cannot be
//    enumerated. Rate-limited per IP here as well as in the chat
//    service. CSRF-exempt in server.js because it is
//    server-to-server with no session — the secret is the guard,
//    exactly like the payment-gateway callbacks.
//
// No new shop dependency (NPM Install is broken on the shop host):
// crypto + the existing GeoIP / delivery-settings / phone helpers.
'use strict';

const crypto = require('crypto');
const geoip = require('./visitor-geoip');
const pd = require('./product-delivery-settings');
const { normalizeBdPhone, isValidBdPhone } = require('./bd-phone');

const CONTEXT_TOKEN_TTL_MS = 30 * 60 * 1000;

// base64url(JSON) + '.' + hex(HMAC-SHA256) — the chat service
// verifies with the identical scheme (chat-service/lib/chat-phase2.js).
function signContextToken(payload, secret, nowMs) {
  if (!secret) return null;
  const body = { ...(payload || {}), exp: (nowMs || Date.now()) + CONTEXT_TOKEN_TTL_MS };
  const payloadPart = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadPart).digest('hex');
  return payloadPart + '.' + sig;
}

// A customer profile photo is only ever a shop-uploads image path
// (routes/auth.js writes /uploads/customer-photo-<id>-<ts>.webp).
// The token carries the RELATIVE path only; the chat service
// re-validates the same shape and builds the absolute URL from its
// own configured shop origin, so a stored value can never point the
// console at an external/tracking image. Anything else (absolute
// URL, protocol-relative, traversal, query, non-image) is dropped.
const CUSTOMER_PHOTO_PATH_RE = /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*\.(webp|jpg|jpeg|png|gif)$/i;
function cleanCustomerPhotoPath(value) {
  const path = String(value == null ? '' : value).trim();
  if (!path || path.length > 255 || path.includes('..')) return null;
  return CUSTOMER_PHOTO_PATH_RE.test(path) ? path : null;
}

function secretsMatch(provided, expected) {
  if (!expected || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Delivery estimate text for an order, from the SAME Settings ->
// Delivery day windows the whole site follows. Delivered/cancelled
// orders get an honest closing line instead of an estimate.
function orderEstimate(order, settings) {
  const status = String((order && order.status) || '');
  if (/delivered/i.test(status)) return 'Delivered — thank you for shopping with Goince!';
  if (/cancel/i.test(status)) return 'This order was cancelled.';
  const norm = pd.normalizeProductDeliverySettings(settings || {});
  const zone = String((order && order.delivery_zone) || '').toLowerCase();
  if (zone.includes('inside')) {
    return 'Estimated delivery: ' + pd.deliveryZoneWindow(norm, 'inside_dhaka') + ' (inside Dhaka)';
  }
  if (zone.includes('outside')) {
    return 'Estimated delivery: ' + pd.deliveryZoneWindow(norm, 'outside_dhaka') + ' (outside Dhaka)';
  }
  return 'Estimated delivery: ' + pd.deliveryDaysText(norm);
}


// ---------- Phase 3 email builders (pure, unit-tested) ----------
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function cleanLine(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max || 200);
}
function validEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
// Only an http(s) console link is ever put in an email.
function safeConsoleUrl(value) {
  const url = String(value || '').trim();
  return /^https?:\/\/[^\s"'<>]+$/.test(url) ? url.slice(0, 500) : null;
}

function buildAwayAlertEmail(payload) {
  const b = payload || {};
  const shopName = cleanLine(b.shopName, 80) || 'Goince';
  const name = cleanLine(b.customerName, 80) || 'Guest';
  const phone = cleanLine(b.customerPhone, 32);
  const preview = String(b.preview || '').trim().slice(0, 500);
  const link = safeConsoleUrl(b.consoleUrl);
  const subject = 'New chat message at ' + shopName + ' — ' + name;
  const textLines = [
    'A customer sent a chat message while nobody was in the chat console.',
    '',
    'Customer: ' + name,
  ];
  if (phone) textLines.push('Phone: ' + phone);
  textLines.push('', 'Message:', preview || '(no text)');
  if (link) textLines.push('', 'Open the conversation: ' + link);
  textLines.push('', '— ' + shopName + ' live chat');
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#16161a;">'
    + '<p>A customer sent a chat message while nobody was in the chat console.</p>'
    + '<p><strong>Customer:</strong> ' + escapeHtml(name) + '</p>'
    + (phone ? '<p><strong>Phone:</strong> ' + escapeHtml(phone) + '</p>' : '')
    + '<p><strong>Message:</strong></p>'
    + '<blockquote style="margin:0;padding:10px 14px;background:#f7f7fa;border-left:4px solid #e8a20b;">'
    + escapeHtml(preview || '(no text)') + '</blockquote>'
    + (link ? '<p><a href="' + escapeHtml(link) + '">Open the conversation</a></p>' : '')
    + '<p style="color:#52525c;">— ' + escapeHtml(shopName) + ' live chat</p></div>';
  return { subject, text: textLines.join('\n'), html };
}

function transcriptTime(value) {
  const d = value ? new Date(value) : null;
  if (!d || isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka', day: '2-digit', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(d);
  } catch (e) { return d.toISOString().slice(0, 16).replace('T', ' '); }
}

function buildTranscriptEmail(payload) {
  const b = payload || {};
  const shopName = cleanLine(b.shopName, 80) || 'Goince';
  const name = cleanLine(b.customerName, 80) || 'Guest';
  // Defence in depth: internal notes are dropped here too, even
  // though the chat service already excludes them.
  const messages = (Array.isArray(b.messages) ? b.messages : [])
    .filter((m) => m && m.sender !== 'note')
    .slice(-100)
    .map((m) => ({
      label: cleanLine(m.label, 80) || shopName,
      text: String(m.text || '').slice(0, 1000),
      at: transcriptTime(m.createdAt),
    }));
  const subject = 'Your chat with ' + shopName;
  const textLines = ['Hi ' + name + ',', '', 'Here is a copy of your chat with ' + shopName + ':', ''];
  if (b.truncated) textLines.push('(Showing the most recent messages.)', '');
  for (const m of messages) {
    textLines.push('[' + m.at + '] ' + m.label + ': ' + m.text);
  }
  textLines.push('', 'Thank you for chatting with ' + shopName + '!');
  const rows = messages.map((m) =>
    '<p style="margin:0 0 10px;"><span style="color:#888888;font-size:12px;">[' + escapeHtml(m.at) + ']</span> '
    + '<strong>' + escapeHtml(m.label) + ':</strong> ' + escapeHtml(m.text) + '</p>').join('');
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#16161a;">'
    + '<p>Hi ' + escapeHtml(name) + ',</p>'
    + '<p>Here is a copy of your chat with ' + escapeHtml(shopName) + ':</p>'
    + (b.truncated ? '<p style="color:#52525c;">(Showing the most recent messages.)</p>' : '')
    + rows
    + '<p>Thank you for chatting with ' + escapeHtml(shopName) + '!</p></div>';
  return { subject, text: textLines.join('\n'), html };
}

// Ticket reply (tawk parity PR 1): an agent replies to a ticket
// by email when the chat is closed. Same secret-guarded webhook,
// same mailer gate — nothing sends until EMAIL_USER/EMAIL_PASS.
function buildTicketReplyEmail(payload) {
  const b = payload || {};
  const shopName = cleanLine(b.shopName, 80) || 'Goince';
  const name = cleanLine(b.customerName, 80) || 'Guest';
  const agent = cleanLine(b.agentName, 80) || shopName;
  const message = String(b.message || '').trim().slice(0, 2000);
  const ticketId = parseInt(b.ticketId, 10);
  const subject = 'Reply from ' + shopName
    + (Number.isFinite(ticketId) && ticketId > 0 ? ' — ticket #' + ticketId : '');
  const textLines = [
    'Hi ' + name + ',', '',
    message || '(no text)', '',
    '— ' + agent + ', ' + shopName,
    'You can also reply in the live chat at goince.com.',
  ];
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#16161a;">'
    + '<p>Hi ' + escapeHtml(name) + ',</p>'
    + '<p>' + escapeHtml(message || '(no text)').replace(/\n/g, '<br>') + '</p>'
    + '<p>— ' + escapeHtml(agent) + ', ' + escapeHtml(shopName) + '</p>'
    + '<p style="color:#52525c;">You can also reply in the live chat at goince.com.</p></div>';
  return { subject, text: textLines.join('\n'), html };
}

// createChatShopApi(db, options): db is the shop pool (config/db in
// production, a stub in tests). options.secret defaults to
// CHAT_SERVICE_SECRET; options.geoLookup defaults to the real
// GeoIP lookup (injectable for tests).
function createChatShopApi(db, options) {
  const opts = options || {};
  const secret = () => (opts.secret !== undefined ? opts.secret : (process.env.CHAT_SERVICE_SECRET || ''));
  const geoLookup = opts.geoLookup || geoip.lookupIp;
  // Phase 3 mailer (injectable for tests; defaults to the real
  // shop mailer, which is gated on EMAIL_USER/EMAIL_PASS).
  const mailer = opts.mailer || require('../config/email');

  // GET /api/chat/context — the signed-in customer's own context,
  // signed for the chat service. Guests get country/city only.
  async function contextHandler(req, res) {
    try {
      if (!secret()) return res.json({ token: null });
      const geo = geoLookup(req.ip) || {};
      const payload = {
        userId: null,
        customerName: null,
        customerPhotoUrl: null,
        country: geo.countryName || null,
        countryCode: geo.countryCode || null,
        city: geo.city || null,
        orders: [],
      };
      const userId = req.session && req.session.userId ? Number(req.session.userId) : null;
      if (userId) {
        payload.userId = userId;
        payload.customerName = (req.session && req.session.userName) || null;
        try {
          const [rows] = await db.query(
            `SELECT id, total_amount, status, created_at
               FROM orders WHERE user_id = ?
              ORDER BY created_at DESC, id DESC LIMIT 5`,
            [userId]);
          payload.orders = (rows || []).map((o) => ({
            id: Number(o.id),
            date: o.created_at ? new Date(o.created_at).toISOString().slice(0, 10) : null,
            total: Number(o.total_amount),
            status: String(o.status || 'Pending'),
          }));
        } catch (e) { /* orders are a bonus — identity still signs */ }
        // Account identity is read FRESH from the signed-in user's
        // own row, so a name/photo change (or photo removal) shows
        // in chat on the next token instead of waiting for re-login.
        // The session copies are only a fallback when the row cannot
        // be read; a row that says "no photo" wins over a stale
        // session photo. Only this user's row is ever read.
        let user = null;
        try {
          const [[row]] = await db.query(
            'SELECT name, photo_url FROM users WHERE id = ?', [userId]);
          user = row || null;
        } catch (e) {
          try {
            const [[row]] = await db.query('SELECT name FROM users WHERE id = ?', [userId]);
            user = row || null;
          } catch (e2) { user = null; }
        }
        if (user) {
          if (user.name) payload.customerName = String(user.name);
          payload.customerPhotoUrl = cleanCustomerPhotoPath(user.photo_url);
        } else {
          payload.customerPhotoUrl = cleanCustomerPhotoPath(
            req.session && req.session.userPhotoUrl);
        }
      }
      res.setHeader('Cache-Control', 'no-store');
      // countryCode rides plain too (the visitor's OWN country
      // only) so the widget can apply the owner's show/hide-by-
      // country rule before any chat exists. Everything else
      // stays inside the signed token.
      return res.json({
        token: signContextToken(payload, secret()),
        countryCode: payload.countryCode || null,
      });
    } catch (err) {
      return res.json({ token: null });
    }
  }

  // POST /api/chat/order-status — chat service only (shared secret).
  // NOTE: every lookup arrives from the CHAT SERVICE's IP (it calls
  // us server-to-server), so this bucket is shared by ALL customers
  // — it is only a runaway-loop backstop (the chat service enforces
  // the real per-customer 5/10min limit, and the shared secret
  // gates the endpoint). At 30/10min a busy spell would have made
  // order lookup fail for everyone (fix/chat-www-cors).
  const attempts = new Map(); // ip -> {count, resetAt}
  function orderStatusAllowed(ip) {
    const now = Date.now();
    const entry = attempts.get(ip);
    if (!entry || now >= entry.resetAt) {
      attempts.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
      return true;
    }
    if (entry.count >= 300) return false;
    entry.count += 1;
    return true;
  }

  async function orderStatusHandler(req, res) {
    try {
      if (!secretsMatch(req.headers['x-chat-service-secret'], secret())) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      if (!orderStatusAllowed(String(req.ip || 'unknown'))) {
        return res.status(429).json({ found: false });
      }
      const orderId = parseInt(String((req.body && (req.body.orderNumber || req.body.order_number)) || '').replace(/\D/g, ''), 10);
      const phone = normalizeBdPhone(req.body && req.body.phone);
      if (!Number.isFinite(orderId) || orderId <= 0 || !isValidBdPhone(phone)) {
        return res.json({ found: false });
      }
      let order = null;
      try {
        const [[row]] = await db.query(
          'SELECT id, phone, status, delivery_zone, created_at FROM orders WHERE id = ?',
          [orderId]);
        order = row || null;
      } catch (e) {
        // delivery_zone column may not exist on an old DB.
        const [[row]] = await db.query(
          'SELECT id, phone, status, created_at FROM orders WHERE id = ?',
          [orderId]);
        order = row || null;
      }
      // Exact order + phone match only; identical answer otherwise.
      if (!order || normalizeBdPhone(order.phone) !== phone) {
        return res.json({ found: false });
      }
      let settings = {};
      try {
        const keys = pd.PRODUCT_DELIVERY_SETTING_KEYS;
        const [rows] = await db.query(
          `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${keys.map(() => '?').join(',')})`,
          keys);
        for (const r of rows || []) settings[r.setting_key] = r.setting_value;
      } catch (e) { settings = {}; }
      return res.json({
        found: true,
        order: {
          id: Number(order.id),
          status: String(order.status || 'Pending'),
          estimate: orderEstimate(order, settings),
          placedAt: order.created_at ? new Date(order.created_at).toISOString().slice(0, 10) : null,
        },
      });
    } catch (err) {
      console.error('Chat shop API order-status error:', err);
      return res.json({ found: false });
    }
  }

  // POST /api/chat/email-webhook — chat service only (shared
  // secret, timing-safe compare, rate-limited per IP). One endpoint,
  // `type` field: 'away-alert' | 'transcript' | 'ticket-reply'.
  // A forged/wrong-secret
  // call sends nothing and gets 401. When the mailer is not
  // configured it answers 200 { ok: false, reason:
  // 'email-not-configured' } — the chat flow never errors on email.
  const emailAttempts = new Map(); // ip -> {count, resetAt}
  function emailWebhookAllowed(ip) {
    const now = Date.now();
    const entry = emailAttempts.get(ip);
    if (!entry || now >= entry.resetAt) {
      emailAttempts.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
      return true;
    }
    if (entry.count >= 120) return false;
    entry.count += 1;
    return true;
  }

  async function emailWebhookHandler(req, res) {
    try {
      if (!emailWebhookAllowed(String(req.ip || 'unknown'))) {
        return res.status(429).json({ ok: false, error: 'Too many requests' });
      }
      if (!secretsMatch(req.headers['x-chat-service-secret'], secret())) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const body = req.body || {};
      const type = body.type;
      if (type !== 'away-alert' && type !== 'transcript' && type !== 'ticket-reply') {
        return res.status(400).json({ ok: false, error: 'Unknown email type' });
      }
      const to = validEmail(body.to);
      if (!to) return res.status(400).json({ ok: false, error: 'A valid recipient email is needed' });
      if (!mailer.isEmailConfigured()) {
        return res.json({ ok: false, reason: 'email-not-configured' });
      }
      const built = type === 'away-alert' ? buildAwayAlertEmail(body)
        : type === 'ticket-reply' ? buildTicketReplyEmail(body)
          : buildTranscriptEmail(body);
      const sent = await mailer.sendMail(to, built.subject, built.text, built.html);
      if (!sent || !sent.ok) {
        return res.json({ ok: false, reason: 'send-failed', error: (sent && sent.error) || 'Email could not be sent' });
      }
      return res.json({ ok: true });
    } catch (err) {
      console.error('Chat shop API email-webhook error:', err);
      return res.json({ ok: false, reason: 'send-failed' });
    }
  }

  // POST /api/chat/knowledge — chat service only (shared secret).
  // Every fact below is read live from the shop DB at request time;
  // the chat service caches the answer for about a minute. Column
  // fallbacks keep an older DB (no slug/free_shipping/status yet)
  // answering with the columns it has instead of failing.
  const knowledgeAttempts = new Map(); // ip -> {count, resetAt}
  function knowledgeAllowed(ip) {
    const now = Date.now();
    const entry = knowledgeAttempts.get(ip);
    if (!entry || now >= entry.resetAt) {
      knowledgeAttempts.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
      return true;
    }
    if (entry.count >= 600) return false;
    entry.count += 1;
    return true;
  }

  async function knowledgeHandler(req, res) {
    try {
      if (!secretsMatch(req.headers['x-chat-service-secret'], secret())) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      if (!knowledgeAllowed(String(req.ip || 'unknown'))) {
        return res.status(429).json({ ok: false, error: 'Too many requests' });
      }
      // Published, not-scheduled products only — the same visibility
      // rule as the shop pages (routes/shop.js VISIBLE_PRODUCT_SQL).
      let productRows = null;
      try {
        const [rows] = await db.query(
          `SELECT id, name, price, compare_at_price, stock, slug, brand, tags,
                  free_shipping, delivery_time
             FROM products
            WHERE (status IS NULL OR status = 'published')
              AND (scheduled_at IS NULL OR scheduled_at <= NOW())
            ORDER BY id ASC LIMIT 500`);
        productRows = rows;
      } catch (e) {
        try {
          const [rows] = await db.query(
            'SELECT id, name, price, compare_at_price, stock FROM products ORDER BY id ASC LIMIT 500');
          productRows = rows;
        } catch (e2) { productRows = null; }
      }
      if (!productRows) {
        // Products are the core of the knowledge; without them the
        // chat bot must say "could not answer", never guess.
        return res.json({ ok: false, reason: 'products-unavailable' });
      }
      const products = productRows.map((p) => ({
        id: Number(p.id),
        name: String(p.name || ''),
        price: Number(p.price),
        compareAtPrice: p.compare_at_price === null || p.compare_at_price === undefined
          ? null : Number(p.compare_at_price),
        stock: p.stock === null || p.stock === undefined ? null : Number(p.stock),
        freeDelivery: !!Number(p.free_shipping || 0),
        deliveryTime: p.delivery_time ? String(p.delivery_time) : null,
        brand: p.brand ? String(p.brand) : null,
        tags: p.tags ? String(p.tags) : null,
        url: '/product/' + Number(p.id),
      })).filter((p) => p.id > 0 && p.name && Number.isFinite(p.price));

      const settingKeys = [
        'shop_phone', 'shop_email', 'shop_address', 'footer_hours',
        'delivery_charge_inside', 'delivery_charge_outside',
        'checkout_cod_allowed',
        ...pd.PRODUCT_DELIVERY_SETTING_KEYS,
      ];
      const settings = {};
      try {
        const [rows] = await db.query(
          `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${settingKeys.map(() => '?').join(',')})`,
          settingKeys);
        for (const r of rows || []) settings[r.setting_key] = r.setting_value;
      } catch (e) { /* defaults below */ }
      const num = (v, fallback) => {
        const n = parseFloat(v);
        return Number.isFinite(n) && n >= 0 ? n : fallback;
      };
      let inside = num(settings.delivery_charge_inside, 60);
      let outside = num(settings.delivery_charge_outside, 120);
      // Delivery Zones (Admin > Delivery Zones) are what checkout
      // actually charges; a zone row wins over the settings charge.
      try {
        const [zones] = await db.query(
          'SELECT slug, charge FROM delivery_zones WHERE is_active = 1');
        for (const z of zones || []) {
          if (z.slug === 'inside_dhaka') inside = num(z.charge, inside);
          if (z.slug === 'outside_dhaka') outside = num(z.charge, outside);
        }
      } catch (e) { /* settings charges stand */ }
      const norm = pd.normalizeProductDeliverySettings(settings);
      const vm = pd.viewModel(norm);

      let methods = [];
      try {
        const [rows] = await db.query(
          'SELECT method_name, number, payment_type FROM payment_methods WHERE is_active = 1 ORDER BY sort_order, id');
        methods = (rows || []).map((m) => ({
          name: String(m.method_name || ''),
          number: m.number ? String(m.number) : null,
          type: m.payment_type ? String(m.payment_type) : null,
        })).filter((m) => m.name);
      } catch (e) { methods = []; }

      return res.json({
        ok: true,
        shopName: 'Goince',
        products,
        delivery: {
          inside,
          outside,
          daysText: pd.deliveryDaysText(norm),
          insideDays: pd.deliveryZoneWindow(norm, 'inside_dhaka'),
          outsideDays: pd.deliveryZoneWindow(norm, 'outside_dhaka'),
          insideMin: vm.insideMin,
          insideMax: vm.insideMax,
          outsideMin: vm.outsideMin,
          outsideMax: vm.outsideMax,
        },
        payment: {
          // Same default as checkout settings: COD allowed unless
          // the owner turned it off (lib/checkout-settings.js).
          cod: String(settings.checkout_cod_allowed ?? '1') === '1',
          methods,
        },
        contact: {
          phone: settings.shop_phone ? String(settings.shop_phone) : null,
          email: settings.shop_email ? String(settings.shop_email) : null,
          address: settings.shop_address ? String(settings.shop_address) : null,
          hoursText: settings.footer_hours ? String(settings.footer_hours) : null,
        },
        returnPolicy: {
          hours: 24,
          text: 'If you receive a defective or wrong product, let us know within 24 hours of delivery and we will arrange a replacement or refund.',
        },
      });
    } catch (err) {
      console.error('Chat shop API knowledge error:', err);
      return res.json({ ok: false, reason: 'knowledge-unavailable' });
    }
  }

  return { contextHandler, orderStatusHandler, emailWebhookHandler, knowledgeHandler };
}

module.exports = {
  CONTEXT_TOKEN_TTL_MS,
  signContextToken,
  cleanCustomerPhotoPath,
  secretsMatch,
  orderEstimate,
  escapeHtml,
  buildAwayAlertEmail,
  buildTranscriptEmail,
  buildTicketReplyEmail,
  createChatShopApi,
};
