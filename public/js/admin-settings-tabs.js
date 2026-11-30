// Admin Settings tabs (fix/settings-organized-tabs): the Settings page
// is one <form> split into seven tab panels — Shop, Payments, Checkout,
// Customers, Delivery, Messages, System — with one panel visible at a
// time. No-JS fallback: panels are visible in plain HTML/CSS by default
// and are hidden ONLY once this script adds .settings-tabs--js to the
// container, so with JavaScript off every panel shows and the single
// Save button still saves everything. The active tab is remembered in
// the URL hash (#tab=payments) so refresh and back-button keep the tab;
// localStorage is deliberately NOT used (the hash is shareable).
// Defensive IIFE in the repo's style: never throws, no-ops when the
// markup is missing (e.g. a permission-trimmed page).
(function () {
  'use strict';
  try {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    var container = document.getElementById('settings-tabs');
    if (!container) return;
    var tabs = container.querySelectorAll('[data-settings-tab]');
    var panels = container.querySelectorAll('[data-settings-panel]');
    if (!tabs || !tabs.length || !panels || !panels.length) return;

    var DEFAULT_TAB = 'shop';
    var ids = [];
    var i;
    for (i = 0; i < tabs.length; i++) {
      var tabId = tabs[i].getAttribute('data-settings-tab');
      if (tabId && ids.indexOf(tabId) === -1) ids.push(tabId);
    }
    if (!ids.length) return;

    var current = DEFAULT_TAB;

    function tabFromHash() {
      var hash = '';
      try {
        hash = window.location && window.location.hash ? window.location.hash : '';
      } catch (e) { hash = ''; }
      var m = hash.match(/#tab=([A-Za-z0-9_-]+)/);
      if (m && ids.indexOf(m[1]) !== -1) return m[1];
      return DEFAULT_TAB;
    }

    function tabEl(id) {
      for (var j = 0; j < tabs.length; j++) {
        if (tabs[j].getAttribute('data-settings-tab') === id) return tabs[j];
      }
      return null;
    }

    // Switch the visible panel. updateHash writes the hash with
    // replaceState, which never scrolls the page (unlike setting
    // location.hash or following an anchor).
    function activate(id, updateHash) {
      if (ids.indexOf(id) === -1) id = DEFAULT_TAB;
      current = id;
      var j;
      for (j = 0; j < tabs.length; j++) {
        tabs[j].setAttribute('aria-selected', tabs[j].getAttribute('data-settings-tab') === id ? 'true' : 'false');
      }
      for (j = 0; j < panels.length; j++) {
        panels[j].classList.toggle('is-active', panels[j].getAttribute('data-settings-panel') === id);
      }
      if (updateHash) {
        try {
          if (window.history && typeof window.history.replaceState === 'function') {
            window.history.replaceState(null, '', '#tab=' + id);
          }
        } catch (e) { /* hash is a nicety — a failed write must not break the tab */ }
      }
      return id;
    }

    for (i = 0; i < tabs.length; i++) {
      (function (tab) {
        var id = tab.getAttribute('data-settings-tab');
        tab.addEventListener('click', function () { activate(id, true); });
        // Arrow keys move between tabs (Enter/Space already fire a
        // click on a real <button>); focus follows the new tab.
        tab.addEventListener('keydown', function (ev) {
          if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
          var at = ids.indexOf(current);
          var next = ev.key === 'ArrowRight'
            ? ids[(at + 1) % ids.length]
            : ids[(at - 1 + ids.length) % ids.length];
          activate(next, true);
          var nextTab = tabEl(next);
          if (nextTab && typeof nextTab.focus === 'function') nextTab.focus();
          if (ev.preventDefault) ev.preventDefault();
        });
      })(tabs[i]);
    }

    // Back/forward buttons change the hash — follow it.
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', function () { activate(tabFromHash(), false); });
    }

    container.classList.add('settings-tabs--js');
    activate(tabFromHash(), false);
  } catch (e) {
    /* Tabs are progressive enhancement — a failure here must never
       break the Settings form. Without the JS class every panel
       stays visible and the form saves as before. */
  }
})();
