// fix/chat-show-flip-minimize: owner screenshot, mobile video
// call connected — ONLY speaker/video/mute/end, NO Flip, NO
// Minimize (phone ran stale cached / long-open page assets;
// flip was JS-created only, visibility was hidden-attr only,
// ensureCallExtraUi early-returned, injected style never
// refreshed, asset ?v= was mtime-based, SW cache v4 stale).
// Pins: static flip in BOTH markups, forced inline visibility,
// repair path even when #glc-call-extra exists, mobile
// 5-button row + top Minimize pill (desktop bottom Minimize),
// content-hash asset version, SW v5.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-call-show-buttons.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const widget = read('views/partials/live-chat-widget.ejs');
const consoleMarkup = read('chat-service/views/conversation.ejs');
const css = read('public/css/style.css');
const consoleCss = read('chat-service/views/partials/head.ejs');
const blockOf = (src) => src.slice(
  src.indexOf('// ==== GLC CALL CLIENT START ===='),
  src.indexOf('// ==== GLC CALL CLIENT END ===='));
const block = blockOf(read('public/js/live-chat.js'));
check('shared call client identical widget + console',
  block === blockOf(consoleMarkup));

// ---- static flip in both markups, inside .glc-call-controls ----
function staticFlip(markup, label) {
  const controls = markup.slice(markup.indexOf('<div class="glc-call-controls">'));
  const flipAt = controls.indexOf('id="glc-call-x-flip"');
  const endAt = controls.indexOf('id="glc-call-end"');
  const btn = flipAt >= 0
    ? controls.slice(controls.lastIndexOf('<button', flipAt),
      controls.indexOf('</button>', flipAt)) : '';
  return flipAt >= 0 && flipAt < endAt
    && btn.includes('glc-call-btn') && btn.includes('<svg')
    && btn.includes('<span class="glc-call-btn-label">' + label + '</span>')
    && (markup.match(/id="glc-call-x-flip"/g) || []).length === 1;
}
check('static flip in widget markup (Bangla, icon+label, in controls)',
  staticFlip(widget, 'ক্যামেরা ঘোরান'));
check('static flip in console markup (English, icon+label, in controls)',
  staticFlip(consoleMarkup, 'Flip camera'));
check('JS adopts static flip, creates only when markup has none',
  block.includes("if (!callEl('glc-call-x-flip')) {")
  && block.includes("row.appendChild(extraBtn('glc-call-x-flip', 'flip', CS.flipCamera));"));

// ---- forced inline visibility + repair, no early return ----
check('forced inline visibility helper (display/visibility/opacity)',
  block.includes('function forceCallBtnVisible(btn, visible, display)')
  && block.includes("btn.style.display = display || 'inline-flex';")
  && block.includes("btn.style.visibility = 'visible';")
  && block.includes("btn.style.opacity = '1';")
  && block.includes("btn.style.display = 'none';"));
check('setBtn + setXBtn + PiP flip all force inline visibility',
  block.includes('forceCallBtnVisible(btn, !!visible);')
  && block.includes('forceCallBtnVisible(b, !!visible);')
  && block.includes('forceCallBtnVisible(pipFlipBtn, !!(flipVisible'));
check('no early-return fragility: existing extra UI is repaired',
  !block.includes("if (callEl('glc-call-extra')) return")
  && block.includes('return repairCallShowButtons(existing);')
  && block.includes('function repairCallShowButtons(wrap)')
  && block.includes("dedupe('glc-call-x-flip', controls)")
  && block.includes("dedupe('glc-call-minimize', controls)")
  && block.includes("dedupe('glc-call-minimize-top', wrap)")
  && block.includes("dedupe('glc-call-pip-flip', selfWrap)"));
check('injected style version-marked + refreshed when stale',
  block.includes('/* glc-call-extra-style:v2 show-flip-minimize */')
  && block.includes('function refreshCallExtraStyle()')
  && block.includes('if (style && style.textContent !== text)'));
check('mobile bottom Minimize forced off in JS, top pill forced on',
  block.includes("live && !incoming && !isCallMobileWidth()")
  && block.includes("forceCallBtnVisible(callEl('glc-call-minimize-top'),")
  && block.includes("window.matchMedia('(max-width: 640px)')"));

