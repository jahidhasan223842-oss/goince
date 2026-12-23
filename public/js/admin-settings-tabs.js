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
    try { crumb = document.getElementById('settings-crumb-tab'); } catch (e) { crumb = null; }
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
      // fix/messages-pro2: nav highlight follows the tab too
      // (Messages tab highlights Messages, not System).
      try {
        var navBtns = document.querySelectorAll('.admin-topnav-btn');
        for (var nb = 0; nb < navBtns.length; nb++) {
          var label = (navBtns[nb].textContent || '').replace(/[\u25be\s]+$/g, '').trim();
          navBtns[nb].classList.toggle('is-active',
            (id === 'messages' && label === 'Messages') ||
            (id !== 'messages' && label === 'System'));
        }
      } catch (e) {}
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
    // fix/messages-pro2: after a save/test/error redirect the URL
    // carries #msg-card-<card> — scroll that card into view
    // (below the sticky tab bar) instead of landing at the top.
    try {
      var cardHash = (window.location.hash || '').match(/^#(msg-card-[a-z-]+)$/);
      if (cardHash) {
        var cardEl = document.getElementById(cardHash[1]);
        if (cardEl && cardEl.scrollIntoView) cardEl.scrollIntoView({ block: 'start' });
      }
    } catch (e) {}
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

/* fix/messages-pro2: Messages tab — control-source disabling,
   live status pills with Unsaved, inline validation, remove-login
   modal, template preview. Defensive: no-ops without the markup. */
(function () {
  'use strict';
  try {
    if (typeof document === 'undefined') return;
    var panel = document.getElementById('settings-panel-messages');
    if (!panel) return;
    function q(sel) { return panel.querySelector(sel); }
    function qa(sel) { return Array.prototype.slice.call(panel.querySelectorAll(sel)); }
    function field(name) { return panel.querySelector('[name="' + name + '"]'); }

    /* --- inline errors --- */
    function setError(name, msg) {
      var box = panel.querySelector('[data-error-for="' + name + '"]');
      var el = field(name);
      if (box) { box.textContent = msg || ''; box.hidden = !msg; }
      if (el) {
        if (msg) el.setAttribute('aria-invalid', 'true');
        else el.removeAttribute('aria-invalid');
      }
      return !msg;
    }
    function bdOk(v) {
      var p = String(v || '').replace(/[^0-9+]/g, '');
      if (p.indexOf('+880') === 0) p = '0' + p.slice(4);
      else if (p.indexOf('880') === 0) p = '0' + p.slice(3);
      return /^01[3-9][0-9]{8}$/.test(p);
    }
    function httpsOk(v) {
      try { var u = new URL(String(v || '').trim()); return u.protocol === 'https:' && u.hostname.indexOf('.') > 0; }
      catch (e) { return false; }
    }
    var validators = {
      whatsapp_number: function (el) {
        var v = el.value.trim();
        return setError('whatsapp_number', (!v || bdOk(v)) ? '' :
          'Not a valid Bangladesh number. Use 01XXXXXXXXX or +8801XXXXXXXXX, or leave blank for the shop phone.');
      },
      chat_service_url: function (el) {
        var v = el.value.trim();
        return setError('chat_service_url', (!v || httpsOk(v)) ? '' :
          'Must be a full https address, like https://expert.goince.com');
      },
      sms_endpoint: function (el) {
        var v = el.value.trim();
        return setError('sms_endpoint', (!v || httpsOk(v)) ? '' :
          'Must be a full https address, like https://api.example.com/send');
      },
      whatsapp_phone_number_id: function (el) {
        var v = el.value.trim();
        return setError('whatsapp_phone_number_id', (!v || /^\d+$/.test(v)) ? '' :
          'Numbers only — this is the Meta code, not your phone number.');
      },
      whatsapp_template_name: function (el) {
        var v = el.value.trim();
        return setError('whatsapp_template_name', (!v || /^[a-z0-9_]+$/.test(v)) ? '' :
          'Small letters, numbers and underscore only, like invoice_pdf.');
      },
      chat_login_email: function (el) {
        var v = el.value.trim();
        return setError('chat_login_email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' :
          'Type a valid email address, like you@example.com.');
      },
      chat_login_password: function (el) {
        return setError('chat_login_password', el.value.length >= 8 ? '' :
          'At least 8 characters.');
      },
      chat_turn_key_id: function (el) {
        var v = el.value.trim();
        return setError('chat_turn_key_id', (!v || /^[A-Za-z0-9_-]{8,128}$/.test(v)) ? '' :
          'Copy the Key ID (uid) from Cloudflare exactly, with no spaces.');
      },
      chat_telegram_chat_id: function (el) {
        var v = el.value.trim();
        return setError('chat_telegram_chat_id', (!v || /^-?\d+$/.test(v)) ? '' :
          'Numbers only (a group ID can start with a minus sign).');
      },
      email_user: function (el) {
        var v = el.value.trim();
        return setError('email_user', (!v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) ? '' :
          'Type the full Gmail address, like you@gmail.com.');
      },
      chat_alert_email: function (el) {
        var v = el.value.trim();
        return setError('chat_alert_email', (!v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) ? '' :
          'Type a full email address, like you@example.com, or leave blank.');
      },
      email_smtp_host: function (el) {
        var v = el.value.trim();
        return setError('email_smtp_host', (!v || (/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(v) && v.indexOf('.') > 0)) ? '' :
          'Plain server name only, like smtp.gmail.com — or leave blank for Gmail.');
      },
      email_smtp_port: function (el) {
        var v = el.value.trim();
        return setError('email_smtp_port', (!v || (/^\d+$/.test(v) && +v >= 1 && +v <= 65535)) ? '' :
          'A number between 1 and 65535, like 465 — or leave blank for Gmail.');
      },
      vapid_public_key: function (el) {
        var v = el.value.trim();
        return setError('vapid_public_key', (!v || /^[A-Za-z0-9_-]{20,200}$/.test(v)) ? '' :
          'Paste the whole key with no spaces, or press Generate New Push Keys.');
      },
      messenger_page_id: function (el) {
        var v = el.value.trim();
        return setError('messenger_page_id', (!v || /^\d+$/.test(v)) ? '' :
          'Numbers only — the Meta Page code, not the Page name.');
      },
      instagram_username: function (el) {
        var v = el.value.trim().replace(/^@/, '');
        return setError('instagram_username', (!v || /^[A-Za-z0-9._]{1,30}$/.test(v)) ? '' :
          'Letters, numbers, dot and underscore only, like goince.shop.');
      },
      chat_login_password_confirm: function (el) {
        var pw = field('chat_login_password');
        return setError('chat_login_password_confirm',
          (!el.value || (pw && el.value === pw.value)) ? '' :
          'Passwords do not match — type the same password again.');
      },
    };
    function smsReadyError() {
      var en = field('sms_enabled');
      if (!en || !en.checked) return setError('sms_enabled', '');
      var prov = field('sms_provider');
      var ep = field('sms_endpoint');
      var key = field('sms_api_key');
      var keySaved = !!panel.querySelector('#msg-card-sms .msg-pill.is-on');
      var ok = prov && prov.value === 'generic' && ep && httpsOk(ep.value) &&
        ((key && key.value.trim()) || keySaved);
      return setError('sms_enabled', ok ? '' :
        'SMS is ON but not ready: choose the provider, add its https web address and API key — or switch SMS off.');
    }
    Object.keys(validators).forEach(function (name) {
      var el = field(name);
      if (el) el.addEventListener('input', function () {
        validators[name](el);
        if (name === 'chat_login_password') {
          var c = field('chat_login_password_confirm');
          if (c && c.value) validators.chat_login_password_confirm(c);
        }
        if (name === 'sms_endpoint') smsReadyError();
      });
    });
    ['sms_enabled', 'sms_provider'].forEach(function (name) {
      var el = field(name);
      if (el) el.addEventListener('change', smsReadyError);
    });
    var smsKey = field('sms_api_key');
    if (smsKey) smsKey.addEventListener('input', smsReadyError);

    /* Block a card save while its fields are invalid. */
    var CARD_FIELDS = {
      whatsapp: ['whatsapp_number'],
      sms: ['sms_endpoint'],
      invoice: ['whatsapp_phone_number_id', 'whatsapp_template_name'],
      turn: ['chat_turn_key_id'],
      telegram: ['chat_telegram_chat_id'],
      email: ['email_user', 'chat_alert_email', 'email_smtp_host', 'email_smtp_port'],
      push: ['vapid_public_key'],
      social: ['messenger_page_id', 'instagram_username'],
    };
    var form = document.querySelector('.settings-form');
    if (form) form.addEventListener('submit', function (e) {
      var btn = e.submitter;
      var card = btn && btn.name === 'messages_card' ? btn.value : null;
      if (!card) return;
      var ok = true;
      (CARD_FIELDS[card] || []).forEach(function (name) {
        var el = field(name);
        if (el && !el.disabled && !validators[name](el)) ok = false;
      });
      if (card === 'sms' && !smsReadyError()) ok = false;
      if (!ok) {
        e.preventDefault();
        var bad = panel.querySelector('[aria-invalid="true"]');
        if (bad) { bad.focus(); if (bad.scrollIntoView) bad.scrollIntoView({ block: 'center' }); }
      }
    });
    /* Connection + chat-login forms validate too. */
    function guardForm(formId, names) {
      var f = document.getElementById(formId);
      if (!f) return;
      f.addEventListener('submit', function (e) {
        var ok = true;
        names.forEach(function (name) {
          var el = field(name);
          if (el && !validators[name](el)) ok = false;
        });
        if (!ok) {
          e.preventDefault();
          var bad = panel.querySelector('[aria-invalid="true"]');
          if (bad) { bad.focus(); if (bad.scrollIntoView) bad.scrollIntoView({ block: 'center' }); }
        }
      });
    }
    guardForm('chat-connection-form', ['chat_service_url']);
    guardForm('chat-login-form',
      ['chat_login_email', 'chat_login_password', 'chat_login_password_confirm']);

    /* --- control source: disable/grey immediately, before save --- */
    var radios = qa('input[name="control_source"]');
    function applyControlSource() {
      var chosen = radios.filter(function (r) { return r.checked; })[0];
      var fromChat = chosen && chosen.value === 'chat';
      qa('[data-control-target]').forEach(function (el) { el.disabled = !!fromChat; });
      qa('[data-control-card]').forEach(function (card) {
        card.classList.toggle('is-controlled-elsewhere', !!fromChat);
      });
      var note = q('[data-controlled-note]');
      if (note) note.hidden = !fromChat;
    }
    radios.forEach(function (r) { r.addEventListener('change', applyControlSource); });
    applyControlSource();

    /* --- live pills + Unsaved labels --- */
    var initial = {};
    ['live_chat_enabled', 'whatsapp_float_enabled', 'whatsapp_number', 'control_source',
     'chat_turn_enabled', 'chat_turn_key_id', 'chat_turn_api_token', 'clear_chat_turn_api_token',
     'chat_telegram_bot_token', 'chat_telegram_chat_id', 'clear_chat_telegram_bot_token',
     'email_user', 'email_pass', 'clear_email_pass', 'chat_alert_email', 'email_smtp_host', 'email_smtp_port',
     'push_enabled', 'vapid_public_key', 'vapid_private_key', 'clear_vapid_private_key',
     'messenger_page_id', 'messenger_access_token', 'clear_messenger_access_token',
     'instagram_username', 'instagram_access_token', 'clear_instagram_access_token', 'line_id',
     'chat_widget_api_secret', 'clear_chat_widget_api_secret',
     'sms_provider', 'sms_enabled', 'sms_endpoint', 'sms_api_key', 'sms_sender_id', 'sms_order_status_enabled', 'clear_sms_api_key',
     'whatsapp_phone_number_id', 'whatsapp_access_token', 'whatsapp_template_name', 'clear_whatsapp_access_token']
      .forEach(function (name) {
        var els = qa('[name="' + name + '"]');
        initial[name] = els.map(function (el) {
          return el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value;
        }).join('|');
      });
    function changed(name) {
      var els = qa('[name="' + name + '"]');
      return els.map(function (el) {
        return el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value;
      }).join('|') !== initial[name];
    }
    function refreshPills() {
      var lc = field('live_chat_enabled');
      var pill = q('[data-msg-pill="livechat"]');
      if (lc && pill) {
        var conn = pill.getAttribute('data-lc-connected') === '1';
        pill.textContent = 'Live Chat: ' + (!lc.checked ? 'Off'
          : (conn ? 'On · Connected' : 'On · Not connected'))
          + (changed('live_chat_enabled') ? ' · Unsaved' : '');
        pill.classList.toggle('is-on', lc.checked && conn);
        pill.classList.toggle('is-off', !(lc.checked && conn));
      }
      var wa = field('whatsapp_float_enabled');
      var num = field('whatsapp_number');
      var waPill = q('[data-msg-pill="whatsapp"]');
      if (wa && waPill) {
        var unsaved = changed('whatsapp_float_enabled') || changed('whatsapp_number');
        waPill.textContent = 'WhatsApp Button: ' + (wa.checked ? 'On' : 'Off')
          + (num && num.value.trim() ? ' · ' + num.value.trim() : '')
          + (unsaved ? ' · Unsaved' : '');
        waPill.classList.toggle('is-on', wa.checked);
        waPill.classList.toggle('is-off', !wa.checked);
      }
      var map = {
        control: ['control_source'],
        whatsapp: ['whatsapp_number', 'whatsapp_float_enabled'],
        livechat: ['live_chat_enabled'],
        turn: ['chat_turn_enabled', 'chat_turn_key_id', 'chat_turn_api_token', 'clear_chat_turn_api_token'],
        telegram: ['chat_telegram_bot_token', 'chat_telegram_chat_id', 'clear_chat_telegram_bot_token'],
        email: ['email_user', 'email_pass', 'clear_email_pass', 'chat_alert_email', 'email_smtp_host', 'email_smtp_port'],
        push: ['push_enabled', 'vapid_public_key', 'vapid_private_key', 'clear_vapid_private_key'],
        social: ['messenger_page_id', 'messenger_access_token', 'clear_messenger_access_token', 'instagram_username', 'instagram_access_token', 'clear_instagram_access_token', 'line_id'],
        widget: ['chat_widget_api_secret', 'clear_chat_widget_api_secret'],
        sms: ['sms_provider', 'sms_enabled', 'sms_endpoint', 'sms_api_key', 'sms_sender_id', 'sms_order_status_enabled', 'clear_sms_api_key'],
        invoice: ['whatsapp_phone_number_id', 'whatsapp_access_token', 'whatsapp_template_name', 'clear_whatsapp_access_token'],
      };
      Object.keys(map).forEach(function (card) {
        var tag = panel.querySelector('[data-unsaved-for="' + card + '"]');
        if (tag) tag.hidden = !map[card].some(changed);
      });
    }
    panel.addEventListener('input', refreshPills);
    panel.addEventListener('change', refreshPills);
    refreshPills();

    /* --- template preview follows the typed name --- */
    var tpl = field('whatsapp_template_name');
    var preview = q('[data-template-preview]');
    if (tpl && preview) tpl.addEventListener('input', function () {
      preview.textContent = 'Template "' + (tpl.value.trim() || 'invoice_pdf')
        + '" preview: "Hello, your Goince invoice is attached. Total: ৳990. Thank you!"';
    });

    /* --- remove chat login: in-page confirm modal --- */
    var modal = document.querySelector('[data-remove-modal]');
    var openBtn = panel.querySelector('[data-open-remove-modal]');
    if (modal && openBtn) {
      var lastFocus = null;
      function openModal() {
        lastFocus = document.activeElement;
        modal.hidden = false;
        var cancel = modal.querySelector('[data-close-remove-modal].btn-secondary');
        if (cancel) cancel.focus();
      }
      function closeModal() {
        modal.hidden = true;
        if (lastFocus && lastFocus.focus) lastFocus.focus();
      }
      openBtn.addEventListener('click', openModal);
      Array.prototype.slice.call(modal.querySelectorAll('[data-close-remove-modal]'))
        .forEach(function (el) { el.addEventListener('click', closeModal); });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !modal.hidden) closeModal();
      });
    }
  } catch (e) { /* progressive enhancement only */ }
})();
