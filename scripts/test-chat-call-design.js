// feat/chat-call-design: WhatsApp-quality call-screen design
// assertions. No headless browser in this environment, so this
// suite pins the layout contract in CSS (both surfaces carry
// the IDENTICAL shared block) and runs the real shared call
// client in jsdom to prove the DOM it builds: bottom bar =
// speaker/video/mute/more/end, every secondary action in the
// bottom sheet, incoming Message, draggable self PiP, SVG icons
// (never emoji controls).
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-call-design.js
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

const widgetCss = read('public/css/style.css');
const consoleCss = read('chat-service/views/partials/head.ejs');
const widgetMarkup = read('views/partials/live-chat-widget.ejs');
const consoleMarkup = read('chat-service/views/conversation.ejs');
const room = read('chat-service/views/call-room.ejs');
const block = (() => {
  const src = read('public/js/live-chat.js');
  return src.slice(src.indexOf('// ==== GLC CALL CLIENT START ===='),
    src.indexOf('// ==== GLC CALL CLIENT END ===='));
})();

// The shared design block must be byte-identical on both
// surfaces (console copy is indented two spaces in head.ejs).
function sharedBlock(css, indent) {
  const a = css.indexOf('/* ===== Call screen (feat/chat-call-design)');
  const b = css.indexOf('@media (prefers-reduced-motion: reduce)', a);
  const tail = css.slice(css.indexOf('animation: none', b));
  const end = css.indexOf('animation: none', b)
    + tail.indexOf('\n') + tail.slice(tail.indexOf('\n')).indexOf('}') + 2;
  let out = css.slice(a - indent, end);
  if (indent) out = out.split('\n').map((l) => l.replace(/^  /, '')).join('\n');
  return out;
}
const wBlock = sharedBlock(widgetCss, 0);
const cBlock = sharedBlock(consoleCss, 2);
check('shared call CSS identical in widget + console', wBlock === cBlock,
  wBlock.length + ' vs ' + cBlock.length);
const css = wBlock;
const balanced = (s) => (s.match(/{/g) || []).length === (s.match(/}/g) || []).length;
check('call CSS braces balanced (widget, console, room, sheet)',
  balanced(css) && balanced(room.slice(room.indexOf('<style>'), room.indexOf('</style>'))));

check('dark always: fixed overlay, gradient card, centred max-width + shadow',
  css.includes('#glc-call-bar { position: fixed; inset: 0;')
  && css.includes('width: min(480px, calc(100vw - 48px))')
  && css.includes('height: min(780px, calc(100dvh - 48px))')
  && css.includes('border-radius: 30px')
  && css.includes('linear-gradient(180deg, #16242d 0%, #0b141a')
  && css.includes('box-shadow: 0 32px 90px')
  && !css.includes('var(--surface)') && !css.includes('var(--text)'));
check('avatar large + soft ring/pulse, name large, status/timer below',
  css.includes('.glc-call-avatarwrap { position: relative; width: 152px; height: 152px;')
  && css.includes('width: 140px; height: 140px')
  && css.includes('.glc-call-name { font-size: 30px;')
  && css.includes('font-size: 27px')
  && css.includes('@keyframes glcCallRing')
  && css.includes('is-speaking:not(.has-remote-video) .glc-call-avatar'));
check('bottom bar: round buttons, tiny labels, end/accept larger, order',
  css.includes('#glc-call-bar .glc-call-btn .glc-call-ico {')
  && css.includes('width: 56px; height: 56px; border-radius: 50%;')
  && css.includes('.glc-call-accept .glc-call-ico,\n#glc-call-bar .glc-call-danger .glc-call-ico { width: 66px; height: 66px; }')
  && css.includes('#glc-call-speaker { order: 1; }')
  && css.includes('#glc-call-x-flip { order: 3; }')
  && css.includes('#glc-call-mute { order: 4; }')
  && css.includes('#glc-call-end { order: 5; }')
  && css.includes('font-size: 11.5px'));
check('incoming full-screen answers + every phase styled',
  ['incoming', 'outgoing', 'connecting', 'connected', 'weak', 'failed', 'ended']
    .every((p) => css.includes('[data-phase="' + p + '"]'))
  && css.includes('[data-phase="incoming"] .glc-call-controls { justify-content: space-evenly;')
  && css.includes('glcCallAcceptPulse')
  && css.includes('.is-missed .glc-call-status'));
