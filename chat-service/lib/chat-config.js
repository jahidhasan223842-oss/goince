// Chat configuration (feat/chat-full-setup-phase-1).
//
// ALL owner-changeable chat config lives in the chat service's OWN
// database and is edited on the console Settings page
// (/admin/settings) — canned replies in chat_quick_replies, the rest
// as key/value rows in chat_settings. The shop admin panel keeps the
// on/off toggle + chat login, and PUSHES only the values the shop
// owns (delivery charges + shop name) here server-to-server
// (POST /api/admin/shop-config) whenever Settings are saved, so a
// canned reply can say {delivery_inside} and always show the real
// current charge — never a hardcoded amount. The chat service never
// queries the shop DB (delta -> shop MySQL is firewall-blocked).
'use strict';

const crypto = require('crypto');
const chatSounds = require('./chat-sounds');

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_LABELS = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

function defaultHours() {
  const hours = {};
  for (const d of DAYS) hours[d] = { open: '09:00', close: '22:00', closed: false };
  return hours;
}

const DEFAULT_CONFIG = {
  greeting: 'Hello! How can I help you?',
  awayMessage: 'We are away right now — leave a message and we will get back to you as soon as we can.',
  expectedReply: 'typically replies within a few minutes',
  quickChips: ['Order status?', 'Delivery charge?', 'Cash on Delivery?'],
  hours: defaultHours(),
  widgetLanguage: 'en', // 'en' | 'bn' — owner toggle, default English
  linkFilter: false,
  presenceOverride: 'auto', // 'auto' | 'away' (console presence toggle)
  // Pushed by the shop (Settings save); null until the first push, in
  // which case {delivery_inside} etc. render as a plain phrase rather
  // than a made-up amount.
  deliveryInside: null,
  deliveryOutside: null,
  shopName: 'Goince',
  // Proactive bubble (Phase 2 widget behaviour): per-page-type text
  // — the product-page wording wins on /product/... pages.
  proactiveEnabled: false,
  proactiveMessage: 'Need help choosing? Chat with us!',
  proactiveProductMessage: 'Questions about this product?',
  proactiveDelaySeconds: 20,
  // Phase 2 feature switches + upload size cap (owner-changeable in
  // the console Settings; limits are clamped server-side whatever
  // the form sends).
  faqEnabled: true,
  csatEnabled: true,
  uploadsEnabled: true,
  uploadMaxMb: 5,
  // Video sending (MP4/WebM) has its own switch + larger cap; the
  // photo/PDF cap above is unchanged.
  videoUploadEnabled: true,
  videoMaxMb: 20,
  // Alert sounds: master switch + which sound rings for a new
  // unjoined chat / plays once for a later message in a joined
  // chat. Selections are 'builtin:<id>' or 'upload:<id>'.
  soundsEnabled: true,
  ringSound: chatSounds.DEFAULT_RING_SOUND,
  messageSound: chatSounds.DEFAULT_MESSAGE_SOUND,
  // Per-event sounds (feat/chat-batch2): new agent message in the
  // customer's widget, and the soft message-sent pop both sides.
  // Volume is a percentage applied to built-ins and uploads alike.
  widgetSound: chatSounds.DEFAULT_WIDGET_SOUND,
  sentSound: chatSounds.DEFAULT_SENT_SOUND,
  soundVolume: 80,
  ringIntervalSeconds: 4,
  // Auto-open the minimized widget when an agent message arrives
  // (owner ask, default ON; toggle in Settings > Sounds & alerts).
  autoOpenEnabled: true,
  orderLookupEnabled: true,
  // Live typing preview (owner ask): while ON, the widget sends
  // the customer's unsent draft text (debounced) so agents see
  // what is being typed before it is sent. Drafts live only in
  // chat-service memory (never the DB/transcript/export/search).
  // Default ON because the owner asked for it; turning it off
  // stops the widget sending and the console showing drafts.
  typingPreviewEnabled: true,
  // Phase 3 email features. The controls live here (console
  // Settings, with greeting/hours/language); the actual sending is
  // done by the SHOP's mailer via a secret-guarded webhook, because
  // EMAIL_USER/EMAIL_PASS live in the shop .env. Both default ON:
  // alerts still need an alert address below, and nothing sends at
  // all until the shop mailer is configured (emailConfigured is
  // pushed by the shop on Settings save, only so this page can show
  // an honest "not configured" notice — the shop re-checks at send
  // time, so a stale flag can never cause or block a real send).
  awayAlertEnabled: true,
  alertEmail: '',
  transcriptEnabled: true,
  // Audit/completion build: holiday away dates (Asia/Dhaka
  // YYYY-MM-DD, one per line in Settings), optional per-page
  // greetings (blank = main greeting), auto-close inactive chats
  // (0 = off, the default — never a surprise close), and the
  // first-response target the Stats page measures against.
  holidayDates: [],
  holidayMessage: '',
  greetingProduct: '',
  greetingCart: '',
  greetingCheckout: '',
  autoCloseHours: 0,
  firstResponseTargetMinutes: 5,
  emailConfigured: false,
  lastAdminSeenAt: 0,
  // Guide tab (console redesign): owner-written help notes /
  // macros reference shown to agents in the composer. Plain text,
  // edited in console Settings; never shown to customers.
  guideNotes: 'Delivery: ৳60 inside Dhaka, ৳120 outside Dhaka (or the charge shown at checkout).\nCash on Delivery is available all over Bangladesh.\nAsk for the order number + mobile number to check order status.\nType / in the reply box to insert a saved reply.',
};

