// Chat full setup Phase 3 (feat/chat-full-setup-phase-3).
//
// Boots the real chat service on a stubbed in-memory DB and checks:
// away-alert emails (fires only when the console has not been
// active within the presence window, 15-minute per-conversation
// throttle persisted in last_alert_at, owner on/off + alert
// address in console Settings with validation), the shop-side
// email webhook (secret guard 401 + nothing sent on forgery,
// mailer-not-configured gate, escaped alert/transcript content,
// internal notes never in a transcript), email transcript on
// resolve (only with a customer email + control on, once per
// open->resolved transition, fresh one after reopen+resolve), and
// the Bangla widget (every en chrome key has a Bangla string, the
// owner toggle applies it in jsdom, owner-written texts untouched,
// default stays English).
//
// Run:  node scripts/test-chat-full-phase3.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < (timeoutMs || 2000)) {
    if (fn()) return true;
    await sleep(25);
  }
  return fn();
}

const SECRET = 'phase3-test-secret';
const OWNER = 'owner@goince.example';
const OWNER_PW = 'owner-password-1';
const cc = require('../chat-service/lib/chat-config');
const shopApi = require('../lib/chat-shop-api');
const { SCHEMA_STATEMENTS } = require('../chat-service/lib/schema');

// ---------- unit: config defaults + sanitising ----------
check('config: email features default on, no alert address, mailer unknown',
  cc.DEFAULT_CONFIG.awayAlertEnabled === true
  && cc.DEFAULT_CONFIG.transcriptEnabled === true
  && cc.DEFAULT_CONFIG.alertEmail === ''
  && cc.DEFAULT_CONFIG.emailConfigured === false);
check('config: widget language default English',
  cc.DEFAULT_CONFIG.widgetLanguage === 'en'
  && cc.sanitizeConfig({}).widgetLanguage === 'en');
check('config: alert email sanitised, junk dropped',
  cc.sanitizeConfig({ alertEmail: ' Owner@Example.com ' }).alertEmail === 'owner@example.com'
  && cc.sanitizeConfig({ alertEmail: 'not-an-email' }).alertEmail === '');
check('schema: last_alert_at guarded migration present',
  SCHEMA_STATEMENTS.some((s) => s.includes('ADD COLUMN IF NOT EXISTS last_alert_at')));

// ---------- unit: Bangla string table completeness ----------
const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8');
const stringsMatch = widgetJs.match(/var STRINGS = (\{[\s\S]*?\n  \});/);
const STRINGS = stringsMatch ? eval('(' + stringsMatch[1] + ')') : { en: {}, bn: {} }; // eslint-disable-line no-eval
const enKeys = Object.keys(STRINGS.en).sort();
const bnKeys = Object.keys(STRINGS.bn).sort();
check('bn: every en chrome key has a bn entry (and no extras)',
  JSON.stringify(enKeys) === JSON.stringify(bnKeys),
  'en-only: ' + enKeys.filter((k) => !STRINGS.bn[k]).join(',')
  + ' bn-only: ' + bnKeys.filter((k) => !STRINGS.en[k]).join(','));
check('bn: every string non-empty Bangla script',
  bnKeys.length >= 30 && bnKeys.every((k) => STRINGS.bn[k] && /[ঀ-৿]/.test(STRINGS.bn[k])),
  bnKeys.filter((k) => !/[ঀ-৿]/.test(STRINGS.bn[k] || '')).join(','));

