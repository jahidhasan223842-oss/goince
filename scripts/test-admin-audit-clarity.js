// fix/admin-audit-clarity: nav groups stay small, no duplicate menu
// entries, one live-chat switch, per-tab Save names, tap targets.
const fs = require('fs');
const read = (p) => fs.readFileSync(p, 'utf8');
let pass = 0, fail = 0;
const check = (name, ok) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + name); ok ? pass++ : fail++; };

const header = read('views/partials/admin-header.ejs');
const settings = read('views/admin/settings.ejs');
const invoices = read('views/admin/invoices.ejs');
const css = read('public/css/style.css');
const routes = read('routes/admin.js');

// Nav: every dropdown group has at most 6 links.
const groups = [...header.matchAll(/links: \[([\s\S]*?)\n    \] \}/g)];
check('nav: groups found', groups.length >= 5);
check('nav: no dropdown bigger than 6 links',
  groups.every((g) => (g[1].match(/href:/g) || []).length <= 6));
check('nav: Roles not duplicated (only Staff & Roles entry)',
  !header.includes("label: '🎭 Roles'") && header.includes('Staff & Roles'));
check('nav: Orders label clear, Reports split from Sales',
  header.includes("label: '🧾 Orders'") && header.includes("label: 'Reports'"));

// Settings: exactly one live-chat on/off tick.
check('settings: one live_chat_enabled tick only',
  (settings.match(/name="live_chat_enabled"/g) || []).length === 1);
check('settings: connection save cannot silently switch chat off',
  routes.includes('req.body.live_chat_enabled !== undefined'));
check('settings: each tab Save button names its tab',
  ['Shop', 'Payment', 'Checkout', 'Customer', 'Delivery', 'Message', 'System']
    .every((n) => settings.includes(`💾 Save ${n} Settings`)));
check('settings: no generic duplicate Save Settings button',
  !settings.includes('💾 Save Settings</button>'));

// Orders page: one CSV export, orders wording.
check('orders: one CSV export button',
  (invoices.match(/Export .*CSV/g) || []).length === 1);
check('orders: no confusing invoice count wording',
  !invoices.includes("'invoices'") && invoices.includes('No orders in this view'));

// Tap targets + mobile settings tabs.
check('css: btn-sm tap target >= 40px', /\.admin-content \.btn-sm \{ min-height: 40px/.test(css));
check('css: settings tabs scroll in one row on mobile',
  css.includes('.settings-tablist { flex-wrap: nowrap; overflow-x: auto;'));

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
