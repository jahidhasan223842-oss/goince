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
//   SCOPE: two rules — body:has(.checkout-page) and its
//   dark-mode variant html[data-theme="dark"]
//   body:has(.checkout-page), both wrapped in @media screen —
//   so ONLY the checkout page gets the backdrop; no other page,
//   and not the header. The panel itself (.checkout-page), the
//   hero, cards, buttons and fields are UNTOUCHED (same
//   declarations as PR #110, plus the panel's own inherited
//   text colour + color-scheme from fix/checkout-theme-
//   readable, which add no visual change in light mode).
//
//   THEME RULE (donal's requirement, changed 2026-11-30 by
//   fix/checkout-theme-readable): the backdrop FOLLOWS the
//   theme — light #e2e2e6 in light mode (unchanged from PR
//   #111), dark #14141f in dark mode (the site's own dark --bg
//   value). The old PR #110/#111 rule — identical in both
//   themes — is retired: it left the backdrop light grey in
//   dark mode while the footer text sitting on it (it has no
//   background of its own) turned light grey too, 1.45:1,
//   unreadable on donal's phone. Both variants use FIXED hex
//   + fixed rgba only — no theme var. Each beats the site's
//   body { background: var(--bg) } by specificity alone
//   (light (0,2,1), dark (0,3,2) vs 0,0,1); the dark theme
//   only redefines the --bg variable and never sets a body
//   background directly.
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
//   changed. The dark-backdrop + theme-audit checks in section
//   9 FAIL on the pre-fix code of fix/checkout-theme-readable
//   (verified in a worktree at its base SHA 782b613 — see that
//   PR's body).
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
// The dark-mode variant (fix/checkout-theme-readable): the
// html[data-theme="dark"] body:has(.checkout-page) rule that
// follows it in the same @media screen block.
const darkBackdropMatch = designCss.match(/html\[data-theme="dark"\] body:has\(\.checkout-page\)\s*\{([\s\S]*?)\}/);
const darkBackdropCss = darkBackdropMatch ? darkBackdropMatch[1] : '';
const darkBackdropAt = designCss.indexOf('html[data-theme="dark"] body:has(.checkout-page)');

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
  check('background css: THEME RULE (donal, 2026-11-30) — the backdrop FOLLOWS the theme: light #e2e2e6 in light mode, dark #14141f in dark mode (the old "identical in both themes" rule is retired — it left the footer unreadable in dark mode). #14141f is the site\'s own dark --bg value',
    /background-color: #e2e2e6;/.test(backdropCss)
    && darkBackdropAt >= 0 && /background-color: #14141f;/.test(darkBackdropCss)
    && /\[data-theme="dark"\]\s*\{[^}]*--bg: #14141f;/.test(cssNoComments));
  check('background css: the dark backdrop variant lives in the same @media screen block as the light rule and comes after it, so it wins in dark mode (print still keeps its white page)',
    (() => {
      const screenAt = designCss.indexOf('@media screen');
      const heroAt = designCss.indexOf('.checkout-hero {');
      return screenAt >= 0 && screenAt < backdropAt && backdropAt < darkBackdropAt && darkBackdropAt < heroAt;
    })());
  check('background css: the dark backdrop uses NO theme var and NO hex outside the palette (fixed #14141f only), and its rgba()s are palette colours (gold + navy + white dots) at quiet alphas (<= 0.12)',
    !/var\(--/.test(darkBackdropCss)
    && (() => {
      const found = [...new Set((darkBackdropCss.match(/#[0-9a-fA-F]{3,8}/g) || []).map((h) => h.toLowerCase()))];
      return found.length === 1 && found[0] === '#14141f';
    })()
    && (() => {
      const found = darkBackdropCss.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*[\d.]+\s*\)/g) || [];
      return found.length > 0 && found.every((r) => {
        const m = r.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/);
        const isPalette = (m[1] === '26' && m[2] === '26' && m[3] === '46')
          || (m[1] === '240' && m[2] === '165' && m[3] === '0')
          || (m[1] === '255' && m[2] === '255' && m[3] === '255');
        return isPalette && Number(m[4]) <= 0.12;
      });
    })());
  check('background css: the dark backdrop keeps the same 3-layer structure (gold glow, navy glow, fine dots on a 22px tile — no image, no linear gradient); only the dot colour flips to faint white so the texture still reads on dark',
    (darkBackdropCss.match(/radial-gradient\(/g) || []).length === 3
    && /radial-gradient\(ellipse 820px 340px at 50% -70px, rgba\(240, 165, 0, 0\.10\), rgba\(240, 165, 0, 0\) 70%\)/.test(darkBackdropCss)
    && /radial-gradient\(ellipse 1100px 480px at 50% -140px, rgba\(26, 26, 46, 0\.12\), rgba\(26, 26, 46, 0\) 70%\)/.test(darkBackdropCss)
    && /radial-gradient\(rgba\(255, 255, 255, 0\.05\) 1px, rgba\(255, 255, 255, 0\) 1\.5px\)/.test(darkBackdropCss)
    && !/url\(/.test(darkBackdropCss) && !/linear-gradient/.test(darkBackdropCss)
    && /background-size: auto, auto, 22px 22px;/.test(darkBackdropCss)
    && /background-repeat: no-repeat, no-repeat, repeat;/.test(darkBackdropCss));
  check('background css: the dark backdrop is genuinely dark, so the fixed light panel (#f7f7fa) still separates from it in dark mode',
    luminance('#14141f') < luminance('#f7f7fa'));

  // ---------- 2. Scoping: checkout page ONLY ----------
  check('background css: the backdrop selector is checkout-scoped — exactly two body:has( rules in the whole file (comments stripped): the light rule and its dark variant, both body:has(.checkout-page)',
    (cssNoComments.match(/body:has\(/g) || []).length === 2
    && (cssNoComments.match(/body:has\(\.checkout-page\)/g) || []).length === 2
    && (cssNoComments.match(/html\[data-theme="dark"\] body:has\(\.checkout-page\)/g) || []).length === 1);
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
        && found.every((h) => ['#f7f7fa', '#e2e2e6', '#ffffff', '#1a1a2e', '#2c2c4a', '#f0a500', '#b9b9c2', '#52525c', '#881337', '#1f7a30', '#e3f2e6', '#d62839', '#9c6600', '#fff8e6', '#5c4600', '#ea580c', '#dc2626', '#be123c', '#14141f'].includes(h));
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

  // ---------- 9. Theme readability audit (fix/checkout-theme-readable) ----------
  // donal's report from his real phone: in dark mode, text OUTSIDE
  // the fixed cards could not be read. The audit resolved every
  // text on the page against its background in BOTH themes:
  //
  //   (1) THE FOOTER — the headline find. .site-footer has NO
  //       background of its own (color: var(--text-muted)), so it
  //       sits directly on the page backdrop. In dark mode its
  //       text is #bcbcc9 and the PR #111 backdrop was fixed
  //       light grey #e2e2e6 in both modes: 1.45:1 — the shop
  //       name, About paragraph, phone/email/address/hours,
  //       Quick Links, Policies links, Newsletter text, trust
  //       line, payment-methods line and © line were all
  //       unreadable. (Light mode was fine, 5.98:1 — which is
  //       why the deploy-browser checks, looking at the panel,
  //       missed it.) Fixed by the dark backdrop below; no
  //       footer rule is touched.
  //   (2) NO INHERITED-TEXT SAFETY NET — .checkout-page set no
  //       color, so any text without its own scoped rule fell
  //       back to body { color: var(--text) } — near-white
  //       #f2f2f5 in dark mode — on the fixed light panel /
  //       white form / mint sections / cream summary. The named
  //       classes were all covered; the live holes were the
  //       unclassed ones: plain .field-msg (its base rule sets
  //       no colour; JS only colours it via --error/--ok), any
  //       future text node, and the prefill-note link. Fixed by
  //       the panel's own inherited default + the .field-msg
  //       base colour.
  //   (3) NATIVE PHONE CONTROLS — the page declared no
  //       color-scheme, so on a dark-mode phone the OS rendered
  //       the native select dropdowns (district / area /
  //       delivery / payment, incl. the no-JS fallback selects)
  //       and the input placeholders from its dark scheme —
  //       dark option text on the OS dark popup, light-grey
  //       placeholder on the fixed white fields. Fixed by
  //       color-scheme: light on the panel + a fixed
  //       placeholder colour.
  //
  //   Checked and NOT broken (no change): hero, step pills,
  //   cream summary + all its lines, mint sections + titles /
  //   labels / hints / errors, prefill note + link, payment box
  //   + number + Copy button, gateway box, search-picker
  //   dropdown + options, Place Order (enabled / disabled /
  //   loading), review list + totals, loyalty box, order-notes
  //   textarea, min-order notice, server error line — all
  //   already fixed dark hex on fixed light surfaces, AA.
  //   Header (navy), announcement bar (gold/navy), shop drawer,
  //   side-cart tab, mini-cart drawer, toast, mobile bottom nav,
  //   WhatsApp float, push banner — all theme-correct already
  //   (themed surface + themed text, or fixed navy/gold pairs).
  //
  //   The dark-backdrop + new-rule checks below FAIL on the
  //   pre-fix code (verified in a worktree at the base SHA
  //   782b613); the already-covered rows are regression guards.
  const darkMuted = (cssNoComments.match(/\[data-theme="dark"\]\s*\{[^}]*--text-muted:\s*(#[0-9a-fA-F]{6});/) || [])[1];
  check('theme audit: the footer text sitting on the backdrop is readable on the NEW dark backdrop — dark-mode --text-muted on #14141f is >= 4.5:1 (it was 1.45:1 on the old fixed light-grey backdrop)',
    !!darkMuted && contrast(darkMuted, '#14141f') >= 4.5 && contrast(darkMuted, '#e2e2e6') < 4.5);
  check('theme audit: native controls render light — .checkout-page sets color-scheme: light (phone select dropdowns + placeholders match the fixed white fields in both themes)',
    /\.checkout-page \{[^}]*color-scheme: light;/.test(designCss));
  check('theme audit: no theme-variable colour (var(--*)) is used for text on the fixed cream/mint/white surfaces — every text colour in the design block is a fixed dark hex (the one exception is the theme-stable burgundy var)',
    (() => {
      const colors = [...designCss.matchAll(/color:\s*([^;]+);/g)].map((m) => m[1].trim());
      return colors.length > 0 && colors.every((c) => /^#[0-9a-fA-F]{6}$/.test(c) || c === 'var(--pill-burgundy)');
    })());
  // Every text on a fixed surface, and the fixed colour its
  // scoped rule assigns it (each row is its own check).
  const fixedText = [
    ['panel default — any unclassed text inside the panel', /\.checkout-page \{ color: #1a1a2e; color-scheme: light; \}/],
    ['summary heading', /\.checkout-page \.checkout-summary h3 \{[^}]*color: #1a1a2e;/],
    ['summary item name', /\.checkout-page \.summary-item-name \{[^}]*color: #1a1a2e;/],
    ['summary muted (variant / qty)', /\.checkout-page \.summary-item-variant, \.checkout-page \.summary-item-qty \{[^}]*color: #52525c;/],
    ['summary item price', /\.checkout-page \.summary-item-price \{[^}]*color: #1a1a2e;/],
    ['summary totals lines', /\.checkout-page \.summary-totals p \{[^}]*color: #52525c;/],
    ['summary reassurance lines', /\.checkout-page \.checkout-reassure \{[^}]*color: #52525c;/],
    ['summary grand total (burgundy var — theme-stable #881337)', /\.checkout-page \.summary-grand-total span:last-child \{[^}]*color: var\(--pill-burgundy\);/],
    ['section title', /\.checkout-page \.checkout-section-title \{[^}]*color: #1a1a2e;/],
    ['form label', /\.checkout-page \.checkout-form label \{[^}]*color: #1a1a2e;/],
    ['field hint', /\.checkout-page \.field-hint \{[^}]*color: #52525c;/],
    ['plain field-msg (no modifier — the unclassed hole)', /\.checkout-page \.field-msg \{[^}]*color: #52525c;/],
    ['field error', /\.checkout-page \.field-msg--error \{[^}]*color: #d62839;/],
    ['section error (deeper rose on mint)', /\.checkout-page \.checkout-section \.field-msg--error \{[^}]*color: #be123c;/],
    ['field ok (✓)', /\.checkout-page \.field-msg--ok \{[^}]*color: #1f7a30;/],
    ['inputs / textarea / selects (white fields)', /\.checkout-page \.checkout-form input, \.checkout-page \.checkout-form textarea, \.checkout-page \.checkout-form select \{[^}]*background: #ffffff;[^}]*color: #1a1a2e;/],
    ['placeholders (fixed muted, full opacity)', /::placeholder \{[^}]*color: #52525c;[^}]*opacity: 1;/],
    ['prefill note', /\.checkout-page \.checkout-prefill-note \{[^}]*color: #1a1a2e;/],
    ['payment box text', /\.checkout-page \.payment-number-box \{[^}]*color: #1a1a2e;/],
    ['payment number (dark gold on cream)', /\.checkout-page \.payment-number-box #payment-number-display \{[^}]*color: #9c6600;/],
    ['Copy button', /\.checkout-page \.payment-number-box #copy-btn \{[^}]*color: #1a1a2e;/],
    ['search-picker input', /\.checkout-page \.search-picker-input \{[^}]*color: #1a1a2e;/],
    ['search-picker option', /\.checkout-page \.search-picker-option \{[^}]*color: #1a1a2e;/],
    ['search-picker empty option', /\.checkout-page \.search-picker-option--empty \{[^}]*color: #52525c;/],
    ['review list line', /\.checkout-page \.checkout-review-list li \{[^}]*color: #1a1a2e;/],
    ['hero title (white on navy)', /\.checkout-page \.page-title \{[^}]*color: #ffffff;/],
    ['hero eyebrow (gold on navy)', /\.checkout-hero-eyebrow \{[^}]*color: #f0a500;/],
    ['hero sub (white on navy)', /\.checkout-hero-sub \{[^}]*color: #ffffff;/],
    ['step pill (muted on white)', /\.checkout-page \.checkout-steps span \{[^}]*color: #52525c;/],
    ['step pill active (white on navy)', /\.checkout-page \.checkout-steps span\.active \{[^}]*color: #ffffff;/],
    ['step pill done (green on mint)', /\.checkout-page \.checkout-steps span\.done \{[^}]*color: #1f7a30;/],
    ['Place Order (white on Buy Now gradient)', /\.checkout-page \.btn-place-order \{[^}]*color: #ffffff;/],
    ['server / min-order error line', /\.checkout-page \.error-msg \{[^}]*color: #d62839;/],
  ];
  fixedText.forEach(([label, re]) => {
    check(`theme audit: fixed text colour — ${label} has a scoped fixed-hex rule`, re.test(designCss));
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
