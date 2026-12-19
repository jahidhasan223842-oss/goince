'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cc = require('../lib/chat-connection');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

ok(cc.normalizeChatUrl('expert.goince.com/') === 'https://expert.goince.com', 'adds https, trims slash');
ok(cc.normalizeChatUrl('https://expert.goince.com/') === 'https://expert.goince.com', 'keeps https');
ok(cc.normalizeChatUrl('') === '', 'empty');
ok(cc.normalizeChatUrl('http://') === null, 'bad url null');
ok(cc.normalizeChatUrl('javascript:alert(1)') === null || !String(cc.normalizeChatUrl('javascript:alert(1)')).startsWith('javascript'), 'no js scheme');

let cfg = cc.resolveChatConnection(
  { chat_service_url: 'https://db.example.com', chat_service_secret: 'dbsecret', live_chat_enabled: '1' },
  { CHAT_SERVICE_URL: 'https://env.example.com', CHAT_SERVICE_SECRET: 'envsecret' });
ok(cfg.url === 'https://db.example.com' && cfg.secret === 'dbsecret', 'DB wins over env');
cfg = cc.resolveChatConnection({}, { CHAT_SERVICE_URL: 'https://env.example.com', CHAT_SERVICE_SECRET: 'envsecret' });
ok(cfg.url === 'https://env.example.com' && cfg.secretSource === 'env', 'env fallback');
cfg = cc.resolveChatConnection({ live_chat_enabled: '0' }, {});
ok(cfg.enabled === false, 'toggle off');
const pub = cc.publicChatConnection(
  cc.resolveChatConnection({ chat_service_url: 'https://x.example.com', chat_service_secret: 'topsecret' }, {}), null);
ok(!JSON.stringify(pub).includes('topsecret'), 'secret never in public view data');
ok(pub.secretSet === true && pub.status === 'not-tested', 'status not-tested');

(async () => {
  const goodFetch = async (url, opts) => {
    if (url.endsWith('/health')) return { ok: true, status: 200 };
    assert.strictEqual(opts.headers['X-Chat-Service-Secret'], 's3cret');
    return { ok: true, status: 200 };
  };
  let r = await cc.testChatConnection({ url: 'https://x.example.com', secret: 's3cret' }, goodFetch);
  ok(r.ok && r.status === 'connected', 'test connected');
  r = await cc.testChatConnection({ url: 'https://x.example.com', secret: 'wrong' },
    async (url) => url.endsWith('/health') ? { ok: true, status: 200 } : { ok: false, status: 403 });
  ok(!r.ok && /Secret does not match/.test(r.reason), 'wrong secret reason');
  r = await cc.testChatConnection({ url: 'https://x.example.com', secret: 's' },
    async () => { throw new Error('down'); });
  ok(!r.ok && /could not be reached/.test(r.reason), 'unreachable reason');
  r = await cc.testChatConnection({ url: '', secret: '' }, goodFetch);
  ok(!r.ok && /URL is not set/.test(r.reason), 'missing url reason');

  // chat-service DB-first wiring
  const cs = require('../lib/chat-service');
  cs.setChatDbSettings({ chat_service_url: 'https://db.example.com', chat_service_secret: 'dbsecret', live_chat_enabled: '1' });
  ok(cs.chatServiceBaseUrl() === 'https://db.example.com', 'service url from DB');
  ok(cs.chatServiceSecret() === 'dbsecret', 'service secret from DB');
  cs.setChatDbSettings({ chat_service_url: 'https://db.example.com', live_chat_enabled: '0' });
  ok(cs.chatServiceBaseUrl() === null, 'disabled hides url');
  cs.setChatDbSettings({});

  const view = fs.readFileSync(path.join(__dirname, '..', 'views/admin/settings.ejs'), 'utf8');
  ok(view.includes('Live Chat Connection') && view.includes('Test Connection'), 'card in settings');
  ok(view.includes('name="chat_service_secret"') && view.includes('type="password"'), 'masked secret field');
  ok(!/value="<%=[^"]*secret/i.test(view), 'secret value never rendered');
  const admin = fs.readFileSync(path.join(__dirname, '..', 'routes/admin.js'), 'utf8');
  ok(admin.includes("/settings/chat-connection'") && admin.includes("/settings/chat-connection/test'"), 'routes exist');
  ok(admin.includes("requirePermission('settings.messages', 'settings.manage')"), 'permission gated');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok(server.includes('INFORMATION_SCHEMA.TABLES') && server.includes('INSERT IGNORE INTO settings'), 'migration probe');
  const widget = fs.readFileSync(path.join(__dirname, '..', 'public/js/live-chat.js'), 'utf8');
  ok(widget.includes('function resetVisitorSession()'), 'stale session reset exists');
  ok(widget.includes("localStorage.removeItem('glc-chat-id')"), 'clears stored identity');
  ok(widget.includes('isStaleSessionError(res.status, data)'), 'send retries fresh on 401/403');
  ok(widget.includes('data.blocked || data.liveChatOff'), 'blocked/off never reset');
  ok((widget.match(/resetVisitorSession\(\);/g) || []).length >= 3, 'end failure also resets + fresh chat');
  console.log('chat-connection: ' + n + '/' + n + ' pass');
})().catch((e) => { console.error(e); process.exit(1); });
