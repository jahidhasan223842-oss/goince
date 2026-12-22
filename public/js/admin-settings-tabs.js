// Admin Settings tabs (fix/settings-save-simplify + fix/settings-tabs-separate-again):
// the Settings page is one <form> split into seven tab panels — Shop,
// Payments, Checkout, Customers, Delivery, Messages, System — with
// one panel visible at a time. (PR #137 merged Checkout and Delivery
// into Payments; donal asked for them back as their own tabs, so they
// are real tabs again — an old #tab=checkout or #tab=delivery simply
// opens its own tab now.) No-JS fallback: panels are visible in
// plain HTML/CSS by default and are hidden ONLY once this script adds
// .settings-tabs--js to the container, so with JavaScript off every
// panel shows and each panel's own Save button saves everything.
// The active tab is remembered in the URL hash (#tab=payments) so
// refresh and back-button keep the tab; localStorage is deliberately
// NOT used (the hash is shareable). Every tab switch also writes the
// tab into the hidden #settings-tab-field, so a Save returns to the
// SAME tab: the POST handler reads the field and re-renders that tab
// active server-side (a POST response cannot carry the hash, which is
// why saving used to land back on Shop). Without JavaScript the field
// keeps the server-rendered tab, so the save still returns to the
// right tab. Defensive IIFE in the repo's style: never throws,
// no-ops when the markup is missing (e.g. a permission-trimmed page).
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

    // The hidden field the Settings form posts (id="settings-tab-field"):
    // the server reads it and re-renders the same tab active after a
    // save. Missing markup (old cached page) is fine — the field is a
    // nicety, never required for the tabs themselves.
    var tabField = null;
    try {
      tabField = document.getElementById('settings-tab-field');
    } catch (e) { tabField = null; }

    function syncTabField(id) {
      if (!tabField) return;
      try { tabField.value = id; } catch (e) { /* a failed write must not break the tab */ }
    }

    function resolveTab(raw) {
      if (!raw) return null;
      if (ids.indexOf(raw) !== -1) return raw;
      return null;
    }

    function tabFromHash() {
      var hash = '';
      try {
        hash = window.location && window.location.hash ? window.location.hash : '';
      } catch (e) { hash = ''; }
      var m = hash.match(/#tab=([A-Za-z0-9_-]+)/);
      if (!m) return null;
      return resolveTab(m[1]);
    }

    // The tab the server rendered active (aria-selected="true") — the
    // tab a save just returned to. Used only when there is no hash,
    // so a POST re-render keeps its tab and a hash still wins.
    function serverActiveTab() {
      for (var k = 0; k < tabs.length; k++) {
        if (tabs[k].getAttribute('aria-selected') === 'true') {
          return resolveTab(tabs[k].getAttribute('data-settings-tab'));
        }
      }
      return null;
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
    var crumb = null;
    try { crumb = document.getElementById('settings-breadcrumb-tab'); } catch (e) { crumb = null; }
    var TAB_LABELS = { shop: 'Shop', payments: 'Payments', checkout: 'Checkout', customers: 'Customers', delivery: 'Delivery', messages: 'Messages', system: 'System' };

    function activate(id, updateHash, scrollTop) {
      if (ids.indexOf(id) === -1) id = DEFAULT_TAB;
      current = id;
      var j;
      for (j = 0; j < tabs.length; j++) {
        tabs[j].setAttribute('aria-selected', tabs[j].getAttribute('data-settings-tab') === id ? 'true' : 'false');
      }
      for (j = 0; j < panels.length; j++) {
        var isActive = panels[j].getAttribute('data-settings-panel') === id;
        panels[j].classList.toggle('is-active', isActive);
        // Only the active panel may paint: hidden removes non-active
        // panels from layout entirely, so only the active panel's own
        // Save buttons (hard-coded label inside that panel) are seen.
        panels[j].hidden = !isActive;
      }
      if (crumb) { try { crumb.textContent = TAB_LABELS[id] || id; } catch (e) {} }
      if (scrollTop) {
        try { window.scrollTo(0, 0); } catch (e) {}
      }
      syncTabField(id);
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
        tab.addEventListener('click', function () { activate(id, true, true); });
        // Arrow keys move between tabs (Enter/Space already fire a
        // click on a real <button>); focus follows the new tab.
        tab.addEventListener('keydown', function (ev) {
          if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
          var at = ids.indexOf(current);
          var next = ev.key === 'ArrowRight'
            ? ids[(at + 1) % ids.length]
            : ids[(at - 1 + ids.length) % ids.length];
          activate(next, true, true);
          var nextTab = tabEl(next);
          if (nextTab && typeof nextTab.focus === 'function') nextTab.focus();
          if (ev.preventDefault) ev.preventDefault();
        });
      })(tabs[i]);
    }

    // Back/forward buttons change the hash — follow it.
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', function () { activate(tabFromHash() || DEFAULT_TAB, false, true); });
    }

    container.classList.add('settings-tabs--js');
    // First paint: the hash wins; otherwise the tab the server
    // rendered active (a save returning to its tab); else Shop.
    activate(tabFromHash() || serverActiveTab() || DEFAULT_TAB, false);
  } catch (e) {
    /* Tabs are progressive enhancement — a failure here must never
       break the Settings form. Without the JS class every panel
       stays visible and the form saves as before. */
  }
})();
// fix/settings-fix5: dirty tracking, gateway collapse, guest warning
(function(){try{
var form=document.querySelector('.settings-form');if(!form)return;
var dirty={};
function panelOf(el){var p=el.closest?el.closest('[data-settings-panel]'):null;return p?p.getAttribute('data-settings-panel'):null;}
form.addEventListener('input',function(e){var id=panelOf(e.target);if(!id)return;dirty[id]=true;
var p=document.querySelector('[data-settings-panel="'+id+'"]');if(!p)return;
var d=p.querySelector('.settings-dirty'),c=p.querySelector('.settings-clean');
if(d)d.hidden=false;if(c)c.hidden=true;});
form.addEventListener('submit',function(){dirty={};});
window.addEventListener('beforeunload',function(e){if(Object.keys(dirty).length){e.preventDefault();e.returnValue='';}});
document.querySelectorAll('[data-settings-tab]').forEach(function(t){
t.addEventListener('click',function(e){
var cur=document.querySelector('.settings-panel.is-active');
var id=cur?cur.getAttribute('data-settings-panel'):null;
if(id&&dirty[id]&&t.getAttribute('data-settings-tab')!==id){
if(!window.confirm('You have unsaved changes in this section. Switch tab anyway? Your changes stay typed but are not saved.')){e.stopImmediatePropagation();e.preventDefault();}}},true);});
function gateway(){var prov=form.querySelector('[name="gateway_provider"]'),en=form.querySelector('[name="gateway_enabled"]'),box=form.querySelector('[data-gateway-fields]');
if(!box)return;var show=prov&&prov.value!=='none'&&en&&en.checked;box.hidden=!show;}
form.addEventListener('change',function(e){if(e.target.name==='gateway_provider'||e.target.name==='gateway_enabled')gateway();
if(e.target.name==='checkout_guest_allowed'){var w=form.querySelector('[data-guest-warn]');if(w)w.hidden=e.target.checked;}});
gateway();
var g=form.querySelector('[name="checkout_guest_allowed"]'),w=form.querySelector('[data-guest-warn]');if(g&&w)w.hidden=g.checked;
var pw=document.getElementById('secret-new-password'),bar=document.getElementById('admin-pass-strength-bar'),txt=document.getElementById('admin-pass-strength-text');
if(pw&&bar&&txt)pw.addEventListener('input',function(){var v=pw.value,sc=0;if(v.length>=6)sc++;if(v.length>=10)sc++;if(/[a-z]/.test(v)&&/[A-Z]/.test(v))sc++;if(/\d/.test(v))sc++;if(/[^A-Za-z0-9]/.test(v))sc++;
var L=['Too weak','Weak','Fair','Good','Strong','Very strong'],C=['#dc2626','#dc2626','#f59e0b','#f59e0b','#16a34a','#16a34a'];
bar.style.width=(sc*20)+'%';bar.style.background=C[sc];txt.textContent='Password strength: '+(v?L[sc]:'—');});
}catch(e){}})();