check('video: remote full-bleed, top gradient, PiP rounded+shadow, pin swap, speaking ring',
  css.includes('.has-remote-video .glc-call-remote { display: block; position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;')
  && css.includes('background: linear-gradient(180deg, rgba(0, 0, 0, .62), transparent)')
  && css.includes('.has-local-video .glc-call-selfwrap { display: block; position: absolute; right: 14px; bottom: 118px; width: 96px;')
  && css.includes('border-radius: 16px') && css.includes('cursor: grab')
  && css.includes('.glc-call-pin-self.has-remote-video .glc-call-remote')
  && css.includes('.has-remote-video.is-speaking .glc-call-remote'));
check('responsive 390/768/desktop + safe-area + touch targets >=52px',
  css.includes('@media (max-width: 640px)')
  && css.includes('@media (min-width: 768px) and (max-width: 1100px)')
  && css.includes('env(safe-area-inset-bottom)')
  && css.includes('env(safe-area-inset-top)')
  && css.includes('min-height: 84px')
  && css.includes('width: 70px; height: 70px')
  && css.includes('body.glc-call-popup-page .glc-call-card { width: 100vw; height: 100dvh;'));
check('pill redesigned dark, reduced motion honoured',
  css.includes('.glc-call-pill { position: fixed;')
  && css.includes('background: rgba(31, 44, 52, .96)')
  && css.includes('@media (prefers-reduced-motion: reduce)'));
check('bottom sheet + panels in injected extra CSS, encryption line on top',
  block.includes('.glc-call-sheet{position:absolute;')
  && block.includes('border-radius:26px')
  && block.includes('#glc-call-x-controls{display:grid;grid-template-columns:repeat(4,1fr)')
  && block.includes('.glc-call-xmeta{position:absolute;top:calc(12px + env(safe-area-inset-top))')
  && block.includes("lock.innerHTML = callIcon('lock')")
  && block.includes('#glc-call-x-reactrow{position:absolute;')
  && block.includes('#glc-call-x-chatpanel{position:absolute;'));
const EMOJI_CONTROLS = ['📞', '🎤', '📹', '🖥️', '🔊', '🗔', '🎙️', '👁️', '🔄', '✨', '⏸️', '👥', '➕', '🕘', '🔒', '🔇'];
const callSegment = (m) => m.slice(m.indexOf('id="glc-call-bar"'),
  m.indexOf('id="glc-call-bar"') + 7000);
check('no emoji controls anywhere on call surfaces (reactions excepted)',
  EMOJI_CONTROLS.every((e) => !callSegment(widgetMarkup).includes(e)
    && !callSegment(consoleMarkup).includes(e)
    && !block.includes(e))); // room effect-picker icons are content, not controls
check('SVG icons in markup both sides + room, Bangla widget / English console labels kept',
  (widgetMarkup.match(/<svg viewBox="0 0 24 24"/g) || []).length >= 12
  && (consoleMarkup.match(/<svg viewBox="0 0 24 24"/g) || []).length >= 12
  && (room.match(/<svg viewBox="0 0 24 24"/g) || []).length >= 12
  && widgetMarkup.includes('>গ্রহণ</span>') && consoleMarkup.includes('>Accept</span>')
  && block.includes('CALL_ICON_PATHS') && block.includes('callIcon(icon)'));
check('card wrapper markup both sides, ids unchanged',
  widgetMarkup.includes('<div class="glc-call-card">')
  && consoleMarkup.includes('<div class="glc-call-card">')
  && ['glc-call-bar', 'glc-call-accept', 'glc-call-reject', 'glc-call-end',
    'glc-call-mute', 'glc-call-cam', 'glc-call-speaker', 'glc-call-pill']
    .every((id) => widgetMarkup.includes('id="' + id + '"')
      && consoleMarkup.includes('id="' + id + '"')));
