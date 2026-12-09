// Product-page delivery controls (fix/product-delivery-controls).
//
// Admin > Settings, "Delivery" tab, "Product Page Delivery Info":
// how many days delivery takes (Inside / Outside Dhaka), the order
// cut-off hour, and which lines of the product-page delivery box
// show at all.
//
// Follows the Checkout pattern (lib/checkout-settings.js): keys live
// in the settings table, defaults here are the fallback when a key
// was never saved, and the defaults are EXACTLY today's behaviour —
// 1–2 days inside Dhaka, 3–5 days outside, 5pm cut-off, all four
// lines shown — so nothing changes on the live product page until
// donal changes a setting in the admin panel.
//
// The delivery CHARGES are NOT here: they stay on Admin > Delivery
// Zones (and the ৳60 / ৳120 fallbacks in Settings > Shop). This
// file only controls the days, the cut-off and the visibility of
// the product-page delivery box.
//
// Per-product override: products.delivery_time is a real column
// (Add / Edit Product > "Delivery Time for this product"). When a
// product has one set, estimatedDeliveryText() returns it as-is and
// it wins over the settings text for that product.
'use strict';

const PRODUCT_DELIVERY_SETTING_KEYS = [
  'product_delivery_inside_min',
  'product_delivery_inside_max',
  'product_delivery_outside_min',
  'product_delivery_outside_max',
  'product_delivery_cutoff_hour',
  'product_delivery_show_box',
  'product_delivery_show_charge',
  'product_delivery_show_estimate',
  'product_delivery_show_countdown',
  'product_delivery_show_picker',
];

// Defaults = today's live product page, key by key.
const PRODUCT_DELIVERY_DEFAULTS = {
  product_delivery_inside_min: '1',
  product_delivery_inside_max: '2',
  product_delivery_outside_min: '3',
  product_delivery_outside_max: '5',
  product_delivery_cutoff_hour: '17',
  product_delivery_show_box: '1',
  product_delivery_show_charge: '1',
  product_delivery_show_estimate: '1',
  product_delivery_show_countdown: '1',
  product_delivery_show_picker: '1',
};

const DELIVERY_DAYS_MIN = 0;
const DELIVERY_DAYS_MAX = 30;
const CUTOFF_HOUR_MIN = 0;
const CUTOFF_HOUR_MAX = 23;

function toInt(v, fallback) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

function clampDays(v, fallback) {
  return Math.min(DELIVERY_DAYS_MAX, Math.max(DELIVERY_DAYS_MIN, toInt(v, fallback)));
}

// Sanitize ANY raw settings object (DB rows, a test object, a
// half-filled form) into a complete, safe one: unknown keys are
// dropped, day counts are clamped to 0–30 and a min above its max
// is pulled back to the max (a "2–1 days" window can never render),
// the cut-off hour is clamped to 0–23, on/off keys become '0'/'1'.
function normalizeProductDeliverySettings(raw) {
  const out = Object.assign({}, PRODUCT_DELIVERY_DEFAULTS);
  const r = raw || {};
  out.product_delivery_inside_min = String(clampDays(r.product_delivery_inside_min, 1));
  out.product_delivery_inside_max = String(clampDays(r.product_delivery_inside_max, 2));
  if (Number(out.product_delivery_inside_min) > Number(out.product_delivery_inside_max)) {
    out.product_delivery_inside_max = out.product_delivery_inside_min;
  }
  out.product_delivery_outside_min = String(clampDays(r.product_delivery_outside_min, 3));
  out.product_delivery_outside_max = String(clampDays(r.product_delivery_outside_max, 5));
  if (Number(out.product_delivery_outside_min) > Number(out.product_delivery_outside_max)) {
    out.product_delivery_outside_max = out.product_delivery_outside_min;
  }
  out.product_delivery_cutoff_hour = String(Math.min(
    CUTOFF_HOUR_MAX, Math.max(CUTOFF_HOUR_MIN, toInt(r.product_delivery_cutoff_hour, 17))));
  for (const key of [
    'product_delivery_show_box', 'product_delivery_show_charge',
    'product_delivery_show_estimate', 'product_delivery_show_countdown',
    'product_delivery_show_picker',
  ]) {
    if (r[key] !== undefined) out[key] = String(r[key]) === '1' ? '1' : '0';
  }
  return out;
}

