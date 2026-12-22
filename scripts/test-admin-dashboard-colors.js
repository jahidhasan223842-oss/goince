// Admin dashboard + whole-admin colours (fix/admin-dashboard-colors).
//
//   Donal's screenshots: the dashboard quick-action buttons, the
//   date-range controls, the stat/KPI cards, the admin top bar and
//   the dashboard tables all sat on the same flat background, and
//   hovering gave the same flat colour everywhere. He then widened
//   it: "admin panel er onno jao jaygate erkom thakle ta thik kore
//   daw" (fix the other places in the admin built the same flat way
//   too), and "pore jodi kono kichu add kora hoy, setateo jeno apply
//   hoy" (anything added later must inherit it too).
//
//   What changed (all in public/css/style.css + per-card classes in
//   views/admin/dashboard.ejs — no text, numbers, links, routes,
//   behaviour or layout):
//   1. KPI cards: each of the 10 cards gets its own accent-tinted
//      background (light pastel / dark deep tint, same hue family in
//      both themes) with a clearly deeper hover background; small
//      text darkens one step on hover in light mode so it stays AA.
//   2. Quick-action buttons: each of the six gets its OWN accent
//      tint (rest + hover, both themes) via a qa-* modifier class;
//      a button added later without a modifier falls back to the
//      shared blue tint + deeper hover. Light text is #0d5478
//      (the grouped #0d5a80 link list no longer includes the quick
//      links — same specificity, later in source, so it used to
//      beat the #0d5478 rule, and #0d5a80 fails AA on five of the
//      six new hover tints); dark text stays #8bb4ff.
//   3. Date-range controls: distinct filter-bar background, tinted
//      preset strip, pill hover; the selected pill is solid
//      --admin-blue-dark #146a9e with white text (5.86:1); the Apply
//      button is #146a9e (was #3478ef, white on it only 4.13:1) with
//      a #0d5478 hover. Date inputs keep var(--surface), already
//      distinct from the bar.
//   4. Top bar: deep professional teal #0f4c5c — a standard colour
//      that occurs NOWHERE else in the stylesheet (nearest other
//      palette colour is >= 25 RGB away) — SAME in both themes, like
//      the footer navy band. White text 9.51:1; bell badge darkened
//      to #c62f35 so its white text clears AA (was #e5484d, 3.91:1);
//      icon-button hover is the same white wash in both themes;
//      the active nav pill is a lighter teal step #155e6e.
//   5. Table + list rows: --table-stripe deepened (light #e6edf4 /
//      dark #182a45) and --table-hover deepened (light #c9d9e8 /
//      dark #24486e), so odd/even/hover are three visibly different
//      steps. The shared .admin-table rows carry it, which covers
//      every admin table (Orders, Products, Customers, Reviews,
//      Messages, ...); .invoice-items-table even rows use the stripe
//      too. Dashboard list rows (.analytics-attention-row,
//      .analytics-activity-row, .analytics-status-row) keep their
//      var(--bg) rest (already distinct from the new card tint) and
//      hover with --table-hover; .cat-row rests on the card tint;
//      low-stock rows rest on the surface with a --table-hover hover.
//      Links inside tinted rows/cards are a darker blue in light
//      mode (#0d5a80 — the old #1a7bb9 fails AA on every tint).
//      Low-stock colours are darkened in light mode (#7a4d00 /
//      #a32c2c) and lightened in dark mode (#f5c542 / #ffb4b4) so
//      they clear AA on stripe, hover and surface.
//   6. Whole admin, shared classes: one new variable --admin-card
//      (light #dde5ee / dark #22344e) is the rest background for the
//      shared card/panel classes (.admin-form, .stat-card,
//      .report-card, .stock-alert-box, .report-summary-card,
//      .analytics-panel, .invoice-box, .admin-profile-card,
//      .settings-link-card, .admin-content .empty-state) — scoped
//      under .admin-content so the shop's .admin-form uses (auth,
//      contact, track-order) and the shop's .empty-state (cart,
//      compare) are untouched. Cards hover with --table-hover + the
//      existing lift. Tabs/pills (.admin-tab, .settings-tab,
//      .report-tab, .admin-content .category-bar a) rest on the card
//      tint and hover with --table-hover; their selected states are
//      unchanged (gold / admin-blue / #146a9e). Buttons, status
//      pills, dropdown menus, the drawer and the login page are
//      deliberately untouched (see the PR body).
//   7. Future-proofing: the treatment lives on the shared variables
//      (--admin-card, --table-stripe, --table-hover, --dropdown-hover,
//      --admin-topbar) and the shared classes above — a card, row,
//      tab or panel added later inherits it by using the standard
//      class. No id selectors and no page-specific selectors in the
//      new block; a KPI added later without a kpi-* modifier falls
//      back to the card tint + table-hover hover.
//
//   The new-behaviour checks here FAIL on the pre-fix code: at the
//   base SHA the KPI cards are all var(--surface), the quick links
//   are var(--surface), the filter bar is var(--surface), the top
//   bar is var(--admin-blue) light / #0a1221 dark, --table-stripe is
//   #eef1f6 / #1a2947 and --table-hover is #e3f0f8 / #22344e —
//   verified by running this suite against the base-SHA CSS text
//   (see the PR body).
//
//   PR #124 (fix/admin-dashboard-hover-fixes): the KPI hover
//   small-text darkening is light-mode only (on the base SHA it is
//   unscoped, so in dark mode #33333d lands on the dark hover tints
//   at 1.0–1.4:1), and the six quick-action buttons each get their
//   own tint (on the base SHA they all share #d3e6f3 / #16324a and
//   the grouped #0d5a80 link list still includes them). The new
//   checks in sections 1–2 fail against the base-SHA CSS and pass
//   on the fixed CSS (see the PR body for the counts).
//
//   Elevation, same PR: cards, tables and list rows sit ABOVE the
//   page on --admin-elev / --admin-elev-row (rest) and hover with
//   --admin-elev-hover / --admin-elev-row-hover + lift. Light: soft
//   two-layer slate shadow; dark: deeper black + a faint light top
//   edge (inset 1px white) + the stronger border, because a plain
//   dark shadow disappears on the near-black page. A <tr> carries
//   no shadow (it cannot paint one under border-collapse:
//   collapse) — its table carries the elevation and the row lifts
//   via the cells. The top bar is a bar, not a card: no elevation.
//   The new checks in section 10 fail against the base-SHA CSS
//   (no --admin-elev variables, fixed black hover shadows) and
//   pass on the fixed CSS.
//
//   Panel-wide elevation, same PR (donal: "puro admin panel e ei
//   system kore daw"): the SAME two shadow pairs now cover the
//   whole panel, not just the dashboard + Activity table — the
//   date-range filter bar (which PR #124 first left flat), the
//   order-detail box, the invoice document, the Live Chat box, the
//   customer profile card + stat tiles, the category group + bulk
//   bar, the Add Product collapsible sections + option groups, and
//   every tab/pill (admin-tab, settings-tab, report-tab, admin
//   category-bar pills) on the row pair; the quick-action buttons
//   and the report-tab / category-bar pill hovers, which still
//   used fixed black shadows, now use var(--admin-elev-row-hover)
//   too. Static containers rest elevated and do NOT lift on hover
//   — only cards, rows, tabs, pills and the customer stat tiles
//   lift. The new checks in section 11 fail against the PR-head
//   CSS (edb8f5f: those classes have no elevation, the three
//   hovers still use fixed black shadows) and against the
//   base-SHA CSS, and pass on the fixed CSS.
//
// No live MySQL needed: CSS source checks + a direct EJS render of
// the dashboard (same locals shape as
// scripts/test-dashboard-professional-panels.js).
//
// Run:  node scripts/test-admin-dashboard-colors.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const renderFile = util.promisify(ejs.renderFile);
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const dashboardEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'dashboard.ejs'), 'utf8');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// WCAG relative luminance / contrast + RGB distance + hue.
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
// Assert AA and report the real ratio in the failure detail.
function checkContrast(name, fg, bg) {
  const ratio = contrast(fg, bg);
  check(`${name} (${fg} on ${bg} = ${ratio.toFixed(2)}:1)`, ratio >= 4.5, `only ${ratio.toFixed(2)}:1`);
}

// The new block: from its header comment to end of file.
const BLOCK_MARKER = 'ADMIN DASHBOARD + WHOLE-ADMIN COLOURS (fix/admin-dashboard-colors)';
const blockStart = css.indexOf(BLOCK_MARKER);
const blockCss = blockStart >= 0 ? css.slice(blockStart) : '';
const blockNoComments = blockCss.replace(/\/\*[\s\S]*?\*\//g, '');

// Extract every @media <query> { ... } balanced block as an array.
function mediaBlocksOf(text, query) {
  const out = [];
  const re = new RegExp(`@media\\s*\\(${query}\\)\\s*\\{`, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < text.length && depth > 0) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      i++;
    }
    out.push(text.slice(m.index, i));
  }
  return out;
}
const hoverCss = mediaBlocksOf(cssNoComments, 'hover:\\s*hover').join('\n');
const reducedCss = mediaBlocksOf(cssNoComments, 'prefers-reduced-motion:\\s*reduce').join('\n');

// Theme page/surface values (admin light override + dark block).
const PAGE = { light: '#eef1f5', dark: '#0b1120' };
const SURFACE = { light: '#f7f9fb', dark: '#111c2f' };

