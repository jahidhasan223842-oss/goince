// Checkout page background (fix/checkout-background-professional).
//
//   DESIGN-ONLY PR: the checkout page gets its OWN background
//   behind/around the fixed panel — a soft grey in the shop's
//   palette (#e2e2e6, the border grey) with a faint gold + navy
//   glow at the top and a fine dot texture — so the white panel
//   separates clearly from its surround in BOTH light and dark
//   mode. Before this PR the panel sat on the site's plain
//   light background (light mode: #f7f7fa, the panel's own
//   colour) or its dark page background (dark mode: #14141f).
//
//   SCOPE: one rule only — body:has(.checkout-page), wrapped
//   in @media screen — so ONLY the checkout page gets the
//   backdrop; no other page, and not the header. The panel
//   itself (.checkout-page), the hero, cards, buttons and
//   fields are UNTOUCHED (same declarations as PR #110).
//
//   THEME RULE (donal's requirement, same as PR #110): the
//   backdrop looks IDENTICAL in light and dark mode. It uses
//   FIXED hex + fixed rgba only — no theme var, no
//   [data-theme="dark"] override. It beats the site's
//   body { background: var(--bg) } by specificity alone
//   (0,2,1 vs 0,0,1); the dark theme only redefines the --bg
//   variable and never sets a body background directly.
//
//   TWO CARD BACKGROUNDS (fix/checkout-admin-backgrounds):
//   donal screenshotted the checkout with the Order Summary
//   card and the form section cards boxed in red — no white
//   background on either. The Summary is now warm cream
//   #fff8e6 (gold-tinted, the payment box's own cream) and the
//   5 form section cards are soft mint #e3f2e6 (cool, the
//   prefill note's mint). Both are existing palette colours
//   (already on the design suite's allowlist, so no new colour
//   anywhere), clearly distinct from each other, from the white
//   form card and from the #e2e2e6 backdrop, and every text
//   colour on them clears WCAG AA — the section error red
//   #d62839 is only 4.29:1 on mint, so inside sections errors
//   use the deeper existing rose #be123c (5.42:1). Same fixed-
//   palette rule as the backdrop: fixed hex only, identical in
//   light and dark mode.
//
//   The new-behaviour checks here FAIL on the pre-fix code:
//   the backdrop rule does not exist at the base SHA (verified
//   in a worktree at the base SHA — see the PR body). The
//   render checks PASS there, as they should: no behaviour
//   changed.
//
// No live MySQL needed: source checks + direct EJS renders
// (same locals as scripts/test-checkout-design.js).
//
// Run:  node scripts/test-checkout-background.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const renderFile = util.promisify(ejs.renderFile);
const checkoutPath = path.join(__dirname, '..', 'views', 'checkout.ejs');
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

// WCAG relative luminance, so the backdrop/panel separation is
// verified, not just claimed (surfaces, not text — no 4.5:1
// bar; the backdrop must simply be clearly DARKER than the
// panel it frames, in both themes).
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
function rgbDist(a, b) {
  return Math.sqrt([1, 3, 5].reduce((s, i) => s + Math.pow(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16), 2), 0));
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

