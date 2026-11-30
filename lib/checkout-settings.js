// Checkout admin controls (feat/checkout-admin-controls).
//
// Admin > Settings, "Checkout" section: which checkout fields are
// Required / Optional / Hidden, which sections show, guest checkout,
// global COD, minimum order amount, and the Order Notes field.
//
// Follows the Retention pattern (lib/retention.js): keys live in
// the settings table, defaults here are the fallback when a key
// was never saved, and the defaults are EXACTLY today's behaviour
// — nothing changes on the live checkout until donal flips a switch
// in the admin panel.
//
// Fields that can NEVER have a toggle (MUST_REQUIRED_FIELDS):
// customer_name, phone, district, delivery_area, payment_method,
// transaction_id. Phone confirms the order, district / delivery
// area set the delivery charge, the Transaction ID verifies a
// manual payment. They are required in code (lib/checkout.js
// validateCheckoutFields + public/js/checkout.js) and no setting
// key exists for them — an admin form that tried to post one is
// ignored by sanitizeCheckoutSettingsForm.
'use strict';

const FIELD_MODES = ['required', 'optional', 'hidden'];

// The four fields donal may tune. Every other checkout field is
// always required (see MUST_REQUIRED_FIELDS) or always optional.
// fix/checkout-merge-address-village: 'village' stays listed
// here ONLY because the checkout_village_mode key is still
// stored in the DB — the key is INERT since the merge (the
// checkout page has one merged address box governed by
// address_line mode; nothing reads the village mode any more).
// A follow-up PR removes the dead row from Admin > Settings
// (a parallel PR owns settings.ejs — do not touch it here) and
// can drop 'village' from this list then. Do NOT delete the key
// or change any default/behaviour in this file.
const TUNABLE_FIELDS = ['email', 'village', 'area', 'address_line'];

const MUST_REQUIRED_FIELDS = [
  'customer_name', 'phone', 'district', 'delivery_area',
  'payment_method', 'transaction_id',
];

const CHECKOUT_SETTING_KEYS = [
  'checkout_email_mode', 'checkout_village_mode',
  'checkout_area_mode', 'checkout_address_line_mode',
  'checkout_loyalty_visible', 'checkout_show_order_summary',
  'checkout_show_reassurance', 'checkout_show_review',
  'checkout_show_prefill_note', 'checkout_guest_allowed',
  'checkout_cod_allowed', 'checkout_min_order_amount',
  'checkout_order_notes_enabled',
];

// Defaults = today's behaviour, key by key:
//   email optional (format checked only when typed), village
//   optional, area required once a district is chosen, house/road
//   line required, loyalty box shown, summary / reassurance /
//   review / signed-in note all shown, guest checkout allowed,
//   COD allowed globally (per-product cod_allowed still applies),
//   no minimum order, no Order Notes field.
const CHECKOUT_DEFAULTS = {
  checkout_email_mode: 'optional',
  checkout_village_mode: 'optional',
  checkout_area_mode: 'required',
  checkout_address_line_mode: 'required',
  checkout_loyalty_visible: '1',
  checkout_show_order_summary: '1',
  checkout_show_reassurance: '1',
  checkout_show_review: '1',
  checkout_show_prefill_note: '1',
  checkout_guest_allowed: '1',
  checkout_cod_allowed: '1',
  checkout_min_order_amount: '0',
  checkout_order_notes_enabled: '0',
};

const ORDER_NOTES_MAX_LENGTH = 500;
const MIN_ORDER_MAX = 1000000;

function toInt(v, fallback) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

function isOn(settings, key) {
  return String((settings || {})[key] ?? CHECKOUT_DEFAULTS[key]) === '1';
}

// Sanitize ANY raw settings object (DB rows, a test object, a
// half-filled form) into a complete, safe one: unknown keys are
// dropped, field modes outside required/optional/hidden fall back
// to the default, on/off keys become '0'/'1', the minimum order is
// clamped to 0..1,000,000. A must-stay-required field can never
// sneak in as a key — there is no key name for it to take.
function normalizeCheckoutSettings(raw) {
  const out = Object.assign({}, CHECKOUT_DEFAULTS);
  const r = raw || {};
  for (const field of TUNABLE_FIELDS) {
    const key = `checkout_${field}_mode`;
    const v = String(r[key] || '').trim().toLowerCase();
    if (FIELD_MODES.includes(v)) out[key] = v;
  }
  for (const key of [
    'checkout_loyalty_visible', 'checkout_show_order_summary',
    'checkout_show_reassurance', 'checkout_show_review',
    'checkout_show_prefill_note', 'checkout_guest_allowed',
    'checkout_cod_allowed', 'checkout_order_notes_enabled',
  ]) {
    if (r[key] !== undefined) out[key] = String(r[key]) === '1' ? '1' : '0';
  }
  out.checkout_min_order_amount = String(Math.min(
    MIN_ORDER_MAX, Math.max(0, toInt(r.checkout_min_order_amount, 0))));
  return out;
}

