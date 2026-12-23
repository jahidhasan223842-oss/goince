// Live Chat full OFF + WhatsApp button on/off in ONE essential
// console Settings card (fix/chat-onoff-whatsapp-card):
//  - card first in essential area: Live Chat on/off, WhatsApp
//    on/off + number, schedule switch + opening hours; the old
//    duplicate toggles (widget behaviour / channels) are gone
//  - OFF is end-to-end server-side: presence never online
//    (scheduler ignored), config callsEnabled false, new chat /
//    message / human-support / call start refused 403
//  - widget hides on config/presence/poll off-state, re-shows
//  - console save syncs to the shop (settings-webhook, secret);
//    shop footer WhatsApp float respects toggle + number and
//    the widget script follows live_chat_enabled
//  - shop admin Messages tick pushes back to the console switch
//
// Run:  node scripts/test-chat-onoff-whatsapp.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0; let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  PASS  ' + name); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const count = (s, sub) => s.split(sub).length - 1;

// ---------- static: one clear essential card ----------
const settings = read('chat-service/views/settings.ejs');
check('card: Live Chat & WhatsApp is the FIRST essential card',
  settings.indexOf('data-settings-nav="live-chat-whatsapp"')
    < settings.indexOf('data-settings-nav="general"')
  && settings.includes('href="/admin/settings#live-chat-whatsapp" data-essential="1"')
  && settings.includes('data-panels="onoff,hours"'));
check('card: one control each (live chat / whatsapp / number / schedule)',
  count(settings, 'name="property_active"') === 1
  && count(settings, 'name="whatsapp_button_enabled"') === 1
  && count(settings, 'name="whatsapp_number"') === 1
  && count(settings, 'name="scheduler_enabled"') === 1
  && count(settings, 'name="onoff_present"') === 1);
check('card: opening hours live with the card, not General',
  settings.includes('data-panels="messages,inactivity,retention,email,delivery"')
  && settings.includes("'settings-hours': 'live-chat-whatsapp'"));
check('card: channels no longer duplicates the WhatsApp number',
  settings.includes('WhatsApp button on/off + number: <a href="/admin/settings#live-chat-whatsapp">'));
const widget = read('public/js/live-chat.js');
check('widget: hides/shows from config + presence + poll off-state',
  widget.includes('function applyLiveChatOnOff(active)')
  && count(widget, 'applyLiveChatOnOff(') >= 4
  && widget.includes('data.propertyActive'));
const footer = read('views/partials/footer.ejs');
check('shop footer: WhatsApp float respects toggle + synced number',
  footer.includes("siteSettings.whatsapp_float_enabled === '0'")
  && footer.includes('siteSettings.whatsapp_number')
  && footer.includes('waEnabled && waNum.length >= 10'));
check('shop footer: widget script still follows live_chat_enabled',
  footer.includes("siteSettings.live_chat_enabled !== '0'"));

// ---------- config sanitize ----------
const chatConfig = require(path.join(root, 'chat-service/lib/chat-config.js'));
check('config: whatsapp defaults on, number normalized, junk blanked',
  chatConfig.DEFAULT_CONFIG.whatsappButtonEnabled === true
  && chatConfig.cleanWhatsAppNumber('01814697896') === '8801814697896'
  && chatConfig.cleanWhatsAppNumber('+880 1814-697896') === '8801814697896'
  && chatConfig.cleanWhatsAppNumber('123') === ''
  && chatConfig.sanitizeConfig({ whatsappButtonEnabled: false }).whatsappButtonEnabled === false);

