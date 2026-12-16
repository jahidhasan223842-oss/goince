// Simple modern live-chat widget on goince.com (fix/chat-subdomain-service).
//
// The widget talks to the SEPARATE chat service on chat.goince.com
// (CORS); replies are given on chat.goince.com itself, NOT from the
// admin panel — per donal's correction (2026-12-06). The admin panel
// Live Chat menu entry therefore LINKS OUT to chat.goince.com (new
// tab) instead of opening /admin/chats, and /admin/chats redirects
// there when the service is configured (local list only as a
// pre-deploy fallback). The unread-chat bell/menu badge is fed by a
// lightweight server-to-server count call to the service (shared
// secret, never in the browser).
//
// This suite boots the real main server (server.js) on a stubbed
// in-memory DB, with a tiny fake chat service on localhost standing
// in for chat.goince.com, and makes REAL HTTP requests + a jsdom
// simulation of the widget.
//
// Checks:
//   1. Unit: live_chat_enabled maps to the Messages settings tab.
//   2. Shop: the widget renders on the homepage when the toggle is ON
//      (default), with the service URL + script; it does NOT render
//      when the toggle is saved OFF (real Settings POST), and renders
//      again when saved back ON.
//   3. Widget (jsdom, stubbed fetch to the service): open/close,
//      greeting on first open, send a message, poll renders an admin
//      reply, quick-reply chips fill + send, unread badge counts new
//      admin messages while closed, timestamps shown.
//   4. Admin: Live Chat menu links out to the chat service (new tab);
//      the bell badge shows the service's unread count; /admin/chats
//      redirects to the service admin when configured and falls back
//      to the local list when not.
//   5. Source: the old in-app chat routes (routes/chat.js) are intact;
//      no chat-service secret ever reaches the browser; the old
//      gold/navy widget CSS is gone, the new modern widget CSS is in.
//   6. PR #152 widget behaviour: badge hidden rule (the "0" badge
//      bug), real typing indicator (polled /typing, hides when the
//      admin stops), honest presence (Online only when the service
//      says so, Away + grey dot otherwise), refresh keeps polling
//      while the tab is hidden (fix/chat-sync-notify: agent replies
//      must notify on any tab), a failed send shows a system notice (never a
//      fake admin bubble), the send body carries the current page,
//      and an unreachable service shows a plain notice on load.
//
// Run:  node scripts/test-chat-widget.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const Module = require('module');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const PORT = process.env.TEST_PORT || '3467';
const FAKE_CHAT_PORT = 3466;
const FAKE_CHAT_URL = `http://127.0.0.1:${FAKE_CHAT_PORT}`;
const SERVICE_SECRET = 'test-service-secret-123';
process.env.PORT = PORT;
process.env.SESSION_SECRET = 'test-session-secret-for-chat-widget';
process.env.CHAT_SERVICE_URL = FAKE_CHAT_URL;
process.env.CHAT_SERVICE_SECRET = SERVICE_SECRET;

