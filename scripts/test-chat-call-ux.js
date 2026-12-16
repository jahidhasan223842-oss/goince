// feat/chat-call-ux: clear call UX states/labels simulation
// (mock RTC + in-memory signaling hub mirroring the server's
// state rules incl. cancelled) plus static markup/CSS checks.
// The bar must show exactly one clear state at a time —
// outgoing / incoming / connecting / connected / weak / failed /
// ended — with avatar+name, labelled controls, a timer, a
// minimize pill, and NO call UI at all when idle.
//
// Run:  node scripts/test-chat-call-ux.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function extractBlock(src) {
  const a = src.indexOf('// ==== GLC CALL CLIENT START ====');
  const b = src.indexOf('// ==== GLC CALL CLIENT END ====');
  return a < 0 || b < 0 ? null : src.slice(a, b);
}
const widgetBlock = extractBlock(read('public/js/live-chat.js'));
const consoleBlock = extractBlock(read('chat-service/views/conversation.ejs'));
check('call client block identical in widget + console',
  !!widgetBlock && widgetBlock === consoleBlock);

// ---------- static markup / CSS / server checks ----------
const widgetMarkup = read('views/partials/live-chat-widget.ejs');
const consoleMarkup = read('chat-service/views/conversation.ejs');
const widgetCss = read('public/css/style.css');
const consoleCss = read('chat-service/views/partials/head.ejs');
const server = read('chat-service/server.js');
const CALL_IDS = ['glc-call-bar', 'glc-call-name', 'glc-call-status',
  'glc-call-timer', 'glc-call-avatar-img', 'glc-call-avatar-initial',
  'glc-call-remote', 'glc-call-local', 'glc-call-remote-label',
  'glc-call-self-label', 'glc-call-accept', 'glc-call-reject',
  'glc-call-mute', 'glc-call-cam', 'glc-call-share',
  'glc-call-speaker', 'glc-call-retry', 'glc-call-minimize',
  'glc-call-end', 'glc-call-pill', 'glc-call-pill-text',
  'glc-call-pill-main', 'glc-call-pill-mute', 'glc-call-pill-end',
  'glc-call-pip', 'glc-call-hint'];
check('both sides carry the full call-screen markup',
  CALL_IDS.every((id) => widgetMarkup.includes('id="' + id + '"')
    && consoleMarkup.includes('id="' + id + '"')));
check('no call UI visible when idle (hidden + display:none both sides)',
  widgetMarkup.includes('id="glc-call-bar" class="glc-call-bar" hidden style="display:none;"')
  && consoleMarkup.includes('id="glc-call-bar" hidden style="display:none;"')
  && (widgetMarkup.match(/id="glc-call-pill"[^>]*hidden style="display:none;"/) || []).length === 1
  && (consoleMarkup.match(/id="glc-call-pill"[^>]*hidden style="display:none;"/) || []).length === 1
  && widgetCss.includes('#glc-call-bar[hidden] { display: none !important; }')
  && consoleCss.includes('#glc-call-bar[hidden] { display: none !important; }'));
check('controls are icon + label, never icon-only',
  (widgetMarkup.match(/glc-call-btn-label/g) || []).length >= 9
  && (consoleMarkup.match(/glc-call-btn-label/g) || []).length >= 9
  && widgetMarkup.includes('<span>কল</span>')
  && widgetMarkup.includes('glc-call-ico')
  && consoleMarkup.includes('<span class="chat-btn-label">Call</span>'));
check('Bangla widget call labels + English console labels in strings',
  ['কল করা হচ্ছে…', 'কল বাতিল করুন', 'গ্রহণ করুন', 'স্পিকার বন্ধ করুন',
    'ছোট করুন', 'কলে ফিরুন', 'সংযোগ হচ্ছে…', 'আবার চেষ্টা']
    .every((s) => widgetBlock.includes(s))
  && ['Calling…', "'Cancel'", 'Speaker off', 'Minimize',
    'Back to call', 'Connecting…', 'Incoming {kind} call from {name}']
    .every((s) => widgetBlock.includes(s)));
