// My Account modal (feat/my-account-modal): donal — "My Account"-e
// click korle jeno onno page-e na jay, same page-e theke open hoye
// jeno login ar sign up korte pare. Plus donal-er porer kotha:
// "sundor transition hobe" — backdrop fade + panel scale/fade,
// ~0.3s spring ease, tab bodol-e halka fade/slide, reduced-motion-e
// kono animation noy.
//
// Checks: EJS renders (logged-out modal markup + fields + CSRF,
// logged-in: no modal, profile pill unchanged), CSS (z-index above
// drawer/side-cart/WhatsApp, transition timing + spring, tab
// keyframes, reduced-motion), the REAL account-modal.js IIFE in a
// stubbed DOM (vm sandbox — no jsdom in node_modules): open on
// trigger click without navigating, tabs, close via x / Esc /
// backdrop (but not panel click), fetch submit — error inline +
// no navigation, success reloads the CURRENT page, button
// disabled while pending, no-fetch fallback submits normally;
// routes/auth.js JSON branches (login + signup) with the normal
// form-POST behaviour intact; PR #76/#78 button label, hover
// colours and theme-toggle placement untouched.
//
// Run:  node scripts/test-my-account-modal.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const vm = require('vm');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
const headerEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'header.ejs'), 'utf8');
const footerEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'footer.ejs'), 'utf8');
const modalJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'account-modal.js'), 'utf8');
const authJs = fs.readFileSync(path.join(__dirname, '..', 'routes', 'auth.js'), 'utf8');
const renderFile = util.promisify(ejs.renderFile);
const headerPath = path.join(__dirname, '..', 'views', 'partials', 'header.ejs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function ruleBody(topCss, selector) {
  const i = topCss.indexOf(selector);
  if (i < 0) return null;
  const open = topCss.indexOf('{', i);
  if (open < 0) return null;
  let d = 0;
  for (let j = open; j < topCss.length; j++) {
    if (topCss[j] === '{') d++;
    if (topCss[j] === '}') { d--; if (d === 0) return topCss.slice(open + 1, j); }
  }
  return null;
}
function zIndexOf(selector) {
  const body = ruleBody(css, selector);
  if (!body) return null;
  const m = body.match(/z-index:\s*(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}
function reducedMotionBlock() {
  const i = css.indexOf('@media (prefers-reduced-motion: reduce)');
  if (i < 0) return '';
  // The shop-header reduced-motion block runs until the next
  // top-level comment/section after it — take a generous slice
  // and only assert the modal selectors sit inside it.
  return css.slice(i, i + 9000);
}
function navBlock(html) {
  const a = html.indexOf('<nav class="main-nav">');
  const b = a < 0 ? -1 : html.indexOf('</nav>', a);
  return a < 0 || b < 0 ? '' : html.slice(a, b);
}
function inOrder(html, pieces) {
  let lastIdx = -1;
  for (const piece of pieces) {
    const i = html.indexOf(piece);
    if (i < 0 || i < lastIdx) return false;
    lastIdx = i;
  }
  return true;
}

// ---------- Stub DOM (same shape as test-header-account-menu.js) ----------
function makeStubEl(name) {
  const el = {
    _name: name,
    _classes: new Set(),
    _attrs: {},
    _handlers: {},
    _focused: false,
    _clicked: false,
    hidden: false,
    textContent: '',
    disabled: false,
    value: '',
    classList: {
      add(c) { el._classes.add(c); },
      remove(c) { el._classes.delete(c); },
      toggle(c, f) {
        if (f === undefined) { if (el._classes.has(c)) { el._classes.delete(c); return false; } el._classes.add(c); return true; }
        if (f) el._classes.add(c); else el._classes.delete(c);
        return !!f;
      },
      contains(c) { return el._classes.has(c); },
    },
    setAttribute(k, v) { el._attrs[k] = String(v); },
    getAttribute(k) { return el._attrs[k] === undefined ? null : el._attrs[k]; },
    addEventListener(type, fn) { (el._handlers[type] = el._handlers[type] || []).push(fn); },
    fire(type, ev) { (el._handlers[type] || []).forEach((fn) => fn(ev || {})); },
    focus() { el._focused = true; },
    click() { el._clicked = true; el.fire('click', { target: el, preventDefault() {} }); },
    contains(target) { return target === el || (el._inside || []).includes(target); },
    querySelector() { return null; },
  };
  return el;
}

function makeEvent() {
  const ev = { prevented: false, target: null, preventDefault() { ev.prevented = true; } };
  return ev;
}

const flush = async (n) => {
  for (let i = 0; i < (n || 3); i++) await new Promise((r) => setImmediate(r));
};

// One fresh stubbed-DOM scenario per run: the IIFE binds once at load.
function runScenario(opts) {
  const o = opts || {};
  const modal = makeStubEl('modal');
  const panel = makeStubEl('panel');
  const closeBtn = makeStubEl('closeBtn');
  const loginForm = makeStubEl('loginForm');
  const signupForm = makeStubEl('signupForm');
  const loginError = makeStubEl('loginError');
  const signupError = makeStubEl('signupError');
  const loginTab = makeStubEl('loginTab');
  const signupTab = makeStubEl('signupTab');
  const loginPane = makeStubEl('loginPane');
  const signupPane = makeStubEl('signupPane');
  const loginEmail = makeStubEl('loginEmail');
  const signupName = makeStubEl('signupName');
  const drawer = makeStubEl('drawer');
  const drawerClose = makeStubEl('drawerClose');
  const bodyEl = makeStubEl('body');
  modal.setAttribute('aria-hidden', 'true');
  loginTab.setAttribute('aria-selected', 'true');
  signupTab.setAttribute('aria-selected', 'false');
  signupPane.hidden = true;
  loginError.hidden = true;
  signupError.hidden = true;

  function makeTrigger(name, tab) {
    const t = makeStubEl(name);
    t.setAttribute('data-account-modal', tab);
    return t;
  }
  const desktopBtn = makeTrigger('desktopBtn', 'login');
  const drawerLogin = makeTrigger('drawerLogin', 'login');
  const drawerSignup = makeTrigger('drawerSignup', 'signup');
  const bottomNav = makeTrigger('bottomNav', 'login');
  const triggers = [desktopBtn, drawerLogin, drawerSignup, bottomNav];

  function makeFormEl(form, action, fields) {
    form.setAttribute('action', action);
    form._fields = fields;
    const submitBtn = makeStubEl(form._name + '-submit');
    form.querySelector = (sel) => (String(sel).includes('submit') ? submitBtn : null);
    form._submitBtn = submitBtn;
    return form;
  }
  makeFormEl(loginForm, '/login', [
    { name: '_csrf', value: 'tok123', type: 'hidden', checked: false },
    { name: 'email', value: 'rohim@example.com', type: 'email', checked: false },
    { name: 'password', value: 'secret123', type: 'password', checked: false },
    { name: 'remember_me', value: '1', type: 'checkbox', checked: true },
  ]);
  makeFormEl(signupForm, '/signup', [
    { name: '_csrf', value: 'tok123', type: 'hidden', checked: false },
    { name: 'name', value: 'Rohim', type: 'text', checked: false },
    { name: 'email', value: 'new@example.com', type: 'email', checked: false },
    { name: 'phone', value: '01711111111', type: 'text', checked: false },
    { name: 'password', value: 'secret123', type: 'password', checked: false },
  ]);

  const fetchCalls = [];
  let fetchImpl = o.fetchImpl || null;
  let reloadCount = 0;
  let locationHref = 'https://goince.com/product/7';
  const docHandlers = {};
  // FormData stub: reads the stub form's _fields (unchecked
  // checkboxes are left out, like a real FormData).
  class StubFormData {
    constructor(form) {
      this._pairs = (form._fields || [])
        .filter((f) => f.type !== 'checkbox' || f.checked)
        .map((f) => [f.name, f.value]);
    }
    forEach(cb) { this._pairs.forEach(([k, v]) => cb(v, k)); }
  }
  const sandbox = {
    document: {
      getElementById(id) {
        return {
          'account-modal': modal, 'account-modal-panel': panel,
          'account-modal-close': closeBtn,
          'account-modal-login-form': loginForm, 'account-modal-signup-form': signupForm,
          'account-modal-login-error': loginError, 'account-modal-signup-error': signupError,
          'account-modal-tab-login': loginTab, 'account-modal-tab-signup': signupTab,
          'account-modal-pane-login': loginPane, 'account-modal-pane-signup': signupPane,
          'account-modal-login-email': loginEmail, 'account-modal-signup-name': signupName,
          'shop-drawer': drawer, 'shop-drawer-close': drawerClose,
        }[id] || null;
      },
      querySelectorAll(sel) {
        if (sel === '[data-account-modal]') return triggers;
        return [];
      },
      addEventListener(type, fn) { (docHandlers[type] = docHandlers[type] || []).push(fn); },
      body: bodyEl,
    },
    window: {
      location: {
        get href() { return locationHref; },
        reload() { reloadCount++; },
      },
    },
    FormData: StubFormData,
    URLSearchParams,
  };
  if (o.withFetch !== false) {
    sandbox.window.fetch = function (url, init) {
      fetchCalls.push({ url, init });
      if (fetchImpl) return fetchImpl(url, init);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
    };
  }
  vm.runInNewContext(modalJs, sandbox);
  const fireDoc = (type, e) => { (docHandlers[type] || []).forEach((fn) => fn(e || {})); };
  return {
    modal, panel, closeBtn, loginForm, signupForm, loginError, signupError,
    loginTab, signupTab, loginPane, signupPane, loginEmail, signupName,
    drawer, drawerClose, bodyEl, desktopBtn, drawerLogin, drawerSignup, bottomNav,
    fetchCalls, setFetchImpl(fn) { fetchImpl = fn; },
    reloadCount: () => reloadCount,
    locationHref: () => locationHref,
    isOpen: () => modal.classList.contains('open'),
    ariaHidden: () => modal.getAttribute('aria-hidden'),
    clickTrigger(t) { const ev = makeEvent(); ev.target = t; t.fire('click', ev); return ev; },
    clickTab(t) { t.fire('click', makeEvent()); },
    clickClose() { closeBtn.fire('click', makeEvent()); },
    clickBackdrop() { modal.fire('click', { target: modal, preventDefault() {} }); },
    clickPanel() { modal.fire('click', { target: panel, preventDefault() {} }); },
    pressEsc() { fireDoc('keydown', { key: 'Escape' }); },
    async submit(form) { const ev = makeEvent(); form.fire('submit', ev); await flush(4); return ev; },
  };
}

function jsonRes(status, data) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(data) });
}

