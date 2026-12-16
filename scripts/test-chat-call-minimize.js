// feat/chat-call-minimize: minimize the call while browsing.
// Pins: clear Minimize top-corner + bottom bar (never buried in
// the More sheet), labelled/tooltip Bangla widget + English
// console, minimized video = draggable floating tile (remote
// video, name + timer, Restore/Mute/End, snap to corner) or
// Document PiP where supported, audio = floating pill, media
// never ends/pauses, tap restores, and the minimized state +
// tile corner survive page navigation via the call session.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-call-minimize.js
'use strict';
const fs = require('fs');
const path = require('path');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const blockOf = (src) => src.slice(
  src.indexOf('// ==== GLC CALL CLIENT START ===='),
  src.indexOf('// ==== GLC CALL CLIENT END ===='));
const block = blockOf(read('public/js/live-chat.js'));
const consoleBlock = blockOf(read('chat-service/views/conversation.ejs'));
check('shared call client identical widget + console', block === consoleBlock);
check('labels: Bangla minimize/hint + English minimize/hint',
  block.includes("minimize: 'ছোট করুন'")
  && block.includes('minimizeHint: \'ছোট করুন — কল চলাকালীন ঘুরে দেখুন\'')
  && block.includes("minimize: 'Minimize'")
  && block.includes("minimizeHint: 'Minimize — browse while the call continues'"));
check('minimize in front: bottom bar kept, only share/pip to sheet',
  block.includes("['glc-call-share', 'glc-call-pip']")
  && !block.includes("'glc-call-share', 'glc-call-pip', 'glc-call-minimize'")
  && block.includes("'#glc-call-bar .glc-call-controls #glc-call-minimize{order:0}'"));
check('top-corner chevron minimize built both surfaces',
  block.includes("extraBtn('glc-call-minimize-top', 'chevron'")
  && block.includes('.glc-call-min-top{position:absolute;top:')
  && block.includes("setBtn('glc-call-minimize-top', live && !incoming, CS.minimize)"));
check('widget panel closes on minimize, reopens on restore',
  read('public/js/live-chat.js').includes('onMinimize: function () { setOpen(false); }')
  && read('public/js/live-chat.js').includes('onRestore: function () { setOpen(true); showThread(); }'));
check('session persists minimized + tile corner; resume keeps them',
  block.includes('minimized: !!callState.minimized,\n      tileCorner:')
  && block.includes('callState.minimized = !!session.minimized;')
  && block.includes('callState.minimized = !!outSession.minimized;'));
check('console cross-page pill shows Minimized state',
  read('chat-service/views/partials/alerts-script.ejs')
    .includes("' · Minimized'"));

// ---- pure helpers ----
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (!depth) return src.slice(start, i + 1); }
  }
  return null;
}
const helpers = new Function(
  ['snapTileCorner', 'tileCornerPos'].map((n) => extractFn(block, n)).join('\n')
  + '\nreturn { snapTileCorner, tileCornerPos };')();
check('snap: nearest corner for tile centre',
  helpers.snapTileCorner(50, 50, 400, 800) === 'tl'
  && helpers.snapTileCorner(350, 50, 400, 800) === 'tr'
  && helpers.snapTileCorner(50, 750, 400, 800) === 'bl'
  && helpers.snapTileCorner(350, 750, 400, 800) === 'br');
check('corner pos: inside viewport, clear of bottom pill area',
  (() => {
    const br = helpers.tileCornerPos('br', 168, 210, 400, 800);
    const tl = helpers.tileCornerPos('tl', 168, 210, 400, 800);
    return br.x === 220 && br.y === 800 - 210 - 96
      && tl.x === 12 && tl.y === 68;
  })());

