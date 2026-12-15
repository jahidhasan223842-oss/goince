// fix/chat-call-audit: WebRTC call client simulation (mock RTC +
// in-memory signaling hub with the server's state rules) plus
// static CSP/markup checks. Endpoint auth/state transitions are
// covered against the real server in test-chat-tawk-parity9.js.
//
// Run:  node scripts/test-chat-call-fix.js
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
  if (a < 0 || b < 0) return null;
  return src.slice(a, b);
}
const widgetBlock = extractBlock(read('public/js/live-chat.js'));
const consoleBlock = extractBlock(read('chat-service/views/conversation.ejs'));
check('call client block identical in widget + console',
  !!widgetBlock && widgetBlock === consoleBlock);

// ---------- static audit checks ----------
const shopCsp = require('../lib/admin-ops').cspPolicy();
check('shop CSP: connect/media allow expert + blob',
  shopCsp.includes('connect-src') && shopCsp.includes('https://expert.goince.com')
  && /media-src[^;]*blob:/.test(shopCsp));
const chatServer = read('chat-service/server.js');
check('chat CSP + Permissions-Policy for call bar',
  chatServer.includes("media-src 'self' blob:")
  && chatServer.includes('camera=(self), microphone=(self), display-capture=(self)'));
check('widget call fetch is cross-origin without credentials',
  read('public/js/live-chat.js').includes("credentials: 'omit'"));
check('console wiring waits for DOM (buttons were dead before)',
  consoleBlock.includes('DOMContentLoaded'));
check('alerts script rings/banners incoming calls on every page',
  read('chat-service/views/partials/alerts-script.ejs').includes('incomingCalls')
  && read('chat-service/views/partials/alerts-script.ejs').includes('glc-incoming-call-banner'));
const widgetMarkup = read('views/partials/live-chat-widget.ejs');
check('widget call markup retry + playsinline (JS labels it Bangla)',
  widgetMarkup.includes('glc-call-retry') && widgetMarkup.includes('playsinline')
  && widgetBlock.includes('গ্রহণ করুন'));