// ---------------------------------------------------------- 1 — KPI cards
const KPI = {
  pending: { label: "Today's pending orders", light: ['#fbe6ac', '#f2cd74'], dark: ['#40300f', '#574014'] },
  revenue: { label: 'Sales revenue', light: ['#c9e9d4', '#a9dcb9'], dark: ['#142e1d', '#1e4029'] },
  orders: { label: 'Orders in period', light: ['#cfe2fa', '#a9c8ef'], dark: ['#16294d', '#1e3f5e'] },
  aov: { label: 'Average order value', light: ['#ddd0f6', '#c0a8ee'], dark: ['#2b1f4a', '#382a5e'] },
  collected: { label: 'Collected revenue', light: ['#a8ddd0', '#8ccdbd'], dark: ['#0f2f2b', '#183f3a'] },
  customers: { label: 'New customers', light: ['#c0c9f8', '#aab6f2'], dark: ['#232c55', '#313c6e'] },
  products: { label: 'All-time products', light: ['#dde2e8', '#bcc8d6'], dark: ['#222d3d', '#2b3849'] },
  due: { label: 'Pending COD / due', light: ['#f7cbcb', '#efa9ab'], dark: ['#401d21', '#58272b'] },
  today: { label: "Today's revenue", light: ['#bfe6ef', '#93cfdf'], dark: ['#0e323d', '#174653'] },
  profit: { label: 'Profit in period', light: ['#dceab6', '#c3d98d'], dark: ['#283512', '#35451c'] },
};
const KPI_TEXT = {
  light: { muted: '#52525c', value: '#1a1a2e', link: '#0d5a80', hoverMuted: '#33333d', hoverLink: '#0a4a6b', up: '#0e6b37', down: '#a93232', hoverUp: '#0a5229', hoverDown: '#7e2424' },
  dark: { muted: '#d2d2dc', value: '#ffffff', link: '#8bb4ff', hoverMuted: '#d2d2dc', hoverLink: '#8bb4ff', up: '#4ade80', down: '#fca5a5', hoverUp: '#4ade80', hoverDown: '#fca5a5' },
};
console.log('KPI cards — per-card accent tints + hover');
for (const [key, def] of Object.entries(KPI)) {
  const restRe = new RegExp(`\\.analytics-kpi\\.kpi-${key}\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const hoverRe = new RegExp(`\\.analytics-kpi\\.kpi-${key}:hover\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const restLight = (blockNoComments.match(restRe) || [])[1];
  const hoverLight = (hoverCss.match(hoverRe) || [])[1];
  const darkRestRe = new RegExp(`\\[data-theme="dark"\\] \\.analytics-kpi\\.kpi-${key}\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const darkHoverRe = new RegExp(`\\[data-theme="dark"\\] \\.analytics-kpi\\.kpi-${key}:hover\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const restDark = (blockNoComments.match(darkRestRe) || [])[1];
  const hoverDark = (hoverCss.match(darkHoverRe) || [])[1];
  check(`KPI ${key}: rest/hover hexes present in both themes`,
    restLight === def.light[0] && hoverLight === def.light[1] && restDark === def.dark[0] && hoverDark === def.dark[1],
    `got light ${restLight}/${hoverLight} dark ${restDark}/${hoverDark}, expected light ${def.light.join('/')} dark ${def.dark.join('/')}`);
  if (restLight && hoverLight && restDark && hoverDark) {
    check(`KPI ${key}: rest differs from the page in both themes`,
      rgbDist(restLight, PAGE.light) >= 15 && rgbDist(restDark, PAGE.dark) >= 15,
      `light ${rgbDist(restLight, PAGE.light).toFixed(1)} dark ${rgbDist(restDark, PAGE.dark).toFixed(1)}`);
    check(`KPI ${key}: rest differs from the card surface in both themes`,
      rgbDist(restLight, SURFACE.light) >= 15 && rgbDist(restDark, SURFACE.dark) >= 15,
      `light ${rgbDist(restLight, SURFACE.light).toFixed(1)} dark ${rgbDist(restDark, SURFACE.dark).toFixed(1)}`);
    check(`KPI ${key}: hover differs from rest in both themes`,
      rgbDist(hoverLight, restLight) >= 20 && rgbDist(hoverDark, restDark) >= 15,
      `light ${rgbDist(hoverLight, restLight).toFixed(1)} dark ${rgbDist(hoverDark, restDark).toFixed(1)}`);
    for (const theme of ['light', 'dark']) {
      const t = KPI_TEXT[theme];
      const rest = theme === 'light' ? restLight : restDark;
      const hov = theme === 'light' ? hoverLight : hoverDark;
      checkContrast(`KPI ${key} ${theme} label`, t.muted, rest);
      checkContrast(`KPI ${key} ${theme} value`, t.value, rest);
      checkContrast(`KPI ${key} ${theme} foot link`, t.link, rest);
      checkContrast(`KPI ${key} ${theme} label on hover`, t.hoverMuted, hov);
      checkContrast(`KPI ${key} ${theme} value on hover`, t.value, hov);
      checkContrast(`KPI ${key} ${theme} foot link on hover`, t.hoverLink, hov);
    }
  }
}
// Cards differ from each other (pairwise rest distance).
for (const theme of ['light', 'dark']) {
  const keys = Object.keys(KPI);
  let min = 999;
  let pair = '';
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const d = rgbDist(KPI[keys[i]][theme][0], KPI[keys[j]][theme][0]);
      if (d < min) { min = d; pair = `${keys[i]}/${keys[j]}`; }
    }
  }
  check(`KPI ${theme}: every card differs from every other (min pairwise ${min.toFixed(1)}, ${pair})`,
    min >= (theme === 'light' ? 18 : 12), `min ${min.toFixed(1)} at ${pair}`);
}
// Trend colours on the revenue card.
check('KPI trend colours pass AA on the revenue card (rest + hover, both themes)',
  contrast(KPI_TEXT.light.up, KPI.revenue.light[0]) >= 4.5
  && contrast(KPI_TEXT.light.down, KPI.revenue.light[0]) >= 4.5
  && contrast(KPI_TEXT.light.hoverUp, KPI.revenue.light[1]) >= 4.5
  && contrast(KPI_TEXT.light.hoverDown, KPI.revenue.light[1]) >= 4.5
  && contrast(KPI_TEXT.dark.up, KPI.revenue.dark[0]) >= 4.5
  && contrast(KPI_TEXT.dark.down, KPI.revenue.dark[0]) >= 4.5
  && contrast(KPI_TEXT.dark.hoverUp, KPI.revenue.dark[1]) >= 4.5
  && contrast(KPI_TEXT.dark.hoverDown, KPI.revenue.dark[1]) >= 4.5,
  'a trend colour fails on the revenue tint');
// Hover small-text rules exist (light mode darkens label/foot/link/trends).
check('KPI foot links use the darker blue in light mode (rest rule exists)',
  /html:not\(\[data-theme="dark"\]\) \.analytics-kpi-foot a\s*\{[^}]*color:\s*#0d5a80 !important/.test(blockNoComments),
  'KPI foot-link rest rule missing');
check('KPI trend rest colours exist (light #0e6b37/#a93232, dark #4ade80/#fca5a5)',
  /\.analytics-kpi \.trend-up\s*\{[^}]*color:\s*#0e6b37/.test(blockNoComments)
  && /\.analytics-kpi \.trend-down\s*\{[^}]*color:\s*#a93232/.test(blockNoComments)
  && /\[data-theme="dark"\] \.analytics-kpi \.trend-up\s*\{[^}]*color:\s*#4ade80/.test(blockNoComments)
  && /\[data-theme="dark"\] \.analytics-kpi \.trend-down\s*\{[^}]*color:\s*#fca5a5/.test(blockNoComments),
  'a trend rest-colour rule is missing');
check('KPI hover darkens the small text in light mode (label/foot/link/trends)',
  /html:not\(\[data-theme="dark"\]\) \.analytics-kpi:hover \.analytics-kpi-label,\s*html:not\(\[data-theme="dark"\]\) \.analytics-kpi:hover \.analytics-kpi-foot\s*\{[^}]*color:\s*#33333d/.test(blockNoComments)
  && /html:not\(\[data-theme="dark"\]\) \.analytics-kpi:hover \.analytics-kpi-foot a\s*\{[^}]*color:\s*#0a4a6b/.test(blockNoComments)
  && /html:not\(\[data-theme="dark"\]\) \.analytics-kpi:hover \.trend-up\s*\{[^}]*color:\s*#0a5229/.test(blockNoComments)
  && /html:not\(\[data-theme="dark"\]\) \.analytics-kpi:hover \.trend-down\s*\{[^}]*color:\s*#7e2424/.test(blockNoComments),
  'light-mode hover text-darkening rules missing');
// PR #124, defect 1: the darkening must NOT leak into dark mode.
// On the base SHA the rules are unscoped, so in dark mode the label
// + foot sit at #33333d on the dark hover tints (1.0–1.4:1 —
// unreadable, seen live on Collected revenue / Sales revenue /
// Average order value). Every occurrence of a hover text selector
// must carry the light-mode scope, so the light rest text (#d2d2dc
// / #8bb4ff / #4ade80 / #fca5a5 — already contrast-checked against
// every dark hover tint above) is what dark mode hovers with.
for (const sel of ['\\.analytics-kpi-label', '\\.analytics-kpi-foot', '\\.trend-up', '\\.trend-down']) {
  const total = (hoverCss.match(new RegExp(`\\.analytics-kpi:hover ${sel}`, 'g')) || []).length;
  const lightScoped = (hoverCss.match(new RegExp(`html:not\\(\\[data-theme="dark"\\]\\) \\.analytics-kpi:hover ${sel}`, 'g')) || []).length;
  check(`KPI hover ${sel.replace(/\\/g, '')} darkening is light-mode only (${lightScoped}/${total} occurrences light-scoped)`,
    total >= 1 && total === lightScoped,
    total === 0 ? 'no hover rule for this text at all' : `${total - lightScoped} unscoped occurrence(s) would darken it in dark mode too`);
}
// The per-card hover beats the generic card hover tint (higher specificity).
check('KPI per-card hover beats the generic --table-hover card hover (0,3,0 vs 0,2,0)',
  /\.analytics-kpi\.kpi-\w+:hover/.test(blockNoComments),
  'no per-card :hover rule with the modifier class');

