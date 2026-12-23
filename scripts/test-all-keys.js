'use strict';
// All messaging keys editable in shop Admin > Settings > Messages:
// TURN, Telegram, email, push VAPID, Messenger/Instagram, widget
// secret (+ existing SMS / WhatsApp invoice). Masked write-only,
// blank keeps saved, clear removes, save pushes to the chat
// service via shop-config, chat uses its saved DB values, saved DB
// email/VAPID win over .env. Mocked fetch/SMTP only — no real
// secret, no network.
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-all-keys.js
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const renderFile = util.promisify(ejs.renderFile);
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('PASS ' + m); };

const mk = require('../lib/messaging-keys');
const msg = require('../lib/messages-settings');
const saveSettings = require('../lib/settings-save');

(async () => {
  /* ---- validation ---- */
  ok(mk.validateMessagingKeys({ chat_turn_enabled: '1', chat_turn_key_id: 'abc12345' }, { card: 'turn' }).code === 'turn-incomplete',
    'TURN on without secret blocked');
  ok(!mk.validateMessagingKeys({ chat_turn_enabled: '1', chat_turn_key_id: 'abc12345' },
    { card: 'turn', saved: { turnTokenSet: true } }), 'TURN on with saved secret passes (blank keeps)');
  ok(mk.validateMessagingKeys({ chat_turn_enabled: '1', chat_turn_key_id: 'abc12345', clear_chat_turn_api_token: '1' },
    { card: 'turn', saved: { turnTokenSet: true } }).code === 'turn-incomplete', 'TURN on + clear secret blocked');
  ok(mk.validateMessagingKeys({ chat_telegram_bot_token: 'not-a-token' }, { card: 'telegram' }).code === 'telegram-token',
    'bad Telegram token blocked');
  ok(!mk.validateMessagingKeys({ chat_telegram_bot_token: '123456789:AAEabcdefghijklmnopqrstuvwxyz0123', chat_telegram_chat_id: '-100123' },
    { card: 'telegram' }), 'good Telegram token + group chat id passes');
  ok(mk.validateMessagingKeys({ email_user: 'nope' }, { card: 'email' }).code === 'email-user', 'bad email blocked');
  ok(mk.validateMessagingKeys({ email_smtp_host: 'https://smtp.gmail.com' }, { card: 'email' }).code === 'smtp-host',
    'SMTP host with https blocked');
  ok(mk.validateMessagingKeys({ push_enabled: '1', vapid_public_key: 'B'.repeat(80) }, { card: 'push' }).code === 'push-incomplete',
    'push on without private key blocked');
  ok(mk.validateMessagingKeys({ messenger_page_id: 'goince' }, { card: 'social' }).code === 'messenger-page-id',
    'Messenger Page ID numeric only');
  ok(!msg.validateMessages({ whatsapp_number: '123' }, { card: 'turn' }), 'other card fields do not block a keys card');
  ok(msg.CARD_KEYS.turn.includes('chat_turn_api_token') && msg.CARD_KEYS.email.includes('email_pass')
    && msg.CARD_KEYS.push.includes('vapid_private_key') && msg.CARD_KEYS.social.includes('instagram_access_token'),
    'every keys card saves only its own keys');
  ok(saveSettings.settingsKeyTab('email_pass') === 'messages'
    && saveSettings.settingsKeyTab('vapid_private_key') === 'messages'
    && !saveSettings.keysForTab('customers').includes('vapid_private_key'),
    'push/VAPID moved to Messages tab (no duplicate control)');

  /* ---- blank keeps / clear removes / typed wins ---- */
  let pairs = Object.fromEntries(mk.shopSavePairs({ chat_turn_enabled: '1', chat_turn_key_id: 'abc12345', chat_turn_api_token: '' }, 'turn'));
  ok(!('chat_turn_api_token' in pairs) && pairs.chat_turn_key_id === 'abc12345', 'blank secret keeps saved (no pair)');
  pairs = Object.fromEntries(mk.shopSavePairs({ clear_chat_turn_api_token: '1' }, 'turn'));
  ok(pairs.chat_turn_api_token === '', 'clear tick removes saved secret');
  pairs = Object.fromEntries(mk.shopSavePairs({ chat_turn_api_token: 'new-secret', clear_chat_turn_api_token: '1' }, 'turn'));
  ok(pairs.chat_turn_api_token === 'new-secret', 'typed secret wins over clear tick');

  /* ---- chat push payload: secrets only when typed/cleared ---- */
  let payload = mk.chatPushPayload({ chat_turn_enabled: '1', chat_turn_key_id: 'abc12345', chat_turn_api_token: '' }, 'turn');
  ok(payload.turnEnabled === true && payload.turnKeyId === 'abc12345' && !('turnApiToken' in payload),
    'push: blank TURN secret omitted so chat keeps its saved one');
  payload = mk.chatPushPayload({ clear_chat_telegram_bot_token: '1', chat_telegram_chat_id: '42' }, 'telegram');
  ok(payload.telegramBotToken === '' && payload.telegramChatId === '42', 'push: clear sends empty to chat');
  payload = mk.chatPushPayload({ email_user: 'a@gmail.com', email_pass: 'app-password', chat_alert_email: 'Owner@Example.com' }, 'email');
  ok(payload.alertEmail === 'owner@example.com' && !JSON.stringify(payload).includes('app-password'),
    'push: alert email goes to chat, App Password never does');
  payload = mk.chatPushPayload({ messenger_access_token: 'tok123', instagram_username: '@goince.shop' }, 'social');
  ok(payload.messengerAccessToken === 'tok123' && payload.instagramUsername === 'goince.shop', 'push: social keys');

  /* ---- DB wins over .env ---- */
  const emailCfg = mk.resolveEmailConfig(
    { email_user: 'db@gmail.com', email_pass: 'db-pass' },
    { EMAIL_USER: 'env@gmail.com', EMAIL_PASS: 'env-pass' });
  ok(emailCfg.user === 'db@gmail.com' && emailCfg.passSource === 'settings', 'email: saved DB wins over .env');
  ok(mk.resolveEmailConfig({}, { EMAIL_USER: 'env@gmail.com', EMAIL_PASS: 'env-pass' }).configured,
    'email: .env fallback still works');
  const vapid = mk.resolveVapidConfig(
    { vapid_public_key: 'dbpub', vapid_private_key: 'dbpriv' },
    { VAPID_PUBLIC_KEY: 'envpub', VAPID_PRIVATE_KEY: 'envpriv' });
  ok(vapid.publicKey === 'dbpub' && vapid.source === 'settings', 'VAPID: saved DB pair wins over .env');
  ok(!mk.resolveVapidConfig({ vapid_public_key: 'onlypub' },
    { VAPID_PUBLIC_KEY: 'envpub', VAPID_PRIVATE_KEY: 'envpriv' }).privateKey,
    'VAPID: half DB pair never mixes with .env private key');

  /* ---- mailer uses DB settings (mocked SMTP) ---- */
  const email = require('../config/email');
  const sentMail = []; let transportOpts = null;
  email._setTransportFactory((opts) => {
    transportOpts = opts;
    return { sendMail: async (m) => { sentMail.push(m); return { ok: true }; } };
  });
  email.setEmailDbSettings({ email_user: 'db@gmail.com', email_pass: 'db-pass', email_smtp_host: '', email_smtp_port: '' });
  ok(email.isEmailConfigured(), 'mailer: configured from DB settings');
  const testRes = await email.sendTestEmail('owner@example.com');
  ok(testRes.success && transportOpts.service === 'gmail'
    && transportOpts.auth.user === 'db@gmail.com' && sentMail[0].to === 'owner@example.com',
    'mailer: test email uses saved Gmail login');
  email.setEmailDbSettings({ email_user: 'u@example.com', email_pass: 'p', email_smtp_host: 'mail.example.com', email_smtp_port: '587' });
  await email.sendTestEmail('owner@example.com');
  ok(transportOpts.host === 'mail.example.com' && transportOpts.port === 587 && transportOpts.secure === false,
    'mailer: custom SMTP host/port used when saved');
  email.setEmailDbSettings({});

  /* ---- mocked key tests ---- */
  const tgOk = await mk.testTelegram('123456789:AAEabcdefghijklmnopqrstuvwxyz0123', '42', async (url) => ({
    ok: true, json: async () => ({ ok: true, result: {} }),
  }));
  ok(tgOk.ok && tgOk.reason.includes('test message was sent'), 'telegram test: mocked success');
  const tgBad = await mk.testTelegram('123456789:AAEabcdefghijklmnopqrstuvwxyz0123', '42', async () => ({
    ok: false, status: 401, json: async () => ({ ok: false }),
  }));
  ok(!tgBad.ok && !tgBad.reason.includes('AAE'), 'telegram test: failure reason carries no token');
  const waOk = await mk.testWhatsApp('1234567890', 'token123', async (url, opts) => {
    assert(url.includes('graph.facebook.com') && opts.headers.Authorization === 'Bearer token123');
    return { ok: true, json: async () => ({}) };
  });
  ok(waOk.ok, 'whatsapp test: mocked Meta success');
  const metaBad = await mk.testMetaToken('expired', 'Messenger Access Token', async () => ({ ok: false, status: 400 }));
  ok(!metaBad.ok && metaBad.reason.includes('expired'), 'meta token test: honest failure');

  /* ---- chat service: shop-config push + status + test ---- */
  const settings = new Map(); const sessions = new Map();
  const db = {
    query: async (sql, params) => {
      const s = String(sql).replace(/\s+/g, ' ').trim(); const p = params || [];
      if (s.includes('INFORMATION_SCHEMA')) return [[]];
      if (/^(CREATE|ALTER) TABLE/i.test(s)) return [{ affectedRows: 0 }];
      if (s.startsWith('SELECT data, expires_at FROM chat_sessions')) {
        const row = sessions.get(p[0]);
        return [row ? [{ data: row.data, expires_at: row.expires_at }] : []];
      }
      if (s.startsWith('INSERT INTO chat_sessions')) {
        sessions.set(p[0], { data: p[1], expires_at: new Date(p[2] * 1000) });
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('DELETE FROM chat_sessions')) { sessions.delete(p[0]); return [{ affectedRows: 1 }]; }
      if (s.startsWith('SELECT setting_key, setting_value FROM chat_settings')) {
        return [[...settings.entries()].map(([setting_key, setting_value]) => ({ setting_key, setting_value }))];
      }
      if (s.startsWith('INSERT INTO chat_settings')) { settings.set(p[0], p[1]); return [{ affectedRows: 1 }]; }
      if (/^INSERT/i.test(s)) return [{ insertId: 1, affectedRows: 1 }];
      if (/^(UPDATE|DELETE)/i.test(s)) return [{ affectedRows: 1 }];
      if (/SUM\(|COUNT\(/i.test(s)) return [[{ c: 0 }]];
      return [[]];
    },
  };
  db.execute = db.query;
  const tgCalls = [];
  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'all-keys-test-secret',
    shopDb: { query: async () => { throw new Error('no shop db'); } },
    sessionSecret: 'all-keys-session',
    allowedOrigins: ['https://goince.com'],
    shopApiUrl: 'https://shop.example',
    shopFetch: async (url, opts) => {
      tgCalls.push(url);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    turnFetch: async () => ({
      ok: true, status: 201,
      json: async () => ({
        iceServers: [
          { urls: ['stun:stun.cloudflare.com:3478'] },
          { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' },
        ],
      }),
    }),
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, pathname, body, secret) => {
    const res = await fetch(base + pathname, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(secret === null ? {} : { 'X-Chat-Service-Secret': secret || 'all-keys-test-secret' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, text, json };
  };
  try {
    let r = await call('GET', '/api/admin/messaging-keys-status', undefined, null);
    ok(r.status === 401, 'chat status: secret required');
    r = await call('POST', '/api/admin/shop-config', {
      turnEnabled: true, turnKeyId: 'abc12345', turnApiToken: 'turn-secret-value',
      telegramBotToken: '123456789:AAEabcdefghijklmnopqrstuvwxyz0123', telegramChatId: '42',
      alertEmail: 'owner@example.com', messengerPageId: '1234567890',
      messengerAccessToken: 'messenger-secret', instagramUsername: 'goince.shop',
      instagramAccessToken: 'instagram-secret', widgetApiSecret: 'widget-secret',
    });
    ok(r.status === 200 && r.json.keys.turnTokenSet === true && r.json.keys.telegramTokenSet === true
      && r.json.keys.alertEmail === 'owner@example.com',
      'chat shop-config: all keys saved in chat DB');
    ok(!r.text.includes('turn-secret-value') && !r.text.includes('messenger-secret')
      && !r.text.includes('instagram-secret') && !r.text.includes('widget-secret'),
      'chat shop-config response never returns secret values');
    ok(JSON.parse(settings.get('turnApiToken')) === 'turn-secret-value'
      && JSON.parse(settings.get('telegramBotToken')).startsWith('123456789:')
      && JSON.parse(settings.get('messengerAccessToken')) === 'messenger-secret',
      'chat DB holds the pushed keys (chat uses these)');
    ok(!!JSON.parse(settings.get('telegramWebhookSecret') || '""'),
      'chat auto-creates Telegram webhook secret when token saved');
    r = await call('GET', '/api/admin/messaging-keys-status');
    ok(r.json.keys.turnKeyId === 'abc12345' && r.json.keys.telegramChatId === '42'
      && !r.text.includes('turn-secret-value'),
      'chat status: ids + saved flags, no secret values');
    // Blank-secret save from shop (field omitted) keeps chat secret.
    r = await call('POST', '/api/admin/shop-config', { turnEnabled: true, turnKeyId: 'abc12345' });
    ok(JSON.parse(settings.get('turnApiToken')) === 'turn-secret-value',
      'chat: omitted secret keeps saved value');
    // Clear removes it.
    r = await call('POST', '/api/admin/shop-config', { turnApiToken: '' });
    ok(JSON.parse(settings.get('turnApiToken')) === '' && r.json.keys.turnTokenSet === false,
      'chat: empty secret clears saved value');
    await call('POST', '/api/admin/shop-config', { turnApiToken: 'turn-secret-value' });
    r = await call('POST', '/api/admin/messaging-keys/test', { kind: 'turn' });
    ok(r.json.ok === true && !r.text.includes('turn-secret-value'),
      'chat TURN test: mocked Cloudflare success, no secret in reply');
    r = await call('POST', '/api/admin/messaging-keys/test', { kind: 'telegram' });
    ok(r.json.ok === true && tgCalls.some((u) => u.includes('api.telegram.org')),
      'chat Telegram test: sends via saved bot token (mocked)');
  } finally {
    server.close();
  }

  /* ---- view: cards, pills, clear, test, where-to-get ---- */
  const baseLocals = {
    siteName: 'Goince', siteSettings: {}, theme: 'dark', csrfToken: 't', adminEmail: 'a@b.c', adminRole: 'Owner',
    adminPermissions: null,
    adminNotifications: { pendingOrders: 0, phoneQueue: 0, unreadMessages: 0, pendingReviews: 0, openOrders: 0, unreadChats: 0, pendingReturns: 0, total: 0 },
    adminCurrentPath: '/admin/settings', searchQuery: '', activeTab: 'messages', shopPhone: '+8801814697896',
    deliveryChargeInside: 60, deliveryChargeOutside: 120, heroTitle: '', heroSubtitle: '', announcementText: '',
    shopAddress: '', facebookUrl: '', heroProductId: '', footerAbout: '', shopEmail: '', footerHours: '',
    youtubeUrl: '', instagramUrl: '', paymentMode: 'manual', gatewayProvider: 'none', gatewayEnabled: '0',
    gatewayStoreId: '', gatewayMode: 'sandbox', gatewayPasswordSet: false, courierProvider: 'none',
    courierEnabled: '0', courierMode: 'sandbox', courierSteadfastKeySet: false, courierPathaoSecretSet: false,
    courierPathaoPasswordSet: false, pathaoClientId: '', pathaoUsername: '', pathaoStoreId: '',
    whatsappPhoneNumberId: '123', whatsappTokenSet: true, whatsappTemplateName: 'invoice_pdf',
    logoUrl: '/logo.png', faviconUrl: '/favicon.png', ogImageUrl: '/og.png', retention: {}, products: [],
    message: null, pwMessage: null, controlSource: 'shop',
    sms: { provider: 'generic', enabled: '1', apiKeySet: true, senderId: '', endpoint: 'https://api.example.com/send', orderStatusEnabled: '0' },
    chatConnection: { url: 'https://expert.goince.com', secretSet: true, status: 'connected', reason: '', statusAt: '', flash: '' },
    chatLogin: { email: 'chat@goince.com', configured: true, flash: null },
    messagingKeys: {
      chatReachable: true, flash: null, warn: null,
      turn: { enabled: true, keyId: 'abc12345', tokenSet: true },
      telegram: { tokenSet: true, chatId: '42' },
      email: { user: 'a@gmail.com', passSet: true, passFromEnv: false, smtpHost: '', smtpPort: '', alertEmail: 'o@example.com', configured: true },
      push: { enabled: true, publicKey: 'B'.repeat(80), privateSet: true, configured: true },
      social: { messengerPageId: '123', messengerTokenSet: true, instagramUsername: 'goince.shop', instagramTokenSet: false, lineId: '' },
      widget: { secretSet: true },
    },
  };
  const html = await renderFile(path.join(root, 'views/admin/settings.ejs'), baseLocals);
  const a = html.indexOf('data-settings-panel="messages"');
  const panel = html.slice(a, html.indexOf('data-settings-panel="system"', a));
  for (const card of ['turn', 'telegram', 'email', 'push', 'social', 'widget']) {
    ok(panel.includes('id="msg-card-' + card + '"')
      && panel.includes('name="messages_card" value="' + card + '"'),
      'view: own card + Save button: ' + card);
  }
  for (const field of ['chat_turn_key_id', 'chat_turn_api_token', 'chat_telegram_bot_token', 'chat_telegram_chat_id',
    'email_user', 'email_pass', 'chat_alert_email', 'email_smtp_host', 'vapid_public_key', 'vapid_private_key',
    'messenger_page_id', 'messenger_access_token', 'instagram_username', 'instagram_access_token', 'chat_widget_api_secret']) {
    ok(panel.includes('name="' + field + '"'), 'view: field present: ' + field);
  }
  ok((panel.match(/Saved — leave blank to keep/g) || []).length >= 8, 'view: secret placeholders blank-keeps');
  ok((panel.match(/data-show-pass=/g) || []).length >= 10, 'view: Show/Hide on secret fields');
  for (const clear of ['clear_chat_turn_api_token', 'clear_chat_telegram_bot_token', 'clear_email_pass',
    'clear_vapid_private_key', 'clear_messenger_access_token', 'clear_chat_widget_api_secret',
    'clear_sms_api_key', 'clear_whatsapp_access_token']) {
    ok(panel.includes('name="' + clear + '"'), 'view: remove option: ' + clear);
  }
  ok(panel.includes('Where to get it') && panel.includes('@BotFather') && panel.includes('App Passwords')
    && panel.includes('Generate New Push Keys'), 'view: one-line where-to-get help');
  ok(panel.includes('does not connect Messenger/Instagram messages yet'),
    'view: honest Messenger/Instagram limit');
  ok(panel.includes('form="messages-test-turn-form"') && panel.includes('form="messages-test-email-form"')
    && html.includes('action="/admin/settings/messages-test/turn"')
    && html.includes('action="/admin/settings/vapid-generate"'), 'view: test + generate forms');
  ok(!panel.includes('turn-secret-value') && !/name="email_pass"[^>]*value=/.test(panel)
    && !/name="vapid_private_key"[^>]*value=/.test(panel),
    'view: secret values never rendered');
  const customers = html.slice(html.indexOf('data-settings-panel="customers"'), html.indexOf('data-settings-panel="delivery"'));
  ok(!customers.includes('name="vapid_private_key"') && customers.includes('Messages'),
    'view: VAPID removed from Customers, pointer to Messages');

  /* ---- routes wiring (source checks) ---- */
  const admin = read('routes/admin.js');
  ok(admin.includes('messagingKeys.chatPushPayload(req.body, messagesCard)'),
    'routes: save pushes keys to chat via shop-config');
  ok(admin.includes("'/settings/messages-test/:kind'") && admin.includes("'/settings/vapid-generate'"),
    'routes: test + generate endpoints exist');
  ok(admin.includes('keywarn=chatpush'), 'routes: failed chat push is surfaced, not hidden');
  ok(!read('server.js').includes("'vapid_private_key', 'live_chat_enabled'"),
    'server: VAPID private key no longer in site settings locals');

  console.log('\nall-keys: ' + n + '/' + n + ' pass');
})().catch((e) => { console.error(e); process.exit(1); });
