// A-to-Z audit fixes (fix/chat-atoz-audit): security headers,
// customer-supplied link scheme guards, direct-chat send safety,
// widget order/callback language coverage, inbox bulk declutter +
// destructive confirms, call-room language completeness, and
// console text/aria polish. Static checks in the style of
// test-chat-final-audit.js, plus a live header check through
// createApp with a stub DB.
//
// Run:  node scripts/test-chat-atoz-audit.js
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0; let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  PASS  ' + name); }
  else { failed += 1; console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}

const server = read('chat-service/server.js');
const conversation = read('chat-service/views/conversation.ejs');
const widgetJs = read('public/js/live-chat.js');
const direct = read('chat-service/views/direct-chat.ejs');
const inbox = read('chat-service/views/conversations.ejs');
const callRoom = read('chat-service/views/call-room.ejs');
const login = read('chat-service/views/login.ejs');
const settings = read('chat-service/views/settings.ejs');
const headSrc = read('chat-service/views/partials/head.ejs');

// ---------- security basics ----------
check('server: X-Powered-By disabled', server.includes("app.disable('x-powered-by')"));
check('server: HSTS only over https',
  server.includes("'Strict-Transport-Security', 'max-age=31536000; includeSubDomains'")
  && server.includes("x-forwarded-proto"));
check('server: console/admin API responses are no-store',
  server.includes("res.setHeader('Cache-Control', 'no-store')")
  && server.includes("req.path.startsWith('/api/admin/')"));
check('server: CSP frame-src allows owner custom URL tabs (https)',
  server.includes('"frame-src \'self\' https:"'));
check('thread: custom tab iframe cannot sandbox-escape (no allow-same-origin)',
  conversation.includes('sandbox="allow-scripts allow-forms"')
  && !conversation.includes('allow-scripts allow-same-origin'));
check('thread: customer social attribute only linked when http(s)',
  conversation.includes('/^https?:\\/\\//i.test(String(contactAttributes[k]))'));
check('thread+widget: product card links only http(s)/relative',
  conversation.includes('/^(https?:\\/\\/|\\/)/i.test(String(card.url')
  && widgetJs.includes('/^(https?:\\/\\/|\\/)/i.test(String(card.url))'));
check('window.open _blank uses noopener (console, widget, calls)',
  !/window\.open\([^)]*'_blank'\)/.test(conversation + widgetJs
    + read('chat-service/views/calls.ejs')));

// ---------- direct chat page (customer-facing) ----------
check('direct chat: no owner-facing share hint shown to customers',
  !direct.includes('Share this page link anywhere')
  && direct.includes('Message us here'));
check('direct chat: Enter sends, Shift+Enter newline, 2000 cap',
  direct.includes("e.key === 'Enter' && !e.shiftKey")
  && direct.includes('maxlength="2000"'));
check('direct chat: message cleared only after server accepts',
  direct.indexOf("if (!r.ok) throw new Error('send failed')")
    < direct.indexOf("input.value = '';")
  && direct.includes('Your message is still in the box'));
check('direct chat: double-send blocked + poll pauses when hidden',
  direct.includes('if (sending) return;')
  && direct.includes('if (document.hidden) return;')
  && direct.includes('visibilitychange'));

// ---------- widget language completeness ----------
for (const key of ['buyIntro', 'buyZone', 'callbackBtn', 'callbackIntro',
  'callbackSend', 'csatReasonsLabel']) {
  check('widget strings en+bn: ' + key,
    (widgetJs.match(new RegExp(key + ':', 'g')) || []).length >= 2);
}
check('widget applyChrome covers buy + callback forms',
  widgetJs.includes("setText('glc-buy-intro', 'buyIntro')")
  && widgetJs.includes("setText('glc-callback-send', 'callbackSend')")
  && widgetJs.includes("setText('glc-queue-callback', 'callbackBtn')")
  && widgetJs.includes("setAttr('glc-csat-reasons', 'aria-label', 'csatReasonsLabel')"));

// ---------- inbox bulk declutter + confirms ----------
check('inbox bulk: actions filtered by view (trash/spam/normal)',
  inbox.includes("const _bulkView = filter.view || 'chats'")
  && inbox.includes("_bulkView === 'trash'")
  && inbox.includes("_bulkView === 'spam'"));
check('inbox bulk: delete/spam/purge ask first (not only close)',
  inbox.includes("delete: 'Move '")
  && inbox.includes("purge: 'Permanently delete '")
  && inbox.includes('if (confirmText && !window.confirm(confirmText)) return;'));

// ---------- call room ----------
check('call room: favicon + color-scheme + banner roles',
  callRoom.includes('rel="icon"')
  && callRoom.includes('<meta name="color-scheme" content="dark">')
  && callRoom.includes('class="banner" role="alert"')
  && callRoom.includes('id="room-banner" role="status"'));
check('call room: no bilingual slash labels left',
  !callRoom.includes('Join as host</button>')
  && !callRoom.includes('/ Invite agent')
  && callRoom.includes('data-i18n="joinHost"')
  && callRoom.includes('data-i18n="pip"')
  && callRoom.includes('data-i18n="addCalendar"'));