check('every UI phase has stylesheet treatment both sides',
  ['outgoing', 'incoming', 'connecting', 'connected', 'weak',
    'failed', 'ended'].every((phase) =>
    widgetCss.includes('[data-phase="' + phase + '"]')
    && consoleCss.includes('[data-phase="' + phase + '"]')));
check('big green Accept, red Reject/End, ring + reduced motion',
  widgetCss.includes('.glc-call-accept') && widgetCss.includes('#16a34a')
  && consoleCss.includes('.glc-call-accept') && consoleCss.includes('#16a34a')
  && widgetCss.includes('glcCallRing') && consoleCss.includes('glcCallRing')
  && widgetCss.includes('prefers-reduced-motion')
  && consoleCss.includes('prefers-reduced-motion'));
check('video layout: remote main, self corner, name labels',
  widgetCss.includes('.has-remote-video .glc-call-remote')
  && widgetCss.includes('.has-local-video .glc-call-selfwrap')
  && consoleCss.includes('.has-remote-video .glc-call-remote')
  && consoleCss.includes('.glc-call-remotelabel'));
check('server: cancelled state + duration in payload + system line',
  server.includes("ringing: ['accepted', 'rejected', 'ended', 'missed', 'cancelled']")
  && server.includes("'Call cancelled'")
  && server.includes('durationSeconds: Number(call.duration_seconds) || 0')
  && server.includes("'Call ended' + (duration ?"));
check('peer identity wired per side (shop logo / customer photo)',
  read('public/js/live-chat.js').includes('peerName: function')
  && read('public/js/live-chat.js').includes('glc-brand-logo')
  && consoleMarkup.includes('peerName: <%-')
  && consoleMarkup.includes('customerPhotoUrl'));

check('popup host + resume + pill controls wired both sides',
  widgetBlock.includes('tryOpenCallPopup')
  && widgetBlock.includes('glc-call=popup')
  && widgetBlock.includes("signal('resume')")
  && widgetBlock.includes('BroadcastChannel')
  && widgetBlock.includes('glc-call-session')
  && widgetMarkup.includes('id="glc-call-pill-mute"')
  && widgetMarkup.includes('id="glc-call-pill-end"')
  && consoleMarkup.includes('id="glc-call-pill-mute"')
  && consoleMarkup.includes('id="glc-call-pill-end"')
  && server.includes("'resume'")
  && read('chat-service/views/partials/alerts-script.ejs')
    .includes('glc-call-session'));
check('mobile: full-screen sheet, big controls, PiP, speaker hint',
  consoleCss.includes('@media (max-width: 640px)')
  && consoleCss.includes('.glc-call-bar:not([data-phase="ended"]) { position: fixed; inset: 0;')
  && widgetCss.includes('body.glc-call-popup-page #glc-panel')
  && widgetMarkup.includes('id="glc-call-pip"')
  && consoleMarkup.includes('id="glc-call-hint"')
  && widgetBlock.includes('pictureInPictureEnabled')
  && widgetBlock.includes('speakerHint')
  && widgetBlock.includes('isMobileCall'));

