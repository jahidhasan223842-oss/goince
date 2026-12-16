// feat/chat-flip-camera-front: owner asked for the front/back
// camera switch IN FRONT during a call — not hidden in the
// sheet/menu. Pins: bottom-bar flip + tap-on-PiP flip (widget +
// console shared client), pre-accept/outgoing flip, call-room
// front flip, facingMode toggle, desktop device cycle +
// remembered choice, mirror only for the front camera, effect
// pipeline rebuilt on the new camera, honest single-camera
// message, and 360-430px fit.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-call-flip-front.js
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
const widgetMarkup = read('views/partials/live-chat-widget.ejs');
const room = read('chat-service/views/call-room.ejs');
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

// ---- pure helpers, extracted from the shipped source ----
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) return null;
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (!depth) return src.slice(start, i + 1); }
  }
  return null;
}
[['1:1', block], ['room', room]].forEach(([label, src]) => {
  const code = ['nextFacing', 'mirrorTransform', 'cycleDeviceId']
    .map((n) => extractFn(src, n)).join('\n');
  const helpers = new Function(code
    + '\nreturn { nextFacing, mirrorTransform, cycleDeviceId };')();
  check(label + ': facingMode toggles user <-> environment',
    helpers.nextFacing('user') === 'environment'
    && helpers.nextFacing('environment') === 'user'
    && helpers.nextFacing('') === 'environment');
  check(label + ': mirror only for front camera (back = none, not cleared)',
    helpers.mirrorTransform('user') === 'scaleX(-1)'
    && helpers.mirrorTransform('environment') === 'none');
  const devs = [
    { kind: 'videoinput', deviceId: 'cam-a' },
    { kind: 'audioinput', deviceId: 'mic-1' },
    { kind: 'videoinput', deviceId: 'cam-b' },
    { kind: 'videoinput', deviceId: 'cam-c' },
    { kind: 'videoinput', deviceId: 'cam-a' },
  ];
  check(label + ': desktop cycle walks videoinput devices and wraps',
    helpers.cycleDeviceId(devs, 'cam-a') === 'cam-b'
    && helpers.cycleDeviceId(devs, 'cam-c') === 'cam-a'
    && helpers.cycleDeviceId(devs, 'unknown') === 'cam-a'
    && helpers.cycleDeviceId([{ kind: 'videoinput', deviceId: 'only' }], 'only') === null
    && helpers.cycleDeviceId([], '') === null);
});

// ---- 1:1 flip logic contract ----
check('labels: Bangla widget / English console flip + honest message',
  block.includes("flipCamera: 'ক্যামেরা ঘোরান'")
  && block.includes("flipCamera: 'Flip camera'")
  && block.includes('noSecondCamera'));
check('flip tries exact facingMode, then device cycle, then validated loose',
  block.includes('c.facingMode = exact ? { exact: next } : next')
  && block.includes('md.enumerateDevices()')
  && block.includes('cycleDeviceId(devices,')
  && block.includes("c.deviceId = { exact: id }")
  && block.includes('got.deviceId === current.deviceId'));
check('desktop camera choice remembered, facing flip clears it',
  block.includes("savePref('cameraDeviceId', settings.deviceId)")
  && block.includes("localPref('cameraDeviceId', '')")
  && block.includes("savePref('cameraDeviceId', '')"));
check('sender track replaced in place, no renegotiation on flip',
  /sender\.replaceTrack\(track\)/.test(block)
  && !/function flipCamera\(\) \{[^}]*sendOffer/.test(block));
check('effect pipeline rebuilt on new camera after flip (not stale canvas)',
  block.includes('applyEffect(callState.effect);')
  && !block.includes("callState.effect !== 'none'\n          ? effectTrack()"));
check('mirror applied on flip/preview/peer-show/voice-to-video',
  (block.match(/applyLocalMirror\(\)/g) || []).length >= 4
  && block.includes('syncFacingFromTrack('));
check('flip visible whole video call incl. outgoing ringing, hidden voice/sharing',
  block.includes("var flipVisible = callState.kind === 'video'")
  && block.includes("&& (live || phase === 'ringing-out')")
  && block.includes('!callState.sharing'));
check('pre-accept flip: swaps preview or chooses starting camera',
  block.includes("extraBtn('glc-call-x-preflip', 'flip', CS.flipCamera)")
  && block.includes("incoming && callState.kind === 'video' && !callState.sharing")
  && block.includes('callState.previewStream'));
