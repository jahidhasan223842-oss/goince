// Village dropdown — feat/checkout-village-dropdown.
//
//   fix/checkout-merge-address-village: the checkout-page picker
//   is RETIRED (donal's decision — the list never opened live
//   despite PRs #104–#106). What this suite now pins:
//   (a) Chuadanga → Chuadanga Sadar returns REAL villages from the
//       dataset (spot-checked against the committed seed file +
//       coverage.json, not just the lib's own index). — KEPT
//   (b) The merged address field: village text typed into the
//       single address_line box validates, survives district
//       changes, and never triggers an /api/villages fetch (the
//       REAL public/js/checkout.js in a stubbed DOM).
//   (c) Free-text village inside address_line saves when there is
//       no match and when the area is unmatched (server validation).
//   (d) The API returns JSON, limited + fast — on the real data
//       and on a stubbed data dir. — KEPT (the API stays)
//   (e) A village typed in the merged field composes into the
//       address and parses back wholly into addressLine.
//   (f) The PR #103 village mode is INERT — Required / Optional /
//       Hidden no longer change checkout rendering or validation;
//       only the address_line mode governs the merged field.
//   (g) No-JS: the plain text address_line input still submits.
//
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const os = require('os');
const ejs = require('ejs');
const vm = require('vm');
const renderFile = util.promisify(ejs.renderFile);

const checkoutJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'checkout.js'), 'utf8');
const checkoutEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'checkout.ejs'), 'utf8');
const shopRoutes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'shop.js'), 'utf8');
const checkoutPath = path.join(__dirname, '..', 'views', 'checkout.ejs');

const { DISTRICTS, AREAS } = require('../lib/bd-districts');
const co = require('../lib/checkout');
const vil = require('../lib/villages');
const cs = require('../lib/checkout-settings');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

