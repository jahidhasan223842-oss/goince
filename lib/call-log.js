// Call log (fix/call-features) — helpers for the phone-confirmation queue.
//
// The Admin > Calls & Activity phone queue used to be read-only: an admin
// could only call the number and then mark the order confirmed from the
// order page. This module holds the pure logic for the new call features
// so it can be unit-tested without a live MySQL:
//
//   * CALL_OUTCOMES — the exact outcome values stored in `call_attempts`.
//   * validateCallAttempt() — outcome / note / callback validation.
//   * waitingLabel() / isWaitingLong() — the queue "Waiting" column
//     (rows waiting more than 48 hours get the "waiting long" highlight).
//   * confirmationRate() — the stats-strip math (null when the
//     denominator is 0, so the page shows "—" instead of a fake number).
//   * whatsappOrderLink() — the wa.me link for a queue row / order page:
//     digits-only, leading 0 -> 880, exactly like the floating WhatsApp
//     button (lib/whatsapp.js toWhatsAppPhone); null when the phone has
//     fewer than 10 digits, so no broken link is ever rendered.
//
// The table itself is created on boot in server.js (CREATE TABLE IF NOT
// EXISTS call_attempts, same pattern as order_notes / order_status_history).
// Nothing here ever sends an SMS or a WhatsApp message: the queue's
// "Send SMS" button stays disabled until an SMS provider is configured
// (see SMS_NOT_CONFIGURED below), and the WhatsApp button is only a
// wa.me link that opens the customer's WhatsApp app.
'use strict';

const { toWhatsAppPhone } = require('./whatsapp');

// The exact outcome values stored in call_attempts.outcome. Keep in sync
// with the outcome <select> in views/admin/activity.ejs and
// views/admin/order-details.ejs.
const CALL_OUTCOMES = [
  'confirmed',
  'no_answer',
  'busy',
  'wrong_number',
  'callback',
  'cancelled_by_customer',
  'other',
];

const CALL_OUTCOME_LABELS = {
  confirmed: 'Confirmed',
  no_answer: 'No answer',
  busy: 'Busy',
  wrong_number: 'Wrong number',
  callback: 'Callback requested',
  cancelled_by_customer: 'Cancelled by customer',
  other: 'Other',
};

// Queue rows waiting more than this long get the "waiting long" highlight.
const WAITING_LONG_MS = 48 * 60 * 60 * 1000;

// SMS follow-up on the queue is prepared but disabled: no SMS provider is
// configured, so the button must never send. Same wording shape as
// lib/sms.js SMS_NOT_CONFIGURED, pointing at the Settings screen.
const SMS_NOT_CONFIGURED = 'SMS not configured — add provider keys in Settings → Messages';

// The prefilled WhatsApp message for a queue row / order page. English,
// no price and no promise — just who is calling and about which order.
function whatsappOrderMessage(orderId) {
  return 'Hi, this is Goince about your order #' + orderId + '.';
}

// wa.me link for an order, or null when the phone is too short to be a
// real number (fewer than 10 digits) — the button is not rendered then.
function whatsappOrderLink(phone, orderId) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  return 'https://wa.me/' + toWhatsAppPhone(phone) +
    '?text=' + encodeURIComponent(whatsappOrderMessage(orderId));
}

// Validate a log-call form submission. Returns { ok: true, value } with
// the normalised values, or { ok: false, error } with one of the error
// codes the route maps to a redirect (?err=...).
//   - outcome must be one of CALL_OUTCOMES.
//   - note is optional, trimmed, at most 255 characters (the column size).
//   - callback_at is optional; when given it must parse as a date.
function validateCallAttempt(body) {
  const outcome = String((body && body.outcome) || '').trim();
  if (!CALL_OUTCOMES.includes(outcome)) {
    return { ok: false, error: 'invalid-outcome' };
  }
  const note = String((body && body.note) || '').trim().slice(0, 255);
  const rawCallback = String((body && body.callback_at) || '').trim();
  let callbackAt = null;
  if (rawCallback) {
    const parsed = new Date(rawCallback);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: 'bad-callback' };
    }
    callbackAt = parsed;
  }
  return { ok: true, value: { outcome, note: note || null, callbackAt } };
}

// "Waiting" column label for an order placed at `createdAt`, seen at
// `now` (defaults to now). Examples: "less than 1 hour", "5 hours",
// "2 days". Never a fake precision: hours round down, days round down.
function waitingLabel(createdAt, now) {
  const then = new Date(createdAt).getTime();
  const at = (now ? new Date(now) : new Date()).getTime();
  if (Number.isNaN(then) || Number.isNaN(at)) return '—';
  const ms = Math.max(0, at - then);
  const hours = Math.floor(ms / (60 * 60 * 1000));
  if (hours < 1) return 'less than 1 hour';
  if (hours < 24) return hours + (hours === 1 ? ' hour' : ' hours');
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? ' day' : ' days');
}

// True when the order has been waiting more than 48 hours.
function isWaitingLong(createdAt, now) {
  const then = new Date(createdAt).getTime();
  const at = (now ? new Date(now) : new Date()).getTime();
  if (Number.isNaN(then) || Number.isNaN(at)) return false;
  return (at - then) > WAITING_LONG_MS;
}

// Confirmation rate for the stats strip: confirmed / (confirmed +
// still waiting) over the last 30 days, as a whole-number percentage.
// Returns null when the denominator is 0 — the page shows "—" then,
// never a made-up 0% or 100%.
function confirmationRate(confirmed, stillWaiting) {
  const c = Number(confirmed) || 0;
  const w = Number(stillWaiting) || 0;
  if (c + w <= 0) return null;
  return Math.round((c / (c + w)) * 100);
}

// Aggregate one page of call_attempts rows (newest first) per order:
// tries, last outcome, and the latest future callback time (or null).
// `rows` are raw call_attempts rows; `now` defaults to now.
function summarizeAttempts(rows, now) {
  const at = (now ? new Date(now) : new Date()).getTime();
  const byOrder = {};
  for (const r of rows || []) {
    const id = Number(r.order_id);
    if (!id) continue;
    if (!byOrder[id]) byOrder[id] = { tries: 0, lastOutcome: null, nextCallbackAt: null };
    const s = byOrder[id];
    s.tries += 1;
    // Rows arrive newest first, so the first outcome seen is the latest.
    if (!s.lastOutcome) s.lastOutcome = r.outcome;
    if (r.callback_at) {
      const cb = new Date(r.callback_at).getTime();
      if (!Number.isNaN(cb) && cb > at) {
        if (!s.nextCallbackAt || cb > new Date(s.nextCallbackAt).getTime()) {
          s.nextCallbackAt = r.callback_at;
        }
      }
    }
  }
  return byOrder;
}

module.exports = {
  CALL_OUTCOMES,
  CALL_OUTCOME_LABELS,
  WAITING_LONG_MS,
  SMS_NOT_CONFIGURED,
  whatsappOrderMessage,
  whatsappOrderLink,
  validateCallAttempt,
  waitingLabel,
  isWaitingLong,
  confirmationRate,
  summarizeAttempts,
};
