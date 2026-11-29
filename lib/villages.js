// Village lookup for the checkout address picker
// (feat/checkout-village-dropdown).
//
// DATA — Bangladesh has ~90,000 villages. Ours come from the
// independent derived dataset montasim/bangladesh-location-registry
// ("address-bd-data"), BBS Population & Housing Census 2022 based,
// release data-2026.08.04: 8 divisions, 64 zillas, 495 upazilas,
// 4,762 unions, 90,049 villages. It is NOT an official Government
// of Bangladesh publication. The seed files under
// data/villages/ (one compact JSON per division, 4.6 MB total —
// NOT the ~48.5 MiB unpacked npm package) were generated from that
// release by scripts/build-village-data.py, which also wrote
// data/villages/coverage.json: 482 of our 511 checkout areas
// matched an upazila (the 29 unmatched are city thanas with no
// villages — Dhaka / Chattogram / Khulna thanas, Tongi — plus
// Rajshahi Sadar, Char Rajibpur and Zanjira, which has no matching
// upazila). Villages sit under unions under upazilas, so the
// generator joined village -> union -> upazila and canonicalised
// upazila spellings to OUR checkout area names (52 documented
// aliases, e.g. Morelganj -> Morrelganj, Adarsha Sadar ->
// Cumilla Sadar) — the runtime below does a plain exact lookup
// on (district, area), no fuzzy matching at request time.
//
// STORAGE CHOICE — per-division JSON files read server-side, NOT
// a DB table and NOT a live external API at order time. Reasons:
// the data is read-only reference geography (it never changes per
// order); a 90k-row boot seed would slow every server start and
// every deploy; and a division file is loaded LAZILY (only on the
// first /api/villages call for that division) and cached in
// memory, so the checkout PAGE itself loads no village data at
// all and stays exactly as fast as before. The checkout never
// depends on the dataset being reachable — a missing file or a
// bad district/area simply answers matchedArea: false and the
// customer types their village as free text, exactly as before.
//
// FREE-TEXT FALLBACK — the picker is a suggestion, never a gate:
// a village that is not in the list (spelling differs, area
// unmatched, no match) is typed and saved as-is. The server
// never validates the village against this list
// (lib/checkout.js validateCheckoutFields accepts any text).
'use strict';

const fs = require('fs');
const path = require('path');
const { DISTRICTS, areasFor } = require('./bd-districts');

const SOURCE = 'montasim/bangladesh-location-registry';
const SNAPSHOT = '2026.08.04';
const TOTAL_VILLAGES = 90049;
const SEARCH_LIMIT_DEFAULT = 20;
const SEARCH_LIMIT_MAX = 50;
const MIN_QUERY_LENGTH = 2;

let DATA_DIR = path.join(__dirname, '..', 'data', 'villages');
let districtDivision = null; // { district: division } — lazy
let coverageCache = null;
const divisionCache = {}; // slug -> { division, count, byArea: Map<key, string[]> }

// Tests may point the loader at a stubbed data dir.
function setDataDirForTests(dir) {
  DATA_DIR = dir;
  districtDivision = null;
  coverageCache = null;
  for (const k of Object.keys(divisionCache)) delete divisionCache[k];
}

function divisionSlug(division) {
  return String(division || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function loadDistrictDivision() {
  if (!districtDivision) {
    try {
      districtDivision = JSON.parse(
        fs.readFileSync(path.join(DATA_DIR, 'district-division.json'), 'utf8'));
    } catch (e) { districtDivision = {}; }
  }
  return districtDivision;
}

function divisionForDistrict(district) {
  return loadDistrictDivision()[district] || null;
}

// Load one division file and index it by "district\0area" ->
// sorted UNIQUE village names (the same name can repeat across
// unions of one upazila — the picker shows it once). Cached:
// the file is parsed at most once per process.
function loadDivision(division) {
  const slug = divisionSlug(division);
  if (divisionCache[slug]) return divisionCache[slug];
  const entry = { division, count: 0, byArea: new Map() };
  divisionCache[slug] = entry; // cache even on failure: a missing file stays empty
  try {
    const data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, slug + '.json'), 'utf8'));
    entry.count = data.count || (data.villages || []).length;
    const sets = new Map();
    for (const row of data.villages || []) {
      const name = String(row[0] || '').trim();
      const upazila = String(row[2] || '').trim();
      const district = String(row[3] || '').trim();
      if (!name || !upazila || !district) continue;
      const key = district + '\0' + upazila;
      if (!sets.has(key)) sets.set(key, new Set());
      sets.get(key).add(name);
    }
    for (const [key, set] of sets) entry.byArea.set(key, Array.from(set).sort());
  } catch (e) { /* missing/unreadable file: this division has no villages */ }
  return entry;
}

