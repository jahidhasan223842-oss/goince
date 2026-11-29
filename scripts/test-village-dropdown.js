// Village dropdown — feat/checkout-village-dropdown.
//
//   (a) Chuadanga → Chuadanga Sadar returns REAL villages from the
//       dataset (spot-checked against the committed seed file +
//       coverage.json, not just the lib's own index).
//   (b) Typing filters the village list; picking fills the field
//       (the REAL public/js/checkout.js VillagePicker in a stubbed
//       DOM, API stubbed through the real lib/villages search).
//   (c) Free-text village saves when there is no match and when
//       the area is unmatched (server validation + API answer).
//   (d) The API returns JSON, limited + fast — on the real data
//       and on a stubbed data dir.
//   (e) A picked village composes into the address and round-trips.
//   (f) The PR #103 village mode (Required / Optional / Hidden)
//       still works with the picker.
//   (g) No-JS: the plain text input still submits.
//
// No live MySQL needed: source checks + the real lib/villages.js
// on the committed seed files + the real public/js/checkout.js in
// a stubbed DOM (vm sandbox) + direct EJS renders.
//
// Run:  node scripts/test-village-dropdown.js
// Exit code 0 = all checks passed.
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
  check('round-trip (e): a PICKED village composes into the address and parses back into the village field',
    (() => {
      const composed = co.composeAddress({ district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'House 12, Road 5', village: 'Begampur Bagulapara' });
      const p = co.parseStoredAddress(composed);
      return composed === 'House 12, Road 5, Begampur Bagulapara, Chuadanga Sadar, Chuadanga'
        && p.district === 'Chuadanga' && p.area === 'Chuadanga Sadar'
        && p.addressLine === 'House 12, Road 5' && p.village === 'Begampur Bagulapara';
    })());
  check('round-trip (e): the old village/gram rule still works alongside the exact-name leg (Rampura Village, Sonar Gram)',
    co.parseStoredAddress('House 12, Road 5, Rampura Village, Dhanmondi, Dhaka').village === 'Rampura Village'
    && co.parseStoredAddress('Bari 3, Sonar Gram, Agrabad, Chattogram').village === 'Sonar Gram');
  check('round-trip (e): a house-line segment that is NOT a village of that area stays in the house-line (Rampura in Dhanmondi)',
    (() => {
      const p = co.parseStoredAddress('House 1, Rampura, Dhanmondi, Dhaka');
      return p.village === '' && p.addressLine === 'House 1, Rampura';
    })());
  check('free-text (c): a typed village in an unmatched area still composes and validates — the text is never dropped, even though pre-fill keeps it in the house-line (no village list there)',
    (() => {
      const composed = co.composeAddress({ district: 'Dhaka', area: 'Dhanmondi', address_line: 'House 12, Road 5', village: 'Sonar Para' });
      const p = co.parseStoredAddress(composed);
      return composed === 'House 12, Road 5, Sonar Para, Dhanmondi, Dhaka'
        && p.addressLine.includes('Sonar Para')
        && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Dhaka', area: 'Dhanmondi', address_line: 'H 12', village: 'Sonar Para' }).ok === true;
    })());
  check('free-text (c): validateCheckoutFields accepts ANY village text (picked, typed, made-up) and an empty village — the server never checks the list',
    co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: 'Begampur Bagulapara' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: 'My Made Up Village' }).ok === true
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: '' }).ok === true);

  // ---------- 4. Route + view source ----------
  check('route: GET /api/villages is registered in routes/shop.js and delegates to lib/villages (no DB, no external call)',
    /router\.get\('\/api\/villages'/.test(shopRoutes)
    && /handleVillagesApi\(req\.query/.test(shopRoutes)
    && /require\('\.\.\/lib\/villages'\)/.test(shopRoutes));
  check('view: the village input is wrapped in a .search-picker container inside the hidden-mode gate, with a search-or-type hint',
    checkoutEjs.includes('<% if (_villageMode !== \'hidden\') { %>')
    && checkoutEjs.includes('<div class="search-picker village-picker" data-picker-field="village">')
    && checkoutEjs.indexOf('<div class="search-picker village-picker"') > checkoutEjs.indexOf("<% if (_villageMode !== 'hidden') { %>")
    && checkoutEjs.includes('Pick your village from the list once you choose a district and area'));
  check('no-JS (g): the village field is still a plain text <input name="village"> — never a <select> — so the form submits without JS',
    /<input type="text" id="village" name="village"/.test(checkoutEjs)
    && !/<select[^>]*name="village"/.test(checkoutEjs)
    && /village: village \|\| ''/.test(shopRoutes));
  check('perf: the checkout page inlines NO village data (no division file is read at render time — the API loads lazily on first query)',
    !/BD_VILLAGES|window\.VILLAGES/.test(checkoutEjs)
    && !checkoutEjs.includes('data/villages'));
  check('js: checkout.js exposes VillagePicker and builds it in init (input stays the submitted control)',
    /VillagePicker: VillagePicker,/.test(checkoutJs)
    && /self\.pickers\.village = new VillagePicker\(doc, villageEl,/.test(checkoutJs)
    && /\/api\/villages\?district=/.test(checkoutJs)
    && /fetchSuggestions/.test(checkoutJs));
  check('js: district/area change clears a picked village (it belonged to the old area), pre-fill never clears it (reset only on change events)',
    /self\.pickers\.village\) self\.pickers\.village\.reset\(\);/.test(checkoutJs)
    && /reset = function \(\) \{/.test(checkoutJs));

  // ---------- 5. The REAL VillagePicker in a stubbed DOM ----------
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
  const villageInput = makeStubEl('input');
  villageInput.id = 'village';
  villageInput.name = 'village';
  const fetchCalls = [];
  let fetchBehaviour = 'ok'; // 'ok' | 'unmatched' | 'down'
  function stubFetch(url) {
    fetchCalls.push(url);
    if (fetchBehaviour === 'down') return Promise.reject(new Error('network down'));
    const u = new URL(url, 'http://127.0.0.1');
    const data = fetchBehaviour === 'unmatched'
      ? { villages: [], total: 0, matchedArea: false }
      : vil.searchVillages({
        district: u.searchParams.get('district'),
        area: u.searchParams.get('area'),
        q: u.searchParams.get('q'),
        limit: u.searchParams.get('limit'),
      });
    return Promise.resolve({ json: () => Promise.resolve(data) });
  }
  const sandbox = {
    document: {
      readyState: 'complete',
      getElementById: () => null,
      querySelector: () => null,
      addEventListener() {},
      createElement(tag) { return makeStubEl(tag); },
    },
    setTimeout, clearTimeout, fetch: stubFetch,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(checkoutJs, sandbox);
  const GC = sandbox.GoinceCheckout;
  const tick = () => new Promise((r) => setTimeout(r, 25));
  check('dom (b): checkout.js boots in the stubbed DOM and exposes VillagePicker',
    !!GC && typeof GC.VillagePicker === 'function');
  let ctx = { district: 'Chuadanga', area: 'Chuadanga Sadar' };
  const picker = new GC.VillagePicker(sandbox.document, villageInput, {
    getContext: () => ctx, fetchFn: stubFetch, debounceMs: 0,
  });
  // Focus with no query → browse: first 20 villages listed.
  villageInput.fire('focus');
  await tick();
  check('dom (b): focusing the village box (district + area chosen) lists the first villages — Akundabaria is shown',
    picker.list.innerHTML.includes('Akundabaria') && picker.list.style.display === 'block'
    && fetchCalls.length >= 1 && fetchCalls[fetchCalls.length - 1].includes('district=Chuadanga'));
  // Typing filters.
  villageInput.value = 'Beg';
  villageInput.fire('input');
  await tick();
  check('dom (b): typing "Beg" filters the list to Begampur villages only (Akundabaria gone)',
    picker.list.innerHTML.includes('Begampur Bagulapara')
    && !picker.list.innerHTML.includes('Akundabaria')
    && picker.filtered.length === 6);
  // Keyboard: single match + Enter picks it.
  villageInput.value = 'Hatikata';
  villageInput.fire('input');
  await tick();
  check('dom (b): typing "Hatikata" leaves exactly one match',
    picker.filtered.length === 1 && picker.filtered[0] === 'Hatikata');
  villageInput.fire('keydown', { key: 'Enter', preventDefault() {} });
  check('dom (b): Enter with one match PICKS it — the input is filled with the village',
    villageInput.value === 'Hatikata' && picker.list.style.display === 'none');
  // Click-pick.
  villageInput.value = 'Beg';
  villageInput.fire('input');
  await tick();
  picker.onListClick({ target: { getAttribute: (k) => (k === 'data-value' ? 'Begampur Bagulapara' : null) } });
  check('dom (b): clicking a suggestion fills the input with that village',
    villageInput.value === 'Begampur Bagulapara');
  // Esc closes the list but keeps typed text (free text is valid).
  villageInput.value = 'My Own Village';
  villageInput.fire('input');
  await tick();
  villageInput.fire('keydown', { key: 'Escape', preventDefault() {} });
  check('dom (b): Esc closes the list and the typed text STAYS (free text is never reverted)',
    picker.list.style.display === 'none' && villageInput.value === 'My Own Village');
  // No match → the "typed village will be used" row, text stays submittable.
  villageInput.value = 'Zzz No Such Village';
  villageInput.fire('input');
  await tick();
  check('dom (b/c): no match shows "No listed village — your typed village will be used" and the typed text stays',
    picker.list.innerHTML.includes('No listed village') && villageInput.value === 'Zzz No Such Village');
  // No district/area → plain text input: no fetch, no list.
  fetchCalls.length = 0;
  ctx = { district: '', area: '' };
  villageInput.value = 'Anything';
  villageInput.fire('input');
  villageInput.fire('focus');
  await tick();
  check('dom (b): before District + Area are chosen the box is plain text — no fetch, no list',
    fetchCalls.length === 0 && picker.list.style.display === 'none');
  // Unmatched area → API says matchedArea false → no list, typing works.
  ctx = { district: 'Dhaka', area: 'Dhanmondi' };
  fetchBehaviour = 'unmatched';
  villageInput.value = 'Sonar Para';
  villageInput.fire('focus');
  await tick();
  check('dom (c): unmatched area (Dhaka / Dhanmondi) shows NO list — the customer just types their village',
    picker.list.style.display === 'none' && villageInput.value === 'Sonar Para');
  // API down → quiet, typing still works.
  fetchBehaviour = 'down';
  villageInput.value = 'Still Typing';
  villageInput.fire('input');
  await tick();
  check('dom (c): API failure stays quiet — no crash, no list, typed text intact (free-text fallback)',
    picker.list.style.display === 'none' && villageInput.value === 'Still Typing');
  fetchBehaviour = 'ok';
  // reset() clears a picked village (district/area change path).
  ctx = { district: 'Chuadanga', area: 'Chuadanga Sadar' };
  villageInput.value = 'Hatikata';
  picker.reset();
  check('dom (b): reset() (district/area change) clears the picked village',
    villageInput.value === '' && picker.list.style.display === 'none');

  // ---------- 6. PR #103 village mode still works with the picker (f) ----------
  check('modes (f): client validateField — village Required errors when empty, passes when typed; Optional never errors',
    GC.configureCheckoutSettings({ villageMode: 'required' })
    && GC.validateField('village', () => '') !== ''
    && GC.validateField('village', () => 'Hatikata') === ''
    && GC.configureCheckoutSettings({ villageMode: 'optional' })
    && GC.validateField('village', () => '') === '');
  check('modes (f): server validateCheckoutFields — village Required errors when empty, passes when typed (client + server agree)',
    co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: '' }, { checkout_village_mode: 'required' }).ok === false
    && co.validateCheckoutFields({ customer_name: 'Rohim', phone: '01814697896', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: 'Hatikata' }, { checkout_village_mode: 'required' }).ok === true
    && cs.fieldMode({ checkout_village_mode: 'hidden' }, 'village') === 'hidden');
  // Real EJS renders: hidden → no village field at all; required → required attr.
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
      form: { customer_name: '', email: '', phone: '', district: '', area: '', address_line: '', village: '' },
      prefill: null, isLoggedIn: false,
      checkoutSettings: cs.viewModel({ checkout_village_mode: 'hidden' }),
    }));
  } catch (e) { check('render hidden: checkout renders with village Hidden', false, String(e && e.message)); }
  if (hiddenHtml) {
    // HONEST UPDATE (fix/village-picker-live-2): the bare 'village-picker'
    // substring now also matches the stale-script self-heal guard's
    // comment (fix/village-picker-live-2), which renders unconditionally
    // after the checkout.js tag — it is a script, not village UI. The
    // check now pins the exact picker WRAPPER element instead.
    check('modes (f): village Hidden renders NO village input, NO picker wrapper, NO hint',
      !hiddenHtml.includes('id="village"') && !hiddenHtml.includes('<div class="search-picker village-picker"')
      && !hiddenHtml.includes('Pick your village from the list'));
  }
  let requiredHtml = '';
  try {
    requiredHtml = await renderFile(checkoutPath, Object.assign({}, baseLocals, checkoutLocals, {
      form: { customer_name: '', email: '', phone: '', district: 'Chuadanga', area: 'Chuadanga Sadar', address_line: 'H 12', village: 'Hatikata' },
      prefill: null, isLoggedIn: false,
      checkoutSettings: cs.viewModel({ checkout_village_mode: 'required' }),
    }));
  } catch (e) { check('render required: checkout renders with village Required', false, String(e && e.message)); }
  if (requiredHtml) {
    check('modes (f): village Required renders the picker input WITH required + the picked value pre-filled',
      requiredHtml.includes('id="village" name="village" value="Hatikata"') && /id="village"[^>]*required/.test(requiredHtml)
      && requiredHtml.includes('village-picker'));
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures:'); failures.forEach((f) => console.log(`  - ${f}`)); }
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH:', e && e.stack || e);
  process.exit(1);
});
