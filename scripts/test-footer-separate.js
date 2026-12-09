// Footer — its own separate navy band (fix/footer-separate).
//
//   donal: "fotart ta alada koro" — make the footer separate/distinct.
//   The site background is a professional powder blue / slate-blue
//   since PR #117 (light #c9dcf6 / dark #22304e — deliberately
//   DIFFERENT from the checkout page, per donal) and .site-footer
//   had NO background of its
//   own, so it blended straight into the page backdrop. Now the
//   footer is its own clearly separate band, bookending the page
//   with the header: the SAME deep navy as the site header (#1a1a2e
//   — the header's --navy value, written as a fixed literal so it is
//   identical in BOTH light and dark mode, like the checkout hero
//   and the admin-login gradient), with a thin gold top edge
//   (#f0a500, the site's gold, 3px — quiet, not loud).
//
//   FIXED LIGHT TEXT (both modes): the footer used to inherit theme
//   variables — dark text in light mode (#16161a headings, #52525c
//   muted) — which would be unreadable on fixed navy (1.06:1 and
//   2.21:1). Every footer text colour is therefore a FIXED light
//   literal, NO theme var. WCAG AA (>= 4.5:1) on navy #1a1a2e:
//     #ffffff headings ................. 17.06:1
//     #f2f2f5 links / body-bright ...... 15.27:1
//     #bcbcc9 body / muted / trust /
//       payments / copyright ..........  9.08:1
//     #f0a500 link hover (gold) ........  8.19:1
//     #e3f2e6 newsletter success msg
//       (mint, already in the palette)  14.71:1
//     #1a1a2e newsletter input text
//       on its fixed white field ...... 17.06:1
//     #52525c newsletter placeholder
//       on the white field ............  7.72:1
//
//   SCOPE: the footer is a shared component, so the checkout page's
//   footer gets the navy band too — expected and correct, it is the
//   same footer. The checkout PANEL itself (backdrop, cream Summary,
//   mint sections, hero) is NOT touched. Content, links, newsletter
//   form, order, layout, header, logo, cards, buttons, page
//   backgrounds and behaviour are all UNCHANGED — pure footer paint.
//   No new colour family: navy, gold, white, light greys and mint
//   are all already on the shop. No animation, no image, no
//   dark-mode variant rule at all.
//
//   The new-behaviour checks here FAIL on the pre-fix code: at the
//   base SHA the footer rule is just
//   `.site-footer { text-align: center; padding: 20px 0;
//   color: var(--text-muted); margin-top: 40px; }` — no background,
//   no gold edge, no fixed light text (verified in a worktree at
//   the base SHA — see the PR body). The unchanged checks PASS
//   there, as they should: nothing else changed.
//
//   This PR also retires one stale check in
//   scripts/test-website-background.js, which pinned the old state
//   (".site-footer still has NO background of its own") — that
//   premise is exactly what this PR changes.
//
// No live MySQL needed: CSS source checks + a direct EJS render of
//   the homepage and of the shared footer partial (same locals as
//   scripts/test-homepage-beauty.js / test-mobile-pwa.js).
//
// Run:  node scripts/test-footer-separate.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const renderFile = util.promisify(ejs.renderFile);
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const footerEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'footer.ejs'), 'utf8');
const checkoutEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'checkout.ejs'), 'utf8');
const indexPath = path.join(__dirname, '..', 'views', 'index.ejs');
const footerPath = path.join(__dirname, '..', 'views', 'partials', 'footer.ejs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// WCAG relative luminance / contrast, so the footer readability is
// verified from the actual pairs, not just claimed.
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

const NAVY = '#1a1a2e';
const GOLD = '#f0a500';

// Every .site-footer rule in the file (base rule + the mobile
// padding-bottom rule inside @media (max-width: 768px); the print
// rule lists .site-footer among other selectors, so it does not
// match this pattern). Comments are stripped, so the documented
// values in the header comment cannot fake a pass.
const footerRules = [...cssNoComments.matchAll(/\.site-footer[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
const footerCss = footerRules.join('\n');
// The base .site-footer rule itself (first exact `.site-footer {`
// rule — the mobile one further down only adds padding-bottom).
// Extracted by selector, not by "has a background", so the
// layout-preservation check below is meaningful on pre-fix code too.
const baseRuleMatch = cssNoComments.match(/(?:^|[}\n])\.site-footer \{([^}]*)\}/);
const baseRule = baseRuleMatch ? baseRuleMatch[1] : '';
const ruleBody = (re) => {
  const m = cssNoComments.match(re);
  return m ? m[1] : '';
};
const h3Css = ruleBody(/\.site-footer \.footer-grid h3 \{([^}]*)\}/);
const linkCss = ruleBody(/\.site-footer a \{([^}]*)\}/);
const linkHoverCss = ruleBody(/\.site-footer a:hover, \.site-footer a:focus-visible \{([^}]*)\}/);
const trustCss = ruleBody(/\.site-footer \.footer-trust \{([^}]*)\}/);
const paymentsCss = ruleBody(/\.site-footer \.footer-payments \{([^}]*)\}/);
const successCss = ruleBody(/\.site-footer \.success-msg \{([^}]*)\}/);
const inputCss = ruleBody(/\.site-footer form input\[type="email"\] \{([^}]*)\}/);
const placeholderCss = ruleBody(/\.site-footer form input\[type="email"\]::placeholder \{([^}]*)\}/);
const inputFocusCss = ruleBody(/\.site-footer form input\[type="email"\]:focus \{([^}]*)\}/);
// The new block: from its opening comment (the marker text sits
// inside the comment, so start at the comment's opening /* —
// otherwise the comment prose would survive the strip below and
// fake-fail the "nothing else in it" scans) to the ADMIN section
// that follows it. Comments are stripped, so the documented values
// in the header comment cannot fake a pass.
const blockMarker = css.indexOf('Footer — its own separate navy band');
const blockStart = blockMarker >= 0 ? css.lastIndexOf('/*', blockMarker) : -1;
const blockEnd = blockStart >= 0 ? css.indexOf('/* ---------- ADMIN ----------', blockStart) : -1;
const blockCss = (blockStart >= 0 && blockEnd > blockStart ? css.slice(blockStart, blockEnd) : '').replace(/\/\*[\s\S]*?\*\//g, '');

(async () => {
  console.log('Footer — its own separate navy band (fix/footer-separate) checks:');

  // ---------- 1. The navy band exists, fixed in both modes ----------
  check('navy: .site-footer has its own background, the header navy #1a1a2e', /background: #1a1a2e;/.test(baseRule));
  check('navy: the background is the header navy — :root --navy is #1a1a2e in BOTH themes, so the band matches the header exactly', (() => {
    const rootMatch = cssNoComments.match(/:root \{([\s\S]*?)\}/);
    const darkMatch = cssNoComments.match(/\[data-theme="dark"\] \{([\s\S]*?)\}/);
    const v = (block) => (block.match(/--navy:\s*(#[0-9a-fA-F]{6});/) || [])[1];
    return rootMatch && darkMatch && v(rootMatch[1]) === NAVY && v(darkMatch[1]) === NAVY;
  })());
  check('navy: exactly ONE .site-footer base-rule background in the whole file (a single fixed background — no dark-mode variant rule; the newsletter input’s white field is a separate scoped rule, not a footer background)', (cssNoComments.match(/(?:^|[}\n])\.site-footer \{[^}]*background:/g) || []).length === 1
    && !/\[data-theme="dark"\][^{]*\.site-footer/.test(cssNoComments));
  check('navy: the footer keeps its old layout (text-align center, padding 20px 0, margin-top 40px)', /text-align: center;/.test(baseRule) && /padding: 20px 0;/.test(baseRule) && /margin-top: 40px;/.test(baseRule));
  check('navy: the mobile rule still only adds bottom padding (76px + safe-area) so the footer is not hidden behind the bottom nav', footerRules.some((r) => /padding-bottom: calc\(76px \+ env\(safe-area-inset-bottom, 0px\)\);/.test(r) && !/background|color/.test(r)));
  check('navy: the footer is still hidden on print (display: none in the print list, untouched)', /\.admin-sidebar, \.admin-topbar, \.admin-topnav, \.admin-breadcrumb, \.no-print, \.site-header, \.site-footer, \.theme-toggle-btn, \.theme-toggle-fixed \{ display: none !important; \}/.test(cssNoComments));

  // ---------- 2. The gold top edge ----------
  check('gold edge: a thin gold top border exists on the footer (3px solid #f0a500 — the site gold)', /border-top: 3px solid #f0a500;/.test(baseRule));
  check('gold edge: the gold is the site gold — :root --accent is #f0a500, the same value the header logo and buttons use', /--accent: #f0a500;/.test(cssNoComments));
  check('gold edge: it is THIN and quiet (3px, not a loud band — no gold background, no gradient, padding unchanged at 20px 0)', !/background:[^;]*#f0a500/.test(baseRule) && !/linear-gradient/.test(baseRule) && /padding: 20px 0;/.test(baseRule));

  // ---------- 3. Fixed light text, every element, AA on navy ----------
  const pairs = [
    ['headings (.footer-grid h3)', '#ffffff', h3Css, /color: #ffffff;/],
    ['links (.site-footer a)', '#f2f2f5', linkCss, /color: #f2f2f5;/],
    ['body / muted base (.site-footer)', '#bcbcc9', baseRule, /color: #bcbcc9;/],
    ['trust line (.footer-trust)', '#bcbcc9', trustCss, /color: #bcbcc9;/],
    ['payments line (.footer-payments)', '#bcbcc9', paymentsCss, /color: #bcbcc9;/],
    ['newsletter success message (.success-msg, mint)', '#e3f2e6', successCss, /color: #e3f2e6;/],
  ];
  pairs.forEach(([label, fg, ruleCss, re]) => {
    check(`text: ${label} is a fixed light ${fg} with contrast ${contrast(fg, NAVY).toFixed(2)}:1 on navy (>= 4.5:1 AA)`, re.test(ruleCss) && contrast(fg, NAVY) >= 4.5);
  });
  check(`text: link hover / keyboard focus is gold #f0a500 with contrast ${contrast(GOLD, NAVY).toFixed(2)}:1 on navy (>= 4.5:1 AA, no new colour family)`, /color: #f0a500;/.test(linkHoverCss));
  check('text: NO theme variable is used for any footer text — every footer rule is fixed literals (no var(--text), --text-muted, --text-strong, --bg, --border, --surface)', !/var\(--(text|text-muted|text-strong|bg|border|surface)/.test(footerCss));
  check('text: the OLD light-mode colours are gone from the footer (headings were #16161a at 1.06:1 on navy, body was #52525c at 2.21:1 — both unreadable there)', !/#16161a/.test(footerCss) && !/color: #52525c;/.test(baseRule + h3Css + linkCss + trustCss + paymentsCss + successCss));
  check('text: the footer introduces no dark-mode variant at all — no [data-theme="dark"] selector mentions .site-footer anywhere in the file', !/\[data-theme="dark"\][^{]*\.site-footer/.test(cssNoComments) && !/\.site-footer[^{]*\[data-theme/.test(cssNoComments));
  check('text: the trust-line divider is a light hairline for navy (rgba white 0.25), NOT the old light-theme var(--border) grey', /border-top: 1px solid rgba\(255, 255, 255, 0\.25\);/.test(trustCss) && !/var\(--border\)/.test(trustCss));

  // ---------- 4. Newsletter field stays readable on navy ----------
  check(`newsletter: the email field is a fixed white field with navy text (#1a1a2e on #ffffff = ${contrast(NAVY, '#ffffff').toFixed(2)}:1)`, /background: #ffffff;/.test(inputCss) && /color: #1a1a2e;/.test(inputCss));
  check(`newsletter: the placeholder is fixed muted #52525c on the white field (${contrast('#52525c', '#ffffff').toFixed(2)}:1, >= 4.5:1)`, /color: #52525c;/.test(placeholderCss) && contrast('#52525c', '#ffffff') >= 4.5);
  check('newsletter: focusing the field shows the gold border (#f0a500), matching the site gold — no new colour', /border-color: #f0a500;/.test(inputFocusCss));
  check('newsletter: the Subscribe button is UNTOUCHED (.btn-primary is still gold var(--accent) on navy, which already reads on the navy footer)', /\.btn-primary \{ background: var\(--accent\); color: var\(--navy\);/.test(cssNoComments));

  // ---------- 5. Professional powder-blue site backgrounds (PR #117) ----------
  // The warm terracotta from PR #115 is gone: donal found it
  // unprofessional, and he asked for the site background to be
  // DIFFERENT from the checkout page. The backdrop is now a flat
  // powder blue, light #c9dcf6, dark slate-blue #22304e — no glow,
  // no dots, no gradient.
  check('unchanged: light powder-blue backdrop is #c9dcf6 (flat, @media screen)', /body:where\(:not\(\.admin-body\):not\(\.admin-login-body\)\) \{[^}]*background-color: #c9dcf6;/.test(cssNoComments));
  check('unchanged: dark slate-blue backdrop is #22304e (flat, distinct from checkout dark #14141f and footer navy #1a1a2e)', /html\[data-theme="dark"\] body:where\(:not\(\.admin-body\):not\(\.admin-login-body\)\) \{[^}]*background-color: #22304e;/.test(cssNoComments));
  check('unchanged: no terracotta hex #f3ddd2 / #2e1a12 anywhere in the stylesheet, comments included', !/#f3ddd2/i.test(css) && !/#2e1a12/i.test(css));
  check('unchanged: base body rule is still background: var(--bg) (the footer band does not touch the page backdrop)', /^body \{[^}]*background: var\(--bg\);/m.test(css));

  // ---------- 6. Checkout panel unchanged (its footer is the same shared footer) ----------
  const designMarker = css.indexOf('Checkout beautiful design (fix/checkout-beautiful-design)');
  const designStart = designMarker >= 0 ? css.lastIndexOf('/*', designMarker) : -1;
  const designEnd = css.indexOf('end fix/checkout-beautiful-design', designStart);
  const designCss = (designStart >= 0 && designEnd > designStart ? css.slice(designStart, designEnd) : '').replace(/\/\*[\s\S]*?\*\//g, '');
  const backdropMatch = designCss.match(/body:has\(\.checkout-page\)\s*\{([\s\S]*?)\}/);
  const backdropCss = backdropMatch ? backdropMatch[1] : '';
  const darkBackdropMatch = designCss.match(/html\[data-theme="dark"\] body:has\(\.checkout-page\)\s*\{([\s\S]*?)\}/);
  const darkBackdropCss = darkBackdropMatch ? darkBackdropMatch[1] : '';
  check('checkout: backdrop light is still grey #e2e2e6 (gold/navy glow + dots, byte-identical)', /background-color: #e2e2e6;/.test(backdropCss)
    && (backdropCss.match(/radial-gradient\(/g) || []).length === 3
    && /radial-gradient\(ellipse 820px 340px at 50% -70px, rgba\(240, 165, 0, 0\.12\), rgba\(240, 165, 0, 0\) 70%\)/.test(backdropCss));
  check('checkout: backdrop dark is still #14141f (gold glow + white dots, byte-identical)', /background-color: #14141f;/.test(darkBackdropCss)
    && (darkBackdropCss.match(/radial-gradient\(/g) || []).length === 3
    && /radial-gradient\(rgba\(255, 255, 255, 0\.05\) 1px, rgba\(255, 255, 255, 0\) 1\.5px\)/.test(darkBackdropCss));
  check('checkout: Order Summary is still warm cream #fff8e6 and form sections still soft mint #e3f2e6', /\.checkout-page \.checkout-summary \{ background: #fff8e6;/.test(designCss) && /\.checkout-page \.checkout-section \{ background: #e3f2e6;/.test(designCss));
  check('checkout: .checkout-page panel rule is byte-identical to PR #110', /\.checkout-page \{ background: #f7f7fa; border: 1px solid #e2e2e6; border-radius: 14px; padding: 24px; margin: 20px 0 50px; \}/.test(designCss));
  check('checkout: the checkout page includes the SAME shared footer partial (so its footer gets the navy band too — expected, same footer)', checkoutEjs.includes("<%- include('partials/footer') %>"));
  check('checkout: the new footer block never mentions the checkout page (no checkout selector, no panel rule)', !/checkout/.test(blockCss));

  // ---------- 7. Header / logo / cards / buttons / admin untouched ----------
  check('header: .site-header rule is byte-identical (navy, untouched)', /\.site-header \{ background: var\(--navy\); color: #fff; padding: 15px 0; \}/.test(cssNoComments));
  check('header: .logo rule is byte-identical (gold #f0a500, untouched)', /\.logo \{ font-size: 24px; font-weight: bold; color: #f0a500 !important; \}/.test(cssNoComments));
  check('unchanged: product card still sits on var(--surface)', /\.product-card \{ background: var\(--surface\);/.test(cssNoComments));
  check('unchanged: Buy Now button gradient untouched (#ea580c / #dc2626 / #be123c)', /\.btn-buy-now \{ background: linear-gradient\(135deg, #ea580c 0%, #dc2626 52%, #be123c 100%\);/.test(cssNoComments));
  check('unchanged: the new block contains no header / logo / card / button / admin selector', !/\.site-header|\.logo|\.product-card|\.btn-|\.admin/.test(blockCss));
  check('admin: .admin-body still paints itself from --admin-bg (not the footer navy)', /\.admin-body \{ background: var\(--admin-bg\); \}/.test(cssNoComments));
  check('admin: .admin-login-body still has its navy gradient (light + dark), untouched', /\.admin-login-body \{[^}]*background-color: #1a1a2e;[^}]*linear-gradient\(135deg, #1a1a2e 0%, #2c2c4a 100%\)/.test(cssNoComments) && /\[data-theme="dark"\] \.admin-login-body \{[^}]*background-color: #1a1a2e;[^}]*linear-gradient\(135deg, #1a1a2e 0%, #2c2c4a 100%\)/.test(cssNoComments));
  check('unchanged: the new footer block adds no animation, no image, no new colour family (only navy #1a1a2e, gold #f0a500, white, #f2f2f5, #bcbcc9, mint #e3f2e6, #b9b9c2, #52525c — all already on the shop)', (() => {
    const hexes = [...new Set((blockCss.match(/#[0-9a-fA-F]{6}/g) || []).map((h) => h.toLowerCase()))];
    const allowed = new Set(['#1a1a2e', '#f0a500', '#ffffff', '#f2f2f5', '#bcbcc9', '#e3f2e6', '#b9b9c2', '#52525c']);
    return hexes.length > 0 && hexes.every((h) => allowed.has(h)) && !/animation:|@keyframes|url\(|linear-gradient/.test(blockCss);
  })());

  // ---------- 8. Footer content / links unchanged ----------
  // fix/delivery-days-follow-setting: the About fallback is no
  // longer a hardcoded sentence — it is built from
  // deliveryDaysShort (Settings > Delivery), with the old sentence
  // kept only as the fallback when no setting is available. The
  // heading + the stored footer_about text are unchanged.
  check('content: shop name heading + About fallback text still in the footer', footerEjs.includes('<h3><%= siteName %></h3>') && footerEjs.includes('siteSettings.footer_about') && footerEjs.includes('Online shop in Bangladesh — Cash on Delivery, delivery in ') && footerEjs.includes('deliveryDaysShort'));
  check('content: contact lines still there (phone tel: link, email, address, hours, social links)', footerEjs.includes('href="tel:<%= shopPhone %>"') && footerEjs.includes('mailto:<%= siteSettings.shop_email %>') && footerEjs.includes('<%= siteSettings.shop_address %>') && footerEjs.includes('<%= siteSettings.footer_hours %>') && footerEjs.includes('Facebook') && footerEjs.includes('YouTube') && footerEjs.includes('Instagram'));
  check('content: Quick Links still there (About, Contact, Track Order, Cart)', footerEjs.includes('href="/about"') && footerEjs.includes('href="/contact"') && footerEjs.includes('href="/track-order"') && footerEjs.includes('href="/cart">Cart</a>'));
  check('content: Policies still there (Shipping, Return & Refund, Terms, Privacy)', footerEjs.includes('href="/shipping-policy"') && footerEjs.includes('href="/return-policy"') && footerEjs.includes('href="/terms"') && footerEjs.includes('href="/privacy-policy"'));
  check('content: Newsletter still there (same form action, email input, Subscribe button, success message slot)', footerEjs.includes('action="/newsletter/subscribe"') && footerEjs.includes('type="email" name="email"') && footerEjs.includes('>Subscribe</button>') && footerEjs.includes('class="success-msg"') && footerEjs.includes('Get Goince offers by email.'));
  check('content: trust line + payments line + copyright line still there, same text', footerEjs.includes('class="footer-trust"') && footerEjs.includes('24h Return (defective/wrong product)') && footerEjs.includes('class="footer-payments"') && footerEjs.includes('Payment: Cash on Delivery') && footerEjs.includes('&copy; <%= new Date().getFullYear() %> <%= siteName %>. All rights reserved.'));
  check('content: footer grid order unchanged (About, Quick Links, Policies, Newsletter — in that order)', footerEjs.indexOf('<%= siteName %></h3>') < footerEjs.indexOf('Quick Links') && footerEjs.indexOf('Quick Links') < footerEjs.indexOf('<h3>Policies</h3>') && footerEjs.indexOf('<h3>Policies</h3>') < footerEjs.indexOf('Newsletter'));

  // ---------- 9. Footer grid — four columns, one row (fix/footer-grid-trust-hover) ----------
  // donal (screenshot, red box around the left footer): the footer
  // had "sunk a bit inside". Root cause: .footer-grid was 3 columns
  // (2fr 1fr 1fr) but the markup has FOUR children — brand, Quick
  // Links, Policies, Newsletter — so the Newsletter wrapped onto a
  // second row under the brand column. Now the grid is 2fr 1fr 1fr
  // 1fr: brand stays wider, all four sit in ONE row. The mobile
  // collapse (1fr) and everything else about the footer are
  // unchanged. These checks FAIL on the pre-fix code (3 tracks).
  const footerGridCss = ruleBody(/\.footer-grid \{([^}]*)\}/);
  const gridStart = footerEjs.indexOf('footer-grid');
  const gridEnd = footerEjs.indexOf('<div class="container">', gridStart);
  const gridRegion = gridStart >= 0 && gridEnd > gridStart ? footerEjs.slice(gridStart, gridEnd) : '';
  const gridChildren = (gridRegion.match(/<h3>/g) || []).length;
  const gridTracks = (footerGridCss.match(/grid-template-columns:\s*([^;]+);/) || [])[1] || '';
  const trackCount = gridTracks.trim() ? gridTracks.trim().split(/\s+/).length : 0;
  check('grid: desktop .footer-grid is 4 columns, brand widest (2fr 1fr 1fr 1fr)', /grid-template-columns: 2fr 1fr 1fr 1fr;/.test(footerGridCss));
  check('grid: the number of grid tracks EQUALS the number of footer columns in the markup (4 = 4 — the wrapped-Newsletter bug was 3 tracks vs 4 children)', trackCount === 4 && gridChildren === 4 && trackCount === gridChildren);
  check('grid: the old 3-column value (2fr 1fr 1fr) is gone from the stylesheet', !/grid-template-columns: 2fr 1fr 1fr;/.test(cssNoComments));
  check('grid: the mobile collapse is unchanged (max-width 700px → 1 column, so phones still stack)', /@media \(max-width: 700px\) \{[\s\S]*?\.footer-grid \{ grid-template-columns: 1fr; \}/.test(cssNoComments));
  check('grid: no other breakpoint touches .footer-grid (only the desktop rule + the 700px collapse exist)', (cssNoComments.match(/\.footer-grid \{[^}]*grid-template-columns:[^}]*\}/g) || []).length === 2);
  check('grid: gap / padding / left-aligned text unchanged (24px gap, 24px 0 8px padding)', /gap: 24px;/.test(footerGridCss) && /padding: 24px 0 8px;/.test(footerGridCss) && /text-align: left;/.test(footerGridCss));

  // ---------- 10. Pages still render with the footer ----------
  const { buildMenuTree: bmt, buildMenuById } = require('../lib/categories');
  const catRows = [
    { id: 8, name: 'Home Appliances', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 1, slug: 'home-appliances', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 3 },
    { id: 12, name: 'Winter Collection', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 2, slug: 'winter-collection', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 1 },
  ];
  const menu = bmt(catRows);
  const products = [
    { id: 3, name: 'BINBOND 2521 Men\'s Luxury Quartz Watch', image: 'watch.jpg', price: 990, compare_at_price: 1250, stock: 15 },
    { id: 7, name: 'A.T.Z New Collection Hit Western Dress Two Piece Tops For Women', image: 'dress.jpg', price: 310, compare_at_price: 599, stock: 8 },
  ];
  let html = '';
  try {
    html = await renderFile(indexPath, {
      cartCount: 0, userName: null,
      siteSettings: { hero_title: 'Test', hero_subtitle: 'Test', announcement_text: '', logo_url: '/icons/icon-192.png', facebook_url: '' },
      theme: 'light', shopPhone: '01814697896', csrfToken: 'test-csrf', assetUrl: (p) => p, siteName: 'Goince', search: '',
      menuCategories: menu, menuById: buildMenuById(menu),
      displayCategories: [{ id: 8, name: 'Home Appliances', image_url: '' }],
      subCategories: [], breadcrumb: [], selectedCategory: '', selectedCategoryObj: null,
      isSeasonalCategory: false, selectedAudience: '', sort: 'newest', minPrice: '', maxPrice: '',
      products, bestSellers: products, variantProductIds: [7], optionProductIds: [],
      heroProduct: { id: 3, name: 'BINBOND 2521 Men\'s Luxury Quartz Watch', price: 990, image: 'watch.jpg' },
      banners: [],
    });
  } catch (e) {
    check('render: homepage renders (EJS)', false, String(e && e.message));
  }
  if (html) {
    check('render: homepage renders with header, footer and products (no template breakage)', html.includes('class="site-header"') && html.includes('class="site-footer"') && html.includes('BINBOND 2521 Men'));
    check('render: homepage footer still renders all four columns + trust + payments + copyright', html.includes('footer-grid') && html.includes('Quick Links') && html.includes('Policies') && html.includes('Newsletter') && html.includes('footer-trust') && html.includes('footer-payments') && html.includes('All rights reserved.'));
  }
  let footerHtml = '';
  try {
    footerHtml = await renderFile(footerPath, {
      siteName: 'Goince', siteSettings: { footer_about: 'About text', shop_email: 'shop@goince.com', shop_address: 'Chuadanga', footer_hours: '9am–9pm', facebook_url: 'https://facebook.com/goince' },
      shopPhone: '01814697896', paymentMethods: [{ method_name: 'bKash' }], assetUrl: (p) => p, userName: null,
      cartCount: 0, miniCart: [], miniCartSubtotal: 0, csrfToken: 'test-csrf', newsletterMsg: 'Subscribed!',
    });
  } catch (e) {
    check('render: footer partial renders (EJS)', false, String(e && e.message));
  }
  if (footerHtml) {
    check('render: footer partial renders the navy footer with newsletter success message, trust + payments lines', footerHtml.includes('class="site-footer"') && footerHtml.includes('Subscribed!') && footerHtml.includes('footer-trust') && footerHtml.includes('footer-payments') && footerHtml.includes('bKash'));
  }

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
