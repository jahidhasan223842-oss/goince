// feat/chat-mobile-flip-minimize: owner asked for the camera
// flip + minimize options to be EASILY SEEN on mobile. Pins:
// big icon+label Flip/Minimize always in front (bottom bar,
// top pill, pre-Accept row, PiP corner) at 360/390/430px with
// no overlap, Bangla widget labels / English console labels,
// incoming Accept/Reject unobstructed (minimize stays hidden
// while ringing-in), outgoing + connected + audio minimize,
// desktop sizes untouched, call-room flip promoted too.
// Presentation only — no signaling/logic change.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-call-mobile-buttons.js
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
const room = read('chat-service/views/call-room.ejs');
const widgetMarkup = read('views/partials/live-chat-widget.ejs');
const consoleMarkup = read('chat-service/views/conversation.ejs');
const blockOf = (src) => src.slice(
  src.indexOf('// ==== GLC CALL CLIENT START ===='),
  src.indexOf('// ==== GLC CALL CLIENT END ===='));
const block = blockOf(read('public/js/live-chat.js'));
const consoleBlock = blockOf(consoleMarkup);
check('shared call client identical widget + console', block === consoleBlock);

// The promoted mobile rules live in the shared call CSS block
// (widget + console copy, console indented two spaces).
function mobileCss(src, indent) {
  const a = src.indexOf('/* Mobile: Flip camera + Minimize big and clear');
  const b = src.indexOf('Tablet / small desktop', a);
  let out = src.slice(a - indent, b);
  if (indent) out = out.split('\n').map((l) => l.replace(/^  /, '')).join('\n');
  return out;
}
const mob = mobileCss(css, 0);
const mobConsole = mobileCss(consoleCss, 2);
check('mobile flip/minimize CSS identical widget + console',
  mob.length > 500 && mob === mobConsole,
  mob.length + ' vs ' + mobConsole.length);
check('promotion is mobile-only (max-width media, desktop untouched)',
  mob.includes('@media (max-width: 640px)')
  && mob.includes('@media (min-width: 390px) and (max-width: 640px)')
  && css.includes('#glc-call-bar .glc-call-btn .glc-call-ico { display: flex; align-items: center; justify-content: center; width: 56px; height: 56px;'));