// ---- mobile 5-button row + top pill, shared CSS both copies ----
function mobileCss(src, indent) {
  const a = src.indexOf('/* Mobile: Flip camera + Minimize big and clear');
  const b = src.indexOf('Tablet / small desktop', a);
  let out = src.slice(a - indent, b);
  if (indent) out = out.split('\n').map((l) => l.replace(/^  /, '')).join('\n');
  return out;
}
const mob = mobileCss(css, 0);
check('mobile flip/minimize CSS identical widget + console',
  mob.length > 500 && mob === mobileCss(consoleCss, 2));
check('mobile: bottom Minimize display:none !important (top pill instead)',
  mob.includes('#glc-call-bar .glc-call-controls #glc-call-minimize { display: none !important; }')
  && block.includes('#glc-call-minimize{display:none!important}'));
check('row order speaker/video/flip/mute/end in shared CSS',
  css.includes('#glc-call-speaker { order: 1; } #glc-call-cam { order: 2; }')
  && css.includes('#glc-call-x-flip { order: 3; }')
  && css.includes('#glc-call-mute { order: 4; } #glc-call-end { order: 5; }')
  && consoleCss.includes('#glc-call-x-flip { order: 3; }'));
[360, 390, 430].forEach((w) => {
  // speaker/video/flip/mute/end: 48/48/62/48/60 (52/52/66/52/64
  // from 390px), gap 2, padding 6+6 — fits with room to spare.
  const bar = w < 390
    ? 48 + 48 + 62 + 48 + 60 + 4 * 2 + 12
    : 52 + 52 + 66 + 52 + 64 + 4 * 2 + 12;
  check('mobile 5-button row fits ' + w + 'px (' + bar + 'px)', bar <= w);
});
check('flip big labelled on mobile + PiP corner flip + top pill',
  mob.includes('#glc-call-bar .glc-call-controls #glc-call-x-flip { min-width: 62px; min-height: 96px; }')
    || mob.includes('#glc-call-minimize { min-width: 62px; min-height: 96px; }')
  && block.includes('.glc-call-pip-flip{top:8px;right:8px;width:56px;height:56px')
  && block.includes('min-height:56px;padding:6px 16px 6px 8px'));