// ---- jsdom driven call ----
async function makePage(opts) {
  const { JSDOM } = require('jsdom');
  const widgetMarkup = read('views/partials/live-chat-widget.ejs');
  const barStart = widgetMarkup.indexOf('<div id="glc-call-bar"');
  const barEnd = widgetMarkup.indexOf('<div id="glc-home"');
  const pillStart = widgetMarkup.indexOf('<div id="glc-call-pill"');
  const pillEnd = widgetMarkup.indexOf('</div>',
    widgetMarkup.indexOf('glc-call-pill-end')) + 6;
  const html = '<!DOCTYPE html><body>'
    + '<button id="glc-call-voice"></button><button id="glc-call-video"></button>'
    + widgetMarkup.slice(barStart, barEnd)
    + widgetMarkup.slice(pillStart, pillEnd) + '</body>';
  const dom = new JSDOM(html, { url: 'https://goince.com/product/1', runScripts: 'dangerously' });
  const { window } = dom;
  const state = {
    accepted: false, signals: [], hooks: [], pcs: [], streams: [],
    call: null,
  };
  window.open = () => null; // no popup: inline call
  window.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  const mkTrack = (kind) => ({
    kind, enabled: true, stopped: false,
    stop() { this.stopped = true; },
    getSettings: () => ({ facingMode: 'user' }),
  });
  const mkStream = (kinds) => {
    const tracks = kinds.map(mkTrack);
    const stream = {
      tracks,
      getTracks: () => tracks,
      getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
      getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
      addTrack: (t) => tracks.push(t),
    };
    state.streams.push(stream);
    return stream;
  };
  Object.defineProperty(window.navigator, 'mediaDevices', {
    value: {
      getUserMedia: (c) => Promise.resolve(
        mkStream(c && c.video ? ['audio', 'video'] : ['audio'])),
      enumerateDevices: () => Promise.resolve([]),
    },
  });
  window.RTCPeerConnection = class {
    constructor() {
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      this.signalingState = 'stable';
      this.localDescription = { type: 'offer', sdp: 'x' };
      state.pcs.push(this);
    }
    addTrack() {}
    getSenders() { return []; }
    createOffer() { return Promise.resolve({ type: 'offer', sdp: 'x' }); }
    createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'x' }); }
    setLocalDescription() { return Promise.resolve(); }
    setRemoteDescription() { return Promise.resolve(); }
    addIceCandidate() { return Promise.resolve(); }
    close() { this.connectionState = 'closed'; }
  };
  window.RTCSessionDescription = class { constructor(d) { Object.assign(this, d); } };
  window.RTCIceCandidate = class { constructor(d) { Object.assign(this, d); } };
  const pub = () => (state.call ? { ...state.call } : null);
  window.fetch = (url, fetchOpts) => {
    const body = fetchOpts && fetchOpts.body ? JSON.parse(fetchOpts.body) : {};
    let data = { ok: true };
    if (url.endsWith('/start')) {
      state.call = {
        id: 7, kind: body.kind, status: 'ringing', startedBy: 'customer',
        startedByName: 'Karim', startedAt: new Date().toISOString(),
      };
      data = { ok: true, call: pub() };
    } else if (url.includes('/poll')) {
      if (state.accepted && state.call) state.call.status = 'accepted';
      data = {
        ok: true, call: pub(), lastCall: pub(),
        signals: state.accepted && !state.acceptSent
          ? [{ id: 1, type: 'accept', payload: null }] : [],
        callsEnabled: true, screenShareEnabled: true,
      };
      if (state.accepted) state.acceptSent = true;
    } else if (url.endsWith('/signal')) {
      state.signals.push(body.type);
      if (body.type === 'end') state.call = null;
      data = { ok: true, call: pub() };
    } else if (url.endsWith('/ice-servers')) {
      data = { ok: false };
    }
    return Promise.resolve({ status: 200, json: () => Promise.resolve(data) });
  };
  window.callCfg = {
    base: '/api/conversations/x/call', csrf: '', self: 'customer',
    lang: opts.lang || 'bn', credentials: 'omit',
    peerName: 'Goince', peerAvatar: '',
    onMessage: () => {}, onAddParticipant: () => {},
    onMinimize: () => state.hooks.push('min'),
    onRestore: () => state.hooks.push('restore'),
  };
  if (opts.session) {
    window.localStorage.setItem('glc-call-session', JSON.stringify(opts.session));
    state.call = {
      id: opts.session.callId, kind: opts.session.kind, status: 'accepted',
      startedBy: 'customer', startedByName: 'Karim',
      startedAt: new Date(Date.now() - 60000).toISOString(),
      answeredAt: new Date(Date.now() - 50000).toISOString(),
    };
    state.accepted = true; state.acceptSent = true;
  }
  if (opts.docPip) {
    const pipDom = new JSDOM('<!DOCTYPE html><body></body>',
      { url: 'https://goince.com/', runScripts: 'dangerously' });
    state.pipWindow = pipDom.window;
    state.pipWindow.addEventListener = () => {};
    window.documentPictureInPicture = {
      requestWindow: () => Promise.resolve(state.pipWindow),
    };
  }
  const script = window.document.createElement('script');
  script.textContent = 'var callCfg = window.callCfg;\n' + block;
  window.document.body.appendChild(script);
  await sleep(60);
  if (!window.document.getElementById('glc-call-extra')) {
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    await sleep(60);
  }
  return { window, d: window.document, state, mkStream };
}
async function connectVideo(page) {
  page.state.accepted = true;
  await sleep(1150); // poll picks up accept
  const pc = page.state.pcs[page.state.pcs.length - 1];
  const remote = page.mkStream(['audio', 'video']);
  if (pc.ontrack) pc.ontrack({ streams: [remote], track: remote.tracks[1] });
  pc.connectionState = 'connected';
  pc.iceConnectionState = 'connected';
  if (pc.onconnectionstatechange) pc.onconnectionstatechange();
  await sleep(30);
  return remote;
}
const label = (d, id) => {
  const el = d.getElementById(id);
  const span = el && el.querySelector('.glc-call-btn-label');
  return span ? span.textContent.trim() : (el ? el.textContent.trim() : '');
};