(async () => {
  console.log('My Account modal (feat/my-account-modal) checks:');

  // ---------- 1. Header source ----------
  check('header source: "My Account" button keeps href /login (no-JS fallback) + modal trigger',
    /<a[^>]*href="\/login"[^>]*class="btn-nav-solid"[^>]*id="shop-my-account-btn"[^>]*data-account-modal="login"[^>]*>My Account<\/a>/.test(headerEjs));
  check('header source: modal markup exists (dialog, labelled, hidden from AT until opened)',
    headerEjs.includes('id="account-modal"') && headerEjs.includes('role="dialog"') && headerEjs.includes('aria-modal="true"')
    && headerEjs.includes('aria-labelledby="account-modal-title"') && headerEjs.includes('aria-hidden="true"'));
  check('header source: modal only renders logged-out (inside if (!userName))',
    headerEjs.indexOf('id="account-modal"') > headerEjs.indexOf('if (!userName)'));
  check('header source: Login + Sign Up tabs (tablist, aria-selected, labelled panes)',
    headerEjs.includes('role="tablist"') && headerEjs.includes('id="account-modal-tab-login"')
    && headerEjs.includes('id="account-modal-tab-signup"') && headerEjs.includes('data-account-tab="login"')
    && headerEjs.includes('data-account-tab="signup"') && headerEjs.includes('aria-selected="true"')
    && headerEjs.includes('id="account-modal-pane-login"') && headerEjs.includes('id="account-modal-pane-signup"'));
  check('header source: login form mirrors /login page (action, email, password, remember_me, forgot link)',
    headerEjs.includes('id="account-modal-login-form"') && headerEjs.includes('action="/login"')
    && headerEjs.includes('name="email"') && headerEjs.includes('name="password"')
    && headerEjs.includes('name="remember_me"') && headerEjs.includes('href="/forgot-password"'));
  check('header source: signup form mirrors /signup page (action, name, email, phone, password minlength 6)',
    headerEjs.includes('id="account-modal-signup-form"') && headerEjs.includes('action="/signup"')
    && headerEjs.includes('name="name"') && headerEjs.includes('name="phone"')
    && headerEjs.includes('minlength="6"'));
  check('header source: both modal forms carry the CSRF hidden field',
    (headerEjs.match(/include\('csrf-field'\)/g) || []).length >= 2
    || (headerEjs.split('account-modal-login-form')[1] || '').includes("include('csrf-field')")
    && (headerEjs.split('account-modal-signup-form')[1] || '').includes("include('csrf-field')"));
  check('header source: inline error slots exist per form (role=alert, hidden until used)',
    headerEjs.includes('id="account-modal-login-error"') && headerEjs.includes('id="account-modal-signup-error"')
    && headerEjs.includes('role="alert"'));
  check('header source: drawer Login / Sign Up keep hrefs, gain the modal trigger',
    headerEjs.includes('href="/login" class="shop-drawer-link" data-account-modal="login"')
    && headerEjs.includes('href="/signup" class="shop-drawer-link" data-account-modal="signup"'));
  check('footer source: account-modal.js is loaded after mega-menu.js',
    footerEjs.indexOf('/js/account-modal.js') > footerEjs.indexOf('/js/mega-menu.js'));
  check('footer source: mobile bottom-nav Account (logged-out) opens the modal, href /login stays',
    footerEjs.includes('href="/login" class="mobile-nav-item" data-account-modal="login"'));

  // ---------- 2. CSS: stacking + beautiful transition ----------
  check('css: modal overlay sits above the mini-cart drawer (z 1300 > 1001)',
    zIndexOf('.account-modal') === 1300 && zIndexOf('.account-modal') > zIndexOf('.mini-cart-drawer'));
  check('css: modal overlay sits above side-cart tab (600) + WhatsApp float (999) + cart toast (1100)',
    zIndexOf('.account-modal') > zIndexOf('.side-cart')
    && zIndexOf('.account-modal') > zIndexOf('.whatsapp-float')
    && zIndexOf('.account-modal') > zIndexOf('.cart-toast'));
  const overlayBody = ruleBody(css, '.account-modal');
  check('css: backdrop fades .3s (visibility delayed so the fade-out finishes before hiding)',
    !!overlayBody && /transition:\s*opacity\s*\.3s\s*ease,\s*visibility\s*0s\s*linear\s*\.3s/.test(overlayBody));
  const panelBody = ruleBody(css, '.account-modal-panel');
  check('css: panel starts small + low + transparent (scale .96, translate 12px, opacity 0)',
    !!panelBody && /scale:\s*\.96/.test(panelBody) && /translate:\s*0\s*12px/.test(panelBody) && /opacity:\s*0/.test(panelBody));
  check('css: panel close transition is .25s ease (quick, no spring on the way out)',
    !!panelBody && /transition:[^;]*opacity\s*\.25s\s*ease/.test(panelBody));
  const panelOpenBody = ruleBody(css, '.account-modal.open .account-modal-panel');
  check('css: panel opens .32s with the PR #64 spring ease (cubic-bezier .22, 1.25, .36, 1)',
    !!panelOpenBody && /\.32s\s*cubic-bezier\(\.22,\s*1\.25,\s*\.36,\s*1\)/.test(panelOpenBody)
    && /opacity:\s*1/.test(panelOpenBody) && /scale:\s*1/.test(panelOpenBody));
  check('css: tab switch animates (pane keyframes: fade + 6px slide, .25s ease)',
    /@keyframes account-modal-pane-in\s*\{[^}]*opacity:\s*0[^}]*transform:\s*translateY\(6px\)/.test(css)
    && /\.account-modal-pane\s*\{[^}]*animation:\s*account-modal-pane-in\s*\.25s\s*ease/.test(css));
  check('css: panel uses the shop palette (surface bg, border, navy shadow) — no new page colour',
    !!panelBody && /background:\s*var\(--surface\)/.test(panelBody) && /border:\s*1px\s*solid\s*var\(--border\)/.test(panelBody));
  const rm = reducedMotionBlock();
  check('css: reduced-motion disables the modal open/close transitions',
    rm.includes('.account-modal') && /transition:\s*none/.test(rm));
  check('css: reduced-motion disables the tab-pane animation',
    rm.includes('.account-modal-pane') && /animation:\s*none/.test(rm));
  check('css: PR #78 My Account hover untouched (purple #7c3aed + magenta #db2777, .5s sweep)',
    css.includes('#7c3aed') && css.includes('#db2777')
    && /transition:\s*transform\s*\.5s\s*cubic-bezier\(\.22,\s*1\.25,\s*\.36,\s*1\)/.test(css));

  // ---------- 3. routes/auth.js: AJAX JSON branches ----------
  const loginPost = authJs.slice(authJs.indexOf("router.post('/login'"), authJs.indexOf("router.get('/logout'"));
  const signupPost = authJs.slice(authJs.indexOf("router.post('/signup'"), authJs.indexOf("router.get('/login'"));
  check('auth.js: POST /login has an AJAX branch (X-Requested-With → JSON {ok} / {ok:false, error})',
    loginPost.includes("req.get('X-Requested-With') === 'XMLHttpRequest'")
    && loginPost.includes('res.json({ ok: true })') && loginPost.includes('json({ ok: false, error: message })'));
  check('auth.js: POST /login AJAX errors keep distinct statuses (400 validation, 401 wrong password, 403 blocked, 423 locked)',
    loginPost.includes('fail(400,') && loginPost.includes('fail(401,') && loginPost.includes('fail(403,') && loginPost.includes('fail(423,'));
  check('auth.js: POST /login normal form-POST behaviour intact (render + redirect /)',
    loginPost.includes("res.render('auth/login'") && loginPost.includes("res.redirect('/')"));
  check('auth.js: POST /signup has an AJAX branch (X-Requested-With → JSON {ok} / {ok:false, error})',
    signupPost.includes("req.get('X-Requested-With') === 'XMLHttpRequest'")
    && signupPost.includes('res.json({ ok: true })') && signupPost.includes('json({ ok: false, error: message })'));
  check('auth.js: POST /signup AJAX errors keep distinct statuses (400 validation, 409 duplicate email)',
    signupPost.includes('fail(400,') && signupPost.includes('fail(409,'));
  check('auth.js: POST /signup normal form-POST behaviour intact (render + redirect /)',
    signupPost.includes("res.render('auth/signup'") && signupPost.includes("res.redirect('/')"));
  check('auth.js: lockout + Remember Me logic untouched in POST /login',
    loginPost.includes('isAccountLocked') && loginPost.includes('nextFailedLoginState')
    && loginPost.includes('req.body.remember_me'));

  // ---------- 4. Header renders (EJS) ----------
  const twoCats = [
    { id: 8, name: 'Home Appliances', totalProductCount: 3, image_url: '', children: [
      { id: 10, name: 'Kitchen', totalProductCount: 1, children: [] },
    ] },
    { id: 9, name: 'Winter Collection', totalProductCount: 1, image_url: '', children: [] },
  ];
  async function renderHeader(locals) {
    return renderFile(headerPath, Object.assign({
      siteName: 'Goince', siteSettings: {}, cartCount: 0, search: '',
      menuCategories: twoCats, assetUrl: (p) => p, csrfToken: 'tok123',
    }, locals));
  }
  let outHtml = '';
  let inHtml = '';
  try { outHtml = await renderHeader({ userName: '' }); }
  catch (e) { check('header renders logged-out (EJS)', false, String(e && e.message)); }
  try { inHtml = await renderHeader({ userName: 'Rohim', userEmail: 'rohim@example.com', userPhotoUrl: null }); }
  catch (e) { check('header renders logged-in (EJS)', false, String(e && e.message)); }

  if (outHtml) {
    const nav = navBlock(outHtml);
    check('render logged-out: modal present with both forms + CSRF token value in each',
      outHtml.includes('id="account-modal"') && outHtml.includes('id="account-modal-login-form"')
      && outHtml.includes('id="account-modal-signup-form"')
      && (outHtml.match(/name="_csrf" value="tok123"/g) || []).length >= 2);
    check('render logged-out: login tab selected, login pane visible, signup pane hidden',
      outHtml.includes('id="account-modal-tab-login" role="tab" aria-selected="true"')
      && outHtml.includes('id="account-modal-pane-signup" role="tabpanel" aria-labelledby="account-modal-tab-signup" hidden'));
    check('render logged-out: modal login form has Remember Me + Forgot Password link',
      outHtml.includes('name="remember_me"') && outHtml.includes('href="/forgot-password"'));
    check('render logged-out: theme toggle still immediately before the account button (account last in nav)',
      inOrder(nav, ['class="theme-toggle-btn"', 'id="shop-my-account-btn"'])
      && nav.trimEnd().endsWith('My Account</a>'));
    check('render logged-out: exactly ONE account button in the nav, label still "My Account"',
      (nav.match(/btn-nav-solid/g) || []).length === 1 && nav.includes('>My Account</a>'));
    check('render logged-out: no profile pill, no profile menu',
      !nav.includes('shop-profile-btn') && !nav.includes('shop-profile-menu'));
  }
  if (inHtml) {
    check('render logged-in: NO modal markup at all (logged-in header unchanged)',
      !inHtml.includes('account-modal') && !inHtml.includes('data-account-modal'));
    check('render logged-in: profile pill + dropdown still present',
      inHtml.includes('id="shop-profile-btn"') && inHtml.includes('id="shop-profile-menu"')
      && inHtml.includes('My Profile') && inHtml.includes('My Orders'));
  }

  // ---------- 5. Modal IIFE behaviour (real code, stubbed DOM) ----------
  check('modal JS: uses location.reload on success (stays on the current page, no /account navigation)',
    modalJs.includes('window.location.reload()') && !modalJs.includes("location.href = '/account'") && !modalJs.includes('location.assign'));
  check('modal JS: fetch sends X-Requested-With + form body (CSRF hidden field travels in the body)',
    modalJs.includes("'X-Requested-With': 'XMLHttpRequest'") && modalJs.includes('new FormData(form)'));
  check('modal JS: backdrop click only closes when the click target IS the overlay (panel clicks stay open)',
    modalJs.includes('e.target === modal'));
  check('modal JS: Esc closes it, close returns focus to the trigger',
    modalJs.includes("e.key === 'Escape'") && modalJs.includes('lastTrigger.focus'));

  let sc = runScenario();
  check('behaviour: starts closed (no .open, aria-hidden true, body scroll free)',
    !sc.isOpen() && sc.ariaHidden() === 'true' && !sc.bodyEl.classList.contains('account-modal-open'));
  const openEv = sc.clickTrigger(sc.desktopBtn);
  check('behaviour: desktop "My Account" click opens the modal and does NOT navigate (preventDefault)',
    sc.isOpen() && openEv.prevented && sc.ariaHidden() === 'false');
  check('behaviour: opening locks body scroll + focuses the login email field',
    sc.bodyEl.classList.contains('account-modal-open') && sc.loginEmail._focused);
  check('behaviour: opening defaults to the Login tab (login pane shown, signup hidden)',
    !sc.loginPane.hidden && sc.signupPane.hidden
    && sc.loginTab.getAttribute('aria-selected') === 'true'
    && sc.signupTab.getAttribute('aria-selected') === 'false');
  sc.clickTab(sc.signupTab);
  check('behaviour: Sign Up tab switches panes + aria-selected flips',
    sc.loginPane.hidden && !sc.signupPane.hidden
    && sc.loginTab.getAttribute('aria-selected') === 'false'
    && sc.signupTab.getAttribute('aria-selected') === 'true');
  sc.clickTab(sc.loginTab);
  check('behaviour: Login tab switches back',
    !sc.loginPane.hidden && sc.signupPane.hidden
    && sc.loginTab.getAttribute('aria-selected') === 'true');
  sc.clickPanel();
  check('behaviour: clicking INSIDE the panel does NOT close it', sc.isOpen());
  sc.clickBackdrop();
  check('behaviour: clicking the backdrop closes it + frees body scroll',
    !sc.isOpen() && sc.ariaHidden() === 'true' && !sc.bodyEl.classList.contains('account-modal-open'));
  check('behaviour: closing returns focus to the trigger that opened it', sc.desktopBtn._focused);

  sc = runScenario();
  sc.clickTrigger(sc.desktopBtn);
  sc.clickClose();
  check('behaviour: ✕ button closes it', !sc.isOpen());

  sc = runScenario();
  sc.clickTrigger(sc.desktopBtn);
  sc.pressEsc();
  check('behaviour: Esc closes it + focus returns to the trigger', !sc.isOpen() && sc.desktopBtn._focused);

  sc = runScenario();
  sc.drawer.classList.add('open');
  sc.clickTrigger(sc.drawerSignup);
  check('behaviour: drawer Sign Up opens the modal ON the Sign Up tab',
    sc.isOpen() && sc.signupPane.hidden === false && sc.loginPane.hidden === true);
  check('behaviour: opening from the drawer closes the drawer first', sc.drawerClose._clicked);

  sc = runScenario();
  sc.clickTrigger(sc.bottomNav);
  check('behaviour: mobile bottom-nav Account opens the modal (Login tab)', sc.isOpen() && !sc.loginPane.hidden);

  // ---------- 6. Submit: fetch behaviour ----------
  sc = runScenario();
  sc.clickTrigger(sc.desktopBtn);
  sc.setFetchImpl((url) => jsonRes(401, { ok: false, error: 'Incorrect email or password.' }));
  const loginEv = await sc.submit(sc.loginForm);
  check('submit: failed login shows the error INSIDE the modal (role=alert slot, unhidden)',
    sc.loginError.textContent === 'Incorrect email or password.' && sc.loginError.hidden === false);
  check('submit: failed login does NOT reload / navigate (stays on the page)',
    sc.reloadCount() === 0 && sc.locationHref() === 'https://goince.com/product/7');
  check('submit: failed login re-enables the submit button', sc.loginForm._submitBtn.disabled === false);
  check('submit: failed login preventDefaults the form (no full-page POST)', loginEv.prevented);
  check('submit: login fetch POSTs to /login with X-Requested-With + CSRF + fields in the body',
    sc.fetchCalls.length === 1 && sc.fetchCalls[0].url === '/login'
    && sc.fetchCalls[0].init.method === 'POST'
    && sc.fetchCalls[0].init.headers['X-Requested-With'] === 'XMLHttpRequest'
    && sc.fetchCalls[0].init.body.includes('_csrf=tok123')
    && sc.fetchCalls[0].init.body.includes('email=rohim%40example.com')
    && sc.fetchCalls[0].init.body.includes('remember_me=1'));

  sc = runScenario();
  sc.clickTrigger(sc.desktopBtn);
  await sc.submit(sc.loginForm);
  check('submit: successful login reloads the CURRENT page (reload called, URL unchanged)',
    sc.reloadCount() === 1 && sc.locationHref() === 'https://goince.com/product/7');

  sc = runScenario();
  sc.clickTrigger(sc.drawerSignup);
  sc.setFetchImpl((url) => jsonRes(409, { ok: false, error: 'An account with this email already exists. Please login.' }));
  await sc.submit(sc.signupForm);
  check('submit: signup error (email exists) shows inline, no reload',
    sc.signupError.textContent === 'An account with this email already exists. Please login.'
    && sc.signupError.hidden === false && sc.reloadCount() === 0);
  check('submit: signup fetch POSTs to /signup with the signup fields',
    sc.fetchCalls.length === 1 && sc.fetchCalls[0].url === '/signup'
    && sc.fetchCalls[0].init.body.includes('name=Rohim')
    && sc.fetchCalls[0].init.body.includes('phone=01711111111'));

  sc = runScenario();
  sc.clickTrigger(sc.drawerSignup);
  await sc.submit(sc.signupForm);
  check('submit: successful signup reloads the CURRENT page', sc.reloadCount() === 1);

  // Button disabled while the request is in flight.
  sc = runScenario();
  let releaseFetch;
  sc.setFetchImpl(() => new Promise((resolve) => { releaseFetch = resolve; }));
  sc.clickTrigger(sc.desktopBtn);
  const pendingEv = makeEvent();
  sc.loginForm.fire('submit', pendingEv);
  await flush(2);
  check('submit: submit button is disabled while the request is pending',
    sc.loginForm._submitBtn.disabled === true);
  releaseFetch({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
  await flush(4);
  check('submit: pending request resolving OK reloads the page', sc.reloadCount() === 1);

  // Network failure → inline error, no navigation.
  sc = runScenario();
  sc.setFetchImpl(() => Promise.reject(new Error('offline')));
  sc.clickTrigger(sc.desktopBtn);
  await sc.submit(sc.loginForm);
  check('submit: network failure shows an inline error, no reload',
    sc.loginError.hidden === false && /Could not reach the shop/.test(sc.loginError.textContent)
    && sc.reloadCount() === 0);

  // No fetch (very old browser): the form submits normally.
  sc = runScenario({ withFetch: false });
  const plainEv = await sc.submit(sc.loginForm);
  check('submit: without fetch the form submits normally (no preventDefault — server full-page POST)',
    plainEv.prevented === false && sc.reloadCount() === 0);

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