// ---------- shop settings-webhook handler ----------
async function shopWebhook() {
  const { createChatShopApi } = require(path.join(root, 'lib/chat-shop-api.js'));
  const writes = [];
  const db = { query: async (sql, params) => { writes.push(params); return [{ affectedRows: 1 }]; } };
  const api = createChatShopApi(db, { secret: 'shop-secret' });
  const run = async (headers, body) => {
    let status = 200; let json = null;
    await api.settingsWebhookHandler(
      { ip: '1.2.3.4', headers, body },
      { status(c) { status = c; return this; }, json(j) { json = j; return this; } });
    return { status, json };
  };
  let r = await run({ 'x-chat-service-secret': 'wrong' },
    { liveChatEnabled: false, whatsappButtonEnabled: false, whatsappNumber: '01814697896' });
  check('shop webhook: wrong secret writes nothing (401)',
    r.status === 401 && writes.length === 0);
  r = await run({ 'x-chat-service-secret': 'shop-secret' },
    { controlSource: 'chat', liveChatEnabled: false, whatsappButtonEnabled: false, whatsappNumber: '01814697896', evil: 'x' });
  const saved = Object.fromEntries(writes.map(([k, v]) => [k, v]));
  check('shop webhook: only the three keys saved, number normalized',
    r.status === 200 && saved.live_chat_enabled === '0'
    && saved.whatsapp_float_enabled === '0'
    && saved.whatsapp_number === '8801814697896'
    && saved.control_source === 'chat' && writes.length === 4, JSON.stringify(saved));
}

