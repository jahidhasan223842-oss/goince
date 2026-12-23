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
const chatBranding = require('./chat-branding');
const tawk = require('./chat-tawk');
const chatTurn = require('./chat-turn');
const chatCalls = require('./chat-calls');
const improvements = require('./chat-improvements');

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
  // Branding (feat/chat-2fa-logo): owner-set logo + brand name from
  // console Settings > Branding. brandName '' = not customised
  // (console/login default 'Goince Live Chat', widget shows the
  // shop name); brandLogoName '' = default mark. See
  // lib/chat-branding.js for the payload + file rules.
  brandName: '',
  brandLogoName: '',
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
  // Per-type attachment caps (feat/chat-batch3, owner ask: maximum
  // MB both sides). Defaults are the maximums; the owner may lower
  // each one in console Settings. uploadMaxMb is the photo cap
  // (the historical key name, kept so stored config + payloads keep
  // their meaning); PDF/file and voice/audio got their own keys.
  // capsVersion marks config saved under these ranges — a stored
  // config without it predates batch 3 and its old small caps
  // (photo/PDF 1-10 MB, video 1-50 MB) are raised to the new
  // maximums once, in configFromRows below.
  capsVersion: 2,
  uploadMaxMb: 25, // photo cap, 1-25 MB
  videoUploadEnabled: true,
  videoMaxMb: 200, // video cap, 1-200 MB
  audioMaxMb: 50, // voice/audio cap, 1-50 MB
  fileMaxMb: 100, // PDF/file cap, 1-100 MB
  // Auto-clear (feat/chat-batch3): closed conversations (with their
  // messages + uploaded files) are deleted after this many days.
  // 0 = keep forever. Default 30. Open chats are never deleted and
  // block records are kept separately (chat_blocked_visitors).
  retentionDays: 30,
  // Last auto-clear run (ms epoch + conversations deleted), shown
  // in console Settings; written by the cleanup job, not the form.
  lastRetentionCleanupAt: 0,
  lastRetentionDeleted: 0,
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
  // Automatic replies (feat/chat-auto-reply): a knowledge engine
  // (lib/chat-auto-reply.js) answers customer questions from live
  // shop data before an agent joins — no external AI service. The
  // fallback message + Human Support button show when it cannot
  // answer. All four are separate owner options in console
  // Settings > Auto reply.
  autoReplyEnabled: true,
  // Owner rule (2026-12-15): auto replies are in Bangla script by
  // default — bot name, fallback message and the Human Support
  // button label included. Owner-customised text stays as entered;
  // a stored value that is still exactly the OLD English default
  // (saved by an earlier Settings save without editing it) counts
  // as untouched and moves to the Bangla default in sanitizeConfig.
  autoReplyName: 'অটো রিপ্লাই',
  autoReplyFallback: 'দুঃখিত, আমি এই প্রশ্নের উত্তর দিতে পারিনি। অনুগ্রহ করে মানব সাপোর্টে যোগাযোগ করুন।',
  autoReplyHumanLabel: 'মানব সাপোর্ট',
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
  autoCloseHours: 0, // legacy (pre-batch3 idle-hours); superseded below
  // Auto-close on inactivity (feat/chat-batch3; scope widened
  // 2026-12-16, owner: "whether anyone joins or not, no activity
  // within 15 minutes = auto-close"). Scope 'all' (default):
  // EVERY open chat idle for the chosen time closes, counted
  // from the last activity (message from either side, bot reply,
  // human-support request, typing/draft) — joined or not,
  // bot-only, customer spoke last, human requested. The only
  // exception is a call in progress (ringing/accepted). A
  // pending scheduled message does not block closing; it is
  // cancelled with an internal note. A missed human-support
  // request (asked, no agent ever replied) still closes, but a
  // follow-up ticket + task are created first so it is not lost.
  // Scope 'agent' is the previous rule: only chats where an
  // agent joined AND replied and the customer has not answered,
  // counted from the agent's last reply.
  // Choices 15 / 30 / 60 / 180 / 1440 / 0 (Never); default 15 —
  // the owner's spec from the start ("auto-close after 15
  // minutes"). The old 60 default made chats stay open at 15
  // minutes and read as "auto-close does not work" (owner report
  // 2026-12-16); configFromRows migrates a stored old-default 60
  // to 15 once (autoCloseVersion), while an explicit 0/30/180/
  // 1440 choice is kept, and re-choosing 60 after the migration
  // sticks because the version marker is then stored.
  autoCloseMinutes: 15,
  autoCloseVersion: 2,
  autoCloseScope: 'all', // 'all' (default) | 'agent' (previous rule)
  firstResponseTargetMinutes: 5,
  emailConfigured: false,
  lastAdminSeenAt: 0,
  // Guide tab (console redesign): owner-written help notes /
  // macros reference shown to agents in the composer. Plain text,
  // edited in console Settings; never shown to customers.
  // tawk.to parity PR 1: department picker in the widget home
  // (off until the owner creates departments and turns it on) and
  // auto-ticket for offline/away messages (a customer message that
  // arrives while nobody is around and the bot did not answer
  // becomes an Open ticket so it is never lost).
  // Departments master switch (owner addition, PR 2): OFF by
  // default. While off there is no picker, filter, badge, routing
  // or ring restriction anywhere — chat is exactly as before
  // departments, and department data is kept for when the owner
  // turns it on in Settings > Departments. The picker toggle below
  // only matters while this is on.
  departmentsEnabled: false,
  departmentPickerEnabled: false,
  autoTicketOfflineEnabled: true,
  // tawk.to parity PR 2: Knowledge Base public help page + bot
  // search, and widget appearance (Settings > Widget appearance).
  // Theme 'neon' keeps the current dark-neon design untouched; a
  // preset/custom colour recolours toggle/header/buttons. Country
  // rule uses the shop GeoIP country (signed context); unknown
  // country always shows the widget.
  kbEnabled: true,
  widgetTheme: 'neon',
  widgetThemeColor: '#7c3aed',
  widgetPosition: 'right', // 'right' | 'left'
  widgetCountryMode: 'all', // 'all' | 'only' | 'hide'
  widgetCountries: [],
  attentionEnabled: false,
  attentionText: 'Need help? Chat with us!',
  attentionAnimation: true,
  attentionDelaySeconds: 5,
  // tawk.to parity PR 3: widget behaviour + content, scheduler
  // switch, consent, pre-chat/offline form fields, custom contact
  // attributes. Defaults keep today's behaviour exactly.
  widgetStatusEnabled: true,
  widgetOfflineWhenAgentsOffline: false,
  hideWidgetWhenOffline: false,
  hideOnLoadDesktop: false,
  hideOnLoadMobile: false,
  estimatedWaitEnabled: true,
  visitorSoundEnabled: true,
  messagePreviewDesktop: true,
  messagePreviewMobile: true,
  agentTypingShown: true,
  visitorTypingShown: true,
  tabTitleNotification: true,
  emojiEnabled: true,
  fileUploadEnabled: true,
  chatRatingEnabled: true,
  emailTranscriptEnabled: true,
  widgetClickAction: 'maximize', // maximize | popout | slide
  onlineText: 'Online',
  awayText: 'Away',
  offlineText: 'Offline',
  homeHeading: '',
  homeText: '',
  cardKbEnabled: true,
  cardChatEnabled: true,
  cardPreviousEnabled: true,
  preChatName: true, preChatNameRequired: false,
  preChatPhone: true, preChatPhoneRequired: false,
  preChatEmail: true, preChatEmailRequired: false,
  preChatDepartment: true, preChatDepartmentRequired: false,
  preChatMessage: false, preChatMessageRequired: false,
  offlineName: true, offlineNameRequired: true,
  offlinePhone: true, offlinePhoneRequired: false,
  offlineEmail: true, offlineEmailRequired: true,
  offlineMessage: true, offlineMessageRequired: true,
  consentEnabled: false,
  consentText: 'I agree to be contacted about my enquiry.',
  schedulerEnabled: true,
  customAttributeFields: [], // [{key,label}] owner-defined, max 10
  // tawk.to parity PR 4: pipeline stages, feedback board,
  // channels, booking. Secrets (Telegram token) are stored
  // server-side and never rendered back into Settings.
  dealStages: ['New', 'Qualified', 'Proposal', 'Won', 'Lost'],
  feedbackEnabled: true,
  telegramBotToken: '',
  telegramChatId: '',
  telegramWebhookSecret: '',
  whatsappNumber: '',
  // Shop Connection Secret (fix/messages-fix2): owner-set in console
  // Settings > Live Chat & WhatsApp, write-only. When set it is the
  // secret the shop must present (env secret still accepted too, so
  // setting this can never lock the shop out). '' = env only.
  shopConnectionSecret: '',
  // Shop WhatsApp float button on/off (console Settings >
  // Live Chat & WhatsApp card; synced to the shop on save).
  whatsappButtonEnabled: true,
  controlSource: 'shop', // 'shop' | 'chat' — ONE control place
  messengerPageId: '',
  instagramUsername: '',
  // Messenger / Instagram access tokens (shop Admin > Settings >
  // Messages > Messenger / Instagram, pushed via shop-config).
  // Stored server-side, write-only, never rendered back. NOTE:
  // two-way Messenger/Instagram sync is NOT built yet — saving a
  // token here does not connect the inbox; Meta app review +
  // webhook work is still needed. The shop card says so plainly.
  messengerAccessToken: '',
  instagramAccessToken: '',
  smsNumber: '',
  lineId: '',
  bookingEnabled: false,
  bookingDays: ['sat', 'sun', 'mon', 'tue', 'wed', 'thu'],
  bookingTimes: ['10:00', '12:00', '15:00', '17:00'],
  weeklyRoundupEnabled: false,
  roundupEmail: '',
  lastRoundupAt: 0,
  allowedDomains: [],
  consoleIpAllowlist: [],
  recordVisitorIp: true,
  widgetApiSecret: '',
  mailNotifyTranscript: '',
  mailNotifyTicket: '',
  mailNotifyOffline: '',
  mailNotifyMissed: '',
  propertyName: '',
  propertyUrl: '',
  propertyActive: true,
  propertyTimezone: 'Asia/Dhaka',
  propertyLanguage: 'en',
  ticketForwardingEmail: '',
  suggestedMessages: [],
  autoAssignMode: 'manual',
  ticketCustomFields: [],
  callsEnabled: true,
  screenShareEnabled: true,
  // WhatsApp-style calling (feat/chat-whatsapp-call): every
  // feature owner-toggleable, all default ON except silencing
  // unknown callers (WhatsApp default is off there too).
  groupCallsEnabled: true,
  callLinksEnabled: true,
  scheduledCallsEnabled: true,
  voiceChatEnabled: true,
  callWaitingRoomEnabled: true,
  callEffectsEnabled: true,
  callReactionsEnabled: true,
  callVibrationEnabled: true,
  silenceUnknownCallers: false,
  callQuality: 'auto', // 'auto' | 'hd' | 'data-saver'
  callRingtone: 'premium', // premium | aurora | classic | soft | chime | none
  callNoiseSuppression: true,
  callEchoCancellation: true,
  callAutoGain: true,
  // Always-connected calls (feat/chat-call-always-connected):
  // minutes an accepted call waits for a disappeared side to
  // return. 0 = Never expire (owner default) — the call stays
  // open until someone ends it; 60/360/1440 cap the wait.
  // Edited in console Settings > Calls (owner/Admin only).
  callReconnectGraceMinutes: 0,
  // Browser-mesh group ceiling (honest max ~8, not WhatsApp 32).
  maxGroupParticipants: 8,
  // Cloudflare TURN relay (feat/chat-cloudflare-turn): optional,
  // off until the owner pastes a TURN Key ID + secret in console
  // Settings > Calls. The secret is write-only (never rendered
  // back, never sent to a browser — lib/chat-turn.js exchanges it
  // server-side for short-lived ICE credentials). Off/missing =
  // public STUN exactly as before.
  turnEnabled: false,
  turnKeyId: '',
  turnApiToken: '',
  // Improvements (feat/chat-improvements): each separate, all
  // default ON, owner toggles in Settings > Features / Auto reply.
  // Order-from-chat + follow-up (feat/chat-advanced): customers
  // order COD from a product card in the widget (real shop order
  // via the secret-guarded shop API); the follow-up reminder is
  // ONE gentle nudge — in-thread when a human request waits
  // unanswered, and a bubble when a visitor lingers on a product
  // or cart page without ordering. Both owner toggles, Settings >
  // Auto reply. Rate-limited server-side, never repeated spam.
  chatOrderEnabled: true,
  followUpEnabled: true,
  followUpDelayMinutes: 3,
  followUpBrowseDelaySeconds: 45,
  followUpMessage: 'আমরা আপনার বার্তাটি দেখছি — একটু অপেক্ষা করুন, একজন এজেন্ট শীঘ্রই যোগ দেবেন। চাইলে নিচের কার্ড থেকে সরাসরি ক্যাশ অন ডেলিভারিতে অর্ডারও করতে পারবেন।',
  followUpBrowseMessage: 'এই পণ্যটি পছন্দ হয়েছে? চ্যাট থেকেই ক্যাশ অন ডেলিভারিতে অর্ডার করতে পারবেন — নাম, মোবাইল নম্বর ও ঠিকানা দিলেই হবে।',
  smartRepliesEnabled: true,
  queuePositionEnabled: true,
  callbackEnabled: true,
  csatReasonsEnabled: true,
  chatSummaryEnabled: true,
  scheduledMessagesEnabled: true,
  guideNotes: 'Delivery: ৳60 inside Dhaka, ৳120 outside Dhaka (or the charge shown at checkout).\nCash on Delivery is available all over Bangladesh.\nAsk for the order number + mobile number to check order status.\nType / in the reply box to insert a saved reply.',
};

