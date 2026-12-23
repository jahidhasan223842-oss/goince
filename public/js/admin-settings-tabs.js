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
/* fix/messages-fix2: dirty = differs from the value the page
   loaded with, so reverting a change clears the indicator
   (before, any keystroke marked the panel dirty forever). */
function fieldValue(el){
if(el.type==='checkbox'||el.type==='radio')return el.checked?'1':'0';
if(el.type==='file')return el.files&&el.files.length?el.files[0].name:'';
return el.value==null?'':String(el.value);}
var initial={};
form.querySelectorAll('[data-settings-panel] input,[data-settings-panel] select,[data-settings-panel] textarea').forEach(function(el){
var id=panelOf(el);if(!id)return;
(initial[id]=initial[id]||[]).push({el:el,value:fieldValue(el)});});
function refreshDirty(id){
var list=initial[id]||[],changed=false;
for(var i=0;i<list.length;i++){if(fieldValue(list[i].el)!==list[i].value){changed=true;break;}}
if(changed)dirty[id]=true;else delete dirty[id];
var p=document.querySelector('[data-settings-panel="'+id+'"]');if(!p)return;
var d=p.querySelector('.settings-dirty'),c=p.querySelector('.settings-clean');
if(d)d.hidden=!changed;if(c)c.hidden=changed;}
function onFieldEvent(e){var id=panelOf(e.target);if(id)refreshDirty(id);}
form.addEventListener('input',onFieldEvent);
form.addEventListener('change',onFieldEvent);
form.addEventListener('submit',function(){dirty={};});
window.addEventListener('beforeunload',function(e){if(Object.keys(dirty).length){e.preventDefault();e.returnValue='';}});
document.querySelectorAll('[data-settings-tab]').forEach(function(t){
t.addEventListener('click',function(e){
var cur=document.querySelector('.settings-panel.is-active');
var id=cur?cur.getAttribute('data-settings-panel'):null;
if(id&&dirty[id]&&t.getAttribute('data-settings-tab')!==id){
if(!window.confirm('You have unsaved changes in this section. Switch tab anyway? Your changes stay typed but are not saved.')){e.stopImmediatePropagation();e.preventDefault();}}},true);});
/* fix/payments-pro: gateway fields show once a provider is chosen
   (credentials can be typed before enabling), and the checkout
   summary + warning update live so contradictory choices (gateway
   mode picked but gateway not ready) are obvious before saving. */
function gateway(){var prov=form.querySelector('[name="gateway_provider"]'),en=form.querySelector('[name="gateway_enabled"]'),box=form.querySelector('[data-gateway-fields]');
if(box)box.hidden=!(prov&&prov.value!=='none');
var mode=form.querySelector('[name="payment_mode"]'),gmode=form.querySelector('[name="gateway_mode"]'),
sid=form.querySelector('[name="gateway_store_id"]'),spw=form.querySelector('[name="gateway_store_password"]'),
sum=form.querySelector('[data-pay-summary]'),warn=form.querySelector('[data-pay-warning]'),
pillM=form.querySelector('[data-pay-pill-manual]'),pillG=form.querySelector('[data-pay-pill-gateway]');
if(!mode||!sum)return;
var pwSet=!!(spw&&spw.value.trim())||!!form.querySelector('[data-pay-pill-secret].is-on');
var ready=prov&&prov.value==='sslcommerz'&&en&&en.checked&&sid&&sid.value.trim().length>0&&pwSet;
var only=ready&&mode.value==='gateway',shown=ready&&(mode.value==='gateway'||mode.value==='both');
sum.textContent=only?'Checkout shows: Online Payment (SSLCommerz) only. Cash on Delivery and mobile banking numbers are hidden.'
:shown?'Checkout shows: Cash on Delivery, mobile banking numbers, and Online Payment (SSLCommerz).'
:'Checkout shows: Cash on Delivery and mobile banking numbers. Online payment is not shown.';
if(pillM){pillM.textContent='Cash on Delivery & mobile banking: '+(only?'Hidden':'Shown');pillM.className='settings-pay-pill '+(only?'is-off':'is-on');}
if(pillG){var live=gmode&&gmode.value==='live';
pillG.textContent=shown?(live?'Online gateway: Live':'Online gateway: Test mode'):((en&&en.checked)||(prov&&prov.value!=='none')?'Online gateway: Not ready':'Online gateway: Off');
pillG.className='settings-pay-pill '+(shown?(live?'is-on':'is-warn'):'is-off');}
if(warn){var msg='';
if(mode.value!=='manual'&&!ready)msg='You picked a gateway mode, but the gateway is not ready yet — checkout will keep showing Cash on Delivery and mobile banking until the provider is SSLCommerz, the gateway is enabled, and both the Store ID and Store Password are saved.';
else if(prov&&(prov.value==='shurjopay'||prov.value==='bkash'))msg='This provider is not available yet — checkout will not show online payment. Choose SSLCommerz to accept online payments.';
warn.textContent=msg;warn.hidden=!msg;}}
form.addEventListener('change',function(e){if(['gateway_provider','gateway_enabled','payment_mode','gateway_mode'].indexOf(e.target.name)>=0)gateway();
if(e.target.name==='checkout_guest_allowed'){var w=form.querySelector('[data-guest-warn]');if(w)w.hidden=e.target.checked;}});
form.addEventListener('input',function(e){if(e.target.name==='gateway_store_id'||e.target.name==='gateway_store_password')gateway();});
gateway();
var g=form.querySelector('[name="checkout_guest_allowed"]'),w=form.querySelector('[data-guest-warn]');if(g&&w)w.hidden=g.checked;
/* fix/checkout-pro: live checkout summary, pills and contradiction
   warning (COD off but reassurance still promises COD). */
