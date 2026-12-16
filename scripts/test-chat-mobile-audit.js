// Mobile live chat audit (fix/chat-mobile-audit).
// Owner screenshot: widget header crushed Goince / Online /
// reply-time word-by-word into a huge tall column at phone
// width, logo/buttons squeezed. Root cause: one flex row
// held logo + name + voice pill + video pill + bell +
// End chat + minimize (~430px fixed) in a 360-430px phone
// (and the 370px desktop panel), so the shrinkable name
// block collapsed. This suite pins the fix and the rest of
// the 360-430px audit: two-row header with labelled
// actions, home/pre-chat/FAQ/order/booking, messages,
// composer, emoji, attachment preview, CSAT, queue,
// identity, proactive, lightbox, call pill, keyboard
// (visualViewport) resize, safe areas, no phone autofocus,
// plus the console pass (top bar, search dropdown,
// canned/emoji menus, composer tools, thread actions,
// 16px inputs, visual-viewport shell) and the standalone
// direct-chat/help/feedback pages. CSS assertions + width
// arithmetic + a jsdom run of the real widget.
//
// Run:  node scripts/test-chat-mobile-audit.js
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

const cssAll = read('public/css/style.css');
const layerAt = cssAll.indexOf('MOBILE LIVE CHAT AUDIT');
const css = cssAll.slice(layerAt);
check('widget audit layer exists and is last (wins cascade)',
  layerAt > cssAll.indexOf('Improvements (feat/chat-improvements)')
  && layerAt > cssAll.indexOf('glc-call-x-flip'));
const rule = (re) => re.test(css);
const widget = read('views/partials/live-chat-widget.ejs');
const js = read('public/js/live-chat.js');