const DEFAULT_CANNED = [
  { title: 'Greeting', body: 'Hello {name}! How can I help you?' },
  { title: 'Delivery charge', body: 'Delivery charge is {delivery_inside} inside Dhaka and {delivery_outside} outside Dhaka.' },
  { title: 'Cash on Delivery', body: 'Yes, Cash on Delivery is available.' },
  { title: 'Order status', body: "Could you please share your order number? I'll check the status for you." },
  { title: 'Closing', body: 'Thank you for shopping with Goince!' },
];

function cleanText(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max || 500);
}
function validTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || '')) ? String(value) : null;
}

function sanitizeHours(input) {
  const out = defaultHours();
  if (!input || typeof input !== 'object') return out;
  for (const d of DAYS) {
    const row = input[d] || {};
    out[d] = {
      open: validTime(row.open) || out[d].open,
      close: validTime(row.close) || out[d].close,
      closed: row.closed === true || row.closed === '1' || row.closed === 'on',
    };
  }
  return out;
}

function sanitizeConfig(input) {
  const src = input || {};
  const cfg = { ...DEFAULT_CONFIG, hours: defaultHours() };
  if (src.greeting !== undefined) cfg.greeting = cleanText(src.greeting, 500) || DEFAULT_CONFIG.greeting;
  if (src.awayMessage !== undefined) cfg.awayMessage = cleanText(src.awayMessage, 500) || DEFAULT_CONFIG.awayMessage;
  if (src.expectedReply !== undefined) cfg.expectedReply = cleanText(src.expectedReply, 120) || DEFAULT_CONFIG.expectedReply;
  if (src.quickChips !== undefined) {
    const chips = (Array.isArray(src.quickChips) ? src.quickChips : String(src.quickChips).split('\n'))
      .map((c) => cleanText(c, 60)).filter(Boolean).slice(0, 8);
    cfg.quickChips = chips;
  }
  if (src.hours !== undefined) cfg.hours = sanitizeHours(src.hours);
  if (src.widgetLanguage !== undefined) cfg.widgetLanguage = src.widgetLanguage === 'bn' ? 'bn' : 'en';
  if (src.linkFilter !== undefined) cfg.linkFilter = src.linkFilter === true || src.linkFilter === '1' || src.linkFilter === 'on';
  if (src.presenceOverride !== undefined) cfg.presenceOverride = src.presenceOverride === 'away' ? 'away' : 'auto';
  if (src.deliveryInside !== undefined) {
    const n = Number(src.deliveryInside);
    cfg.deliveryInside = Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (src.deliveryOutside !== undefined) {
    const n = Number(src.deliveryOutside);
    cfg.deliveryOutside = Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (src.shopName !== undefined) cfg.shopName = cleanText(src.shopName, 80) || 'Goince';
  if (src.proactiveEnabled !== undefined) cfg.proactiveEnabled = src.proactiveEnabled === true || src.proactiveEnabled === '1' || src.proactiveEnabled === 'on';
  if (src.proactiveMessage !== undefined) cfg.proactiveMessage = cleanText(src.proactiveMessage, 200);
  if (src.proactiveProductMessage !== undefined) {
    cfg.proactiveProductMessage = cleanText(src.proactiveProductMessage, 200) || DEFAULT_CONFIG.proactiveProductMessage;
  }
  if (src.proactiveDelaySeconds !== undefined) {
    cfg.proactiveDelaySeconds = Math.min(600, Math.max(0, parseInt(src.proactiveDelaySeconds, 10) || 0));
  }
  const bool = (v) => v === true || v === '1' || v === 'on';
  if (src.faqEnabled !== undefined) cfg.faqEnabled = bool(src.faqEnabled);
  if (src.csatEnabled !== undefined) cfg.csatEnabled = bool(src.csatEnabled);
  if (src.uploadsEnabled !== undefined) cfg.uploadsEnabled = bool(src.uploadsEnabled);
  if (src.orderLookupEnabled !== undefined) cfg.orderLookupEnabled = bool(src.orderLookupEnabled);
  if (src.typingPreviewEnabled !== undefined) cfg.typingPreviewEnabled = bool(src.typingPreviewEnabled);
  if (src.uploadMaxMb !== undefined) {
    cfg.uploadMaxMb = Math.min(10, Math.max(1, parseInt(src.uploadMaxMb, 10) || DEFAULT_CONFIG.uploadMaxMb));
  }
  if (src.videoUploadEnabled !== undefined) cfg.videoUploadEnabled = bool(src.videoUploadEnabled);
  if (src.videoMaxMb !== undefined) {
    cfg.videoMaxMb = Math.min(50, Math.max(1, parseInt(src.videoMaxMb, 10) || DEFAULT_CONFIG.videoMaxMb));
  }
  if (src.soundsEnabled !== undefined) cfg.soundsEnabled = bool(src.soundsEnabled);
  if (src.ringSound !== undefined) {
    cfg.ringSound = chatSounds.cleanSoundSelection(src.ringSound, DEFAULT_CONFIG.ringSound);
  }
  if (src.messageSound !== undefined) {
    cfg.messageSound = chatSounds.cleanSoundSelection(src.messageSound, DEFAULT_CONFIG.messageSound);
  }
  if (src.widgetSound !== undefined) {
    cfg.widgetSound = chatSounds.cleanSoundSelection(src.widgetSound, DEFAULT_CONFIG.widgetSound);
  }
  if (src.sentSound !== undefined) {
    cfg.sentSound = chatSounds.cleanSoundSelection(src.sentSound, DEFAULT_CONFIG.sentSound);
  }
  if (src.soundVolume !== undefined) {
    const v = parseInt(src.soundVolume, 10);
    cfg.soundVolume = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : DEFAULT_CONFIG.soundVolume;
  }
  if (src.autoOpenEnabled !== undefined) cfg.autoOpenEnabled = bool(src.autoOpenEnabled);
  if (src.ringIntervalSeconds !== undefined) {
    cfg.ringIntervalSeconds = Math.min(30, Math.max(2, parseInt(src.ringIntervalSeconds, 10) || DEFAULT_CONFIG.ringIntervalSeconds));
  }
  if (src.awayAlertEnabled !== undefined) cfg.awayAlertEnabled = bool(src.awayAlertEnabled);
  if (src.transcriptEnabled !== undefined) cfg.transcriptEnabled = bool(src.transcriptEnabled);
  if (src.emailConfigured !== undefined) cfg.emailConfigured = bool(src.emailConfigured);
  if (src.alertEmail !== undefined) cfg.alertEmail = cleanEmail(src.alertEmail) || '';
  if (src.lastAdminSeenAt !== undefined) cfg.lastAdminSeenAt = Number(src.lastAdminSeenAt) || 0;
  if (src.guideNotes !== undefined) {
    cfg.guideNotes = String(src.guideNotes == null ? '' : src.guideNotes).slice(0, 4000);
  }
  if (src.holidayDates !== undefined) cfg.holidayDates = sanitizeHolidayDates(src.holidayDates);
  if (src.holidayMessage !== undefined) cfg.holidayMessage = cleanText(src.holidayMessage, 500);
  if (src.greetingProduct !== undefined) cfg.greetingProduct = cleanText(src.greetingProduct, 500);
  if (src.greetingCart !== undefined) cfg.greetingCart = cleanText(src.greetingCart, 500);
  if (src.greetingCheckout !== undefined) cfg.greetingCheckout = cleanText(src.greetingCheckout, 500);
  if (src.autoCloseHours !== undefined) {
    const n = parseInt(src.autoCloseHours, 10);
    cfg.autoCloseHours = Number.isFinite(n) ? Math.min(720, Math.max(0, n)) : 0;
  }
  if (src.firstResponseTargetMinutes !== undefined) {
    cfg.firstResponseTargetMinutes = Math.min(1440, Math.max(1,
      parseInt(src.firstResponseTargetMinutes, 10) || DEFAULT_CONFIG.firstResponseTargetMinutes));
  }
  return cfg;
}

// Config <-> chat_settings rows (one JSON value per key).
const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG);
function configToRows(cfg) {
  return CONFIG_KEYS.map((k) => [k, JSON.stringify(cfg[k] === undefined ? DEFAULT_CONFIG[k] : cfg[k])]);
}
function configFromRows(rows) {
  const raw = {};
  for (const row of rows || []) {
    try { raw[row.setting_key] = JSON.parse(row.setting_value); } catch (e) { /* skip bad row */ }
  }
  return sanitizeConfig({ ...DEFAULT_CONFIG, ...raw });
}

async function loadConfig(db) {
  const [rows] = await db.query('SELECT setting_key, setting_value FROM chat_settings');
  return configFromRows(rows);
}
async function saveConfig(db, cfg) {
  for (const [key, value] of configToRows(cfg)) {
    await db.query(
      'INSERT INTO chat_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = ?',
      [key, value, value]);
  }
}

// Holiday away dates: real calendar dates only, de-duplicated,
// capped so a pasted essay can never bloat the config.
function sanitizeHolidayDates(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\s,]+/);
  const out = [];
  for (const raw of list) {
    const v = String(raw || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
    const d = new Date(v + 'T00:00:00Z');
    if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) continue;
    if (!out.includes(v)) out.push(v);
    if (out.length >= 60) break;
  }
  return out.sort();
}
function dhakaDateKey(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date || new Date());
}
function isHoliday(cfg, date) {
  return Array.isArray(cfg && cfg.holidayDates)
    && cfg.holidayDates.includes(dhakaDateKey(date));
}