(async () => {
  // ---------- 1. The dataset: real villages, real coverage ----------
  const coverage = vil.getCoverage();
  check('data: lib reports the montasim/bangladesh-location-registry snapshot 2026.08.04 (BBS Census 2022 based, NOT a GoB publication)',
    vil.SOURCE === 'montasim/bangladesh-location-registry' && vil.SNAPSHOT === '2026.08.04'
    && vil.TOTAL_VILLAGES === 90049);
  check('data: coverage says 482 of 511 checkout areas matched an upazila (88,284 villages reachable), 29 unmatched',
    coverage && coverage.totalAreas === 511 && coverage.matchedAreas === 482
    && coverage.unmatchedAreas.length === 29
    && coverage.villagesUnderMatchedAreas === 88284);
  check('data: the 29 unmatched areas are the explainable ones (26 city thanas + Rajshahi Sadar + Char Rajibpur + Zanjira)',
    coverage.unmatchedAreas.every(([d, a]) =>
      (d === 'Dhaka' && ['Dhanmondi', 'Gulshan', 'Banani', 'Mirpur', 'Uttara', 'Mohammadpur', 'Motijheel', 'Tejgaon', 'Wari', 'Jatrabari', 'Badda', 'Khilgaon', 'Lalbagh', 'Ramna', 'Pallabi', 'Bashundhara'].includes(a))
      || (d === 'Chattogram' && ['Agrabad', 'Halishahar', 'Kotwali', 'Pahartali', 'Chandgaon', 'Bakalia'].includes(a))
      || (d === 'Khulna' && ['Khulna Sadar', 'Sonadanga', 'Khalishpur'].includes(a))
      || (d === 'Gazipur' && a === 'Tongi')
      || (d === 'Rajshahi' && a === 'Rajshahi Sadar')
      || (d === 'Kurigram' && a === 'Char Rajibpur')
      || (d === 'Shariatpur' && a === 'Zanjira'))
    && coverage.unmatchedAreas.length === 29);
  check('data: the committed seed is compact — 8 division files, ~4.6 MB total (not the ~48.5 MiB unpacked package)',
    (() => {
      const dir = path.join(__dirname, '..', 'data', 'villages');
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'coverage.json' && f !== 'district-division.json');
      const bytes = files.reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
      return files.length === 8 && bytes < 6 * 1024 * 1024 && bytes > 1024 * 1024;
    })());

  // (a) donal's example first: Chuadanga → Chuadanga Sadar.
  const chuSeed = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'data', 'villages', 'khulna.json'), 'utf8'));
  const chuRows = chuSeed.villages.filter((r) => r[2] === 'Chuadanga Sadar' && r[3] === 'Chuadanga');
  const chu = vil.villagesFor('Chuadanga', 'Chuadanga Sadar');
  check('data (a): Chuadanga Sadar has 147 village rows in the seed file, 143 unique names via the lib (dupes across unions deduped)',
    chuRows.length === 147 && chu.villages.length === 143 && chu.matchedArea === true
    && coverage.matchedAreaCounts['Chuadanga / Chuadanga Sadar'] === 147);
  check('data (a): spot-checked real Chuadanga Sadar villages are in BOTH the seed file and the lib answer (Akundabaria, Alokdia, Begampur Bagulapara, Uzalpur, Hatikata)',
    ['Akundabaria', 'Alokdia', 'Begampur Bagulapara', 'Uzalpur', 'Hatikata'].every((n) =>
      chuRows.some((r) => r[0] === n) && chu.villages.includes(n)));
  check('data (a): the other Chuadanga areas also have villages (Alamdanga 195, Damurhuda 110, Jibannagar 121 unique names)',
    vil.villagesFor('Chuadanga', 'Alamdanga').villages.length === 195
    && vil.villagesFor('Chuadanga', 'Damurhuda').villages.length === 110
    && vil.villagesFor('Chuadanga', 'Jibannagar').villages.length === 121);
  check('data: every matched area returns a sorted, deduplicated list (no repeats, alphabetical)',
    (() => {
      const names = vil.villagesFor('Chuadanga', 'Chuadanga Sadar').villages;
      return new Set(names).size === names.length
        && names.join('|') === names.slice().sort().join('|');
    })());
  check('data: district → division map covers all 64 districts (Chuadanga → Khulna)',
    vil.divisionForDistrict('Chuadanga') === 'Khulna'
    && DISTRICTS.every((d) => !!vil.divisionForDistrict(d)));

  // ---------- 2. Search + API handler (lib/villages.js) ----------
  check('search: typing "Beg" in Chuadanga Sadar returns 6 villages, all containing "beg"',
    (() => {
      const r = vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: 'Beg' });
      return r.total === 6 && r.matchedArea === true
        && r.villages.includes('Begampur Bagulapara')
        && r.villages.every((v) => v.toLowerCase().includes('beg'));
    })());
  check('search: matching is case-insensitive ("beg" == "BEG") and substring-based ("pur" finds 44)',
    vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: 'beg' }).total === 6
    && vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: 'BEG' }).total === 6
    && vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: 'pur' }).total === 44);
  check('search: no query is a browse — first 20 of 143, total reported',
    (() => {
      const r = vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: '' });
      return r.villages.length === 20 && r.total === 143 && r.villages[0] === '62 No. Aria';
    })());
  check('search: limit is honoured and clamped (limit=5 → 5, limit=500 → 50 max, limit missing → 20)',
    vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: '', limit: 5 }).villages.length === 5
    && vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: '', limit: 500 }).villages.length === 50
    && vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: '' }).limit === 20);
  check('search (c): unmatched area (Dhaka / Dhanmondi) and unknown district/area answer matchedArea false with no villages',
    vil.searchVillages({ district: 'Dhaka', area: 'Dhanmondi', q: 'Ram' }).matchedArea === false
    && vil.searchVillages({ district: 'Dhaka', area: 'Dhanmondi', q: 'Ram' }).villages.length === 0
    && vil.searchVillages({ district: 'Nowhere', area: 'X', q: 'a' }).matchedArea === false
    && vil.searchVillages({ district: 'Chuadanga', area: 'Not An Area', q: 'a' }).matchedArea === false
    && vil.searchVillages({ district: '', area: '', q: 'a' }).matchedArea === false);
  check('search: filterNames is pure and testable without files (substring, limit, empty query = first N)',
    vil.filterNames(['Alpha', 'Beta', 'Alphabet'], 'alph', 10).villages.length === 2
    && vil.filterNames(['Alpha', 'Beta', 'Alphabet'], '', 2).villages.length === 2
    && vil.filterNames(['Alpha', 'Beta'], 'zzz', 10).total === 0);
  // (d) API handler on the real data: JSON, limited, fast.
  const t0 = Date.now();
  const api = vil.handleVillagesApi({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: 'Beg', limit: 5 });
  const apiMs = Date.now() - t0;
  check('api (d): handleVillagesApi returns 200 + JSON body (district/area/q/villages/total/matchedArea/limit) in <100ms',
    api.status === 200 && JSON.parse(JSON.stringify(api.body)).matchedArea === true
    && api.body.villages.length === 5 && api.body.total === 6 && api.body.limit === 5
    && typeof api.body.tookMs === 'number' && apiMs < 100);
  check('api (d): a first load of the biggest shard (Chattogram, ~900 KB) parses in <500ms, then cached lookups are ~0ms',
    (() => {
      const s = Date.now();
      vil.searchVillages({ district: 'Chattogram', area: 'Fatikchhari', q: 'a' });
      const first = Date.now() - s;
      const s2 = Date.now();
      vil.searchVillages({ district: 'Chattogram', area: 'Fatikchhari', q: 'a' });
      const cached = Date.now() - s2;
      return first < 500 && cached < 50;
    })());
  // (d) …and on a stubbed data dir (proves the loader, not the files).
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'goince-villages-'));
  try {
    fs.writeFileSync(path.join(stubDir, 'district-division.json'),
      JSON.stringify({ TestDistrict: 'Test Division' }));
    fs.writeFileSync(path.join(stubDir, 'test-division.json'), JSON.stringify({
      division: 'Test Division', source: 'stub', snapshot: 'test', count: 3,
      villages: [['Stub Village One', 'U1', 'Test Area', 'TestDistrict'],
        ['Stub Village Two', 'U1', 'Test Area', 'TestDistrict'],
        ['Other Place', 'U2', 'Elsewhere', 'TestDistrict']],
    }));
    vil.setDataDirForTests(stubDir);
    // villagesFor does not check DISTRICTS, so the stub district works here.
    check('api (d): stubbed data dir — the loader reads whatever dir it is pointed at (3 stub villages, 2 in Test Area)',
      vil.villagesFor('TestDistrict', 'Test Area').villages.length === 2
      && vil.villagesFor('TestDistrict', 'Test Area').villages.includes('Stub Village One')
      && vil.villagesFor('TestDistrict', 'Elsewhere').villages.length === 1);
  } finally {
    vil.setDataDirForTests(path.join(__dirname, '..', 'data', 'villages'));
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
  check('api (d): after restoring the real data dir, Chuadanga Sadar answers again (no stub leakage)',
    vil.searchVillages({ district: 'Chuadanga', area: 'Chuadanga Sadar', q: 'Beg' }).total === 6);

  // ---------- 3. Round-trip + free-text (lib/checkout.js) ----------
  check('merged (e): a village typed INSIDE address_line composes into the address and parses back wholly into addressLine (no village field)',
    (() => {
      const composed = co.composeAddress({ district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'House 12, Road 5, Begampur Bagulapara' });
      const p = co.parseStoredAddress(composed);
      return composed === 'House 12, Road 5, Begampur Bagulapara, Chuadanga Sadar, Chuadanga'
        && p.district === 'Chuadanga' && p.area === 'Chuadanga Sadar'
        && p.addressLine === 'House 12, Road 5, Begampur Bagulapara' && p.village === '';
    })());
  check('merged (e): the old village/gram rule AND the exact-name leg are both gone — "Rampura Village" / "Sonar Gram" parse into addressLine now',
    co.parseStoredAddress('House 12, Road 5, Rampura Village, Dhanmondi, Dhaka').village === ''
    && co.parseStoredAddress('House 12, Road 5, Rampura Village, Dhanmondi, Dhaka').addressLine === 'House 12, Road 5, Rampura Village'
    && co.parseStoredAddress('Bari 3, Sonar Gram, Agrabad, Chattogram').village === ''
    && co.parseStoredAddress('Bari 3, Sonar Gram, Agrabad, Chattogram').addressLine === 'Bari 3, Sonar Gram');
  check('merged (e): a house-line segment that is NOT a village of that area stays in the house-line (Rampura in Dhanmondi)',
    (() => {
      const p = co.parseStoredAddress('House 1, Rampura, Dhanmondi, Dhaka');
      return p.village === '' && p.addressLine === 'House 1, Rampura';
    })());
  check('merged (c): a typed village inside address_line in an unmatched area still composes and validates — the text is never dropped',
    (() => {
      const composed = co.composeAddress({ district: 'Dhaka', area: 'Dhanmondi', address_line: 'House 12, Road 5, Sonar Para' });
      const p = co.parseStoredAddress(composed);
      return composed === 'House 12, Road 5, Sonar Para, Dhanmondi, Dhaka'
        && p.addressLine.includes('Sonar Para') && p.village === ''
        && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi', address_line: 'H 12, Sonar Para' }).ok === true;
    })());
  check('merged (c): validateCheckoutFields ignores a stale separate village field (any text, made-up, or empty) — the server never checks a list',
    co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: 'Begampur Bagulapara' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: 'My Made Up Village' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: '' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: '' }, { checkout_village_mode: 'required' }).ok === true);

  // ---------- 4. Route + view source ----------
  check('route: GET /api/villages is registered in routes/shop.js and delegates to lib/villages (no DB, no external call)',
    /router\.get\('\/api\/villages'/.test(shopRoutes)
    && /handleVillagesApi\(req\.query/.test(shopRoutes)
    && /require\('\.\.\/lib\/villages'\)/.test(shopRoutes));
  check('merged view: NO village input/wrapper/hint renders — the single merged address field carries the new label + placeholder',
    !checkoutEjs.includes('id="village"') && !checkoutEjs.includes('name="village"')
    && !checkoutEjs.includes('village-picker') && !checkoutEjs.includes('id="village-msg"')
    && !checkoutEjs.includes('_villageMode')
    && checkoutEjs.includes('<label for="address_line">House / Road / Landmark & Village')
    && checkoutEjs.includes('placeholder="e.g. House 12, Road 5, Rampura Village"'));
  check('no-JS (g): the merged address_line is still a plain text <input> — never a <select> — so the whole address (house/road/landmark + village) submits without JS; no village input exists',
    /<input type="text" id="address_line" name="address_line"/.test(checkoutEjs)
    && !/<select[^>]*name="address_line"/.test(checkoutEjs)
    && !checkoutEjs.includes('name="village"'));
  check('perf: the checkout page inlines NO village data (no division file is read at render time — the API loads lazily on first query)',
    !/BD_VILLAGES|window\.VILLAGES/.test(checkoutEjs)
    && !checkoutEjs.includes('data/villages'));
  check('merged js: checkout.js exposes NO VillagePicker, constructs none, and never builds an /api/villages query (the picker is retired; the API stays for future use)',
    !/function VillagePicker/.test(checkoutJs) && !/new VillagePicker/.test(checkoutJs)
    && !/VillagePicker: VillagePicker/.test(checkoutJs) && !/pickers\.village/.test(checkoutJs)
    && !/\/api\/villages\?district=/.test(checkoutJs) && !/fetchSuggestions/.test(checkoutJs)
    && /SearchPicker: SearchPicker,/.test(checkoutJs));
  check('merged js: district/area change no longer touches any village state (no pickers.village reset anywhere)',
    !/pickers\.village/.test(checkoutJs)
    && /self\.populateAreas\(''\);/.test(checkoutJs));

  // ---------- 5. The REAL checkout.js in a stubbed DOM — merged field ----------
  // The picker is gone, so this section boots the real script the
  // way the page does and drives the MERGED address box: district
  // → area wiring still works, village text typed into
  // address_line validates, a district change never clears it,
  // and NO /api/villages fetch is ever made.
  function makeStubEl(tag) {
    const el = {
      _tag: tag || 'div', _classes: new Set(), _attrs: {}, _listeners: {},
      textContent: '', innerHTML: '', value: '', disabled: false, selectedIndex: 0,
      options: [], dataset: {}, style: {}, name: '', focused: false, parentNode: null, nextSibling: null,
      classList: {
        add(c) { el._classes.add(c); },
        remove(c) { el._classes.delete(c); },
        contains(c) { return el._classes.has(c); },
      },
      setAttribute(k, v) { el._attrs[k] = String(v); },
      getAttribute(k) { return el._attrs[k] === undefined ? null : el._attrs[k]; },
      addEventListener(type, fn) { (el._listeners[type] = el._listeners[type] || []).push(fn); },
      fire(type, ev) { (el._listeners[type] || []).forEach((fn) => fn(ev || {})); },
      focus() { el.focused = true; },
    };
    return el;
  }
  const els5 = {};
  ['customer_name', 'email', 'phone', 'district', 'area', 'address_line', 'delivery_area', 'payment_method', 'txn-input', 'place-order-hint'].forEach((id) => { els5[id] = makeStubEl('input'); });
  ['customer_name-msg', 'email-msg', 'phone-msg', 'district-msg', 'area-msg', 'address_line-msg', 'transaction_id-msg'].forEach((id) => { els5[id] = makeStubEl('span'); });
  const form5 = makeStubEl('form');
  const btn5 = makeStubEl('button');
  els5.district.options = [{ value: '', dataset: {} }];
  els5.area.options = [{ value: '', dataset: {} }];
  els5.area.setAttribute('data-selected', '');
  els5.delivery_area.options = [{ value: 'inside_dhaka', dataset: { charge: '60' } }, { value: 'outside_dhaka', dataset: { charge: '120' } }];
  els5.delivery_area.value = 'inside_dhaka';
  els5.payment_method.options = [{ value: 'Cash on Delivery', dataset: {} }, { value: 'bKash', dataset: { number: '01814697896' } }];
  els5.payment_method.value = 'Cash on Delivery';
  const fetchCalls5 = [];
  function stubFetch5(url) {
    fetchCalls5.push(url);
    return Promise.resolve({ json: () => Promise.resolve({ villages: [], total: 0, matchedArea: false }) });
  }
  const sandbox5 = {
    document: {
      readyState: 'complete',
      getElementById(id) { return els5[id] || null; },
      querySelector(sel) {
        if (sel === '.checkout-form') return form5;
        if (sel === '.btn-place-order') return btn5;
        return null;
      },
      querySelectorAll() { return []; },
      addEventListener() {},
      createElement(tag) { return makeStubEl(tag); },
    },
    setTimeout, clearTimeout, fetch: stubFetch5,
    BD_DISTRICTS: { districts: DISTRICTS, areas: AREAS },
  };
  sandbox5.window = sandbox5;
  vm.runInNewContext(checkoutJs, sandbox5);
  const GC5 = sandbox5.GoinceCheckout;
  const inst5 = GC5.booted;
  check('dom (b): checkout.js boots in the stubbed DOM and exposes GoinceCheckout WITHOUT VillagePicker',
    !!GC5 && typeof GC5.boot === 'function' && GC5.VillagePicker === undefined);
  check('dom (b): boot builds district + area pickers only — there is no village picker on the instance',
    !!inst5 && !!inst5.pickers.district && !!inst5.pickers.area && inst5.pickers.village === undefined);
  // District → area wiring through the real init path.
  els5.customer_name.value = 'Rohim Uddin';
  els5.email.value = 'rohim@example.com';
  els5.phone.value = '01814697896';
  els5.district.value = 'Chuadanga';
  els5.district.fire('change');
  check('dom (b): choosing Chuadanga populates the Area select with Chuadanga Sadar (district → area wiring from init)',
    els5.area.innerHTML.includes('Chuadanga Sadar') && els5.delivery_area.value === 'outside_dhaka');
  els5.area.value = 'Chuadanga Sadar';
  els5.area.fire('change');
  els5.address_line.value = 'House 12, Road 5, Begampur Bagulapara';
  els5.address_line.fire('input');
  check('dom (b): typing village text into the merged address line shows ✓ + is-valid, and the complete form enables Place Order',
    els5['address_line-msg'].textContent === '✓' && els5.address_line.classList.contains('is-valid') && btn5.disabled === false);
  check('dom (b): typing in the merged field makes NO /api/villages fetch — the retired picker made that call, the merged box never does',
    fetchCalls5.length === 0, 'calls: ' + fetchCalls5.join(' | '));
  // A district change must NOT clear the merged text (the old
  // picker reset cleared a picked village on this event).
  els5.district.value = 'Dhaka';
  els5.district.fire('change');
  check('dom (b): changing district does NOT clear the merged address text (the village text stays in the box)',
    els5.address_line.value === 'House 12, Road 5, Begampur Bagulapara'
    && els5.area.innerHTML.includes('Dhanmondi'));
  // Clearing the merged line blocks the order (required by default).
  els5.address_line.value = '';
  els5.address_line.fire('input');
  check('dom (b): clearing the merged address line shows the required error and disables Place Order',
    els5['address_line-msg'].textContent.includes('house / road / landmark')
    && els5.address_line.classList.contains('is-invalid') && btn5.disabled === true);

  // ---------- 6. The PR #103 village mode is INERT now (f) ----------
  // The key is still stored (lib/checkout-settings.js keeps it),
  // but it no longer changes checkout rendering or validation —
  // only the ADDRESS_LINE mode governs the merged field.
  const GC6 = GC5;
  check('modes (f): client — a Required village mode changes nothing: validateField has no village rule, and address_line follows ONLY its own mode',
    GC6.configureCheckoutSettings({ villageMode: 'required', addressLineMode: 'required' })
    && GC6.validateField('village', () => '') === ''
    && GC6.validateField('village', () => 'Hatikata') === ''
    && GC6.validateField('address_line', () => '') !== ''
    && GC6.configureCheckoutSettings({ villageMode: 'required', addressLineMode: 'optional' })
    && GC6.validateField('address_line', () => '') === '');
  check('modes (f): server — village Required errors NOTHING when empty, village Hidden changes nothing; the address_line mode alone decides',
    co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: '' }, { checkout_village_mode: 'required' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: '' }, { checkout_village_mode: 'hidden' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: '', village: '' }, { checkout_village_mode: 'required', checkout_address_line_mode: 'required' }).ok === false
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: '', village: '' }, { checkout_address_line_mode: 'hidden' }).ok === true
    && cs.fieldMode({ checkout_village_mode: 'hidden' }, 'village') === 'hidden');
  // Real EJS renders: village Hidden AND village Required render
  // identically — NO village field in either; the merged field
  // follows the ADDRESS_LINE mode instead.
  const baseLocals = {
    siteName: 'Goince', siteSettings: {}, shopPhone: '+8801814697896', paymentMethods: [],
    assetUrl: (p) => p, userName: null, userPhotoUrl: null, cartCount: 0,
    menuCategories: [], menuById: {}, search: '',
    miniCart: [], miniCartSubtotal: 0, csrfToken: 'tok123',
    siteLogoAbs: '', siteFaviconAbs: '', siteOgImageAbs: '', siteUrl: 'http://127.0.0.1',
  };
  const checkoutLocals = {
    cart: [{ id: 3, name: 'BINBOND 2521 Watch', price: 990, quantity: 1 }],
    subtotal: 990, deliveryCharge: 60, total: 1050, coupon: null, discount: 0,
    deliveryZones: [
      { id: 1, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: 60, delivery_time: '1–2 days' },
      { id: 2, name: 'Outside Dhaka', slug: 'outside_dhaka', charge: 120, delivery_time: '3–5 days' },
    ],
    paymentMethods: [
      { method_name: 'bKash', number: '01814697896', payment_type: 'send_money', instructions: '' },
    ],
    gateway: { enabled: false, mode: 'manual', configured: false },
    allFreeShipping: false, codAllowed: true, error: null,
    bdDistricts: { districts: DISTRICTS, areas: AREAS },
  };
  let hiddenHtml = '';
  try {
    hiddenHtml = await renderFile(checkoutPath, Object.assign({}, baseLocals, checkoutLocals, {
      form: { customer_name: '', email: '', phone: '', district: '', area: '', address_line: '' },
      prefill: null, isLoggedIn: false,
      checkoutSettings: cs.viewModel({ checkout_village_mode: 'hidden' }),
    }));
  } catch (e) { check('render hidden: checkout renders with village Hidden', false, String(e && e.message)); }
  if (hiddenHtml) {
    check('modes (f): village Hidden renders NO village input, NO picker wrapper, NO hint — the merged field is still there',
      !hiddenHtml.includes('id="village"') && !hiddenHtml.includes('<div class="search-picker village-picker"')
      && !hiddenHtml.includes('Pick your village from the list')
      && hiddenHtml.includes('id="address_line" name="address_line"')
      && hiddenHtml.includes('House / Road / Landmark & Village'));
  }
  let requiredHtml = '';
  try {
    requiredHtml = await renderFile(checkoutPath, Object.assign({}, baseLocals, checkoutLocals, {
      form: { customer_name: '', email: '', phone: '', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12, Hatikata' },
      prefill: null, isLoggedIn: false,
      checkoutSettings: cs.viewModel({ checkout_village_mode: 'required' }),
    }));
  } catch (e) { check('render required: checkout renders with village Required', false, String(e && e.message)); }
  if (requiredHtml) {
    check('modes (f): village Required renders NO village field either — the mode is inert; the merged field holds the village text',
      !requiredHtml.includes('id="village"') && !requiredHtml.includes('name="village"')
      && requiredHtml.includes('value="H 12, Hatikata"')
      && requiredHtml.includes('House / Road / Landmark & Village'));
  }
  let lineHiddenHtml = '';
  try {
    lineHiddenHtml = await renderFile(checkoutPath, Object.assign({}, baseLocals, checkoutLocals, {
      form: { customer_name: '', email: '', phone: '', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: '' },
      prefill: null, isLoggedIn: false,
      checkoutSettings: cs.viewModel({ checkout_village_mode: 'required', checkout_address_line_mode: 'hidden' }),
    }));
  } catch (e) { check('render line-hidden: checkout renders with address_line Hidden + village Required', false, String(e && e.message)); }
  if (lineHiddenHtml) {
    check('modes (f): address_line Hidden hides the merged field EVEN when the village mode is Required — the address_line mode alone governs it',
      !lineHiddenHtml.includes('id="address_line"') && !lineHiddenHtml.includes('id="village"'));
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(`  - ${f}`)); }
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH:', e && e.stack || e);
  process.exit(1);
});