// ---------- in-memory signaling hub (server rules, simplified) ----------
function makeHub() {
  const hub = { call: null, signals: [], seq: 0, nextId: 1 };
  function pub(c) {
    return c ? {
      id: c.id, kind: c.kind, status: c.status, startedBy: c.startedBy,
      startedByName: c.startedByName, startedAt: new Date(), endedAt: c.endedAt || null,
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
          startedBy: side, startedByName: side === 'agent' ? 'Agent' : 'Karim',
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
      } else if (['offer', 'answer', 'ice'].includes(body.type) && c.status !== 'accepted') {
        status = 409; data = { ok: false, error: 'Call is not accepted yet.' };
      } else {
        if (body.type === 'accept') c.status = 'accepted';
        if (body.type === 'reject') { c.status = 'rejected'; c.endedAt = new Date(); }
        if (body.type === 'end') { c.status = 'ended'; c.endedAt = new Date(); }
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

// ---------- fake DOM / media / RTC ----------
function makeTrack(kind) {
  return {
    kind, enabled: true, stopped: false, onended: null,
    stop() { this.stopped = true; },
  };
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
function makeEl() {
  return {
    hidden: false, textContent: '', srcObject: null, muted: false,
    playsInline: false, listeners: {},
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    click() { (this.listeners.click || []).forEach((fn) => fn()); },
    setAttribute() {},
    play() { return Promise.resolve(); },
  };
}
const EL_IDS = ['glc-call-bar', 'glc-call-status', 'glc-call-remote', 'glc-call-local',
  'glc-call-accept', 'glc-call-reject', 'glc-call-mute', 'glc-call-cam',
  'glc-call-share', 'glc-call-retry', 'glc-call-end', 'glc-call-voice', 'glc-call-video'];

function makeSide(hub, side, lang, mediaBehavior) {
  const els = {};
  EL_IDS.forEach((id) => { els[id] = makeEl(); });
  els['glc-call-bar'].hidden = true;
  const pcs = [];
  const gumCalls = [];
  class FakePC {
    constructor(cfg) {
      this.cfg = cfg; this.signalingState = 'stable';
      this.localDescription = null; this.remoteDescription = null;
      this.senders = []; this.addedIce = []; this.closed = false;
      this.connectionState = 'new'; this.iceConnectionState = 'new';
      pcs.push(this);
    }
    addTrack(track, stream) {
      const sender = {
        track, stream,
        replaceTrack(t) { this.track = t; return Promise.resolve(); },
      };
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
      // Trickle one ICE candidate right after the description, the
      // ordering that used to lose candidates on the other side.
      setTimeout(() => {
        if (this.onicecandidate && !this.closed) {
          this.onicecandidate({
            candidate: {
              candidate: 'candidate:' + side, sdpMid: '0',
              sdpMLineIndex: 0, usernameFragment: side,
            },
          });
        }
      }, 1);
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
    }
    async addIceCandidate(cand) { this.addedIce.push(cand); }
    close() { this.closed = true; this.connectionState = 'closed'; }
  }
  const hooks = { incoming: 0, ringStop: 0 };
  const ctx = {
    console, Promise, Date, JSON, Math,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 5)),
    clearTimeout, setInterval: (fn, ms) => setInterval(fn, Math.min(ms || 0, 5)),
    clearInterval,
    fetch: hub.fetch,
    RTCPeerConnection: FakePC,
    RTCSessionDescription: class { constructor(d) { Object.assign(this, d); } },
    RTCIceCandidate: class { constructor(d) { Object.assign(this, d); } },
    MediaStream: class { constructor() { this.tracks = []; } addTrack(t) { this.tracks.push(t); } getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); } },
    document: {
      readyState: 'complete', visibilityState: 'visible',
      getElementById: (id) => els[id] || null,
      addEventListener() {},
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async (constraints) => {
          gumCalls.push(constraints);
          return mediaBehavior(constraints);
        },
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
    },
  };
  ctx.window = { isSecureContext: true, addEventListener() {} };
  vm.createContext(ctx);
  vm.runInContext(widgetBlock, ctx);
  return { ctx, els, pcs, gumCalls, hooks };
}
const voiceMedia = async () => makeStream([makeTrack('audio')]);
const videoMedia = async (c) => makeStream(
  c.video ? [makeTrack('audio'), makeTrack('video')] : [makeTrack('audio')]);

