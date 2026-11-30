// Checkout helpers shared by routes/shop.js (server) and the
// test suite (feat/checkout, E2–E5). The browser copy of the
// validation rules lives in public/js/checkout.js and MUST match
// validateCheckoutFields below: same phone rule (lib/bd-phone.js),
// same email rule, same required fields. If a rule changes, change
// both places and update scripts/test-checkout.js.
'use strict';

const { DISTRICTS, AREAS, areasFor } = require('./bd-districts');
const { isValidBdPhone } = require('./bd-phone');

function isValidEmail(raw) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(raw || '').trim());
}

// E5 — the address fields compose ONE stored address line
// ("House 12, Road 5, Rampura Village, Dhanmondi, Dhaka"),
// exactly what used to go into orders.address / users.address.
// fix/checkout-merge-address-village: there is ONE address-text
// field now (address_line) — the customer types house, road,
// landmark AND village together in it, so the village is already
// inside `line` and composes as-is. A SEPARATE `village` value
// in the body is IGNORED (the parameter is still accepted so old
// forms / callers posting one do not break — the text is simply
// never added as its own segment). Legacy free-text `address`
// still works (old forms, no-JS, API callers): when no district
// is given, the legacy value is used as-is.
function composeAddress(body) {
  const b = body || {};
  const district = String(b.district || '').trim();
  const area = String(b.area || '').trim();
  const line = String(b.address_line || '').trim();
  if (district) {
    return [line, area, district].filter(Boolean).join(', ');
  }
  return String(b.address || '').trim();
}

// E3 — a stored free-text address ("House 12, Road 5, Rampura
// Village, Dhanmondi, Dhaka") is split back into the picker
// fields, so a logged-in customer's saved address pre-fills the
// district + area dropdowns instead of landing in a dead text
// box. Best effort: the district is the known district name
// appearing in the text; the area is a known area of that
// district appearing in the text; the REST — every segment
// before area/district, village text included — is the
// house/road line. Text is never dropped.
//
// fix/checkout-merge-address-village: there is no village field
// any more, so `village` is ALWAYS '' here. The two village
// round-trip legs are BOTH removed: the "village"/"gram" word
// rule (feat/checkout-village-district-search) AND the
// exact-village-name leg (feat/checkout-village-dropdown, PR
// #104 — a segment exactly equalling a village name of that
// district + area). A stored "Rampura Village" or "Begampur
// Bagulapara" segment now stays in addressLine, which is
// exactly what the single merged address box shows.
function parseStoredAddress(address) {
  const out = { district: '', area: '', addressLine: '', village: '' };
  const raw = String(address || '').trim();
  if (!raw) return out;
  const lower = raw.toLowerCase();
  const district = DISTRICTS.find((d) => lower.includes(d.toLowerCase()));
  if (!district) {
    out.addressLine = raw;
    return out;
  }
  out.district = district;
  const areas = areasFor(district);
  const area = areas.find((a) => lower.includes(a.toLowerCase()));
  if (area) out.area = area;
  out.addressLine = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s.toLowerCase() !== district.toLowerCase()
      && (!area || s.toLowerCase() !== area.toLowerCase()))
    .join(', ');
  return out;
}

// E4 — server-side mirror of the inline validation. Returns
// { ok, errors } where errors maps field name -> message. The
// route keeps its own user-facing error strings for the re-render;
// this helper decides WHICH fields are wrong.
//
// fix/checkout-merge-address-village: there is no village rule
// any more — no village field exists on either side, and a
// `village` value in the body is ignored (see composeAddress).
// The village mode key (checkout_village_mode) is stored but
// inert; only the address_line mode governs the merged field.
//
// feat/checkout-admin-controls: the optional second argument is
// the raw checkout settings object (lib/checkout-settings.js).
// Field modes come from it — hidden fields are never validated,
// optional fields are never required, required fields are. No
// settings argument (or an empty one) means today's behaviour:
// email optional, area required once a district is chosen,
// address_line required once a district is chosen.
// customer_name, phone, district, delivery_area, payment_method
// and transaction_id have NO setting and are always required —
// the settings lib enforces that, and this function never reads
// a mode for them.
const { fieldMode } = require('./checkout-settings');

function validateCheckoutFields(body, settings) {
  const b = body || {};
  const errors = {};
  const mode = (field) => fieldMode(settings, field);
  const name = String(b.customer_name || '').trim();
  if (!name) errors.customer_name = 'Enter your full name.';
  if (mode('email') === 'required' && !String(b.email || '').trim()) {
    errors.email = 'Enter your email address.';
  } else if (mode('email') !== 'hidden' && b.email && String(b.email).trim() && !isValidEmail(b.email)) {
    errors.email = 'Enter a valid email address.';
  }
  if (!isValidBdPhone(b.phone)) {
    errors.phone = 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX).';
  }
  const address = composeAddress(b);
  if (!address) {
    errors.address = 'Enter your delivery address.';
  } else if (mode('address_line') === 'required' && String(b.district || '').trim() && !String(b.address_line || '').trim()) {
    errors.address_line = 'Enter your house / road / landmark.';
  }
  const district = String(b.district || '').trim();
  if (district && !AREAS[district]) errors.district = 'Choose a district from the list.';
  if (mode('area') === 'required' && district && !String(b.area || '').trim()) {
    errors.area = 'Choose your area / thana.';
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

module.exports = { composeAddress, parseStoredAddress, validateCheckoutFields, isValidEmail };