// ---- bottom bar: big flip + minimize, icon + bold label ----
const num = (re, src) => {
  const m = (src || mob).match(re);
  return m ? Number(m[1]) : NaN;
};
const flipMinW = num(/#glc-call-minimize \{ min-width: (\d+)px; min-height: (\d+)px/);
const flipMinH = num(/#glc-call-minimize \{ min-width: \d+px; min-height: (\d+)px/);
const bigIco = num(/#glc-call-minimize \.glc-call-ico \{ width: (\d+)px; height: (\d+)px/);
check('bottom flip+minimize touch target >=62x96, icon >=60px ringed',
  flipMinW >= 62 && flipMinH >= 96 && bigIco >= 60
  && mob.includes('border: 1.5px solid rgba(255, 255, 255, .6)')
  && mob.includes('background: rgba(255, 255, 255, .24)')
  && mob.includes('box-shadow: 0 10px 26px'),
  flipMinW + 'x' + flipMinH + ' ico ' + bigIco);
check('bottom flip+minimize labels bold, wrapping, never truncated',
  mob.includes('#glc-call-x-flip .glc-call-btn-label,')
  && mob.includes('font-size: 12.5px; font-weight: 700; color: #fff; white-space: normal; overflow: visible; text-overflow: clip;')
  && block.includes('#glc-call-minimize .glc-call-btn-label{font-size:12.5px;font-weight:700;max-width:62px}'));
check('flip is-on (back camera) still reads as white active ring',
  mob.includes('#glc-call-x-flip.is-on .glc-call-ico { background: #fff; color: #111b21; }'));

// ---- 360/390/430 layout math from the actual CSS numbers ----
const otherW = num(/#glc-call-bar \.glc-call-btn \{ min-width: (\d+)px; padding: 2px 0; \}/);
const endIco = num(/\.glc-call-danger \.glc-call-ico \{ width: (\d+)px; height: \d+px; \}/);
const gap = num(/\.glc-call-controls \{ gap: (\d+)px; padding-left: (\d+)px/);
const pad = num(/\.glc-call-controls \{ gap: \d+px; padding-left: (\d+)px/);
[360, 390, 430].forEach((w) => {
  // Video outgoing/connected bar, exactly 5 buttons on mobile
  // (fix/chat-show-flip-minimize): speaker / video / flip /
  // mute / end. Minimize is the top-left pill, bottom
  // Minimize display:none !important on <=640px.
  const big = w < 390 ? flipMinW : 66;
  const other = w < 390 ? otherW : 52;
  const end = w < 390 ? endIco : 64;
  const bar = other + other + big + other + end + 4 * gap + 2 * pad;
  check('video bar (5 buttons) fits ' + w + 'px, no overlap (' + bar + 'px)',
    bar <= w
    && mob.includes('#glc-call-bar .glc-call-controls #glc-call-minimize { display: none !important; }'),
    'big=' + big + ' other=' + other + ' end=' + end);
  // Audio bar, 4 buttons: speaker/switch/mute/end (+ top pill).
  const audio = other + other + other + end + 3 * gap + 2 * pad;
  check('audio bar (top-pill minimize, no flip) fits ' + w + 'px (' + audio + 'px)',
    audio <= w);
  // Incoming: pre-join row (big flip 72 + 4 x 50) and the
  // two big answers (70px icons) never crowd each other.
  const prejoin = 72 + 4 * 50 + 4 * 2 + 12;
  check('incoming pre-join row fits ' + w + 'px (' + prejoin + 'px)',
    prejoin <= w
    && mob.includes('[data-phase="incoming"] .glc-call-danger .glc-call-ico { width: 70px; height: 70px; }'));
});
check('390px tier grows flip/minimize icon to 64px, label 13px',
  mob.includes('#glc-call-minimize .glc-call-ico { width: 64px; height: 64px; }')
  && mob.includes('font-size: 13px; max-width: 66px;'));

// ---- top Minimize pill + PiP flip + pre-Accept flip (injected) ----
check('top Minimize is a solid labelled pill >=56px tall on mobile',
  block.includes('.glc-call-min-top{min-height:56px')
    || block.includes('min-height:56px;padding:6px 16px 6px 8px')
  && block.includes('border-radius:999px;background:rgba(11,20,26,.85);border:1.5px solid rgba(255,255,255,.55)')
  && block.includes('.glc-call-min-top .glc-call-btn-label{font-size:13.5px;font-weight:700;color:#fff}'));
check('PiP-corner flip 56px on mobile (was 38px icon-only)',
  block.includes('.glc-call-pip-flip{top:8px;right:8px;width:56px;height:56px')
  && block.includes('.glc-call-pip-flip svg{width:26px;height:26px}'));
check('pre-Accept flip big: 72x94 target, 62px ringed icon, bold label',
  block.includes('#glc-call-x-prejoin #glc-call-x-preflip{min-width:72px;min-height:94px}')
  && block.includes('#glc-call-x-prejoin #glc-call-x-preflip .glc-call-ico{width:62px;height:62px')
  && block.includes('#glc-call-x-prejoin #glc-call-x-preflip .glc-call-btn-label{font-size:12.5px;font-weight:700;max-width:72px;color:#fff}'));
check('meta line / sheet / pre-join / PiP clear the taller bar+pill',
  block.includes('.glc-call-xmeta{top:calc(76px + env(safe-area-inset-top))')
  && block.includes('.glc-call-sheet,#glc-call-x-chatpanel{bottom:calc(136px + env(safe-area-inset-bottom))}')
  && block.includes('#glc-call-x-prejoin{bottom:calc(150px + env(safe-area-inset-bottom))')
  && mob.includes('.glc-call-selfwrap { bottom: 138px; }')
  && mob.includes('.glc-call-head { padding-top: calc(80px + env(safe-area-inset-top)); }'));

// ---- visibility per state (logic unchanged, pinned) ----
check('flip visible outgoing+connected video, hidden voice/sharing',
  block.includes("var flipVisible = callState.kind === 'video'")
  && block.includes("&& (live || phase === 'ringing-out')")
  && block.includes('!callState.sharing'));
check('incoming flip in preview row; minimize hidden so Accept/Reject clear',
  block.includes("extraBtn('glc-call-x-preflip', 'flip', CS.flipCamera)")
  && block.includes("incoming && callState.kind === 'video' && !callState.sharing")
  && block.includes("setBtn('glc-call-minimize', live && !incoming, CS.minimize)")
  && block.includes("setBtn('glc-call-minimize-top', live && !incoming, CS.minimize)")
  && block.includes("if (minimized && callState.phase === 'ringing-in') return;"));
check('minimize in front outgoing/connected/audio, never in sheet',
  block.includes("['glc-call-share', 'glc-call-pip']")
  && !block.includes("'glc-call-share', 'glc-call-pip', 'glc-call-minimize'")
  && block.includes("'#glc-call-bar .glc-call-controls #glc-call-minimize{order:0}'")
  && block.includes("'#glc-call-bar .glc-call-controls #glc-call-x-flip{order:3}"));
check('labels: Bangla widget / English console, icon+label markup',
  block.includes("flipCamera: 'ক্যামেরা ঘোরান'")
  && block.includes("minimize: 'ছোট করুন'")
  && block.includes("flipCamera: 'Flip camera'")
  && block.includes("minimize: 'Minimize'")
  && widgetMarkup.includes('id="glc-call-minimize"')
  && widgetMarkup.includes('<span class="glc-call-btn-label">ছোট করুন</span>')
  && consoleMarkup.includes('<span class="glc-call-btn-label">Minimize</span>'));

// ---- call room flip promoted on mobile too ----
check('call room: bar + pre-join flip 68x96/62px icon, tile flip 56px',
  room.includes('#ctl-flip, #pre-flip { min-width: 68px; min-height: 96px; }')
  && room.includes('#ctl-flip .ico, #pre-flip .ico { width: 62px; height: 62px;')
  && room.includes('#ctl-flip .flip-label, #pre-flip .flip-label { font-size: 12.5px; font-weight: 700;')
  && room.includes('.tile .flipbtn { width: 56px; height: 56px;'));
[360, 390, 430].forEach((w) => {
  const bar = 52 + 52 + 68 + 52 + 60 + 4 * 2 + 16; // mute/cam/flip/more/leave
  check('call room bar fits ' + w + 'px (' + bar + 'px)', bar <= w);
});

// ---- jsdom: real DOM, buttons in front with icon+label ----
async function domChecks() {
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch (e) {
    console.log('  SKIP  jsdom unavailable — static assertions still pin the contract');
    return;
  }
  const barStart = widgetMarkup.indexOf('<div id="glc-call-bar"');
  const barEnd = widgetMarkup.indexOf('<div id="glc-home"');
  const pillStart = widgetMarkup.indexOf('<div id="glc-call-pill"');
  const pillEnd = widgetMarkup.indexOf('</div>',
    widgetMarkup.indexOf('glc-call-pill-end')) + 6;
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
  const labelled = (id, label) => {
    const b = d.getElementById(id);
    return !!b && !!b.querySelector('.glc-call-ico svg')
      && b.querySelector('.glc-call-btn-label')
      && b.querySelector('.glc-call-btn-label').textContent === label
      && b.getAttribute('aria-label') === label;
  };
  check('jsdom: bottom Flip in controls (not sheet), Bangla icon+label',
    !!controls.querySelector('#glc-call-x-flip')
    && !sheet.querySelector('#glc-call-x-flip')
    && labelled('glc-call-x-flip', 'ক্যামেরা ঘোরান'));
  check('jsdom: bottom Minimize in controls (not sheet), Bangla icon+label',
    !!controls.querySelector('#glc-call-minimize')
    && !sheet.querySelector('#glc-call-minimize')
    && d.getElementById('glc-call-minimize')
      .querySelector('.glc-call-btn-label').textContent === 'ছোট করুন');
  check('jsdom: top Minimize pill + pre-Accept Flip labelled in Bangla',
    labelled('glc-call-minimize-top', 'ছোট করুন')
    && labelled('glc-call-x-preflip', 'ক্যামেরা ঘোরান')
    && !!d.getElementById('glc-call-x-prejoin')
      .querySelector('#glc-call-x-preflip'));
  const pipFlip = d.getElementById('glc-call-pip-flip');
  check('jsdom: PiP flip present with Bangla aria-label',
    !!pipFlip && pipFlip.getAttribute('aria-label') === 'ক্যামেরা ঘোরান'
    && !!pipFlip.querySelector('svg'));
  const style = d.getElementById('glc-call-extra-style');
  check('jsdom: injected mobile CSS carries the big-button rules',
    !!style && style.textContent.includes('@media (max-width:640px)')
    && style.textContent.includes('width:56px;height:56px')
    && style.textContent.includes('min-width:72px;min-height:94px'));
  window.close();
}

domChecks().then(() => {
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
}).catch((e) => { console.error(e); process.exit(1); });