(async () => {
  // ===== Scenario 1: agent calls, customer accepts, media flows =====
  const hub = makeHub();
  const agent = makeSide(hub, 'agent', 'en', voiceMedia);
  const customer = makeSide(hub, 'customer', 'bn', voiceMedia);
  await sleep(30);
  agent.els['glc-call-voice'].click();
  await sleep(60);
  check('caller rings after taking media',
    hub.call && hub.call.status === 'ringing' && agent.gumCalls.length === 1);
  check('callee sees Bangla incoming, NO media prompt before accept',
    customer.els['glc-call-status'].textContent.includes('কল আসছে')
    && customer.gumCalls.length === 0 && customer.hooks.incoming >= 1
    && customer.els['glc-call-accept'].hidden === false);
  check('no offer exists before accept',
    !hub.signals.some((s) => s.type === 'offer'));
  customer.els['glc-call-accept'].click();
  await sleep(120);
  check('accept -> offer -> answer sequence completed',
    hub.signals.map((s) => s.type).join(',').includes('accept,offer')
    && hub.signals.some((s) => s.type === 'answer')
    && agent.pcs[0].remoteDescription
    && agent.pcs[0].remoteDescription.sdp === 'answer-customer'
    && customer.pcs[0].remoteDescription.sdp === 'offer-agent');
  check('early ICE candidates queued then applied, not dropped',
    customer.pcs[0].addedIce.some((c) => c.candidate === 'candidate:agent')
    && agent.pcs[0].addedIce.some((c) => c.candidate === 'candidate:customer'));
  check('STUN config has multiple servers',
    agent.pcs[0].cfg.iceServers.length >= 2);
  // Connected state + duration label.
  agent.pcs[0].connectionState = 'connected';
  agent.pcs[0].onconnectionstatechange();
  customer.pcs[0].connectionState = 'connected';
  customer.pcs[0].onconnectionstatechange();
  await sleep(20);
  check('connected UI both sides (English console / Bangla widget)',
    agent.els['glc-call-status'].textContent.includes('Connected')
    && customer.els['glc-call-status'].textContent.includes('সংযুক্ত'));
  // Mute toggles the real track.
  customer.els['glc-call-mute'].click();
  check('mute disables audio track + Bangla label',
    customer.ctx.callState.stream.getAudioTracks()[0].enabled === false
    && customer.els['glc-call-mute'].textContent === 'মিউট তুলুন');
  customer.els['glc-call-mute'].click();
  // Screen share on a voice call renegotiates.
  const offersBefore = hub.signals.filter((s) => s.type === 'offer').length;
  customer.els['glc-call-share'].click();
  await sleep(80);
  check('screen share on voice call adds track + renegotiates',
    customer.ctx.callState.sharing === true
    && hub.signals.filter((s) => s.type === 'offer').length > offersBefore);
  customer.els['glc-call-share'].click();
  await sleep(80);
  check('stopping share restores (no screen track left sending)',
    customer.ctx.callState.sharing === false
    && !customer.pcs[0].getSenders().some(
      (s) => s.track && s.track.kind === 'video' && !s.track.stopped));
  // ICE failure -> starter restarts with iceRestart offer.
  agent.pcs[0].iceConnectionState = 'failed';
  agent.pcs[0].oniceconnectionstatechange();
  await sleep(80);
  check('ICE failed triggers restart offer',
    hub.signals.some((s) => s.type === 'offer' && s.payload.sdp.includes('restart')));
  // Customer ends: agent cleans up with reason.
  customer.els['glc-call-end'].click();
  await sleep(80);
  check('end cleans up other side (pc closed, tracks stopped, reason)',
    agent.pcs[0].closed === true
    && agent.ctx.callState.phase === 'idle'
    && agent.els['glc-call-status'].textContent.includes('Call ended'));

  // ===== Scenario 2: reject =====
  const hub2 = makeHub();
  const a2 = makeSide(hub2, 'agent', 'en', voiceMedia);
  const c2 = makeSide(hub2, 'customer', 'bn', voiceMedia);
  await sleep(30);
  c2.els['glc-call-voice'].click();
  await sleep(60);
  check('customer call rings agent with Accept/Reject',
    a2.els['glc-call-status'].textContent.includes('Incoming')
    && a2.gumCalls.length === 0);
  a2.els['glc-call-reject'].click();
  await sleep(80);
  check('reject reaches caller in Bangla, media stopped',
    c2.els['glc-call-status'].textContent.includes('বাতিল')
    && c2.ctx.callState.phase === 'idle'
    && c2.ctx.callState.stream === null);

  // ===== Scenario 3: permission denied = no server call =====
  const hub3 = makeHub();
  const denied = async () => { const e = new Error('no'); e.name = 'NotAllowedError'; throw e; };
  const c3 = makeSide(hub3, 'customer', 'bn', denied);
  await sleep(30);
  c3.els['glc-call-video'].click();
  await sleep(60);
  check('permission denied: Bangla error, other side never rings',
    !hub3.call
    && c3.els['glc-call-status'].textContent.includes('অনুমতি দেওয়া হয়নি'));

  // ===== Scenario 4: no camera falls back to voice =====
  const hub4 = makeHub();
  const noCam = async (c) => {
    if (c.video) { const e = new Error('none'); e.name = 'NotFoundError'; throw e; }
    return makeStream([makeTrack('audio')]);
  };
  const c4 = makeSide(hub4, 'customer', 'bn', noCam);
  await sleep(30);
  c4.els['glc-call-video'].click();
  await sleep(60);
  check('no camera: video call falls back to voice call',
    hub4.call && hub4.call.kind === 'voice' && hub4.call.status === 'ringing');
  c4.els['glc-call-end'].click();
  await sleep(30);

  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) { console.log('FAILURES:\n- ' + failures.join('\n- ')); process.exit(1); }
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
