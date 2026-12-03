// Settings save (fix/settings-save-simplify).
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
//   - settingsTabFrom(): which tab a save belongs to. Checkout and
//     Delivery no longer exist as tabs — they live inside Payments —
//     so an old #tab=checkout / #tab=delivery (bookmark, old link,
//     stale form) lands on Payments, never on a dead tab.
//   - tabSavedMessage(): the success message names the tab saved.
//   - shopPhoneError(): the ONE field that must be filled in (footer
//     + WhatsApp button). A blank phone saves NOTHING and returns a
//     visible error naming the exact field AND its tab — the browser
//     `required` that used to enforce it is gone, because a required
//     field in a hidden tab blocks the whole form with no visible
//     message. Delivery charges keep their pre-existing guard: a
//     blank or non-numeric charge falls back to ৳60 / ৳120.
'use strict';

const SETTINGS_TABS = ['shop', 'payments', 'customers', 'messages', 'system'];

const SETTINGS_TAB_LABELS = {
  shop: 'Shop',
  payments: 'Payments',
  customers: 'Customers',
  messages: 'Messages',
  system: 'System',
};

// Tabs that used to exist and now live inside Payments.
const LEGACY_TAB_MAP = { checkout: 'payments', delivery: 'payments' };

function settingsTabFrom(value) {
  const v = String(value || '').trim().toLowerCase();
  if (LEGACY_TAB_MAP[v]) return LEGACY_TAB_MAP[v];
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
  LEGACY_TAB_MAP,
  SHOP_PHONE_ERROR,
  settingsTabFrom,
  tabSavedMessage,
  shopPhoneError,
};