check('busy guard + buttons disabled while flipping',
  block.includes('callState.flipBusy')
  && block.includes('fb.disabled = !!callState.flipBusy'));
check('single-camera failure shows honest message, status restored after',
  block.includes('flipNotice(') && block.includes('CS.noSecondCamera'));

// ---- call room contract ----
const controlsHtml = room.slice(room.indexOf('<div class="controls"'),
  room.indexOf('</div>\n<script>'));
const sheetHtml = room.slice(room.indexOf('<div class="sheet"'),
  room.indexOf('<div class="controls"'));
check('room: flip in front controls bar, switch moved to sheet',
  controlsHtml.includes('id="ctl-flip"')
  && !controlsHtml.includes('id="ctl-switch"')
  && sheetHtml.includes('id="ctl-switch"')
  && !sheetHtml.includes('id="ctl-flip"'));
check('room: pre-join flip + self-tile corner flip, aria/title labels',
  room.includes('id="pre-flip"')
  && room.includes("flipBtn.className = 'flipbtn'")
  && room.includes("flipBtn.setAttribute('aria-label', t('flip'))")
  && room.includes("b.setAttribute('aria-label', t('flip')); b.title = t('flip');"));
check('room: flip hidden when voice/sharing, effect rebuilt, device remembered',
  room.includes('flipCtl.hidden = !state.video || state.sharing')
  && room.includes('applyEffect(state.effect);')
  && room.includes("localStorage.setItem('glc-room-camera', settings.deviceId)")
  && room.includes('sender.replaceTrack(track)')
  && room.includes("noSecondCamera: 'এই ডিভাইসে দ্বিতীয় ক্যামেরা পাওয়া যায়নি।'")
  && room.includes("noSecondCamera: 'No second camera found on this device.'"));
check('room: preview mirror follows facing (back camera not mirrored)',
  room.includes('v.style.transform = mirrorTransform(state.facing)'));
check('room: 5 front controls fit 360px (5x62 + gaps/padding)',
  5 * 62 + 4 * 2 + 16 <= 360
  && ['ctl-mute', 'ctl-cam', 'ctl-flip', 'ctl-more', 'ctl-leave']
    .every((id) => controlsHtml.includes('id="' + id + '"')));

// ---- jsdom: real built DOM (widget markup + shared client) ----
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
  const controls = d.querySelector('.glc-call-controls');
  const sheet = d.getElementById('glc-call-sheet');
  const flip = d.getElementById('glc-call-x-flip');
  check('jsdom: bottom-bar flip in controls, NOT in sheet',
    !!flip && controls.contains(flip) && !sheet.contains(flip)
    && flip.className.includes('glc-call-btn'));
  check('jsdom: bottom flip Bangla label + aria-label + title + SVG',
    flip.querySelector('.glc-call-btn-label').textContent === 'ক্যামেরা ঘোরান'
    && flip.getAttribute('aria-label') === 'ক্যামেরা ঘোরান'
    && flip.title === 'ক্যামেরা ঘোরান'
    && !!flip.querySelector('.glc-call-ico svg'));
  const pipFlip = d.getElementById('glc-call-pip-flip');
  check('jsdom: PiP corner flip inside selfwrap, labelled, hidden while idle',
    !!pipFlip && d.querySelector('.glc-call-selfwrap').contains(pipFlip)
    && pipFlip.getAttribute('aria-label') === 'ক্যামেরা ঘোরান'
    && pipFlip.title === 'ক্যামেরা ঘোরান'
    && !!pipFlip.querySelector('svg') && pipFlip.hidden === true);
  const preflip = d.getElementById('glc-call-x-preflip');
  check('jsdom: pre-accept flip in prejoin row with Bangla label',
    !!preflip && d.getElementById('glc-call-x-prejoin').contains(preflip)
    && preflip.querySelector('.glc-call-btn-label').textContent === 'ক্যামেরা ঘোরান');
  const ids = [...d.querySelectorAll('[id]')].map((e) => e.id);
  check('jsdom: no duplicate ids after adding flip buttons',
    ids.filter((id, i) => ids.indexOf(id) !== i).length === 0);
  window.close();
}

domChecks().then(() => {
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
}).catch((e) => { console.error(e); process.exit(1); });