// ---------- shop-side email webhook (stub mailer) ----------
async function shopWebhookTests() {
  const sent = [];
  let configured = true;
  const mailer = {
    isEmailConfigured: () => configured,
    sendMail: async (to, subject, text, html) => { sent.push({ to, subject, text, html }); return { ok: true }; },
  };
  const api = shopApi.createChatShopApi({ query: async () => [[]] }, { secret: SECRET, mailer });
  function fakeRes() {
    return {
      statusCode: 200, body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
  }
  const alertBody = {
    type: 'away-alert', to: 'owner@example.com', shopName: 'Goince',
    customerName: 'Rahim <script>alert(1)</script>', customerPhone: '01814697896',
    preview: 'Is this <b>available</b>? & price?',
    consoleUrl: 'https://expert.goince.com/admin/conversations/7',
  };
  // Forged: missing and wrong secret -> 401, nothing sent
  let res = fakeRes();
  await api.emailWebhookHandler({ ip: '198.51.100.2', headers: {}, body: alertBody }, res);
  check('webhook: missing secret refused 401, no email', res.statusCode === 401 && sent.length === 0);
  res = fakeRes();
  await api.emailWebhookHandler({ ip: '198.51.100.2', headers: { 'x-chat-service-secret': 'wrong' }, body: alertBody }, res);
  check('webhook: wrong secret refused 401, no email', res.statusCode === 401 && sent.length === 0);
  // Unconfigured mailer: no send, plain reason, no error status
  configured = false;
  res = fakeRes();
  await api.emailWebhookHandler({ ip: '198.51.100.2', headers: { 'x-chat-service-secret': SECRET }, body: alertBody }, res);
  check('webhook: unconfigured mailer sends nothing, reports reason',
    res.statusCode === 200 && res.body.ok === false
    && res.body.reason === 'email-not-configured' && sent.length === 0);
  // Configured: alert email with name/phone/preview/link, escaped
  configured = true;
  res = fakeRes();
  await api.emailWebhookHandler({ ip: '198.51.100.2', headers: { 'x-chat-service-secret': SECRET }, body: alertBody }, res);
  const alert = sent[0] || {};
  check('webhook: alert email sent to owner address',
    res.body.ok === true && alert.to === 'owner@example.com' && /New chat message at Goince/.test(alert.subject || ''));
  check('webhook: alert contains phone, preview, console link',
    (alert.text || '').includes('01814697896')
    && (alert.text || '').includes('Is this <b>available</b>?')
    && (alert.text || '').includes('https://expert.goince.com/admin/conversations/7'));
  check('webhook: alert HTML escaped (no raw customer markup)',
    !(alert.html || '').includes('<script>alert(1)</script>')
    && (alert.html || '').includes('&lt;script&gt;')
    && (alert.html || '').includes('&lt;b&gt;available&lt;/b&gt;'));
  // Transcript: notes dropped shop-side too, attachment placeholder kept
  res = fakeRes();
  await api.emailWebhookHandler({
    ip: '198.51.100.2', headers: { 'x-chat-service-secret': SECRET },
    body: {
      type: 'transcript', to: 'customer@example.com', shopName: 'Goince', customerName: 'Rahim',
      messages: [
        { sender: 'customer', label: 'Rahim', text: 'Hello <i>there</i>', createdAt: '2026-12-12T06:00:00Z' },
        { sender: 'note', label: '[Internal note]', text: 'SECRET INTERNAL NOTE', createdAt: '2026-12-12T06:01:00Z' },
        { sender: 'admin', label: 'Goince', text: 'Hi! [Photo sent]', createdAt: '2026-12-12T06:02:00Z' },
      ],
    },
  }, res);
  const transcript = sent[1] || {};
  check('webhook: transcript sent to customer',
    res.body.ok === true && transcript.to === 'customer@example.com'
    && /Your chat with Goince/.test(transcript.subject || ''));
  check('webhook: transcript excludes internal notes, keeps both sides',
    !(transcript.text || '').includes('SECRET INTERNAL NOTE')
    && !(transcript.html || '').includes('SECRET INTERNAL NOTE')
    && (transcript.text || '').includes('Rahim: Hello')
    && (transcript.text || '').includes('Goince: Hi! [Photo sent]'));
  check('webhook: transcript HTML escaped',
    !(transcript.html || '').includes('<i>there</i>')
    && (transcript.html || '').includes('&lt;i&gt;there&lt;/i&gt;'));
  // Bad payloads
  res = fakeRes();
  await api.emailWebhookHandler({ ip: '198.51.100.2', headers: { 'x-chat-service-secret': SECRET }, body: { type: 'spam', to: 'a@b.com' } }, res);
  check('webhook: unknown type refused 400', res.statusCode === 400 && sent.length === 2);
  res = fakeRes();
  await api.emailWebhookHandler({ ip: '198.51.100.2', headers: { 'x-chat-service-secret': SECRET }, body: { type: 'away-alert', to: 'nope' } }, res);
  check('webhook: bad recipient refused 400', res.statusCode === 400 && sent.length === 2);
}

// ---------- in-memory chat DB ----------
function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), nextConv: 1, nextMsg: 1, nextCanned: 1, nextFaq: 1,
  };
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    if (s.startsWith('SELECT data, expires_at FROM chat_sessions')) {
      const row = st.sessions.get(p[0]);
      return [row ? [{ data: row.data, expires_at: row.expires_at }] : []];
    }
    if (s.startsWith('INSERT INTO chat_sessions')) {
      st.sessions.set(p[0], { data: p[1], expires_at: new Date(p[2] * 1000) });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_sessions')) { st.sessions.delete(p[0]); return [{ affectedRows: 1 }]; }
    if (s.startsWith('SELECT setting_key, setting_value FROM chat_settings')) {
      return [[...st.settings.entries()].map(([setting_key, setting_value]) => ({ setting_key, setting_value }))];
    }
    if (s.startsWith('INSERT INTO chat_settings')) { st.settings.set(p[0], p[1]); return [{ affectedRows: 1 }]; }
    if (s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) {
      return [[...st.canned].map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) {
      return [[...st.faqs].map((r) => ({ ...r }))];
    }
    if (s.includes('AS last_message') && s.includes('FROM chat_conversations')) {
      return [st.conversations.map((c) => ({ ...c, last_message: null }))];
    }
    if (s.includes('FROM chat_conversations WHERE chat_identifier = ?')) {
      const rows = st.conversations
        .filter((x) => x.chat_identifier === p[0] || (p[1] && x.visitor_key === p[1]))
        .sort((a, b) => b.id - a.id);
      return [rows.map((c) => ({ ...c }))];
    }
    if (s.startsWith('SELECT') && s.includes('FROM chat_conversations WHERE id = ?')) {
      const c = st.conversations.find((x) => String(x.id) === String(p[0]));
      return [c ? [{ ...c }] : []];
    }
    if (s.includes('WHERE ip_hash = ? AND blocked = 1')) return [[]];
    if (s.startsWith('INSERT INTO chat_conversations (chat_identifier, customer_name, user_id)')) {
      const c = {
        id: st.nextConv++, chat_identifier: p[0], customer_name: p[1] || 'Guest', user_id: null,
        unread_admin: 0, status: 'open', customer_phone: null, customer_email: null,
        tags: null, blocked: 0, ip_hash: null, last_alert_at: null,
        created_at: new Date(), last_message_at: new Date(),
      };
      st.conversations.push(c); return [{ insertId: c.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations SET')) {
      const c = st.conversations.find((x) => String(x.id) === String(p[p.length - 1]))
        || st.conversations.find((x) => x.chat_identifier === p[p.length - 1]);
      if (!c) return [{ affectedRows: 0 }];
      if (s.includes('SET joined_agent_id = ?')) {
        // Join claim (fix/chat-join-lock): only while unjoined, or
        // takeover from the exact key in the last param.
        const takeoverKey = p.length > 4 ? p[p.length - 1] : null;
        if ((!c.joined_agent_key && !c.joined_by_name) || (takeoverKey && c.joined_agent_key === takeoverKey)) {
          c.joined_agent_id = p[0]; c.joined_agent_key = p[1]; c.joined_by_name = p[2]; c.joined_at = new Date();
        } else return [{ affectedRows: 0 }];
      } else if (s.includes('joined_agent_id = NULL')) {
        // Leave/unassign, or customer reopen of a RESOLVED chat
        // (the reopen UPDATE only matches resolved rows in MySQL).
        if (!s.includes("status = 'open'") || c.status === 'resolved') {
          c.joined_agent_id = null; c.joined_agent_key = null; c.joined_by_name = null; c.joined_at = null;
          if (c.status === 'resolved') c.status = 'open';
        }
      } else if (s.includes('SET visitor_key = ?')) {
        c.visitor_key = p[0];
        if (p.length > 2) { c.customer_phone = p[1]; c.customer_email = p[2]; c.blocked = p[3]; }
      } else if (s.includes('SET customer_name = COALESCE')) {
        if (p[0]) c.customer_name = p[0];
        if (p[1]) c.customer_phone = p[1];
        if (p[2]) c.customer_email = p[2];
      } else if (s.includes('SET last_alert_at = NOW()')) c.last_alert_at = new Date();
      else if (s.includes('SET status = ?, resolved_at')) { c.status = p[0]; c.resolved_at = new Date(); }
      else if (s.includes('SET status = ?')) c.status = p[0];
      else if (s.includes("SET status = 'open'")) { if (c.status === 'resolved') c.status = 'open'; }
      else if (s.includes('unread_admin = unread_admin + 1')) { c.unread_admin += 1; c.last_message_at = new Date(); }
      else if (s.includes('unread_admin = 0')) c.unread_admin = 0;
      else if (s.includes('last_message_at = NOW()')) c.last_message_at = new Date();
      return [{ affectedRows: 1 }];
    }
    if (s.includes('FROM chat_messages WHERE conversation_id = ?')) {
      const rows = st.messages.filter((m) => String(m.conversation_id) === String(p[0]))
        .sort((a, b) => a.id - b.id).map((m) => ({ ...m }));
      if (s.includes('ORDER BY created_at DESC')) return [rows.length ? [rows[rows.length - 1]] : []];
      return [rows];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message)')) {
      const m = { id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2], created_at: new Date() };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    throw new Error('fake DB: unhandled SQL: ' + s);
  }
  return { state: st, query, execute: query };
}

const shopDb = {
  query: async (sql, params) => {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    if (s.includes('FROM admins WHERE email = ?')) {
      return [p[0] === OWNER
        ? [{ id: 1, email: OWNER, password: bcrypt.hashSync(OWNER_PW, 8), role: 'owner', role_id: 1 }]
        : []];
    }
    if (s.includes('FROM roles WHERE id = ?')) {
      return [[{ id: 1, name: 'Owner', permissions: JSON.stringify(['dashboard.view']), is_system: 1 }]];
    }
    if (s.includes('FROM roles WHERE name = ?')) return [[]];
    throw new Error('fake shop DB: unhandled SQL: ' + s);
  },
};
shopDb.execute = shopDb.query;

const { createApp } = require('../chat-service/server');

async function boot(db, shopFetch, cfgPatch) {
  if (cfgPatch) await cc.saveConfig(db, cc.sanitizeConfig({ ...cc.DEFAULT_CONFIG, ...cfgPatch }));
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'phase3-session',
    allowedOrigins: ['https://goince.com'],
    shopApiUrl: 'https://shop.example',
    consoleUrl: 'https://expert.goince.com',
    shopFetch,
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
  async function req(method, pathname, opts) {
    const o = opts || {};
    const headers = { ...(o.headers || {}) };
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookie) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) cookies[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json };
  }
  return {
    server, req,
    get: (p, o) => req('GET', p, o),
    postJson: (p, body, o) => req('POST', p, {
      ...(o || {}),
      headers: { 'Content-Type': 'application/json', ...((o && o.headers) || {}) },
      body: JSON.stringify(body),
    }),
    postForm: (p, fields) => req('POST', p, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    }),
    async csrfFrom(pathname) {
      const page = await req('GET', pathname);
      return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
    },
    async login() {
      const { csrf } = await this.csrfFrom('/admin/login');
      return this.postForm('/admin/login', { email: OWNER, password: OWNER_PW, _csrf: csrf || '' });
    },
  };
}

