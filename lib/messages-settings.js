'use strict';
// Messages tab (fix/messages-pro2): per-card saves + validation.
// Each card saves ONLY its own keys, so one card can never reset
// another card's state (the old bottom save re-rendered the
// connection as Not connected and saved everything at once).
const { isValidBdPhone } = require('./bd-phone');
const messagingKeys = require('./messaging-keys');

const CARD_KEYS = {
  control: ['control_source'],
  whatsapp: ['whatsapp_number', 'whatsapp_float_enabled'],
  livechat: ['live_chat_enabled'],
  sms: ['sms_provider', 'sms_enabled', 'sms_endpoint', 'sms_api_key', 'sms_sender_id', 'sms_order_status_enabled'],
  invoice: ['whatsapp_phone_number_id', 'whatsapp_access_token', 'whatsapp_template_name'],
  // All messaging keys (lib/messaging-keys.js): TURN, Telegram,
  // email, push VAPID, Messenger/Instagram, widget secret.
  ...messagingKeys.CARD_KEYS,
};
const CARD_LABELS = {
  control: 'Control choice saved.',
  whatsapp: 'WhatsApp settings saved.',
  livechat: 'Live Chat setting saved.',
  sms: 'SMS settings saved.',
  invoice: 'WhatsApp Invoice settings saved.',
  ...messagingKeys.CARD_LABELS,
};
function cardFrom(value) {
  return Object.prototype.hasOwnProperty.call(CARD_KEYS, value) ? value : null;
}
function isHttpsUrl(value) {
  try {
    const u = new URL(String(value || '').trim());
    return u.protocol === 'https:' && !!u.hostname && u.hostname.includes('.');
  } catch (e) { return false; }
}
// Returns { code, message } or null. Only the card being saved is
// checked (card=null checks the whole Messages tab, legacy saves).
function validateMessages(body, opts) {
  const b = body || {}; const o = opts || {};
  const card = o.card || null;
  const check = (c) => !card || card === c;
  if (check('whatsapp') && o.controlSource !== 'chat') {
    const num = String(b.whatsapp_number || '').trim();
    if (num && !isValidBdPhone(num)) {
      return { code: 'whatsapp', message: 'WhatsApp number is not a valid Bangladesh number. Use 01XXXXXXXXX or +8801XXXXXXXXX, or leave it blank to use the shop phone number.' };
    }
  }
  if (check('sms')) {
    const endpoint = String(b.sms_endpoint || '').trim();
    if (endpoint && !isHttpsUrl(endpoint)) {
      return { code: 'sms-url', message: 'SMS Provider Web Address must be a full https address, like https://api.example.com/send.' };
    }
    if (b.sms_enabled === '1') {
      const providerOk = b.sms_provider === 'generic';
      const keyOk = !!String(b.sms_api_key || '').trim() || (!!o.smsKeySet && b.clear_sms_api_key !== '1');
      if (!providerOk || !endpoint || !keyOk) {
        return { code: 'sms-incomplete', message: 'SMS is switched ON but not ready: choose the SMS provider, add its https web address and API key — or switch SMS off. Nothing was saved.' };
      }
    }
  }
  if (check('invoice')) {
    const id = String(b.whatsapp_phone_number_id || '').trim();
    if (id && !/^\d+$/.test(id)) {
      return { code: 'wa-id', message: 'WhatsApp Phone Number ID must be numbers only — it is the Meta code, not your phone number.' };
    }
    const tpl = String(b.whatsapp_template_name || '').trim();
    if (tpl && !/^[a-z0-9_]+$/.test(tpl)) {
      return { code: 'wa-template', message: 'Invoice Template Name can use only small letters, numbers and underscore, like invoice_pdf.' };
    }
  }
  const keyError = messagingKeys.validateMessagingKeys(b, { card, saved: o.savedKeys || {} });
  if (keyError) return keyError;
  return null;
}
const ERROR_MESSAGES = {
  phone: 'Shop Phone Number must be filled in (Shop tab). Nothing was saved.',
  whatsapp: 'WhatsApp number is not a valid Bangladesh number. Use 01XXXXXXXXX or +8801XXXXXXXXX, or leave it blank to use the shop phone number.',
  'sms-url': 'SMS Provider Web Address must be a full https address, like https://api.example.com/send.',
  'sms-incomplete': 'SMS is switched ON but not ready: choose the SMS provider, add its https web address and API key — or switch SMS off. Nothing was saved.',
  'wa-id': 'WhatsApp Phone Number ID must be numbers only — it is the Meta code, not your phone number.',
  'wa-template': 'Invoice Template Name can use only small letters, numbers and underscore, like invoice_pdf.',
  ...messagingKeys.ERROR_MESSAGES,
};
// '23 Dec 2026, 10:12 PM' in Asia/Dhaka, whatever the server clock is.
function formatDhakaTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return String(value);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  }).formatToParts(d);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return get('day') + ' ' + get('month') + ' ' + get('year') + ', '
    + get('hour') + ':' + get('minute') + ' ' + String(get('dayPeriod')).toUpperCase();
}
module.exports = { CARD_KEYS, CARD_LABELS, cardFrom, isHttpsUrl, validateMessages, ERROR_MESSAGES, formatDhakaTime };