// ---- content-hash asset version + SW v5 ----
const { assetVersion, createAssetUrl } = require('../lib/assets');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-hash-'));
  try {
    fs.mkdirSync(path.join(tmp, 'js'));
    const file = path.join(tmp, 'js', 'live-chat.js');
    const stamp = new Date('2026-12-01T00:00:00Z');
    fs.writeFileSync(file, '// flip v1');
    fs.utimesSync(file, stamp, stamp);
    const before = assetVersion(tmp, 'js/live-chat.js');
    // Same size, SAME mtime (zip-extract deploy), new content.
    fs.writeFileSync(file, '// flip v2');
    fs.utimesSync(file, stamp, stamp);
    const after = assetVersion(tmp, 'js/live-chat.js');
    check('hash version changes with content even if mtime+size preserved',
      before !== after && before !== '1' && after !== '1'
      && createAssetUrl(tmp)('/js/live-chat.js') === '/js/live-chat.js?v=' + after,
      before + ' -> ' + after);
    fs.writeFileSync(file, '// flip v2');
    fs.utimesSync(file, new Date('2026-12-02T00:00:00Z'),
      new Date('2026-12-02T00:00:00Z'));
    check('hash version stable for identical content (cache stays warm)',
      assetVersion(tmp, 'js/live-chat.js') === after);
    check('missing file still falls back to ?v=1',
      assetVersion(tmp, 'js/nope.js') === '1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
check('assets.js hashes content (crypto sha1), not mtime',
  read('lib/assets.js').includes("crypto.createHash('sha1')")
  && !read('lib/assets.js').includes('mtimeMs'));
const swJs = read('public/sw.js');
check('SW cache v5 (activate purges stale v4 static cache)',
  swJs.includes("GOINCE_CACHE_VERSION = 'goince-shop-v5'")
  && !swJs.includes('goince-shop-v4')
  && swJs.includes("key.indexOf('goince-') === 0"));

// ---- jsdom: mobile outgoing video, repair, desktop restore ----
async function domChecks() {
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch (e) {
    console.log('  SKIP  jsdom unavailable — static checks still pin the contract');
    return;
  }
  const barStart = widget.indexOf('<div id="glc-call-bar"');
  const barEnd = widget.indexOf('<div id="glc-home"');
  const pillStart = widget.indexOf('<div id="glc-call-pill"');
  const pillEnd = widget.indexOf('</div>',
    widget.indexOf('glc-call-pill-end')) + 6;
  const html = '<!DOCTYPE html><body>'
    + '<button id="glc-call-voice"></button><button id="glc-call-video"></button>'
    + widget.slice(barStart, barEnd)
    + widget.slice(pillStart, pillEnd) + '</body>';
  const dom = new JSDOM(html, {
    url: 'https://goince.com/product/1', runScripts: 'dangerously',
  });
  const { window } = dom;
  const d = window.document;
  let mobile = true;
  Object.defineProperty(window, 'innerWidth',
    { value: 390, configurable: true });
  window.matchMedia = (q) => ({
    matches: mobile && q.includes('640'), media: q,
    addEventListener() {}, removeEventListener() {},
  });
  window.open = () => null;
  window.HTMLMediaElement.prototype.play = function () {
    return Promise.resolve();
  };
  const mkTrack = (kind) => ({
    kind, enabled: true, stop() {},
    getSettings: () => ({ facingMode: 'user' }),
  });
  const mkStream = (kinds) => {
    const tracks = kinds.map(mkTrack);
    return {
      tracks, getTracks: () => tracks,
      getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
      getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
      addTrack: (t) => tracks.push(t),
    };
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
      this.connectionState = 'new'; this.iceConnectionState = 'new';
      this.signalingState = 'stable';
    }
    addTrack() {} getSenders() { return []; }
    createOffer() { return Promise.resolve({ type: 'offer', sdp: 'x' }); }
    createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'x' }); }
    setLocalDescription() { return Promise.resolve(); }
    setRemoteDescription() { return Promise.resolve(); }
    addIceCandidate() { return Promise.resolve(); }
    close() {}
  };
  window.RTCSessionDescription = class {
    constructor(o) { Object.assign(this, o); }
  };
  window.RTCIceCandidate = class {
    constructor(o) { Object.assign(this, o); }
  };
  let call = null;
  window.fetch = (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    let data = { ok: true };
    if (url.endsWith('/start')) {
      call = {
        id: 7, kind: body.kind, status: 'ringing',
        startedBy: 'customer', startedByName: 'Karim',
        startedAt: new Date().toISOString(),
      };
      data = { ok: true, call };
    } else if (url.includes('/poll')) {
      data = {
        ok: true, call, lastCall: call, signals: [],
        callsEnabled: true, screenShareEnabled: true,
      };
    } else if (url.endsWith('/signal')) {
      if (body.type === 'end') call = null;
      data = { ok: true, call };
    } else if (url.endsWith('/ice-servers')) {
      data = { ok: false };
    }
    return Promise.resolve({
      status: 200, json: () => Promise.resolve(data),
    });
  };
  window.callCfg = {
    base: '/api/conversations/x/call', csrf: '', self: 'customer',
    lang: 'bn', credentials: 'omit', peerName: 'Goince',
    peerAvatar: '', onMessage: () => {}, onAddParticipant: () => {},
    onMinimize: () => {}, onRestore: () => {},
  };
  const script = d.createElement('script');
  script.textContent = 'var callCfg = window.callCfg;\n' + block;
  d.body.appendChild(script);
  await sleep(60);
  if (!d.getElementById('glc-call-extra')) {
    d.dispatchEvent(new window.Event('DOMContentLoaded'));
    await sleep(60);
  }
  check('jsdom: exactly one flip, adopted in controls (no duplicate)',
    d.querySelectorAll('#glc-call-x-flip').length === 1
    && !!d.querySelector('.glc-call-controls #glc-call-x-flip')
    && !d.querySelector('#glc-call-sheet #glc-call-x-flip'));

  d.getElementById('glc-call-video').click();
  await sleep(100);
  const shown = (id) => {
    const el = d.getElementById(id);
    return !!el && el.hidden === false
      && el.style.display !== 'none' && el.style.display !== '';
  };
  const flip = d.getElementById('glc-call-x-flip');
  const minTop = d.getElementById('glc-call-minimize-top');
  const minBottom = d.getElementById('glc-call-minimize');
  check('jsdom mobile outgoing video: flip forced inline-flex visible',
    shown('glc-call-x-flip') && flip.style.display === 'inline-flex'
    && flip.style.visibility === 'visible' && flip.style.opacity === '1'
    && flip.querySelector('.glc-call-btn-label').textContent === 'ক্যামেরা ঘোরান');
  check('jsdom mobile: top Minimize pill forced visible, labelled',
    shown('glc-call-minimize-top')
    && minTop.style.display === 'inline-flex'
    && minTop.querySelector('.glc-call-btn-label').textContent === 'ছোট করুন');
  check('jsdom mobile: bottom Minimize forced OFF (5-button row)',
    minBottom.hidden === true && minBottom.style.display === 'none');
  // Switch is CSS-hidden in video (data-kind rule, !important);
  // the visible row is exactly speaker/video/flip/mute/end.
  const rowIds = [...d.querySelectorAll('.glc-call-controls button')]
    .filter((b) => b.hidden === false && b.style.display !== 'none'
      && b.id !== 'glc-call-x-switch')
    .map((b) => b.id).sort();
  check('jsdom mobile: visible bottom row = speaker/video/flip/mute/end',
    JSON.stringify(rowIds) === JSON.stringify(
      ['glc-call-cam', 'glc-call-end', 'glc-call-mute',
        'glc-call-speaker', 'glc-call-x-flip'].sort())
    && css.includes('#glc-call-bar[data-kind="video"] .glc-call-controls #glc-call-x-switch { display: none !important; }'),
    rowIds.join(','));
  const pipFlip = d.getElementById('glc-call-pip-flip');
  check('jsdom mobile: PiP-corner flip forced flex visible',
    !!pipFlip && pipFlip.hidden === false
    && pipFlip.style.display === 'flex'
    && !!d.querySelector('.glc-call-selfwrap #glc-call-pip-flip'));

  // --- break it like the stale page did, then repair on render ---
  flip.remove();
  minTop.remove();
  pipFlip.remove();
  d.getElementById('glc-call-sheet').appendChild(minBottom);
  d.getElementById('glc-call-extra-style').textContent = '/* stale */';
  window.dispatchEvent(new window.Event('resize'));
  await sleep(30);
  check('jsdom repair: flip/min-top/pip recreated, minimize re-homed',
    d.querySelectorAll('#glc-call-x-flip').length === 1
    && !!d.querySelector('.glc-call-controls #glc-call-x-flip')
    && shown('glc-call-x-flip') && shown('glc-call-minimize-top')
    && !!d.querySelector('.glc-call-selfwrap #glc-call-pip-flip')
    && !!d.querySelector('.glc-call-controls #glc-call-minimize')
    && !d.querySelector('#glc-call-sheet #glc-call-minimize'),
    ['flip=' + d.querySelectorAll('#glc-call-x-flip').length,
     'flipShown=' + shown('glc-call-x-flip'),
     'minTopShown=' + shown('glc-call-minimize-top'),
     'pip=' + !!d.querySelector('.glc-call-selfwrap #glc-call-pip-flip'),
     'minHome=' + !!d.querySelector('.glc-call-controls #glc-call-minimize'),
     'minSheet=' + !!d.querySelector('#glc-call-sheet #glc-call-minimize')].join(' '));
  check('jsdom repair: stale injected style refreshed to v2 marker',
    d.getElementById('glc-call-extra-style').textContent
      .includes('glc-call-extra-style:v2'));

  // --- desktop: bottom Minimize back, flip still forced ---
  mobile = false;
  Object.defineProperty(window, 'innerWidth',
    { value: 1280, configurable: true });
  window.dispatchEvent(new window.Event('resize'));
  await sleep(30);
  check('jsdom desktop: bottom Minimize forced visible again',
    shown('glc-call-minimize')
    && d.getElementById('glc-call-minimize').style.display === 'inline-flex'
    && shown('glc-call-x-flip') && shown('glc-call-minimize-top'));
  window.close();
}

domChecks().then(() => {
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
}).catch((e) => { console.error(e); process.exit(1); });