// ---------- in-memory signaling hub (server rules) ----------
function makeHub() {
  const hub = { call: null, signals: [], seq: 0, nextId: 1 };
  function pub(c) {
    return c ? {
      id: c.id, kind: c.kind, status: c.status, startedBy: c.startedBy,
      startedByName: c.startedByName, startedAt: c.startedAt,
      endedAt: c.endedAt || null, durationSeconds: c.durationSeconds || 0,
    } : null;
  }
  hub.fetch = async (url, opts) => {
    const side = url.includes('/admin/') ? 'agent' : 'customer';
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    let status = 200; let data;
    if (url.endsWith('/start')) {
      const active = hub.call && ['ringing', 'accepted'].includes(hub.call.status)
        ? hub.call : null;
      if (active && active.startedBy !== side) {
        status = 409; data = { ok: false, busy: true, error: 'busy', call: pub(active) };
      } else if (active) {
        data = { ok: true, call: pub(active) };
      } else {
        hub.call = {
          id: hub.nextId++, kind: body.kind, status: 'ringing',
          startedBy: side,
          startedByName: side === 'agent' ? 'Agent Jahid' : 'Karim',
          startedAt: new Date(),
        };
        data = { ok: true, call: pub(hub.call) };
      }
    } else if (url.includes('/poll')) {
      const since = Number((url.match(/since=(\d+)/) || [])[1] || 0);
      const active = hub.call && ['ringing', 'accepted'].includes(hub.call.status)
        ? hub.call : null;
      data = {
        ok: true, call: pub(active), lastCall: pub(hub.call),
        signals: hub.signals.filter((s) => s.id > since && s.sender !== side
          && s.type !== 'ping' && hub.call && s.callId === hub.call.id),
        callsEnabled: true, screenShareEnabled: true,
      };
    } else if (url.endsWith('/signal')) {
      const c = hub.call;
      if (!c || !['ringing', 'accepted'].includes(c.status)) {
        status = 409; data = { ok: false, error: 'No active call.' };
      } else if ((body.type === 'accept' || body.type === 'reject')
        && (c.startedBy === side || c.status !== 'ringing')) {
        status = 409; data = { ok: false, error: 'Only the side being called can answer.' };
      } else if (['offer', 'answer', 'ice', 'resume'].includes(body.type) && c.status !== 'accepted') {
        status = 409; data = { ok: false, error: 'Call is not accepted yet.' };
      } else {
        if (body.type === 'accept') c.status = 'accepted';
        if (body.type === 'reject') { c.status = 'rejected'; c.endedAt = new Date(); }
        if (body.type === 'end') {
          c.status = c.status === 'ringing' && c.startedBy === side
            ? 'cancelled' : 'ended';
          c.endedAt = new Date();
        }
        hub.signals.push({
          id: ++hub.seq, callId: c.id, sender: side,
          type: body.type, payload: body.payload || null,
        });
        data = { ok: true, call: pub(c) };
      }
    } else { status = 404; data = { ok: false }; }
    return { status, json: async () => data };
  };
  return hub;
}

// ---------- fake DOM with classes/attrs/labels/focus ----------
function makeTrack(kind) {
  return { kind, enabled: true, stopped: false, onended: null,
    stop() { this.stopped = true; } };
}
function makeStream(tracks) {
  return {
    tracks,
    getTracks() { return this.tracks; },
    getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); },
    getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); },
    addTrack(t) { this.tracks.push(t); },
  };
}
function makeEl(id, doc) {
  const el = {
    id, hidden: false, textContent: '', srcObject: null, muted: false,
    playsInline: false, listeners: {}, attrs: {}, src: '',
    style: { setProperty(k, v) { this[k] = v; } },
    labelEl: { textContent: '' },
    classes: new Set(),
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    click() { (this.listeners.click || []).forEach((fn) => fn()); },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return k === 'src' ? this.src : this.attrs[k]; },
    querySelector(sel) { return sel === '.glc-call-btn-label' ? this.labelEl : null; },
    focus() { doc.focusedId = id; },
    play() { return Promise.resolve(); },
  };
  el.classList = {
    add: (c) => el.classes.add(c),
    remove: (c) => el.classes.delete(c),
    toggle: (c, on) => { if (on) el.classes.add(c); else el.classes.delete(c); },
    contains: (c) => el.classes.has(c),
  };
  return el;
}

