// Final professional audit of the live-chat console + widget
// (fix/chat-final-professional-audit). Proves the fixes and the
// clean checks: no mojibake, no dead console links/forms, no
// duplicate rendered ids on standalone pages, Midnight Neon on
// every standalone public page (help/feedback/direct/agent),
// dark theme + color-scheme everywhere, print stylesheet, POST
// logout, proper plurals (no "(s)"), one ellipsis style, table
// header scope, aria labels on placeholder-only inputs, options
// menu closes on outside click/Escape, destructive confirms,
// light-theme contrast for faint text and links.
//
// Run:  node scripts/test-chat-final-audit.js
'use strict';
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0; let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  PASS  ' + name); }
  else { failed += 1; console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}

const head = read('chat-service/views/partials/head.ejs');
const foot = read('chat-service/views/partials/foot.ejs');
const server = read('chat-service/server.js');
const conversation = read('chat-service/views/conversation.ejs');
const widget = read('views/partials/live-chat-widget.ejs');
const widgetJs = read('public/js/live-chat.js');
const viewFiles = fs.readdirSync(path.join(root, 'chat-service/views'))
  .filter((f) => f.endsWith('.ejs'))
  .map((f) => 'chat-service/views/' + f);
const allViews = viewFiles.map(read).join('\n');

// ---------- clean checks ----------
check('no mojibake in console/widget sources',
  !/Ã|â€|�/.test(allViews + widget + widgetJs));
check('no lazy "(s)" plurals left in views',
  !/\b(contact|lead|visitor|member|deal|message|chat|backup code)\(s\)/.test(allViews));
check('proper pluralisation used (contacts/leads/visitors)',
  read('chat-service/views/contacts.ejs').includes("totalCount === 1 ? '' : 's'")
  && read('chat-service/views/leads.ejs').includes("leads.length === 1 ? '' : 's'")
  && read('chat-service/views/visitors.ejs').includes("visitors.length === 1 ? '' : 's'"));
check('one ellipsis style in widget strings (no "..." in STRINGS block)',
  !widgetJs.slice(0, widgetJs.indexOf('};', widgetJs.indexOf('var STRINGS'))).includes('...'));
check('console placeholders use … not ...',
  !/placeholder="[^"]*\.\.\./.test(allViews) && !/placeholder="[^"]*\.\.\./.test(widget));
check('every table header has scope="col"',
  !/<th>/.test(allViews) && (allViews.match(/<th scope="col">/g) || []).length >= 50);
check('no icon-only segment delete / vote without aria-label',
  read('chat-service/views/contacts.ejs').includes('aria-label="Delete segment')
  && read('chat-service/views/feedback.ejs').includes('aria-label="Vote for this idea'));

// ---------- console shell ----------
check('head: color-scheme + favicon + skip link + main id',
  head.includes('<meta name="color-scheme" content="light dark">')
  && head.includes('<link rel="icon" type="image/png" href="/pwa/icon-192.png">')
  && head.includes('class="chat-skip-link" href="#chat-main"')
  && head.includes('<main class="chat-shell admin-content" id="chat-main"'));
check('head: Midnight Neon kept (gradient + card settings untouched)',
  head.includes('--mn-grad: linear-gradient(90deg, #0e7490, #6d28d9, #be185d)')
  && read('chat-service/views/settings.ejs').includes('chat-settings-cards'));
check('head: light faint + link contrast fixed (#64748b / #0e7490)',
  head.includes('--muted: #475569; --faint: #64748b;')
  && head.includes('a { color: #0e7490; }'));
check('head: print stylesheet hides chrome, expands thread',
  head.includes('@media print')
  && head.includes('.admin-topbar, .admin-sidebar')
  && head.includes('.chat-box, .chat-scroll'));
check('logout is a POST+CSRF form; POST route exists, GET kept',
  head.includes('<form method="POST" action="/admin/logout">')
  && !head.includes('href="/admin/logout"')
  && server.includes("app.post('/admin/logout', requireCsrf")
  && server.includes("app.get('/admin/logout'"));
check('dashboard nav icon no longer duplicates Inbox house',
  head.includes("label: '🧭 Dashboard'") && head.includes('🏠 Inbox'));
check('options menu closes on outside click / Escape (foot)',
  foot.includes('details.chat-menu[open], details.chat-options-menu[open]'));
check('thread: status badge says Open (not cryptic "In"), both places',
  conversation.includes("isClosed ? 'Closed' : 'Open'")
  && conversation.includes("inBadge.textContent = closedState ? 'Closed' : 'Open'"));
check('thread options: Ban + Mark spam ask first',
  conversation.includes("confirm('Ban this visitor?")
  && conversation.includes("confirm('Mark this chat as spam?')"));
check('settings: saved/error banners announced (role status/alert)',
  read('chat-service/views/settings.ejs').includes('class="chat-saved" role="status"')
  && read('chat-service/views/settings.ejs').includes('role="alert"><%= settingsError %>'));
check('login error announced (role=alert)',
  read('chat-service/views/login.ejs').includes('class="chat-error" role="alert"'));
check('settings card icons unique (overview/automations; widget cards merged)',
  ['🌐', '🔁'].every((i) => read('chat-service/views/settings.ejs').includes(i))
  && !read('chat-service/views/settings.ejs').includes('data-settings-nav="widget-profiles"'));
check('status option labels humanised (In progress, Confirmed)',
  read('chat-service/views/admin-feedback.ejs').includes("st.replace(/_/g, ' ')")
  && read('chat-service/views/bookings.ejs').includes('aria-label="Booking status"'));

