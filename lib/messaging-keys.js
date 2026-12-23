'use strict';
// All messaging keys in one place (Admin > Settings > Messages).
//
// Every key the live chat / shop messaging needs is editable here:
// Cloudflare TURN, Telegram, email (Gmail App Password / SMTP),
// web-push VAPID, Meta WhatsApp (existing card), Messenger /
// Instagram, the widget API secret, plus SMS (existing card).
//
// Rules for every secret field: masked, write-only, blank keeps the
// saved value, an explicit "Remove saved ..." tick clears it, and
// the value is never rendered back or logged. Non-secret ids are
// shown so the owner can see what is saved.
//
// Shop DB is the mirror the owner edits; chat-owned values are
// pushed to the chat service through the existing secret-guarded
// shop-config API (POST /api/admin/shop-config) and the chat uses
// its saved DB values. Email + VAPID are used by the shop itself:
// saved DB values win over the server .env fallback.

const CARD_KEYS = {
  turn: ['chat_turn_enabled', 'chat_turn_key_id', 'chat_turn_api_token'],
  telegram: ['chat_telegram_bot_token', 'chat_telegram_chat_id'],
  email: ['email_user', 'email_pass', 'email_smtp_host', 'email_smtp_port', 'chat_alert_email'],
  push: ['push_enabled', 'vapid_public_key', 'vapid_private_key'],
  social: ['messenger_page_id', 'messenger_access_token', 'instagram_username', 'instagram_access_token', 'line_id'],
  widget: ['chat_widget_api_secret'],
};
const CARD_LABELS = {
  turn: 'Call relay (TURN) settings saved.',
  telegram: 'Telegram settings saved.',
  email: 'Email settings saved.',
  push: 'Push notification settings saved.',
  social: 'Messenger / Instagram settings saved.',
  widget: 'Widget security secret saved.',
};
// Cards whose values must also reach the chat service.
const CHAT_CARDS = ['turn', 'telegram', 'email', 'social', 'widget'];
const SHOP_KEYS = Object.values(CARD_KEYS).flat();

const clean = (v) => String(v == null ? '' : v).trim();
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(v));
// Same shapes the chat service enforces (chat-turn.js), checked here
// first so the owner gets the error on the card he is looking at.
const isTurnKeyId = (v) => /^[A-Za-z0-9_-]{8,128}$/.test(clean(v));
const isNoSpaceSecret = (v) => !!clean(v) && !/\s/.test(clean(v));
const isTelegramToken = (v) => /^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(clean(v));
const isTelegramChatId = (v) => /^-?\d+$/.test(clean(v));
const isVapidKey = (v) => /^[A-Za-z0-9_-]{20,200}$/.test(clean(v));
const isHostname = (v) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(clean(v)) && clean(v).includes('.');

