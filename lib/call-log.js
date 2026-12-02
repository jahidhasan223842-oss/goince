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
//   * relativeTimeAgo() — short "18 h ago" / "2 d ago" for the card's
//     placed + last-call lines.
//   * summarizeAttempts() — tries / last outcome / next callback /
//     answered (ANSWERED_OUTCOMES: confirmed + callback +
//     cancelled_by_customer + other — the customer picked up).
//   * groupAttemptDetails() / mergeTimeline() — the card panel's
//     "Who has tried" list and the merged Everything / Calls timeline.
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
  // "Will pay later" (not "Callback requested"): the customer said they
  // will pay later and asked to be called back — the queue card shows
  // this as the last-outcome / status pill ("Will pay later · 1 call").
  // Kept in sync with the outcome <select> in views/admin/activity.ejs
  // and views/admin/order-details.ejs.
  callback: 'Will pay later',
  cancelled_by_customer: 'Cancelled by customer',
  other: 'Other',
};

// "Answered" for the queue card's "Before you call" stats: the attempts
// where the customer actually picked up the phone. A callback, a
// cancellation and an "other" outcome all mean somebody answered — only
// no_answer / busy / wrong_number mean nobody picked up. Documented in
// the PR body (fix/call-queue-cards); tested in
// scripts/test-call-queue-cards.js.
const ANSWERED_OUTCOMES = ['confirmed', 'callback', 'cancelled_by_customer', 'other'];

function isAnsweredOutcome(outcome) {
  return ANSWERED_OUTCOMES.includes(String(outcome || ''));
}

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

// Short relative time ("just now", "45 min ago", "18 h ago", "2 d ago")
// for the queue card ("placed 1 d ago", "last 18 h ago"). Never a fake
// precision: minutes / hours / days round down.
function relativeTimeAgo(date, now) {
  const then = new Date(date).getTime();
  const at = (now ? new Date(now) : new Date()).getTime();
  if (Number.isNaN(then) || Number.isNaN(at)) return '—';
  const ms = Math.max(0, at - then);
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + (mins === 1 ? ' min ago' : ' mins ago');
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + (hours === 1 ? ' h ago' : ' h ago');
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? ' d ago' : ' d ago');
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
// tries, last outcome, the latest future callback time (or null), and
// `answered` — how many attempts the customer picked up (see
// ANSWERED_OUTCOMES above). `rows` are raw call_attempts rows; `now`
// defaults to now.
function summarizeAttempts(rows, now) {
  const at = (now ? new Date(now) : new Date()).getTime();
  const byOrder = {};
  for (const r of rows || []) {
    const id = Number(r.order_id);
    if (!id) continue;
    if (!byOrder[id]) byOrder[id] = { tries: 0, answered: 0, lastOutcome: null, nextCallbackAt: null };
    const s = byOrder[id];
    s.tries += 1;
    if (isAnsweredOutcome(r.outcome)) s.answered += 1;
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

// Per-order detail for the queue card's inline panel: the full attempt
// list (in the order given — newest first from the route) and who has
// tried (distinct admin emails + attempt counts, first-seen order).
// Rows without an order_id are skipped; an admin with no email is
// listed under '' (the template shows the email when it has one).
function groupAttemptDetails(rows) {
  const byOrder = {};
  for (const r of rows || []) {
    const id = Number(r.order_id);
    if (!id) continue;
    if (!byOrder[id]) byOrder[id] = { attempts: [], triedBy: [] };
    const d = byOrder[id];
    d.attempts.push(r);
    const who = String((r && r.admin_email) || '');
    const slot = d.triedBy.find((t) => t.email === who);
    if (slot) slot.count += 1;
    else d.triedBy.push({ email: who, count: 1 });
  }
  return byOrder;
}

// Merge one order's call attempts + status-history rows into a single
// timeline, newest first — the panel's "Everything" tab. `history`
// rows are order_status_history rows. A same-status entry (e.g. the
// "Phone confirmed by admin" note) shows its note as the title,
// exactly like the Recent Activity tab; a real change shows
// "Old → New" with the note as the detail. Call entries show the
// outcome label with the note as the detail. No duration / talk-time
// entry is ever produced: Goince stores no call durations.
function mergeTimeline(attempts, history) {
  const entries = [];
  for (const a of attempts || []) {
    entries.push({
      kind: 'call',
      when: a.created_at,
      title: CALL_OUTCOME_LABELS[a.outcome] || String(a.outcome || ''),
      detail: String((a && a.note) || ''),
      by: String((a && a.admin_email) || ''),
    });
  }
  for (const h of history || []) {
    const same = String(h.old_status || '') === String(h.new_status || '');
    entries.push({
      kind: 'status',
      when: h.created_at,
      title: same ? (String(h.note || '') || 'Order updated') : `${h.old_status || '—'} → ${h.new_status}`,
      detail: same ? '' : String(h.note || ''),
      by: String((h && h.changed_by) || ''),
    });
  }
  entries.sort((x, y) => new Date(y.when) - new Date(x.when));
  return entries;
}

module.exports = {
  CALL_OUTCOMES,
  CALL_OUTCOME_LABELS,
  ANSWERED_OUTCOMES,
  isAnsweredOutcome,
  WAITING_LONG_MS,
  SMS_NOT_CONFIGURED,
  whatsappOrderMessage,
  whatsappOrderLink,
  validateCallAttempt,
  waitingLabel,
  relativeTimeAgo,
  isWaitingLong,
  confirmationRate,
  summarizeAttempts,
  groupAttemptDetails,
  mergeTimeline,
};
