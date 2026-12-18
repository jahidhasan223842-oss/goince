// No-reload inbox hardening (owner report after PR #222): the
// partial-navigation registry must keep shell timers/listeners
// (ring, message sound) alive across swaps, kill exactly the old
// page's timers/listeners/channels, and never let a stale page's
// fetch/timer callbacks run into the new page — repeated row
// clicks must leave ONE poll, ONE send handler, ONE sound path.
// Simulates the real registry script from head.ejs in a vm.
// Run: node scripts/test-chat-partial-nav.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}

const head = read('chat-service/views/partials/head.ejs');
const foot = read('chat-service/views/partials/foot.ejs');
const conv = read('chat-service/views/conversation.ejs');
const regStart = head.indexOf('// Partial-navigation registry');
const regEnd = head.indexOf('// Theme copied');
const regCode = head.slice(head.lastIndexOf('(function () {', regEnd) && head.indexOf('(function () {', regStart), regEnd);

// ---- fake browser ----
function makeBrowser() {
  const timers = new Map(); let nextId = 1;
  const listeners = [];
  class FakeEventTarget {
    addEventListener(type, fn) { listeners.push({ target: this, type, fn }); }
    removeEventListener(type, fn) {
      const i = listeners.findIndex((l) => l.target === this && l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    }
    dispatch(type, ev) {
      listeners.filter((l) => l.target === this && l.type === type).slice()
        .forEach((l) => l.fn.call(this, ev || {}));
    }
  }
  const document = new FakeEventTarget();
  const channels = [];
  class FakeChannel { constructor(name) { this.name = name; this.closed = false; channels.push(this); } close() { this.closed = true; } }
  let fetchResolvers = [];
  const sandbox = {
    console, document, EventTarget: FakeEventTarget, BroadcastChannel: FakeChannel,
    setInterval(fn, ms) { const id = nextId++; timers.set(id, { fn, ms, interval: true }); return id; },
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearInterval(id) { timers.delete(id); },
    clearTimeout(id) { timers.delete(id); },
    fetch() { return new Promise((res) => fetchResolvers.push(res)); },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(regCode, sandbox);
  return { sandbox, timers, listeners, document, channels,
    resolveFetches(v) { const r = fetchResolvers; fetchResolvers = []; r.forEach((fn) => fn(v)); },
    tickTimers() { [...timers.entries()].forEach(([id, t]) => { if (!t.interval) timers.delete(id); t.fn(); }); },
  };
}

(async () => {
  const b = makeBrowser();
  const w = b.sandbox;
  check('registry installed', !!w.__chatPageRegistry && !!w.__chatPageCleanup);

  // Shell async timer (alerts ring schedule created in a poll
  // callback) must survive page cleanup — the PR #222 bug killed it.
  let shellTicks = 0;
  w.__chatShellPhase(true);
  w.setTimeout(() => { w.setInterval(() => { shellTicks++; }, 100); }, 10);
  b.tickTimers(); // shell callback runs, creates shell interval
  w.__chatShellPhase(false);
  w.__chatPageCleanup();
  b.tickTimers();
  check('shell async timer survives partial swap (ring/sound kept)', shellTicks === 1, 'ticks=' + shellTicks);

  // Repeated partial navigations: each page generation adds a
  // poll interval + document send handler; only the latest lives.
  let polls = 0, sends = 0;
  for (let gen = 0; gen < 5; gen++) {
    w.__chatShellPhase(false);
    w.setInterval(() => { polls++; }, 10000);
    b.document.addEventListener('submit', () => { sends++; });
    new w.BroadcastChannel('glc-call:/admin/conversations/' + gen);
    if (gen < 4) w.__chatPageCleanup();
  }
  b.tickTimers();
  check('5 row clicks -> exactly one page poll runs', polls === 1, 'polls=' + polls);
  b.document.dispatch('submit');
  check('5 row clicks -> exactly one send handler runs', sends === 1, 'sends=' + sends);
  check('old BroadcastChannels closed, latest open',
    b.channels.slice(0, 4).every((c) => c.closed) && !b.channels[4].closed);

  // Stale in-flight fetch: resolves after cleanup, its callback
  // (which would schedule the next poll / play a sound) never runs.
  let staleRan = 0;
  w.__chatShellPhase(false);
  w.fetch('/admin/conversations/1/messages').then(() => {
    staleRan++;
    w.setTimeout(() => { staleRan += 10; }, 100);
  });
  w.__chatPageCleanup();
  b.resolveFetches({ ok: true });
  await new Promise((r) => setImmediate(r));
  b.tickTimers();
  check('stale page fetch callback never runs after swap', staleRan === 0, 'ran=' + staleRan);

  // Current page fetch still works and its timers are page-owned.
  let freshRan = 0;
  w.__chatShellPhase(false);
  w.fetch('/x').then(() => { freshRan++; w.setInterval(() => { freshRan += 10; }, 100); });
  b.resolveFetches({ ok: true });
  await new Promise((r) => setImmediate(r));
  b.tickTimers();
  check('current page fetch + chained timer run', freshRan === 11, 'ran=' + freshRan);
  w.__chatPageCleanup();
  b.tickTimers();
  check('...and die at the next swap', freshRan === 11, 'ran=' + freshRan);

  // Page timer callback that fires late (already queued) is skipped.
  let late = 0;
  w.__chatShellPhase(false);
  const id = w.setTimeout(() => { late++; }, 50);
  const queued = b.timers.get(id).fn;
  w.__chatPageCleanup();
  queued();
  check('queued stale timer callback skipped', late === 0);

  // Cleanup hooks run once.
  let hooks = 0;
  w.__chatShellPhase(false);
  w.__chatPageOnCleanup(() => { hooks++; });
  w.__chatPageCleanup(); w.__chatPageCleanup();
  check('cleanup hook runs exactly once', hooks === 1);

  // Shell listener keeps working across swaps.
  let shellClicks = 0;
  w.__chatShellPhase(true);
  b.document.addEventListener('click', () => { shellClicks++; });
  w.__chatPageCleanup();
  b.document.dispatch('click');
  check('shell document listener survives swap', shellClicks === 1);

  // ---- static guards in foot/conversation ----
  check('call guard reads real phase field (ringing blocks swap)',
    foot.includes("s.phase && s.phase !== 'idle'") && !foot.includes("s.ui ==="));
  check('hash-only links never partial-swap', foot.includes('Hash-only links'));
  check('unsent draft confirms before leaving', foot.includes('draftUnsent()'));
  check('thread/inbox surface validated, else full navigation',
    foot.includes("!next.querySelector('#chat-box')") && foot.includes('partial-unavailable'));
  check('scroll restored on Back, top on new surface',
    foot.includes('__chatPartialScrollY') && foot.includes('window.scrollTo(0, savedY)'));
  check('selected row matches href without query too',
    foot.includes("href === '/admin/conversations/' + m[1]"));
  check('call teardown registered (tile/ring/media)',
    conv.includes('__chatPageOnCleanup') && conv.includes("getElementById('glc-call-tile')")
    && conv.includes('stopIncomingAlerts()'));
  check('voice recorder teardown registered',
    conv.includes('voiceSendOnStop = false;') && conv.includes('voiceStream.getTracks()'));
  check('registry: generation + context + channel/fetch guards',
    head.includes('reg.generation++') && head.includes('wrapPromise')
    && head.includes('reg.channels') && head.includes('__chatPageOnCleanup'));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
