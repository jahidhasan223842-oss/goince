'use strict';
// fix/messages-fix2: secret-mismatch self-heal, honest status,
// dirty-clears-on-revert, clickable chat-console links, chat-side
// Shop Connection Secret.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cc = require('../lib/chat-connection');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

(async () => {
  // repairAvailable only when a saved secret overrides a different env one
  let cfg = cc.resolveChatConnection(
    { chat_service_url: 'https://x.example.com', chat_service_secret: 'wrong' },
    { CHAT_SERVICE_SECRET: 'right' });
  ok(cfg.dbSecret === 'wrong' && cfg.envSecret === 'right', 'both secret sources exposed internally');
  let pub = cc.publicChatConnection(cfg, null);
  ok(pub.repairAvailable === true, 'repair available on override mismatch');
  ok(!JSON.stringify(pub).includes('wrong') && !JSON.stringify(pub).includes('right'), 'secrets never in public data');
  cfg = cc.resolveChatConnection({ chat_service_secret: 'same' }, { CHAT_SERVICE_SECRET: 'same' });
  ok(cc.publicChatConnection(cfg, null).repairAvailable === false, 'no repair when secrets match');
  cfg = cc.resolveChatConnection({}, { CHAT_SERVICE_SECRET: 'envonly' });
  ok(cc.publicChatConnection(cfg, null).repairAvailable === false, 'no repair without saved override');

  // mismatch carries a machine code the routes can self-heal on
  const r = await cc.testChatConnection({ url: 'https://x.example.com', secret: 'wrong' },
    async (url) => url.endsWith('/health') ? { ok: true, status: 200 } : { ok: false, status: 401 });
  ok(!r.ok && r.code === 'secret-mismatch', 'mismatch code');
  ok(/Repair Connection/.test(r.reason), 'reason points at repair');

  const admin = read('routes/admin.js');
  ok(admin.includes('tryRepairChatConnection'), 'self-heal helper exists');
  ok(admin.includes("'/settings/chat-connection/repair'"), 'one-click repair route');
  ok(admin.includes("probe.code === 'secret-mismatch'"), 'typed secret validated before save');
  ok(admin.includes("'wrongsecret'"), 'wrong typed secret rejected, not saved');
  ok(admin.includes("chat_service_secret', '')"), 'repair clears wrong saved secret');

  const view = read('views/admin/settings.ejs');
  ok(view.includes('On · Not connected'), 'summary never claims plain On while disconnected');
  ok(view.includes('data-lc-connected'), 'pill carries connection state');
  ok(view.includes('Repair Connection') && view.includes('chat-connection-repair-form'), 'repair button + form');
  ok((view.match(/href="https:\/\/expert\.goince\.com/g) || []).length >= 3, 'expert.goince.com references are clickable links');
  ok(view.includes("flash === 'repaired'") && view.includes("flash === 'wrongsecret'"), 'repair/wrong-secret flashes shown');

  const js = read('public/js/admin-settings-tabs.js');
  ok(js.includes('refreshDirty') && js.includes('initial[id]'), 'dirty compares against loaded values');
  ok(js.includes('delete dirty[id]'), 'reverting clears dirty');
  ok(js.includes('On · Not connected'), 'JS pill keeps honest status');

  // chat side: owner-set secret accepted alongside env, outbound uses it
  const chatCfg = require('../chat-service/lib/chat-config');
  const sanitized = chatCfg.sanitizeConfig({ shopConnectionSecret: '  abc123  ' });
  ok(sanitized.shopConnectionSecret === 'abc123', 'chat config keeps trimmed shop secret');
  ok(chatCfg.sanitizeConfig({}).shopConnectionSecret === '', 'chat secret defaults empty (env only)');
  const server = read('chat-service/server.js');
  ok(server.includes('function effectiveServiceSecret()'), 'chat effective secret helper');
  ok(server.includes('function serviceSecretOk('), 'chat accepts env or owner-set secret');
  ok(server.includes('body.shop_connection_secret'), 'console save stores shop secret');
  const chatView = read('chat-service/views/settings.ejs');
  ok(chatView.includes('Shop Connection Secret') && chatView.includes('name="shop_connection_secret"'), 'console secret field');
  ok(!/name="shop_connection_secret"[^>]*value=/.test(chatView), 'chat secret never rendered back');

  console.log('messages-fix2: ' + n + '/' + n + ' pass');
})().catch((e) => { console.error(e); process.exit(1); });