async function domChecks() {
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch (e) {
    console.log('  SKIP  jsdom unavailable — static checks still pin the contract');
    return;
  }
  // --- video call: outgoing minimize -> pill, connected -> tile ---
  const page = await makePage({});
  const { d, state, window } = page;
  d.getElementById('glc-call-video').click();
  await sleep(80);
  check('outgoing: bottom + top minimize visible, Bangla label + hint',
    d.getElementById('glc-call-minimize').hidden === false
    && d.getElementById('glc-call-minimize-top').hidden === false
    && label(d, 'glc-call-minimize') === 'ছোট করুন'
    && label(d, 'glc-call-minimize-top') === 'ছোট করুন'
    && d.getElementById('glc-call-minimize').title.includes('কল চলাকালীন')
    && d.querySelector('.glc-call-controls #glc-call-minimize') !== null
    && !d.querySelector('#glc-call-sheet #glc-call-minimize'));
  d.getElementById('glc-call-minimize-top').click();
  await sleep(30);
  check('outgoing minimized: sheet hidden, pill shows, panel-close hook, media alive',
    d.getElementById('glc-call-bar').hidden === true
    && d.getElementById('glc-call-pill').hidden === false
    && state.hooks.includes('min')
    && state.streams[0].tracks.every((t) => !t.stopped && t.enabled));
  d.getElementById('glc-call-pill-main').click();
  await sleep(30);
  check('pill tap restores full call sheet',
    d.getElementById('glc-call-bar').hidden === false
    && d.getElementById('glc-call-pill').hidden === true
    && state.hooks.includes('restore'));
  const remote = await connectVideo(page);
  check('connected: minimize buttons still visible',
    d.getElementById('glc-call-minimize').hidden === false
    && d.getElementById('glc-call-minimize-top').hidden === false);
  d.getElementById('glc-call-minimize').click();
  await sleep(60);
  const tile = d.getElementById('glc-call-tile');
  check('video minimized: floating tile (not pill), remote video + name/timer',
    !!tile && tile.hidden === false
    && d.getElementById('glc-call-pill').hidden === true
    && d.getElementById('glc-call-bar').hidden === true
    && d.getElementById('glc-call-tile-video').srcObject === remote
    && /Goince · \d+:\d\d/.test(d.getElementById('glc-call-tile-text').textContent)
    && tile.parentNode === d.body);
  check('tile controls labelled Bangla: restore/mute/end distinct',
    label(d, 'glc-call-tile-restore') === 'কলে ফিরুন'
    && label(d, 'glc-call-tile-mute') === 'মিউট'
    && label(d, 'glc-call-tile-end') === 'শেষ করুন'
    && d.getElementById('glc-call-tile-end').className.includes('glc-call-tile-end'));
  check('minimize does not end/pause media; session saved minimized',
    state.streams[0].tracks.every((t) => !t.stopped && t.enabled)
    && !state.signals.includes('end')
    && JSON.parse(window.localStorage.getItem('glc-call-session')).minimized === true);
  d.getElementById('glc-call-tile-mute').click();
  await sleep(20);
  check('tile mute toggles mic + label',
    state.streams[0].getAudioTracks()[0].enabled === false
    && label(d, 'glc-call-tile-mute') === 'আনমিউট');
  d.getElementById('glc-call-tile-mute').click();
  // drag tile to top-left, release -> snap tl + remembered
  const ev = (type, x, y, target) => {
    const e = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
    (target || tile).dispatchEvent(e);
  };
  ev('pointerdown', 800, 600, d.getElementById('glc-call-tile-video'));
  ev('pointermove', 60, 80, tile);
  ev('pointerup', 60, 80, tile);
  await sleep(20);
  check('tile drags and snaps to nearest corner (remembered)',
    tile.getAttribute('data-corner') === 'tl'
    && JSON.parse(window.localStorage.getItem('glc-call-session')).tileCorner === 'tl',
    'corner=' + tile.getAttribute('data-corner'));
  // tap video (no drag) restores
  ev('pointerdown', 100, 100, d.getElementById('glc-call-tile-video'));
  ev('pointerup', 100, 100, d.getElementById('glc-call-tile-video'));
  await sleep(20);
  check('tap tile video restores full call, tile hidden',
    d.getElementById('glc-call-bar').hidden === false
    && tile.hidden === true);
  // minimize again, end from tile
  d.getElementById('glc-call-minimize').click();
  await sleep(40);
  d.getElementById('glc-call-tile-end').click();
  await sleep(60);
  check('tile End ends call; tile + pill gone',
    state.signals.includes('end')
    && d.getElementById('glc-call-tile').hidden === true
    && d.getElementById('glc-call-pill').hidden === true);
  window.close();

  // --- audio call: pill, English console labels ---
  const audio = await makePage({ lang: 'en' });
  audio.d.getElementById('glc-call-voice').click();
  await sleep(80);
  audio.state.accepted = true;
  await sleep(1150);
  const apc = audio.state.pcs[audio.state.pcs.length - 1];
  apc.connectionState = 'connected';
  if (apc.onconnectionstatechange) apc.onconnectionstatechange();
  await sleep(30);
  check('console English: Minimize label + hint',
    label(audio.d, 'glc-call-minimize') === 'Minimize'
    && audio.d.getElementById('glc-call-minimize').title
      .includes('browse while the call continues'));
  audio.d.getElementById('glc-call-minimize-top').click();
  await sleep(40);
  check('audio minimized: pill (no tile) with name/timer + mute/end',
    audio.d.getElementById('glc-call-pill').hidden === false
    && (!audio.d.getElementById('glc-call-tile')
      || audio.d.getElementById('glc-call-tile').hidden === true)
    && /Goince · \d+:\d\d/.test(audio.d.getElementById('glc-call-pill-text').textContent)
    && label(audio.d, 'glc-call-pill-end') === 'End');
  audio.d.getElementById('glc-call-pill-mute').click();
  await sleep(20);
  check('pill mute works while browsing',
    audio.state.streams[0].getAudioTracks()[0].enabled === false);
  audio.d.getElementById('glc-call-pill-end').click();
  await sleep(40);
  check('pill End ends audio call',
    audio.state.signals.includes('end')
    && audio.d.getElementById('glc-call-pill').hidden === true);
  audio.window.close();

  // --- Document PiP preferred where supported ---
  const pip = await makePage({ docPip: true });
  pip.d.getElementById('glc-call-video').click();
  await sleep(80);
  await connectVideo(pip);
  pip.d.getElementById('glc-call-minimize').click();
  await sleep(80);
  check('minimize uses Document PiP where supported (tile stands down)',
    pip.state.pipWindow.document.body.querySelector('video') !== null
    && pip.d.getElementById('glc-call-bar').hidden === true
    && (!pip.d.getElementById('glc-call-tile')
      || pip.d.getElementById('glc-call-tile').hidden === true)
    && pip.d.getElementById('glc-call-pill').hidden === true);
  const returnBtn = [...pip.state.pipWindow.document.querySelectorAll('button')]
    .find((b) => b.textContent === 'কলে ফিরুন');
  check('Document PiP has Return/Mute/End controls', !!returnBtn
    && pip.state.pipWindow.document.querySelectorAll('button').length === 3);
  if (returnBtn) returnBtn.click();
  await sleep(40);
  check('Document PiP Return restores full call',
    pip.d.getElementById('glc-call-bar').hidden === false);
  pip.window.close();

  // --- navigation: minimized session restores tile, resumes call ---
  const nav = await makePage({
    session: {
      callId: 9, kind: 'video', peerName: 'Goince', base: '/api/conversations/x/call',
      mode: 'inline', hostId: 'other-host', muted: false, camOff: false,
      speakerOn: true, answeredAt: Date.now() - 50000,
      phase: 'connected', minimized: true, tileCorner: 'tl',
      hostGoneAt: Date.now() - 2000, ts: Date.now() - 2000,
    },
  });
  await sleep(1300); // first poll adopts + resumes
  check('navigation: minimized video call restores tile (not sheet), resumes',
    nav.d.getElementById('glc-call-bar').hidden === true
    && nav.d.getElementById('glc-call-tile')
    && nav.d.getElementById('glc-call-tile').hidden === false
    && nav.d.getElementById('glc-call-tile').getAttribute('data-corner') === 'tl'
    && nav.state.signals.includes('resume'),
    'signals=' + nav.state.signals.join(','));
  nav.d.getElementById('glc-call-tile-restore').click();
  await sleep(30);
  check('navigation: tile Restore brings back full call',
    nav.d.getElementById('glc-call-bar').hidden === false
    && nav.d.getElementById('glc-call-tile').hidden === true);
  nav.window.close();
}

domChecks().then(() => {
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
}).catch((e) => { console.error(e); process.exit(1); });