check('room: sheet, group grid tiles, speaker view, speaking ring, round bar',
  room.includes('id="sheet"') && room.includes('sheet-grid')
  && room.includes('.grid { display: grid;')
  && room.includes('.grid.speaker .tile')
  && room.includes('.tile.speaking { border-color: #25d366;')
  && room.includes('.tile { position: relative;')
  && room.includes('aspect-ratio: 4 / 3')
  && room.includes('.cbtn.end .ico { width: 66px;')
  && room.includes('env(safe-area-inset-bottom)'));
check('presentation hooks only: data-kind, draggable PiP, incoming message, sheet moves',
  block.includes("bar.setAttribute('data-kind'")
  && block.includes('makeSelfDraggable')
  && block.includes('glc-call-x-inmessage')
  && block.includes("endCall('reject');")
  && block.includes("'glc-call-share', 'glc-call-pip']")
  && block.includes("['glc-call-x-switch', 'glc-call-x-flip'].forEach")
  && block.includes('glc-call-more-top'));

// ---------- jsdom: real DOM the client builds ----------
async function domChecks() {
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch (e) {
    console.log('  SKIP  jsdom unavailable (' + e.code + ') — CSS assertions above still pin the design');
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
  const controls = d.querySelector('.glc-call-controls');
  const sheet = d.getElementById('glc-call-sheet');
  const inControls = (id) => !!(controls && controls.querySelector('#' + id));
  const inSheet = (id) => !!(sheet && sheet.querySelector('#' + id));
  check('jsdom: extra UI built inside the card, sheet exists + hidden',
    !!d.querySelector('.glc-call-card #glc-call-extra') && !!sheet && sheet.hidden === true);
  check('jsdom: bottom bar minimize/speaker/video/flip/mute/end (+accept/reject), more top-right',
    ['glc-call-speaker', 'glc-call-x-switch', 'glc-call-cam', 'glc-call-mute',
      'glc-call-x-flip', 'glc-call-end', 'glc-call-accept', 'glc-call-reject',
      'glc-call-minimize']
      .every(inControls)
    && !inControls('glc-call-x-more')
    && d.getElementById('glc-call-x-more').className.includes('glc-call-more-top'));
  check('jsdom: secondary actions in the sheet (flip + minimize front, not sheet)',
    ['glc-call-x-react', 'glc-call-x-hand',
      'glc-call-x-chat', 'glc-call-x-hold', 'glc-call-x-people', 'glc-call-x-add',
      'glc-call-share', 'glc-call-pip', 'glc-call-x-morepanel']
      .every(inSheet)
    && !inSheet('glc-call-x-flip')
    && !inControls('glc-call-share') && !d.getElementById('glc-call-x-effects')); // no effects UI in 1:1
  check('jsdom: incoming pre-join row mute/camera/flip/preview/message with SVG icons',
    ['glc-call-x-premute', 'glc-call-x-precam', 'glc-call-x-preflip',
      'glc-call-x-preview', 'glc-call-x-inmessage']
      .every((id) => {
        const b = d.getElementById(id);
        return b && b.querySelector('.glc-call-ico svg')
          && b.querySelector('.glc-call-btn-label').textContent.trim().length > 0;
      }));
  check('jsdom: flip/sheet buttons carry SVG + Bangla labels, reactions stay emoji',
    ['glc-call-x-flip', 'glc-call-x-preflip', 'glc-call-x-chat', 'glc-call-x-people']
      .every((id) => { const b = d.getElementById(id); return b && b.querySelector('.glc-call-ico svg'); })
    && d.querySelectorAll('#glc-call-x-reactrow .glc-call-xbtn').length === 6);
  // Draggable PiP: pointer drag moves it, double-click homes it.
  const selfWrap = d.querySelector('.glc-call-selfwrap');
  const ev = (type, x, y) => new window.MouseEvent(type,
    { bubbles: true, clientX: x, clientY: y });
  selfWrap.dispatchEvent(ev('pointerdown', 300, 500));
  selfWrap.dispatchEvent(ev('pointermove', 260, 460));
  const moved = /translate\(-40px, -40px\)/.test(selfWrap.style.transform || '');
  selfWrap.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  check('jsdom: self PiP drags and double-click returns it home',
    moved && selfWrap.style.transform === '',
    'transform=' + selfWrap.style.transform);
  window.close();
}

domChecks().then(() => {
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
}).catch((e) => { console.error(e); process.exit(1); });