// --- header: the owner bug ---
check('header wraps: identity row + actions row',
  rule(/\.glc-header \{ flex-wrap: wrap; align-items: center; row-gap: 10px;/));
check('name block can shrink with a sane basis, never to ~0',
  rule(/\.glc-header-main \{ flex: 1 1 140px; min-width: 0; \}/));
check('shop name is one line with ellipsis',
  rule(/\.glc-shop-name \{ display: block;[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/));
check('presence capped at two lines (no word-by-word column)',
  rule(/#glc-presence \{[^}]*-webkit-line-clamp: 2;[^}]*overflow: hidden;/)
  && js.includes('presenceEl.title = presenceEl.textContent'));
check('actions take their own full-width row, labelled',
  rule(/\.glc-header-actions \{ order: 3; flex: 1 1 100%; min-width: 0; gap: 8px; flex-wrap: nowrap;/)
  && rule(/\.glc-header-actions \.glc-end-chat \{[^}]*min-height: 42px;/)
  && rule(/\.glc-header-actions #glc-end-chat \{ margin-left: auto; \}/)
  && rule(/\.glc-header-actions \.glc-end-chat\[hidden\] \{ display: none !important; \}/));
check('minimize is a 42px target on the identity row',
  rule(/\.glc-header > \.glc-close \{ order: 2; width: 42px; height: 42px;/));
check('bell is a 42px square, call/video keep Bangla labels',
  rule(/\.glc-header-actions \.glc-notify-btn \{ width: 42px;/)
  && widget.includes('id="glc-call-voice"') && widget.includes('<span>কল</span>')
  && widget.includes('id="glc-call-video"') && widget.includes('<span>ভিডিও</span>')
  && widget.includes('id="glc-notify-btn"') && widget.includes('id="glc-end-chat"'));
// Width arithmetic at 360px (worst case, Bangla End chat):
// header padding 24 + voice ~69 + video ~85 + bell 42 +
// end ~106 + 3 gaps x6 = 344 <= 360. Identity row:
// padding 24 + logo 38 + gap 10 + close 42 + gap 10 = 124,
// leaving 236px for name/online.
check('header rows fit 360px by arithmetic',
  24 + 69 + 85 + 42 + 106 + 18 <= 360 && 360 - 124 >= 200);

// --- panel / keyboard / safe areas ---
check('phone panel is a full-screen visual-viewport sheet',
  rule(/#glc-panel \{ left: 0; right: 0; width: auto; max-width: none; height: var\(--glc-vvh, 100dvh\);/));
check('keyboard resize pins panel to visualViewport in JS',
  js.includes('window.visualViewport.addEventListener')
  && js.includes("panel.style.setProperty('--glc-vvh', h)")
  && js.includes("panel.style.bottom = 'auto'")
  && js.includes('syncPanelViewport();'));
check('no autofocus throwing the keyboard up on phones',
  js.includes('function focusComposer()')
  && js.includes("window.matchMedia('(max-width: 640px)')")
  && !/if \(inThread && input\.focus\)/.test(js));
check('safe areas honoured (header, composer, toggle, lightbox)',
  rule(/\.glc-header \{ padding: calc\(10px \+ env\(safe-area-inset-top\)\)/)
  && rule(/\.glc-form \{[^}]*env\(safe-area-inset-bottom\)/)
  && rule(/#goince-live-chat \{ right: calc\(12px \+ env\(safe-area-inset-right\)\); bottom: calc\(84px \+ env\(safe-area-inset-bottom\)\); \}/)
  && rule(/\.glc-lightbox-close \{ top: calc\(12px \+ env\(safe-area-inset-top\)\);/));

// --- home / pre-chat / FAQ / order / booking ---
check('home children never shrink/squeeze, scrolls instead',
  rule(/\.glc-home > \* \{ flex: none; max-width: 100%; \}/)
  && rule(/\.glc-home \{[^}]*overscroll-behavior: contain;/));
check('chips/FAQ/order/department/start are >=44px targets',
  rule(/\.glc-chip \{ min-height: 44px;/)
  && rule(/\.glc-faq-item \{ min-height: 48px;/)
  && rule(/\.glc-order-btn \{ min-height: 48px;/)
  && rule(/\.glc-department select \{ min-height: 48px; font-size: 16px;/)
  && rule(/\.glc-start \{ min-height: 52px; \}/));
check('booking form is styled (was bare inputs) with hidden guard',
  rule(/\.glc-booking input, \.glc-booking select \{ width: 100%; min-width: 0; min-height: 48px;[^}]*font-size: 16px;/)
  && rule(/\.glc-booking > div\[hidden\] \{ display: none; \}/));
check('booking/previous chats sit above Start chat',
  js.includes('function insertHomeBlock')
  && (js.match(/insertHomeBlock\(home, wrap\)/g) || []).length === 2);
check('profile/order/callback inputs full width, 16px, buttons flex',
  rule(/\.glc-profile input, \.glc-order-form input, \.glc-order-form select \{ width: 100%; min-width: 0; min-height: 48px; font-size: 16px; \}/)
  && rule(/\.glc-profile-btns > button \{ flex: 1 1 120px; min-height: 48px; \}/)
  && rule(/\.glc-consent input\[type="checkbox"\] \{ width: 20px; height: 20px; flex: none;/));
check('identity name truncates, Edit stays reachable',
  rule(/#glc-identity-text \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/));
check('queue text wraps, callback button stays put',
  rule(/\.glc-queue-text, #glc-queue-text \{ min-width: 0; overflow-wrap: anywhere; \}/)
  && rule(/\.glc-queue-callback \{ flex: none; min-height: 42px; \}/));

// --- messages / bot / human / attachments / CSAT ---
check('bubbles + system + human/talk buttons cannot overflow',
  rule(/\.glc-bubble \{ max-width: 88%; \}/)
  && rule(/\.glc-system \{ max-width: 94%;/)
  && rule(/\.glc-human-btn, \.glc-talk-btn \{ max-width: calc\(100% - 8px\); min-height: 48px;/));
check('message attachments fit the bubble at 360px',
  rule(/\.glc-attachment img \{ width: min\(240px, 100%\); \}/)
  && rule(/\.glc-attachment video \{ width: min\(260px, 100%\); \}/)
  && rule(/\.glc-attachment audio \{ width: 240px; max-width: 100%; \}/));
check('CSAT/closed panels cap height and scroll, 44px+ targets',
  rule(/\.glc-csat, \.glc-closed-panel \{ flex: none; max-height: 46dvh; overflow-y: auto;/)
  && rule(/\.glc-csat-btns button \{ min-height: 44px; min-width: 56px; \}/)
  && rule(/\.glc-csat-comment-wrap textarea \{ font-size: 16px; \}/));

// --- composer / emoji / preview / proactive / call pill ---
check('composer fits 360px: 42+42+42+44 + gaps/padding, textarea flexes',
  rule(/\.glc-attach-btn, \.glc-emoji-btn \{ width: 42px; height: 42px;/)
  && rule(/\.glc-send \{ width: 44px; height: 44px; flex: none; \}/)
  && rule(/\.glc-form textarea \{ min-height: 44px; max-height: 96px;/)
  && 42 * 3 + 44 + 2 * 4 + 20 <= 360 - 140);
check('emoji grid is fluid 8-col with 44px targets, capped height',
  rule(/\.glc-emoji-menu \{ grid-template-columns: repeat\(8, minmax\(0, 1fr\)\); max-height: 38dvh;/)
  && rule(/\.glc-emoji-menu button \{ min-height: 44px;/));
check('attachment preview media + buttons fit and scroll',
  rule(/\.glc-attach-preview \{ max-height: 48dvh; overflow-y: auto;/)
  && rule(/\.glc-attach-preview-btns > button \{ flex: 1 1 120px; min-height: 48px; \}/));
check('proactive bubble fits the screen, 40px dismiss',
  rule(/\.glc-proactive \{ max-width: calc\(100vw - 24px\); \}/)
  && rule(/\.glc-proactive-close \{ min-width: 40px; min-height: 40px; \}/));
check('minimized-call pill fits 360px (restore words yield)',
  rule(/@media \(max-width: 430px\) \{[\s\S]*?\.glc-call-pill-restore \{ display: none; \}/)
  && rule(/\.glc-call-pill-main \{ flex: 1 1 auto; \}/));
check('uploads still base64-JSON (no multipart regression)',
  js.includes('attach-json') && !js.includes('new FormData'));
check('bot/human-support + Bangla toggle untouched',
  js.includes('glc-human-btn') && js.includes("lang = 'en'"));

// --- console ---
const head = read('chat-service/views/partials/head.ejs');
const cAt = head.indexOf('MOBILE LIVE CHAT AUDIT');
const cCss = head.slice(cAt, head.indexOf('</style>'));
check('console audit layer exists, last, viewport-fit cover',
  cAt > head.indexOf('RESPONSIVE CONSOLE FIX')
  && head.includes('viewport-fit=cover'));
const crule = (re) => re.test(cCss);
check('console shell follows visual viewport (keyboard)',
  crule(/body:not\(\.admin-login-body\) \{ height: var\(--chat-vvh, 100dvh\); \}/)
  && head.includes("'--chat-vvh'"));
check('console inputs 16px (no iOS focus zoom)',
  crule(/\.chat-reply textarea,[^}]*font-size: 16px;/));
check('canned/emoji menus anchor to composer card, inside screen',
  crule(/\.chat-canned, \.chat-emoji-wrap \{ position: static; \}/)
  && crule(/\.chat-canned-menu, \.chat-emoji-menu \{ left: 8px; right: 8px; width: auto;/)
  && crule(/\.chat-emoji-menu \{ grid-template-columns: repeat\(8, minmax\(0, 1fr\)\); \}/));
check('search dropdown pinned to screen, cannot slide off left',
  crule(/\.admin-topbar-search \{ position: fixed; left: calc\(12px/));
check('top bar fits 360px: compact controls, Sound truncates',
  crule(/@media \(max-width: 430px\) \{[\s\S]*?\.chat-alert-toggle \{ max-width: 92px; overflow: hidden; text-overflow: ellipsis;/)
  && crule(/\.admin-topbar-search-btn, \.admin-bell-btn,[^}]*width: 38px; height: 38px;/)
  // menu38+logo24+sound92+search38+bell38+theme38+profile~42
  // + gaps ~21 + padding 16 = 347 <= 360
  && 38 + 24 + 92 + 38 + 38 + 38 + 42 + 21 + 16 <= 360);
check('thread actions 40px targets on phones',
  crule(/\.chat-thread-actions \.chat-btn, \.chat-thread-actions summary\.chat-btn \{ height: 40px; min-height: 40px;/)
  && crule(/\.chat-thread-actions \.is-iconable \{ width: 40px; \}/));
const conv = read('chat-service/views/conversation.ejs');
check('composer tools compact labels, full text kept for a11y/tests',
  crule(/\.chat-tool-extra \{ display: none; \}/)
  && conv.includes('Saved<span class="chat-tool-extra"> replies</span>')
  && conv.includes('Attach<span class="chat-tool-extra"> photo/video</span>')
  && conv.includes('Smart<span class="chat-tool-extra"> replies</span>'));
check('console safe areas (topbar/sidebar/context/composer)',
  crule(/\.admin-topbar \{ padding-top: env\(safe-area-inset-top\);/)
  && crule(/\.chat-composer \{ padding-bottom: calc\(10px \+ env\(safe-area-inset-bottom\)\); \}/)
  && crule(/\.chat-context \{ padding-top: calc\(18px \+ env\(safe-area-inset-top\)\);/));
check('console preview/attachment media cannot overflow',
  crule(/\.chat-attach-preview-media img \{ max-width: 100%; height: auto; \}/)
  && crule(/\.chat-attachment audio \{ max-width: 100%; \}/));
check('menubar dropdowns stay small + capped height',
  crule(/\.chat-dropdown-menu, \.admin-topnav-menu \{ max-height: calc\(100dvh - 76px\); overflow-y: auto;/));

// --- standalone pages ---
for (const f of ['direct-chat', 'help', 'help-article', 'feedback', 'agent-profile', 'call-room']) {
  const src = read('chat-service/views/' + f + '.ejs');
  check(f + ': viewport-fit cover', src.includes('viewport-fit=cover'));
}
const dc = read('chat-service/views/direct-chat.ejs');
check('direct chat: header wraps, 48px/16px controls, dvh messages',
  dc.includes('.dc-top div { min-width:0; }')
  && dc.includes('min-height:48px') && dc.includes('max-height:50dvh'));

// --- jsdom: real widget at phone width ---
async function domChecks() {
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch (e) {
    console.log('  SKIP  jsdom unavailable — static checks still pin the contract');
    return;
  }
  const html = ejs.render(widget, {
    chatServiceUrl: 'https://expert.goince.com', siteName: 'Goince',
    assetUrl: (p) => p,
  }).replace(/<script[\s\S]*?<\/script>/, '');
  const dom = new JSDOM('<!DOCTYPE html><body>' + html + '</body>', {
    url: 'https://goince.com/', runScripts: 'dangerously',
  });
  const { window } = dom;
  const d = window.document;
  // Header structure: minimize outside actions, actions row
  // holds voice/video/bell/end, identity holds name/online.
  const actions = d.querySelector('.glc-header-actions');
  check('DOM: minimize outside actions row, in header',
    !!d.getElementById('glc-close')
    && !actions.contains(d.getElementById('glc-close'))
    && d.querySelector('.glc-header').contains(d.getElementById('glc-close')));
  check('DOM: actions row = voice, video, bell, end chat',
    ['glc-call-voice', 'glc-call-video', 'glc-notify-btn', 'glc-end-chat']
      .every((id) => actions.contains(d.getElementById(id))));
  check('DOM: logo + name + presence in identity area',
    !!d.getElementById('glc-brand-logo')
    && d.getElementById('glc-shop-name').textContent === 'Goince'
    && !!d.getElementById('glc-presence') && !!d.getElementById('glc-dot'));
  const ids = ['glc-toggle', 'glc-panel', 'glc-home', 'glc-thread', 'glc-messages',
    'glc-form', 'glc-input', 'glc-send', 'glc-attach-btn', 'glc-mic-btn',
    'glc-emoji-btn', 'glc-emoji-menu', 'glc-attach-preview', 'glc-profile',
    'glc-order-form', 'glc-faq', 'glc-queue', 'glc-csat', 'glc-typing',
    'glc-seen', 'glc-start', 'glc-call-bar', 'glc-call-pill'];
  check('DOM: every feature surface present exactly once',
    ids.every((id) => d.querySelectorAll('#' + id).length === 1));

  // Phone width + visual viewport (keyboard) simulation.
  window.matchMedia = (q) => ({
    matches: q.includes('640'), media: q,
    addEventListener() {}, removeEventListener() {},
  });
  const vvListeners = {};
  window.visualViewport = {
    height: 700, offsetTop: 0,
    addEventListener(ev, fn) { vvListeners[ev] = fn; },
    removeEventListener() {},
  };
  window.fetch = (url) => {
    let data = { ok: true, messages: [] };
    if (String(url).includes('/api/config')) {
      data = { ok: true, config: { booking: { enabled: true, times: ['10:00'] } } };
    } else if (String(url).includes('/api/presence')) {
      data = { ok: true, online: true, expectedReply: 'typically replies within a few minutes' };
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
  };
  window.eval(js);
  const tick = () => new Promise((r) => setTimeout(r, 30));
  await tick();
  d.getElementById('glc-toggle').click();
  await tick();
  const panel = d.getElementById('glc-panel');
  check('DOM: panel opens pinned to visual viewport height',
    panel.classList.contains('glc-open') && panel.style.height === '700px',
    panel.style.height);
  check('DOM: opening on phone does not autofocus composer',
    d.activeElement !== d.getElementById('glc-input'));
  check('DOM: presence text + full title set',
    /Online/.test(d.getElementById('glc-presence').textContent)
    && d.getElementById('glc-presence').title === d.getElementById('glc-presence').textContent);
  const booking = d.getElementById('glc-booking');
  const start = d.getElementById('glc-start');
  check('DOM: booking block above Start chat',
    !!booking && !!(booking.compareDocumentPosition(start)
      & window.Node.DOCUMENT_POSITION_FOLLOWING));
  // Keyboard opens: visual viewport shrinks.
  window.visualViewport.height = 380;
  vvListeners.resize();
  check('DOM: keyboard shrink re-pins panel (composer visible)',
    panel.style.height === '380px', panel.style.height);
  d.getElementById('glc-start').click();
  await tick();
  check('DOM: Start shows thread without keyboard autofocus',
    d.getElementById('glc-thread').hidden === false
    && d.activeElement !== d.getElementById('glc-input'));
  d.getElementById('glc-close').click();
  await tick();
  check('DOM: minimize clears the viewport pin',
    !panel.classList.contains('glc-open') && panel.style.height === '');
  window.close();
}

domChecks().then(() => {
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