// Returns { code, message } or null. Only the card being saved is
// checked (card=null checks every new card, legacy whole-tab saves).
// opts.saved: { turnTokenSet, telegramTokenSet, emailPassSet,
//   vapidPrivateSet, messengerTokenSet, instagramTokenSet,
//   widgetSecretSet } — a blank secret field is fine when one is
//   already saved (blank keeps it).
function validateMessagingKeys(body, opts) {
  const b = body || {}; const o = opts || {};
  const card = o.card || null;
  const saved = o.saved || {};
  const check = (c) => !card || card === c;
  const err = (code, message) => ({ code, message });

  if (check('turn')) {
    const id = clean(b.chat_turn_key_id);
    if (id && !isTurnKeyId(id)) {
      return err('turn-id', 'Cloudflare TURN Key ID does not look right — copy the Key ID (uid) from Cloudflare exactly, with no spaces. Nothing was saved.');
    }
    const tok = clean(b.chat_turn_api_token);
    if (tok && !isNoSpaceSecret(tok)) {
      return err('turn-token', 'Cloudflare TURN Secret does not look right — paste it exactly, with no spaces. Nothing was saved.');
    }
    if (b.chat_turn_enabled === '1') {
      const tokenOk = !!tok || (!!saved.turnTokenSet && b.clear_chat_turn_api_token !== '1');
      if (!id || !tokenOk) {
        return err('turn-incomplete', 'Call relay is switched ON but not ready: add the Cloudflare TURN Key ID and Secret — or switch it off. Nothing was saved.');
      }
    }
  }
  if (check('telegram')) {
    const tok = clean(b.chat_telegram_bot_token);
    if (tok && !isTelegramToken(tok)) {
      return err('telegram-token', 'Telegram Bot Token does not look right — copy the whole token from BotFather, like 123456789:ABC... Nothing was saved.');
    }
    const chatId = clean(b.chat_telegram_chat_id);
    if (chatId && !isTelegramChatId(chatId)) {
      return err('telegram-chat-id', 'Telegram Chat ID must be numbers only (a group ID can start with a minus sign). Nothing was saved.');
    }
  }
  if (check('email')) {
    const user = clean(b.email_user);
    if (user && !isEmail(user)) {
      return err('email-user', 'Email address does not look right — type the full Gmail address, like you@gmail.com. Nothing was saved.');
    }
    const alert = clean(b.chat_alert_email);
    if (alert && !isEmail(alert)) {
      return err('alert-email', 'Alert email does not look right — type a full email address, like you@example.com, or leave it blank. Nothing was saved.');
    }
    const host = clean(b.email_smtp_host);
    if (host && !isHostname(host)) {
      return err('smtp-host', 'SMTP server must be a plain server name, like smtp.gmail.com — no https:// and no spaces. Leave it blank for Gmail. Nothing was saved.');
    }
    const port = clean(b.email_smtp_port);
    if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
      return err('smtp-port', 'SMTP port must be a number between 1 and 65535, like 465 or 587. Leave it blank for Gmail. Nothing was saved.');
    }
  }
  if (check('push')) {
    const pub = clean(b.vapid_public_key);
    if (pub && !isVapidKey(pub)) {
      return err('vapid-public', 'Push Public Key does not look right — paste the whole key with no spaces, or press Generate New Push Keys. Nothing was saved.');
    }
    const priv = clean(b.vapid_private_key);
    if (priv && !isVapidKey(priv)) {
      return err('vapid-private', 'Push Private Key does not look right — paste the whole key with no spaces, or press Generate New Push Keys. Nothing was saved.');
    }
    if (b.push_enabled === '1') {
      const privOk = !!priv || (!!saved.vapidPrivateSet && b.clear_vapid_private_key !== '1');
      if (!pub || !privOk) {
        return err('push-incomplete', 'Push notifications are switched ON but not ready: both Push Keys are needed — press Generate New Push Keys, or switch push off. Nothing was saved.');
      }
    }
  }
  if (check('social')) {
    const pageId = clean(b.messenger_page_id);
    if (pageId && !/^\d+$/.test(pageId)) {
      return err('messenger-page-id', 'Messenger Page ID must be numbers only — it is the Meta Page code, not the Page name. Nothing was saved.');
    }
    const ig = clean(b.instagram_username).replace(/^@/, '');
    if (ig && !/^[A-Za-z0-9._]{1,30}$/.test(ig)) {
      return err('instagram-username', 'Instagram username can use only letters, numbers, dot and underscore, like goince.shop. Nothing was saved.');
    }
    for (const [field, label] of [['messenger_access_token', 'Messenger Access Token'], ['instagram_access_token', 'Instagram Access Token']]) {
      if (clean(b[field]) && !isNoSpaceSecret(b[field])) {
        return err('social-token', label + ' does not look right — paste the whole token with no spaces. Nothing was saved.');
      }
    }
  }
  if (check('widget')) {
    if (clean(b.chat_widget_api_secret) && !isNoSpaceSecret(b.chat_widget_api_secret)) {
      return err('widget-secret', 'Widget security secret cannot contain spaces. Nothing was saved.');
    }
  }
  return null;
}

