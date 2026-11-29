// My Account modal (feat/my-account-modal): donal — "My Account"-e
// click korle jeno onno page-e na jay, same page-e theke open hoye
// jeno login ar sign up korte pare.
//
// Logged-out header-er "My Account" button (desktop), mobile
// drawer-er Login / Sign Up link ar mobile bottom-nav-er Account —
// shob trigger-ei ([data-account-modal]) eki modal khole; href
// (/login / /signup) no-JS fallback hishebe roilo — JS na cholle
// click ager motoi page-e niye jay. Logged-in-e modal markup-i
// render hoy na (views/partials/header.ejs), tai ei IIFE tokhon
// kichhui kore na — profile pill + dropdown ager motoi thake.
//
// Login / Sign Up form duta /login ar /signup page-er form-er
// hubohu copy (eki field/name/action/_csrf) — fetch-e POST hoy
// X-Requested-With: XMLHttpRequest header diye; server AJAX hole
// JSON uttor dey (routes/auth.js — PR #80-er /cart/add-er motoi):
// safal hole eki page reload hoy (header logged-in pill hoye jay,
// user jekhane chhilo sekhanei thake); vul hole error modal-er
// vitorei lal lekha dekhay, kothao navigate hoy na. "Forgot
// password?" asol page-ei jay — oi flow page-i thake. Remember Me
// ar lockout (PR #90: 5 bar / 15 min) server-e ager motoi kaj
// kore — modal shudhu eki POST pathay.
//
// Bondho: ✕ button, Esc, backdrop-e click, Tab kore baire gele
// noy — focus modal-er vitorei thake na, kintu Esc/backdrop/✕-i
// bondher rasta (mega menu / profile dropdown-er motoi). Khulle
// body scroll bondho hoy (shop-drawer-open-er motoi pattern).
// Drawer theke khulle drawer age bondho hoy.
//
// Transition (donal: "sundor transition hobe"): khola/bondho
// CSS-e — backdrop fade + panel halka scale/fade, khola .38s
// norom ease cubic-bezier(.16, 1, .3, 1) keyframe animation
// (backwards fill — prothom frame-i from-state; open-er age
// reflow kore base state commit kora hoy), bondho .25s;
// tab bodol-e pane halka fade/slide (.3s, eki norom ease).
// prefers-reduced-motion-e shob transition/animation none
// (style.css).
//
// Success celebrations (feat/login-signup-success-animations,
// donal: login ar signup-e sundor ovinondon-er transition —
// 2 jaygay 2 rokom): safal login-e shanto "Welcome back!" +
// sonali ring-e aka checkmark (style A, ~1.5s), safal signup-e
// ALADA "Congratulations!" + PR #81-er confetti reuse + bouncy
// pop (style B, ~2.2s) — tarpor eki page reload hoy (header
// logged-in pill hoye jay). Server JSON-e shudhu { ok: true }
// dey, nam dey na — tai login-e nam dekhano hoy na ("Welcome
// back!"-i); signup-e form-e lekha nam-ta (client-side) diye
// "Welcome to Goince, <nam>" dekhano hoy. Reload-ta setTimeout-e
// badha — animation-er CSS na cholleo timer thik-i reload kore;
// animation-er jekono JS vul dhora pore shorashori reload hoy
// (try/catch fallback) — animation kokhono reload atkate pare
// na. prefers-reduced-motion hole animation skip kore shorashori
// reload. Error ager motoi: modal-er vitore lal lekha, kono
// animation/reload noy.
(function () {
  var modal = document.getElementById('account-modal');
  if (!modal) return; // logged-in: modal markup-i nei
  var panel = document.getElementById('account-modal-panel');
  var closeBtn = document.getElementById('account-modal-close');
  var loginForm = document.getElementById('account-modal-login-form');
  var signupForm = document.getElementById('account-modal-signup-form');
  var loginError = document.getElementById('account-modal-login-error');
  var signupError = document.getElementById('account-modal-signup-error');
  var loginTab = document.getElementById('account-modal-tab-login');
  var signupTab = document.getElementById('account-modal-tab-signup');
  var loginPane = document.getElementById('account-modal-pane-login');
  var signupPane = document.getElementById('account-modal-pane-signup');
  var loginEmail = document.getElementById('account-modal-login-email');
  var signupName = document.getElementById('account-modal-signup-name');
  var loginSuccess = document.getElementById('account-success-login');
  var signupSuccess = document.getElementById('account-success-signup');
  var signupNameSpan = document.getElementById('account-success-signup-name');
  if (!panel || !loginForm || !signupForm || !loginPane || !signupPane) return;

  var lastTrigger = null;
  // Login ~1.5s (checkmark aka shesh + ek muhurto), signup ~2.2s
  // (confetti ~2.6s-er vitorei reload — confetti shesh howar agei
  // page bodle jay na, majhamajhi somoye reload hoy).
  var LOGIN_SUCCESS_MS = 1500;
  var SIGNUP_SUCCESS_MS = 2200;

  function showTab(tab) {
    var isLogin = tab !== 'signup';
    if (loginPane) loginPane.hidden = !isLogin;
    if (signupPane) signupPane.hidden = isLogin;
    if (loginTab) loginTab.setAttribute('aria-selected', isLogin ? 'true' : 'false');
    if (signupTab) signupTab.setAttribute('aria-selected', isLogin ? 'false' : 'true');
  }

  function isOpen() { return modal.classList.contains('open'); }

  function open(tab) {
    if (tab) showTab(tab);
    // Drawer theke khulle (mobile Login / Sign Up): drawer age
    // bondho hobe — na hole drawer modal-er pichone khula thakto.
    var drawer = document.getElementById('shop-drawer');
    if (drawer && drawer.classList.contains('open')) {
      var drawerClose = document.getElementById('shop-drawer-close');
      if (drawerClose && drawerClose.click) drawerClose.click();
    }
    // Reflow: .open jog korar age base state (opacity 0, niche +
    // chhoto panel) commit hoye jay — prothom frame-i animation-er
    // shuru, final state-er flash noy (joldi bondho kore abar
    // khulleo eki).
    void modal.offsetWidth;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    if (document.body && document.body.classList) document.body.classList.add('account-modal-open');
    var first = (tab === 'signup' ? signupName : loginEmail);
    if (first && first.focus) first.focus();
  }

  function close(returnFocus) {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    if (document.body && document.body.classList) document.body.classList.remove('account-modal-open');
    if (returnFocus !== false && lastTrigger && lastTrigger.focus) lastTrigger.focus();
  }

  // Shob trigger (desktop button, drawer link, bottom-nav Account)
  // eki modal khole — href-e jawa atkano hoy (no-JS-e href-i kaj kore).
  var triggers = document.querySelectorAll('[data-account-modal]');
  Array.prototype.forEach.call(triggers, function (trigger) {
    trigger.addEventListener('click', function (e) {
      if (e && e.preventDefault) e.preventDefault();
      lastTrigger = trigger;
      open(trigger.getAttribute('data-account-modal') || 'login');
    });
  });

  if (loginTab) loginTab.addEventListener('click', function () { showTab('login'); });
  if (signupTab) signupTab.addEventListener('click', function () { showTab('signup'); });
  if (closeBtn) closeBtn.addEventListener('click', function () { close(true); });
  // Backdrop-e click (modal nije) bondho kore; panel-er vitore
  // click korle bondho hoy na — e.target modal-i hote hobe.
  modal.addEventListener('click', function (e) {
    if (e && e.target === modal) close(true);
  });
  // Esc chaple bondho + focus trigger-e fire (profile dropdown-er motoi).
  document.addEventListener('keydown', function (e) {
    if (e && e.key === 'Escape' && isOpen()) close(true);
  });

  function showError(el, msg) {
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
  }
  function hideError(el) {
    if (!el) return;
    el.textContent = '';
    el.hidden = true;
  }

  function buildBody(form) {
    try {
      var fd = new FormData(form);
      var params = new URLSearchParams();
      fd.forEach(function (v, k) { params.append(k, v); });
      return params.toString();
    } catch (err) {
      return '';
    }
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (err) {
      return false;
    }
  }

  // Safal login/signup: age success animation, tarpor reload.
  // Reload-ta timer-e badha — CSS animation choluk ar na choluk,
  // timer thik somoye reload korbei; ekhane jekono vul hole
  // catch-e shorashori reload (animation kokhono reload atkay
  // na). Modal bondho korleo (Esc/✕/backdrop) timer choltei
  // thake — reload hobei.
  function showSuccess(kind) {
    try {
      if (prefersReducedMotion()) { window.location.reload(); return; }
      var isSignup = kind === 'signup';
      var overlay = isSignup ? signupSuccess : loginSuccess;
      var other = isSignup ? loginSuccess : signupSuccess;
      if (!overlay) { window.location.reload(); return; }
      // Signup-e form-e lekha prothom nam-ta shuveccha-y boshe
      // (server nam pathay na — notun API noy, form-er value-i).
      // textContent-e bosano — HTML hishebe noy, tai nirapod.
      if (isSignup && signupNameSpan && signupName) {
        var first = (signupName.value || '').trim().split(/\s+/)[0];
        if (first) signupNameSpan.textContent = ', ' + first;
      }
      if (panel) panel.hidden = true;
      if (other) other.hidden = true;
      overlay.hidden = false;
      if (overlay.classList) overlay.classList.add('show');
      var delay = isSignup ? SIGNUP_SUCCESS_MS : LOGIN_SUCCESS_MS;
      if (typeof setTimeout === 'function') {
        setTimeout(function () { window.location.reload(); }, delay);
      } else {
        window.location.reload();
      }
    } catch (err) {
      try { window.location.reload(); } catch (e2) { /* ignore */ }
    }
  }

  function bindForm(form, errorEl, kind) {
    form.addEventListener('submit', function (e) {
      // fetch na thakle (khub purono browser): normal full-page
      // POST hobe — server ager motoi render/redirect korbe.
      if (!window.fetch) return;
      if (e && e.preventDefault) e.preventDefault();
      hideError(errorEl);
      var btn = form.querySelector ? form.querySelector('button[type="submit"]') : null;
      if (btn) btn.disabled = true;
      window.fetch(form.getAttribute('action') || '', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          'Accept': 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: buildBody(form),
        credentials: 'same-origin'
      }).then(function (res) {
        return res.json().then(function (data) {
          return { ok: res.ok, data: data };
        }).catch(function () {
          return { ok: res.ok, data: null };
        });
      }).then(function (r) {
        if (r.ok && r.data && r.data.ok) {
          // Safal login/signup: age success animation (login-e
          // "Welcome back!" checkmark, signup-e ALADA
          // "Congratulations!" confetti), tarpor EKI page reload —
          // header ekhon logged-in profile pill dekhabe, user
          // jekhane chhilo sekhanei thakbe (/account-e navigate
          // noy). showSuccess-er vitorei reload hoy (timer ba
          // fallback).
          showSuccess(kind);
          return;
        }
        showError(errorEl, (r.data && r.data.error) || 'Something went wrong, please try again.');
        if (btn) btn.disabled = false;
      }).catch(function () {
        showError(errorEl, 'Could not reach the shop. Please check your connection and try again.');
        if (btn) btn.disabled = false;
      });
    });
  }
  bindForm(loginForm, loginError, 'login');
  bindForm(signupForm, signupError, 'signup');
})();