async function getProductDeliverySettings(db) {
  const out = Object.assign({}, PRODUCT_DELIVERY_DEFAULTS);
  try {
    const [rows] = await db.query(
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${PRODUCT_DELIVERY_SETTING_KEYS.map(() => '?').join(',')})`,
      PRODUCT_DELIVERY_SETTING_KEYS);
    for (const r of rows || []) out[r.setting_key] = r.setting_value;
  } catch (e) { /* defaults stand — settings never break the shop */ }
  return normalizeProductDeliverySettings(out);
}

// The plain object the product view renders from: day counts and
// the cut-off as numbers, toggles as booleans. The view falls back
// to showing everything when no productDelivery is passed, so an
// old render still works.
function viewModel(settings) {
  const s = normalizeProductDeliverySettings(settings);
  return {
    insideMin: Number(s.product_delivery_inside_min),
    insideMax: Number(s.product_delivery_inside_max),
    outsideMin: Number(s.product_delivery_outside_min),
    outsideMax: Number(s.product_delivery_outside_max),
    cutoffHour: Number(s.product_delivery_cutoff_hour),
    showBox: s.product_delivery_show_box === '1',
    showCharge: s.product_delivery_show_charge === '1',
    showEstimate: s.product_delivery_show_estimate === '1',
    showCountdown: s.product_delivery_show_countdown === '1',
    showPicker: s.product_delivery_show_picker === '1',
  };
}

// The config object lib/product-page.js deliveryEstimate() takes:
// the day windows + the cut-off hour, all as numbers.
function deliveryConfig(settings) {
  const vm = viewModel(settings);
  return {
    insideMin: vm.insideMin, insideMax: vm.insideMax,
    outsideMin: vm.outsideMin, outsideMax: vm.outsideMax,
    cutoffHour: vm.cutoffHour,
  };
}

// The "Inside Dhaka (1–2 days)" / "Outside Dhaka (3–5 days)"
// labels for the product-page Delivery area picker, from the same
// day settings the countdown uses — so the picker can never
// disagree with the estimate.
function deliveryWindowLabels(settings) {
  const vm = viewModel(settings);
  return {
    inside_dhaka: `Inside Dhaka (${vm.insideMin}–${vm.insideMax} days)`,
    outside_dhaka: `Outside Dhaka (${vm.outsideMin}–${vm.outsideMax} days)`,
  };
}

// The "Inside Dhaka 1–2 days, Outside Dhaka 3–5 days" text for
// the Estimated Delivery line, from the same day settings.
function deliveryDaysText(settings) {
  const vm = viewModel(settings);
  return `Inside Dhaka ${vm.insideMin}–${vm.insideMax} days, Outside Dhaka ${vm.outsideMin}–${vm.outsideMax} days`;
}

// The "1–2 days inside Dhaka, 3–5 days outside Dhaka" short form
// for sentences that already say "delivery in ..." — the homepage
// meta description, the header meta fallback, the footer "About"
// text and the hero subtitle are all built from this one string,
// so they can never disagree with the delivery box.
function deliveryDaysShort(settings) {
  const vm = viewModel(settings);
  return `${vm.insideMin}–${vm.insideMax} days inside Dhaka, ${vm.outsideMin}–${vm.outsideMax} days outside Dhaka`;
}

// The bare day window for ONE zone ("1–2 days") — what the checkout
// zone dropdown and the Delivery Zones list show. Returns null for
// any slug that is not one of the two Dhaka zones, so a custom zone
// keeps its own stored delivery time.
function deliveryZoneWindow(settings, slug) {
  const vm = viewModel(settings);
  if (slug === 'inside_dhaka') return `${vm.insideMin}–${vm.insideMax} days`;
  if (slug === 'outside_dhaka') return `${vm.outsideMin}–${vm.outsideMax} days`;
  return null;
}

// The order cut-off hour as a clock label ("5pm", "9am", "12pm",
// "12am") — the product-page FAQ says "Order before 5pm...", and
// that hour is the product_delivery_cutoff_hour setting.
function cutoffLabel(settings) {
  const vm = viewModel(settings);
  const h = vm.cutoffHour;
  if (h === 0) return '12am';
  if (h < 12) return `${h}am`;
  if (h === 12) return '12pm';
  return `${h - 12}pm`;
}

// The Estimated Delivery line for ONE product: the product's own
// delivery time wins when the admin set one on Add / Edit Product;
// otherwise the settings text above. Never a hardcoded fallback.
function estimatedDeliveryText(settings, productDeliveryTime) {
  const own = String(productDeliveryTime || '').trim();
  if (own) return own;
  return deliveryDaysText(settings);
}

// Admin POST /settings: turn the submitted form into [key, value]
// pairs ready for the settings table. Numbers are clamped the
// same way as normalize; checkboxes are '1' only when checked
// (an unticked box posts nothing, so it saves as '0').
function sanitizeProductDeliverySettingsForm(body) {
  const b = body || {};
  const out = [];
  // Checkboxes: an unticked box posts NOTHING, so a missing key
  // means '0' here — NOT the '1' default normalize() uses for
  // half-filled DB rows. Pass '0' explicitly for every unchecked
  // box, or unchecking a line in the admin could never save.
  const norm = normalizeProductDeliverySettings({
    product_delivery_inside_min: b.product_delivery_inside_min,
    product_delivery_inside_max: b.product_delivery_inside_max,
    product_delivery_outside_min: b.product_delivery_outside_min,
    product_delivery_outside_max: b.product_delivery_outside_max,
    product_delivery_cutoff_hour: b.product_delivery_cutoff_hour,
    product_delivery_show_box: b.product_delivery_show_box === '1' ? '1' : '0',
    product_delivery_show_charge: b.product_delivery_show_charge === '1' ? '1' : '0',
    product_delivery_show_estimate: b.product_delivery_show_estimate === '1' ? '1' : '0',
    product_delivery_show_countdown: b.product_delivery_show_countdown === '1' ? '1' : '0',
    product_delivery_show_picker: b.product_delivery_show_picker === '1' ? '1' : '0',
  });
  for (const key of PRODUCT_DELIVERY_SETTING_KEYS) out.push([key, norm[key]]);
  return out;
}

module.exports = {
  PRODUCT_DELIVERY_SETTING_KEYS,
  PRODUCT_DELIVERY_DEFAULTS,
  DELIVERY_DAYS_MIN,
  DELIVERY_DAYS_MAX,
  CUTOFF_HOUR_MIN,
  CUTOFF_HOUR_MAX,
  normalizeProductDeliverySettings,
  getProductDeliverySettings,
  viewModel,
  deliveryConfig,
  deliveryWindowLabels,
  deliveryDaysText,
  deliveryDaysShort,
  deliveryZoneWindow,
  cutoffLabel,
  estimatedDeliveryText,
  sanitizeProductDeliverySettingsForm,
};