function makeEnv() {
  return { storage: new Map(), channels: new Map(), opened: [] };
}
function makeSide(hub, side, lang, mediaBehavior, withAudioCtx, opts) {
  opts = opts || {};
  const env = opts.env || makeEnv();
  const doc = { focusedId: null };
  const els = {};
  CALL_IDS.concat(['glc-call-voice', 'glc-call-video']).forEach((id) => {
    els[id] = makeEl(id, doc);
  });
  els['glc-call-bar'].hidden = true;
  els['glc-call-pill'].hidden = true;
  const pcs = [];
  class FakePC {
    constructor(cfg) {
      this.cfg = cfg; this.signalingState = 'stable';
      this.localDescription = null; this.remoteDescription = null;
      this.senders = []; this.closed = false;
      this.connectionState = 'new'; this.iceConnectionState = 'new';
      pcs.push(this);
    }
    addTrack(track, stream) {
      const sender = { track, stream,
        replaceTrack(t) { this.track = t; return Promise.resolve(); } };
      this.senders.push(sender);
      return sender;
    }
    getSenders() { return this.senders; }
    async createOffer(opts) {
      return { type: 'offer', sdp: 'offer-' + side + (opts && opts.iceRestart ? '-restart' : '') };
    }
    async createAnswer() { return { type: 'answer', sdp: 'answer-' + side }; }
    async setLocalDescription(desc) {
      if (desc.type === 'rollback') { this.signalingState = 'stable'; return; }
      this.localDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
      setTimeout(() => {
        if (this.onicecandidate && !this.closed) {
          this.onicecandidate({ candidate: {
            candidate: 'candidate:' + side, sdpMid: '0',
            sdpMLineIndex: 0, usernameFragment: side } });
        }
      }, 1);
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
    }
    async addIceCandidate() {}
    close() { this.closed = true; this.connectionState = 'closed'; }
  }
  class FakeAudioContext {
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return { fftSize: 0, frequencyBinCount: 128,
        getByteTimeDomainData(arr) { arr.fill(240); } };
    }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }
  const hooks = { incoming: 0, ringStop: 0 };
  const windowListeners = {};
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      if (!env.channels.has(name)) env.channels.set(name, new Set());
      env.channels.get(name).add(this);
    }
    postMessage(msg) {
      env.channels.get(this.name).forEach((other) => {
        if (other !== this && other.onmessage) {
          setTimeout(() => other.onmessage({ data: msg }), 0);
        }
      });
    }
    close() { env.channels.get(this.name).delete(this); }
  }
  const ctx = {
    console, Promise, Date, JSON, Math, Uint8Array,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 5)),
    clearTimeout, setInterval: (fn, ms) => setInterval(fn, Math.min(ms || 0, 5)),
    clearInterval,
    fetch: hub.fetch,
    RTCPeerConnection: FakePC,
    RTCSessionDescription: class { constructor(d) { Object.assign(this, d); } },
    RTCIceCandidate: class { constructor(d) { Object.assign(this, d); } },
    MediaStream: class {
      constructor() { this.tracks = []; }
      addTrack(t) { this.tracks.push(t); }
      getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
      getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
    },
    document: {
      readyState: 'complete', visibilityState: 'visible',
      body: { classList: { add() {}, remove() {}, toggle() {} } },
      getElementById: (id) => els[id] || null,
      addEventListener() {},
    },
    localStorage: {
      getItem: (k) => (env.storage.has(k) ? env.storage.get(k) : null),
      setItem: (k, v) => env.storage.set(k, String(v)),
      removeItem: (k) => env.storage.delete(k),
    },
    BroadcastChannel: FakeBroadcastChannel,
    location: {
      search: opts.popup ? '?glc-call=popup' : '',
      pathname: side === 'agent' ? '/admin/conversations/1' : '/',
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async (constraints) => mediaBehavior(constraints),
        getDisplayMedia: async () => makeStream([makeTrack('video')]),
      },
    },
    callCfg: {
      base: side === 'agent'
        ? '/admin/conversations/1/call'
        : 'https://expert.goince.com/api/conversations/abc/call',
      csrf: side === 'agent' ? 'tok' : '',
      self: side, lang,
      credentials: side === 'agent' ? 'same-origin' : 'omit',
      onIncoming: () => { hooks.incoming += 1; },
      onRingStop: () => { hooks.ringStop += 1; },
      onOutgoing: null,
      peerName: side === 'agent' ? 'Karim' : 'Goince',
      peerAvatar: side === 'agent' ? '/uploads/karim.jpg' : '',
    },
  };
  ctx.window = {
    isSecureContext: true,
    innerWidth: opts.mobile ? 390 : 1280,
    matchMedia: (q) => ({
      matches: !!opts.mobile
        && (q.includes('max-width') || q.includes('coarse')),
    }),
    addEventListener(ev, fn) {
      (windowListeners[ev] = windowListeners[ev] || []).push(fn);
    },
    open(url, name) {
      env.opened.push({ url, name });
      return !opts.popupAllowed ? null
        : { closed: false, focus() {} };
    },
    focus() {},
  };
  if (withAudioCtx) ctx.window.AudioContext = FakeAudioContext;
  vm.createContext(ctx);
  vm.runInContext(widgetBlock, ctx);
  return { ctx, els, pcs, hooks, doc, env,
    fireWindow(ev) { (windowListeners[ev] || []).forEach((fn) => fn({})); } };
}
const voiceMedia = async () => makeStream([makeTrack('audio')]);
const videoMedia = async (c) => makeStream(
  c.video ? [makeTrack('audio'), makeTrack('video')] : [makeTrack('audio')]);
