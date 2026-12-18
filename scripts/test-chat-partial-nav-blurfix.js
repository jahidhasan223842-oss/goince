// Partial-nav blur/freeze fix (owner screenshot: clicking Active
// from History left the whole live-chat console blurred/dimmed
// and stuck/frozen for a while).
//
// Root cause: #chat-main.is-partial-loading was opacity:.55 +
// pointer-events:none, cleared only on the happy path, and the
// partial fetch had NO timeout while downloading the full page
// (~220KB inline CSS) — a slow/hung response froze the console
// behind the dim. Fix pinned here by simulating the REAL foot.ejs
// script in jsdom: non-blocking progress bar, optimistic tab
// highlight, cached repeat toggles, fetch timeout + abort with
// full-navigation fallback, server fragment response, and
// aria-busy/is-partial-loading cleared on success, error,
// timeout, fallback, same-tab and rapid clicks.
//
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//        node scripts/test-chat-partial-nav-blurfix.js
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
process.env.NODE_ENV = 'test';
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const foot = read('chat-service/views/partials/foot.ejs');
const head = read('chat-service/views/partials/head.ejs');
const serverSrc = read('chat-service/server.js');
const footScript = foot.slice(foot.indexOf('<script'), foot.lastIndexOf('</script>'))
  .replace(/^<script[^>]*>/, '');

function inboxHtml(status, label, extraScript) {
  const open = status === 'open';
  return '<div class="chat-inbox-page">'
    + '<nav class="chat-view-tabs"><span class="chat-primary-tabs">'
    + '<a href="/admin?status=open" data-filter-tab="open" class="chat-primary-tab'
    + (open ? ' is-context" aria-current="true' : '') + '">Active<span class="chat-count">2</span></a>'
    + '<a href="/admin?status=closed" data-filter-tab="closed" class="chat-primary-tab'
    + (!open ? ' is-context" aria-current="true' : '') + '">History<span class="chat-count">5</span></a>'
    + '</span></nav>'
    + '<nav class="chat-view-row"><a href="/admin?view=chats" aria-current="page">Chats</a>'
    + '<a href="/admin?view=all">All</a></nav>'
    + '<ul class="chat-conv-list" id="chat-conv-list"><li data-label="' + label + '">'
    + '<a href="/admin/conversations/7?status=' + status + '">' + label + ' chat</a></li></ul>'
    + (extraScript ? '<script>' + extraScript + '<\/script>' : '')
    + '</div>';
}
function fullPage(status, label, extraScript) {
  return '<!DOCTYPE html><html><head><title>Inbox — Goince Live Chat</title>'
    + '<style>/* huge inline css the client used to parse */</style></head><body>'
    + '<nav class="admin-breadcrumb"><a href="/admin">Live Chat</a> / '
    + '<span aria-current="page">Inbox</span></nav>'
    + '<main class="chat-shell" id="chat-main" tabindex="-1">'
    + inboxHtml(status, label, extraScript)
    + '</main></body></html>';
}
function fragmentPage(status, label, extraScript) {
  return '<div data-chat-partial="1" data-title="Inbox — Goince Live Chat" data-crumb="Inbox">'
    + inboxHtml(status, label, extraScript) + '</div>';
}

// Fresh console sitting on History, with a controllable fetch.
function makeConsole(fetchImpl, opts) {
  const navAttempts = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => {
    if (/navigation/i.test(String(e && e.message))) navAttempts.push(String(e.message));
  });
  const dom = new JSDOM(
    '<!DOCTYPE html><html><head><title>Inbox — Goince Live Chat</title></head><body>'
    + '<nav class="admin-breadcrumb"><a href="/admin">Live Chat</a> / '
    + '<span aria-current="page">Inbox</span></nav>'
    + '<main class="chat-shell" id="chat-main" tabindex="-1">'
    + inboxHtml('closed', 'History')
    + '</main></body></html>',
    {
      url: 'https://expert.goince.com/admin?status=closed',
      runScripts: 'dangerously',
      virtualConsole: vc,
      pretendToBeVisual: true,
    });
  const w = dom.window;
  w.scrollTo = () => {};
  w.confirm = () => true;
  if (opts && opts.timeoutMs) w.__chatPartialTimeoutMs = opts.timeoutMs;
  const fetchCalls = [];
  w.fetch = (url, fetchOpts) => {
    fetchCalls.push({ url: String(url), opts: fetchOpts || {} });
    return fetchImpl(String(url), fetchOpts || {});
  };
  const s = w.document.createElement('script');
  s.textContent = footScript;
  w.document.body.appendChild(s);
  const main = w.document.getElementById('chat-main');
  return {
    w, main, fetchCalls, navAttempts,
    tab: (st) => main.querySelector('[data-filter-tab="' + st + '"]'),
    label: () => {
      const li = main.querySelector('#chat-conv-list li');
      return li ? li.getAttribute('data-label') : null;
    },
    loading: () => main.classList.contains('is-partial-loading')
      || main.hasAttribute('aria-busy'),
    clickTab(st) {
      this.tab(st).dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    },
  };
}
const okRes = (html, url) => Promise.resolve({
  ok: true, url: url || '', text: () => Promise.resolve(html),
});
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

