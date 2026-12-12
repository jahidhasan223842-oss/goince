// Shop-side chat API (feat/chat-full-setup-phase-2).
//
// Two endpoints, both designed so the chat service NEVER queries
// the shop DB (delta -> shop MySQL is firewall-blocked):
//
// 1. GET /api/chat/context (customer's own browser, shop session):
//    returns a short-lived HMAC-signed token carrying what the chat
//    console may know about this visitor — country/city from the
//    shop's GeoIP database and, only when signed in, their name +
//    recent orders (number/date/total/status). The widget carries
//    the token to the chat service, which verifies the signature
//    with the shared CHAT_SERVICE_SECRET before trusting any of it.
//    A visitor only ever receives their OWN token.
//
// 2. POST /api/chat/order-status (chat service -> shop, shared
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

// createChatShopApi(db, options): db is the shop pool (config/db in
// production, a stub in tests). options.secret defaults to
// CHAT_SERVICE_SECRET; options.geoLookup defaults to the real
// GeoIP lookup (injectable for tests).
function createChatShopApi(db, options) {
  const opts = options || {};
  const secret = () => (opts.secret !== undefined ? opts.secret : (process.env.CHAT_SERVICE_SECRET || ''));
  const geoLookup = opts.geoLookup || geoip.lookupIp;

  // GET /api/chat/context — the signed-in customer's own context,
  // signed for the chat service. Guests get country/city only.
  async function contextHandler(req, res) {
    try {
      if (!secret()) return res.json({ token: null });
      const geo = geoLookup(req.ip) || {};
      const payload = {
        userId: null,
        customerName: null,
        country: geo.countryName || null,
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
          if (!payload.customerName) {
            const [[user]] = await db.query('SELECT name FROM users WHERE id = ?', [userId]);
            if (user && user.name) payload.customerName = String(user.name);
          }
        } catch (e) { /* orders are a bonus — country still signs */ }
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ token: signContextToken(payload, secret()) });
    } catch (err) {
      return res.json({ token: null });
    }
  }

  // POST /api/chat/order-status — chat service only (shared secret).
  const attempts = new Map(); // ip -> {count, resetAt}
  function orderStatusAllowed(ip) {
    const now = Date.now();
    const entry = attempts.get(ip);
    if (!entry || now >= entry.resetAt) {
      attempts.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
      return true;
    }
    if (entry.count >= 30) return false;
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

  return { contextHandler, orderStatusHandler };
}

module.exports = {
  CONTEXT_TOKEN_TTL_MS,
  signContextToken,
  secretsMatch,
  orderEstimate,
  createChatShopApi,
};
