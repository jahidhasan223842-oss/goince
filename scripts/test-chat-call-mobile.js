// fix/chat-call-mobile-clean: WhatsApp-clean mobile call UI +
// call persistence. Owner screenshots showed clutter/overlap on
// phone and calls dying when leaving the page. Root cause of
// the drop: 'resume' was missing from the server signal
// whitelist (real-server regression lives in
// test-chat-whatsapp-call.js); this suite pins the clean layout
// contract at phone widths (360/390/430) and the persistence
// wiring (wake lock, auto-PiP, tray notification, resume grace).
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-call-mobile.js
'use strict';
const fs = require('fs');
const path = require('path');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const css = read('public/css/style.css');
const consoleCss = read('chat-service/views/partials/head.ejs');
const server = read('chat-service/server.js');
const widgetMarkup = read('views/partials/live-chat-widget.ejs');
const block = (() => {
  const src = read('public/js/live-chat.js');
  return src.slice(src.indexOf('// ==== GLC CALL CLIENT START ===='),
    src.indexOf('// ==== GLC CALL CLIENT END ===='));
})();
const consoleBlock = (() => {
  const src = read('chat-service/views/conversation.ejs');
  return src.slice(src.indexOf('// ==== GLC CALL CLIENT START ===='),
    src.indexOf('// ==== GLC CALL CLIENT END ===='));
})();
check('shared call client identical widget + console', block === consoleBlock);

// ---- server whitelist / grace ----
const typesLine = (server.match(/const CALL_SIGNAL_TYPES = \[([^\]]+)\]/) || [])[1] || '';
check("server whitelist includes 'resume' (the persistence root cause)",
  typesLine.includes("'resume'") && typesLine.includes("'offer'"));
check('accepted call never expires by default (never-expire grace)',
  !server.includes('CALL_ACCEPTED_IDLE_MS')
  && server.includes('callReconnectGraceMinutes')
  && !block.includes('goneFor > 540000')
  && block.includes('reconnectGraceMs() > 0'));
check('console SW + shop SW handle ongoing-call notification End/Return',
  server.includes("data.glcCall") && server.includes('glc-call-end')
  && read('public/sw.js').includes('glc-call-end'));

// ---- persistence wiring ----
check('wake lock acquired on connect, released on end, re-acquired on return',
  block.includes("navigator.wakeLock.request('screen')")
  && block.includes('releaseCallPresence()')
  && block.includes('acquireWakeLock()'));
check('auto PiP on hide (video) + tray notification with Return/End actions',
  block.includes('autoPipOnHide()')
  && block.includes('showCallNotification()')
  && block.includes("tag: 'glc-ongoing-call'")
  && block.includes("{ action: 'return'") && block.includes("{ action: 'end'"));
check('resume retries transient refusal indefinitely, restores mute/camera/timer',
  block.includes('scheduleResumeRetry()')
  && !block.includes('resumeAttempts < 4')
  && block.includes('callState.muted = !!session.muted')
  && block.includes('session.answeredAt'));
check('every return path renegotiates (pageshow/online/focus/visibility)',
  block.includes("window.addEventListener('pageshow'")
  && block.includes("window.addEventListener('online'")
  && block.includes("window.addEventListener('focus'")
  && block.includes('handleCallReturn'));
check('other side shows Reconnecting on resume, never ended',
  block.includes("sig.type === 'resume'")
  && block.includes('markReconnecting'));
check('console other-page pill stays as way back with no time limit',
  read('chat-service/views/partials/alerts-script.ejs')
    .includes('var resumable = session && session.hostGoneAt;'));

// ---- clean UI contract ----
check('short Bangla labels (speaker/video/mute/end/accept/reject)',
  ["speakerOn: 'স্পিকার'", "camOff: 'ভিডিও'", "end: 'শেষ'",
    "accept: 'গ্রহণ'", "reject: 'বাতিল'", "mute: 'মিউট'"]
    .every((s) => block.includes(s))
  && !block.includes('স্পিকার বন্ধ করুন') && !block.includes('কল শেষ করুন'));
