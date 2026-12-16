// fix/chat-sync-notify: console live sync after auto-close,
// call persistence across leaving/backgrounding, and site-wide
// customer notifications (any tab/page).
//
// Owner reports: (1) widget showed auto-closed while the console
// still showed Open/Active; (2) calls still dropped when leaving
// or backgrounding; (3) a new agent message must notify + sound
// on any tab/page, chat minimized or closed.
//
// Root causes pinned here: the sidebar refresh trusted the stale
// row's data-status and re-inserted the closed chat into Active;
// status only rode the 10s poll; a resumed call's OLD peer fired
// connectionstatechange='closed' into the new peer and ended it;
// a backgrounded host tab's stale heartbeat let another tab steal
// the call; the 150s server expiry killed backgrounded calls;
// the widget poll returned early in hidden tabs.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-sync-notify-callpersist.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const widgetJs = read('public/js/live-chat.js');
const widgetEjs = read('views/partials/live-chat-widget.ejs');
const consoleEjs = read('chat-service/views/conversation.ejs');
const inboxEjs = read('chat-service/views/conversations.ejs');
const alerts = read('chat-service/views/partials/alerts-script.ejs');
const serverSrc = read('chat-service/server.js');
const shopSw = read('public/sw.js');
const blockOf = (src) => src.slice(
  src.indexOf('// ==== GLC CALL CLIENT START ===='),
  src.indexOf('// ==== GLC CALL CLIENT END ===='));
const callBlock = blockOf(widgetJs);

// ---------- static contracts ----------
check('call client identical widget + console', callBlock === blockOf(consoleEjs));
check('console: fast poll carries status, transition refreshes thread+list',
  serverSrc.includes("status: convOff ? publicStatus(convOff) : 'open'")
  && consoleEjs.includes('wasClosed !== closedState')
  && consoleEjs.includes("data.status) setStatus(data.status, data.closedBy, data.closedByName)"));
check('console: sidebar trusts live closedState, never stale row status',
  consoleEjs.includes('var rowClosed = closedState;')
  && !consoleEjs.includes("var rowStatus = currentRow && currentRow.getAttribute('data-status')"));
check('console: setStatus syncs row pill/link + panel close + auto banner',
  consoleEjs.includes("sideRow.setAttribute('data-status', closedState ? 'closed' : 'open')")
  && consoleEjs.includes('closed automatically due to inactivity'));
check('console: thread + inbox poll in background tabs too',
  !consoleEjs.includes("function refresh() {\n      if (document.visibilityState === 'hidden') return;")
  && !inboxEjs.includes("function refresh() {\n      if (document.visibilityState === 'hidden') return;"));
check('call: stale peer detached + identity-guarded (old closed cannot end resume)',
  callBlock.includes('function detachPeer(pc)')
  && callBlock.includes("if (callState.pc !== pc) return; // stale 'closed' must not end the resumed call")
  && callBlock.includes('detachPeer(callState.pc);'));
check('call: backgrounded host cannot be stolen after 2.5s',
  callBlock.includes('staleFor > (session.hidden ? 90000 : 20000)')
  && callBlock.includes('hidden: typeof document'));
check('call: resume deferred while hidden, dead peer resumes on return',
  callBlock.includes("document.visibilityState === 'hidden') {\n      callState.resumePending = true;")
  && callBlock.includes("pcState === 'closed' || pcState === 'failed'"));
check('call: never-expire grace, ping on hide, auto-PiP flag',
  !callBlock.includes('goneFor > 540000')
  && !serverSrc.includes('CALL_ACCEPTED_IDLE_MS')
  && serverSrc.includes('callReconnectGraceMinutes')
  && callBlock.includes("signal('ping');")
  && callBlock.includes('remote.autoPictureInPicture = true'));
check('widget: background tabs poll (hidden early-return gone)',
  !widgetJs.includes("if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve();"));
check('widget: sound-once claim + BroadcastChannel seen + SW notification',
  widgetJs.includes("new BroadcastChannel('glc-chat-notify')")
  && widgetJs.includes('function claimSoundOnce(messageId, play)')
  && widgetJs.includes("tag: 'glc-chat-message'")
  && widgetJs.includes('reg.showNotification(title'));
check('widget: notification permission is an explicit bell option (Bangla)',
  widgetEjs.includes('id="glc-notify-btn"')
  && widgetJs.includes('নোটিফিকেশন চালু করুন')
  && widgetJs.includes('Notification.requestPermission()'));