// ---------------------------------------------------------- 2 — quick links
console.log('Quick-action buttons — one accent tint per button (fix/admin-dashboard-hover-fixes)');
const QA = {
  add: { label: '＋ Add Product', href: '/admin/products', light: ['#fbe6ac', '#f2cd74'], dark: ['#40300f', '#574014'] },
  orders: { label: '🛒 View Orders', href: '/admin/invoices', light: ['#cfe2fa', '#a9c8ef'], dark: ['#16294d', '#1e3f5e'] },
  activity: { label: '📞 Calls & Activity', href: '/admin/activity', light: ['#b7dfc4', '#97d0a9'], dark: ['#142e1d', '#1e4029'] },
  messages: { label: '✉️ Messages', href: '/admin/messages', light: ['#ddd0f6', '#d0bef2'], dark: ['#2b1f4a', '#382a5e'] },
  homepage: { label: '⚙️ Edit Homepage', href: '/admin/settings', light: ['#bfe9de', '#93d3c2'], dark: ['#0d3330', '#183f3a'] },
  site: { label: '🌐 View Site', href: '/', light: ['#f7cbcb', '#f4b7b9'], dark: ['#401d21', '#58272b'] },
};
for (const [key, def] of Object.entries(QA)) {
  const restRe = new RegExp(`\\.admin-quick-links a\\.qa-${key}\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const hoverRe = new RegExp(`\\.admin-quick-links a\\.qa-${key}:hover\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const restLight = (blockNoComments.match(restRe) || [])[1];
  const hoverLight = (hoverCss.match(hoverRe) || [])[1];
  const darkRestRe = new RegExp(`\\[data-theme="dark"\\] \\.admin-quick-links a\\.qa-${key}\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const darkHoverRe = new RegExp(`\\[data-theme="dark"\\] \\.admin-quick-links a\\.qa-${key}:hover\\s*\\{[^}]*background:\\s*(#[0-9a-f]{6})`);
  const restDark = (blockNoComments.match(darkRestRe) || [])[1];
  const hoverDark = (hoverCss.match(darkHoverRe) || [])[1];
  check(`quick action ${key}: rest/hover hexes present in both themes`,
    restLight === def.light[0] && hoverLight === def.light[1] && restDark === def.dark[0] && hoverDark === def.dark[1],
    `got light ${restLight}/${hoverLight} dark ${restDark}/${hoverDark}, expected light ${def.light.join('/')} dark ${def.dark.join('/')}`);
  if (restLight && hoverLight && restDark && hoverDark) {
    check(`quick action ${key}: rest differs from the page in both themes`,
      rgbDist(restLight, PAGE.light) >= 15 && rgbDist(restDark, PAGE.dark) >= 15,
      `light ${rgbDist(restLight, PAGE.light).toFixed(1)} dark ${rgbDist(restDark, PAGE.dark).toFixed(1)}`);
    check(`quick action ${key}: rest differs from the card surface in both themes`,
      rgbDist(restLight, SURFACE.light) >= 15 && rgbDist(restDark, SURFACE.dark) >= 15,
      `light ${rgbDist(restLight, SURFACE.light).toFixed(1)} dark ${rgbDist(restDark, SURFACE.dark).toFixed(1)}`);
    check(`quick action ${key}: hover differs from rest in both themes`,
      rgbDist(hoverLight, restLight) >= 20 && rgbDist(hoverDark, restDark) >= 15,
      `light ${rgbDist(hoverLight, restLight).toFixed(1)} dark ${rgbDist(hoverDark, restDark).toFixed(1)}`);
    checkContrast(`quick action ${key} light text`, '#0d5478', restLight);
    checkContrast(`quick action ${key} light text on hover`, '#0d5478', hoverLight);
    checkContrast(`quick action ${key} dark text`, '#8bb4ff', restDark);
    checkContrast(`quick action ${key} dark text on hover`, '#8bb4ff', hoverDark);
  }
}
// The six buttons differ from each other (pairwise rest + hover).
for (const theme of ['light', 'dark']) {
  for (const state of [0, 1]) {
    const keys = Object.keys(QA);
    let min = 999;
    let pair = '';
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const d = rgbDist(QA[keys[i]][theme][state], QA[keys[j]][theme][state]);
        if (d < min) { min = d; pair = `${keys[i]}/${keys[j]}`; }
      }
    }
    check(`quick actions ${theme} ${state === 0 ? 'rest' : 'hover'}: every button differs from every other (min pairwise ${min.toFixed(1)}, ${pair})`,
      min >= (theme === 'light' ? 18 : 12), `min ${min.toFixed(1)} at ${pair}`);
  }
}
// The shared blue tint stays as the fallback for a button added later
// without a qa-* modifier (same values as PR #123).
const qlRest = (blockNoComments.match(/\.admin-quick-links a\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const qlHover = (hoverCss.match(/\.admin-quick-links a:hover\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const qlDarkRest = (blockNoComments.match(/\[data-theme="dark"\] \.admin-quick-links a\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const qlDarkHover = (hoverCss.match(/\[data-theme="dark"\] \.admin-quick-links a:hover\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
check('quick links: fallback rest/hover backgrounds still present in both themes',
  qlRest === '#d3e6f3' && qlHover === '#b4d4ea' && qlDarkRest === '#16324a' && qlDarkHover === '#1f4566',
  `got light ${qlRest}/${qlHover} dark ${qlDarkRest}/${qlDarkHover}`);
if (qlRest && qlHover && qlDarkRest && qlDarkHover) {
  checkContrast('quick links fallback light text', '#0d5478', qlRest);
  checkContrast('quick links fallback light text on hover', '#0d5478', qlHover);
  checkContrast('quick links fallback dark text', '#8bb4ff', qlDarkRest);
  checkContrast('quick links fallback dark text on hover', '#8bb4ff', qlDarkHover);
}
// The light text really is #0d5478: the grouped #0d5a80 link list no
// longer includes the quick links. Same specificity, later in source,
// so on the base SHA it beat the standalone rule — and #0d5a80 fails
// AA on five of the six new hover tints (4.27–4.42:1). Quick links
// are button-like links, so the standalone rule governs them now.
check('quick links: light text is the darker blue #0d5478 (standalone rule exists)',
  /html:not\(\[data-theme="dark"\]\) \.admin-quick-links a\s*\{[^}]*color:\s*#0d5478 !important/.test(blockNoComments),
  'light quick-link text rule missing');
check('quick links: NOT in the grouped #0d5a80 link list (it used to beat the #0d5478 rule)',
  !/html:not\(\[data-theme="dark"\]\) \.admin-quick-links a,/.test(blockNoComments),
  'quick links still listed in the grouped #0d5a80 rule — effective light text would be #0d5a80, which fails on the new hovers');

// ---------------------------------------------------------- 3 — date range
console.log('Date-range controls');
const fbBar = (blockNoComments.match(/\.analytics-filter\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const fbBarDark = (blockNoComments.match(/\[data-theme="dark"\] \.analytics-filter\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const fbStrip = (blockNoComments.match(/\.analytics-filter-presets\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const fbStripDark = (blockNoComments.match(/\[data-theme="dark"\] \.analytics-filter-presets\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const fbPillHover = (hoverCss.match(/\.analytics-filter-btn:not\(\.is-active\):hover\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
const fbPillHoverDark = (hoverCss.match(/\[data-theme="dark"\] \.analytics-filter-btn:not\(\.is-active\):hover\s*\{[^}]*background:\s*(#[0-9a-f]{6})/) || [])[1];
check('filter bar + preset strip have distinct backgrounds in both themes',
  fbBar === '#d3e2ef' && fbBarDark === '#16283c' && fbStrip === '#c6d8e8' && fbStripDark === '#0e1d2d',
  `got bar ${fbBar}/${fbBarDark} strip ${fbStrip}/${fbStripDark}`);
if (fbBar && fbBarDark) {
  check('filter bar differs from the page (both themes)',
    rgbDist(fbBar, PAGE.light) >= 15 && rgbDist(fbBarDark, PAGE.dark) >= 15,
    `light ${rgbDist(fbBar, PAGE.light).toFixed(1)} dark ${rgbDist(fbBarDark, PAGE.dark).toFixed(1)}`);
  check('filter bar differs from the surface (both themes)',
    rgbDist(fbBar, SURFACE.light) >= 15 && rgbDist(fbBarDark, SURFACE.dark) >= 15,
    'bar too close to the surface');
  checkContrast('filter label (muted) on the bar', '#52525c', fbBar);
  checkContrast('filter label (muted) on the dark bar', '#d2d2dc', fbBarDark);
}
check('inactive pills have a distinct hover background (both themes)',
  fbPillHover === '#b2cde3' && fbPillHoverDark === '#24405c',
  `got ${fbPillHover}/${fbPillHoverDark}`);
if (fbPillHover && fbPillHoverDark) {
  checkContrast('inactive pill text (muted) on hover', '#52525c', fbPillHover);
  checkContrast('inactive pill text (muted) on dark hover', '#d2d2dc', fbPillHoverDark);
}
check('selected pill stays clearly marked: solid #146a9e + white text, different from pill hover',
  /\.analytics-filter-btn\.is-active\s*\{[^}]*background:\s*#146a9e;[^}]*color:\s*#fff/.test(blockNoComments)
  && fbPillHover !== '#146a9e',
  'active pill is not the solid deep-blue pill');
checkContrast('selected pill white text', '#ffffff', '#146a9e');
check('Apply button is #146a9e with a #0d5478 hover (was #3478ef, white only 4.13:1)',
  /\.analytics-apply-btn\s*\{[^}]*background:\s*#146a9e;[^}]*color:\s*#fff/.test(blockNoComments)
  && /\.analytics-apply-btn:hover\s*\{[^}]*background:\s*#0d5478/.test(hoverCss),
  'Apply button colours missing');
checkContrast('Apply button white text', '#ffffff', '#146a9e');
checkContrast('Apply button white text on hover', '#ffffff', '#0d5478');
check('date inputs keep the surface background, already distinct from the bar',
  rgbDist(SURFACE.light, '#d3e2ef') >= 15 && rgbDist(SURFACE.dark, '#16283c') >= 15,
  'input background blends into the filter bar');

// ---------------------------------------------------------- 4 — top bar
console.log('Admin top bar');
const TOPBAR = '#0f4c5c';
check('top-bar colour variable exists (--admin-topbar: #0f4c5c, a deep professional teal)',
  /--admin-topbar:\s*#0f4c5c;/.test(cssNoComments), '--admin-topbar missing or wrong');
check('top bar uses the new colour in BOTH themes (same colour, like the footer navy band)',
  /\.admin-topbar\s*\{[^}]*background:\s*var\(--admin-topbar\);/.test(cssNoComments)
  && /\[data-theme="dark"\] \.admin-topbar\s*\{[^}]*background:\s*var\(--admin-topbar\);/.test(cssNoComments),
  'top bar colour differs between themes');
check('top bar is no longer WHMCS blue (light) or navy #0a1221 (dark)',
  !/\.admin-topbar\s*\{[^}]*background:\s*var\(--admin-blue\);/.test(cssNoComments)
  && !/\[data-theme="dark"\] \.admin-topbar\s*\{[^}]*background:\s*#0a1221;/.test(cssNoComments),
  'old top-bar colour still present');
check('top-bar hex occurs exactly once in the stylesheet (the variable definition)',
  (cssNoComments.match(/#0f4c5c/g) || []).length === 1,
  `occurs ${(cssNoComments.match(/#0f4c5c/g) || []).length} times`);
check('top-bar colour is unused elsewhere: >= 25 RGB away from every named palette colour, >= 10 from any other hex',
  (() => {
    // The colours donal named + the rest of the established palette:
    // footer/header navy, gold, powder-blue site background (both
    // themes), checkout cream/mint, burgundy pills, admin WHMCS blue
    // + slate, row stripe/hover + card tint, dropdown lavender,
    // success/danger greens/reds, checkout greys.
    const named = ['#1a1a2e', '#f0a500', '#c9dcf6', '#22304e', '#fff8e6', '#e3f2e6',
      '#881337', '#1a7bb9', '#146a9e', '#2c3e50', '#34495e', '#e6edf4', '#182a45',
      '#c9d9e8', '#24486e', '#dde5ee', '#ddd5f8', '#463c6b', '#1f7a30', '#16a34a',
      '#d62839', '#e2e2e6', '#14141f'];
    let minNamed = 999;
    let nearestNamed = '';
    for (const h of named) {
      const d = rgbDist(TOPBAR, h);
      if (d < minNamed) { minNamed = d; nearestNamed = h; }
    }
    const all = [...new Set(cssNoComments.match(/#[0-9a-f]{6}/g) || [])];
    const others = all.filter((h) => !['#0f4c5c', '#155e6e', '#0b3a46'].includes(h));
    let minAny = 999;
    let nearestAny = '';
    for (const h of others) {
      const d = rgbDist(TOPBAR, h);
      if (d < minAny) { minAny = d; nearestAny = h; }
    }
    console.log(`    nearest named palette colour to ${TOPBAR} is ${nearestNamed} at ${minNamed.toFixed(1)}; nearest any hex is ${nearestAny} at ${minAny.toFixed(1)} (a KPI dark hover tint, never next to the bar)`);
    return minNamed >= 25 && minAny >= 10;
  })(),
  'another palette colour is too close to the top-bar colour');
checkContrast('top-bar white text', '#ffffff', TOPBAR);
checkContrast('top-bar brand (white) ', '#ffffff', TOPBAR);
check('dark top-bar brand is white now, not gold #f0a500',
  /\[data-theme="dark"\] \.admin-topbar-brand\s*\{\s*color:\s*#fff/.test(cssNoComments)
  && !/\[data-theme="dark"\] \.admin-topbar-brand\s*\{\s*color:\s*#f0a500/.test(cssNoComments),
  'dark brand is still gold');
check('bell badge is #c62f35 (was #e5484d, white only 3.91:1)',
  /\.admin-bell-badge\s*\{[^}]*background:\s*#c62f35;/.test(cssNoComments),
  'badge colour not darkened');
checkContrast('bell badge white text', '#ffffff', '#c62f35');
check('bar avatar is a white circle with a teal letter in both themes',
  /\.admin-topbar \.admin-user-btn \.admin-user-avatar\s*\{[^}]*background:\s*#fff;[^}]*color:\s*var\(--admin-topbar\)/.test(cssNoComments)
  && /\[data-theme="dark"\] \.admin-topbar \.admin-user-btn \.admin-user-avatar\s*\{[^}]*background:\s*#fff;[^}]*color:\s*var\(--admin-topbar\)/.test(cssNoComments),
  'bar avatar rule missing');
checkContrast('bar avatar letter', TOPBAR, '#ffffff');
check('active nav pill is the lighter teal step #155e6e in both themes',
  /\.admin-topnav-link\.is-active,\s*\.admin-topnav-btn\.is-active\s*\{[^}]*background:\s*var\(--admin-topbar-active\)/.test(cssNoComments)
  && /\[data-theme="dark"\] \.admin-topnav-link\.is-active,\s*\[data-theme="dark"\] \.admin-topnav-btn\.is-active\s*\{[^}]*background:\s*var\(--admin-topbar-active\)/.test(cssNoComments),
  'active nav pill is not the teal step');
checkContrast('active nav white text', '#ffffff', '#155e6e');
check('icon-button hover is the same white wash in both themes',
  /\.admin-topbar-search-btn:hover,[\s\S]*?\.admin-user-btn:hover\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*\.14\)/.test(hoverCss)
  && /\[data-theme="dark"\] \.admin-topbar-search-btn:hover,[\s\S]*?\[data-theme="dark"\] \.admin-user-btn:hover\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*\.14\)/.test(hoverCss),
  'icon-button hover wash differs between themes');

// ---------------------------------------------------------- 5 — table rows
console.log('Dashboard table rows + shared row classes');
const stripeVals = [...cssNoComments.matchAll(/--table-stripe:\s*(#[0-9a-f]{6})/g)].map((m) => m[1]);
const stripeLight = stripeVals[0];
const stripeDark = stripeVals[1];
const hoverVals = [...cssNoComments.matchAll(/--table-hover:\s*(#[0-9a-f]{6})/g)].map((m) => m[1]);
const hoverLight = hoverVals[0];
const hoverDark = hoverVals[1];
check('row stripe + hover variables deepened (light #e6edf4/#c9d9e8, dark #182a45/#24486e)',
  stripeLight === '#e6edf4' && stripeDark === '#182a45' && hoverLight === '#c9d9e8' && hoverDark === '#24486e',
  `got stripe ${stripeLight}/${stripeDark} hover ${hoverLight}/${hoverDark}`);
if (stripeLight && hoverLight && stripeDark && hoverDark) {
  check('rows: odd (surface) / even (stripe) / hover are three distinct steps (both themes)',
    rgbDist(SURFACE.light, stripeLight) >= 18 && rgbDist(stripeLight, hoverLight) >= 25 && rgbDist(SURFACE.light, hoverLight) >= 25
    && rgbDist(SURFACE.dark, stripeDark) >= 18 && rgbDist(stripeDark, hoverDark) >= 25 && rgbDist(SURFACE.dark, hoverDark) >= 25,
    'row steps too close together');
  checkContrast('row body text on stripe', '#16161a', stripeLight);
  checkContrast('row body text on hover', '#16161a', hoverLight);
  checkContrast('row body text on dark stripe', '#f2f2f5', stripeDark);
  checkContrast('row body text on dark hover', '#f2f2f5', hoverDark);
  checkContrast('row link on stripe (light, darker blue)', '#0d5a80', stripeLight);
  checkContrast('row link on hover (light, darker blue)', '#0d5a80', hoverLight);
  checkContrast('row link on dark stripe', '#8bb4ff', stripeDark);
  checkContrast('row link on dark hover', '#8bb4ff', hoverDark);
}
check('old flat row colours are gone as the variable values (stripe #eef1f6, hover #e3f0f8; #22344e is now the card tint, not the hover)',
  stripeVals.length === 2 && !stripeVals.includes('#eef1f6')
  && hoverVals.length === 2 && !hoverVals.includes('#e3f0f8') && !hoverVals.includes('#22344e'),
  `stripe values ${JSON.stringify(stripeVals)}, hover values ${JSON.stringify(hoverVals)}`);
check('.admin-table rows use the stripe + hover (the shared class carries the treatment)',
  /\.admin-table tbody tr:nth-child\(even\)\s*\{[^}]*background:\s*var\(--table-stripe\);/.test(cssNoComments)
  && /\.admin-table tbody tr:hover\s*\{[^}]*background:\s*var\(--table-hover\);/.test(cssNoComments),
  'admin-table stripe/hover rules missing');
check('invoice line-item even rows use the stripe too',
  /\.invoice-items-table tbody tr:nth-child\(even\)\s*\{[^}]*background:\s*var\(--table-stripe\);/.test(cssNoComments)
  && /\.invoice-items-table tbody tr:hover\s*\{[^}]*background:\s*var\(--table-hover\);/.test(cssNoComments),
  'invoice-items stripe/hover rules missing');
check('links inside tinted rows/cards are the darker blue in light mode (beats the 0,8,1 link rule)',
  /html:not\(\[data-theme="dark"\]\)[^{]*\.admin-table a[^{]*\{[^}]*color:\s*#0d5a80 !important/.test(blockNoComments),
  'light row-link rule missing');
check('dashboard list rows rest on var(--bg) and hover with --table-hover',
  /\.analytics-attention-row\s*\{[^}]*background:\s*var\(--bg\)/.test(cssNoComments)
  && /\.analytics-activity-row\s*\{[^}]*background:\s*var\(--bg\)/.test(cssNoComments)
  && /\.analytics-status-row:hover,\s*\.analytics-attention-row:hover\s*\{[^}]*background:\s*var\(--table-hover\);/.test(cssNoComments)
  && /\.analytics-activity-row:hover\s*\{[^}]*background:\s*var\(--table-hover\)/.test(hoverCss),
  'dashboard list-row rest/hover missing (activity row had no hover at all)');
check('category rows rest on the card tint and hover with --table-hover',
  /\.cat-row\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.cat-row:hover\s*\{[^}]*background:\s*var\(--table-hover\);/.test(cssNoComments),
  'cat-row rest/hover missing');
check('low-stock rows rest on the surface with a --table-hover hover',
  /\.analytics-low-stock-list>div\s*\{[^}]*background:\s*var\(--surface\)/.test(blockNoComments)
  && /\.analytics-low-stock-list>div:hover\s*\{[^}]*background:\s*var\(--table-hover\)/.test(hoverCss),
  'low-stock row rest/hover missing');
check('inventory stat boxes hover with --table-hover',
  /\.analytics-inventory-stat:hover\s*\{[^}]*background:\s*var\(--table-hover\)/.test(hoverCss),
  'inventory-stat hover missing');
check('low-stock colours clear AA on surface, stripe and hover (both themes)',
  /\.analytics-low-stock-list \.stock-low\s*\{[^}]*color:\s*#7a4d00/.test(blockNoComments)
  && /\.analytics-low-stock-list \.stock-zero\s*\{[^}]*color:\s*#a32c2c/.test(blockNoComments)
  && /\[data-theme="dark"\] \.analytics-low-stock-list \.stock-low\s*\{[^}]*color:\s*#f5c542/.test(blockNoComments)
  && /\[data-theme="dark"\] \.analytics-low-stock-list \.stock-zero\s*\{[^}]*color:\s*#ffb4b4/.test(blockNoComments)
  && contrast('#7a4d00', '#c9d9e8') >= 4.5 && contrast('#a32c2c', '#c9d9e8') >= 4.5
  && contrast('#f5c542', '#24486e') >= 4.5 && contrast('#ffb4b4', '#24486e') >= 4.5,
  'scoped stock colours missing or failing');

// ---------------------------------------------------------- 6 — whole admin
console.log('Whole admin — shared cards, tabs, pills');
const CARD = { light: '#dde5ee', dark: '#22344e' };
check('--admin-card variable exists (light #dde5ee / dark #22344e)',
  /--admin-card:\s*#dde5ee;/.test(cssNoComments) && /--admin-card:\s*#22344e;/.test(cssNoComments),
  '--admin-card missing or wrong');
if (CARD.light && CARD.dark) {
  check('shared card rest differs from the page (both themes)',
    rgbDist(CARD.light, PAGE.light) >= 18 && rgbDist(CARD.dark, PAGE.dark) >= 18,
    `light ${rgbDist(CARD.light, PAGE.light).toFixed(1)} dark ${rgbDist(CARD.dark, PAGE.dark).toFixed(1)}`);
  check('shared card rest differs from the surface (both themes)',
    rgbDist(CARD.light, SURFACE.light) >= 25 && rgbDist(CARD.dark, SURFACE.dark) >= 25,
    'card rest too close to the surface');
  check('shared card hover (--table-hover) differs from the card rest (both themes)',
    rgbDist(CARD.light, '#c9d9e8') >= 20 && rgbDist(CARD.dark, '#24486e') >= 20,
    'card hover too close to the card rest');
  checkContrast('card muted text', '#52525c', CARD.light);
  checkContrast('card body text', '#16161a', CARD.light);
  checkContrast('card link (darker blue)', '#0d5a80', CARD.light);
  checkContrast('card muted text on hover', '#52525c', '#c9d9e8');
  checkContrast('card link on hover', '#0d5a80', '#c9d9e8');
  checkContrast('card muted text (dark)', '#d2d2dc', CARD.dark);
  checkContrast('card body text (dark)', '#f2f2f5', CARD.dark);
  checkContrast('card link (dark)', '#8bb4ff', CARD.dark);
  checkContrast('card link on dark hover', '#8bb4ff', '#24486e');
}
check('shared card classes rest on --admin-card (scoped under .admin-content, shop untouched)',
  /\.admin-content \.admin-form,\s*\.admin-content \.stat-card,\s*\.admin-content \.report-card,\s*\.admin-content \.stock-alert-box,\s*\.admin-content \.report-summary-card\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.admin-content \.analytics-panel\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.admin-content \.invoice-box\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.admin-content \.admin-profile-card\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.admin-content \.settings-link-card\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.admin-content \.empty-state\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments),
  'a shared card class still rests on the surface');
check('the unscoped grouped card rule is untouched (shop .admin-form / .empty-state keep the surface)',
  /\.admin-form,\s*\.stat-card,\s*\.report-card,\s*\.analytics-kpi,\s*\.analytics-filter,\s*\.stock-alert-box,\s*\.report-summary-card\s*\{[^}]*background:\s*var\(--surface\)/.test(cssNoComments),
  'unscoped card rule changed — shop forms would tint too');
check('shared cards hover with --table-hover + lift (existing hover-system rules, deeper tint now)',
  /\.stat-card:hover,\s*\.report-card:hover,\s*\.analytics-kpi:hover,\s*\.analytics-panel:hover,\s*\.report-summary-card:hover,\s*\.invoice-box:hover\s*\{[^}]*background:\s*var\(--table-hover\)/.test(cssNoComments),
  'shared card hover tint missing');
check('tabs/pills rest on the card tint and hover with --table-hover',
  /\.admin-content \.admin-tab\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.admin-content \.admin-tab:not\(\.is-active\):hover\s*\{[^}]*background:\s*var\(--table-hover\)/.test(hoverCss)
  && /\.settings-tab\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.settings-tab:hover\s*\{[^}]*background:\s*var\(--table-hover\)/.test(hoverCss)
  && /\.report-tabs \.report-tab\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments)
  && /\.report-tab:not\(\.active\):hover\s*\{[^}]*background:\s*var\(--table-hover\)/.test(hoverCss)
  && /\.admin-content \.category-bar a:not\(\.active\)\s*\{[^}]*background:\s*var\(--admin-card\)/.test(blockNoComments),
  'a tab/pill rest or hover is missing');
check('tab selected states are unchanged (admin-blue / gold accent / #146a9e)',
  /\.admin-content \.admin-tab\.is-active\s*\{[^}]*background:\s*var\(--admin-blue\)/.test(cssNoComments)
  && /\.settings-tab\[aria-selected="true"\]\s*\{[^}]*background:\s*var\(--accent\)/.test(cssNoComments)
  && /\.report-tabs \.report-tab\.active\s*\{[^}]*background:\s*#146a9e/.test(blockNoComments),
  'a selected tab state changed');
checkContrast('tab text on card rest', '#16161a', CARD.light);
checkContrast('tab text on hover', '#16161a', '#c9d9e8');
checkContrast('tab text on dark card rest', '#f2f2f5', CARD.dark);
checkContrast('tab text on dark hover', '#f2f2f5', '#24486e');
check('sample admin views use the shared classes (coverage, not a test per page)',
  (() => {
    const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'views', p), 'utf8');
    return read('admin/products.ejs').includes('admin-table')
      && read('admin/orders.ejs').includes('admin-table')
      && read('admin/customers.ejs').includes('admin-table')
      && read('admin/reviews.ejs').includes('admin-table')
      && read('admin/messages.ejs').includes('admin-table')
      && read('admin/orders.ejs').includes('admin-tab')
      && read('admin/settings.ejs').includes('settings-tab')
      && read('admin/inventory.ejs').includes('category-bar')
      && read('admin/profile.ejs').includes('admin-profile-card')
      && read('admin/reports.ejs').includes('report-card')
      && read('admin/reports.ejs').includes('report-tab')
      && read('admin/order-details.ejs').includes('invoice-box')
      && read('admin/order-details.ejs').includes('stat-card');
  })(),
  'a sampled admin view does not use the shared classes');

// ---------------------------------------------------------- 7 — future-proof
console.log('Future-proofing — shared classes/variables only');
check('new block found (all new rules live in one marked block)',
  blockStart >= 0 && blockCss.length > 1000, 'new block missing or tiny');
check('new block uses no id selectors (nothing is tied to one element)',
  !/#[A-Za-z][\w-]*\s*\{/.test(blockNoComments.replace(/#[0-9a-f]{6}/g, '')),
  'an id selector sneaked into the new block');
check('new block uses no page-specific selectors (no view/page names)',
  !/dashboard-page|products-page|orders-page|admin-products|admin-orders/.test(blockNoComments),
  'a page-specific selector sneaked into the new block');
check('new block drives the treatment through the shared variables',
  blockNoComments.includes('var(--admin-card)')
  && blockNoComments.includes('var(--table-hover)')
  && blockNoComments.includes('var(--table-stripe)')
  && blockNoComments.includes('var(--admin-topbar)'),
  'a new rule hardcodes a background instead of using the shared variable');

// ---------------------------------------------------------- 8 — motion guards
console.log('Hover gating + reduced motion');
check('every new :hover rule lives inside @media (hover: hover)',
  (() => {
    // Strip the hover-media blocks AND the reduced-motion blocks
    // (the reduced-motion block legitimately re-states :hover rules
    // with transform/box-shadow none) before looking for strays.
    let stripped = blockNoComments;
    for (const b of mediaBlocksOf(blockNoComments, 'hover:\\s*hover')) stripped = stripped.replace(b, '');
    for (const b of mediaBlocksOf(blockNoComments, 'prefers-reduced-motion:\\s*reduce')) stripped = stripped.replace(b, '');
    const hoverOnly = mediaBlocksOf(blockNoComments, 'hover:\\s*hover').join('\n');
    return !/\.analytics-kpi\.kpi-\w+:hover/.test(stripped)
      && !/\.admin-quick-links a:hover/.test(stripped)
      && !/\.admin-quick-links a\.qa-\w+:hover/.test(stripped)
      && !/\.analytics-filter-btn[^{]*:hover/.test(stripped)
      && !/\.analytics-low-stock-list>div:hover/.test(stripped)
      && !/\.analytics-inventory-stat:hover/.test(stripped)
      && !/\.analytics-activity-row:hover/.test(stripped)
      && hoverOnly.includes('.analytics-kpi.kpi-pending:hover')
      && hoverOnly.includes('.admin-quick-links a:hover')
      && hoverOnly.includes('.admin-quick-links a.qa-add:hover')
      && hoverOnly.includes('.analytics-filter-btn:not(.is-active):hover');
  })(),
  'a new hover background sits outside @media (hover: hover)');
check('reduced-motion guard covers the newly transitioned rows/boxes',
  reducedCss.includes('.analytics-activity-row')
  && reducedCss.includes('.analytics-inventory-stat')
  && reducedCss.includes('.analytics-low-stock-list')
  && reducedCss.includes('.admin-form')
  && reducedCss.includes('transition: none'),
  'reduced-motion coverage missing for a new transition');
check('CSS braces balanced',
  (() => { let d = 0; for (const ch of css) { if (ch === '{') d++; if (ch === '}') d--; if (d < 0) return false; } return d === 0; })(),
  'unbalanced braces');

// ---------------------------------------------------------- 10 — elevation
console.log('Elevation — cards/tables/rows sit above the page (fix/admin-dashboard-hover-fixes)');
// Split a box-shadow value into layers; each layer: { inset, nums: [x, y, blur, spread?], alpha }.
function parseShadow(value) {
  const layers = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { layers.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) layers.push(cur.trim());
  return layers.map((layer) => {
    const inset = /^inset\b/.test(layer);
    // Lengths come first (x, y, blur, spread?) — the x/y may be a bare 0
    // with no px unit, so take the numbers before the rgba() colour.
    const before = layer.split('rgba')[0];
    const nums = [...before.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:px)?/g)].map((m) => parseFloat(m[1]));
    const alpha = (layer.match(/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([\d.]+)\s*\)/) || [])[1];
    return { raw: layer, inset, nums, alpha: alpha === undefined ? null : parseFloat(alpha) };
  });
}
const dropLayers = (layers) => layers.filter((l) => !l.inset);
const maxBlur = (layers) => Math.max(0, ...dropLayers(layers).map((l) => l.nums[2] || 0));
const maxY = (layers) => Math.max(0, ...dropLayers(layers).map((l) => l.nums[1] || 0));
const maxAlpha = (layers) => Math.max(0, ...dropLayers(layers).map((l) => l.alpha ?? 0));
// All definitions of a variable: [light (:root admin block), dark ([data-theme="dark"] block)].
function varValues(name) {
  return [...cssNoComments.matchAll(new RegExp(`${name}:\\s*([^;]+);`, 'g'))].map((m) => m[1].trim());
}
// Selector groups of every rule setting a given box-shadow value.
function selectorsOfRule(text, prop) {
  const out = [];
  const re = new RegExp(`([^{}]+)\\{[^}]*${prop}[^}]*\\}`, 'g');
  let m;
  while ((m = re.exec(text)) !== null) out.push(m[1]);
  return out.join(' ');
}
const ELEV = {
  card: { rest: '--admin-elev', hover: '--admin-elev-hover' },
  row: { rest: '--admin-elev-row', hover: '--admin-elev-row-hover' },
};
for (const [kind, names] of Object.entries(ELEV)) {
  for (const [state, name] of Object.entries(names)) {
    const vals = varValues(name);
    check(`elevation variable ${name} defined in both themes (light + dark)`,
      vals.length === 2 && vals[0] && vals[1] && vals[0] !== vals[1],
      `got ${JSON.stringify(vals)}`);
    if (vals.length === 2) {
      const light = parseShadow(vals[0]);
      const dark = parseShadow(vals[1]);
      check(`elevation ${name} light: a real shadow (non-zero offset/blur, visible alpha)`,
        maxBlur(light) >= (kind === 'card' ? 6 : 4) && maxY(light) >= 1 && maxAlpha(light) >= 0.08,
        `light ${vals[0]}`);
      check(`elevation ${name} dark: a real shadow (non-zero offset/blur, strong black alpha)`,
        maxBlur(dark) >= (kind === 'card' ? 6 : 4) && maxY(dark) >= 1 && maxAlpha(dark) >= (kind === 'card' ? 0.45 : 0.5),
        `dark ${vals[1]}`);
      check(`elevation ${name} dark: carries the faint light top edge (inset white line)`,
        dark.some((l) => l.inset && /^inset 0 1px 0 rgba\(255, 255, 255, 0\.0[567]\)/.test(l.raw)),
        `dark ${vals[1]} has no inset top edge`);
      check(`elevation ${name} light: no inset edge (the shadow alone reads as raised in light mode)`,
        !light.some((l) => l.inset),
        `light ${vals[0]} has an inset layer`);
    }
  }
  const restVals = varValues(names.rest);
  const hoverVals = varValues(names.hover);
  if (restVals.length === 2 && hoverVals.length === 2) {
    for (const theme of [0, 1]) {
      const rest = parseShadow(restVals[theme]);
      const hov = parseShadow(hoverVals[theme]);
      check(`elevation ${kind} ${theme === 0 ? 'light' : 'dark'}: hover shadow is deeper than rest (blur ${maxBlur(rest)}→${maxBlur(hov)}, y ${maxY(rest)}→${maxY(hov)}, alpha ${maxAlpha(rest)}→${maxAlpha(hov)})`,
        maxBlur(hov) > maxBlur(rest) && maxY(hov) > maxY(rest) && maxAlpha(hov) >= maxAlpha(rest),
        'hover shadow is not deeper than rest');
    }
  }
}
// Rest: the shared cards/panels/tables sit on var(--admin-elev), the list rows on var(--admin-elev-row).
const elevCardSels = selectorsOfRule(blockNoComments, 'box-shadow:\\s*var\\(--admin-elev\\);');
const elevRowSels = selectorsOfRule(blockNoComments, 'box-shadow:\\s*var\\(--admin-elev-row\\);');
for (const sel of ['.admin-content .admin-form', '.admin-content .stat-card', '.admin-content .report-card', '.admin-content .stock-alert-box', '.admin-content .report-summary-card', '.admin-content .analytics-panel', '.admin-content .invoice-box', '.admin-content .admin-profile-card', '.admin-content .settings-link-card', '.admin-content .empty-state', '.analytics-kpi', '.admin-table', '.invoice-items-table']) {
  check(`elevation rest: ${sel} sits on var(--admin-elev)`, elevCardSels.includes(sel), `${sel} has no --admin-elev rest shadow`);
}
for (const sel of ['.analytics-attention-row', '.analytics-activity-row', '.analytics-status-row', '.analytics-inventory-stat', '.cat-row', '.analytics-low-stock-list>div']) {
  check(`elevation rest: ${sel} sits on var(--admin-elev-row)`, elevRowSels.includes(sel), `${sel} has no --admin-elev-row rest shadow`);
}
// Hover: cards deepen with var(--admin-elev-hover) (+ the -3px lift), rows with var(--admin-elev-row-hover) (+ the -2px lift).
check('elevation hover: stat/report/KPI cards lift -3px with var(--admin-elev-hover)',
  /\.stat-card:hover,\s*\.report-card:hover,\s*\.analytics-kpi:hover\s*\{[^}]*transform:\s*translateY\(-3px\);[^}]*box-shadow:\s*var\(--admin-elev-hover\)/.test(hoverCss),
  'card hover lift/shadow missing');
check('elevation hover: panels lift -3px with var(--admin-elev-hover)',
  /\.analytics-panel:hover\s*\{[^}]*transform:\s*translateY\(-3px\);[^}]*box-shadow:\s*var\(--admin-elev-hover\)/.test(hoverCss),
  'panel hover lift/shadow missing');
check('elevation hover: summary/invoice-box lift -3px with var(--admin-elev-hover)',
  /\.report-summary-card:hover,\s*\.invoice-box:hover\s*\{[^}]*transform:\s*translateY\(-3px\);[^}]*box-shadow:\s*var\(--admin-elev-hover\)/.test(hoverCss),
  'summary/invoice-box hover lift/shadow missing');
for (const [sel, lift] of [['\\.cat-row:hover', '-2px'], ['\\.analytics-status-row:hover,\\s*\\.analytics-attention-row:hover', '-2px'], ['\\.analytics-activity-row:hover', '-2px'], ['\\.analytics-low-stock-list>div:hover', '-2px'], ['\\.analytics-inventory-stat:hover', '-2px']]) {
  check(`elevation hover: ${sel.replace(/\\/g, '')} lifts ${lift} with var(--admin-elev-row-hover)`,
    new RegExp(`${sel}\\s*\\{[^}]*transform:\\s*translateY\\(${lift}\\);[^}]*box-shadow:\\s*var\\(--admin-elev-row-hover\\)`).test(hoverCss),
    'row hover lift/shadow missing');
}
// The old fixed black hover shadows are gone from cards/rows — in dark
// mode they were nearly invisible (0.18 / 0.12 black on a near-black page).
check('old fixed black hover shadows are gone from cards/rows',
  !/\.analytics-kpi:hover[^}]*box-shadow:\s*0 14px 30px rgba\(0, 0, 0, \.18\)/.test(cssNoComments)
  && !/\.analytics-panel:hover[^}]*box-shadow:\s*0 14px 30px rgba\(0, 0, 0, \.18\)/.test(cssNoComments)
  && !/\.cat-row:hover[^}]*box-shadow:\s*0 8px 18px rgba\(0, 0, 0, \.12\)/.test(cssNoComments)
  && !/\.analytics-activity-row:hover[^}]*box-shadow:\s*0 8px 18px rgba\(0, 0, 0, \.12\)/.test(cssNoComments),
  'a fixed black hover shadow is still on a card/row');
// Table rows: a <tr> carries no shadow (it cannot paint one under
// border-collapse: collapse) — the table carries the elevation and the
// row lifts via its cells on hover.
check('table rows carry no box-shadow of their own (only the reduced-motion none)',
  (() => {
    const vals = [...cssNoComments.matchAll(/tbody tr[^{]*\{[^}]*box-shadow:\s*([^;]+);/g)].map((m) => m[1].trim());
    return vals.every((v) => v === 'none');
  })(),
  'a tr box-shadow rule exists — it would not paint under border-collapse: collapse');
check('table rows still lift via their cells on hover (translateY(-2px))',
  /\.admin-table tbody tr:hover td,[^{]*\{[^}]*transform:\s*translateY\(-2px\)/.test(cssNoComments),
  'row cell lift missing');
check('the table itself carries the elevation (var(--admin-elev))',
  elevCardSels.includes('.admin-table'),
  '.admin-table has no --admin-elev shadow');
// Dark mode: the stronger border (the faint light edge) now covers the
// remaining elevated cards too, not just the original eight.
check('dark mode: panel/profile/settings/empty-state join the stronger-border rule',
  (() => {
    const rule = (cssNoComments.match(/\[data-theme="dark"\] \.admin-table,[\s\S]*?border-color:\s*var\(--border-strong\);/) || [])[0] || '';
    return rule.includes('[data-theme="dark"] .analytics-panel')
      && rule.includes('[data-theme="dark"] .admin-profile-card')
      && rule.includes('[data-theme="dark"] .settings-link-card')
      && rule.includes('[data-theme="dark"] .admin-content .empty-state');
  })(),
  'an elevated card is missing from the dark stronger-border rule');
// Top bar: a bar, not a card — no elevation on it.
check('top bar is NOT elevated (no --admin-elev reference on .admin-topbar)',
  !/\.admin-topbar[^{]*\{[^}]*--admin-elev/.test(cssNoComments),
  'an elevation variable leaked onto the top bar');
// Reduced motion: the hover deepening is fully disabled (no lift, no shadow).
check('reduced motion: activity/inventory/low-stock hovers apply no lift and no shadow',
  /\.analytics-activity-row:hover,\s*\.analytics-inventory-stat:hover,\s*\.analytics-low-stock-list>div:hover(?:,[^{]*)?\s*\{[^}]*transform:\s*none;\s*box-shadow:\s*none;/.test(reducedCss),
  'reduced-motion guard missing for a new row hover');
check('reduced motion: card/row hovers in the existing admin guard still apply no lift and no shadow',
  /\.analytics-kpi:hover,[\s\S]{0,1200}?transform:\s*none;\s*box-shadow:\s*none;/.test(reducedCss)
  && /\.analytics-panel:hover,[\s\S]{0,200}?transform:\s*none;\s*box-shadow:\s*none;/.test(reducedCss)
  && /\.cat-row:hover,[\s\S]{0,1200}?transform:\s*none;\s*box-shadow:\s*none;/.test(reducedCss),
  'a card/row hover escaped the reduced-motion guard');

// ---------------------------------------------------------- 11 — panel-wide elevation
console.log('Panel-wide elevation — every admin card/panel/row sits above the page (same PR)');
// Rest: the one-page panels sit on var(--admin-elev), the tabs/pills on var(--admin-elev-row).
for (const sel of ['.analytics-filter', '.invoice-doc', '.chat-box', '.cat-group', '.cat-bulk-bar', '.admin-content .collapsible-section', '.admin-content .option-group']) {
  check(`panel-wide rest: ${sel} sits on var(--admin-elev)`, elevCardSels.includes(sel), `${sel} has no --admin-elev rest shadow`);
}
for (const sel of ['.admin-content .admin-tab', '.settings-tab', '.report-tab', '.admin-content .category-bar a']) {
  check(`panel-wide rest: ${sel} sits on var(--admin-elev-row)`, elevRowSels.includes(sel), `${sel} has no --admin-elev-row rest shadow`);
}
// The filter bar is elevated now — PR #124 first left it flat ("it
// passed live as it is"); the panel-wide ask overrules that.
check('panel-wide rest: the date-range filter bar is elevated (no longer left flat)',
  elevCardSels.includes('.analytics-filter'), 'the filter bar still has no --admin-elev shadow');
// Hover: the three hovers that still used fixed black shadows now use
// the theme-aware row shadow; the tabs lift -2px with it.
check('panel-wide hover: quick-action buttons lift -2px with var(--admin-elev-row-hover)',
  /\.admin-quick-links a:hover\s*\{[^}]*transform:\s*translateY\(-2px\);[^}]*box-shadow:\s*var\(--admin-elev-row-hover\)/.test(hoverCss),
  'quick-link hover still uses a fixed black shadow');
check('panel-wide hover: report-tab lifts -1px with var(--admin-elev-row-hover)',
  /\.report-tab:not\(\.active\):hover\s*\{[^}]*transform:\s*translateY\(-1px\);[^}]*box-shadow:\s*var\(--admin-elev-row-hover\)/.test(hoverCss),
  'report-tab hover still uses a fixed black shadow');
check('panel-wide hover: admin category-bar pill lifts -1px with var(--admin-elev-row-hover)',
  /\.admin-content \.category-bar a:not\(\.active\):hover\s*\{[^}]*transform:\s*translateY\(-1px\);[^}]*box-shadow:\s*var\(--admin-elev-row-hover\)/.test(hoverCss),
  'category-bar pill hover still uses a fixed black shadow');
check('panel-wide hover: active admin category-bar pill uses var(--admin-elev-row-hover)',
  /\.admin-content \.category-bar > a\.active:hover\s*\{[^}]*box-shadow:\s*var\(--admin-elev-row-hover\)/.test(hoverCss),
  'active admin pill hover still uses the shop fixed black shadow');
check('panel-wide hover: admin-tab lifts -2px with var(--admin-elev-row-hover)',
  /\.admin-content \.admin-tab:not\(\.is-active\):hover\s*\{[^}]*background:\s*var\(--table-hover\);[^}]*transform:\s*translateY\(-2px\);[^}]*box-shadow:\s*var\(--admin-elev-row-hover\)/.test(hoverCss),
  'admin-tab hover lift/shadow missing');
check('panel-wide hover: settings-tab lifts -2px with var(--admin-elev-row-hover)',
  /\.settings-tab:hover\s*\{[^}]*background:\s*var\(--table-hover\);[^}]*transform:\s*translateY\(-2px\);[^}]*box-shadow:\s*var\(--admin-elev-row-hover\)/.test(hoverCss),
  'settings-tab hover lift/shadow missing');
// No fixed black hover shadow left on an admin pill/button.
check('panel-wide: no fixed black hover shadow left on quick links / report-tab / category pills',
  !/\.admin-quick-links a:hover[^}]*box-shadow:\s*0 8px 18px rgba\(0, 0, 0, \.12\)/.test(cssNoComments)
  && !/\.report-tab:not\(\.active\):hover[^}]*box-shadow:\s*0 4px 10px rgba\(0, 0, 0, \.14\)/.test(cssNoComments)
  && !/\.admin-content \.category-bar a:not\(\.active\):hover[^}]*box-shadow:\s*0 4px 10px rgba\(0, 0, 0, \.14\)/.test(cssNoComments)
  && !/\.admin-content \.category-bar > a\.active:hover[^}]*box-shadow:\s*0 4px 10px rgba\(0, 0, 0, 0\.2\)/.test(cssNoComments),
  'a fixed black hover shadow is still on an admin pill/button');
// The new lifts animate (transform + box-shadow in the transition),
// they do not snap.
check('panel-wide: admin-tab + settings-tab transitions animate transform + shadow',
  /\.admin-content \.admin-tab\s*\{[^}]*transition:[^;]*transform[^;]*box-shadow/.test(blockNoComments)
  && /\.settings-tab\s*\{[^}]*transition:[^;]*transform[^;]*box-shadow/.test(blockNoComments),
  'a tab lift has no transition (it would snap)');
// Static containers rest elevated and do NOT lift on hover.
for (const sel of ['\\.analytics-filter:hover', '\\.invoice-doc:hover', '\\.chat-box:hover', '\\.cat-group:hover', '\\.cat-bulk-bar:hover', '\\.admin-content \\.collapsible-section:hover', '\\.admin-content \\.option-group:hover']) {
  check(`panel-wide: static ${sel.replace(/\\/g, '')} has no hover lift (rest elevation only)`,
    !new RegExp(`${sel}\\s*\\{[^}]*transform:\\s*translateY`).test(hoverCss),
    'a static container lifts on hover');
}
// Dark mode: the newly elevated bordered panels join the stronger-border rule.
check('panel-wide dark mode: new bordered panels join the stronger-border rule',
  (() => {
    const rule = (cssNoComments.match(/\[data-theme="dark"\] \.admin-table,[\s\S]*?border-color:\s*var\(--border-strong\);/) || [])[0] || '';
    return rule.includes('[data-theme="dark"] .cat-group')
      && rule.includes('[data-theme="dark"] .cat-bulk-bar')
      && rule.includes('[data-theme="dark"] .settings-tab')
      && rule.includes('[data-theme="dark"] .admin-content .collapsible-section')
      && rule.includes('[data-theme="dark"] .admin-content .option-group');
  })(),
  'a newly elevated bordered panel is missing from the dark stronger-border rule');
// Reduced motion: the new tab hovers apply no lift and no shadow.
check('panel-wide reduced motion: new tab hovers apply no lift and no shadow',
  /\.admin-content \.admin-tab:not\(\.is-active\):hover,\s*\.settings-tab:hover\s*\{[^}]*transform:\s*none;\s*box-shadow:\s*none;/.test(reducedCss),
  'reduced-motion guard missing for a new tab hover');
check('panel-wide reduced motion: new animated tabs have no transition',
  /\.admin-content \.admin-tab,\s*\.settings-tab\s*\{[^}]*transition:\s*none;/.test(reducedCss),
  'reduced-motion transition guard missing for a new tab');
// Scope guard: the lookalike classes that live on the SHOP-side
// customer pages (views/auth/order-detail.ejs, views/auth/profile.ejs)
// are NOT elevated — the admin order/customer pages use .invoice-doc
// / .stat-card / .invoice-box instead, which are elevated.
for (const sel of ['.order-detail-box', '.customer-profile-card', '.customer-stat']) {
  check(`panel-wide scope: shop-side ${sel} is NOT elevated`, !elevCardSels.includes(sel), `${sel} got an admin elevation it should not have`);
}

// ---------------------------------------------------------- 9 — EJS render
console.log('Dashboard render (direct EJS, no DB)');
function dashboardLocals(overrides) {
  return Object.assign({
    totalProducts: 5, totalOrders: 5, totalRevenue: 2670, totalCustomers: 1,
    pendingOrders: [{ id: 1, customer_name: 'Test Customer', phone: '01800000000', total_amount: 1000, created_at: new Date() }],
    todaysPendingCount: 1, lowStockProducts: [], lowStockCount: 0, outOfStockCount: 0,
    pendingDue: 0, pendingDueOrders: 0, pendingReviews: 0, unreadMessages: 0,
    todaysSummary: { ordersCount: 0, revenue: 0 },
    periodProfit: { totalProfit: 0, totalCost: 0, totalUnits: 0, costedUnits: 0 },
    dashboardCategorySales: [], topCustomers: [], shippedOrders: [], shippedTotal: 0,
    dashboard: {
      range: '30', from: '2026-10-26', to: '2026-11-24', prevFrom: '2026-09-26', prevTo: '2026-10-25',
      currentSummary: { ordersCount: 3, revenue: 1870, avgOrderValue: 623.33, collectedRevenue: 870 },
      previousSummary: { ordersCount: 0, revenue: 0 },
      newCustomers: 0, salesTrend: [], topProducts: [],
      statusRows: [{ status: 'Pending', count: 2 }],
      revenueChange: null, maxTrendRevenue: 1,
    },
    siteName: 'Goince',
    siteSettings: { logo_url: '/icons/icon-192.png' },
    adminRole: 'owner', adminEmail: 'admin@goince.com', adminDisplayName: 'Jahid Hasan',
    csrfToken: 'test-csrf', assetUrl: (p) => p,
  }, overrides || {});
}

(async () => {
  let html = null;
  let renderError = null;
  try {
    html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'dashboard.ejs'), dashboardLocals());
  } catch (e) { renderError = e.message; }
  check('dashboard renders', !!html, renderError || 'no HTML');
  if (html) {
    // Ten KPI cards, each with its own modifier class (first card is
    // pending, not revenue — the old markup had kpi-revenue twice).
    const mods = ['kpi-pending', 'kpi-revenue', 'kpi-orders', 'kpi-aov', 'kpi-collected', 'kpi-customers', 'kpi-products', 'kpi-due', 'kpi-today', 'kpi-profit'];
    for (const m of mods) {
      check(`dashboard renders a .${m} card`, html.includes(`analytics-kpi ${m}`), `no ${m} card`);
    }
    check('first KPI card is pending (kpi-revenue is not used twice)',
      (html.match(/kpi-revenue/g) || []).length === 1, 'kpi-revenue appears more than once');
    for (const def of Object.values(KPI)) {
      check(`dashboard still shows the "${def.label}" card`, html.includes(def.label), `label "${def.label}" gone`);
    }
    check('quick actions still render (all six links, same hrefs)',
      html.includes('＋ Add Product') && html.includes('View Orders') && html.includes('Calls &amp; Activity')
      && html.includes('Messages') && html.includes('Edit Homepage') && html.includes('View Site')
      && html.includes('href="/admin/products"') && html.includes('href="/admin/invoices"'),
      'a quick-action link changed');
    for (const [key, def] of Object.entries(QA)) {
      check(`quick action "${def.label}" renders with its qa-${key} class`,
        html.includes(`class="qa-${key}"`) && html.includes(`href="${def.href}"`),
        `no qa-${key} class (or its href changed) in the render`);
    }
    check('date-range controls still render (7/30/90 + From/To + Apply dates)',
      html.includes('7 days') && html.includes('30 days') && html.includes('90 days')
      && html.includes('name="from"') && html.includes('name="to"') && html.includes('Apply dates'),
      'a date-range control changed');
    check('selected pill stays marked in the render (30 days is-active)',
      /<button[^>]*class="analytics-filter-btn is-active"[^>]*>30 days<\/button>/.test(html),
      '30-day pill is not marked active');
    check('top bar still renders (brand + nav + bell + profile)',
      html.includes('class="admin-topbar"') && html.includes('Goince Admin')
      && html.includes('admin-bell-btn') && html.includes('admin-user-btn')
      && html.includes('admin-topnav'),
      'top-bar markup changed');
    check('dashboard tables still render (Top-selling products + Recent pending orders)',
      html.includes('Top-selling products') && html.includes('Recent pending orders'),
      'a dashboard table is gone');
  }

  // Panel-wide elevation, same PR: the newly elevated classes
  // actually render on their pages (direct renders, same stub
  // locals shape as scripts/test-admin-hover-everywhere.js).
  const adminBase = {
    siteName: 'Goince',
    siteSettings: { logo_url: '/icons/icon-192.png' },
    adminRole: 'owner', csrfToken: 'test-csrf', assetUrl: (p) => p,
  };
  const catNode = (overrides) => Object.assign({
    id: 1, name: 'Home Appliances', parent_id: null, depth: 0, children: [],
    descendantIds: [], totalProductCount: 3, directProductCount: 1,
    product_count: 3, is_visible: 1, image_url: null, parent_name: '',
  }, overrides || {});
  const panelWideCases = [
    { view: 'settings', need: 'class="settings-tab', locals: { heroTitle: '', heroSubtitle: '', announcementText: '', shopAddress: '', shopEmail: '', shopPhone: '', facebookUrl: '', instagramUrl: '', youtubeUrl: '', footerAbout: '', footerHours: '', logoUrl: '', faviconUrl: '', ogImageUrl: '', deliveryChargeInside: 60, deliveryChargeOutside: 120, paymentMode: 'manual', gatewayProvider: 'sslcommerz', gatewayMode: 'manual', gatewayEnabled: false, gatewayStoreId: '', gatewayPasswordSet: false, courierProvider: 'steadfast', courierMode: 'manual', courierEnabled: false, courierSteadfastKeySet: false, courierPathaoSecretSet: false, courierPathaoPasswordSet: false, pathaoClientId: '', pathaoStoreId: '', pathaoUsername: '', whatsappPhoneNumberId: '', whatsappTemplateName: '', whatsappTokenSet: false, pwMessage: '', message: '', products: [] } },
    { view: 'settings', need: 'class="settings-panel', locals: null },
    { view: 'order-details', need: 'class="invoice-doc"', locals: { order: { id: 35, customer_name: 'Jahid', phone: '01810000001', status: 'Pending', payment_status: 'Unpaid', total_amount: 370, created_at: new Date(), address: 'Dhaka', district: 'Dhaka', payment_method: 'Cash on Delivery', delivery_charge: 60, discount_amount: 0, coupon_code: null, courier_name: null, tracking_id: null, notes: '' }, items: [{ product_name: 'Watch', price: 990, quantity: 1, variant_label: '', cost_price: 600 }], _paid: 0, _due: 370, _ph: { total: 0, cancelled: 0, delivered: 0 }, _staleDays: 0, _adv: [], _sends: [], history: [], notes: [], returns: [], courier: {}, courierMsg: '', orderMsg: '', orderErr: '', shopPhone: '01814697896', subtotal: 990, totalCost: 600, totalProfit: 390, _waDigits: '8801810000001', _waMsg: 'hi' } },
    { view: 'customer-detail', need: 'class="admin-tab', locals: { customer: { id: 1, name: 'Rohim', email: 'r@example.com', phone: '01810000001', is_blocked: 0, created_at: new Date() }, orders: [], totalOrders: 0, totalSpent: 0, avgOrderValue: 0, lastOrderDate: null, wishlistCount: 0 } },
    { view: 'categories', need: 'class="cat-group', locals: { q: '', visibility: 'all', categories: [], allCategories: [], treeRoots: [catNode({ children: [catNode({ id: 10, name: 'Kitchen', parent_id: 1, depth: 1, descendantIds: [], totalProductCount: 2, directProductCount: 2, product_count: 2, parent_name: 'Home Appliances' })], descendantIds: [10] })], orphanSubs: [] } },
    { view: 'categories', need: 'cat-bulk-bar', locals: null },
    { view: 'chat-detail', need: 'class="chat-box"', locals: { conversation: { id: 1, customer_name: 'Rohim' }, messages: [{ sender: 'customer', message: 'Hi', created_at: new Date() }] } },
    { view: 'add-product', need: 'class="collapsible-section"', locals: { product: null, categories: [], categoryGroups: [], attributes: [], products: [], videos: [], allProducts: [], relatedIds: [], galleryImages: [], options: [] } },
    { view: 'add-product', need: 'class="option-group"', locals: null },
  ];
  // A null locals entry reuses the previous case's locals for the same view.
  let lastLocals = null;
  let lastView = null;
  for (const c of panelWideCases) {
    if (c.locals) { lastLocals = c.locals; lastView = c.view; }
    else if (c.view !== lastView) { lastLocals = null; }
    try {
      const pageHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', c.view + '.ejs'), Object.assign({}, adminBase, lastLocals));
      check(`panel-wide render: ${c.view}.ejs renders with ${c.need}`, pageHtml.includes(c.need),
        'rendered but class missing');
    } catch (err) {
      check(`panel-wide render: ${c.view}.ejs renders with ${c.need}`, false, String(err.message).split('\n')[0]);
    }
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
  process.exit(0);
})().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
