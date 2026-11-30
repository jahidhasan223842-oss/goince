// No Bangla on the website (fix/bangla-to-english, PR #118):
// every user-visible Bangla-script and Banglish (Romanized Bengali)
// string on the website, in the admin panel and in backend messages
// must be professional, clear English. This suite guards that.
//
// SCAN: every file under views/, public/js/, lib/, routes/ and
// server.js. Code comments are STRIPPED first (EJS <%# %>, JS //
// and /* */, CSS /* */) — comments may legitimately quote Bangla
// (e.g. quoting what donal said) and must not fail the scan — then
// the remaining text must contain NO character in U+0980–U+09FF,
// EXCEPT ৳ (U+09F3, the taka symbol, explicitly allowed).
// NOT scanned: scripts/ (test files quote old copy as fixtures) and
// data/villages/ (Bangla village names are data, kept for future use).
//
// SPOT-CHECKS: the fixed English wording agreed for this PR must
// actually appear — hero title/subtitle, checkout hints, the
// product Notify Me strings, the admin push title, the theme
// toggle labels and the admin push prompt.
//
// Run:  node scripts/test-no-bangla.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const read = (p) => fs.readFileSync(p, 'utf8');
const root = path.join(__dirname, '..');

// Replace every character of `text` with a space, keeping newlines,
// so comment removal never shifts the line numbers below it.
function blankOut(text) {
  return text.replace(/[^\n]/g, ' ');
}

// Strip a // comment from one line, honouring quotes: a // inside a
// '...', "..." or `...` string is text, not a comment (e.g. the //
// in 'https://...'). Quote state resets at each line (a JS string
// cannot span lines except a template literal, and cutting a line
// inside one can only hide text, never invent a failure).
function stripLineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

function stripComments(source) {
  // EJS comments <%# ... %> (views only — harmless elsewhere).
  let out = source.replace(/<%#[\s\S]*?%>/g, (m) => blankOut(m));
  // Block comments /* ... */ (JS and CSS).
  out = out.replace(/\/\*[\s\S]*?\*\//g, (m) => blankOut(m));
  // Line comments // ... (full-line and trailing).
  out = out.split('\n').map(stripLineComment).join('\n');
  return out;
}

const BANGLA_RE = /[\u0980-\u09ff]/g;

function collectFiles() {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (entry.isFile() && (full.endsWith('.js') || full.endsWith('.ejs'))) files.push(full);
    }
  };
  for (const dir of ['views', 'public/js', 'lib', 'routes']) walk(path.join(root, dir));
  files.push(path.join(root, 'server.js'));
  return files.sort();
}

const files = collectFiles();
check('scan covers source files (views + public/js + lib + routes + server.js)', files.length > 50, files.length + ' files');

for (const file of files) {
  const rel = path.relative(root, file);
  const stripped = stripComments(read(file));
  const hits = [];
  stripped.split('\n').forEach((line, idx) => {
    const bad = [...line].filter((c) => c >= '\u0980' && c <= '\u09ff' && c !== '\u09f3');
    if (bad.length) hits.push(`line ${idx + 1}: ${line.trim().slice(0, 120)}`);
  });
  check(`no Bangla script in ${rel} (comments stripped, ৳ allowed)`, hits.length === 0, hits.slice(0, 3).join(' | '));
}

// The ৳ exception really works: a file known to show taka amounts
// still contains ৳ after stripping, yet passes the scan above.
const shopJs = read(path.join(root, 'routes', 'shop.js'));
check('taka symbol ৳ is allowed (still present in routes/shop.js after stripping)',
  stripComments(shopJs).includes('\u09f3'));

// ---------- Spot-checks: the fixed English wording ----------
// Hero (server.js defaults — the copy the homepage renders).
const serverJs = read(path.join(root, 'server.js'));
check('hero title is the fixed English wording',
  serverJs.includes('Best Products, Cash on Delivery'));
check('hero subtitle is the fixed English wording',
  serverJs.includes('Delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka. Every order is confirmed by phone before dispatch.'));

// Checkout hints (views/checkout.ejs).
const checkoutEjs = read(path.join(root, 'views', 'checkout.ejs'));
check('checkout hint is the fixed English wording',
  checkoutEjs.includes('📦 We confirm every order by phone before dispatch. Choose your district and area — a wrong address can delay delivery.'));
check('checkout zone hint is the fixed English wording',
  checkoutEjs.includes('The delivery charge and time change with your zone.'));
check('checkout free-delivery hint is the fixed English wording',
  checkoutEjs.includes(' All products in your cart have Free Delivery — delivery charge ৳0.'));

// Product Notify Me (views/product.ejs).
const productEjs = read(path.join(root, 'views', 'product.ejs'));
check('notify-me heading is the fixed English wording',
  productEjs.includes('🔔 Out of stock — want to know when it is back?'));
check('notify-me thank-you is the fixed English wording',
  productEjs.includes('Thank you! We will let you know as soon as it is back in stock.'));
check('notify-me phone placeholder is the fixed English wording',
  productEjs.includes('Your mobile number (01XXXXXXXXX)'));
check('pre-order line is the fixed English wording',
  productEjs.includes('📦 Pre-order — out of stock, but you can still order. It will be delivered when stock arrives.'));

// Admin push notification title (routes/shop.js) — and the old
// Bangla title is gone from the same file.
check('admin push title is the fixed English wording',
  shopJs.includes('🛒 New order received!'));
check('old Bangla admin push title is gone from routes/shop.js',
  !shopJs.includes('নতুন অর্ডার এসেছে!'));

// Theme toggle + admin push prompt (public/js).
const themeJs = read(path.join(root, 'public', 'js', 'theme.js'));
check('theme toggle labels are English',
  themeJs.includes('Dark mode') && themeJs.includes('Light mode'));
const adminPushJs = read(path.join(root, 'public', 'js', 'admin-push.js'));
check('admin push prompt is the fixed English wording',
  adminPushJs.includes('🔔 Want a notification when a new order arrives?'));
check('admin push prompt button is the fixed English wording',
  adminPushJs.includes('Turn on'));

console.log(`\n${passes.length} passed, ${failures.length} failed.`);
if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
process.exit(0);