const DEFAULT_CANNED = [
  { title: 'Greeting', shortcut: 'hello', body: 'Hello {name}! How can I help you?' },
  { title: 'Delivery charge', shortcut: 'delivery', body: 'Delivery charge is {delivery_inside} inside Dhaka and {delivery_outside} outside Dhaka.' },
  { title: 'Cash on Delivery', shortcut: 'cod', body: 'Yes, Cash on Delivery is available.' },
  { title: 'Order status', shortcut: 'order', body: "Could you please share your order number? I'll check the status for you." },
  { title: 'Closing', shortcut: 'thanks', body: 'Thank you for shopping with Goince!' },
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


// One attachment size cap, parsed on its own: the exact number
// entered, clamped only to that cap's own range (photo 1-25,
// video 1-200, voice 1-50, file 1-100 MB). Caps never influence
// each other — saving photo 25 + video 200 stores 25 and 200.
function cleanCapMb(value, max, fallback) {
  const raw = Array.isArray(value) ? value[value.length - 1] : value;
  const n = parseInt(String(raw == null ? '' : raw).trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(1, n));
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
  // null / '' means "shop has not pushed charges yet" — keep it
  // null (Number(null) is 0, which would invent a free delivery).
  if (src.deliveryInside !== undefined) {
    const n = src.deliveryInside === null || src.deliveryInside === '' ? NaN : Number(src.deliveryInside);
    cfg.deliveryInside = Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (src.deliveryOutside !== undefined) {
    const n = src.deliveryOutside === null || src.deliveryOutside === '' ? NaN : Number(src.deliveryOutside);
    cfg.deliveryOutside = Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (src.shopName !== undefined) cfg.shopName = cleanText(src.shopName, 80) || 'Goince';
  if (src.brandName !== undefined) cfg.brandName = chatBranding.cleanBrandName(src.brandName);
  if (src.brandLogoName !== undefined) cfg.brandLogoName = chatBranding.cleanLogoName(src.brandLogoName);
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
  if (src.autoReplyEnabled !== undefined) cfg.autoReplyEnabled = bool(src.autoReplyEnabled);
  // Untouched old English defaults -> Bangla defaults (see above);
  // anything the owner actually typed is kept exactly as entered.
  const OLD_BOT_DEFAULTS = {
    autoReplyName: 'Auto reply',
    autoReplyFallback: 'I could not answer that. Please contact human support.',
    autoReplyHumanLabel: 'Human Support',
  };
  for (const key of Object.keys(OLD_BOT_DEFAULTS)) {
    if (src[key] !== undefined) {
      const max = key === 'autoReplyFallback' ? 500 : 60;
      const value = cleanText(src[key], max);
      cfg[key] = !value || value === OLD_BOT_DEFAULTS[key]
        ? DEFAULT_CONFIG[key] : value;
    }
  }
  if (src.typingPreviewEnabled !== undefined) cfg.typingPreviewEnabled = bool(src.typingPreviewEnabled);
  if (src.chatOrderEnabled !== undefined) cfg.chatOrderEnabled = bool(src.chatOrderEnabled);
  if (src.followUpEnabled !== undefined) cfg.followUpEnabled = bool(src.followUpEnabled);
  if (src.followUpDelayMinutes !== undefined) {
    const n = parseInt(src.followUpDelayMinutes, 10);
    cfg.followUpDelayMinutes = [1, 2, 3, 5, 10].includes(n) ? n : DEFAULT_CONFIG.followUpDelayMinutes;
  }
  if (src.followUpBrowseDelaySeconds !== undefined) {
    const n = parseInt(src.followUpBrowseDelaySeconds, 10);
    cfg.followUpBrowseDelaySeconds = Number.isFinite(n)
      ? Math.min(600, Math.max(10, n)) : DEFAULT_CONFIG.followUpBrowseDelaySeconds;
  }
  if (src.followUpMessage !== undefined) {
    cfg.followUpMessage = cleanText(src.followUpMessage, 500) || DEFAULT_CONFIG.followUpMessage;
  }
  if (src.followUpBrowseMessage !== undefined) {
    cfg.followUpBrowseMessage = cleanText(src.followUpBrowseMessage, 300)
      || DEFAULT_CONFIG.followUpBrowseMessage;
  }
  if (src.departmentsEnabled !== undefined) cfg.departmentsEnabled = bool(src.departmentsEnabled);
  if (src.departmentPickerEnabled !== undefined) cfg.departmentPickerEnabled = bool(src.departmentPickerEnabled);
  if (src.autoTicketOfflineEnabled !== undefined) cfg.autoTicketOfflineEnabled = bool(src.autoTicketOfflineEnabled);
  if (src.kbEnabled !== undefined) cfg.kbEnabled = bool(src.kbEnabled);
  if (src.widgetTheme !== undefined) cfg.widgetTheme = tawk.cleanWidgetTheme(src.widgetTheme);
  if (src.widgetThemeColor !== undefined) {
    cfg.widgetThemeColor = tawk.cleanHexColor(src.widgetThemeColor, DEFAULT_CONFIG.widgetThemeColor);
  }
  if (src.widgetPosition !== undefined) cfg.widgetPosition = tawk.cleanWidgetPosition(src.widgetPosition);
  if (src.widgetCountryMode !== undefined) cfg.widgetCountryMode = tawk.cleanCountryMode(src.widgetCountryMode);
  if (src.widgetCountries !== undefined) cfg.widgetCountries = tawk.cleanCountryCodes(src.widgetCountries);
  if (src.attentionEnabled !== undefined) cfg.attentionEnabled = bool(src.attentionEnabled);
  if (src.attentionText !== undefined) {
    cfg.attentionText = cleanText(src.attentionText, 200) || DEFAULT_CONFIG.attentionText;
  }
  if (src.attentionAnimation !== undefined) cfg.attentionAnimation = bool(src.attentionAnimation);
  if (src.attentionDelaySeconds !== undefined) {
    cfg.attentionDelaySeconds = Math.min(600, Math.max(0, parseInt(src.attentionDelaySeconds, 10) || 0));
  }
  if (src.capsVersion !== undefined) cfg.capsVersion = 2;
  if (src.uploadMaxMb !== undefined) {
    cfg.uploadMaxMb = cleanCapMb(src.uploadMaxMb, 25, DEFAULT_CONFIG.uploadMaxMb);
  }
  if (src.videoUploadEnabled !== undefined) cfg.videoUploadEnabled = bool(src.videoUploadEnabled);
  if (src.videoMaxMb !== undefined) {
    cfg.videoMaxMb = cleanCapMb(src.videoMaxMb, 200, DEFAULT_CONFIG.videoMaxMb);
  }
  if (src.audioMaxMb !== undefined) {
    cfg.audioMaxMb = cleanCapMb(src.audioMaxMb, 50, DEFAULT_CONFIG.audioMaxMb);
  }
  if (src.fileMaxMb !== undefined) {
    cfg.fileMaxMb = cleanCapMb(src.fileMaxMb, 100, DEFAULT_CONFIG.fileMaxMb);
  }
  if (src.retentionDays !== undefined) {
    const days = parseInt(src.retentionDays, 10);
    cfg.retentionDays = [7, 30, 90, 0].includes(days) ? days : DEFAULT_CONFIG.retentionDays;
  }
  if (src.lastRetentionCleanupAt !== undefined) {
    cfg.lastRetentionCleanupAt = Math.max(0, Number(src.lastRetentionCleanupAt) || 0);
  }
  if (src.lastRetentionDeleted !== undefined) {
    cfg.lastRetentionDeleted = Math.max(0, parseInt(src.lastRetentionDeleted, 10) || 0);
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
  for (const key of ['widgetStatusEnabled','widgetOfflineWhenAgentsOffline','hideWidgetWhenOffline',
    'hideOnLoadDesktop','hideOnLoadMobile','estimatedWaitEnabled','visitorSoundEnabled',
    'messagePreviewDesktop','messagePreviewMobile','agentTypingShown','visitorTypingShown',
    'tabTitleNotification','emojiEnabled','fileUploadEnabled','chatRatingEnabled',
    'emailTranscriptEnabled','cardKbEnabled','cardChatEnabled','cardPreviousEnabled',
    'preChatName','preChatNameRequired','preChatPhone','preChatPhoneRequired',
    'preChatEmail','preChatEmailRequired','preChatDepartment','preChatDepartmentRequired',
    'preChatMessage','preChatMessageRequired','offlineName','offlineNameRequired',
    'offlinePhone','offlinePhoneRequired','offlineEmail','offlineEmailRequired',
    'offlineMessage','offlineMessageRequired','consentEnabled','schedulerEnabled',
    'smartRepliesEnabled','queuePositionEnabled','callbackEnabled',
    'csatReasonsEnabled','chatSummaryEnabled','scheduledMessagesEnabled']) {
    if (src[key] !== undefined) cfg[key] = bool(src[key]);
  }
  if (src.widgetClickAction !== undefined) {
    cfg.widgetClickAction = ['maximize','popout','slide'].includes(src.widgetClickAction)
      ? src.widgetClickAction : 'maximize';
  }
  for (const key of ['onlineText','awayText','offlineText']) {
    if (src[key] !== undefined) cfg[key] = cleanText(src[key], 60) || DEFAULT_CONFIG[key];
  }
  if (src.homeHeading !== undefined) cfg.homeHeading = cleanText(src.homeHeading, 120);
  if (src.homeText !== undefined) cfg.homeText = cleanText(src.homeText, 500);
  if (src.consentText !== undefined) {
    cfg.consentText = cleanText(src.consentText, 500) || DEFAULT_CONFIG.consentText;
  }
  if (src.customAttributeFields !== undefined) {
    cfg.customAttributeFields = tawk.cleanAttributeFields(src.customAttributeFields);
  }
  if (src.dealStages !== undefined) {
    const stages = (Array.isArray(src.dealStages) ? src.dealStages : String(src.dealStages).split(','))
      .map((x) => cleanText(x, 60)).filter(Boolean).slice(0, 12);
    if (stages.length) cfg.dealStages = [...new Set(stages)];
  }
  if (src.feedbackEnabled !== undefined) cfg.feedbackEnabled = bool(src.feedbackEnabled);
  if (src.bookingEnabled !== undefined) cfg.bookingEnabled = bool(src.bookingEnabled);
  for (const key of ['telegramBotToken','telegramChatId','telegramWebhookSecret',
    'messengerPageId','instagramUsername','smsNumber','lineId']) {
    if (src[key] !== undefined) cfg[key] = cleanText(src[key], 300);
  }
  for (const key of ['messengerAccessToken', 'instagramAccessToken']) {
    if (src[key] !== undefined) cfg[key] = String(src[key] || '').trim().slice(0, 1000);
  }
  if (src.whatsappNumber !== undefined) cfg.whatsappNumber = cleanWhatsAppNumber(src.whatsappNumber);
  if (src.shopConnectionSecret !== undefined) cfg.shopConnectionSecret = String(src.shopConnectionSecret || '').trim().slice(0, 256);
  if (src.whatsappButtonEnabled !== undefined) cfg.whatsappButtonEnabled = bool(src.whatsappButtonEnabled);
  if (src.controlSource !== undefined) cfg.controlSource = src.controlSource === 'chat' ? 'chat' : 'shop';
  if (src.bookingDays !== undefined) {
    const days = (Array.isArray(src.bookingDays) ? src.bookingDays : String(src.bookingDays).split(','))
      .map((d) => String(d).trim().toLowerCase()).filter((d) => DAYS.includes(d));
    cfg.bookingDays = [...new Set(days)];
  }
  if (src.bookingTimes !== undefined) {
    const times = (Array.isArray(src.bookingTimes) ? src.bookingTimes : String(src.bookingTimes).split(','))
      .map((t) => validTime(String(t).trim())).filter(Boolean).slice(0, 20);
    cfg.bookingTimes = [...new Set(times)];
  }
  if (src.weeklyRoundupEnabled !== undefined) cfg.weeklyRoundupEnabled = bool(src.weeklyRoundupEnabled);
  if (src.roundupEmail !== undefined) cfg.roundupEmail = cleanEmail(src.roundupEmail) || '';
  if (src.lastRoundupAt !== undefined) cfg.lastRoundupAt = Math.max(0, Number(src.lastRoundupAt) || 0);
  if (src.allowedDomains !== undefined) {
    cfg.allowedDomains = (Array.isArray(src.allowedDomains) ? src.allowedDomains
      : String(src.allowedDomains || '').split(/[\s,]+/))
      .map((d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0])
      .filter((d) => /^[a-z0-9.-]+$/.test(d)).slice(0, 20);
  }
  if (src.consoleIpAllowlist !== undefined) {
    cfg.consoleIpAllowlist = (Array.isArray(src.consoleIpAllowlist) ? src.consoleIpAllowlist
      : String(src.consoleIpAllowlist || '').split(/[\s,]+/))
      .map((d) => String(d || '').trim()).filter((d) => /^[0-9a-fA-F:.]+$/.test(d)).slice(0, 20);
  }
  if (src.recordVisitorIp !== undefined) cfg.recordVisitorIp = bool(src.recordVisitorIp);
  if (src.widgetApiSecret !== undefined) {
    cfg.widgetApiSecret = String(src.widgetApiSecret || '').trim().slice(0, 128);
  }
  for (const key of ['mailNotifyTranscript', 'mailNotifyTicket', 'mailNotifyOffline', 'mailNotifyMissed']) {
    if (src[key] !== undefined) cfg[key] = cleanEmail(src[key]) || '';
  }
  if (src.propertyName !== undefined) cfg.propertyName = cleanText(src.propertyName, 120) || '';
  if (src.propertyUrl !== undefined) cfg.propertyUrl = cleanText(src.propertyUrl, 255) || '';
  if (src.propertyActive !== undefined) cfg.propertyActive = bool(src.propertyActive);
  if (src.propertyTimezone !== undefined) {
    cfg.propertyTimezone = /^[A-Za-z_]+\/[A-Za-z_]+$/.test(String(src.propertyTimezone || ''))
      ? String(src.propertyTimezone) : 'Asia/Dhaka';
  }
  if (src.propertyLanguage !== undefined) {
    cfg.propertyLanguage = ['en', 'bn'].includes(src.propertyLanguage) ? src.propertyLanguage : 'en';
  }
  if (src.ticketForwardingEmail !== undefined) {
    cfg.ticketForwardingEmail = cleanEmail(src.ticketForwardingEmail) || '';
  }
  if (src.suggestedMessages !== undefined) {
    cfg.suggestedMessages = (Array.isArray(src.suggestedMessages) ? src.suggestedMessages
      : String(src.suggestedMessages || '').split('\n'))
      .map((m) => cleanText(m, 120)).filter(Boolean).slice(0, 4);
  }
  if (src.autoAssignMode !== undefined) {
    cfg.autoAssignMode = ['manual', 'round_robin', 'least_busy'].includes(src.autoAssignMode)
      ? src.autoAssignMode : 'manual';
  }
  if (src.ticketCustomFields !== undefined) {
    cfg.ticketCustomFields = (Array.isArray(src.ticketCustomFields) ? src.ticketCustomFields
      : String(src.ticketCustomFields || '').split('\n'))
      .map((f) => cleanText(f, 60)).filter(Boolean).slice(0, 10);
  }
  if (src.callsEnabled !== undefined) cfg.callsEnabled = bool(src.callsEnabled);
  if (src.screenShareEnabled !== undefined) cfg.screenShareEnabled = bool(src.screenShareEnabled);
  if (src.groupCallsEnabled !== undefined) cfg.groupCallsEnabled = bool(src.groupCallsEnabled);
  if (src.callLinksEnabled !== undefined) cfg.callLinksEnabled = bool(src.callLinksEnabled);
  if (src.scheduledCallsEnabled !== undefined) cfg.scheduledCallsEnabled = bool(src.scheduledCallsEnabled);
  if (src.voiceChatEnabled !== undefined) cfg.voiceChatEnabled = bool(src.voiceChatEnabled);
  if (src.callWaitingRoomEnabled !== undefined) cfg.callWaitingRoomEnabled = bool(src.callWaitingRoomEnabled);
  if (src.callEffectsEnabled !== undefined) cfg.callEffectsEnabled = bool(src.callEffectsEnabled);
  if (src.callReactionsEnabled !== undefined) cfg.callReactionsEnabled = bool(src.callReactionsEnabled);
  if (src.callVibrationEnabled !== undefined) cfg.callVibrationEnabled = bool(src.callVibrationEnabled);
  if (src.silenceUnknownCallers !== undefined) cfg.silenceUnknownCallers = bool(src.silenceUnknownCallers);
  if (src.callQuality !== undefined) {
    cfg.callQuality = chatCalls.CALL_QUALITIES.includes(src.callQuality)
      ? src.callQuality : 'auto';
  }
  if (src.callRingtone !== undefined) {
    cfg.callRingtone = chatCalls.RINGTONES.includes(src.callRingtone)
      ? src.callRingtone : 'premium';
  }
  if (src.callNoiseSuppression !== undefined) cfg.callNoiseSuppression = bool(src.callNoiseSuppression);
  if (src.callEchoCancellation !== undefined) cfg.callEchoCancellation = bool(src.callEchoCancellation);
  if (src.callAutoGain !== undefined) cfg.callAutoGain = bool(src.callAutoGain);
  if (src.callReconnectGraceMinutes !== undefined) {
    cfg.callReconnectGraceMinutes = chatCalls
      .cleanReconnectGraceMinutes(src.callReconnectGraceMinutes);
  }
  if (src.maxGroupParticipants !== undefined) {
    const n = parseInt(src.maxGroupParticipants, 10);
    cfg.maxGroupParticipants = Number.isFinite(n)
      ? Math.min(chatCalls.MAX_GROUP_PARTICIPANTS, Math.max(2, n))
      : chatCalls.MAX_GROUP_PARTICIPANTS;
  }
  if (src.turnEnabled !== undefined) cfg.turnEnabled = bool(src.turnEnabled);
  if (src.turnKeyId !== undefined) cfg.turnKeyId = chatTurn.cleanTurnKeyId(src.turnKeyId);
  if (src.turnApiToken !== undefined) cfg.turnApiToken = chatTurn.cleanTurnToken(src.turnApiToken);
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
  if (src.autoCloseMinutes !== undefined) {
    const n = parseInt(src.autoCloseMinutes, 10);
    cfg.autoCloseMinutes = [15, 30, 60, 180, 1440, 0].includes(n)
      ? n : DEFAULT_CONFIG.autoCloseMinutes;
  }
  if (src.autoCloseVersion !== undefined) {
    const n = parseInt(src.autoCloseVersion, 10);
    cfg.autoCloseVersion = Number.isFinite(n) ? n : DEFAULT_CONFIG.autoCloseVersion;
  }
  if (src.autoCloseScope !== undefined) {
    cfg.autoCloseScope = src.autoCloseScope === 'agent' ? 'agent' : 'all';
  }
  // Removed features (owner slim-down) stay off whatever an old
  // stored config or a stale settings form says. Their data and
  // tables are kept; nothing reads these switches as "on" again.
  cfg.departmentsEnabled = false;
  cfg.departmentPickerEnabled = false;
  cfg.kbEnabled = false;
  cfg.feedbackEnabled = false;
  cfg.bookingEnabled = false;
  cfg.scheduledCallsEnabled = false;
  cfg.voiceChatEnabled = false;
  cfg.cardKbEnabled = false;
  cfg.preChatDepartment = false;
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
  // Batch-3 cap raise, once: a stored config from before the
  // per-type caps has no capsVersion and carries the old small
  // limits (photo/PDF up to 10 MB, video up to 50 MB). The owner
  // asked for the maximum both sides, so those stored values are
  // raised to the new maximums here; the next saveConfig persists
  // capsVersion 2 with them, after which owner-lowered caps stick.
  if (raw.capsVersion !== 2) {
    raw.capsVersion = 2;
    raw.uploadMaxMb = DEFAULT_CONFIG.uploadMaxMb;
    raw.videoMaxMb = DEFAULT_CONFIG.videoMaxMb;
    raw.audioMaxMb = DEFAULT_CONFIG.audioMaxMb;
    raw.fileMaxMb = DEFAULT_CONFIG.fileMaxMb;
  }
  // Auto-close default fix, once: the old default was 60 minutes
  // and every Settings save stored it, so a stored 60 usually
  // means "never chosen", not "owner wants an hour" — the owner
  // expected 15 and reported the chat still open at 15 minutes.
  // Move a stored 60 (or a missing value) to 15; keep an explicit
  // 0 (Never) / 30 / 180 / 1440. The version marker persists on
  // the next save, after which re-choosing 60 in Settings sticks.
  if (raw.autoCloseVersion !== 2) {
    raw.autoCloseVersion = 2;
    if (raw.autoCloseMinutes === undefined
      || Number(raw.autoCloseMinutes) === 60) {
      raw.autoCloseMinutes = 15;
    }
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
  // Double-brace variables first ({{customer_name}} etc. — see
  // lib/chat-improvements.js), then the original single-brace
  // forms, so both spellings work in canned replies / shortcuts /
  // greeting / triggers everywhere this helper is used.
  const expanded = improvements.expandVariables(text, {
    customerName: v.customerName || v.name,
    agentName: v.agentName,
    orderId: v.orderId,
    customerPhone: v.customerPhone,
    customerEmail: v.customerEmail,
    shopName: (cfg && cfg.shopName) || v.shopName,
    deliveryInside: cfg ? cfg.deliveryInside : null,
    deliveryOutside: cfg ? cfg.deliveryOutside : null,
  });
  return expanded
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

// WhatsApp button number: digits only, Bangladesh local
// (01...) -> 880..., blank = use the shop phone number.
// Anything that cannot be a real number becomes blank rather
// than a broken wa.me link on the shop.
function cleanWhatsAppNumber(value) {
  let digits = String(value || '').replace(/[^0-9]/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = '880' + digits.slice(1);
  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}

module.exports = {
  DAYS, DAY_LABELS, DEFAULT_CONFIG, DEFAULT_CANNED,
  sanitizeConfig, sanitizeHours, configFromRows, configToRows, cleanCapMb,
  loadConfig, saveConfig, isWithinHours, dhakaNow,
  substituteVariables, normalizeBdPhone, cleanPhone, cleanEmail,
  cleanName, containsLink, hashIp, cleanTags, cleanText,
  sanitizeHolidayDates, dhakaDateKey, isHoliday, cleanWhatsAppNumber,
};