// Operating hours in Asia/Dhaka, whatever timezone the host uses.
function dhakaNow(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date || new Date());
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  const day = get('weekday').toLowerCase().slice(0, 3);
  let hour = parseInt(get('hour'), 10);
  if (hour === 24) hour = 0;
  return { day, minutes: hour * 60 + (parseInt(get('minute'), 10) || 0) };
}
function timeToMinutes(t) {
  const [h, m] = String(t || '0:0').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
function isWithinHours(cfg, date) {
  const now = dhakaNow(date);
  const row = (cfg.hours || {})[now.day];
  if (row && !row.closed) {
    const open = timeToMinutes(row.open);
    const close = timeToMinutes(row.close);
    if (close > open && now.minutes >= open && now.minutes < close) return true;
    // Overnight window starting today (e.g. 20:00-02:00); equal
    // open/close means open 24 hours that day.
    if (close <= open && now.minutes >= open) return true;
  }
  // After-midnight tail of YESTERDAY's overnight window: Friday
  // 20:00-02:00 is still open Saturday 01:00 even when Saturday's
  // own row says closed (audit fix — this used to read today's
  // row only and drop the tail).
  const prevDay = DAYS[(DAYS.indexOf(now.day) + DAYS.length - 1) % DAYS.length];
  const prev = (cfg.hours || {})[prevDay];
  if (prev && !prev.closed) {
    const open = timeToMinutes(prev.open);
    const close = timeToMinutes(prev.close);
    if (close < open && now.minutes < close) return true;
  }
  return false;
}

// {name}, {delivery_inside}, {delivery_outside}, {shop} substitution
// for canned replies / greeting / chips. Unknown delivery amounts
// (shop has not pushed yet) become an honest phrase, never a guess.
function substituteVariables(text, cfg, vars) {
  const v = vars || {};
  const money = (n) => (n === null || n === undefined ? 'the delivery charge shown at checkout' : '৳' + (Number.isInteger(n) ? String(n) : String(n)));
  return String(text || '')
    .replace(/\{name\}/gi, v.name && v.name !== 'Guest' ? v.name : 'there')
    .replace(/\{delivery_inside\}/gi, money(cfg.deliveryInside))
    .replace(/\{delivery_outside\}/gi, money(cfg.deliveryOutside))
    .replace(/\{shop\}/gi, cfg.shopName || 'Goince');
}

// Loose BD mobile check: never blocks chat, only decides whether the
// number is worth showing as call/WhatsApp links.
function normalizeBdPhone(value) {
  let digits = String(value || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+880')) digits = '0' + digits.slice(4);
  else if (digits.startsWith('880')) digits = '0' + digits.slice(3);
  digits = digits.replace(/\D/g, '');
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}
function cleanPhone(value) {
  const raw = cleanText(value, 20);
  if (!raw) return null;
  return normalizeBdPhone(raw) || raw.replace(/[^\d+]/g, '').slice(0, 15) || null;
}
function cleanEmail(value) {
  const email = cleanText(value, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
function cleanName(value) {
  const name = cleanText(value, 80);
  return name && name !== 'Guest' ? name : null;
}
function containsLink(text) {
  // An email address is not a link — customers sharing their email
  // (jahid@gmail.com) must not trip the link filter.
  const withoutEmails = String(text || '').replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, ' ');
  return /(https?:\/\/|www\.)[^\s]+|\b[a-z0-9-]+\.(com|net|org|info|xyz|top|shop|site|online|bd)\b/i.test(withoutEmails);
}
function hashIp(ip) {
  return crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex');
}
function cleanTags(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(list.map((t) => cleanText(t, 30)).filter(Boolean))].slice(0, 10);
}

module.exports = {
  DAYS, DAY_LABELS, DEFAULT_CONFIG, DEFAULT_CANNED,
  sanitizeConfig, sanitizeHours, configFromRows, configToRows,
  loadConfig, saveConfig, isWithinHours, dhakaNow,
  substituteVariables, normalizeBdPhone, cleanPhone, cleanEmail,
  cleanName, containsLink, hashIp, cleanTags, cleanText,
  sanitizeHolidayDates, dhakaDateKey, isHoliday,
};