// ---------- standalone public pages: Midnight Neon + dark ----------
const GRAD = 'linear-gradient(90deg,#0e7490,#6d28d9,#be185d)';
for (const page of ['help', 'help-article', 'feedback', 'direct-chat', 'agent-profile']) {
  const src = read('chat-service/views/' + page + '.ejs');
  check(page + ': Midnight Neon gradient, no old navy/gold/blue',
    src.includes(GRAD) && !src.includes('#1a1a2e') && !src.includes('#f0a500')
    && !src.includes('#2563eb') && !src.includes('#f7f9fb'));
  check(page + ': dark theme + color-scheme + favicon',
    src.includes('html[data-theme="dark"]')
    && src.includes('<meta name="color-scheme" content="light dark">')
    && src.includes('rel="icon"')
    && src.includes("localStorage.getItem('goince-theme')"));
}

// ---------- widget ----------
check('widget: placeholder-only inputs have aria-labels',
  ['glc-profile-name', 'glc-profile-phone', 'glc-profile-email', 'glc-order-number',
    'glc-order-phone', 'glc-buy-customer', 'glc-buy-phone', 'glc-buy-address',
    'glc-callback-name', 'glc-callback-phone', 'glc-callback-note', 'glc-csat-comment']
    .every((id) => new RegExp('id="' + id + '"[^>]*aria-label=').test(widget)));
check('widget: call button title matches aria-label language',
  widget.includes('title="ভয়েস কল" aria-label="ভয়েস কল"')
  && widget.includes('title="ভিডিও কল" aria-label="ভিডিও কল"'));
check('widget: lightbox is a dialog, emoji menu labelled, typing is status',
  widget.includes('id="glc-lightbox" class="glc-lightbox" role="dialog"')
  && widget.includes('id="glc-emoji-menu" role="group" aria-label="Emoji"')
  && widget.includes('id="glc-typing" class="glc-typing" role="status"'));

// ---------- premium sounds + previews (owner request) ----------
const sounds = require(path.join(root, 'chat-service/lib/chat-sounds'));
const calls = require(path.join(root, 'chat-service/lib/chat-calls'));
const settings = read('chat-service/views/settings.ejs');
const alerts = read('chat-service/views/partials/alerts-script.ejs');
check('premium WebAudio sounds exist, old sounds kept (22 built-ins)',
  ['premium-ring', 'premium-message', 'aurora', 'velvet-bell',
    'classic-ring', 'pop', 'marimba'].every((id) => sounds.BUILTIN_IDS.includes(id))
  && sounds.BUILTIN_SOUNDS.length === 22);
check('premium defaults for ring + message + widget',
  sounds.DEFAULT_RING_SOUND === 'builtin:premium-ring'
  && sounds.DEFAULT_MESSAGE_SOUND === 'builtin:premium-message'
  && sounds.DEFAULT_WIDGET_SOUND === 'builtin:premium-message');
check('call ringtones include premium + aurora, old kept',
  ['premium', 'aurora', 'classic', 'soft', 'chime', 'none']
    .every((r) => calls.RINGTONES.includes(r)));
check('Settings Sounds: Play preview per event + uploaded, toggle Stop',
  (settings.match(/▶ Play preview/g) || []).length >= 3
  && settings.includes('data-preview-sound=')
  && settings.includes('data-preview-selection=')
  && settings.includes("'■ Stop'")
  && settings.includes("select.addEventListener('change', stopPreview)"));
check('Settings Calls: ringtone choices + Play preview button',
  settings.includes('id="chat-call-ringtone"')
  && settings.includes('data-preview-ringtone="chat-call-ringtone"')
  && settings.includes('Premium (recommended)')
  && settings.includes('>Aurora</option>'));
check('alerts: preview stops (re-click/change) + ringtone preview loops',
  alerts.includes('stopPreview: stopPreview')
  && alerts.includes('previewRingtone: function (kind)')
  && alerts.includes('RINGTONE_PATTERNS'));
check('call screen preview button in console + widget, stops on change',
  [conversation, widgetJs].every((src) =>
    src.includes('glc-call-x-ringtone-preview')
    && src.includes('stopRingtonePreview')
    && src.includes("ringtone_premium: 'Premium (recommended)'")
    && src.includes('Changing the ringtone stops any preview')));

// ---------- rendered standalone pages: no duplicate ids ----------
async function renderChecks() {
  const brand = { name: 'Goince', widgetName: 'Goince', logoUrl: null };
  const pages = [
    ['feedback', { brand, shopName: 'Goince', enabled: true, saved: false, ideas: [{ id: 1, title: 'Idea', body: 'Body', author_name: 'A', votes: 2, status: 'open' }], roadmap: [], changelog: [] }],
    ['help', { brand, shopName: 'Goince', q: '', category: '', categories: [], articles: [] }],
    ['agent-profile', { brand, shopName: 'Goince', agent: { name: 'Agent', avatarUrl: null, isOwner: false, role: 'agent' }, online: true }],
  ];
  for (const [page, locals] of pages) {
    try {
      const html = await ejs.renderFile(
        path.join(root, 'chat-service/views', page + '.ejs'), locals);
      const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
      const dup = ids.filter((v, i) => ids.indexOf(v) !== i);
      check(page + ': renders, no duplicate ids, neon present',
        dup.length === 0 && html.includes(GRAD), dup.join(','));
    } catch (e) {
      check(page + ': renders', false, e.message);
    }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
renderChecks();