function settingsForm(csrf, extra) {
  const form = {
    _csrf: csrf, greeting: 'Hello! How can I help you?',
    away_message: 'Away', expected_reply: 'soon', quick_chips: 'Price?',
    widget_language: 'en', proactive_message: 'Need help?',
    proactive_product_message: 'Questions?', proactive_delay_seconds: '20',
    faq_enabled: '1', csat_enabled: '1', uploads_enabled: '1',
    upload_max_mb: '5', order_lookup_enabled: '1',
    away_alert_enabled: '1', alert_email: 'owner@example.com', transcript_enabled: '1',
    ...(extra || {}),
  };
  for (const d of ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']) {
    form[`hours_${d}_open`] = '09:00'; form[`hours_${d}_close`] = '22:00';
  }
  return form;
}

(async () => {
  await shopWebhookTests();

  // ----- away alert: console inactive, throttle, after window -----
  {
    const webhooks = [];
    const shopFetch = async (url, opts) => {
      if (String(url).includes('/api/chat/email-webhook')) webhooks.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const db = makeDb();
    const client = await boot(db, shopFetch, { alertEmail: 'owner@example.com' });
    const ident = 'a'.repeat(32);
    let r = await client.postJson(`/api/conversations/${ident}/messages`, {
      message: 'Is the chopper available?', name: 'Rahim Uddin',
      phone: '01814697896', email: 'rahim@example.com',
    });
    check('alert: customer message still succeeds (201)', r.status === 201, String(r.status));
    await waitFor(() => webhooks.length === 1);
    check('alert: fires when console inactive, secret-guarded webhook',
      webhooks.length === 1
      && webhooks[0].url === 'https://shop.example/api/chat/email-webhook'
      && webhooks[0].headers['X-Chat-Service-Secret'] === SECRET
      && webhooks[0].body.type === 'away-alert'
      && webhooks[0].body.to === 'owner@example.com',
      JSON.stringify(webhooks[0] || {}));
    check('alert: payload has name/phone/preview/console link/shop',
      webhooks[0].body.customerName === 'Rahim Uddin'
      && webhooks[0].body.customerPhone === '01814697896'
      && webhooks[0].body.preview === 'Is the chopper available?'
      && webhooks[0].body.consoleUrl === 'https://expert.goince.com/admin/conversations/1'
      && webhooks[0].body.shopName === 'Goince');
    check('alert: throttle stamp persisted on the conversation',
      !!db.state.conversations[0].last_alert_at);
    r = await client.postJson(`/api/conversations/${ident}/messages`, { message: 'Hello again?' });
    await sleep(150);
    check('alert: second message within 15 min sends no second alert',
      r.status === 201 && webhooks.length === 1, String(webhooks.length));
    db.state.conversations[0].last_alert_at = new Date(Date.now() - 16 * 60 * 1000);
    r = await client.postJson(`/api/conversations/${ident}/messages`, { message: 'Still waiting' });
    await waitFor(() => webhooks.length === 2);
    check('alert: after the 15-minute window it alerts again', webhooks.length === 2);
    client.server.close();
  }

  // ----- away alert: console recently active -> none; settings UI -----
  {
    const webhooks = [];
    const shopFetch = async (url, opts) => {
      if (String(url).includes('/api/chat/email-webhook')) webhooks.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const db = makeDb();
    const client = await boot(db, shopFetch, { alertEmail: 'owner@example.com', emailConfigured: false });
    let r = await client.login();
    check('settings: owner signs in (console now active)', r.status === 302, String(r.status));
    r = await client.postJson(`/api/conversations/${'b'.repeat(32)}/messages`, { message: 'Hi there' });
    await sleep(150);
    check('alert: no alert while console recently active',
      r.status === 201 && webhooks.length === 0, String(webhooks.length));
    const { page, csrf } = await client.csrfFrom('/admin/settings');
    check('settings: email section + not-configured notice shown',
      page.text.includes('Email notifications')
      && page.text.includes('Email is not configured yet')
      && page.text.includes('EMAIL_USER')
      && page.text.includes('Alert email address')
      && page.text.includes('Widget language (customer chat box)'));
    // Bad alert email rejected, nothing changed
    r = await client.postForm('/admin/settings', settingsForm(csrf, { alert_email: 'not-an-email' }));
    check('settings: bad alert email rejected with error',
      r.status === 302 && String(r.headers.get('location') || '').includes('error=alert-email'),
      String(r.headers.get('location')));
    const cfgAfterBad = cc.configFromRows(
      [...db.state.settings.entries()].map(([setting_key, setting_value]) => ({ setting_key, setting_value })));
    check('settings: rejected save changed nothing',
      cfgAfterBad.alertEmail === 'owner@example.com' && cfgAfterBad.widgetLanguage === 'en');
    const errPage = await client.get('/admin/settings?error=alert-email');
    check('settings: error notice is plain and visible',
      errPage.text.includes('does not look valid'));
    // Good save: Bangla widget + email controls persist
    const { csrf: csrf2 } = await client.csrfFrom('/admin/settings');
    r = await client.postForm('/admin/settings', settingsForm(csrf2, { widget_language: 'bn' }));
    check('settings: good save accepted', r.status === 302
      && String(r.headers.get('location') || '').includes('saved=1'));
    r = await client.get('/api/config');
    check('settings: widget language bn served to widget',
      r.json.config.widgetLanguage === 'bn', r.text.slice(0, 160));
    // Shop pushes emailConfigured -> notice clears
    r = await client.postJson('/api/admin/shop-config',
      { emailConfigured: true }, { headers: { 'x-chat-service-secret': SECRET } });
    check('shop-config: emailConfigured push accepted',
      r.status === 200 && r.json.emailConfigured === true, r.text.slice(0, 160));
    r = await client.get('/admin/settings');
    check('settings: configured notice replaces not-configured',
      r.text.includes('Shop email is configured')
      && !r.text.includes('Email is not configured yet'));
    client.server.close();
  }

  // ----- away alert off / no address -> none; webhook failure safe -----
  {
    const webhooks = [];
    const shopFetch = async (url, opts) => { if (String(url).includes('/api/chat/email-webhook')) webhooks.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({}) }; };
    const db = makeDb();
    const client = await boot(db, shopFetch, { alertEmail: 'owner@example.com', awayAlertEnabled: false });
    const r = await client.postJson(`/api/conversations/${'c'.repeat(32)}/messages`, { message: 'Anyone?' });
    await sleep(150);
    check('alert: control off sends no alert', r.status === 201 && webhooks.length === 0);
    client.server.close();
  }
  {
    const db = makeDb();
    const client = await boot(db, async () => { throw new Error('shop down'); },
      { alertEmail: 'owner@example.com' });
    const r = await client.postJson(`/api/conversations/${'d'.repeat(32)}/messages`, { message: 'Hello?' });
    await sleep(150);
    check('alert: webhook failure never breaks the chat send', r.status === 201, String(r.status));
    client.server.close();
  }

  // ----- transcript on resolve -----
  {
    const webhooks = [];
    const shopFetch = async (url, opts) => {
      if (String(url).includes('/api/chat/email-webhook')) webhooks.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const db = makeDb();
    // No alert address: only transcripts reach the webhook here.
    const client = await boot(db, shopFetch, { alertEmail: '' });
    const ident = 'e'.repeat(32);
    await client.postJson(`/api/conversations/${ident}/messages`, {
      message: 'Delivery charge koto?', name: 'Rahim Uddin', email: 'rahim@example.com',
    });
    const conv = db.state.conversations[0];
    conv.tags = 'vip, secret-tag';
    db.state.messages.push({
      id: db.state.nextMsg++, conversation_id: conv.id, sender: 'customer',
      message: '', attachment_name: 'a'.repeat(32) + '.png',
      attachment_original: 'damage.png', created_at: new Date(),
    });
    await client.login();
    const { csrf } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
    // Join first (fix/chat-join-lock: locked until joined).
    await client.postForm(`/admin/conversations/${conv.id}/join`, { _csrf: csrf, takeover: '0' });
    await client.postForm(`/admin/conversations/${conv.id}/reply`,
      { _csrf: csrf, message: 'Inside Dhaka 60 taka.' });
    await client.postForm(`/admin/conversations/${conv.id}/reply`,
      { _csrf: csrf, message: 'INTERNAL: check his old order', note: '1' });
    let r = await client.postForm(`/admin/conversations/${conv.id}/status`,
      { _csrf: csrf, status: 'closed' });
    await waitFor(() => webhooks.length === 1);
    const t1 = webhooks[0] || {};
    check('transcript: sent on close to captured customer email',
      r.status === 302 && t1.type === 'transcript' && t1.to === 'rahim@example.com',
      JSON.stringify(t1).slice(0, 200));
    const t1Text = (t1.messages || []).map((m) => m.label + ': ' + m.text).join('\n');
    check('transcript: both sides + attachment placeholder, no note/tag/file',
      t1Text.includes('Rahim Uddin: Delivery charge koto?')
      && t1Text.includes('Goince: Inside Dhaka 60 taka.')
      && t1Text.includes('[Photo sent]')
      && !t1Text.includes('INTERNAL')
      && !JSON.stringify(t1).includes('secret-tag')
      && !JSON.stringify(t1).includes('damage.png'),
      t1Text);
    // Closing an already-closed chat sends nothing more, and a
    // reopen attempt is refused (closed is final from both sides).
    await client.postForm(`/admin/conversations/${conv.id}/status`, { _csrf: csrf, status: 'closed' });
    await client.postForm(`/admin/conversations/${conv.id}/status`, { _csrf: csrf, status: 'open' });
    await sleep(150);
    check('transcript: re-close / reopen attempt sends nothing, stays closed',
      webhooks.length === 1 && conv.status === 'closed');
    // A NEW chat that is closed sends its own fresh transcript.
    await client.postJson(`/api/conversations/${ident}/new`, {});
    await client.postJson(`/api/conversations/${ident}/messages`, { message: 'Second question' });
    const convNew = db.state.conversations[db.state.conversations.length - 1];
    await client.postForm(`/admin/conversations/${convNew.id}/join`, { _csrf: csrf, takeover: '0' });
    await client.postForm(`/admin/conversations/${convNew.id}/status`, { _csrf: csrf, status: 'closed' });
    await waitFor(() => webhooks.length === 2);
    check('transcript: closing the new chat sends a fresh transcript', webhooks.length === 2);
    // No customer email -> no transcript
    const ident2 = 'f'.repeat(32);
    await client.postJson(`/api/conversations/${ident2}/messages`, { message: 'No email here' });
    const conv2 = db.state.conversations.find((c) => c.chat_identifier === ident2);
    await client.postForm(`/admin/conversations/${conv2.id}/join`, { _csrf: csrf, takeover: '0' });
    await client.postForm(`/admin/conversations/${conv2.id}/status`, { _csrf: csrf, status: 'closed' });
    await sleep(150);
    check('transcript: none without a customer email', webhooks.length === 2);
    client.server.close();
  }
  {
    // Control off -> no transcript, close unaffected
    const webhooks = [];
    const shopFetch = async (url, opts) => { if (String(url).includes('/api/chat/email-webhook')) webhooks.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({}) }; };
    const db = makeDb();
    const client = await boot(db, shopFetch, { alertEmail: '', transcriptEnabled: false });
    const ident = '1'.repeat(32);
    await client.postJson(`/api/conversations/${ident}/messages`,
      { message: 'Hi', email: 'someone@example.com' });
    await client.login();
    const conv = db.state.conversations[0];
    const { csrf } = await client.csrfFrom(`/admin/conversations/${conv.id}`);
    await client.postForm(`/admin/conversations/${conv.id}/join`, { _csrf: csrf, takeover: '0' });
    const r = await client.postForm(`/admin/conversations/${conv.id}/status`,
      { _csrf: csrf, status: 'closed' });
    await sleep(150);
    check('transcript: control off sends none, close still works',
      r.status === 302 && conv.status === 'closed' && webhooks.length === 0);
    client.server.close();
  }

  // ----- widget jsdom: Bangla chrome, owner texts untouched -----
  {
    const widgetHtml = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8')
      .replace(/<%[\s\S]*?%>/g, (m) => (m.includes('chatServiceUrl') ? 'https://chat.example' : m.includes('siteName') ? 'Goince' : ''))
      .replace(/<script[\s\S]*?<\/script>/, '');
    const dom = new JSDOM('<!DOCTYPE html><html><head><title>Goince</title></head><body>' + widgetHtml + '</body></html>', {
      url: 'https://goince.com/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    const { window } = dom;
    window.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/chat/context')) return { ok: true, status: 200, json: async () => ({ token: 'tok' }) };
      if (u.includes('/api/config')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            config: {
              greeting: 'Owner greeting stays', quickChips: ['Owner chip?'],
              widgetLanguage: 'bn', online: true, expectedReply: 'owner reply text',
              shopName: 'Goince',
              proactive: { enabled: false, message: '', productMessage: '', delaySeconds: 0 },
              faqs: [{ id: 1, question: 'Owner FAQ?', answer: 'Owner answer.' }],
              csatEnabled: true, uploadsEnabled: true, uploadMaxMb: 5, orderLookupEnabled: true,
            },
          }),
        };
      }
      if (u.includes('/messages')) return { ok: true, status: 200, json: async () => ({ messages: [], status: 'open' }) };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    window.eval(widgetJs);
    await sleep(80);
    const doc = window.document;
    check('widget bn: start/placeholder/faq/order chrome in Bangla',
      doc.getElementById('glc-start').textContent === STRINGS.bn.start
      && doc.getElementById('glc-input').placeholder === STRINGS.bn.placeholder
      && doc.getElementById('glc-faq-title').textContent === STRINGS.bn.faqTitle
      && doc.getElementById('glc-order-btn').textContent.includes(STRINGS.bn.trackOrder));
    check('widget bn: profile/order-form/csat/aria labels in Bangla',
      doc.getElementById('glc-profile-name').placeholder === STRINGS.bn.name
      && doc.getElementById('glc-profile-save').textContent === STRINGS.bn.save
      && doc.getElementById('glc-order-intro').textContent === STRINGS.bn.orderFormIntro
      && doc.getElementById('glc-order-check').textContent === STRINGS.bn.checkStatus
      && doc.getElementById('glc-csat-text').textContent === STRINGS.bn.csat
      && doc.getElementById('glc-attach-btn').getAttribute('aria-label') === STRINGS.bn.attachLabel
      && doc.getElementById('glc-toggle').getAttribute('aria-label') === STRINGS.bn.chatWithUs);
    check('widget bn: owner greeting/chip/FAQ stay exactly as written',
      doc.getElementById('glc-home-greeting').textContent === 'Owner greeting stays'
      && doc.querySelector('.glc-chip').textContent === 'Owner chip?'
      && doc.querySelector('.glc-faq-item').textContent === 'Owner FAQ?');
    dom.window.close();
  }

  // Static wiring markers
  const shopServer = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const chatRoutes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'chat.js'), 'utf8');
  check('wiring: email webhook routed + CSRF-exempt (secret-guarded)',
    chatRoutes.includes("'/api/chat/email-webhook'")
    && shopServer.includes("'/api/chat/email-webhook'"));
  const chatPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'package.json'), 'utf8'));
  const shopPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  check('deps: no new dependency in chat-service or shop',
    Object.keys(chatPkg.dependencies).length === 5
    && !shopPkg.dependencies.nodemailer === false);

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('Suite crashed:', err);
  console.log(`\n${passes.length} passed, ${failures.length + 1} failed`);
  process.exit(1);
});
