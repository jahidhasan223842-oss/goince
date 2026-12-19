// Asset cache-busting: local CSS/JS-er version file-er CONTENT HASH
// theke neoa hoy (age mtime chhilo — mtime preserve hole purono ?v=
// theke jeto, SW stale file-i serve korto; ekhon content bodlei URL bodlay),
// jate deploy-e file bodle gele browser notun file-ta-i ane. Age version
// chhilo na bole purono cached CSS-e notun mobile drawer bina style-e
// desktop-e dekhacchilo (PR #39-er por duita browser-e dhora poreche).
// File na bodle version-o bodlay na, tai caching noshto hoy na.
//
// FIX (fix/village-picker-live) — PR #104-er live failure-er ROOT CAUSE:
// `js/checkout.js` ei ASSETS list-e CHHILO NA, tai assetUrl('/js/checkout.js')
// chirokal '/js/checkout.js?v=1' dito — file bodleo URL bodlato na.
// Service Worker (public/sw.js) /js/* stale-while-revalidate kore EXACT URL
// match-e, tai returning visitor-er browser-e cache-e thaka PR #104-er
// AGER checkout.js (VillagePicker chhara) prothom load-e serve hoto, ar
// background revalidate shudhu PORER load-er jonno cache update korto.
// Live-e thik etai hoyeche: EJS placeholder notun (server-rendered, fresh),
// District/Area picker kaj kore (purono file-eo chhilo), kintu Village
// suggestion list kokhono khole na — karon serve hoa file-e VillagePicker
// nei-i. Origin thik chhilo (live /js/checkout.js?v=1 fetch-e VillagePicker
// ache), API-o thik chhilo — shudhu URL-ta kokhono bodlayni bole SW-er
// stale entry kokhono replace hoyni.
//
// Tai ekhon theke version HARDCODED list-er upor nirvor kore NA: public/
// -er JE KONO file-er jonno mtime theke version neoa hoy (on-demand, per
// -path cache). Notun JS file jog korleo ar list update korte hobe na —
// ei bug ar fire ashte parbe na. ASSETS list-ta rakha holo pichoner
// test-gulor jonno (era list-e thaka check kore), ar ekhane ekhon
// assetUrl diye byabohar hoa SHOB file ache.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ASSETS = ['css/style.css', 'js/theme.js', 'js/mega-menu.js', 'js/admin-push.js', 'js/admin-dropdowns.js', 'js/product-gallery.js', 'js/shop-pwa.js', 'js/click-ripple.js', 'js/customer-photo-crop.js', 'js/checkout.js', 'js/account-modal.js', 'js/compare.js', 'js/customer-push.js', 'js/load-more.js', 'js/scroll-reveal.js', 'js/live-chat.js'];

function assetVersion(publicDir, relPath) {
  try {
    // fix/chat-show-flip-minimize: CONTENT hash, not mtime.
    // A deploy that preserves mtime (zip extract / copy) used
    // to keep the old ?v=, so the SW served the stale file
    // forever (owner phone ran pre-flip/minimize JS+CSS).
    // Any content change now changes the URL, mtime or not;
    // identical content keeps the same URL (cache stays warm).
    return crypto.createHash('sha1')
      .update(fs.readFileSync(path.join(publicDir, relPath)))
      .digest('hex').slice(0, 12);
  } catch (e) { return '1'; }
}

// Resource fix: assetVersion() reads the WHOLE file and SHA-1s it
// synchronously. Calling that on every assetUrl() meant every page
// render blocked the event loop re-reading + hashing ~900 KB
// (style.css 424 KB + live-chat.js 392 KB + the rest) — under load
// requests queue behind that sync work and the host spawns more
// Node processes until the process limit (100/100) is hit.
// Cache per file, keyed by (mtime second, size): a statSync per call is
// microseconds and a changed file (deploy/zip extract) rehashes
// immediately. The one case stat cannot see — content changed with
// mtime AND size preserved (the village-picker deploy) — is caught
// by rehashing at most once per TTL (30 s) per file, so a deploy
// without a restart is still picked up within 30 seconds instead
// of never, at 1/1000th of the old cost.
const ASSET_VERSION_TTL_MS = 30 * 1000;
function createAssetUrl(publicDir, opts) {
  const ttlMs = (opts && opts.ttlMs !== undefined) ? opts.ttlMs : ASSET_VERSION_TTL_MS;
  const now = (opts && opts.now) || Date.now;
  const cache = {}; // rel -> { version, mtimeMs, size, hashedAt }
  ASSETS.forEach(function (rel) { cache[rel] = { version: assetVersion(publicDir, rel), mtimeSec: null, size: null, hashedAt: now() }; });
  return function assetUrl(urlPath) {
    const clean = String(urlPath || '').replace(/^\//, '');
    let st = null;
    try { st = fs.statSync(path.join(publicDir, clean)); } catch (e) { st = null; }
    const hit = cache[clean];
    const fresh = hit && st && hit.mtimeSec === Math.floor(st.mtimeMs / 1000) && hit.size === st.size
      && (now() - hit.hashedAt) < ttlMs;
    if (!fresh) {
      cache[clean] = {
        version: assetVersion(publicDir, clean),
        mtimeSec: st ? Math.floor(st.mtimeMs / 1000) : null,
        size: st ? st.size : null,
        hashedAt: now(),
      };
    }
    return '/' + clean + '?v=' + (cache[clean].version || '1');
  };
}

module.exports = { assetVersion, createAssetUrl, ASSETS, ASSET_VERSION_TTL_MS };