// The design block, same slice as scripts/test-checkout-design.js:
// from its opening comment to its explicit end marker. Comments
// are stripped before the scans, so the documented values in the
// header comment cannot fake a pass.
const designMarker = css.indexOf('Checkout beautiful design (fix/checkout-beautiful-design)');
const designStart = designMarker >= 0 ? css.lastIndexOf('/*', designMarker) : -1;
const designEnd = css.indexOf('end fix/checkout-beautiful-design', designStart);
const designCssRaw = designStart >= 0 && designEnd > designStart ? css.slice(designStart, designEnd) : '';
const designCss = designCssRaw.replace(/\/\*[\s\S]*?\*\//g, '');
// Whole-file scans run on comment-stripped CSS too — the header
// comment documents body:has(.checkout-page) in prose, which
// must not count as a rule.
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

// The backdrop rule: the one body:has(.checkout-page) rule.
const backdropMatch = designCss.match(/body:has\(\.checkout-page\)\s*\{([\s\S]*?)\}/);
const backdropCss = backdropMatch ? backdropMatch[1] : '';
const backdropAt = designCss.indexOf('body:has(.checkout-page)');

// The two card backgrounds (fix/checkout-admin-backgrounds).
const summaryMatch = designCss.match(/\.checkout-page \.checkout-summary \{([^}]*)\}/);
const summaryCss = summaryMatch ? summaryMatch[1] : '';
const sectionMatch = designCss.match(/\.checkout-page \.checkout-section \{([^}]*)\}/);
const sectionCss = sectionMatch ? sectionMatch[1] : '';
const sectionErrorMatch = designCss.match(/\.checkout-page \.checkout-section \.field-msg--error \{([^}]*)\}/);
const sectionErrorCss = sectionErrorMatch ? sectionErrorMatch[1] : '';
// The ACTUAL background hex each card rule declares (not the
// documented values — the differ/distinct checks below must read
// the CSS, or they would pass on pre-fix code too).
const bgHex = (rule) => {
  const m = rule.match(/background: (#[0-9a-fA-F]{6});/);
  return m ? m[1].toLowerCase() : null;
};
const summaryBg = bgHex(summaryCss);
const sectionBg = bgHex(sectionCss);

(async () => {
  // ---------- 1. The backdrop rule exists and is fixed-palette ----------
  check('background css: the backdrop rule body:has(.checkout-page) exists inside the checkout design block',
    backdropAt >= 0 && backdropCss.length > 0);
  check('background css: the backdrop rule is wrapped in @media screen (print keeps its white page, no backdrop on paper)',
    (() => {
      const screenAt = designCss.indexOf('@media screen');
      if (screenAt < 0 || screenAt > backdropAt) return false;
      const between = designCss.slice(screenAt + '@media screen'.length, backdropAt);
      return /^\s*\{\s*$/.test(between)
        && /body:has\(\.checkout-page\)\s*\{[\s\S]*?\}\s*\}/.test(designCss);
    })());
  check('background css: backdrop base is a fixed hex #e2e2e6 (the site\'s own border grey — clearly deeper than the panel\'s #f7f7fa)',
    /background-color: #e2e2e6;/.test(backdropCss));
  check('background css: backdrop layers are radial gradients only — a gold glow, a navy glow, and a fine dot texture (no image, no loud linear gradient)',
    (backdropCss.match(/radial-gradient\(/g) || []).length === 3
    && /radial-gradient\(ellipse 820px 340px at 50% -70px, rgba\(240, 165, 0, 0\.12\), rgba\(240, 165, 0, 0\) 70%\)/.test(backdropCss)
    && /radial-gradient\(ellipse 1100px 480px at 50% -140px, rgba\(26, 26, 46, 0\.12\), rgba\(26, 26, 46, 0\) 70%\)/.test(backdropCss)
    && /radial-gradient\(rgba\(26, 26, 46, 0\.05\) 1px, rgba\(26, 26, 46, 0\) 1\.5px\)/.test(backdropCss)
    && !/url\(/.test(backdropCss) && !/linear-gradient/.test(backdropCss));
  check('background css: backdrop glows fade out (both end transparent) and the dots repeat on a 22px tile, so there is no hard edge and no banding',
    /rgba\(240, 165, 0, 0\) 70%\)/.test(backdropCss) && /rgba\(26, 26, 46, 0\) 70%\)/.test(backdropCss)
    && /background-size: auto, auto, 22px 22px;/.test(backdropCss)
    && /background-repeat: no-repeat, no-repeat, repeat;/.test(backdropCss));
  check('background css: the backdrop uses NO theme var and NO hex outside the existing palette (fixed colours only)',
    !/var\(--/.test(backdropCss)
    && (() => {
      const found = [...new Set((backdropCss.match(/#[0-9a-fA-F]{3,8}/g) || []).map((h) => h.toLowerCase()))];
      return found.length === 1 && found[0] === '#e2e2e6';
    })());
  check('background css: every rgba() in the backdrop is a palette colour (navy + gold only) and all alphas are quiet (<= 0.12)',
    (() => {
      const found = backdropCss.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*[\d.]+\s*\)/g) || [];
      return found.length > 0 && found.every((r) => {
        const m = r.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/);
        const isPalette = (m[1] === '26' && m[2] === '26' && m[3] === '46')
          || (m[1] === '240' && m[2] === '165' && m[3] === '0');
        return isPalette && Number(m[4]) <= 0.12;
      });
    })());
  check('background css: the backdrop is provably the same in light and dark mode — no [data-theme] anywhere in the design block, and the dark theme never sets a body background directly',
    !/\[data-theme/.test(designCss) && !/\[data-theme="dark"\]\s+body/.test(cssNoComments)
    && /\[data-theme="dark"\]\s*\{[^}]*--bg: #14141f;/.test(cssNoComments));

  // ---------- 2. Scoping: checkout page ONLY ----------
  check('background css: the backdrop selector is checkout-scoped — exactly one body:has( rule in the whole file (comments stripped), and it is body:has(.checkout-page)',
    (cssNoComments.match(/body:has\(/g) || []).length === 1
    && (cssNoComments.match(/body:has\(\.checkout-page\)/g) || []).length === 1);
  check('background css: no bare body / main / html / .container background rule anywhere in the design block (nothing global changes)',
    !/(^|[\n}])\s*body\s*\{[^}]*background/.test(designCss)
    && !/(^|[\n}])\s*main\s*\{[^}]*background/.test(designCss)
    && !/(^|[\n}])\s*html\s*\{[^}]*background/.test(designCss)
    && !/\.container\s*\{[^}]*background/.test(designCss));
  check('background css: the site\'s global body rule is untouched (still background: var(--bg)) — the backdrop beats it by specificity (0,2,1 vs 0,0,1), not by editing it',
    /^body \{[^}]*background: var\(--bg\);/m.test(css)
    && (css.match(/^body \{[^}]*background:/gm) || []).length === 1);
  check('background css: the print stylesheet still forces a white body on paper',
    /@media print[\s\S]*?body \{ background: #fff;/.test(css));
  check('background css: no header rule in the design block (the navy header is untouched)',
    !/\.site-header/.test(designCss));

  // ---------- 3. The panel itself is UNTOUCHED ----------
  check('background css: .checkout-page panel rule is byte-identical to PR #110 (same #f7f7fa bg, border, radius, padding, margin)',
    /\.checkout-page \{ background: #f7f7fa; border: 1px solid #e2e2e6; border-radius: 14px; padding: 24px; margin: 20px 0 50px; \}/.test(designCss));
  check('background css: hero + form card unchanged, Order Summary is now warm cream #fff8e6 (not white — fix/checkout-admin-backgrounds), gold top kept',
    /\.checkout-hero \{ background: linear-gradient\(135deg, #1a1a2e 0%, #2c2c4a 100%\);/.test(designCss)
    && /\.checkout-page \.checkout-form \{ background: #ffffff; border: 1px solid #e2e2e6; border-top: 4px solid #1a1a2e;/.test(designCss)
    && /\.checkout-page \.checkout-summary \{ background: #fff8e6; border: 1px solid #e2e2e6; border-top: 4px solid #f0a500;/.test(designCss));
  check('background css: the backdrop is clearly DARKER than the panel and the white cards, so the panel separates (luminance: backdrop below panel below white)',
    luminance('#e2e2e6') < luminance('#f7f7fa') && luminance('#f7f7fa') < luminance('#ffffff'));

  // ---------- 4. Mobile + reduced motion ----------
  check('background css: the backdrop adds NO animation and NO reduced-motion block (nothing to disable), and sets no width that could overflow',
    !/@keyframes/.test(backdropCss) && !/animation:/.test(backdropCss)
    && !/@media \(prefers-reduced-motion/.test(designCss)
    && !/width:/.test(backdropCss) && !/min-width:/.test(backdropCss)
    && !/position: fixed/.test(backdropCss));

  // ---------- 5. Structure: everything from today still renders ----------
  const guestHtml = await renderCheckout();
  check('background render: .checkout-page wrapper + navy/gold hero band render, h1 still "Checkout"',
    guestHtml.includes('class="checkout-page"') && guestHtml.includes('class="checkout-hero"')
    && guestHtml.includes('class="checkout-hero-eyebrow"') && guestHtml.includes('Secure checkout')
    && /<h1 class="page-title">Checkout<\/h1>/.test(guestHtml)
    && guestHtml.includes('Cash on Delivery available'));
  check('background render: all 5 sections in order, numbered titles unchanged, single POST form',
    ['checkout-section-contact', 'checkout-section-address', 'checkout-section-delivery',
     'checkout-section-payment', 'checkout-section-review']
      .every((s, i, a) => guestHtml.includes(`id="${s}"`) && (i === 0 || guestHtml.indexOf(a[i - 1]) < guestHtml.indexOf(s)))
    && guestHtml.includes('>1. Contact</h4>') && guestHtml.includes('>2. Delivery Address</h4>')
    && guestHtml.includes('>3. Delivery</h4>') && guestHtml.includes('>4. Payment</h4>')
    && guestHtml.includes('>5. Review Your Order</h4>')
    && (guestHtml.match(/<form action="\/checkout" method="POST" class="checkout-form"/g) || []).length === 1);
  check('background render: every field keeps its name/id (name/email/phone/district/area/address_line/delivery_area/payment_method/transaction_id) + all field-msg spans + Place Order with its total',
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
  check('background render: Order Summary + reassurance + Review + 24h return copy still there; no separate village field (merged address line only)',
    guestHtml.includes('class="checkout-summary"') && guestHtml.includes('Order Summary')
    && guestHtml.includes('checkout-reassure') && guestHtml.includes('24h return')
    && !guestHtml.includes('id="village"') && !guestHtml.includes('name="village"'));
  check('background render: checkout.js still wired (script tag + CHECKOUT_SETTINGS + BD_DISTRICTS) and the order-success step flow is untouched',
    guestHtml.includes('window.BD_DISTRICTS') && guestHtml.includes('window.CHECKOUT_SETTINGS')
    && /src="\/js\/checkout\.js"/.test(guestHtml)
    && guestHtml.includes('class="checkout-steps"') && guestHtml.includes('1. Cart')
    && guestHtml.includes('2. Checkout') && guestHtml.includes('3. Done'));

  // ---------- 6. No-JS fallback: native selects stay in the DOM ----------
  check('background render: no-JS fallback — native district + area <select>s with the same names/values, form is novalidate so a plain submit still works',
    /<select name="district" id="district" required>/.test(guestHtml)
    && /<select name="area" id="area" data-selected="">/.test(guestHtml)
    && /<form action="\/checkout" method="POST" class="checkout-form" id="checkout-form" novalidate>/.test(guestHtml)
    && guestHtml.includes('class="search-picker" data-picker-field="district"')
    && guestHtml.includes('class="search-picker" data-picker-field="area"'));

  // ---------- 7. Settings modes still render (hidden = nothing) ----------
  const hiddenHtml = await renderCheckout({}, {
    checkout_email_mode: 'hidden', checkout_area_mode: 'hidden',
    checkout_address_line_mode: 'hidden', checkout_show_order_summary: '0',
    checkout_show_reassurance: '0', checkout_show_review: '0',
    checkout_show_prefill_note: '0', checkout_loyalty_visible: '0',
    checkout_order_notes_enabled: '1',
  });
  check('background render: hidden modes render nothing (no email/area/address_line inputs, no summary, no reassurance, no review) while Order Notes ON renders its textarea',
    !hiddenHtml.includes('id="email"') && !hiddenHtml.includes('id="area"')
    && !hiddenHtml.includes('id="address_line"')
    && !hiddenHtml.includes('class="checkout-summary"') && !hiddenHtml.includes('checkout-reassure')
    && !hiddenHtml.includes('id="checkout-section-review"')
    && hiddenHtml.includes('id="order_notes"') && hiddenHtml.includes('name="order_notes"')
    && hiddenHtml.includes('id="checkout-section-contact"')
    && hiddenHtml.includes('id="checkout-section-payment"')
    && hiddenHtml.includes('class="btn-primary btn-place-order"'));
  const notesOffHtml = await renderCheckout();
  check('background render: Order Notes OFF (default) renders no notes section; loyalty box stays guest-hidden',
    !notesOffHtml.includes('id="order_notes"') && !notesOffHtml.includes('id="redeem_points"'));
  const pointsHtml = await renderCheckout({
    isLoggedIn: true, pointsBalance: 500, pointsValue: 50, loyaltyEnabled: true,
  });
  check('background render: logged-in customer with points sees the Loyalty Points section + redeem input',
    pointsHtml.includes('id="checkout-section-points"') && pointsHtml.includes('id="redeem_points"'));
  const pointsHiddenHtml = await renderCheckout({
    isLoggedIn: true, pointsBalance: 500, pointsValue: 50, loyaltyEnabled: true,
  }, { checkout_loyalty_visible: '0' });
  check('background render: loyaltyVisible OFF hides the points box even with a balance',
    !pointsHiddenHtml.includes('id="redeem_points"'));
  const minHtml = await renderCheckout({}, { checkout_min_order_amount: '2000' });
  check('background render: minimum order ৳2000 on a ৳990 cart shows the notice and disables Place Order',
    minHtml.includes('Minimum order amount is') && /class="btn-primary btn-place-order" disabled/.test(minHtml));
  check('background lib: server validation still follows the modes (hidden email/address_line never required)',
    co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi', address_line: 'H 1' }, { checkout_email_mode: 'hidden' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi' }, { checkout_address_line_mode: 'hidden' }).ok === true);

  // ---------- 8. Two card backgrounds: cream Summary, mint sections ----------
  check('card backgrounds: Order Summary is warm cream #fff8e6 (fixed hex, not a var, not white)',
    /background: #fff8e6;/.test(summaryCss) && !/var\(--/.test(summaryCss)
    && !/background: #ffffff;/.test(summaryCss));
  check('card backgrounds: form section cards are soft mint #e3f2e6 (fixed hex, not a var, not white)',
    /background: #e3f2e6;/.test(sectionCss) && !/var\(--/.test(sectionCss)
    && !/background: #ffffff;/.test(sectionCss) && !/background: #f7f7fa;/.test(sectionCss));
  check('card backgrounds: the two backgrounds DIFFER from each other (cream vs mint — warm vs cool, not two whites)',
    summaryBg && sectionBg && summaryBg !== sectionBg
    && Math.abs(luminance(summaryBg) - luminance(sectionBg)) >= 0.05
    && rgbDist(summaryBg, sectionBg) >= 25);
  check('card backgrounds: NEITHER background is white or near-white (both clearly tinted)',
    summaryBg && sectionBg
    && luminance(summaryBg) < 0.97 && luminance(sectionBg) < 0.97
    && rgbDist(summaryBg, '#ffffff') >= 20 && rgbDist(sectionBg, '#ffffff') >= 20);
  check('card backgrounds: BOTH are clearly distinct from the #e2e2e6 page backdrop (lighter, and warm/cool tinted vs neutral grey)',
    summaryBg && sectionBg
    && Math.abs(luminance(summaryBg) - luminance('#e2e2e6')) >= 0.05
    && Math.abs(luminance(sectionBg) - luminance('#e2e2e6')) >= 0.05
    && rgbDist(summaryBg, '#e2e2e6') >= 15 && rgbDist(sectionBg, '#e2e2e6') >= 15);
  check('card backgrounds: BOTH use existing palette colours only (cream = payment box cream, mint = prefill-note mint — no new colour in the design block)',
    (() => {
      const found = [...new Set((designCss.match(/#[0-9a-fA-F]{3,8}/g) || []).map((h) => h.toLowerCase()))];
      return found.includes('#fff8e6') && found.includes('#e3f2e6')
        && found.every((h) => ['#f7f7fa', '#e2e2e6', '#ffffff', '#1a1a2e', '#2c2c4a', '#f0a500', '#b9b9c2', '#52525c', '#881337', '#1f7a30', '#e3f2e6', '#d62839', '#9c6600', '#fff8e6', '#5c4600', '#ea580c', '#dc2626', '#be123c'].includes(h));
    })());
  check('card backgrounds: the white form card still separates both — cream Summary and mint sections sit on white, not on each other',
    /\.checkout-page \.checkout-form \{[^}]*background: #ffffff;/.test(designCss)
    && !/\.checkout-page \.checkout-section \{[^}]*background: #fff8e6;/.test(designCss));
  check('card backgrounds: section error text uses the deeper rose #be123c (base #d62839 is only 4.29:1 on mint, below AA)',
    /color: #be123c;/.test(sectionErrorCss)
    && /\.checkout-page \.field-msg--error \{[^}]*color: #d62839;/.test(designCss));
  const cardPairs = [
    ['summary text', '#1a1a2e', '#fff8e6'], ['summary muted', '#52525c', '#fff8e6'],
    ['summary grand total burgundy', '#881337', '#fff8e6'], ['summary discount green', '#1f7a30', '#fff8e6'],
    ['section text', '#1a1a2e', '#e3f2e6'], ['section muted', '#52525c', '#e3f2e6'],
    ['section valid green', '#1f7a30', '#e3f2e6'], ['section error rose', '#be123c', '#e3f2e6'],
  ];
  cardPairs.forEach(([label, fg, bg]) => {
    check(`card contrast: ${label} ${fg} on ${bg} is ${contrast(fg, bg).toFixed(2)}:1 (>= 4.5:1 AA)`,
      contrast(fg, bg) >= 4.5);
  });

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