// Full (deduplicated, sorted) village list for one checkout area.
// matchedArea is false when the district has no division file or
// the area has no villages in the dataset (city thana, unmatched
// spelling) — the caller must fall back to free text then.
function villagesFor(district, area) {
  const d = String(district || '').trim();
  const a = String(area || '').trim();
  if (!d || !a) return { villages: [], matchedArea: false };
  const division = divisionForDistrict(d);
  if (!division) return { villages: [], matchedArea: false };
  const names = loadDivision(division).byArea.get(d + '\0' + a);
  if (!names) return { villages: [], matchedArea: false };
  return { villages: names.slice(), matchedArea: true };
}

// Pure filter: case-insensitive substring match, capped at limit.
// Exported so the test suite can drive it without any files.
function filterNames(names, q, limit) {
  const query = String(q || '').trim().toLowerCase();
  const lim = Math.max(1, Math.min(SEARCH_LIMIT_MAX, parseInt(limit, 10) || SEARCH_LIMIT_DEFAULT));
  const all = Array.isArray(names) ? names : [];
  if (!query) return { villages: all.slice(0, lim), total: all.length, limit: lim };
  const hit = all.filter((n) => String(n).toLowerCase().indexOf(query) !== -1);
  return { villages: hit.slice(0, lim), total: hit.length, limit: lim };
}

// Search villages of ONE area. `q` shorter than 2 letters is a
// browse (first N names) — the picker shows options on focus;
// typing 2+ letters filters. Unknown district / area that is not
// one of the district's areas answers matchedArea: false with no
// names (free-text fallback), never an error.
function searchVillages(opts) {
  const o = opts || {};
  const district = String(o.district || '').trim();
  const area = String(o.area || '').trim();
  const q = String(o.q || '').trim();
  const lim = Math.max(1, Math.min(SEARCH_LIMIT_MAX, parseInt(o.limit, 10) || SEARCH_LIMIT_DEFAULT));
  if (!district || !DISTRICTS.includes(district)) {
    return { district, area, q, villages: [], total: 0, matchedArea: false, limit: lim };
  }
  if (!area || areasFor(district).indexOf(area) === -1) {
    return { district, area, q, villages: [], total: 0, matchedArea: false, limit: lim };
  }
  const { villages, matchedArea } = villagesFor(district, area);
  if (!matchedArea) return { district, area, q, villages: [], total: 0, matchedArea: false, limit: lim };
  const f = filterNames(villages, q, lim);
  return { district, area, q, villages: f.villages, total: f.total, matchedArea: true, limit: f.limit };
}

// GET /api/villages handler (pure: no req/res — routes/shop.js
// wraps it). Always 200 JSON: a bad district/area is an empty
// list with matchedArea: false, never a 4xx — the picker treats
// it as "type your village yourself".
function handleVillagesApi(query) {
  const started = Date.now();
  const r = searchVillages(query || {});
  return {
    status: 200,
    body: {
      district: r.district,
      area: r.area,
      q: r.q,
      villages: r.villages,
      total: r.total,
      matchedArea: r.matchedArea,
      limit: r.limit,
      tookMs: Date.now() - started,
    },
  };
}

// The build-time coverage report (data/villages/coverage.json):
// how many of our 511 areas matched, which did not, and the
// alias list. Served to nobody — it is the audit trail for the
// PR body and the test suite.
function getCoverage() {
  if (!coverageCache) {
    try {
      coverageCache = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'coverage.json'), 'utf8'));
    } catch (e) { coverageCache = null; }
  }
  return coverageCache;
}

module.exports = {
  SOURCE,
  SNAPSHOT,
  TOTAL_VILLAGES,
  SEARCH_LIMIT_DEFAULT,
  SEARCH_LIMIT_MAX,
  MIN_QUERY_LENGTH,
  divisionForDistrict,
  loadDivision,
  villagesFor,
  filterNames,
  searchVillages,
  handleVillagesApi,
  getCoverage,
  setDataDirForTests,
};