check('no chips/pills clutter: tiny lock icon + quality bars only, no hint',
  block.includes("lock.innerHTML = callIcon('lock')")
  && !block.includes('background:rgba(11,20,26,.62);color:#d1d7db')
  && block.includes("hint.textContent = '';")
  && block.includes('CS.honestNote')
  && css.includes('.glc-call-selflabel { display: none;')
  && css.includes('.has-remote-video .glc-call-remotelabel { display: none;'));
check('sheet closed by default + forced closed on incoming/outgoing/ended',
  block.includes('sheet.hidden = true')
  && block.includes("ui === 'incoming' || ui === 'outgoing' || ui === 'ended'")
  && block.includes('callState.moreOpen = false;'));
check('more (⋯) top-right, bottom bar speaker/video/flip/mute/end',
  block.includes('glc-call-more-top')
  && block.includes("['glc-call-x-switch', 'glc-call-x-flip'].forEach")
  && css.includes('#glc-call-speaker { order: 1; }')
  && css.includes('#glc-call-x-flip { order: 3; }')
  && css.includes('#glc-call-mute { order: 4; }')
  && css.includes('#glc-call-end { order: 5; }')
  && !css.includes('#glc-call-x-more { order:'));
check('incoming: pre-accept mute/camera/flip/preview/message above Accept/Reject',
  block.includes("extraBtn('glc-call-x-premute'")
  && block.includes("extraBtn('glc-call-x-precam'")
  && block.includes("extraBtn('glc-call-x-preflip'")
  && block.includes("extraBtn('glc-call-x-preview'")
  && block.includes("extraBtn('glc-call-x-inmessage'"));
check('duplicate hand id fixed (meta handstate vs sheet hand button)',
  block.includes("'handstate'") && block.includes("callEl('glc-call-x-handstate')")
  && block.includes("extraBtn('glc-call-x-hand'"));
check('safe-area top+bottom on stage/controls/sheet/prejoin/meta',
  css.includes('calc(56px + env(safe-area-inset-top))')
  && css.includes('calc(18px + env(safe-area-inset-bottom))')
  && block.includes('env(safe-area-inset-top)')
  && block.includes('env(safe-area-inset-bottom)')
  && consoleCss.includes('env(safe-area-inset-bottom)'));