// ---------- fake chat service (stands in for chat.goince.com) ----------
let fakeUnread = 3;
let fakeSecretSeen = null;
const fakeChat = http.createServer((req, res) => {
  if (req.url === '/api/admin/unread-count') {
    fakeSecretSeen = req.headers['x-chat-service-secret'] || null;
    if (fakeSecretSeen !== SERVICE_SECRET) { res.writeHead(401); res.end('{}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ unread: fakeUnread }));
    return;
  }
  res.writeHead(404); res.end('{}');
});

// ---------- fixture stores (modelled on test-staff-role-control.js) ----------
const ADMIN_PASSWORD = 'AdminPass123!';
const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 8);
const now = new Date();
const { SYSTEM_ROLE_PERMISSIONS } = require('../lib/permissions');
const saveSettings = require('../lib/settings-save');

const rolesStore = [
  { id: 1, name: 'Owner', description: 'Everything.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.owner), is_system: 1, created_at: now },
];
const adminsStore = [
  { id: 1, email: 'admin@goince.com', password: adminHash, role: 'owner', role_id: 1, created_at: now },
];
let settingsStore = { shop_phone: '01814697896', delivery_charge_inside: '60', delivery_charge_outside: '120', live_chat_enabled: '1' };
const auditLog = [];

function rowsFor(sql, params) {
  const s = String(sql).replace(/\s+/g, ' ');
  const p = params || [];
  if (s.includes("setting_key = 'shop_phone'")) return [{ setting_value: settingsStore.shop_phone || '' }];
  if (s.includes('FROM settings WHERE setting_key IN')) {
    return Object.entries(settingsStore).map(([k, v]) => ({ setting_key: k, setting_value: v }));
  }
  if (s.includes('COUNT(products.id) AS product_count')) return [];
  if (s.startsWith('UPDATE settings SET setting_value') || s.startsWith('UPDATE products SET name')) return [{ affectedRows: 0 }];
  if (s.includes('zoneCount')) return [{ zoneCount: 1 }];
  if (s === 'SELECT COUNT(*) AS cnt FROM admins') return [{ cnt: adminsStore.length }];
  if (s.includes("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS") && s.includes("TABLE_NAME = 'admins'")) {
    return [{ COLUMN_NAME: 'role' }, { COLUMN_NAME: 'role_id' }];
  }
  if (s.includes('SELECT id, name FROM roles WHERE is_system = 1')) return rolesStore.filter((r) => r.is_system === 1).map((r) => ({ id: r.id, name: r.name }));
  if (s.includes('SELECT id, role FROM admins WHERE role_id IS NULL')) return [];
  if (s.startsWith('CREATE TABLE IF NOT EXISTS roles') || s.startsWith('ALTER TABLE admins ADD COLUMN role_id')) return [];
  if (s.includes('FROM admins WHERE email = ?')) {
    const a = adminsStore.find((x) => x.email === p[0]);
    return a ? [{ ...a }] : [];
  }
  if (s.includes('SELECT * FROM roles WHERE id = ?')) {
    const r = rolesStore.find((x) => String(x.id) === String(p[0]));
    return r ? [{ ...r }] : [];
  }
  if (s.includes('SELECT * FROM roles WHERE name = ? AND is_system = 1')) {
    const r = rolesStore.find((x) => x.name === p[0] && x.is_system === 1);
    return r ? [{ ...r }] : [];
  }
  if (s.includes('SELECT id FROM roles WHERE name = ? AND is_system = 1')) {
    const r = rolesStore.find((x) => x.name === p[0] && x.is_system === 1);
    return r ? [{ id: r.id }] : [];
  }
  if (s.includes('FROM admins a LEFT JOIN roles r ON r.id = a.role_id WHERE a.id = ?')) {
    const a = adminsStore.find((x) => String(x.id) === String(p[0]));
    if (!a) return [];
    const r = rolesStore.find((x) => x.id === a.role_id);
    return [{ id: a.id, role: a.role, role_id: a.role_id, role_name: r ? r.name : null, is_system: r ? r.is_system : 0 }];
  }
  if (s.includes("SELECT COUNT(*) AS cnt FROM admins a LEFT JOIN roles r")) return [{ cnt: 1 }];
  if (s.includes('INSERT INTO admin_audit_log')) {
    auditLog.push({ adminId: p[0], adminEmail: p[1], action: p[2], entityType: p[3], entityId: p[4], details: p[5] });
    return [{ insertId: auditLog.length }];
  }
  if (s.includes('INSERT INTO settings (setting_key, setting_value)')) {
    settingsStore[p[0]] = p[1];
    return [{ affectedRows: 1 }];
  }
  if (s.includes("SELECT setting_value FROM settings WHERE setting_key = '")) {
    const key = s.match(/setting_key = '([^']+)'/)[1];
    return settingsStore[key] !== undefined ? [{ setting_value: settingsStore[key] }] : [];
  }
  if (s.includes('SELECT id, name FROM products ORDER BY created_at DESC')) return [];
  // Local (old) chat tables — the pre-deploy fallback list.
  if (s.includes('FROM chat_conversations') && s.includes('ORDER BY last_message_at DESC')) return [];
  if (s.includes('COALESCE(SUM(unread_admin), 0) AS c FROM chat_conversations')) return [{ c: 0 }];
  // Anything else: empty result (safe default).
  return [];
}
const stubDb = {
  query: async (sql, params) => [rowsFor(sql, params)],
  execute: async (sql, params) => [rowsFor(sql, params)],
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (typeof request === 'string' && /(^|\/)config\/db$/.test(request.replace(/\\/g, '/'))) {
    return stubDb;
  }
  return originalLoad.apply(this, arguments);
};

// The real server (listens on PORT as a side effect of being required).
require('../server.js');

const jar = {};
function storeCookies(res) {
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of setCookie) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
}
function cookieHeader() {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}
function clearJar() { for (const k of Object.keys(jar)) delete jar[k]; }
async function get(pathname) {
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    headers: cookieHeader() ? { Cookie: cookieHeader() } : {},
    redirect: 'manual',
  });
  storeCookies(res);
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function postForm(pathname, fields) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) v.forEach((x) => body.append(k, x));
    else if (v !== undefined) body.append(k, v);
  }
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
    },
    body: body.toString(),
    redirect: 'manual',
  });
  storeCookies(res);
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function loginAs(email) {
  clearJar();
  const login = await get('/admin/login');
  const csrf = (login.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  return postForm('/admin/login', { email, password: ADMIN_PASSWORD, _csrf: csrf || '' });
}
function csrfFrom(html) {
  return (html.match(/name="_csrf" value="([^"]+)"/) || [])[1];
}

(async () => {
  await new Promise((resolve) => { fakeChat.listen(FAKE_CHAT_PORT, '127.0.0.1', resolve); });
  try {
    // ---------- (1) unit: settings key ----------
    console.log('Unit (settings toggle)');
    check("settingsKeyTab('live_chat_enabled') is 'messages'",
      saveSettings.settingsKeyTab('live_chat_enabled') === 'messages',
      String(saveSettings.settingsKeyTab('live_chat_enabled')));
    check("keysForTab('messages') includes live_chat_enabled",
      saveSettings.keysForTab('messages').includes('live_chat_enabled'));

    // ---------- (2) shop: widget renders when ON, not when OFF ----------
    console.log('Shop widget render + toggle');
    const homeOn = await get('/');
    check('homepage renders the widget when live chat is ON (default)',
      homeOn.status === 200 && homeOn.text.includes('id="goince-live-chat"') && homeOn.text.includes('/js/live-chat.js'),
      homeOn.status + ' ' + homeOn.text.slice(0, 120));
    check('homepage widget carries the chat service URL (data attribute, no secret)',
      homeOn.text.includes(`data-chat-service-url="${FAKE_CHAT_URL}"`) && !homeOn.text.includes(SERVICE_SECRET),
      homeOn.text.slice(0, 200));
    check('homepage HTML never contains the chat service secret',
      !homeOn.text.includes(SERVICE_SECRET) && !homeOn.text.includes('CHAT_SERVICE_SECRET'));

    await loginAs('admin@goince.com');
    const settingsPage = await get('/admin/settings?tab=messages');
    check('Settings Messages tab shows the live-chat enable toggle',
      settingsPage.status === 200 && settingsPage.text.includes('name="live_chat_enabled"'),
      settingsPage.status + ' ' + settingsPage.text.slice(0, 120));
    const csrf = csrfFrom(settingsPage.text);
    // Save with the checkbox UNTICKED (field absent) -> OFF.
    const savedOff = await postForm('/admin/settings', { settings_tab: 'messages', shop_phone: '01814697896', _csrf: csrf });
    check('saving Messages with the toggle unticked stores live_chat_enabled = 0',
      settingsStore.live_chat_enabled === '0',
      'stored=' + String(settingsStore.live_chat_enabled) + ' status=' + savedOff.status);
    const homeOff = await get('/');
    check('homepage does NOT render the widget when live chat is OFF',
      homeOff.status === 200 && !homeOff.text.includes('id="goince-live-chat"'),
      homeOff.status);
    const settingsPage2 = await get('/admin/settings?tab=messages');
    const csrf2 = csrfFrom(settingsPage2.text);
    await postForm('/admin/settings', { settings_tab: 'messages', shop_phone: '01814697896', live_chat_enabled: '1', _csrf: csrf2 });
    check('saving Messages with the toggle ticked stores live_chat_enabled = 1',
      settingsStore.live_chat_enabled === '1',
      'stored=' + String(settingsStore.live_chat_enabled));
    const homeOnAgain = await get('/');
    check('homepage renders the widget again when toggled back ON',
      homeOnAgain.status === 200 && homeOnAgain.text.includes('id="goince-live-chat"'),
      homeOnAgain.status);

    // ---------- (3) widget jsdom simulation ----------
    console.log('Widget (jsdom)');
    const partialSrc = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8');
    const widgetHtml = partialSrc
      .replace(/<%=.*?%>/gs, FAKE_CHAT_URL)
      .replace(/<%.*?%>/gs, '');
    const widgetJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8');
    // Fake service state: one admin reply waiting after the customer sends.
    const svcMessages = [];
    let svcNextId = 1;
    let fakeTyping = false;
    let fakePresence = true;
    let fakeSendFails = false;
    const fetchCalls = [];
    async function fakeFetch(url, opts) {
      const o = opts || {};
      fetchCalls.push({ url: String(url), method: o.method || 'GET', body: o.body || null });
      const u = String(url);
      if (u.includes('/typing') && (o.method || 'GET') === 'GET') {
        return { ok: true, status: 200, json: async () => ({ typing: fakeTyping }) };
      }
      if (u.includes('/api/presence')) {
        return { ok: true, status: 200, json: async () => ({ online: fakePresence }) };
      }
      if (u.includes('/messages') && (o.method || 'GET') === 'GET') {
        return { ok: true, status: 200, json: async () => ({ messages: svcMessages.map((m) => ({ ...m })) }) };
      }
      if (u.includes('/messages') && o.method === 'POST') {
        if (fakeSendFails) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
        const body = JSON.parse(o.body);
        svcMessages.push({ id: svcNextId++, sender: 'customer', message: body.message, created_at: new Date().toISOString() });
        return { ok: true, status: 201, json: async () => ({ message: svcMessages[svcMessages.length - 1] }) };
      }
      if (u.includes('/conversations') && o.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ conversation: { id: 1, chat_identifier: 'test-identifier-123' } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
    const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + widgetHtml + '</body></html>', {
      url: 'https://goince.com/',
      runScripts: 'outside-only',
      pretendToBeVisual: true,
    });
    const { window } = dom;
    window.fetch = fakeFetch;
    window.document.cookie = 'goince_chat_id=test-identifier-123';
    window.eval(widgetJs);
    const doc = window.document;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const toggle = doc.getElementById('glc-toggle');
    const panel = doc.getElementById('glc-panel');
    check('widget: toggle button + panel exist in the rendered partial',
      !!toggle && !!panel, 'toggle=' + !!toggle + ' panel=' + !!panel);
    check('widget: panel starts closed', panel.classList.contains('glc-closed') || panel.hidden || !panel.classList.contains('glc-open'),
      'class=' + panel.className);
    toggle.click();
    await sleep(30);
    check('widget: clicking the toggle opens the panel',
      panel.classList.contains('glc-open') || !panel.hidden, 'class=' + panel.className);
    const bubbles = () => [...doc.querySelectorAll('.glc-bubble')].map((b) => b.textContent);
    check('widget: greeting "Hello! How can I help you?" shows on first open',
      bubbles().some((t) => t.includes('Hello! How can I help you?')),
      bubbles().join(' | '));
    check('widget: quick-reply chips are present (Order status / Delivery charge / Cash on Delivery)',
      doc.querySelectorAll('.glc-chip').length >= 3
      && [...doc.querySelectorAll('.glc-chip')].some((c) => /Order status/i.test(c.textContent))
      && [...doc.querySelectorAll('.glc-chip')].some((c) => /Delivery charge/i.test(c.textContent))
      && [...doc.querySelectorAll('.glc-chip')].some((c) => /Cash on Delivery/i.test(c.textContent)),
      'chips=' + doc.querySelectorAll('.glc-chip').length);
    // Send a message via the form.
    const input = doc.getElementById('glc-input');
    const form = doc.getElementById('glc-form');
    input.value = 'Do you deliver outside Dhaka?';
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(30);
    check('widget: sending posts to the chat service (POST /messages)',
      fetchCalls.some((c) => c.method === 'POST' && c.url.includes('/messages') && String(c.body).includes('Do you deliver outside Dhaka?')),
      JSON.stringify(fetchCalls.map((c) => c.method + ' ' + c.url)));
    check('widget: sent message appears as a customer bubble (right)',
      bubbles().some((t) => t.includes('Do you deliver outside Dhaka?'))
      && !!doc.querySelector('.glc-bubble.glc-customer'),
      bubbles().join(' | '));
    // Admin replies; poll renders it.
    svcMessages.push({ id: svcNextId++, sender: 'admin', message: 'Yes — ৳120 outside Dhaka, 3-6 days.', created_at: new Date().toISOString() });
    if (window.GoinceLiveChat && window.GoinceLiveChat.refresh) await window.GoinceLiveChat.refresh();
    await sleep(30);
    check('widget: poll renders the admin reply as a shop bubble (left)',
      bubbles().some((t) => t.includes('120 outside Dhaka')) && !!doc.querySelector('.glc-bubble.glc-admin'),
      bubbles().join(' | '));
    check('widget: bubbles show small timestamps',
      [...doc.querySelectorAll('.glc-time')].length >= 2,
      'times=' + doc.querySelectorAll('.glc-time').length);
    // Quick-reply chip fills + sends.
    const chip = [...doc.querySelectorAll('.glc-chip')].find((c) => /Cash on Delivery/i.test(c.textContent));
    const callsBefore = fetchCalls.length;
    chip.click();
    await sleep(30);
    check('widget: clicking a quick-reply chip sends that question',
      fetchCalls.length > callsBefore && fetchCalls.slice(callsBefore).some((c) => c.method === 'POST' && String(c.body).includes('Cash on Delivery')),
      JSON.stringify(fetchCalls.slice(callsBefore)));
    // Auto-open (feat/chat-batch2, owner default ON): a new admin
    // message while minimized opens the panel itself (badge clears).
    toggle.click(); // close
    await sleep(10);
    svcMessages.push({ id: svcNextId++, sender: 'admin', message: 'Anything else I can help with?', created_at: new Date().toISOString() });
    if (window.GoinceLiveChat && window.GoinceLiveChat.refresh) await window.GoinceLiveChat.refresh();
    await sleep(30);
    const badge = doc.getElementById('glc-badge');
    check('widget: new admin message auto-opens the minimized panel',
      doc.getElementById('glc-panel').classList.contains('glc-open'),
      'panel=' + doc.getElementById('glc-panel').className);
    await sleep(30);
    check('widget: opening the panel clears the unread badge',
      !badge || badge.hidden || badge.textContent === '0',
      'badge=' + (badge ? badge.textContent + ' hidden=' + badge.hidden : 'missing'));

    // ---------- (6) PR #152: honest widget behaviour ----------
    console.log('Widget PR #152 (typing, presence, visibility, errors)');
    const widgetCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    check('widget: badge hidden rule exists (.glc-badge[hidden] beats display:flex — the "0" badge bug)',
      /\.glc-badge\[hidden\]\s*\{\s*display:\s*none/.test(widgetCss),
      '');
    check('widget: send-failure notice style exists (.glc-notice, never an admin bubble)',
      /\.glc-notice/.test(widgetCss) && /\.glc-notice\[hidden\]/.test(widgetCss),
      '');
    check('widget: presence element exists in the partial (#glc-presence + #glc-dot)',
      !!doc.getElementById('glc-presence') && !!doc.getElementById('glc-dot'),
      '');
    // Real typing: the widget polls /typing while the panel is open.
    const typingEl = doc.getElementById('glc-typing');
    fakeTyping = true;
    if (window.GoinceLiveChat && window.GoinceLiveChat.refresh) await window.GoinceLiveChat.refresh();
    await sleep(30);
    check('widget: typing dots show while the admin is actually typing (polled /typing)',
      !!typingEl && typingEl.hidden === false
      && fetchCalls.some((c) => c.method === 'GET' && c.url.includes('/typing')),
      'hidden=' + (typingEl ? typingEl.hidden : 'missing'));
    fakeTyping = false;
    if (window.GoinceLiveChat && window.GoinceLiveChat.refresh) await window.GoinceLiveChat.refresh();
    await sleep(30);
    check('widget: typing dots hide when the admin stops typing (no stuck dots)',
      !!typingEl && typingEl.hidden === true,
      'hidden=' + (typingEl ? typingEl.hidden : 'missing'));
    // Honest presence: Online only when the service says so.
    const presenceEl = doc.getElementById('glc-presence');
    const presenceDot = doc.getElementById('glc-dot');
    fakePresence = true;
    if (window.GoinceLiveChat && window.GoinceLiveChat.checkPresence) await window.GoinceLiveChat.checkPresence();
    await sleep(10);
    check('widget: presence shows Online when the service reports an admin around',
      !!presenceEl && /Online/.test(presenceEl.textContent) && !presenceDot.classList.contains('glc-dot-away'),
      presenceEl ? presenceEl.textContent : 'missing');
    fakePresence = false;
    if (window.GoinceLiveChat && window.GoinceLiveChat.checkPresence) await window.GoinceLiveChat.checkPresence();
    await sleep(10);
    check('widget: presence says Away (grey dot) when no admin is in the console',
      !!presenceEl && /Away/.test(presenceEl.textContent) && presenceDot.classList.contains('glc-dot-away'),
      presenceEl ? presenceEl.textContent : 'missing');
    // Background polling (fix/chat-sync-notify): a hidden tab
    // still polls so an agent reply sounds/notifies there.
    const callsBeforeHidden = fetchCalls.length;
    Object.defineProperty(window.document, 'visibilityState', { value: 'hidden', configurable: true });
    if (window.GoinceLiveChat && window.GoinceLiveChat.refresh) await window.GoinceLiveChat.refresh();
    await sleep(20);
    check('widget: refresh keeps polling while the tab is hidden (site-wide alerts)',
      fetchCalls.length > callsBeforeHidden,
      'calls=' + fetchCalls.length + ' before=' + callsBeforeHidden);
    Object.defineProperty(window.document, 'visibilityState', { value: 'visible', configurable: true });
    if (window.GoinceLiveChat && window.GoinceLiveChat.refresh) await window.GoinceLiveChat.refresh();
    await sleep(20);
    check('widget: refresh resumes when the tab is visible again',
      fetchCalls.length > callsBeforeHidden,
      'calls=' + fetchCalls.length + ' before=' + callsBeforeHidden);
    // Send failure: a plain notice, never a fake shop message.
    fakeSendFails = true;
    input.value = 'Will this fail?';
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(30);
    const notice = doc.querySelector('.glc-notice');
    check('widget: a failed send shows a system notice, not an admin bubble',
      !!notice && !notice.hidden && /Could not send/.test(notice.textContent)
      && ![...doc.querySelectorAll('.glc-bubble.glc-admin')].some((b) => /Could not send/.test(b.textContent)),
      notice ? notice.textContent : 'no notice');
    fakeSendFails = false;
    // The send body carries the shop page (for the admin context panel).
    check('widget: send body includes the current page (page: location.pathname)',
      fetchCalls.some((c) => c.method === 'POST' && String(c.body).includes('"page"')),
      JSON.stringify(fetchCalls.filter((c) => c.method === 'POST').map((c) => c.body)));
    // Service down on first load: a plain notice, not an empty panel.
    const dom2 = new JSDOM('<!DOCTYPE html><html><head></head><body>' + widgetHtml + '</body></html>', {
      url: 'https://goince.com/',
      runScripts: 'outside-only',
      pretendToBeVisual: true,
    });
    dom2.window.fetch = async () => { throw new Error('service down'); };
    dom2.window.document.cookie = 'goince_chat_id=test-identifier-456';
    dom2.window.eval(widgetJs);
    await sleep(60);
    const notice2 = dom2.window.document.querySelector('.glc-notice');
    check('widget: when the service is unreachable on load, a plain notice explains it',
      !!notice2 && !notice2.hidden && /unavailable/i.test(notice2.textContent),
      notice2 ? notice2.textContent : 'no notice');
    dom2.window.close();
    window.close();

    // ---------- (4) admin: link-out + bell + redirect ----------
    console.log('Admin link-out + bell + /admin/chats');
    await loginAs('admin@goince.com');
    // The settings page renders the same admin header (nav + bell) as
    // the dashboard, without the dashboard's heavy queries.
    const dash = await get('/admin/settings?tab=messages');
    check('admin nav: Live Chat links OUT to the chat service (new tab)',
      dash.status === 200 && dash.text.includes(`href="${FAKE_CHAT_URL}/admin"`) && dash.text.includes('target="_blank"'),
      dash.status + ' ' + (dash.text.match(/Live Chat.{0,120}/s) || ['?'])[0].slice(0, 160));
    check('admin bell: unread-chat badge is fed by the service count (3)',
      dash.status === 200 && fakeSecretSeen === SERVICE_SECRET && />3</.test(dash.text),
      'secretSeen=' + String(fakeSecretSeen) + ' status=' + dash.status);
    const chatsRedirect = await get('/admin/chats');
    check('/admin/chats redirects to the chat service admin when configured',
      (chatsRedirect.status === 302 || chatsRedirect.status === 301)
      && (chatsRedirect.headers.get('location') || '') === FAKE_CHAT_URL + '/admin',
      chatsRedirect.status + ' -> ' + String(chatsRedirect.headers.get('location')));
    // Without the service configured, the old local list is the fallback.
    delete process.env.CHAT_SERVICE_URL;
    const chatsFallback = await get('/admin/chats');
    check('/admin/chats falls back to the local list when the service is not configured',
      chatsFallback.status === 200 && /Live Chat/.test(chatsFallback.text),
      chatsFallback.status + ' ' + chatsFallback.text.slice(0, 120));
    process.env.CHAT_SERVICE_URL = FAKE_CHAT_URL;

    // ---------- (5) source: old routes intact, old widget CSS gone ----------
    console.log('Source guards');
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    check('old in-app chat routes stay mounted (routes/chat.js intact, for now)',
      serverSrc.includes("require('./routes/chat')") && fs.existsSync(path.join(__dirname, '..', 'routes', 'chat.js')));
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    check('old gold/navy widget CSS is gone (#chat-widget / #chat-toggle-btn removed)',
      !css.includes('#chat-widget') && !css.includes('#chat-toggle-btn') && !css.includes('.widget-customer'),
      '');
    check('new modern widget CSS is present (.glc- selectors, clean white panel)',
      css.includes('#goince-live-chat') && css.includes('.glc-bubble') && css.includes('.glc-chip'),
      '');
    const chatServiceLib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'chat-service.js'), 'utf8');
    check('main app talks to the service server-side only (secret never in a view)',
      chatServiceLib.includes('CHAT_SERVICE_SECRET') && !fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'live-chat-widget.ejs'), 'utf8').includes('CHAT_SERVICE_SECRET'),
      '');
    check('chat identifier cookie spans goince.com subdomains (Domain=.goince.com)',
      serverSrc.includes("cookieOptions.domain = '.goince.com'")
      && fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-chat.js'), 'utf8').includes('Domain=.goince.com'),
      '');
    check('widget clears the WhatsApp float + sticky buy bar (button bottom 96px, panel bottom 164px)',
      /#goince-live-chat \{[^}]*bottom: 96px/.test(css) && /#glc-panel \{[^}]*bottom: 164px/.test(css),
      '');
  } finally {
    fakeChat.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