(async () => {
  // ---- static: the dim/block is gone, progress bar only ----
  check('CSS: no whole-console dim (opacity .55) on partial loading',
    !/#chat-main\.is-partial-loading\s*\{[^}]*opacity/.test(head));
  check('CSS: partial loading never blocks clicks on #chat-main',
    !/#chat-main\.is-partial-loading\s*\{[^}]*pointer-events:\s*none/.test(head));
  check('CSS: loading is a thin non-blocking progress bar',
    head.includes('#chat-main.is-partial-loading::before')
    && head.includes('chat-partial-progress'));
  check('server: X-Chat-Partial answered with fragment + Vary/no-store',
    serverSrc.includes("req.headers['x-chat-partial'] !== '1'")
    && serverSrc.includes("res.vary('X-Chat-Partial')")
    && serverSrc.includes('chatPartialFragment'));
  check('server: inbox + thread renders go through renderChatPage',
    serverSrc.includes("renderChatPage(req, res, 'conversations'")
    && serverSrc.includes("renderChatPage(req, res, 'conversation'"));

  // ---- server fragment extraction (real exported helper) ----
  const { chatPartialFragment } = require(path.join(root, 'chat-service/server.js'));
  const frag = chatPartialFragment(fullPage('open', 'Active'));
  check('fragment: only #chat-main inner, no head/CSS shell',
    !!frag && frag.includes('data-chat-partial="1"')
    && frag.includes('id="chat-conv-list"')
    && !frag.includes('<style') && !frag.includes('<title>')
    && frag.includes('data-title="Inbox — Goince Live Chat"')
    && frag.includes('data-crumb="Inbox"'));
  check('fragment: garbage input falls back (null -> full page)',
    chatPartialFragment('<html><body>nope</body></html>') === null
    && chatPartialFragment('') === null);

  // ---- History -> Active success (fragment), optimistic tab ----
  {
    const d = deferred();
    const c = makeConsole(() => d.promise);
    c.clickTab('open');
    check('History->Active: tab highlights instantly (optimistic, pre-fetch)',
      c.tab('open').classList.contains('is-context')
      && c.tab('open').getAttribute('aria-current') === 'true'
      && !c.tab('closed').classList.contains('is-context'));
    check('History->Active: old list still readable while loading (no swap yet)',
      c.label() === 'History' && c.loading());
    check('fetch sends X-Chat-Partial + no-store + abort signal',
      c.fetchCalls.length === 1
      && c.fetchCalls[0].opts.headers['X-Chat-Partial'] === '1'
      && c.fetchCalls[0].opts.cache === 'no-store'
      && !!c.fetchCalls[0].opts.signal);
    d.resolve({ ok: true, url: c.fetchCalls[0].url, text: () => Promise.resolve(fragmentPage('open', 'Active', 'window.__pageRan=(window.__pageRan||0)+1;')) });
    await sleep(20);
    check('History->Active: Active list swapped in, URL pushed',
      c.label() === 'Active'
      && c.w.location.href === 'https://expert.goince.com/admin?status=open');
    check('History->Active: dim/aria-busy cleared on success', !c.loading());
    check('History->Active: page script re-ran exactly once', c.w.__pageRan === 1);

  }

  // ---- cached repeat toggle is instant (no second fetch) ----
  {
    const c = makeConsole((url) => okRes(
      fragmentPage(url.includes('closed') ? 'closed' : 'open',
        url.includes('closed') ? 'History' : 'Active'), url));
    c.clickTab('open'); await sleep(20);
    check('cache: first Active fetched + cleared',
      c.label() === 'Active' && !c.loading() && c.fetchCalls.length === 1);
    c.clickTab('closed'); await sleep(20);
    check('cache: History fetched + cleared',
      c.label() === 'History' && !c.loading() && c.fetchCalls.length === 2);
    c.clickTab('open'); await sleep(20);
    check('cache: repeat Active instant from cache (no fetch), cleared',
      c.label() === 'Active' && !c.loading() && c.fetchCalls.length === 2,
      'calls=' + c.fetchCalls.length);
    c.clickTab('closed'); await sleep(20);
    check('cache: repeat History instant from cache, cleared',
      c.label() === 'History' && !c.loading() && c.fetchCalls.length === 2);
  }

  // ---- full-page response (older deploy) still swaps ----
  {
    const c = makeConsole((url) => okRes(fullPage('open', 'Active'), url));
    c.clickTab('open'); await sleep(20);
    check('full-page response: swapped + cleared',
      c.label() === 'Active' && !c.loading());
  }

  // ---- error path: reject / HTTP error / invalid HTML ----
  for (const [name, impl] of [
    ['fetch rejects', () => Promise.reject(new Error('network'))],
    ['HTTP 500', (url) => Promise.resolve({ ok: false, url, text: () => Promise.resolve('err') })],
    ['invalid HTML (no inbox surface)', (url) => okRes('<html><body>oops</body></html>', url)],
    ['login redirect', () => okRes(fullPage('open', 'Active'), 'https://expert.goince.com/admin/login')],
  ]) {
    const c = makeConsole(impl);
    c.clickTab('open'); await sleep(20);
    check('error (' + name + '): dim/aria-busy cleared, fallback navigation attempted',
      !c.loading() && c.navAttempts.length >= 1,
      'loading=' + c.loading() + ' nav=' + c.navAttempts.length);
    check('error (' + name + '): tab highlight restored to History',
      c.tab('closed').classList.contains('is-context'));
  }

  // ---- timeout: hung fetch clears immediately + fallback ----
  {
    const d = deferred();
    const c = makeConsole(() => d.promise, { timeoutMs: 30 });
    c.clickTab('open');
    check('timeout: loading shown while fetch hangs', c.loading());
    await sleep(90);
    check('timeout: dim/aria-busy cleared on timeout + fallback attempted',
      !c.loading() && c.navAttempts.length >= 1,
      'loading=' + c.loading() + ' nav=' + c.navAttempts.length);
    // Late resolution after the fallback decision must not swap.
    d.resolve({ ok: true, url: c.fetchCalls[0].url, text: () => Promise.resolve(fragmentPage('open', 'Active')) });
    await sleep(20);
    check('timeout: late fetch resolution does not swap or re-dim',
      c.label() === 'History' && !c.loading());
  }

  // ---- rapid clicks: superseded fetch cannot swap/clear ----
  {
    const pending = [];
    const c = makeConsole((url) => {
      const d = deferred(); d.url = url; pending.push(d); return d.promise;
    });
    c.clickTab('open'); // Active (pending[0])
    const allLink = c.main.querySelector('.chat-view-row a[href="/admin?view=all"]');
    allLink.dispatchEvent(new c.w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); // pending[1]
    check('rapid: two fetches issued, first aborted',
      pending.length === 2 && c.fetchCalls[0].opts.signal.aborted === true);
    // Newer navigation resolves first.
    pending[1].resolve({ ok: true, url: pending[1].url, text: () => Promise.resolve(fragmentPage('open', 'All')) });
    await sleep(20);
    check('rapid: newer surface wins + cleared',
      c.label() === 'All' && !c.loading());
    // Stale first fetch resolves late: no swap, no re-dim, no nav.
    pending[0].resolve({ ok: true, url: pending[0].url, text: () => Promise.resolve(fragmentPage('open', 'Active')) });
    await sleep(20);
    check('rapid: stale resolution ignored (no swap/dim/fallback)',
      c.label() === 'All' && !c.loading() && c.navAttempts.length === 0);
  }
  {
    // Rapid Active -> History (same as current URL) cancels.
    const d = deferred();
    const c = makeConsole(() => d.promise);
    c.clickTab('open');
    check('rapid cancel: loading while Active in flight', c.loading());
    c.clickTab('closed'); // same-tab: cancel in-flight
    check('rapid cancel: same-tab click clears dim/aria-busy at once',
      !c.loading() && c.tab('closed').classList.contains('is-context'));
    d.resolve({ ok: true, url: c.fetchCalls[0].url, text: () => Promise.resolve(fragmentPage('open', 'Active')) });
    await sleep(20);
    check('rapid cancel: cancelled fetch never swaps',
      c.label() === 'History' && !c.loading() && c.navAttempts.length === 0);
  }

  // ---- same-tab click clears a pre-existing stuck state ----
  {
    const c = makeConsole(() => { throw new Error('must not fetch'); });
    c.main.classList.add('is-partial-loading');
    c.main.setAttribute('aria-busy', 'true');
    c.clickTab('closed'); // already on History
    check('same-tab: stuck dim/aria-busy cleared, no fetch',
      !c.loading() && c.fetchCalls.length === 0);
  }

  // ---- throwing cleanup / page script cannot strand the dim ----
  {
    const c = makeConsole((url) => okRes(
      fragmentPage('open', 'Active', 'throw new Error("page script boom");'), url));
    c.w.__chatPageCleanup = () => { throw new Error('cleanup boom'); };
    c.clickTab('open'); await sleep(20);
    check('throwing cleanup/page script: swap still lands + cleared',
      c.label() === 'Active' && !c.loading());
  }

  // ---- bfcache restore clears ----
  {
    const d = deferred();
    const c = makeConsole(() => d.promise);
    c.clickTab('open');
    const ev = new c.w.Event('pageshow');
    ev.persisted = true;
    c.w.dispatchEvent(ev);
    check('pageshow (bfcache): dim/aria-busy cleared', !c.loading());
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