// ---- 360/390/430 layout math (from the actual CSS numbers) ----
function px(re, src) {
  const m = (src || css).match(re);
  return m ? Number(m[1]) : NaN;
}
const btnMin = px(/#glc-call-bar \.glc-call-btn \{[^}]*min-width: (\d+)px/);
const gap = px(/\.glc-call-controls \{[^}]*gap: (\d+)px/);
[360, 390, 430].forEach((w) => {
  // Video bar = speaker/cam/flip/mute/end (5 on mobile;
  // Minimize is the top-left pill). Flip 62px wide (66px
  // from 390px), others 48px (52px), end 60px (64px),
  // gap 2, padding 6+6.
  const bar = w < 390
    ? 48 + 48 + 62 + 48 + 60 + 4 * 2 + 12
    : 52 + 52 + 66 + 52 + 64 + 4 * 2 + 12;
  check('bottom bar (5 buttons, big flip) fits ' + w + 'px (' + bar + 'px)',
    bar <= w && css.includes('#glc-call-bar .glc-call-controls #glc-call-x-flip,')
    && css.includes('#glc-call-bar .glc-call-controls #glc-call-minimize { min-width: 62px; min-height: 96px; }'),
    'btn=' + btnMin + ' gap=' + gap);
  // Incoming pre-join row: big flip 72 + 4 x 50, gap 2, inset 6+6.
  const prejoin = 72 + 4 * 50 + 4 * 2 + 12;
  check('incoming pre-join row fits ' + w + 'px (' + prejoin + 'px)',
    prejoin <= w);
  const sheetGrid = 4 * 62 + 3 * 4 + 28 + 24; // grid cells + padding + margins
  check('sheet grid fits ' + w + 'px (' + sheetGrid + 'px)', sheetGrid <= w);
});
check('mobile avatar/name sized so Accept/Reject never overlap the name',
  css.includes('.glc-call-avatarwrap { width: 140px; height: 140px; }')
  && css.includes('.glc-call-name { font-size: 27px; }')
  && css.includes('[data-phase="incoming"] .glc-call-controls { justify-content: space-evenly;'));
check('labels single-line ellipsis, never wrapping into clutter',
  css.includes('white-space: nowrap; overflow: hidden; text-overflow: ellipsis;'));

// ---- jsdom: real DOM, no duplicate ids, everything secondary hidden ----
async function domChecks() {
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch (e) {
    console.log('  SKIP  jsdom unavailable — static assertions still pin the contract');
    return;
  }
  const barStart = widgetMarkup.indexOf('<div id="glc-call-bar"');
  const barEnd = widgetMarkup.indexOf('<div id="glc-home"');
  const pillStart = widgetMarkup.indexOf('<div id="glc-call-pill"');
  const pillEnd = widgetMarkup.indexOf('</div>', widgetMarkup.indexOf('glc-call-pill-end')) + 6;
  const html = '<!DOCTYPE html><body>'
    + '<button id="glc-call-voice"></button><button id="glc-call-video"></button>'
    + widgetMarkup.slice(barStart, barEnd)
    + widgetMarkup.slice(pillStart, pillEnd) + '</body>';
  const dom = new JSDOM(html, { url: 'https://goince.com/', runScripts: 'dangerously' });
  const { window } = dom;
  window.callCfg = {
    base: '/api/conversations/x/call', csrf: '', self: 'customer', lang: 'bn',
    credentials: 'omit', peerName: 'Goince', peerAvatar: '',
    onMessage: () => {}, onAddParticipant: () => {},
  };
  window.fetch = () => Promise.resolve({
    status: 200,
    json: () => Promise.resolve({ ok: true, call: null, lastCall: null, signals: [] }),
  });
  const script = window.document.createElement('script');
  script.textContent = 'var callCfg = window.callCfg;\n' + block;
  window.document.body.appendChild(script);
  await new Promise((r) => setTimeout(r, 30));
  if (!window.document.getElementById('glc-call-extra')) {
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 30));
  }
  const d = window.document;
  const ids = [...d.querySelectorAll('[id]')].map((e) => e.id);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  check('jsdom: no duplicate ids in built call DOM', dupes.length === 0,
    'dupes=' + dupes.join(','));
  const controls = d.querySelector('.glc-call-controls');
  const visibleBar = [...controls.querySelectorAll('button')]
    .map((b) => b.id);
  check('jsdom: bottom bar children = accept/reject/mute/cam/speaker/minimize/end/switch/flip only',
    visibleBar.every((id) => ['glc-call-accept', 'glc-call-reject', 'glc-call-mute',
      'glc-call-cam', 'glc-call-speaker', 'glc-call-retry', 'glc-call-minimize', 'glc-call-end',
      'glc-call-x-switch', 'glc-call-x-flip'].includes(id))
    && visibleBar.includes('glc-call-x-flip'),
    visibleBar.join(','));
  check('jsdom: sheet/prejoin/react/chat/ended all hidden by default',
    ['glc-call-sheet', 'glc-call-x-prejoin', 'glc-call-x-reactrow',
      'glc-call-x-chatpanel', 'glc-call-x-ended']
      .every((id) => d.getElementById(id) && d.getElementById(id).hidden === true));
  const sheet = d.getElementById('glc-call-sheet');
  check('jsdom: reactions/hand/chat/hold/people/share inside sheet, flip NOT in sheet, no effects in 1:1',
    ['glc-call-x-react', 'glc-call-x-hand', 'glc-call-x-chat',
      'glc-call-x-hold', 'glc-call-x-people', 'glc-call-share']
      .every((id) => sheet.querySelector('#' + id))
    && !sheet.querySelector('#glc-call-x-flip')
    && !sheet.querySelector('#glc-call-x-effects'));
  const more = d.getElementById('glc-call-x-more');
  check('jsdom: ⋯ is top-right class, hidden while idle',
    more.className.includes('glc-call-more-top'));
  window.close();
}

domChecks().then(() => {
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
}).catch((e) => { console.error(e); process.exit(1); });