check('call room: effect/view options translate',
  callRoom.includes('data-i18n="effectBlur"')
  && callRoom.includes('data-i18n="viewGrid"')
  && callRoom.includes("effectBlur: 'Background blur'"));

// ---------- console polish ----------
check('login: h1, backup-code is a button, show-password aria state',
  login.includes('<h1><%= _brand.name %></h1>')
  && login.includes('<button type="button" class="chat-link-btn" id="chat-2fa-backup-link">')
  && !login.includes('href="#"')
  && login.includes('aria-pressed="false" aria-controls="chat-login-password"'));
check('thread: back link says Inbox, visitor tabs are tabs, whisper single state',
  conversation.includes('&larr; Inbox</a>')
  && conversation.includes('data-visitor-tab="<%= tab %>" role="tab"')
  && !conversation.includes('id="chat-note-toggle" role="tab" aria-selected="false" aria-pressed'));
check('settings: sound previews name their event; save hint current',
  settings.includes('aria-label="Play preview: <%= ev.label %>"')
  && settings.includes('aria-label="Play preview: <%= snd.name %>"')
  && !settings.includes('Pick a section from All settings'));
check('stats merged into Reports: 7-day period + old URL redirect',
  read('chat-service/views/reports.ejs').includes('Chat stats')
  && server.includes("app.get('/admin/stats'")
  && server.includes("'/admin/reports?' + params.toString() + '#stats'")
  && !fs.existsSync(path.join(root, 'chat-service/views/stats.ejs')));
check('leads: phone/email are tel/mailto links',
  read('chat-service/views/leads.ejs').includes('href="tel:')
  && read('chat-service/views/leads.ejs').includes('href="mailto:'));
check('accept invite: autocomplete + announced error + h1',
  read('chat-service/views/accept-invite.ejs').includes('autocomplete="new-password"')
  && read('chat-service/views/accept-invite.ejs').includes('class="chat-error" role="alert"')
  && read('chat-service/views/accept-invite.ejs').includes('<h1>Accept agent invite</h1>'));
check('no chat sales report reintroduced',
  !/sales report/i.test(server + settings + read('chat-service/views/reports.ejs')));
check('Midnight Neon + Card Grid untouched',
  read('chat-service/views/partials/head.ejs')
    .includes('--mn-grad: linear-gradient(90deg, #0e7490, #6d28d9, #be185d)')
  && settings.includes('chat-settings-cards')
  && (settings.match(/data-essential="1"/g) || []).length === 9);

check('inbox row opens without full reload (partial swap + history)',
  (() => { const foot = read('chat-service/views/partials/foot.ejs');
    return foot.includes('X-Chat-Partial') && foot.includes('history.pushState')
      && foot.includes('popstate') && foot.includes('__chatPageCleanup')
      && foot.includes('markSelected') && foot.includes('data-chat-shell'); })());
check('page timers/listeners tracked, shell scripts exempt',
  headSrc.includes('__chatPageRegistry') && headSrc.includes('__chatShellPhase')
  && read('chat-service/views/partials/alerts-script.ejs').includes('data-chat-shell="1"'));
check('selected row marked + announced, survives inbox poll',
  read('chat-service/views/partials/conv-row.ejs').includes('aria-current="true"')
  && read('chat-service/views/conversations.ejs')
    .includes("window.location.pathname === '/admin/conversations/' + c.id"));
check('light mode clean neutral, no lavender wash',
  headSrc.includes('--admin-bg: #f4f6f9') && headSrc.includes('--surface: #ffffff')
  && headSrc.includes('--text: #14213d') && !headSrc.includes('#e7ebfb')
  && headSrc.includes('.chat-conv-list a.is-active {\n    background: #eef2ff;'));

// ---------- live headers through createApp ----------
async function live() {
  process.env.NODE_ENV = 'test';
  const { createApp } = require(path.join(root, 'chat-service', 'server.js'));
  const db = {
    query: async () => [[]],
    execute: async () => [[]],
  };
  const app = createApp(db, { shopDb: null, sessionSecret: 'test-secret' });
  const http = require('http');
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const get = (p, headers) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      res.resume(); res.on('end', () => resolve(res));
    }).on('error', reject);
  });
  try {
    const health = await get('/health');
    check('live: no X-Powered-By header', !health.headers['x-powered-by']);
    check('live: CSP carries frame-src https',
      String(health.headers['content-security-policy'] || '')
        .includes("frame-src 'self' https:"));
    check('live: no HSTS over plain http',
      !health.headers['strict-transport-security']);
    const httpsish = await get('/health', { 'x-forwarded-proto': 'https' });
    check('live: HSTS when forwarded proto is https',
      String(httpsish.headers['strict-transport-security'] || '')
        .includes('max-age=31536000'));
    const admin = await get('/admin');
    check('live: /admin is Cache-Control no-store',
      String(admin.headers['cache-control'] || '').includes('no-store'));
  } finally {
    srv.close();
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
live().catch((e) => { console.error(e); process.exit(1); });