const ERROR_MESSAGES = {
  'turn-id': 'Cloudflare TURN Key ID does not look right — copy the Key ID (uid) from Cloudflare exactly, with no spaces. Nothing was saved.',
  'turn-token': 'Cloudflare TURN Secret does not look right — paste it exactly, with no spaces. Nothing was saved.',
  'turn-incomplete': 'Call relay is switched ON but not ready: add the Cloudflare TURN Key ID and Secret — or switch it off. Nothing was saved.',
  'telegram-token': 'Telegram Bot Token does not look right — copy the whole token from BotFather, like 123456789:ABC... Nothing was saved.',
  'telegram-chat-id': 'Telegram Chat ID must be numbers only (a group ID can start with a minus sign). Nothing was saved.',
  'email-user': 'Email address does not look right — type the full Gmail address, like you@gmail.com. Nothing was saved.',
  'alert-email': 'Alert email does not look right — type a full email address, like you@example.com, or leave it blank. Nothing was saved.',
  'smtp-host': 'SMTP server must be a plain server name, like smtp.gmail.com — no https:// and no spaces. Leave it blank for Gmail. Nothing was saved.',
  'smtp-port': 'SMTP port must be a number between 1 and 65535, like 465 or 587. Leave it blank for Gmail. Nothing was saved.',
  'vapid-public': 'Push Public Key does not look right — paste the whole key with no spaces, or press Generate New Push Keys. Nothing was saved.',
  'vapid-private': 'Push Private Key does not look right — paste the whole key with no spaces, or press Generate New Push Keys. Nothing was saved.',
  'push-incomplete': 'Push notifications are switched ON but not ready: both Push Keys are needed — press Generate New Push Keys, or switch push off. Nothing was saved.',
  'messenger-page-id': 'Messenger Page ID must be numbers only — it is the Meta Page code, not the Page name. Nothing was saved.',
  'instagram-username': 'Instagram username can use only letters, numbers, dot and underscore, like goince.shop. Nothing was saved.',
  'social-token': 'That access token does not look right — paste the whole token with no spaces. Nothing was saved.',
  'widget-secret': 'Widget security secret cannot contain spaces. Nothing was saved.',
};

// Secret fields per card: [form field, shop DB key, clear tick field].
const SECRET_FIELDS = {
  turn: [['chat_turn_api_token', 'chat_turn_api_token', 'clear_chat_turn_api_token']],
  telegram: [['chat_telegram_bot_token', 'chat_telegram_bot_token', 'clear_chat_telegram_bot_token']],
  email: [['email_pass', 'email_pass', 'clear_email_pass']],
  push: [['vapid_private_key', 'vapid_private_key', 'clear_vapid_private_key']],
  social: [
    ['messenger_access_token', 'messenger_access_token', 'clear_messenger_access_token'],
    ['instagram_access_token', 'instagram_access_token', 'clear_instagram_access_token'],
  ],
  widget: [['chat_widget_api_secret', 'chat_widget_api_secret', 'clear_chat_widget_api_secret']],
};

// Shop DB pairs for one card save. Blank secret = keep (no pair);
// clear tick (and no new value typed) = save ''. A typed value
// always wins over the clear tick.
function shopSavePairs(body, card) {
  const b = body || {};
  const pairs = [];
  const plain = (field, value) => pairs.push([field, value === undefined ? clean(b[field]) : value]);
  if (!card || card === 'turn') {
    plain('chat_turn_enabled', b.chat_turn_enabled === '1' ? '1' : '0');
    plain('chat_turn_key_id');
  }
  if (!card || card === 'telegram') plain('chat_telegram_chat_id');
  if (!card || card === 'email') {
    plain('email_user', clean(b.email_user).toLowerCase());
    plain('email_smtp_host', clean(b.email_smtp_host).toLowerCase());
    plain('email_smtp_port');
    plain('chat_alert_email', clean(b.chat_alert_email).toLowerCase());
  }
  if (!card || card === 'push') {
    plain('push_enabled', b.push_enabled === '1' ? '1' : '0');
    plain('vapid_public_key');
  }
  if (!card || card === 'social') {
    plain('messenger_page_id');
    plain('instagram_username', clean(b.instagram_username).replace(/^@/, ''));
    plain('line_id');
  }
  for (const c of Object.keys(SECRET_FIELDS)) {
    if (card && card !== c) continue;
    for (const [field, key, clearField] of SECRET_FIELDS[c]) {
      const typed = clean(b[field]);
      if (typed) pairs.push([key, typed]);
      else if (b[clearField] === '1') pairs.push([key, '']);
    }
  }
  return pairs;
}

