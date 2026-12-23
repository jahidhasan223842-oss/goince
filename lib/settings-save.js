// Settings save (fix/settings-save-simplify + fix/settings-tabs-separate-again).
//
// The save hassle donal hit: pressing Save did NOTHING — no reload,
// no error, no message. Reproduced in a browser engine (jsdom) on the
// base page: FOUR controls in the hidden Shop panel silently blocked
// every submit — the three logo link fields (type="url" holding the
// site-relative defaults /icons/icon-192.png etc., which a url input
// rejects) and the required, empty shop_phone. Even with the phone
// filled, the three logo fields still blocked the save.
//
// This file holds the small pure decisions behind the fix, so they
// are unit-testable without a database:
//   - settingsTabFrom(): which tab a save belongs to. There are seven
//     tabs again — Shop, Payments, Checkout, Customers, Delivery,
//     Messages, System. (PR #137 merged Checkout + Delivery into
//     Payments and mapped old #tab=checkout / #tab=delivery to
//     Payments; donal asked for them back as their own tabs, so the
//     legacy map is gone — checkout and delivery resolve to
//     themselves, and an unknown tab still falls back to Shop.)
//   - tabSavedMessage(): the success message names the tab saved.
//   - shopPhoneError(): the ONE field that must be filled in (footer
//     + WhatsApp button). A blank phone saves NOTHING and returns a
//     visible error naming the exact field AND its tab — the browser
//     `required` that used to enforce it is gone, because a required
//     field in a hidden tab blocks the whole form with no visible
//     message. Delivery charges keep their pre-existing guard: a
//     blank or non-numeric charge falls back to ৳60 / ৳120.
'use strict';

const { CHECKOUT_SETTING_KEYS } = require('./checkout-settings');
const { PRODUCT_DELIVERY_SETTING_KEYS } = require('./product-delivery-settings');
const { RETENTION_SETTING_KEYS } = require('./retention');
const { SHOP_KEYS: MESSAGING_SHOP_KEYS } = require('./messaging-keys');

const SETTINGS_TABS = ['shop', 'payments', 'checkout', 'customers', 'delivery', 'messages', 'system'];

const SETTINGS_TAB_LABELS = {
  shop: 'Shop',
  payments: 'Payments',
  checkout: 'Checkout',
  customers: 'Customers',
  delivery: 'Delivery',
  messages: 'Messages',
  system: 'System',
};

// Per-tab Settings permissions (fix/staff-role-control — see the MODEL
// comment in lib/permissions.js). settings.manage is the legacy
// all-tabs grant; a tab's own entry grants that one tab only.
const SETTINGS_TAB_PERMISSIONS = {
  shop: 'settings.shop',
  payments: 'settings.payments',
  checkout: 'settings.checkout',
  customers: 'settings.customers',
  delivery: 'settings.delivery',
  messages: 'settings.messages',
  system: 'settings.system',
};

// Every permission that opens the Settings page at all (door guard):
// the legacy all-tabs grant plus each per-tab entry.
const ALL_SETTINGS_PERMISSIONS = ['settings.manage', ...SETTINGS_TABS.map((t) => SETTINGS_TAB_PERMISSIONS[t])];

