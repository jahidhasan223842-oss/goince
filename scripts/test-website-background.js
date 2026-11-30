// Website background — warm living terracotta (fix/website-background-live).
//
//   donal asked for the WEBSITE background to feel UNIQUE and LIVE
//   ("alive"), following the theme, while the logo and everything else
//   stays exactly as it is. The old backdrop was the flat near-white
//   grey #f7f7fa (light) / #14141f (dark). The new one is a warm
//   TERRACOTTA / clay blush — a colour family used NOWHERE else on the
//   shop (not navy, gold, mint, cream, burgundy, checkout grey, powder
//   blue, purple/magenta, teal or blue). Light #f3ddd2, dark #2e1a12
//   (same hue, ~20deg vs ~17deg, darker and richer, not flat black and
//   not the checkout's cool #14141f), each with a faint terracotta glow
//   at the top and a fine dot texture, static only (no image, no
//   animation).
//
//   SCOPE: customer-facing shop pages ONLY. The rule is
//   body:where(:not(.admin-body):not(.admin-login-body)) — :where()
//   contributes ZERO specificity, so the rule is (0,0,1), exactly like
//   the base body rule, and beats it only by coming AFTER it. It
//   therefore loses to the checkout backdrop (more specific AND later),
//   the admin panel and the admin login page (more specific, and never
//   matched thanks to the :not()s). The base body rule is UNTOUCHED
//   (still background: var(--bg)), so every component painting itself
//   with var(--bg) keeps its old colour. Wrapped in @media screen so
//   print keeps its white page.
//
//   READABILITY (the PR #114 lesson): text sitting directly on this
//   backdrop must clear WCAG AA in BOTH modes. Body text does, as do
//   section headings / empty-state lines. (The footer used to be
//   such text — it had no background of its own; since
//   fix/footer-separate it has its OWN fixed navy band #1a1a2e with
//   fixed light text, so it no longer sits on this backdrop at all
//   — see scripts/test-footer-separate.js.)
//
//   The new-behaviour checks here FAIL on the pre-fix code: the
//   terracotta rule does not exist at the base SHA (verified in a
//   worktree at the base SHA — see the PR body). The checkout /
//   header / admin checks PASS there, as they should: nothing else
//   changed.
//
// No live MySQL needed: CSS source checks + a direct EJS render of
//   the homepage (same locals as scripts/test-homepage-beauty.js).
//
// Run:  node scripts/test-website-background.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const renderFile = util.promisify(ejs.renderFile);
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const indexPath = path.join(__dirname, '..', 'views', 'index.ejs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// WCAG relative luminance / contrast, and hue, so the backdrop and
// its readability are verified, not just claimed.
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
function hue(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const d = max - min;
  let h = max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
function rgbDist(a, b) {
  return Math.sqrt([1, 3, 5].reduce((s, i) => s + Math.pow(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16), 2), 0));
}

const LIGHT_BG = '#f3ddd2';
const DARK_BG = '#2e1a12';

// The new rules (comments stripped, so the documented values in the
// header comment cannot fake a pass).
const lightMatch = cssNoComments.match(/body:where\(:not\(\.admin-body\):not\(\.admin-login-body\)\) \{([^}]*)\}/);
const lightCss = lightMatch ? lightMatch[1] : '';
const darkMatch = cssNoComments.match(/html\[data-theme="dark"\] body:where\(:not\(\.admin-body\):not\(\.admin-login-body\)\) \{([^}]*)\}/);
const darkCss = darkMatch ? darkMatch[1] : '';
const lightAt = cssNoComments.indexOf('body:where(:not(.admin-body):not(.admin-login-body))');
const darkAt = cssNoComments.indexOf('html[data-theme="dark"] body:where(:not(.admin-body):not(.admin-login-body))');
// The new block: from its opening comment to the .container rule that
// follows it (the block sits right after the base body rule).
const blockStart = css.indexOf('Website background — warm living terracotta');
const blockEnd = css.indexOf('.container { max-width: 1100px;', blockStart);
const blockCss = blockStart >= 0 && blockEnd > blockStart ? css.slice(blockStart, blockEnd) : '';
const blockNoComments = blockCss.replace(/\/\*[\s\S]*?\*\//g, '');

// Theme variables the footer / body text actually use.
const rootMatch = cssNoComments.match(/:root \{([\s\S]*?)\}/);
const rootCss = rootMatch ? rootMatch[1] : '';
const darkThemeMatch = cssNoComments.match(/\[data-theme="dark"\] \{([\s\S]*?)\}/);
const darkThemeCss = darkThemeMatch ? darkThemeMatch[1] : '';
const varVal = (block, name) => {
  const m = block.match(new RegExp(name + ':\\s*(#[0-9a-fA-F]{6});'));
  return m ? m[1].toLowerCase() : null;
};
const lightMuted = varVal(rootCss, '--text-muted');
const darkMuted = varVal(darkThemeCss, '--text-muted');
const lightText = varVal(rootCss, '--text');
const darkText = varVal(darkThemeCss, '--text');

(async () => {
  console.log('Website background — warm living terracotta (fix/website-background-live) checks:');

  // ---------- 1. The new backdrop exists, light + dark ----------
  check('backdrop: the site-wide terracotta rule exists (light #f3ddd2)', lightAt >= 0 && /background-color: #f3ddd2;/.test(lightCss));
  check('backdrop: the dark variant exists in the same hue family, darker (#2e1a12)', darkAt >= 0 && /background-color: #2e1a12;/.test(darkCss));
  check('backdrop: dark variant comes after the light rule, so it wins in dark mode', lightAt >= 0 && darkAt > lightAt);
  check('backdrop: exactly two terracotta body rules in the whole file (light + dark, no strays)', (cssNoComments.match(/body:where\(:not\(\.admin-body\):not\(\.admin-login-body\)\)/g) || []).length === 2);
  check('backdrop: both rules are wrapped in @media screen (print keeps its white page)', (() => {
    const screenAt = cssNoComments.indexOf('@media screen');
    if (screenAt < 0 || screenAt > lightAt) return false;
    const between = cssNoComments.slice(screenAt + '@media screen'.length, lightAt);
    return /^\s*\{\s*$/.test(between);
  })());
  check('backdrop: light + dark are the SAME hue family (hue 20.0deg vs 17.1deg, within 10deg) and dark is genuinely darker', Math.abs(hue(LIGHT_BG) - hue(DARK_BG)) <= 10 && luminance(DARK_BG) < luminance(LIGHT_BG));
  check('backdrop: light is pale (luminance 0.754) and dark is genuinely dark (luminance 0.014), so white cards separate in both modes', luminance(LIGHT_BG) > 0.6 && luminance(DARK_BG) < 0.05 && luminance(LIGHT_BG) < luminance('#ffffff') && luminance(DARK_BG) < luminance('#ffffff'));
  check('backdrop: the colour is UNIQUE — light #f3ddd2 is clearly distinct from every page colour already on the shop (cream, mint, checkout grey, old bg, pills-band blue)', ['#fff8e6', '#e3f2e6', '#e2e2e6', '#f7f7fa', '#e7f0f8'].every((h) => rgbDist(LIGHT_BG, h) >= 18));
  check('backdrop: the colour is UNIQUE — dark #2e1a12 is clearly distinct from the checkout dark #14141f and the old dark bg', rgbDist(DARK_BG, '#14141f') >= 20);
  check('backdrop: layers are radial gradients only — a terracotta glow fading to transparent + a fine dot texture (no image, no loud linear gradient, no animation)', (lightCss.match(/radial-gradient\(/g) || []).length === 2
    && /radial-gradient\(ellipse 900px 360px at 50% -80px, rgba\(192, 90, 46, 0\.10\), rgba\(192, 90, 46, 0\) 70%\)/.test(lightCss)
    && /radial-gradient\(rgba\(122, 62, 32, 0\.05\) 1px, rgba\(122, 62, 32, 0\) 1\.5px\)/.test(lightCss)
    && (darkCss.match(/radial-gradient\(/g) || []).length === 2
    && /radial-gradient\(ellipse 900px 360px at 50% -80px, rgba\(224, 122, 62, 0\.10\), rgba\(224, 122, 62, 0\) 70%\)/.test(darkCss)
    && /radial-gradient\(rgba\(255, 226, 205, 0\.05\) 1px, rgba\(255, 226, 205, 0\) 1\.5px\)/.test(darkCss)
    && !/url\(/.test(lightCss) && !/url\(/.test(darkCss)
    && !/linear-gradient/.test(lightCss) && !/linear-gradient/.test(darkCss)
    && !/animation:/.test(blockNoComments) && !/@keyframes/.test(blockNoComments));
  check('backdrop: glow + dots use terracotta-family rgba only, all alphas quiet (<= 0.10), dots repeat on a 22px tile', (() => {
    const found = [...lightCss.matchAll(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/g), ...darkCss.matchAll(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/g)];
    return found.length > 0 && found.every((m) => {
      const isTerracotta = (m[1] === '192' && m[2] === '90' && m[3] === '46')
        || (m[1] === '122' && m[2] === '62' && m[3] === '32')
        || (m[1] === '224' && m[2] === '122' && m[3] === '62')
        || (m[1] === '255' && m[2] === '226' && m[3] === '205');
      return isTerracotta && Number(m[4]) <= 0.10;
    }) && /background-size: auto, 22px 22px;/.test(lightCss) && /background-size: auto, 22px 22px;/.test(darkCss)
      && /background-repeat: no-repeat, repeat;/.test(lightCss) && /background-repeat: no-repeat, repeat;/.test(darkCss);
  })());
  check('backdrop: the new rules introduce exactly two hex colours (#f3ddd2 + #2e1a12) and no other hex', (() => {
    const found = [...new Set(((lightCss + darkCss).match(/#[0-9a-fA-F]{3,8}/g) || []).map((h) => h.toLowerCase()))];
    return found.length === 2 && found.includes('#f3ddd2') && found.includes('#2e1a12');
  })());
  check('backdrop: the new block sits right after the base body rule and BEFORE the checkout design block, so the checkout backdrop (later + more specific) still wins', blockStart >= 0 && blockStart < css.indexOf('Checkout beautiful design (fix/checkout-beautiful-design)'));

  // ---------- 2. The checkout keeps EXACTLY its current look ----------
  const designMarker = css.indexOf('Checkout beautiful design (fix/checkout-beautiful-design)');
  const designStart = designMarker >= 0 ? css.lastIndexOf('/*', designMarker) : -1;
  const designEnd = css.indexOf('end fix/checkout-beautiful-design', designStart);
  const designCss = (designStart >= 0 && designEnd > designStart ? css.slice(designStart, designEnd) : '').replace(/\/\*[\s\S]*?\*\//g, '');
  const backdropMatch = designCss.match(/body:has\(\.checkout-page\)\s*\{([\s\S]*?)\}/);
  const backdropCss = backdropMatch ? backdropMatch[1] : '';
  const darkBackdropMatch = designCss.match(/html\[data-theme="dark"\] body:has\(\.checkout-page\)\s*\{([\s\S]*?)\}/);
  const darkBackdropCss = darkBackdropMatch ? darkBackdropMatch[1] : '';
  check('checkout: backdrop light rule is byte-identical (grey #e2e2e6 + gold/navy glow + dots)', /background-color: #e2e2e6;/.test(backdropCss)
    && (backdropCss.match(/radial-gradient\(/g) || []).length === 3
    && /radial-gradient\(ellipse 820px 340px at 50% -70px, rgba\(240, 165, 0, 0\.12\), rgba\(240, 165, 0, 0\) 70%\)/.test(backdropCss)
    && /radial-gradient\(ellipse 1100px 480px at 50% -140px, rgba\(26, 26, 46, 0\.12\), rgba\(26, 26, 46, 0\) 70%\)/.test(backdropCss)
    && /radial-gradient\(rgba\(26, 26, 46, 0\.05\) 1px, rgba\(26, 26, 46, 0\) 1\.5px\)/.test(backdropCss));
  check('checkout: backdrop dark rule is byte-identical (dark #14141f + gold glow + white dots)', /background-color: #14141f;/.test(darkBackdropCss)
    && (darkBackdropCss.match(/radial-gradient\(/g) || []).length === 3
    && /radial-gradient\(ellipse 820px 340px at 50% -70px, rgba\(240, 165, 0, 0\.10\), rgba\(240, 165, 0, 0\) 70%\)/.test(darkBackdropCss)
    && /radial-gradient\(rgba\(255, 255, 255, 0\.05\) 1px, rgba\(255, 255, 255, 0\) 1\.5px\)/.test(darkBackdropCss));
  check('checkout: Order Summary is still warm cream #fff8e6 and form sections still soft mint #e3f2e6', /\.checkout-page \.checkout-summary \{ background: #fff8e6;/.test(designCss) && /\.checkout-page \.checkout-section \{ background: #e3f2e6;/.test(designCss));
  check('checkout: .checkout-page panel rule is byte-identical to PR #110', /\.checkout-page \{ background: #f7f7fa; border: 1px solid #e2e2e6; border-radius: 14px; padding: 24px; margin: 20px 0 50px; \}/.test(designCss));
  check('checkout: exactly two body:has( rules in the whole file (light + dark checkout only) — the new rule uses :where, not :has', (cssNoComments.match(/body:has\(/g) || []).length === 2 && (cssNoComments.match(/body:has\(\.checkout-page\)/g) || []).length === 2);
  check('checkout: the new terracotta rules never mention the checkout page (the header comment may explain the scoping in prose)', !/checkout-page/.test(lightCss + darkCss));
  check('checkout: the global body rule is untouched (still background: var(--bg)) and still the only bare body background rule', /^body \{[^}]*background: var\(--bg\);/m.test(css) && (css.match(/^body \{[^}]*background:/gm) || []).length === 1);

  // ---------- 3. Footer + on-backdrop text stay readable (PR #114 lesson) ----------
  check(`readability: muted text sitting directly on the NEW light backdrop is >= 4.5:1 (${lightMuted} on #f3ddd2 = ${contrast(lightMuted, LIGHT_BG).toFixed(2)}:1)`, !!lightMuted && contrast(lightMuted, LIGHT_BG) >= 4.5);
  check(`readability: muted text sitting directly on the NEW dark backdrop is >= 4.5:1 (${darkMuted} on #2e1a12 = ${contrast(darkMuted, DARK_BG).toFixed(2)}:1)`, !!darkMuted && contrast(darkMuted, DARK_BG) >= 4.5);
  check(`readability: body text on the new backdrop is >= 4.5:1 in both modes (light ${contrast(lightText, LIGHT_BG).toFixed(2)}:1, dark ${contrast(darkText, DARK_BG).toFixed(2)}:1)`, !!lightText && !!darkText && contrast(lightText, LIGHT_BG) >= 4.5 && contrast(darkText, DARK_BG) >= 4.5);
  check('readability: section titles inherit body text, so they clear AA too (same pairs as body text, both modes)', !!lightText && !!darkText && contrast(lightText, LIGHT_BG) >= 4.5 && contrast(darkText, DARK_BG) >= 4.5);
  // RETIRED by fix/footer-separate: the footer NO LONGER sits on the
  // backdrop — it has its own fixed navy band (#1a1a2e, gold top edge,
  // fixed light text), pinned in scripts/test-footer-separate.js. The
  // old check ("no background of its own, still uses --text-muted")
  // asserted the exact state this PR changes, so it is replaced by
  // a cross-check that the navy band exists.
  check('readability: the footer no longer relies on the backdrop — it has its own fixed navy band #1a1a2e (see scripts/test-footer-separate.js)', /\.site-footer \{[^}]*background: #1a1a2e;/.test(cssNoComments));
  check('readability: white cards still separate from the new backdrop (backdrop luminance below white in both modes)', luminance(LIGHT_BG) < luminance('#ffffff') && luminance(DARK_BG) < luminance('#ffffff'));

  // ---------- 4. Header / logo untouched ----------
  check('header: .site-header rule is byte-identical (navy, untouched)', /\.site-header \{ background: var\(--navy\); color: #fff; padding: 15px 0; \}/.test(cssNoComments));
  check('header: .logo rule is byte-identical (gold #f0a500, untouched)', /\.logo \{ font-size: 24px; font-weight: bold; color: #f0a500 !important; \}/.test(cssNoComments));
  check('header: the new block contains no header / logo selector', !/\.site-header/.test(blockNoComments) && !/\.logo/.test(blockNoComments));
  check('header: the new terracotta hexes appear nowhere else in the file (no header/card/button picked them up)', (cssNoComments.match(/#f3ddd2/g) || []).length === 1 && (cssNoComments.match(/#2e1a12/g) || []).length === 1);

  // ---------- 5. Admin + print untouched, nothing else recoloured ----------
  check('admin: .admin-body still paints itself from --admin-bg (not the terracotta)', /\.admin-body \{ background: var\(--admin-bg\); \}/.test(cssNoComments));
  check('admin: .admin-login-body still has its navy gradient (light + dark), untouched', /\.admin-login-body \{[^}]*background-color: #1a1a2e;[^}]*linear-gradient\(135deg, #1a1a2e 0%, #2c2c4a 100%\)/.test(cssNoComments) && /\[data-theme="dark"\] \.admin-login-body \{[^}]*background-color: #1a1a2e;[^}]*linear-gradient\(135deg, #1a1a2e 0%, #2c2c4a 100%\)/.test(cssNoComments));
  check('admin: the new block never matches an admin body (both admin classes excluded)', /body:where\(:not\(\.admin-body\):not\(\.admin-login-body\)\)/.test(blockNoComments));
  check('print: the print stylesheet still forces a white body on paper', /@media print[\s\S]*?body \{ background: #fff;/.test(css));
  check('unchanged: theme variables untouched (:root --bg #f7f7fa, dark --bg #14141f, --surface #ffffff, --pill-burgundy #881337, --card-foot-hover #e3f2e6)', /--bg: #f7f7fa;/.test(rootCss) && /--bg: #14141f;/.test(darkThemeCss) && /--surface: #ffffff;/.test(rootCss) && /--pill-burgundy: #881337;/.test(rootCss) && /--card-foot-hover: #e3f2e6;/.test(rootCss));
  check('unchanged: product card still sits on var(--surface)', /\.product-card \{ background: var\(--surface\);/.test(cssNoComments));
  check('unchanged: Buy Now button gradient untouched (#ea580c / #dc2626 / #be123c)', /\.btn-buy-now \{ background: linear-gradient\(135deg, #ea580c 0%, #dc2626 52%, #be123c 100%\);/.test(cssNoComments));
  check('unchanged: primary button still gold var(--accent) on navy', /\.btn-primary \{ background: var\(--accent\); color: var\(--navy\);/.test(cssNoComments));

  // ---------- 6. The homepage still renders ----------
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
    check('render: homepage footer still renders (its own navy band since fix/footer-separate — see test-footer-separate.js)', html.includes('footer-grid') && html.includes('footer-payments'));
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