// Payload for POST /api/admin/shop-config (chat service). Blank
// secret = omitted, so the chat keeps its saved secret; clear tick
// sends '' so the chat removes it. Email password / VAPID private
// key are NEVER sent to the chat — the shop mailer / push sender
// own them. Only the alert email goes to the chat.
function chatPushPayload(body, card) {
  const b = body || {};
  const out = {};
  const secret = (field, clearField, chatKey) => {
    const typed = clean(b[field]);
    if (typed) out[chatKey] = typed;
    else if (b[clearField] === '1') out[chatKey] = '';
  };
  if (!card || card === 'turn') {
    out.turnEnabled = b.chat_turn_enabled === '1';
    out.turnKeyId = clean(b.chat_turn_key_id);
    secret('chat_turn_api_token', 'clear_chat_turn_api_token', 'turnApiToken');
  }
  if (!card || card === 'telegram') {
    out.telegramChatId = clean(b.chat_telegram_chat_id);
    secret('chat_telegram_bot_token', 'clear_chat_telegram_bot_token', 'telegramBotToken');
  }
  if (!card || card === 'email') out.alertEmail = clean(b.chat_alert_email).toLowerCase();
  if (!card || card === 'social') {
    out.messengerPageId = clean(b.messenger_page_id);
    out.instagramUsername = clean(b.instagram_username).replace(/^@/, '');
    out.lineId = clean(b.line_id);
    secret('messenger_access_token', 'clear_messenger_access_token', 'messengerAccessToken');
    secret('instagram_access_token', 'clear_instagram_access_token', 'instagramAccessToken');
  }
  if (!card || card === 'widget') {
    secret('chat_widget_api_secret', 'clear_chat_widget_api_secret', 'widgetApiSecret');
  }
  return out;
}

// Email: saved DB values win over .env. Host blank = Gmail service
// (the long-standing setup); a host makes it plain SMTP.
function resolveEmailConfig(dbSettings, env) {
  const d = dbSettings || {}; const e = env || process.env;
  // Once anything is saved in Settings, Settings is the source:
  // clearing the App Password there must stop email, not silently
  // resurrect the old .env password. .env is only for a shop that
  // never saved email settings.
  const dbTouched = !!(clean(d.email_user) || clean(d.email_pass));
  const user = dbTouched ? clean(d.email_user) : clean(e.EMAIL_USER);
  const pass = dbTouched ? clean(d.email_pass) : clean(e.EMAIL_PASS);
  const host = clean(d.email_smtp_host).toLowerCase();
  const port = parseInt(clean(d.email_smtp_port), 10) || (host ? 465 : 0);
  return {
    user, pass, host, port,
    configured: !!(user && pass),
    userSource: clean(d.email_user) ? 'settings' : (clean(e.EMAIL_USER) ? 'env' : 'none'),
    passSet: !!pass,
    passSource: clean(d.email_pass) ? 'settings' : (clean(e.EMAIL_PASS) ? 'env' : 'none'),
  };
}

