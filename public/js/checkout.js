// One-page checkout — inline validation (E4) + district → area
// picker (E5) + searchable district/area pickers
// (feat/checkout-village-district-search). Loaded by
// views/checkout.ejs AFTER the server inlines
// window.BD_DISTRICTS ({ districts, areas }).
//
// fix/checkout-merge-address-village: the checkout has ONE
// address-text field now — address_line carries house, road,
// landmark AND village typed together (donal's decision). The
// separate Village field and its VillagePicker
// (feat/checkout-village-dropdown: /api/villages suggestions)
// are RETIRED and deleted from this file; the village DATA +
// GET /api/villages stay for possible future use, they are just
// no longer wired to this page. A stale `village` value posted
// by an old form is ignored server-side (lib/checkout.js).
//
// Rules MUST match lib/checkout.js validateCheckoutFields: same
// BD phone rule, same email rule, same required fields. The
// server re-validates on POST — this script only gives instant
// feedback and keeps Place Order disabled until the form is
// valid. Without JS the button stays enabled and the server
// validates instead.
//
// feat/checkout-admin-controls: the admin panel (Admin >
// Settings > Checkout) can set each of email / area /
// address_line to Required / Optional / Hidden, and a minimum
// order amount. The view inlines those as window.
// CHECKOUT_SETTINGS (views/checkout.ejs); when it is absent (an
// old page, a test) every rule below falls back to today's
// behaviour. configureCheckoutSettings() lets the test suite
// drive the modes without a DOM.
//
// The PR #81 Place Order double-submit lock (inline in
// checkout.ejs) is untouched: this script never disables the button
// on submit — it only gates it BEFORE submit, and on a valid submit
// it steps aside and lets the lock take over.
(function () {
  'use strict';

  var BD = (typeof window !== 'undefined' && window.BD_DISTRICTS) || { districts: [], areas: {} };

  // Admin checkout settings (modes + minimum order). Defaults =
  // today's behaviour when the page inlines nothing.
  var CS = { emailMode: 'optional', areaMode: 'required', addressLineMode: 'required', minOrderAmount: 0, subtotal: 0 };
  function configureCheckoutSettings(s) {
    var raw = s || {};
    function mode(key, fallback) {
      var v = String(raw[key] || '').trim().toLowerCase();
      return (v === 'required' || v === 'optional' || v === 'hidden') ? v : fallback;
    }
    CS = {
      emailMode: mode('emailMode', 'optional'),
      areaMode: mode('areaMode', 'required'),
      addressLineMode: mode('addressLineMode', 'required'),
      minOrderAmount: Math.max(0, Number(raw.minOrderAmount) || 0),
      subtotal: Math.max(0, Number(raw.subtotal) || 0),
    };
    return CS;
  }
  // The view inlines window.CHECKOUT_SETTINGS before this file
  // loads — pick it up so the modes apply on first paint.
  if (typeof window !== 'undefined' && window.CHECKOUT_SETTINGS) configureCheckoutSettings(window.CHECKOUT_SETTINGS);
  function fieldMode(field, fallback) {
    // customer_name / phone / district / delivery_area /
    // payment_method / transaction_id have NO setting and are
    // always required — only the three tunable fields read CS.
    // (address_line maps to the camelCase addressLineMode key.)
    var keys = { email: 'emailMode', area: 'areaMode', address_line: 'addressLineMode' };
    var k = keys[field];
    return (k && CS[k]) || fallback;
  }
  function minOrderError() {
    if (CS.minOrderAmount > 0 && CS.subtotal < CS.minOrderAmount) {
      return 'Minimum order amount is ৳' + CS.minOrderAmount + ' — add ৳' + (CS.minOrderAmount - CS.subtotal) + ' more to place this order.';
    }
    return '';
  }

  function normalizePhone(raw) {
    var p = String(raw || '').replace(/[^0-9+]/g, '');
    if (p.indexOf('+880') === 0) p = '0' + p.slice(4);
    else if (p.indexOf('880') === 0) p = '0' + p.slice(3);
    return p;
  }
  function isValidBdPhone(raw) {
    return /^01[3-9][0-9]{8}$/.test(normalizePhone(raw));
  }
  function isValidEmail(raw) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(raw || '').trim());
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // field name -> error message ('' = valid). `get` reads live values
  // so the transaction-ID rule follows the chosen payment method.
  // feat/checkout-admin-controls: the three tunable fields follow
  // their admin mode — hidden fields never error (they are not in
  // the DOM at all), optional fields are never required, required
  // fields are. The other fields have no mode and are always
  // required, exactly as before.
  function validateField(name, get) {
    var v = String((get(name) || '')).trim();
    if (name === 'customer_name') return v ? '' : 'Enter your full name.';
    if (name === 'email') {
      if (fieldMode('email', 'optional') === 'hidden') return '';
      if (fieldMode('email', 'optional') === 'required' && !v) return 'Enter your email address.';
      return (!v || isValidEmail(v)) ? '' : 'Enter a valid email address.';
    }
    if (name === 'phone') return isValidBdPhone(v) ? '' : 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX).';
    if (name === 'district') {
      if (!v) return 'Choose your district.';
      if (BD.districts.length && BD.districts.indexOf(v) === -1) return 'Choose a district from the list.';
      return '';
    }
    if (name === 'area') {
      if (fieldMode('area', 'required') !== 'required') return '';
      if (!String(get('district') || '').trim()) return '';
      return v ? '' : 'Choose your area / thana.';
    }
    if (name === 'address_line') {
      if (fieldMode('address_line', 'required') !== 'required') return '';
      return v ? '' : 'Enter your house / road / landmark.';
    }
    if (name === 'transaction_id') {
      var method = String(get('payment_method') || '');
      var isGateway = !!get('payment_method_gateway');
      if (method && method !== 'Cash on Delivery' && !isGateway) {
        return v ? '' : 'Enter the Transaction ID from your payment.';
      }
      return '';
    }
    return '';
  }

  var FIELDS = ['customer_name', 'email', 'phone', 'district', 'area', 'address_line', 'transaction_id'];

  // ---------- Searchable picker (feat/checkout-village-
  // district-search) ----------
  // Turns a native <select> into a type-to-filter combobox: a
  // text input + a dropdown listbox. The native select STAYS in
  // the DOM (same name/value — it is what the form submits and
  // the no-JS fallback); JS only hides it visually
  // (.search-picker-select--enhanced, public/css/style.css)
  // and keeps its value in sync. Options come from
  // `getOptions()` (read live on every open/filter, so the area
  // picker always follows the chosen district). Keyboard:
  // Arrow Down/Up moves, Enter picks (or the single match),
  // Esc closes and reverts to the selected value. Typing never
  // changes the submitted value — only a pick does; blurring
  // without a pick reverts the input to the selected value.
  // Touch: the input is a plain text field and the options are
  // tap targets (click delegation on the list). No animation is
  // used, so prefers-reduced-motion needs nothing here.
  // Stubbed-DOM safe: every DOM-tree touch is guarded, so the
  // picker also works in scripts/test-checkout.js's vm sandbox
  // (no parentNode / appendChild there).
  function dispatchChange(el) {
    if (!el) return;
    if (typeof el.dispatchEvent === 'function') {
      try { el.dispatchEvent(new Event('change', { bubbles: true })); return; } catch (e) { /* fall through to the stub path */ }
    }
    if (typeof el.fire === 'function') el.fire('change'); // stubbed DOM in the test suite
  }

  function SearchPicker(doc, selectEl, opts) {
    this.doc = doc;
    this.select = selectEl;
    this.getOptions = opts.getOptions;
    this.placeholder = opts.placeholder || 'Type to search…';
    this.query = '';
    this.filtered = [];
    this.activeIndex = -1;
    this.openState = false;
    this.value = String(selectEl.value || '');
    this.onInput = null; // set by GoinceCheckout.init (re-validate)
    this.input = null;
    this.list = null;
    this.build();
  }
  SearchPicker.prototype.listId = function () {
    return (this.select.id || 'search-picker') + '-picker-list';
  };
  SearchPicker.prototype.build = function () {
    var self = this;
    var doc = this.doc;
    var select = this.select;
    var input = (doc.createElement) ? doc.createElement('input') : null;
    var list = (doc.createElement) ? doc.createElement('div') : null;
    if (!input || !list) return;
    this.input = input;
    this.list = list;
    input.type = 'text';
    input.id = (select.id || 'search-picker') + '-picker-input';
    if (input.setAttribute) {
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-haspopup', 'listbox');
      input.setAttribute('aria-expanded', 'false');
      input.setAttribute('aria-controls', this.listId());
      input.setAttribute('placeholder', this.placeholder);
    }
    if (input.classList) input.classList.add('search-picker-input');
    input.value = this.value;
    list.id = this.listId();
    if (list.setAttribute) list.setAttribute('role', 'listbox');
    if (list.classList) list.classList.add('search-picker-list');
    list.style.display = 'none';
    // Insert next to the select (real DOM only — the stubbed DOM
    // has no parentNode, so the picker still works standalone).
    var parent = select.parentNode;
    if (parent && parent.insertBefore) {
      parent.insertBefore(input, select);
      if (select.nextSibling) parent.insertBefore(list, select.nextSibling);
      else if (parent.appendChild) parent.appendChild(list);
    }
    if (select.classList) select.classList.add('search-picker-select--enhanced');
    if (select.setAttribute) {
      select.setAttribute('tabindex', '-1');
      select.setAttribute('aria-hidden', 'true');
    }
    input.addEventListener('input', function () { self.onInputChange(); });
    input.addEventListener('keydown', function (ev) { self.onKeydown(ev || {}); });
    input.addEventListener('focus', function () { self.open(); });
    input.addEventListener('blur', function () { self.onBlur(); });
    list.addEventListener('mousedown', function (ev) {
      // Keep focus on the input so blur() cannot revert the text
      // before the click lands (no setTimeout needed).
      if (ev && ev.preventDefault) ev.preventDefault();
    });
    list.addEventListener('click', function (ev) { self.onListClick(ev || {}); });
    this.refresh();
    this.render();
  };
  SearchPicker.prototype.refresh = function () {
    var q = String(this.query || '').trim().toLowerCase();
    var all = this.getOptions() || [];
    this.filtered = q
      ? all.filter(function (o) { return String(o).toLowerCase().indexOf(q) !== -1; })
      : all.slice();
    if (this.activeIndex >= this.filtered.length) this.activeIndex = this.filtered.length ? 0 : -1;
  };
  SearchPicker.prototype.render = function () {
    var self = this;
    var list = this.list;
    if (!list) return;
    var html = '';
    if (!this.filtered.length) {
      html = '<div class="search-picker-option search-picker-option--empty" role="option" aria-disabled="true">No matches</div>';
    } else {
      html = this.filtered.map(function (o, i) {
        return '<div class="search-picker-option' + (i === self.activeIndex ? ' is-active' : '')
          + '" role="option" id="' + self.listId() + '-opt-' + i + '" data-value="' + esc(String(o))
          + '" aria-selected="' + (String(o) === self.value) + '">' + esc(String(o)) + '</div>';
      }).join('');
    }
    list.innerHTML = html;
    list.style.display = this.openState ? 'block' : 'none';
    if (this.input && this.input.setAttribute) {
      this.input.setAttribute('aria-expanded', this.openState ? 'true' : 'false');
      if (this.activeIndex >= 0) this.input.setAttribute('aria-activedescendant', this.listId() + '-opt-' + this.activeIndex);
      else this.input.setAttribute('aria-activedescendant', '');
    }
  };
  SearchPicker.prototype.open = function () {
    this.openState = true;
    this.refresh();
    this.render();
  };
  SearchPicker.prototype.close = function () {
    this.openState = false;
    this.render();
  };
  SearchPicker.prototype.revert = function () {
    // Back to the selected value (typing alone never submits).
    if (this.input) this.input.value = this.value;
    this.query = this.value;
  };
  SearchPicker.prototype.onInputChange = function () {
    this.query = this.input ? String(this.input.value || '') : '';
    this.activeIndex = -1;
    this.open();
    if (typeof this.onInput === 'function') this.onInput();
  };
  SearchPicker.prototype.onKeydown = function (ev) {
    var key = ev.key || '';
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (ev.preventDefault) ev.preventDefault();
      if (!this.openState) this.open();
      if (!this.filtered.length) return;
      if (key === 'ArrowDown') {
        this.activeIndex = this.activeIndex < this.filtered.length - 1 ? this.activeIndex + 1 : this.filtered.length - 1;
      } else {
        this.activeIndex = this.activeIndex > 0 ? this.activeIndex - 1 : 0;
      }
      this.render();
    } else if (key === 'Enter') {
      // Never submit the form from the picker input.
      if (ev.preventDefault) ev.preventDefault();
      if (!this.openState) { this.open(); return; }
      if (this.activeIndex >= 0 && this.filtered[this.activeIndex]) {
        this.pick(this.filtered[this.activeIndex]);
      } else if (this.filtered.length === 1) {
        this.pick(this.filtered[0]);
      }
    } else if (key === 'Escape') {
      if (ev.preventDefault) ev.preventDefault();
      this.revert();
      this.close();
    }
  };
  SearchPicker.prototype.onBlur = function () {
    // Clicking an option is safe: the list's mousedown already
    // prevented the blur. Anything else reverts un-picked text.
    this.revert();
    this.close();
  };
  SearchPicker.prototype.onListClick = function (ev) {
    var target = ev.target || null;
    var val = null;
    if (target) {
      if (target.getAttribute) val = target.getAttribute('data-value');
      if ((val === null || val === undefined) && target.dataset) val = target.dataset.value;
    }
    if (val) this.pick(val);
  };
  SearchPicker.prototype.pick = function (val) {
    this.value = String(val);
    if (this.select) this.select.value = this.value;
    if (this.input) this.input.value = this.value;
    this.query = this.value;
    this.activeIndex = -1;
    this.close();
    // The select's own change listeners (validation, district →
    // area populate, Dhaka zone suggestion) run off this event.
    dispatchChange(this.select);
  };
  SearchPicker.prototype.syncFromSelect = function () {
    // The select changed without the picker (populateAreas,
    // pre-fill): mirror it into the visible input.
    this.value = String((this.select && this.select.value) || '');
    if (this.input) this.input.value = this.value;
    this.query = this.value;
    this.activeIndex = -1;
    this.refresh();
    this.render();
  };

  // fix/checkout-merge-address-village: the VillagePicker class
  // lived here (feat/checkout-village-dropdown). It is deleted —
  // the separate Village field is retired in favour of the single
  // merged address_line box, so nothing constructs a picker any
  // more. The village dataset + GET /api/villages are untouched
  // (lib/villages.js, data/villages/) for possible future use.

  function GoinceCheckout(doc) {
    this.doc = doc;
    this.form = doc.querySelector ? doc.querySelector('.checkout-form') : null;
    this.btn = doc.querySelector ? doc.querySelector('.btn-place-order') : null;
    this.hint = doc.getElementById ? doc.getElementById('place-order-hint') : null;
    this.pickers = {}; // field name -> picker (district, area: SearchPicker)
  }

  GoinceCheckout.prototype.el = function (name) {
    if (name === 'transaction_id') return this.doc.getElementById ? this.doc.getElementById('txn-input') : null;
    return this.doc.getElementById ? this.doc.getElementById(name) : null;
  };
  GoinceCheckout.prototype.msgEl = function (name) {
    return this.doc.getElementById ? this.doc.getElementById(name + '-msg') : null;
  };
  GoinceCheckout.prototype.get = function (name) {
    if (name === 'payment_method_gateway') {
      var sel = this.el('payment_method');
      if (!sel || !sel.options || sel.selectedIndex == null || sel.selectedIndex < 0) return false;
      var opt = sel.options[sel.selectedIndex];
      return !!(opt && opt.dataset && opt.dataset.gateway === '1');
    }
    var el = this.el(name);
    return el ? el.value : '';
  };
  GoinceCheckout.prototype.showField = function (name, touched) {
    var el = this.el(name);
    var msgEl = this.msgEl(name);
    var err = validateField(name, this.get.bind(this));
    // Empty + untouched fields stay neutral (no red on first paint);
    // once typed in, they show ✓ or the error.
    var value = String(this.get(name) || '').trim();
    if (el && el.classList) {
      el.classList.remove('is-valid');
      el.classList.remove('is-invalid');
      if (value || touched) {
        el.classList.add(err ? 'is-invalid' : 'is-valid');
      }
    }
    // The district/area selects are visually hidden while their
    // picker is shown — the customer must see the ✓/error state
    // on the picker input, not on the hidden select.
    var picker = this.pickers && this.pickers[name];
    if (picker && picker.input && picker.input.classList) {
      picker.input.classList.remove('is-valid');
      picker.input.classList.remove('is-invalid');
      if (value || touched) {
        picker.input.classList.add(err ? 'is-invalid' : 'is-valid');
      }
    }
    if (msgEl) {
      if (err && (value || touched)) {
        msgEl.textContent = err;
        if (msgEl.classList) { msgEl.classList.add('field-msg--error'); msgEl.classList.remove('field-msg--ok'); }
      } else if (!err && value) {
        msgEl.textContent = '✓';
        if (msgEl.classList) { msgEl.classList.add('field-msg--ok'); msgEl.classList.remove('field-msg--error'); }
      } else {
        msgEl.textContent = '';
        if (msgEl.classList) { msgEl.classList.remove('field-msg--error'); msgEl.classList.remove('field-msg--ok'); }
      }
    }
    return err;
  };
  GoinceCheckout.prototype.validateForm = function (touched) {
    var self = this;
    var errors = {};
    FIELDS.forEach(function (name) {
      var err = self.showField(name, touched);
      if (err) errors[name] = err;
    });
    // feat/checkout-admin-controls: minimum order amount — the
    // button stays disabled with a plain hint until the subtotal
    // reaches it. The server re-checks at order time.
    var minErr = minOrderError();
    if (minErr) errors.min_order = minErr;
    var valid = Object.keys(errors).length === 0;
    if (self.btn) self.btn.disabled = !valid;
    if (self.hint) {
      self.hint.textContent = minErr || (valid ? '' : 'Fill in your name, phone and address to place the order.');
      self.hint.style.display = (minErr || !valid) ? '' : 'none';
    }
    return { valid: valid, errors: errors };
  };
  GoinceCheckout.prototype.populateAreas = function (selectedArea) {
    var districtEl = this.el('district');
    var areaEl = this.el('area');
    if (!districtEl || !areaEl) return;
    var district = String(districtEl.value || '').trim();
    var areas = (BD.areas && BD.areas[district]) || [];
    var html = '<option value="">Select area / thana</option>';
    areas.forEach(function (a) {
      html += '<option value="' + esc(a) + '"' + (a === selectedArea ? ' selected' : '') + '>' + esc(a) + '</option>';
    });
    areaEl.innerHTML = html;
    if (selectedArea && areas.indexOf(selectedArea) !== -1) areaEl.value = selectedArea;
    else areaEl.value = '';
    // The area picker shows the same value as the select — a
    // district change clears it (see the district change
    // listener below), a pre-fill sets it.
    if (this.pickers && this.pickers.area) this.pickers.area.syncFromSelect();
  };
  // E5 — Dhaka district suggests the Inside Dhaka zone, any other
  // district suggests Outside Dhaka; the customer can still change
  // the zone by hand afterwards (updateTotal re-prices on change).
  GoinceCheckout.prototype.suggestZone = function () {
    var district = String(this.get('district') || '').trim();
    var zone = this.doc.getElementById ? this.doc.getElementById('delivery_area') : null;
    if (!zone || !district) return;
    zone.value = district === 'Dhaka' ? 'inside_dhaka' : 'outside_dhaka';
    if (typeof window !== 'undefined' && typeof window.updateTotal === 'function') window.updateTotal();
  };
  GoinceCheckout.prototype.init = function () {
    var self = this;
    if (!self.form) return self;
    // Pre-filled district (logged-in customer, E3): build its areas.
    var areaEl = self.el('area');
    var presetArea = areaEl ? areaEl.getAttribute('data-selected') : null;
    if (self.get('district')) self.populateAreas(presetArea || '');
    // Searchable district + area pickers
    // (feat/checkout-village-district-search): the native
    // selects stay the submitted controls; the pickers only add
    // type-to-filter + keyboard on top. Area options are read
    // live from BD, so they always follow the chosen district.
    var districtEl = self.el('district');
    if (districtEl) {
      self.pickers.district = new SearchPicker(doc, districtEl, {
        placeholder: 'Type to search districts…',
        getOptions: function () { return (BD.districts || []).slice(); },
      });
      self.pickers.district.onInput = function () { self.showField('district', true); self.validateForm(true); };
    }
    if (areaEl) {
      self.pickers.area = new SearchPicker(doc, areaEl, {
        placeholder: 'Type to search areas…',
        getOptions: function () {
          var d = String(self.get('district') || '').trim();
          return ((BD.areas && BD.areas[d]) || []).slice();
        },
      });
      self.pickers.area.onInput = function () { self.showField('area', true); self.validateForm(true); };
    }
    FIELDS.forEach(function (name) {
      var el = self.el(name);
      if (!el || !el.addEventListener) return;
      el.addEventListener('input', function () { self.showField(name, true); self.validateForm(true); });
      el.addEventListener('change', function () { self.showField(name, true); self.validateForm(true); });
    });
    if (districtEl && districtEl.addEventListener) {
      districtEl.addEventListener('change', function () {
        self.populateAreas('');
        self.suggestZone();
        self.validateForm(true);
      });
    }
    // Area change (a pick, or the select) re-validates; the
    // merged address_line text is untouched by it — the customer
    // typed the village into that same box.
    if (areaEl && areaEl.addEventListener) {
      areaEl.addEventListener('change', function () {
        self.validateForm(true);
      });
    }
    // The Transaction ID rule follows the payment method (E4): a
    // switch to bKash/Nagad/Rocket must re-validate immediately,
    // even though payment_method itself has no ✓/error display.
    var paymentEl = self.el('payment_method');
    if (paymentEl && paymentEl.addEventListener) {
      paymentEl.addEventListener('change', function () {
        // PR #92 — defense in depth: the Transaction ID box must
        // follow the payment method even if the inline
        // onchange="toggleTxnField()" attribute is ever blocked
        // again. It was, site-wide, by Helmet's script-src-attr
        // 'none' default (PR #90) — the live checkout stopped
        // revealing the Transaction ID field while this listener
        // (addEventListener) kept working. toggleTxnField is
        // idempotent — it only sets display / required / text —
        // so running it twice (inline attribute + this listener)
        // is harmless. Guarded: the inline script that defines
        // it loads after this file, so check at event time.
        if (typeof window !== 'undefined' && typeof window.toggleTxnField === 'function') window.toggleTxnField();
        self.validateForm(true);
      });
    }
    // PR #92 — same for the delivery zone: its only wiring was the
    // inline onchange="updateTotal()". suggestZone() calls
    // updateTotal only after a district change, not when the
    // customer changes the zone by hand.
    var zoneEl = self.el('delivery_area');
    if (zoneEl && zoneEl.addEventListener) {
      zoneEl.addEventListener('change', function () {
        if (typeof window !== 'undefined' && typeof window.updateTotal === 'function') window.updateTotal();
      });
    }
    if (self.form.addEventListener) {
      self.form.addEventListener('submit', function (ev) {
        var result = self.validateForm(true);
        if (!result.valid) {
          if (ev && ev.preventDefault) ev.preventDefault();
          var firstBad = null;
          var firstBadName = null;
          FIELDS.some(function (name) {
            if (result.errors[name]) { firstBad = self.el(name); firstBadName = name; return true; }
            return false;
          });
          // A hidden select cannot take focus — focus the picker
          // input the customer actually sees.
          var focusEl = firstBad;
          if (firstBadName && self.pickers && self.pickers[firstBadName] && self.pickers[firstBadName].input) {
            focusEl = self.pickers[firstBadName].input;
          }
          if (focusEl && focusEl.focus) focusEl.focus();
        }
        // Valid: do nothing — the PR #81 lock (inline in the view)
        // disables the button and shows its spinner from here.
      });
    }
    self.validateForm(false);
    return self;
  };

  function boot(doc) {
    var inst = new GoinceCheckout(doc);
    inst.init();
    // Exposed for the test suite (scripts/test-checkout.js drives
    // the pickers through the booted instance).
    if (typeof window !== 'undefined' && window.GoinceCheckout) window.GoinceCheckout.booted = inst;
    return inst;
  }

  if (typeof window !== 'undefined') {
    window.GoinceCheckout = {
      validateField: validateField,
      isValidBdPhone: isValidBdPhone,
      isValidEmail: isValidEmail,
      SearchPicker: SearchPicker,
      configureCheckoutSettings: configureCheckoutSettings,
      boot: boot,
    };
    var doc = window.document;
    if (doc) {
      if (doc.readyState === 'loading' && doc.addEventListener) {
        doc.addEventListener('DOMContentLoaded', function () { boot(doc); });
      } else {
        boot(doc);
      }
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { validateField: validateField, isValidBdPhone: isValidBdPhone, isValidEmail: isValidEmail, SearchPicker: SearchPicker, GoinceCheckout: GoinceCheckout, configureCheckoutSettings: configureCheckoutSettings, boot: boot };
  }
})();