function checkoutSummary(){
var sum=form.querySelector('[data-co-summary]');if(!sum)return;
var guest=form.querySelector('[name="checkout_guest_allowed"]'),cod=form.querySelector('[name="checkout_cod_allowed"]'),
minEl=form.querySelector('[name="checkout_min_order_amount"]'),re=form.querySelector('[name="checkout_show_reassurance"]');
var guestOn=!!(guest&&guest.checked),codOn=!!(cod&&cod.checked);
var min=Math.max(0,parseInt(minEl&&minEl.value,10)||0);
sum.textContent=(guestOn?'Anyone can order — no account needed. ':'Customers must create an account and sign in before ordering. ')
+(codOn?'Cash on Delivery is offered (products that turn COD off still hide it). ':'Cash on Delivery is hidden for every product. ')
+(min>0?'Orders under ৳'+min+' (product total, before delivery) cannot be placed.':'There is no minimum order amount.');
function pill(sel,text,cls){var el=form.querySelector(sel);if(el){el.textContent=text;el.className='settings-pay-pill '+cls;}}
pill('[data-co-pill-guest]','Guest checkout: '+(guestOn?'Allowed':'Off — account required'),guestOn?'is-on':'is-warn');
pill('[data-co-pill-cod]','Cash on Delivery: '+(codOn?'Offered':'Hidden'),codOn?'is-on':'is-off');
pill('[data-co-pill-min]','Minimum order: '+(min>0?'৳'+min:'None'),min>0?'is-warn':'is-off');
var fields=[['Email','checkout_email_mode'],['Area / Thana','checkout_area_mode'],['House / Road / Landmark & Village','checkout_address_line_mode']];
var req=fields.filter(function(f){var el=form.querySelector('[name="'+f[1]+'"]');return el&&el.value==='required';}).map(function(f){return f[0];});
pill('[data-co-pill-required]','Also required: '+(req.length?req.join(', '):'nothing extra'),'is-off');
var warn=form.querySelector('[data-co-warning]');
if(warn){var msg=(!codOn&&re&&re.checked)?'Cash on Delivery is off, but the reassurance lines still say "Cash on Delivery available" — untick them below, or turn COD back on.':'';
warn.textContent=msg;warn.hidden=!msg;}
var gw=form.querySelector('[data-guest-warn]');if(gw)gw.hidden=guestOn;}
form.addEventListener('change',function(e){if(/^checkout_/.test(e.target.name||''))checkoutSummary();});
form.addEventListener('input',function(e){if(e.target.name==='checkout_min_order_amount')checkoutSummary();});
checkoutSummary();
var pw=document.getElementById('secret-new-password'),bar=document.getElementById('admin-pass-strength-bar'),txt=document.getElementById('admin-pass-strength-text');
if(pw&&bar&&txt)pw.addEventListener('input',function(){var v=pw.value,sc=0;if(v.length>=6)sc++;if(v.length>=10)sc++;if(/[a-z]/.test(v)&&/[A-Z]/.test(v))sc++;if(/\d/.test(v))sc++;if(/[^A-Za-z0-9]/.test(v))sc++;
var L=['Too weak','Weak','Fair','Good','Strong','Very strong'],C=['#dc2626','#dc2626','#f59e0b','#f59e0b','#16a34a','#16a34a'];
bar.style.width=(sc*20)+'%';bar.style.background=C[sc];txt.textContent='Password strength: '+(v?L[sc]:'—');});
}catch(e){}})();

/* fix/messages-pro: live-chat toggle updates Message Status pill */
(function(){if(typeof document==='undefined'||!document.querySelector)return;var t=document.querySelector('input[name="live_chat_enabled"]'),p=document.querySelector('[data-msg-pill="livechat"]');if(!t||!p)return;t.addEventListener('change',function(){var conn=p.getAttribute('data-lc-connected')==='1';
p.textContent='Live Chat: '+(!t.checked?'Off':(conn?'On · Connected':'On · Not connected'));
p.classList.toggle('is-on',t.checked&&conn);p.classList.toggle('is-off',!(t.checked&&conn));});})();