// Web push VAPID: saved DB pair wins over .env pair. A half pair
// from one source never mixes with the other source.
function resolveVapidConfig(dbSettings, env) {
  const d = dbSettings || {}; const e = env || process.env;
  const dbPub = clean(d.vapid_public_key); const dbPriv = clean(d.vapid_private_key);
  const envPub = clean(e.VAPID_PUBLIC_KEY); const envPriv = clean(e.VAPID_PRIVATE_KEY);
  if (dbPub && dbPriv) return { publicKey: dbPub, privateKey: dbPriv, source: 'settings', configured: true };
  // A half-saved DB pair (e.g. private key removed on purpose)
  // must not resurrect the .env pair.
  if (dbPub || dbPriv) {
    return { publicKey: dbPub, privateKey: '', source: 'settings', configured: false, privateSet: !!dbPriv };
  }
  if (envPub && envPriv) return { publicKey: envPub, privateKey: envPriv, source: 'env', configured: true };
  return {
    publicKey: dbPub || envPub, privateKey: '',
    source: 'none', configured: false,
    privateSet: !!dbPriv,
  };
}

// --- Test helpers (fetch injected; tests mock it, no real calls) ---
async function testTelegram(token, chatId, fetchImpl) {
  if (!clean(token)) return { ok: false, reason: 'No Telegram Bot Token is saved yet.' };
  const f = fetchImpl || fetch;
  try {
    const res = await f('https://api.telegram.org/bot' + clean(token) + '/getMe', { method: 'GET' });
    const data = res && typeof res.json === 'function' ? await res.json().catch(() => null) : null;
    if (!res || !res.ok || !data || data.ok !== true) {
      return { ok: false, reason: 'Telegram did not accept the Bot Token. Copy it again from BotFather.' };
    }
    if (!clean(chatId)) return { ok: true, reason: 'Bot Token works. Add the Chat ID so alerts can be sent.' };
    const sent = await f('https://api.telegram.org/bot' + clean(token) + '/sendMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: clean(chatId), text: 'Goince live chat: Telegram test message.' }),
    });
    if (!sent || !sent.ok) return { ok: false, reason: 'Bot Token works, but the test message could not be sent. Check the Chat ID and that you pressed Start on the bot.' };
    return { ok: true, reason: 'Telegram works — a test message was sent.' };
  } catch (e) {
    return { ok: false, reason: 'Telegram could not be reached. Try again in a minute.' };
  }
}

async function testWhatsApp(phoneNumberId, token, fetchImpl) {
  if (!clean(phoneNumberId) || !clean(token)) {
    return { ok: false, reason: 'WhatsApp Phone Number ID and Access Token are both needed first.' };
  }
  const f = fetchImpl || fetch;
  try {
    const res = await f('https://graph.facebook.com/v21.0/' + encodeURIComponent(clean(phoneNumberId)) + '?fields=display_phone_number', {
      headers: { Authorization: 'Bearer ' + clean(token) },
    });
    if (!res || !res.ok) return { ok: false, reason: 'Meta did not accept the Phone Number ID / Access Token. Check both in Meta Business Manager.' };
    return { ok: true, reason: 'Meta accepted the WhatsApp Phone Number ID and Access Token.' };
  } catch (e) {
    return { ok: false, reason: 'Meta could not be reached. Try again in a minute.' };
  }
}

async function testMetaToken(token, label, fetchImpl) {
  if (!clean(token)) return { ok: false, reason: 'No ' + label + ' is saved yet.' };
  const f = fetchImpl || fetch;
  try {
    const res = await f('https://graph.facebook.com/v21.0/me?fields=id', {
      headers: { Authorization: 'Bearer ' + clean(token) },
    });
    if (!res || !res.ok) return { ok: false, reason: 'Meta did not accept the ' + label + '. It may be expired — create a new one in Meta.' };
    return { ok: true, reason: 'Meta accepted the ' + label + '.' };
  } catch (e) {
    return { ok: false, reason: 'Meta could not be reached. Try again in a minute.' };
  }
}

module.exports = {
  CARD_KEYS, CARD_LABELS, CHAT_CARDS, SHOP_KEYS, SECRET_FIELDS,
  validateMessagingKeys, ERROR_MESSAGES, shopSavePairs, chatPushPayload,
  resolveEmailConfig, resolveVapidConfig,
  testTelegram, testWhatsApp, testMetaToken,
  isEmail, isTurnKeyId, isTelegramToken, isVapidKey,
};