// ---------- live chat service: OFF end-to-end ----------
async function live() {
  const { createApp } = require(path.join(root, 'chat-service', 'server.js'));
  const settingsMap = new Map();
  const sessions = new Map();
  const conv = {
    id: 7, chat_identifier: 'a'.repeat(32), visitor_key: 'a'.repeat(32),
    customer_name: 'Guest', status: 'open', blocked: 0,
    human_requested: 0, agent_joined_at: null, unread_admin: 0,
  };
  const agents = [{
    id: 1, email: 'owner@example.com', password: bcrypt.hashSync('owner-pass', 4),
    name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin',
    avatar_name: null, two_factor_enabled: 0, two_factor_secret: null,
  }];
  const db = {
    query: async (sql, params) => {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      const p = params || [];
      if (s.includes('INFORMATION_SCHEMA')) return [[]];
      if (/^(ALTER|CREATE) TABLE/.test(s)) return [{ affectedRows: 0 }];
      if (s.startsWith('SELECT data, expires_at FROM chat_sessions')) {
        const row = sessions.get(p[0]);
        return [row ? [{ data: row.data, expires_at: row.expires_at }] : []];
      }
      if (s.startsWith('INSERT INTO chat_sessions')) {
        sessions.set(p[0], { data: p[1], expires_at: new Date(p[2] * 1000) });
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('DELETE FROM chat_sessions')) { sessions.delete(p[0]); return [{ affectedRows: 1 }]; }
      if (s.includes('FROM chat_settings')) {
        return [[...settingsMap.entries()].map(([setting_key, setting_value]) => ({ setting_key, setting_value }))];
      }
      if (s.startsWith('INSERT INTO chat_settings')) { settingsMap.set(p[0], p[1]); return [{ affectedRows: 1 }]; }
      if (s.includes('FROM chat_admin_users')) return [agents.map((a) => ({ ...a }))];
      if (s.includes('FROM chat_conversations WHERE chat_identifier')) return [[{ ...conv }]];
      return [[]];
    },
  };
  db.execute = db.query;
  const shopCalls = [];
  const app = createApp(db, {
    sessionSecret: 'onoff-test', serviceSecret: 'onoff-secret',
    shopDb: null, disableRetentionTimer: true, disableScheduledTimer: true,
    shopApiUrl: 'https://shop.example',
    shopFetch: async (url, opts) => {
      shopCalls.push({ url, body: JSON.parse(opts.body), secret: opts.headers['X-Chat-Service-Secret'] });
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  const srv = await new Promise((resolve) => {
    const x = app.listen(0, '127.0.0.1', () => resolve(x));
  });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const jar = {};
  async function req(method, pathname, fields, json) {
    const headers = {};
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    if (cookie) headers.Cookie = cookie;
    let body;
    if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    else if (fields) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(fields).toString();
    }
    const res = await fetch(base + pathname, { method, headers, body, redirect: 'manual' });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const pair = c.split(';')[0]; const i = pair.indexOf('=');
      if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch (e) { /* html */ }
    return { status: res.status, headers: res.headers, text, data };
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let r = await req('GET', '/admin/login');
    const csrf = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    r = await req('POST', '/admin/login', { email: 'owner@example.com', password: 'owner-pass', _csrf: csrf || '' });
    check('live: owner login works', r.status === 302, 'status ' + r.status);
    r = await req('GET', '/admin/settings');
    check('live: settings renders the on/off card checked by default',
      r.status === 200 && r.text.includes('Live Chat &amp; WhatsApp on/off')
      && /name="property_active"[^>]*checked/.test(r.text)
      && /name="whatsapp_button_enabled"[^>]*checked/.test(r.text),
      'status ' + r.status);
    const csrf2 = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    // Turn Live Chat OFF + WhatsApp OFF with a number, schedule ON.
    r = await req('POST', '/admin/settings', {
      _csrf: csrf2 || '', main_settings_present: '1',
      greeting: 'Hello', away_message: 'Away', expected_reply: 'soon',
      quick_chips: '', widget_language: 'en',
      onoff_present: '1', control_source: 'chat', whatsapp_number: '01814697896',
      scheduler_enabled: '1',
      // property_active + whatsapp_button_enabled unticked = off
    });
    check('live: card save redirects saved',
      r.status === 302 && String(r.headers.get('location') || '').includes('saved=1'),
      r.status + ' ' + r.headers.get('location'));
    await sleep(50);
    const sync = shopCalls.find((c) => c.url.endsWith('/api/chat/settings-webhook'));
    check('live: console save syncs off/off/number to the shop with secret',
      !!sync && sync.secret === 'onoff-secret'
      && sync.body.liveChatEnabled === false
      && sync.body.whatsappButtonEnabled === false
      && sync.body.whatsappNumber === '8801814697896',
      JSON.stringify(shopCalls).slice(0, 300));

    r = await req('GET', '/api/config');
    const cfg = r.data && r.data.config;
    check('off: config hides widget, calls off, whatsapp off, never online',
      !!cfg && cfg.propertyActive === false && cfg.callsEnabled === false
      && cfg.online === false && cfg.whatsapp.enabled === false
      && cfg.whatsapp.number === '8801814697896',
      JSON.stringify(cfg && { p: cfg.propertyActive, c: cfg.callsEnabled, o: cfg.online, w: cfg.whatsapp }));
    r = await req('GET', '/api/presence');
    check('off: presence offline + propertyActive false (scheduler ignored)',
      r.data && r.data.online === false && r.data.propertyActive === false
      && r.data.withinHours === false, JSON.stringify(r.data));
    r = await req('POST', '/api/conversations', null, { identifier: 'b'.repeat(32) });
    check('off: new chat refused 403 liveChatOff',
      r.status === 403 && r.data && r.data.liveChatOff === true, r.status + ' ' + r.text.slice(0, 120));
    r = await req('POST', '/api/conversations/' + 'a'.repeat(32) + '/messages', null, { message: 'hi' });
    check('off: customer message refused 403',
      r.status === 403 && r.data && r.data.liveChatOff === true, r.status + '');
    r = await req('POST', '/api/conversations/' + 'a'.repeat(32) + '/human-support', null, {});
    check('off: human-support (console ring) refused 403', r.status === 403, r.status + '');
    r = await req('POST', '/api/conversations/' + 'a'.repeat(32) + '/call/start', null, { kind: 'voice' });
    check('off: call start refused 403 even though Calls switch is on',
      r.status === 403 && /turned off/.test((r.data && r.data.error) || ''),
      r.status + ' ' + r.text.slice(0, 120));
    r = await req('GET', '/api/conversations/' + 'a'.repeat(32) + '/messages');
    check('off: message poll carries propertyActive false (mid-visit hide)',
      r.data && r.data.propertyActive === false, JSON.stringify(r.data).slice(0, 160));

    // Shop admin tick pushes back ON through shop-config.
    r = await fetch(base + '/api/admin/shop-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chat-Service-Secret': 'onoff-secret' },
      body: JSON.stringify({ liveChatEnabled: true }),
    }).then(async (res) => ({ status: res.status, text: await res.text() }));
    check('sync: shop-config liveChatEnabled accepted', r.status === 200, r.status + ' ' + r.text.slice(0, 120));
    r = await req('GET', '/api/config');
    check('on again: config propertyActive true, calls back on',
      r.data.config.propertyActive === true && r.data.config.callsEnabled === true);
    r = await req('POST', '/api/conversations/' + 'a'.repeat(32) + '/messages', null, { message: '' });
    check('on again: message endpoint no longer refuses as off (400 empty, not 403)',
      r.status === 400, r.status + '');
  } finally {
    srv.close();
  }
}

(async () => {
  await shopWebhook();
  await live();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
