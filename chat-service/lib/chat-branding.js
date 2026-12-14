// Chat branding (feat/chat-2fa-logo): owner-set logo + brand name
// from console Settings > Branding, shown in the console menubar,
// the sign-in page and the website widget header (via /api/config).
//
// The logo file lives beside the app in chat-uploads/branding/
// under an unguessable stored name (like sounds/avatars) and is
// served publicly at /branding/<name> — the widget on goince.com
// has no console session, and the name is the secret. Only raster
// images are accepted (PNG / JPG / WebP, sniffed by magic bytes,
// max 2 MB): SVG is refused on purpose — an uploaded SVG can carry
// script, and serving it from the chat origin would be an XSS hole
// for the console. The stored name + brand name live in the owner
// config (chat_settings via lib/chat-config.js), so removing the
// logo is just clearing the config value + deleting the file, and
// the default 💬 mark / default names come back everywhere.
'use strict';

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_NAME_RE = /^[a-f0-9]{32}\.(png|jpg|webp)$/;
const LOGO_EXTS = ['png', 'jpg', 'webp'];
const DEFAULT_CONSOLE_BRAND = 'Goince Live Chat';

function cleanBrandName(value) {
  return String(value == null ? '' : value).trim().slice(0, 80);
}
function cleanLogoName(value) {
  const name = String(value || '').trim();
  return LOGO_NAME_RE.test(name) ? name : '';
}
// One payload for console, login and widget. brandName '' in config
// means "not customised": console/login show the default, the
// widget keeps showing the shop name. A custom name wins on all
// three surfaces.
function brandingPayload(cfg) {
  const c = cfg || {};
  const custom = cleanBrandName(c.brandName);
  const logoName = cleanLogoName(c.brandLogoName);
  return {
    brandName: custom,
    name: custom || DEFAULT_CONSOLE_BRAND,
    widgetName: custom || String(c.shopName || '').trim() || 'Goince',
    logoName: logoName || null,
    logoUrl: logoName ? '/branding/' + logoName : null,
  };
}

module.exports = {
  LOGO_MAX_BYTES, LOGO_NAME_RE, LOGO_EXTS, DEFAULT_CONSOLE_BRAND,
  cleanBrandName, cleanLogoName, brandingPayload,
};
