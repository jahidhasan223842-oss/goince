// Console redesign helpers (feat/chat-console-redesign): country
// flag avatars + the "Visited before the chat" page trail.
//
// Pure functions only — the server and the tests share exactly this
// cleaning, so what is stored/displayed can never drift from what is
// verified. No fake data: an unknown country yields NO flag (the
// avatar falls back to initials), and visited pages are only the
// shop paths the widget actually reported.
'use strict';

// Country NAME -> ISO code for rows stored before country_code
// existed (the shop token used to carry the name only). Covers the
// countries Goince customers realistically come from plus common
// expatriate locations; anything else honestly shows no flag until
// the visitor's next chat carries the code from GeoIP.
const COUNTRY_NAME_TO_CODE = {
  bangladesh: 'BD', india: 'IN', pakistan: 'PK', nepal: 'NP',
  'sri lanka': 'LK', bhutan: 'BT', maldives: 'MV', myanmar: 'MM',
  china: 'CN', japan: 'JP', 'south korea': 'KR', 'korea, republic of': 'KR',
  malaysia: 'MY', singapore: 'SG', thailand: 'TH', indonesia: 'ID',
  philippines: 'PH', vietnam: 'VN', 'hong kong': 'HK', taiwan: 'TW',
  'united arab emirates': 'AE', 'saudi arabia': 'SA', qatar: 'QA',
  kuwait: 'KW', oman: 'OM', bahrain: 'BH', iraq: 'IQ', iran: 'IR',
  turkey: 'TR', egypt: 'EG', 'united kingdom': 'GB', ireland: 'IE',
  'united states': 'US', canada: 'CA', australia: 'AU',
  'new zealand': 'NZ', germany: 'DE', france: 'FR', italy: 'IT',
  spain: 'ES', portugal: 'PT', netherlands: 'NL', belgium: 'BE',
  sweden: 'SE', norway: 'NO', denmark: 'DK', finland: 'FI',
  switzerland: 'CH', austria: 'AT', poland: 'PL', greece: 'GR',
  russia: 'RU', ukraine: 'UA', 'south africa': 'ZA', nigeria: 'NG',
  kenya: 'KE', ghana: 'GH', brazil: 'BR', mexico: 'MX',
  argentina: 'AR', chile: 'CL', colombia: 'CO', peru: 'PE',
};

function cleanCountryCode(value) {
  const code = String(value == null ? '' : value).trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}
function countryCodeFor(countryCode, countryName) {
  return cleanCountryCode(countryCode)
    || COUNTRY_NAME_TO_CODE[String(countryName || '').trim().toLowerCase()]
    || null;
}
// Regional-indicator flag emoji from an ISO 3166-1 alpha-2 code.
function flagEmoji(countryCode, countryName) {
  const code = countryCodeFor(countryCode, countryName);
  if (!code) return '';
  return String.fromCodePoint(
    0x1f1e6 + code.charCodeAt(0) - 65,
    0x1f1e6 + code.charCodeAt(1) - 65);
}

// ---- visited-pages trail ----
// The widget reports the shop pages the visitor viewed (title +
// path + time). Privacy: paths ONLY — query strings/fragments are
// stripped here even if a client sends them, full URLs and
// protocol-relative tricks are refused, titles are capped, and the
// trail keeps at most the last 10 distinct consecutive pages.
const VISITED_CAP = 10;
function cleanVisitedPage(entry) {
  if (!entry || typeof entry !== 'object') return null;
  let p = String(entry.path || entry.url || '').trim();
  // Accept a same-shop absolute URL by reducing it to its path;
  // any other host is refused outright (only goince.com pages).
  const urlMatch = p.match(/^https?:\/\/([^/]+)(\/.*)?$/i);
  if (urlMatch) {
    if (!/(^|\.)goince\.com$/i.test(urlMatch[1])) return null;
    p = urlMatch[2] || '/';
  }
  p = p.split(/[?#]/)[0];
  if (!p.startsWith('/') || p.startsWith('//')) return null;
  if (/[\s<>"'\\]/.test(p)) return null;
  p = p.slice(0, 255);
  const title = String(entry.title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  let ts = Number(entry.ts || entry.at || 0);
  if (!Number.isFinite(ts) || ts <= 0 || ts > Date.now() + 24 * 60 * 60 * 1000) ts = null;
  return { title: title || p, path: p, ts };
}
function cleanVisitedPages(input) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  for (const entry of list.slice(-40)) {
    const clean = cleanVisitedPage(entry);
    if (!clean) continue;
    const prev = out[out.length - 1];
    if (prev && prev.path === clean.path) {
      // Same page again (reload / title settled): keep the newest.
      out[out.length - 1] = clean;
      continue;
    }
    out.push(clean);
  }
  return out.slice(-VISITED_CAP);
}
// Merge a newly reported trail into the stored one: the widget
// sends its whole local trail each time, so the union by
// (path, ts) oldest-first, capped, is the honest history.
function mergeVisitedPages(stored, incoming) {
  const seen = new Set();
  const all = [...cleanVisitedPages(stored), ...cleanVisitedPages(incoming)]
    .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const out = [];
  for (const page of all) {
    const key = page.path + '@' + (page.ts || '');
    if (seen.has(key)) continue;
    seen.add(key);
    const prev = out[out.length - 1];
    if (prev && prev.path === page.path && !page.ts) continue;
    out.push(page);
  }
  return out.slice(-VISITED_CAP);
}
function parseVisitedPages(json) {
  if (Array.isArray(json)) return cleanVisitedPages(json);
  if (!json || typeof json !== 'string') return [];
  try { return cleanVisitedPages(JSON.parse(json)); } catch (e) { return []; }
}

module.exports = {
  COUNTRY_NAME_TO_CODE, cleanCountryCode, countryCodeFor, flagEmoji,
  VISITED_CAP, cleanVisitedPage, cleanVisitedPages, mergeVisitedPages,
  parseVisitedPages,
};