// Which settings-table key belongs to which tab — the server-side
// half of per-tab Settings. POST /settings saves ONLY the keys of the
// tab it came from, so a Delivery-only admin cannot smuggle a Shop
// field (e.g. shop_phone) past the tab check by posting it by hand:
// a key with no tab here is dropped, never saved (fail closed).
// The lists are the same keys the Settings form posts per panel
// (views/admin/settings.ejs) and the POST handler in routes/admin.js
// saves; checkout / product-delivery / retention keys come from
// their own key lists so the three can never drift apart.
const SETTINGS_TAB_KEYS = {
  shop: [
    'logo_url', 'favicon_url', 'og_image_url',
    'shop_phone', 'shop_address', 'facebook_url', 'youtube_url',
    'instagram_url', 'shop_email', 'footer_hours', 'footer_about',
    'announcement_text', 'hero_title', 'hero_subtitle', 'hero_product_id',
  ],
  payments: [
    'payment_mode', 'gateway_provider', 'gateway_enabled',
    'gateway_mode', 'gateway_store_id', 'gateway_store_password',
  ],
  checkout: CHECKOUT_SETTING_KEYS.slice(),
  // Push/VAPID keys moved to the Messages tab (all messaging keys
  // in one place); retention still READS them for customer push.
  customers: RETENTION_SETTING_KEYS.filter((k) => !['push_enabled', 'vapid_public_key', 'vapid_private_key'].includes(k)),

  delivery: [
    'delivery_charge_inside', 'delivery_charge_outside',
    'courier_provider', 'courier_enabled', 'courier_mode',
    'steadfast_api_key', 'steadfast_secret_key',
    'pathao_client_id', 'pathao_client_secret', 'pathao_username',
    'pathao_password', 'pathao_store_id',
    ...PRODUCT_DELIVERY_SETTING_KEYS,
  ],
  messages: [
    'sms_provider', 'sms_enabled', 'sms_sender_id', 'sms_endpoint',
    'sms_api_key', 'sms_order_status_enabled',
    'whatsapp_phone_number_id', 'whatsapp_access_token',
    'whatsapp_template_name',
    // fix/chat-subdomain-service: live-chat on/off toggle (Admin >
    // Settings > Messages). Default ON (server.js default '1').
    'live_chat_enabled', 'whatsapp_number', 'whatsapp_float_enabled', 'control_source',
    // feat/chat-login-admin-control: the chat-login EMAIL only, kept
    // for display on the Chat Login card. It is written by the
    // separate POST /admin/settings/chat-login route after the chat
    // service confirms — never by the main Settings form, and the
    // password/hash are never stored in the shop DB at all. Mapped
    // to Messages so the key has an owning tab like every other.
    'chat_login_email',
    // All messaging keys: TURN, Telegram, email, push VAPID,
    // Messenger/Instagram, widget secret (lib/messaging-keys.js).
    ...MESSAGING_SHOP_KEYS,
  ],
  // System tab has no savable settings (owner removed the Database
  // Backups card 2026-12-23; the daily backup still runs and reads
  // the saved backup_retention_days value / 14-day default itself).
  system: [],
};

const SETTINGS_KEY_TAB = {};
for (const [tab, keys] of Object.entries(SETTINGS_TAB_KEYS)) {
  for (const key of keys) SETTINGS_KEY_TAB[key] = tab;
}

// The tab a settings key belongs to, or null when no tab owns it
// (an unmapped key is never saved — fail closed).
function settingsKeyTab(key) {
  return SETTINGS_KEY_TAB[String(key || '')] || null;
}

// The keys one tab may save.
function keysForTab(tab) {
  return (SETTINGS_TAB_KEYS[settingsTabFrom(tab)] || []).slice();
}

// Can this admin open / save this Settings tab? The tab's own entry
// OR the legacy settings.manage (all tabs). The Owner always holds
// every permission, so every tab is open to the Owner automatically.
function canSaveSettingsTab(permissions, tab) {
  const held = new Set(Array.isArray(permissions) ? permissions : []);
  const id = settingsTabFrom(tab);
  return held.has(SETTINGS_TAB_PERMISSIONS[id]) || held.has('settings.manage');
}

// The tabs this admin may open, in tab order (empty when they hold no
// Settings permission at all — the door guard then refuses them).
function allowedSettingsTabs(permissions) {
  return SETTINGS_TABS.filter((tab) => canSaveSettingsTab(permissions, tab));
}

function settingsTabFrom(value) {
  const v = String(value || '').trim().toLowerCase();
  return SETTINGS_TABS.includes(v) ? v : 'shop';
}

function tabSavedMessage(tab) {
  const id = settingsTabFrom(tab);
  return `${SETTINGS_TAB_LABELS[id]} settings saved.`;
}

const SHOP_PHONE_ERROR = 'Shop Phone Number (Shop tab) is needed — fill it in, then save again.';

// The phone error, or null when a number was typed. A blank phone
// must fail VISIBLY (this message, on the Shop tab) — never silently
// block the save the way the old browser `required` did, and never
// silently save with the number wiped.
function shopPhoneError(submitted) {
  return String(submitted || '').trim() ? null : SHOP_PHONE_ERROR;
}

module.exports = {
  SETTINGS_TABS,
  SETTINGS_TAB_LABELS,
  SETTINGS_TAB_PERMISSIONS,
  ALL_SETTINGS_PERMISSIONS,
  SETTINGS_TAB_KEYS,
  SHOP_PHONE_ERROR,
  settingsTabFrom,
  tabSavedMessage,
  shopPhoneError,
  settingsKeyTab,
  keysForTab,
  canSaveSettingsTab,
  allowedSettingsTabs,
};
