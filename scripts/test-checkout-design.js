// Checkout beautiful design (fix/checkout-beautiful-design).
//
//   DESIGN-ONLY PR: the checkout page gets a branded look — a navy
//   + gold hero band, a clear step flow, section cards, a
//   gold-topped Order Summary, and the Place Order button in the
//   site's orange-red Buy Now gradient. No behaviour, field,
//   price, payment, route or settings change.
//
//   THEME RULE (donal's requirement, changed 2026-11-30 by
//   fix/checkout-theme-readable after he saw the page on his
//   phone in dark mode): KEEP the two card colours + the navy
//   hero EXACTLY the same in both themes (Order Summary warm
//   cream #fff8e6, form sections soft mint #e3f2e6, hero navy
//   gradient) and make the REST follow the theme — dark in dark
//   mode, light in light mode — because in dark mode other text
//   on the page could not be read. Inside the panel the
//   fixed-light surfaces (cream / mint / white cards + inputs,
//   #f7f7fa panel) keep FIXED dark text in both modes. Its
//   colours are FIXED literal hexes — no theme-flipping
//   var(--...) for text, with ONE exception: the grand-total
//   burgundy uses var(--pill-burgundy), defined once in :root
//   as #881337 and never redefined in dark mode (the #881337
//   literal is reserved to that single definition by the pills
//   suite). The panel sets its own inherited default
//   (.checkout-page { color: #1a1a2e }) + color-scheme: light,
//   so no text inside it ever falls back to the themed body
//   colour and the phone's native select dropdowns +
//   placeholders render light. The ONE [data-theme="dark"]
//   rule in the design block is the page-backdrop variant
//   (dark #14141f — the site's own dark --bg value — so the
//   footer text sitting on the backdrop reads in dark mode).
//   Palette = the shop's EXISTING colours only (navy, gold,
//   green Add-to-Cart family, orange-red Buy Now family,
//   burgundy, mint, warm neutrals already used as --bg/--border
//   values, plus the dark --bg #14141f). Every hex in the block
//   must be on the allowlist, and the documented text/background
//   pairs must clear WCAG AA (4.5:1 for body text; the Buy Now
//   gradient's bold button text matches the site's existing
//   .btn-buy-now numbers).
//
//   The new-behaviour checks here FAIL on the pre-fix code:
//   the design block, the .checkout-page wrapper and the hero
//   do not exist at the base SHA (verified in a worktree at
//   the base SHA — see the PR body). The theme-readability
//   checks in section 7 FAIL on the pre-fix code of
//   fix/checkout-theme-readable (verified in a worktree at
//   its base SHA 782b613 — see that PR's body).
//
// No live MySQL needed: source checks + direct EJS renders
// (same locals as scripts/test-checkout.js /
// scripts/test-checkout-admin-controls.js).
//
// Run:  node scripts/test-checkout-design.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const renderFile = util.promisify(ejs.renderFile);
const checkoutPath = path.join(__dirname, '..', 'views', 'checkout.ejs');
const checkoutEjs = fs.readFileSync(checkoutPath, 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');

const { DISTRICTS, AREAS } = require('../lib/bd-districts');
const co = require('../lib/checkout');
const cs = require('../lib/checkout-settings');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// WCAG relative luminance / contrast, so the ratios in the CSS
// header comment are verified, not just claimed.
function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const f = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const [r, g, b] = rgb.map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const baseLocals = {
  siteName: 'Goince', siteSettings: {}, shopPhone: '+8801814697896', paymentMethods: [],
  assetUrl: (p) => p, userName: null, userPhotoUrl: null, cartCount: 0,
  menuCategories: [], menuById: {}, search: '',
  miniCart: [], miniCartSubtotal: 0, csrfToken: 'tok123',
  siteLogoAbs: '', siteFaviconAbs: '', siteOgImageAbs: '', siteUrl: 'http://127.0.0.1',
};
const checkoutLocals = {
  cart: [{ id: 3, name: 'BINBOND 2521 Watch', price: 990, quantity: 1 }],
  subtotal: 990, deliveryCharge: 60, total: 1050, coupon: null, discount: 0,
  deliveryZones: [
    { id: 1, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: 60, delivery_time: '1–2 days' },
    { id: 2, name: 'Outside Dhaka', slug: 'outside_dhaka', charge: 120, delivery_time: '3–5 days' },
  ],
  paymentMethods: [
    { method_name: 'bKash', number: '01814697896', payment_type: 'send_money', instructions: '' },
    { method_name: 'Nagad', number: '01814697896', payment_type: 'send_money', instructions: '' },
    { method_name: 'Rocket', number: '01814697896', payment_type: 'send_money', instructions: '' },
  ],
  gateway: { enabled: false, mode: 'manual', configured: false },
  allFreeShipping: false, codAllowed: true, error: null,
  bdDistricts: { districts: DISTRICTS, areas: AREAS },
};
const guestForm = { customer_name: '', email: '', phone: '', district: '', area: '', address_line: '', village: '', order_notes: '' };

async function renderCheckout(overrides, settingsOverride) {
  const settings = cs.viewModel(Object.assign({}, cs.CHECKOUT_DEFAULTS, settingsOverride || {}));
  return renderFile(checkoutPath, Object.assign({}, baseLocals, checkoutLocals, {
    form: Object.assign({}, guestForm), prefill: null, isLoggedIn: false,
    pointsBalance: 0, pointsValue: 0, pointsDiscount: 0, loyaltyEnabled: true,
    pointsRedeemPoints: 100, pointsRedeemTaka: 10, pointsMaxRedeem: 500,
    checkoutSettings: settings,
  }, overrides || {}));
}

// The design block: from its opening comment (the /* just
// before the marker line, so comment-stripping works) to its
// explicit end marker. Comments are stripped before the colour
// scans, so the documented ratios in the header comment cannot
// fake a pass. The block sits with the base checkout rules,
// before the appended batch sections (animations, cart-buying,
// product-page, checkout-improvements) — those suites slice
// from their own marker to EOF and assert no new colour.
const designMarker = css.indexOf('Checkout beautiful design (fix/checkout-beautiful-design)');
const designStart = designMarker >= 0 ? css.lastIndexOf('/*', designMarker) : -1;
const designEnd = css.indexOf('end fix/checkout-beautiful-design', designStart);
const designCssRaw = designStart >= 0 && designEnd > designStart ? css.slice(designStart, designEnd) : '';
const designCss = designCssRaw.replace(/\/\*[\s\S]*?\*\//g, '');

// Existing shop palette only — navy, gold, green Add-to-Cart,
// orange-red Buy Now, burgundy, mint, warm neutrals already used
// as --bg/--border/--warn values. No new colour may appear.
const ALLOWED_HEX = new Set([
  '#f7f7fa', '#e2e2e6', '#ffffff', '#1a1a2e', '#2c2c4a', '#f0a500',
  '#b9b9c2', '#52525c', '#881337', '#1f7a30', '#e3f2e6', '#d62839',
  '#9c6600', '#fff8e6', '#5c4600', '#ea580c', '#dc2626', '#be123c',
  // fix/checkout-theme-readable: the dark-mode backdrop is the
  // site's own dark --bg value (#14141f, defined in the
  // [data-theme="dark"] block) — existing palette, not new.
  '#14141f',
]);

(async () => {
  // ---------- 1. Structure: everything from today still renders ----------
  const guestHtml = await renderCheckout();
  check('design render: .checkout-page wrapper + navy/gold hero band render, h1 still "Checkout"',
    guestHtml.includes('class="checkout-page"') && guestHtml.includes('class="checkout-hero"')
    && guestHtml.includes('class="checkout-hero-eyebrow"') && guestHtml.includes('Secure checkout')
    && /<h1 class="page-title">Checkout<\/h1>/.test(guestHtml)
    && guestHtml.includes('Cash on Delivery available'));
  check('design render: all 5 sections in order, numbered titles unchanged, single POST form',
    ['checkout-section-contact', 'checkout-section-address', 'checkout-section-delivery',
     'checkout-section-payment', 'checkout-section-review']
      .every((s, i, a) => guestHtml.includes(`id="${s}"`) && (i === 0 || guestHtml.indexOf(a[i - 1]) < guestHtml.indexOf(s)))
    && guestHtml.includes('>1. Contact</h4>') && guestHtml.includes('>2. Delivery Address</h4>')
    && guestHtml.includes('>3. Delivery</h4>') && guestHtml.includes('>4. Payment</h4>')
    && guestHtml.includes('>5. Review Your Order</h4>')
    && (guestHtml.match(/<form action="\/checkout" method="POST" class="checkout-form"/g) || []).length === 1);
  check('design render: every field keeps its name/id (name/email/phone/district/area/address_line/delivery_area/payment_method/transaction_id) + all field-msg spans + Place Order with its total',
    ['name="customer_name"', 'id="customer_name"', 'name="email"', 'id="email"',
     'name="phone"', 'id="phone"', 'name="district"', 'id="district"',
     'name="area"', 'id="area"', 'name="address_line"', 'id="address_line"',
     'name="delivery_area"', 'id="delivery_area"', 'name="payment_method"', 'id="payment_method"',
     'name="transaction_id"', 'id="txn-input"']
      .every((s) => guestHtml.includes(s))
    && ['customer_name-msg', 'email-msg', 'phone-msg', 'district-msg', 'area-msg',
        'address_line-msg', 'transaction_id-msg'].every((id) => guestHtml.includes(`id="${id}"`))
    && guestHtml.includes('class="btn-primary btn-place-order"')
    && guestHtml.includes('id="btn-total-display"') && guestHtml.includes('id="total-display"')
    && guestHtml.includes('id="delivery-display"') && guestHtml.includes('id="review-total-display"'));
  check('design render: Order Summary + reassurance + Review + 24h return copy still there; no separate village field',
    guestHtml.includes('class="checkout-summary"') && guestHtml.includes('Order Summary')
    && guestHtml.includes('checkout-reassure') && guestHtml.includes('24h return')
    && !guestHtml.includes('id="village"') && !guestHtml.includes('name="village"'));
  check('design render: checkout.js still wired (script tag + CHECKOUT_SETTINGS + BD_DISTRICTS) and the order-success step flow is untouched',
    guestHtml.includes("window.BD_DISTRICTS") && guestHtml.includes('window.CHECKOUT_SETTINGS')
    && /src="\/js\/checkout\.js"/.test(guestHtml)
    && guestHtml.includes('class="checkout-steps"') && guestHtml.includes('1. Cart')
    && guestHtml.includes('2. Checkout') && guestHtml.includes('3. Done'));

  // ---------- 2. No-JS fallback: native selects stay in the DOM ----------
  check('design render: no-JS fallback — native district + area <select>s with the same names/values, form is novalidate so a plain submit still works',
    /<select name="district" id="district" required>/.test(guestHtml)
    && /<select name="area" id="area" data-selected="">/.test(guestHtml)
    && /<form action="\/checkout" method="POST" class="checkout-form" id="checkout-form" novalidate>/.test(guestHtml)
    && guestHtml.includes('class="search-picker" data-picker-field="district"')
    && guestHtml.includes('class="search-picker" data-picker-field="area"'));

  // ---------- 3. Settings modes still render (hidden = nothing) ----------
  const hiddenHtml = await renderCheckout({}, {
    checkout_email_mode: 'hidden', checkout_area_mode: 'hidden',
    checkout_address_line_mode: 'hidden', checkout_show_order_summary: '0',
    checkout_show_reassurance: '0', checkout_show_review: '0',
    checkout_show_prefill_note: '0', checkout_loyalty_visible: '0',
    checkout_order_notes_enabled: '1',
  });
  check('design render: hidden modes render nothing (no email/area/address_line inputs, no summary, no reassurance, no review) while Order Notes ON renders its textarea',
    !hiddenHtml.includes('id="email"') && !hiddenHtml.includes('id="area"')
    && !hiddenHtml.includes('id="address_line"')
    && !hiddenHtml.includes('class="checkout-summary"') && !hiddenHtml.includes('checkout-reassure')
    && !hiddenHtml.includes('id="checkout-section-review"')
    && hiddenHtml.includes('id="order_notes"') && hiddenHtml.includes('name="order_notes"')
    && hiddenHtml.includes('id="checkout-section-contact"')
    && hiddenHtml.includes('id="checkout-section-payment"')
    && hiddenHtml.includes('class="btn-primary btn-place-order"'));
  const notesOffHtml = await renderCheckout();
  check('design render: Order Notes OFF (default) renders no notes section; loyalty box stays guest-hidden',
    !notesOffHtml.includes('id="order_notes"') && !notesOffHtml.includes('id="redeem_points"'));
  const pointsHtml = await renderCheckout({
    isLoggedIn: true, pointsBalance: 500, pointsValue: 50, loyaltyEnabled: true,
  });
  check('design render: logged-in customer with points sees the Loyalty Points section + redeem input',
    pointsHtml.includes('id="checkout-section-points"') && pointsHtml.includes('id="redeem_points"'));
  const pointsHiddenHtml = await renderCheckout({
    isLoggedIn: true, pointsBalance: 500, pointsValue: 50, loyaltyEnabled: true,
  }, { checkout_loyalty_visible: '0' });
  check('design render: loyaltyVisible OFF hides the points box even with a balance',
    !pointsHiddenHtml.includes('id="redeem_points"'));
  const minHtml = await renderCheckout({}, { checkout_min_order_amount: '2000' });
  check('design render: minimum order ৳2000 on a ৳990 cart shows the notice and disables Place Order',
    minHtml.includes('Minimum order amount is') && /class="btn-primary btn-place-order" disabled/.test(minHtml));
  check('design lib: server validation still follows the modes (hidden email/address_line never required)',
    co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi', address_line: 'H 1' }, { checkout_email_mode: 'hidden' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi' }, { checkout_address_line_mode: 'hidden' }).ok === true);

  // ---------- 4. Fixed palette: identical in light + dark ----------
  check('design css: the design block exists, sitting with the base checkout rules — before the animations batch and the PR #86 block (whose suites slice to EOF)',
    designStart >= 0 && designEnd > designStart && designCss.length > 500
    && designStart < css.indexOf('Animations & delight (feat/animations-delight')
    && designStart < css.indexOf('/* Checkout improvements (feat/checkout'));
  check('design css: NO theme-flipping var(--...) anywhere in the design block — fixed hex only, except the one theme-stable var below',
    (() => {
      const vars = [...new Set(designCss.match(/var\(--[a-z-]+\)/g) || [])];
      return vars.length === 1 && vars[0] === 'var(--pill-burgundy)';
    })());
  check('design css: the one var allowed (var(--pill-burgundy)) is provably theme-stable — defined exactly once as #881337 in :root, never redefined under [data-theme="dark"]',
    (css.match(/--pill-burgundy:/g) || []).length === 1
    && /--pill-burgundy:\s*#881337/.test(css)
    && !/\[data-theme="dark"\][\s\S]*?--pill-burgundy:/.test(css));
  check('design css: the ONLY [data-theme] selector in the design block is the dark-mode backdrop variant (donal\'s new theme rule — the two card colours + hero stay fixed, the backdrop follows the theme)',
    (() => {
      const found = designCss.match(/\[data-theme[^\]]*\]/g) || [];
      return found.length === 1 && found[0] === '[data-theme="dark"]'
        && /html\[data-theme="dark"\] body:has\(\.checkout-page\)\s*\{[^}]*background-color: #14141f;/.test(designCss);
    })());
  check('design css: every hex in the block is on the existing-palette allowlist (no invented colour)',
    (() => {
      const found = [...new Set((designCss.match(/#[0-9a-fA-F]{3,8}/g) || []).map((h) => h.toLowerCase()))];
      const bad = found.filter((h) => !ALLOWED_HEX.has(h));
      return found.length > 0 && bad.length === 0;
    })());
  check('design css: every rgba() in the block is a palette colour (navy/gold/red shadows + white dark-mode dots only)',
    (() => {
      const found = [...new Set(designCss.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,/g) || [])];
      return found.length > 0 && found.every((r) => /rgba\(\s*(26,\s*26,\s*46|240,\s*165,\s*0|220,\s*38,\s*38|255,\s*255,\s*255)\s*,/.test(r));
    })());
  check('design css: main containers use fixed hex (page band, summary, form, inputs, hero navy gradient)',
    /\.checkout-page \{[^}]*background: #f7f7fa;/.test(designCss)
    && /\.checkout-page \.checkout-summary \{[^}]*background: #fff8e6;/.test(designCss)
    && /\.checkout-page \.checkout-form \{[^}]*background: #ffffff;/.test(designCss)
    && /\.checkout-page \.checkout-form input,[\s\S]*?\{[^}]*background: #ffffff;[^}]*color: #1a1a2e;/.test(designCss)
    && /\.checkout-hero \{[^}]*background: linear-gradient\(135deg, #1a1a2e 0%, #2c2c4a 100%\);/.test(designCss));
  check('design css: step pills are fixed (inactive white, active navy, done mint/green) and the step-arrow stays unboxed',
    /\.checkout-page \.checkout-steps span \{[^}]*background: #ffffff;[^}]*color: #52525c;/.test(designCss)
    && /\.checkout-page \.checkout-steps span\.active \{[^}]*background: #1a1a2e;[^}]*color: #ffffff;/.test(designCss)
    && /\.checkout-page \.checkout-steps span\.done \{[^}]*background: #e3f2e6;[^}]*color: #1f7a30;/.test(designCss)
    && /\.checkout-page \.checkout-steps span\.step-arrow \{[^}]*border: none;/.test(designCss));
  check('design css: Place Order uses the site\'s orange-red Buy Now gradient with white text',
    /\.checkout-page \.btn-place-order \{[^}]*background: linear-gradient\(135deg, #ea580c 0%, #dc2626 52%, #be123c 100%\);[^}]*color: #ffffff;/.test(designCss));
  check('design css: grand total is burgundy, discounts green, errors red, payment number dark gold on cream',
    /\.checkout-page \.summary-grand-total span:last-child \{[^}]*color: var\(--pill-burgundy\);/.test(designCss)
    && /\.checkout-page \.summary-discount-row span:last-child \{[^}]*color: #1f7a30;/.test(designCss)
    && /\.checkout-page \.field-msg--error \{[^}]*color: #d62839;/.test(designCss)
    && /\.checkout-page \.payment-number-box \{[^}]*background: #fff8e6;[^}]*border: 1px solid #f0a500;/.test(designCss)
    && /\.checkout-page \.payment-number-box #payment-number-display \{[^}]*color: #9c6600;/.test(designCss));
  check('design css: search-picker dropdown is fixed white with a mint active option (same as the inputs)',
    /\.checkout-page \.search-picker-list \{[^}]*background: #ffffff;/.test(designCss)
    && /\.checkout-page \.search-picker-option\.is-active \{[^}]*background: #e3f2e6;/.test(designCss));
  check('design css: focus state is a fixed gold border + gold ring (no theme var)',
    /\.checkout-page \.checkout-form input:focus,[\s\S]*?\{[^}]*border-color: #f0a500;[^}]*box-shadow: 0 0 0 3px rgba\(240, 165, 0, 0\.25\);/.test(designCss));

  // ---------- 5. Contrast: the documented ratios hold (WCAG AA 4.5:1) ----------
  const pairs = [
    ['body text', '#1a1a2e', '#ffffff', 4.5], ['muted text', '#52525c', '#ffffff', 4.5],
    ['muted on section card', '#52525c', '#e3f2e6', 4.5], ['text on section card', '#1a1a2e', '#e3f2e6', 4.5],
    ['text on cream summary', '#1a1a2e', '#fff8e6', 4.5], ['muted on cream summary', '#52525c', '#fff8e6', 4.5],
    ['grand total burgundy on cream', '#881337', '#fff8e6', 4.5], ['discount green on cream', '#1f7a30', '#fff8e6', 4.5],
    ['section error rose on mint', '#be123c', '#e3f2e6', 4.5],
    ['hero title on navy', '#ffffff', '#1a1a2e', 4.5], ['gold eyebrow on navy', '#f0a500', '#1a1a2e', 4.5],
    ['gold on navy-2', '#f0a500', '#2c2c4a', 4.5], ['navy on gold', '#1a1a2e', '#f0a500', 4.5],
    ['grand total burgundy', '#881337', '#ffffff', 4.5], ['discount green', '#1f7a30', '#ffffff', 4.5],
    ['done step green on mint', '#1f7a30', '#e3f2e6', 4.5], ['error red', '#d62839', '#ffffff', 4.5],
    ['payment number on cream', '#9c6600', '#fff8e6', 4.5], ['payment text on cream', '#5c4600', '#fff8e6', 4.5],
  ];
  pairs.forEach(([label, fg, bg, min]) => {
    check(`design contrast: ${label} ${fg} on ${bg} is ${contrast(fg, bg).toFixed(2)}:1 (>= ${min}:1 AA)`,
      contrast(fg, bg) >= min);
  });
  check('design contrast: white bold Place Order text on the Buy Now gradient — 3.56:1 (#ea580c, AA large), 4.83:1 (#dc2626), 6.29:1 (#be123c), same as the site\'s .btn-buy-now',
    contrast('#ffffff', '#ea580c') >= 3 && contrast('#ffffff', '#dc2626') >= 4.5
    && contrast('#ffffff', '#be123c') >= 4.5);

  // ---------- 6. Mobile + reduced motion ----------
  check('design css: mobile — summary goes static below 700px (never covers the form or Place Order) and the steps wrap',
    /@media \(max-width: 700px\)[\s\S]*?\.checkout-page \.checkout-summary \{[^}]*position: static;/.test(designCss)
    && /@media \(max-width: 700px\)[\s\S]*?\.checkout-page \.checkout-steps \{[^}]*flex-wrap: wrap;/.test(designCss));
  check('design css: mobile — small-screen paddings are re-stated scoped below 768px (scoped rules beat the unscoped media queries)',
    /@media \(max-width: 768px\)[\s\S]*?\.checkout-page \{[^}]*padding: 16px 12px;/.test(designCss)
    && /@media \(max-width: 768px\)[\s\S]*?\.checkout-page \.checkout-form \{[^}]*padding: 20px 16px;/.test(designCss)
    && /@media \(max-width: 768px\)[\s\S]*?\.checkout-page \.checkout-summary \{[^}]*padding: 20px 16px;/.test(designCss));
  check('design css: the block adds NO animation at all (no @keyframes, no animation:) — so there is nothing to disable under prefers-reduced-motion, and no extra reduced-motion block that would move the file\'s first one',
    !/@keyframes/.test(designCss) && !/animation:/.test(designCss)
    && !/@media \(prefers-reduced-motion/.test(designCss));

  // ---------- 7. Theme readability (fix/checkout-theme-readable) ----------
  // donal's report from his phone: in dark mode, text OUTSIDE the
  // fixed cards could not be read. The audit (see the PR body):
  // the footer sits on the backdrop with no background of its own;
  // .checkout-page set no colour, so unclassed text fell back to
  // the themed body colour (near-white in dark mode) on the fixed
  // light panel/cards; and the native phone controls (select
  // dropdowns, placeholders) had no colour-scheme, so the OS dark
  // scheme rendered them dark on the fixed white fields. These
  // checks pin the fixes — they FAIL on the pre-fix code
  // (verified in a worktree at the base SHA 782b613).
  check('design css (audit): the panel sets its own inherited text default (fixed #1a1a2e, 15.95:1 on the panel) and color-scheme: light, so no text inside it ever falls back to the themed body colour and native phone controls render light — while the panel rule itself stays byte-identical to PR #110',
    /\.checkout-page \{ color: #1a1a2e; color-scheme: light; \}/.test(designCss)
    && /\.checkout-page \{ background: #f7f7fa; border: 1px solid #e2e2e6; border-radius: 14px; padding: 24px; margin: 20px 0 50px; \}/.test(designCss));
  check('design css (audit): plain .field-msg has a fixed muted colour #52525c (6.66:1 on mint, 7.72:1 on white), declared BEFORE the --error/--ok modifiers so they still win at equal specificity by source order',
    (() => {
      const baseAt = designCss.indexOf('.checkout-page .field-msg {');
      const errAt = designCss.indexOf('.checkout-page .field-msg--error {');
      const okAt = designCss.indexOf('.checkout-page .field-msg--ok {');
      return baseAt >= 0 && errAt > baseAt && okAt > baseAt
        && /\.checkout-page \.field-msg \{[^}]*color: #52525c;/.test(designCss);
    })());
  check('design css (audit): input/textarea/picker placeholders are a fixed muted #52525c at full opacity (7.72:1 on white — readable on the fixed white fields in both themes, not the UA default grey under the OS dark scheme)',
    /\.checkout-page \.checkout-form input::placeholder, \.checkout-page \.checkout-form textarea::placeholder, \.checkout-page \.search-picker-input::placeholder \{[^}]*color: #52525c;[^}]*opacity: 1;/.test(designCss));
  check('design css (audit): the dark-mode backdrop variant exists in the design block — html[data-theme="dark"] body:has(.checkout-page) with dark #14141f (the site\'s own dark --bg value)',
    /html\[data-theme="dark"\] body:has\(\.checkout-page\)\s*\{[^}]*background-color: #14141f;/.test(designCss));
  check('design css (audit): every text colour in the design block is a fixed hex — no theme-variable colour (var(--*)) for text on the fixed cream/mint/white surfaces; the only var is the theme-stable burgundy',
    (() => {
      const colors = [...designCss.matchAll(/color:\s*([^;]+);/g)].map((m) => m[1].trim());
      return colors.length > 0 && colors.every((c) => /^#[0-9a-fA-F]{6}$/.test(c) || c === 'var(--pill-burgundy)');
    })());
  check('design css (audit): the two kept colours are pinned — Order Summary warm cream #fff8e6 and form sections soft mint #e3f2e6, unchanged',
    /\.checkout-page \.checkout-summary \{[^}]*background: #fff8e6;/.test(designCss)
    && /\.checkout-page \.checkout-section \{[^}]*background: #e3f2e6;/.test(designCss));

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) {
    console.log('Failures:');
    failures.forEach((f) => console.log(`  - ${f}`));
    process.exit(1);
  }
})().catch((err) => {
  console.error('TEST CRASH:', err);
  process.exit(1);
});