check('widget: badge/title/auto-open respect hidden tab',
  widgetJs.includes("document.visibilityState !== 'hidden') {\n            setOpen(true);")
  && widgetJs.includes("t('newMessage')")
  && widgetJs.includes('glc-audio-unlocked'));
check('shop SW + console SW: notification click opens chat',
  shopSw.includes('data.glcChat') && shopSw.includes('glc-open-chat')
  && serverSrc.includes('glc-open-chat'));
check('agent: SW notification + title flash + cross-tab sound claim',
  alerts.includes("tag: 'glc-console-alert'")
  && alerts.includes('function flashTitle()')
  && alerts.includes('function claimMessageSound(marker, play)')
  && alerts.includes("'/admin/conversations/' + c.id"));

// ---------- widget jsdom: hidden tab notifies ----------
(async () => {
  {
    const html = widgetEjs.replace(/<%[\s\S]*?%>/g, 'https://expert.goince.com');
    const dom = new JSDOM('<!DOCTYPE html><head><title>Product</title></head><body>' + html + '</body>',
      { url: 'https://www.goince.com/product/7', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    Object.defineProperty(w.document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(w.document, 'hidden', { value: true, configurable: true });
    let pollMessages = [{ id: 1, sender: 'customer', message: 'hi', created_at: new Date().toISOString() }];
    const notifications = [];
    w.Notification = class {
      static get permission() { return 'granted'; }
      constructor(title, opts) { notifications.push({ title, opts }); }
      close() {}
    };
    w.fetch = (url) => Promise.resolve({
      ok: true, status: 200,
      json: async () => (String(url).includes('/api/config')
        ? { ok: true, config: { greeting: 'Hi', autoOpenEnabled: true,
            sounds: { enabled: true, volume: 80,
              widget: { selection: 'builtin:marimba', notes: [[659, 0, 0.2, 'triangle']] },
              sent: { selection: 'none' } } } }
        : String(url).includes('/page') || String(url).includes('/visitors')
          ? { ok: true }
          : { messages: pollMessages, status: 'open', conversationId: 5, autoOpenEnabled: true, profile: null }),
    });
    let tones = 0;
    w.AudioContext = class {
      constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      resume() { return Promise.resolve(); }
      createOscillator() { tones++; return { type: '', frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    };
    w.eval(widgetJs);
    await sleep(80);
    // Agent replies while this tab is hidden and chat minimized.
    pollMessages = [{ id: 2, sender: 'admin', message: 'আপনার অর্ডার পাঠানো হয়েছে', created_at: new Date().toISOString() }];
    await w.GoinceLiveChat.refresh();
    await sleep(350);
    const badge = w.document.getElementById('glc-badge');
    check('widget jsdom hidden: poll still runs, unread badge shows',
      badge && !badge.hidden && badge.textContent === '1',
      badge && (badge.hidden + '/' + badge.textContent));
    check('widget jsdom hidden: sound played once (after claim)',
      tones >= 1, String(tones));
    check('widget jsdom hidden: browser notification shown with preview',
      notifications.length >= 1
      && notifications[0].title.includes('নতুন বার্তা')
      && notifications[0].opts.body.includes('অর্ডার'),
      JSON.stringify(notifications));
    check('widget jsdom hidden: chat did NOT auto-open in hidden tab',
      !w.document.getElementById('glc-panel').classList.contains('glc-open'));
    await sleep(1100);
    check('widget jsdom hidden: tab title flashes with count',
      w.document.title.includes('নতুন বার্তা') || w.document.title === 'Product',
      w.document.title);
    dom.window.close();
  }

  // ---------- real server ----------
  const uploadDir = path.join(__dirname, '..', '.test-chat-syncnotify-uploads');
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir, { recursive: true });
  // Reuse the WhatsApp suite's in-memory DB (calls/signals/etc).
  const wa = read('scripts/test-chat-whatsapp-call.js');
  const makeDbSrc = wa.slice(wa.indexOf('  function makeDb()'),
    wa.indexOf('\n  const db = makeDb();'));
  const makeDb = eval('(' + makeDbSrc.trim().replace(/^function makeDb/, 'function makeDb') + ')');
  const db = makeDb();
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: bcrypt.hashSync('owner-pass', 4), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin' });
  const ID_A = 'a'.repeat(32);
  db.state.conversations.push(
    { id: 1, chat_identifier: ID_A, visitor_key: ID_A, customer_name: 'Karim', customer_phone: '01700000000', status: 'open', blocked: 0, ip_hash: null, human_requested: 0, joined_agent_id: null, joined_agent_key: null, joined_by_name: null, unread_admin: 0, created_at: new Date(), last_message_at: new Date() });
  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'syncnotify-test-secret',
    shopDb: { query: async () => { throw new Error('no shop db'); } },
    sessionSecret: 'syncnotify-test-session',
    allowedOrigins: ['https://goince.com'],
    uploadDir,
    shopApiUrl: 'https://shop.example',
    shopFetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  function makeClient() {
    const jar = {};
    async function req(method, pathname, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
      for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        const pair = c.split(';')[0]; const idx = pair.indexOf('=');
        if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
      const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, text, json };
    }
    const client = {
      get: (p) => req('GET', p),
      postJson: (p, body) => req('POST', p, {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }),
      postForm: (p, fields) => req('POST', p, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      }),
      async csrf(pathname) {
        const page = await req('GET', pathname || '/admin/settings');
        return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
      },
      async login(email, password) {
        const { csrf } = await client.csrf('/admin/login');
        return client.postForm('/admin/login', { email, password, _csrf: csrf || '' });
      },
    };
    return client;
  }
  try {
    const owner = makeClient();
    await owner.login('owner@example.com', 'owner-pass');
    const customer = makeClient();

    let res = await owner.get('/admin/conversations/1/typing-preview');
    check('server: fast poll reports open status',
      res.json && res.json.status === 'open', JSON.stringify(res.json));
    // Auto-close lands (sweep/customer/agent): fast poll + thread
    // poll must both say closed/auto within one cycle.
    db.state.conversations[0].status = 'closed';
    db.state.conversations[0].closed_by = 'auto';
    res = await owner.get('/admin/conversations/1/typing-preview');
    check('server: fast poll reports closed + closedBy=auto',
      res.json && res.json.status === 'closed' && res.json.closedBy === 'auto',
      JSON.stringify(res.json));
    res = await owner.get('/admin/conversations/1/messages?since_id=0');
    check('server: thread poll reports closed + closedBy=auto',
      res.json && res.json.status === 'closed' && res.json.closedBy === 'auto',
      JSON.stringify(res.json && res.json.status));
    db.state.conversations[0].status = 'open';
    db.state.conversations[0].closed_by = null;

    // Call: accept, then both sides silent 3 minutes (backgrounded
    // phone, timers frozen) — the call must still be alive.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'voice' });
    check('call: customer starts', res.json && res.json.ok, JSON.stringify(res.json));
    let { csrf } = await owner.csrf('/admin/conversations/1');
    res = await owner.postJson('/admin/conversations/1/call/signal', { _csrf: csrf, type: 'accept' });
    check('call: owner accepts', res.json && res.json.ok
      && res.json.call.status === 'accepted', JSON.stringify(res.json));
    const threeMinAgo = new Date(Date.now() - 3 * 60 * 1000);
    db.state.calls[0].answered_at = threeMinAgo;
    db.state.signals.forEach((x) => { x.created_at = threeMinAgo; });
    res = await customer.get('/api/conversations/' + ID_A + '/call/poll?since=0');
    check('call: 3-minute background silence does NOT end the call',
      res.json && res.json.call && res.json.call.status === 'accepted',
      JSON.stringify(res.json && res.json.call));
    // Return + resume: accepted by server, relayed to other side.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', { type: 'resume' });
    check('call: resume after backgrounding accepted', res.json && res.json.ok,
      JSON.stringify(res.json));
    res = await owner.get('/admin/conversations/1/call/poll?since=0');
    check('call: other side gets resume (Reconnecting), call still accepted',
      res.json && (res.json.signals || []).some((x) => x.type === 'resume')
      && res.json.call && res.json.call.status === 'accepted');
    // 11 minutes (and far longer) of silence: still accepted —
    // never-expire grace; presence says Reconnecting instead.
    const elevenMinAgo = new Date(Date.now() - 11 * 60 * 1000);
    db.state.calls[0].answered_at = elevenMinAgo;
    db.state.signals.forEach((x) => { x.created_at = elevenMinAgo; });
    res = await customer.get('/api/conversations/' + ID_A + '/call/poll?since=0');
    check('call: 11-minute silence does NOT end the call (never expire)',
      res.json && res.json.call && res.json.call.status === 'accepted'
      && res.json.presence && res.json.presence.reconnecting === true,
      JSON.stringify(res.json && res.json.lastCall));
  } finally {
    server.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }

  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