async function getCheckoutSettings(db) {
  const out = Object.assign({}, CHECKOUT_DEFAULTS);
  try {
    const [rows] = await db.query(
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${CHECKOUT_SETTING_KEYS.map(() => '?').join(',')})`,
      CHECKOUT_SETTING_KEYS);
    for (const r of rows || []) out[r.setting_key] = r.setting_value;
  } catch (e) { /* defaults stand — settings never break the shop */ }
  return normalizeCheckoutSettings(out);
}

// 'required' | 'optional' | 'hidden' for a tunable field; the
// must-stay-required fields always answer 'required' — there is
// no setting that can change that.
function fieldMode(settings, field) {
  if (MUST_REQUIRED_FIELDS.includes(field)) return 'required';
  if (!TUNABLE_FIELDS.includes(field)) return 'optional';
  const s = normalizeCheckoutSettings(settings);
  return s[`checkout_${field}_mode`];
}

function isFieldHidden(settings, field) {
  return fieldMode(settings, field) === 'hidden';
}

function isFieldRequired(settings, field) {
  return fieldMode(settings, field) === 'required';
}

// The plain object the checkout view renders from: modes as
// words, toggles as booleans, the minimum as a number. The view
// falls back to today's behaviour when a key is missing, so an
// old render that passes no checkoutSettings still works.
function viewModel(settings) {
  const s = normalizeCheckoutSettings(settings);
  return {
    emailMode: s.checkout_email_mode,
    villageMode: s.checkout_village_mode,
    areaMode: s.checkout_area_mode,
    addressLineMode: s.checkout_address_line_mode,
    loyaltyVisible: s.checkout_loyalty_visible === '1',
    showOrderSummary: s.checkout_show_order_summary === '1',
    showReassurance: s.checkout_show_reassurance === '1',
    showReview: s.checkout_show_review === '1',
    showPrefillNote: s.checkout_show_prefill_note === '1',
    guestAllowed: s.checkout_guest_allowed === '1',
    codAllowed: s.checkout_cod_allowed === '1',
    orderNotesEnabled: s.checkout_order_notes_enabled === '1',
    minOrderAmount: toInt(s.checkout_min_order_amount, 0),
  };
}

// Minimum order: compared against the SUBTOTAL (goods total,
// before discount and delivery). 0 = no minimum. Returns
// { ok, min, shortBy } — shortBy is how much more the customer
// must add, 0 when the order qualifies.
function meetsMinOrder(subtotal, settings) {
  const s = normalizeCheckoutSettings(settings);
  const min = toInt(s.checkout_min_order_amount, 0);
  const sub = Math.max(0, Number(subtotal || 0));
  if (min <= 0 || sub >= min) return { ok: true, min, shortBy: 0 };
  return { ok: false, min, shortBy: min - sub };
}

// Order Notes: only ever kept when the field is enabled; trimmed
// and capped at 500 characters. Disabled => '' even if a note was
// posted (a crafted POST can never store one while it is off).
function cleanOrderNotes(raw, settings) {
  const s = normalizeCheckoutSettings(settings);
  if (s.checkout_order_notes_enabled !== '1') return '';
  return String(raw || '').trim().slice(0, ORDER_NOTES_MAX_LENGTH);
}

// Admin POST /settings: turn the submitted form into [key, value]
// pairs ready for the settings table. Modes are validated
// (anything else falls back to the default), the minimum is
// clamped, checkboxes are '1' only when checked. Any key for a
// must-stay-required field is silently dropped — it has no
// setting and must never be saved.
function sanitizeCheckoutSettingsForm(body) {
  const b = body || {};
  const out = [];
  for (const field of TUNABLE_FIELDS) {
    const key = `checkout_${field}_mode`;
    const v = String(b[key] || '').trim().toLowerCase();
    out.push([key, FIELD_MODES.includes(v) ? v : CHECKOUT_DEFAULTS[key]]);
  }
  for (const key of [
    'checkout_loyalty_visible', 'checkout_show_order_summary',
    'checkout_show_reassurance', 'checkout_show_review',
    'checkout_show_prefill_note', 'checkout_guest_allowed',
    'checkout_cod_allowed', 'checkout_order_notes_enabled',
  ]) {
    out.push([key, b[key] === '1' ? '1' : '0']);
  }
  out.push(['checkout_min_order_amount', String(Math.min(
    MIN_ORDER_MAX, Math.max(0, toInt(b.checkout_min_order_amount, 0))))]);
  return out;
}

module.exports = {
  FIELD_MODES,
  TUNABLE_FIELDS,
  MUST_REQUIRED_FIELDS,
  CHECKOUT_SETTING_KEYS,
  CHECKOUT_DEFAULTS,
  ORDER_NOTES_MAX_LENGTH,
  MIN_ORDER_MAX,
  isOn,
  normalizeCheckoutSettings,
  getCheckoutSettings,
  fieldMode,
  isFieldHidden,
  isFieldRequired,
  viewModel,
  meetsMinOrder,
  cleanOrderNotes,
  sanitizeCheckoutSettingsForm,
};
