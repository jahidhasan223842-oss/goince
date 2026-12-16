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

function createAssetUrl(publicDir) {
  const versions = {};
  ASSETS.forEach(function (rel) { versions[rel] = assetVersion(publicDir, rel); });
  return function assetUrl(urlPath) {
    const clean = String(urlPath || '').replace(/^\//, '');
    // FIX (fix/village-picker-live-2) — the version is re-read from
    // disk on EVERY call, never frozen: a deploy can land on disk
    // WITHOUT the server process being replaced (or the restart can
    // miss), and a frozen in-memory version would then keep serving
    // the OLD ?v= forever — so the SW would keep serving the old
    // file for that URL. fs.statSync is microseconds; a page render
    // calls this ~10 times. (The eager ASSETS loop above stays: it
    // is what the tests pin the list with.)
    versions[clean] = assetVersion(publicDir, clean);
    return '/' + clean + '?v=' + (versions[clean] || '1');
  };
}

module.exports = { assetVersion, createAssetUrl, ASSETS };