const phaseOf = (s) => s.els['glc-call-bar'].attrs['data-phase'];
const labelOf = (s, id) => s.els[id].labelEl.textContent;

(async () => {
  // ===== Outgoing (console) + incoming (widget) =====
  const hub = makeHub();
  const agent = makeSide(hub, 'agent', 'en', voiceMedia);
  const customer = makeSide(hub, 'customer', 'bn', voiceMedia, true);
  await sleep(30);
  check('idle: bar + pill hidden on both sides',
    agent.els['glc-call-bar'].hidden && agent.els['glc-call-pill'].hidden
    && customer.els['glc-call-bar'].hidden && customer.els['glc-call-pill'].hidden);
  agent.els['glc-call-voice'].click();
  await sleep(60);
  check('outgoing: Calling… + customer name/avatar + ring timer',
    phaseOf(agent) === 'outgoing'
    && agent.els['glc-call-status'].textContent.includes('Calling…')
    && agent.els['glc-call-name'].textContent === 'Karim'
    && agent.els['glc-call-avatar-img'].hidden === false
    && /^\d+:\d{2}$/.test(agent.els['glc-call-timer'].textContent));
  check('outgoing: big labelled Cancel + mute before answer (WhatsApp), no guessing',
    agent.els['glc-call-end'].hidden === false
    && labelOf(agent, 'glc-call-end') === 'Cancel'
    && agent.els['glc-call-accept'].hidden
    && agent.els['glc-call-mute'].hidden === false
    && agent.els['glc-call-speaker'].hidden === false
    && agent.els['glc-call-minimize'].hidden === false
    && labelOf(agent, 'glc-call-minimize') === 'Minimize');
  check('incoming: Bangla, caller name, big Accept/Reject, focused',
    phaseOf(customer) === 'incoming'
    && customer.els['glc-call-status'].textContent.includes('কল আসছে')
    && customer.els['glc-call-name'].textContent === 'Agent Jahid'
    && customer.els['glc-call-avatar-initial'].textContent === 'A'
    && customer.els['glc-call-accept'].hidden === false
    && labelOf(customer, 'glc-call-accept') === 'গ্রহণ করুন'
    && labelOf(customer, 'glc-call-reject') === 'বাতিল করুন'
    && customer.els['glc-call-end'].hidden === true
    && customer.doc.focusedId === 'glc-call-accept'
    && customer.hooks.incoming >= 1);

  // ===== Connecting -> connected, labelled controls =====
  customer.els['glc-call-accept'].click();
  await sleep(120);
  check('connecting state after accept (both sides)',
    ['connecting', 'connected'].includes(phaseOf(customer))
    && customer.els['glc-call-status'].textContent.length > 0);
  agent.pcs[0].connectionState = 'connected';
  agent.pcs[0].onconnectionstatechange();
  customer.pcs[0].connectionState = 'connected';
  customer.pcs[0].onconnectionstatechange();
  // Remote audio arrives -> speaking pulse via analyser.
  customer.pcs[0].ontrack({ streams: [makeStream([makeTrack('audio')])],
    track: makeTrack('audio') });
  await sleep(40);
  check('connected: status + timer + dot phase both sides',
    phaseOf(agent) === 'connected' && phaseOf(customer) === 'connected'
    && agent.els['glc-call-status'].textContent === 'Connected'
    && customer.els['glc-call-status'].textContent.includes('সংযুক্ত')
    && /^\d+:\d{2}$/.test(customer.els['glc-call-timer'].textContent));
  check('connected controls labelled (mute/share/speaker/end, Bangla)',
    labelOf(customer, 'glc-call-mute') === 'মিউট'
    && labelOf(customer, 'glc-call-share') === 'স্ক্রিন শেয়ার'
    && labelOf(customer, 'glc-call-speaker') === 'স্পিকার বন্ধ করুন'
    && labelOf(customer, 'glc-call-end') === 'কল শেষ করুন'
    && customer.els['glc-call-cam'].hidden === true);
  check('speaking pulse from real audio level',
    customer.els['glc-call-bar'].classes.has('is-speaking'));

  // Speaker toggle mutes only the remote side.
  customer.els['glc-call-speaker'].click();
  check('speaker off/on toggles remote audio + label',
    customer.els['glc-call-remote'].muted === true
    && labelOf(customer, 'glc-call-speaker') === 'স্পিকার চালু করুন');
  customer.els['glc-call-speaker'].click();

  // ===== Minimize to pill, restore =====
  customer.els['glc-call-minimize'].click();
  await sleep(20);
  check('minimized: sheet hidden, floating pill shows name + time',
    customer.els['glc-call-bar'].hidden === true
    && customer.els['glc-call-pill'].hidden === false
    && customer.els['glc-call-pill-text'].textContent.includes('Agent Jahid')
    && customer.ctx.callState.phase === 'connected');
  customer.els['glc-call-pill-main'].click();
  await sleep(20);
  check('pill tap restores the call sheet',
    customer.els['glc-call-bar'].hidden === false
    && customer.els['glc-call-pill'].hidden === true
    && phaseOf(customer) === 'connected');

  // ===== Weak -> failed -> retry =====
  agent.pcs[0].iceConnectionState = 'disconnected';
  agent.pcs[0].oniceconnectionstatechange();
  await sleep(20);
  check('weak connection is named plainly',
    phaseOf(agent) === 'weak'
    && agent.els['glc-call-status'].textContent.includes('Connection weak'));
  agent.ctx.callState.restartAttempts = 2;
  agent.pcs[0].iceConnectionState = 'failed';
  agent.pcs[0].oniceconnectionstatechange();
  await sleep(20);
  check('failed: clear message + labelled Retry and End',
    phaseOf(agent) === 'failed'
    && agent.els['glc-call-status'].textContent.includes('Connection failed')
    && agent.els['glc-call-retry'].hidden === false
    && labelOf(agent, 'glc-call-retry') === 'Retry'
    && agent.els['glc-call-end'].hidden === false);
  agent.els['glc-call-retry'].click();
  await sleep(30);
  check('retry leaves failed state and re-offers',
    phaseOf(agent) !== 'failed'
    && hub.signals.some((s) => s.type === 'offer'
      && s.payload.sdp.includes('restart')));
  agent.pcs[0].connectionState = 'connected';
  agent.pcs[0].onconnectionstatechange();

  // ===== Ended summary carries the duration =====
  agent.ctx.callState.connectedAt = Date.now() - 65000;
  agent.els['glc-call-end'].click();
  await sleep(80);
  // (fake timers run fast here, so the 4s summary may already
  // have auto-hidden back to idle — either phase proves it)
  check('ended summary with duration (console)',
    ['ended', 'idle'].includes(phaseOf(agent))
    && agent.els['glc-call-status'].textContent.includes('Call ended')
    && agent.els['glc-call-status'].textContent.includes('Duration 1:05')
    && agent.els['glc-call-end'].hidden === true);
  check('ended summary reaches the customer in Bangla',
    customer.ctx.callState.phase === 'idle'
    && customer.els['glc-call-status'].textContent.includes('কল শেষ হয়েছে'));
  await sleep(40);
  check('back to idle: no call UI left on screen',
    agent.els['glc-call-bar'].hidden === true
    && agent.els['glc-call-pill'].hidden === true
    && customer.els['glc-call-bar'].hidden === true);

  // ===== Cancelled (caller hangs up while ringing) =====
  const hub2 = makeHub();
  const a2 = makeSide(hub2, 'agent', 'en', voiceMedia);
  const c2 = makeSide(hub2, 'customer', 'bn', voiceMedia);
  await sleep(30);
  c2.els['glc-call-voice'].click();
  await sleep(60);
  check('customer outgoing is Bangla Calling… to the shop',
    phaseOf(c2) === 'outgoing'
    && c2.els['glc-call-status'].textContent.includes('কল করা হচ্ছে…')
    && c2.els['glc-call-name'].textContent === 'Goince'
    && labelOf(c2, 'glc-call-end') === 'কল বাতিল করুন');
  c2.els['glc-call-end'].click();
  await sleep(80);
  check('cancelled summary both sides, server status cancelled',
    hub2.call.status === 'cancelled'
    && c2.els['glc-call-status'].textContent.includes('কল বাতিল করা হয়েছে')
    && a2.ctx.callState.phase === 'idle'
    && a2.els['glc-call-status'].textContent.includes('Call cancelled'));

  // ===== Missed (ring timeout) + rejected wording =====
  const hub3 = makeHub();
  const a3 = makeSide(hub3, 'agent', 'en', voiceMedia);
  const c3 = makeSide(hub3, 'customer', 'bn', voiceMedia);
  await sleep(30);
  a3.els['glc-call-voice'].click();
  await sleep(60);
  hub3.call.status = 'missed';
  hub3.call.endedAt = new Date();
  await sleep(80);
  check('missed call summary for the caller',
    a3.ctx.callState.phase === 'idle'
    && a3.els['glc-call-status'].textContent.includes('No answer — call missed'));

  // ===== Video layout classes + camera control =====
  const hub4 = makeHub();
  const a4 = makeSide(hub4, 'agent', 'en', videoMedia);
  const c4 = makeSide(hub4, 'customer', 'bn', videoMedia);
  await sleep(30);
  a4.els['glc-call-video'].click();
  await sleep(60);
  c4.els['glc-call-accept'].click();
  await sleep(120);
  a4.pcs[0].ontrack({ streams: [makeStream([makeTrack('audio'), makeTrack('video')])],
    track: makeTrack('video') });
  a4.pcs[0].connectionState = 'connected';
  a4.pcs[0].onconnectionstatechange();
  await sleep(30);
  check('video: remote main + self preview + name overlays + camera btn',
    a4.els['glc-call-bar'].classes.has('has-remote-video')
    && a4.els['glc-call-bar'].classes.has('has-local-video')
    && a4.els['glc-call-remote'].hidden === false
    && a4.els['glc-call-remote-label'].textContent === 'Karim'
    && a4.els['glc-call-self-label'].textContent === 'You'
    && a4.els['glc-call-cam'].hidden === false
    && labelOf(a4, 'glc-call-cam') === 'Camera off');
  a4.els['glc-call-cam'].click();
  check('camera toggle flips label + pressed state',
    labelOf(a4, 'glc-call-cam') === 'Camera on'
    && a4.els['glc-call-cam'].attrs['aria-pressed'] === 'true');
  a4.els['glc-call-end'].click();
  await sleep(60);

  // ===== PC popup host: zero-gap route + pill sync =====
  const hub5 = makeHub();
  const agentEnv = makeEnv();
  const customerEnv = makeEnv();
  const a5 = makeSide(hub5, 'agent', 'en', voiceMedia, false, { env: agentEnv, popupAllowed: true });
  const c5 = makeSide(hub5, 'customer', 'bn', voiceMedia, false, { env: customerEnv, popupAllowed: true });
  await sleep(30);
  a5.els['glc-call-voice'].click();
  await sleep(30);
  check('PC Call click opens popup, main page pill-only (no inline call)',
    agentEnv.opened.length === 1
    && agentEnv.opened[0].name === 'glc-call-popup'
    && a5.ctx.callState.phase === 'idle'
    && a5.els['glc-call-pill'].hidden === false);
  const a5pop = makeSide(hub5, 'agent', 'en', voiceMedia, false,
    { env: agentEnv, popup: true });
  await sleep(80);
  check('popup host auto-starts the outgoing call',
    hub5.call && hub5.call.status === 'ringing'
    && phaseOf(a5pop) === 'outgoing');
  check('customer sees incoming on main page',
    phaseOf(c5) === 'incoming');
  c5.els['glc-call-accept'].click();
  await sleep(30);
  check('Accept click opens customer popup, main page pill-only',
    customerEnv.opened.length === 1
    && c5.ctx.callState.phase === 'idle'
    && c5.els['glc-call-pill'].hidden === false);
  const c5pop = makeSide(hub5, 'customer', 'bn', voiceMedia, false,
    { env: customerEnv, popup: true });
  await sleep(140);
  check('customer popup auto-accepts, offer/answer completes',
    hub5.call.status === 'accepted'
    && hub5.signals.some((x) => x.type === 'accept')
    && hub5.signals.some((x) => x.type === 'answer'));
  a5pop.pcs[0].connectionState = 'connected';
  a5pop.pcs[0].onconnectionstatechange();
  c5pop.pcs[0].connectionState = 'connected';
  c5pop.pcs[0].onconnectionstatechange();
  await sleep(60);
  check('main-page pills synced (name + timer) while popup hosts',
    a5.els['glc-call-pill'].hidden === false
    && a5.els['glc-call-pill-text'].textContent.includes('Karim')
    && c5.els['glc-call-pill-text'].textContent.includes('Agent Jahid'));
  a5.els['glc-call-pill-mute'].click();
  await sleep(40);
  check('pill Mute reaches the popup host',
    a5pop.ctx.callState.muted === true);
  a5.els['glc-call-pill-end'].click();
  await sleep(100);
  check('pill End ends the popup-hosted call everywhere',
    hub5.call.status === 'ended'
    && a5pop.ctx.callState.phase === 'idle'
    && c5pop.ctx.callState.phase === 'idle'
    && !agentEnv.storage.has('glc-call-session'));

  // ===== Inline auto-resume after refresh (mobile route) =====
  const hub6 = makeHub();
  const a6env = makeEnv();
  const c6env = makeEnv();
  const a6 = makeSide(hub6, 'agent', 'en', voiceMedia, false,
    { env: a6env, mobile: true });
  const c6 = makeSide(hub6, 'customer', 'bn', voiceMedia, false,
    { env: c6env, mobile: true });
  await sleep(30);
  a6.els['glc-call-voice'].click();
  await sleep(60);
  check('mobile: no popup attempt, inline outgoing sheet',
    a6env.opened.length === 0 && phaseOf(a6) === 'outgoing');
  c6.els['glc-call-accept'].click();
  await sleep(140);
  a6.pcs[0].connectionState = 'connected';
  a6.pcs[0].onconnectionstatechange();
  c6.pcs[0].connectionState = 'connected';
  c6.pcs[0].onconnectionstatechange();
  await sleep(40);
  check('mobile inline call connected, session persisted',
    phaseOf(c6) === 'connected'
    && c6env.storage.has('glc-call-session'));
  // Customer refreshes: old page hides, a fresh page loads.
  c6.fireWindow('pagehide');
  const c6b = makeSide(hub6, 'customer', 'bn', voiceMedia, false,
    { env: c6env, mobile: true });
  await sleep(160);
  check('refresh auto-resumes same call (resume signal sent)',
    hub6.signals.some((x) => x.type === 'resume'
      && x.sender === 'customer')
    && c6b.ctx.callState.call
    && c6b.ctx.callState.call.id === hub6.call.id
    && hub6.call.status === 'accepted');
  check('other side shows Reconnecting…, not ended',
    a6.els['glc-call-status'].textContent.includes('Reconnecting')
    && a6.ctx.callState.phase !== 'idle');
  check('renegotiation offer/answer after resume',
    hub6.signals.filter((x) => x.type === 'offer').length >= 2
    && hub6.signals.filter((x) => x.type === 'answer').length >= 2);
  a6.pcs[a6.pcs.length - 1].connectionState = 'connected';
  a6.pcs[a6.pcs.length - 1].onconnectionstatechange();
  c6b.pcs[0].connectionState = 'connected';
  c6b.pcs[0].onconnectionstatechange();
  await sleep(40);
  check('resumed call back to connected both sides',
    phaseOf(a6) === 'connected' && phaseOf(c6b) === 'connected');
  c6b.els['glc-call-end'].click();
  await sleep(80);
  check('ended clears the stored session',
    !c6env.storage.has('glc-call-session')
    && hub6.call.status === 'ended');

  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  // Simulated pages keep poll/heartbeat timers alive; exit now.
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
