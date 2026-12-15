// Cloudflare TURN relay for chat calls (feat/chat-cloudflare-turn):
// Settings > Calls fields (owner/Admin only, secret write-only),
// server-side short-lived ICE credential generation with a stubbed
// Cloudflare, caching, STUN fallback on not-configured/error, and
// participant-only credential delivery. Boots the real chat
// service on a minimal in-memory DB; no network, no real secret.
//
// Run:  node scripts/test-chat-turn.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

const chatTurn = require('../chat-service/lib/chat-turn');
const chatConfig = require('../chat-service/lib/chat-config');

// ---------- unit: config + payload validation ----------
check('config: TURN defaults off/empty',
  chatConfig.sanitizeConfig({}).turnEnabled === false
  && chatConfig.sanitizeConfig({}).turnKeyId === ''
  && chatConfig.sanitizeConfig({}).turnApiToken === '');
check('config: TURN values sanitised (bad key id dropped)',
  chatConfig.sanitizeConfig({ turnEnabled: true, turnKeyId: 'bad key!', turnApiToken: ' tok ' }).turnKeyId === ''
  && chatConfig.sanitizeConfig({ turnKeyId: 'abc12345_-X' }).turnKeyId === 'abc12345_-X'
  && chatConfig.sanitizeConfig({ turnApiToken: 'has space' }).turnApiToken === '');

const CF_PAYLOAD = {
  iceServers: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
    {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turn:turn.cloudflare.com:3478?transport=tcp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
        'turn:turn.cloudflare.com:443?transport=udp',
        'turn:turn.cloudflare.com:80?transport=tcp',
        'turns:turn.cloudflare.com:443?transport=tcp',
        'turn:turn.cloudflare.com:53?transport=udp',
        'https://evil.example/steal',
      ],
      username: 'cf-user', credential: 'cf-credential',
    },
  ],
};
const cleaned = chatTurn.sanitizeIceServers(CF_PAYLOAD);
check('payload: STUN+TURN udp/tcp/tls kept, port 53 + foreign URL dropped',
  !!cleaned && cleaned.length === 2
  && cleaned[1].urls.length === 6
  && cleaned[1].urls.some((u) => u.includes('transport=udp'))
  && cleaned[1].urls.some((u) => u.startsWith('turns:'))
  && !JSON.stringify(cleaned).includes(':53?')
  && !JSON.stringify(cleaned).includes('evil.example')
  && cleaned[1].username === 'cf-user');
check('payload: STUN-only / garbage answers are not a relay',
  chatTurn.sanitizeIceServers({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] }) === null
  && chatTurn.sanitizeIceServers(null) === null
  && chatTurn.sanitizeIceServers({ iceServers: 'nope' }) === null);

// ---------- unit: credential client (stubbed Cloudflare) ----------
(async () => {
  let clock = 1000000;
  const calls = [];
  let mode = 'ok';
  const client = chatTurn.createTurnClient({
    now: () => clock,
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (mode === 'throw') throw new Error('network down');
      if (mode === 'fail') return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 201, json: async () => CF_PAYLOAD };
    },
  });
  const cfg = { turnEnabled: true, turnKeyId: 'keyid12345', turnApiToken: 'unit-secret' };

  let r = await client.getIceServers({ turnEnabled: false, turnKeyId: 'keyid12345', turnApiToken: 'unit-secret' });
  check('client: disabled = STUN fallback, Cloudflare never called',
    r.turn === false && r.status === 'not-configured'
    && r.iceServers === chatTurn.DEFAULT_ICE_SERVERS && calls.length === 0);
  check('client: status not-configured / configured-untested',
    client.status({}).state === 'not-configured'
    && client.status(cfg).state === 'configured');

  r = await client.getIceServers(cfg);
  check('client: generates credentials server-side (URL, Bearer, short TTL)',
    r.turn === true && r.status === 'connected' && calls.length === 1
    && calls[0].url === 'https://rtc.live.cloudflare.com/v1/turn/keys/keyid12345/credentials/generate-ice-servers'
    && calls[0].opts.headers.Authorization === 'Bearer unit-secret'
    && JSON.parse(calls[0].opts.body).ttl === chatTurn.TURN_TTL_SECONDS
    && chatTurn.TURN_TTL_SECONDS <= 3600
    && !JSON.stringify(r.iceServers).includes('unit-secret'));
  check('client: status connected after success', client.status(cfg).state === 'connected');

  r = await client.getIceServers(cfg);
  check('client: cached until near expiry (no second Cloudflare call)',
    r.turn === true && calls.length === 1);
  clock += chatTurn.TURN_TTL_SECONDS * 1000; // past expiry
  r = await client.getIceServers(cfg);
  check('client: regenerates after expiry', r.turn === true && calls.length === 2);

  mode = 'fail';
  r = await client.testConnection(cfg);
  check('client: test connection forces a fresh call, error is honest',
    r.ok === false && r.status.state === 'error' && calls.length === 3);
  r = await client.getIceServers(cfg);
  check('client: error = STUN fallback + backoff (no hammering)',
    r.turn === false && r.status === 'error'
    && r.iceServers === chatTurn.DEFAULT_ICE_SERVERS && calls.length === 3);
  clock += 31000; mode = 'throw';
  r = await client.getIceServers(cfg);
  check('client: network throw = STUN fallback, never throws',
    r.turn === false && r.status === 'error' && calls.length === 4);
  client.clearCache();
  check('client: clearCache forgets status', client.status(cfg).state === 'configured');

  // ---------- static: shared call client ----------
  const blockOf = (src) => src.slice(
    src.indexOf('// ==== GLC CALL CLIENT START ===='),
    src.indexOf('// ==== GLC CALL CLIENT END ===='));
  const widgetBlock = blockOf(read('public/js/live-chat.js'));
  const consoleBlock = blockOf(read('chat-service/views/conversation.ejs'));
  check('client block identical in widget + console, fetches ICE per call',
    widgetBlock === consoleBlock
    && widgetBlock.includes("callApi('/ice-servers')")
    && widgetBlock.includes('DEFAULT_ICE_SERVERS')
    && !widgetBlock.includes('turn_api_token'));

  // ---------- server integration ----------
  const uploadDir = path.join(__dirname, '..', '.test-chat-turn-uploads');
  fs.rmSync(uploadDir, { recursive: true, force: true });
  fs.mkdirSync(uploadDir, { recursive: true });

  function makeDb() {
    const st = {
      settings: new Map(), sessions: new Map(), agents: [],
      conversations: [], calls: [], messages: [], nextCall: 1, nextId: 100,
    };
    function insertRow(table, s, p) {
      const m = s.match(new RegExp('INSERT INTO ' + table + ' \\(([^)]+)\\)', 'i'));
      const row = { id: st.nextId++ };
      if (m) m[1].split(',').forEach((col, i) => { row[col.trim()] = p[i]; });
      return row;
    }
    function applyUpdate(rows, s, p) {
      const setClause = s.split(/ SET /i)[1].split(/ WHERE /i)[0];
      const where = s.split(/ WHERE /i)[1] || '';
      let pi = 0; const assigns = [];
      for (const part of setClause.split(/,(?![^()]*\))/)) {
        const m = part.trim().match(/^([a-z_]+)\s*=\s*(.+)$/i);
        if (!m) continue;
        const expr = m[2].trim();
        if (expr === '?') assigns.push([m[1], p[pi++]]);
        else if (/^NOW\(\)$/i.test(expr)) assigns.push([m[1], new Date()]);
        else if (/^NULL$/i.test(expr)) assigns.push([m[1], null]);
        else if (/^'[^']*'$/.test(expr)) assigns.push([m[1], expr.slice(1, -1)]);
        else if (/^-?\d+$/.test(expr)) assigns.push([m[1], Number(expr)]);
        else pi += (expr.match(/\?/g) || []).length;
      }
      let affected = 0;
      for (const row of rows) {
        let wi = pi; let ok = true;
        for (const cond of where.split(/ AND /i)) {
          const c = cond.trim(); let m;
          if ((m = c.match(/^([a-z_]+) = \?$/i))) { if (String(row[m[1]]) !== String(p[wi++])) ok = false; }
          else if ((m = c.match(/^([a-z_]+) = '([^']*)'$/i))) { if (String(row[m[1]] || '') !== m[2]) ok = false; }
          else wi += (c.match(/\?/g) || []).length;
        }
        if (ok) { assigns.forEach(([k, v]) => { row[k] = v; }); affected++; }
      }
      return [{ affectedRows: affected }];
    }
    async function query(sql, params) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      const p = params || [];
      if (s.includes('INFORMATION_SCHEMA')) return [[]];
      if (/^(CREATE|ALTER) TABLE/i.test(s)) return [{ affectedRows: 0 }];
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
      if (s.includes('FROM chat_admin_users')) return [st.agents.map((a) => ({ ...a }))];
      if (s.startsWith('UPDATE chat_admin_users')) return applyUpdate(st.agents, s, p);
      if (s.startsWith('SELECT * FROM chat_conversations WHERE chat_identifier')) {
        return [st.conversations.filter((c) => c.chat_identifier === p[0] || c.visitor_key === p[0])];
      }
      if (s.startsWith('SELECT * FROM chat_conversations WHERE id = ?')) {
        return [st.conversations.filter((c) => Number(c.id) === Number(p[0]))];
      }
      if (s.startsWith('INSERT INTO chat_conversations')) {
        const row = insertRow('chat_conversations', s, p);
        st.conversations.push(row);
        return [{ insertId: row.id, affectedRows: 1 }];
      }
      if (s.startsWith('UPDATE chat_conversations')) return applyUpdate(st.conversations, s, p);
      if (s.startsWith('SELECT * FROM chat_calls WHERE conversation_id')) {
        const rows = st.calls.filter((c) => Number(c.conversation_id) === Number(p[0]))
          .sort((a, b) => b.id - a.id);
        return [rows.slice(0, 1)];
      }
      if (s.startsWith('INSERT INTO chat_calls')) {
        const row = insertRow('chat_calls', s, p);
        row.id = st.nextCall++;
        row.started_at = new Date(); row.answered_at = null; row.ended_at = null;
        st.calls.push(row);
        return [{ insertId: row.id, affectedRows: 1 }];
      }
      if (s.startsWith('UPDATE chat_calls')) return applyUpdate(st.calls, s, p);
      if (s.startsWith('INSERT INTO chat_messages')) { st.messages.push(p); return [{ insertId: st.nextId++, affectedRows: 1 }]; }
      if (/^INSERT/i.test(s)) return [{ insertId: st.nextId++, affectedRows: 1 }];
      if (/^(UPDATE|DELETE)/i.test(s)) return [{ affectedRows: 1 }];
      if (/SUM\(|COUNT\(/i.test(s)) return [[{ c: 0 }]];
      return [[]];
    }
    return { state: st, query, execute: query };
  }

  const db = makeDb();
  const hash = (pw) => bcrypt.hashSync(pw, 4);
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: hash('owner-pass'), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin' },
    { id: 2, email: 'admin@example.com', password: hash('admin-pass'), name: 'Admin', is_active: 1, is_owner: 0, shop_managed: 0, role: 'admin' },
    { id: 3, email: 'agent@example.com', password: hash('agent-pass'), name: 'Agent', is_active: 1, is_owner: 0, shop_managed: 0, role: 'agent' });
  const ID_A = 'a'.repeat(32);
  db.state.conversations.push({
    id: 1, chat_identifier: ID_A, visitor_key: ID_A, customer_name: 'Karim',
    status: 'open', blocked: 0, ip_hash: null, human_requested: 0,
    joined_agent_id: null, joined_agent_key: null, joined_by_name: null,
    unread_admin: 0, created_at: new Date(), last_message_at: new Date(),
  });

  const cfCalls = [];
  let cfMode = 'ok';
  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'turn-test-secret',
    shopDb: { query: async () => { throw new Error('no shop db'); } },
    sessionSecret: 'turn-test-session',
    allowedOrigins: ['https://goince.com'],
    uploadDir,
    shopApiUrl: 'https://shop.example',
    shopFetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    turnFetch: async (url, opts) => {
      cfCalls.push({ url, opts });
      if (cfMode === 'fail') return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 201, json: async () => CF_PAYLOAD };
    },
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  function makeClient() {
    const jar = {};
    async function req(method, pathname, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
      for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        const pair = c.split(';')[0]; const idx = pair.indexOf('=');
        if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
      const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, headers: res.headers, text, json };
    }
    const client = {
      req,
      get: (p) => req('GET', p),
      postJson: (p, body) => req('POST', p, {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }),
      postForm: (p, fields) => req('POST', p, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      }),
      async csrf(pathname) {
        const page = await req('GET', pathname || '/admin/settings');
        return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
      },
      async login(email, password) {
        const { csrf } = await client.csrf('/admin/login');
        return client.postForm('/admin/login', { email, password, _csrf: csrf || '' });
      },
    };
    return client;
  }

  const TURN_SECRET = 'test-turn-secret-123';
  const callsForm = (extra) => ({
    calls_present: '1', calls_enabled: '1', screen_share_enabled: '1',
    turn_present: '1', ...(extra || {}),
  });
  try {
    const owner = makeClient(); await owner.login('owner@example.com', 'owner-pass');
    const admin = makeClient(); await admin.login('admin@example.com', 'admin-pass');
    const agent = makeClient(); await agent.login('agent@example.com', 'agent-pass');
    const customer = makeClient();
    const stranger = makeClient();

    // Settings UI: owner sees fields + help + status; agent does not.
    let res = await owner.get('/admin/settings');
    check('settings: Calls section with TURN fields, status, Cloudflare steps',
      res.status === 200 && res.text.includes('data-settings-nav="calls"')
      && res.text.includes('name="turn_key_id"')
      && res.text.includes('type="password" name="turn_api_token"')
      && res.text.includes('Not configured')
      && res.text.includes('Realtime')
      && res.text.includes('Create TURN key')
      && res.text.includes('Test connection'));
    res = await agent.get('/admin/settings');
    check('settings: plain agent gets no TURN fields (owner/Admin only)',
      res.status === 200 && !res.text.includes('name="turn_key_id"')
      && !res.text.includes('name="turn_api_token"')
      && res.text.includes('owner/Admin only'));
    let { csrf } = await agent.csrf('/admin/settings');
    res = await agent.postForm('/admin/settings', { _csrf: csrf, ...callsForm({ turn_enabled: '1', turn_key_id: 'agentkey123', turn_api_token: 'agent-secret' }) });
    check('settings: agent save refused', res.status === 403);
    res = await agent.postForm('/admin/settings/calls/turn-test', { _csrf: csrf, ...callsForm({}) });
    check('settings: agent TURN test refused', res.status === 403);

    // No active call = no credentials, whoever asks.
    res = await customer.get('/api/conversations/' + ID_A + '/call/ice-servers');
    check('ice: no active call = 409, no credentials', res.status === 409 && !res.text.includes('cf-credential'));
    res = await stranger.get('/api/conversations/' + 'c'.repeat(32) + '/call/ice-servers');
    check('ice: unknown visitor = 404', res.status === 404);
    res = await stranger.get('/admin/conversations/1/call/ice-servers');
    check('ice: signed-out console request redirected to login', res.status === 302);

    // Owner saves TURN; secret is masked everywhere after.
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings', {
      _csrf: csrf,
      ...callsForm({ turn_enabled: '1', turn_key_id: 'testkeyid123', turn_api_token: TURN_SECRET }),
    });
    check('settings: owner save redirects saved', res.status === 302
      && String(res.headers.get('location') || '').includes('saved=1'));
    res = await owner.get('/admin/settings');
    check('settings: key id shown, secret never shown back, status untested',
      res.text.includes('testkeyid123')
      && !res.text.includes(TURN_SECRET)
      && res.text.includes('Saved — leave blank to keep')
      && res.text.includes('Configured — not tested yet'));

    // Blank token keeps the secret; Test connection proves it.
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/calls/turn-test', {
      _csrf: csrf,
      ...callsForm({ turn_enabled: '1', turn_key_id: 'testkeyid123', turn_api_token: '' }),
    });
    check('test: blank token kept, Cloudflare stub accepted',
      res.status === 302 && String(res.headers.get('location') || '').includes('turnTest=ok')
      && cfCalls.length === 1
      && cfCalls[0].url.includes('/keys/testkeyid123/credentials/generate-ice-servers')
      && cfCalls[0].opts.headers.Authorization === 'Bearer ' + TURN_SECRET);
    res = await owner.get('/admin/settings');
    check('settings: status Connected after test, secret still masked',
      res.text.includes('Connected') && !res.text.includes(TURN_SECRET));

    // Live call: participants get TURN, cache is shared.
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'voice' });
    check('call: customer start ringing', res.json && res.json.ok && res.json.call.status === 'ringing');
    res = await customer.get('/api/conversations/' + ID_A + '/call/ice-servers');
    check('ice: customer participant gets TURN udp/tcp/tls, no secret, no-store',
      res.status === 200 && res.json.turn === true
      && JSON.stringify(res.json.iceServers).includes('turns:turn.cloudflare.com:5349')
      && JSON.stringify(res.json.iceServers).includes('transport=udp')
      && !res.text.includes(TURN_SECRET)
      && String(res.headers.get('cache-control') || '').includes('no-store'));
    const cfAfterCustomer = cfCalls.length;
    res = await agent.get('/admin/conversations/1/call/ice-servers');
    check('ice: agent who may answer ringing customer call gets TURN (cached)',
      res.status === 200 && res.json.turn === true && cfCalls.length === cfAfterCustomer);
    ({ csrf } = await owner.csrf('/admin/conversations/1'));
    res = await owner.postJson('/admin/conversations/1/call/signal', { _csrf: csrf, type: 'accept' });
    check('call: owner accepts', res.json && res.json.ok && res.json.call.status === 'accepted');
    res = await agent.get('/admin/conversations/1/call/ice-servers');
    check('ice: non-participant agent refused once call is accepted',
      res.status === 403 && !res.text.includes('cf-credential'));
    res = await owner.get('/admin/conversations/1/call/ice-servers');
    check('ice: joined owner participant gets TURN', res.status === 200 && res.json.turn === true);
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/signal', { type: 'end' });
    check('call: end lands', res.json && res.json.ok);

    // Cloudflare error: honest status, call still attempts on STUN.
    cfMode = 'fail';
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/calls/turn-test', {
      _csrf: csrf,
      ...callsForm({ turn_enabled: '1', turn_key_id: 'testkeyid123', turn_api_token: 'wrong-secret-456' }),
    });
    check('test: bad secret = turnTest fail',
      String(res.headers.get('location') || '').includes('turnTest=fail'));
    res = await owner.get('/admin/settings');
    check('settings: status Error, wrong secret masked',
      res.text.includes('Error') && !res.text.includes('wrong-secret-456'));
    res = await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'voice' });
    check('call: still starts while TURN is in error', res.json && res.json.ok);
    const cfBeforeIce = cfCalls.length;
    res = await customer.get('/api/conversations/' + ID_A + '/call/ice-servers');
    check('ice: Cloudflare error = STUN fallback, call unaffected',
      res.status === 200 && res.json.turn === false && res.json.status === 'error'
      && JSON.stringify(res.json.iceServers).includes('stun:stun.l.google.com')
      && !JSON.stringify(res.json.iceServers).includes('turn:'));
    res = await customer.get('/api/conversations/' + ID_A + '/call/ice-servers');
    check('ice: error backoff — no repeated Cloudflare calls',
      res.json.turn === false && cfCalls.length === cfBeforeIce);
    await customer.postJson('/api/conversations/' + ID_A + '/call/signal', { type: 'end' });

    // TURN off: STUN fallback, no Cloudflare call.
    cfMode = 'ok';
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings', {
      _csrf: csrf, ...callsForm({ turn_key_id: 'testkeyid123', turn_api_token: TURN_SECRET }),
    });
    res = await owner.get('/admin/settings');
    check('settings: TURN off = Not configured (saved but off)',
      res.text.includes('Not configured') && res.text.includes('turned off'));
    await customer.postJson('/api/conversations/' + ID_A + '/call/start', { kind: 'voice' });
    const cfBeforeOff = cfCalls.length;
    res = await customer.get('/api/conversations/' + ID_A + '/call/ice-servers');
    check('ice: TURN off = STUN fallback, Cloudflare not called',
      res.json.turn === false && res.json.status === 'not-configured'
      && cfCalls.length === cfBeforeOff);
    await customer.postJson('/api/conversations/' + ID_A + '/call/signal', { type: 'end' });

    // Malformed Key ID: nothing saved.
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings', {
      _csrf: csrf, ...callsForm({ turn_enabled: '1', turn_key_id: 'bad key with spaces' }),
    });
    check('settings: malformed Key ID rejected with error',
      res.status === 302 && String(res.headers.get('location') || '').includes('error='));
    res = await owner.get('/admin/settings');
    check('settings: previous Key ID untouched after rejection',
      res.text.includes('testkeyid123') && !res.text.includes('bad key with spaces'));

    // Admin role (not owner) may configure + test; clear token works.
    ({ csrf } = await admin.csrf('/admin/settings'));
    res = await admin.postForm('/admin/settings/calls/turn-test', {
      _csrf: csrf,
      ...callsForm({ turn_enabled: '1', turn_key_id: 'adminkey1234', turn_api_token: TURN_SECRET }),
    });
    check('settings: Admin role can save + test TURN',
      String(res.headers.get('location') || '').includes('turnTest=ok'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings', {
      _csrf: csrf,
      ...callsForm({ turn_enabled: '1', turn_key_id: 'adminkey1234', turn_clear_token: '1' }),
    });
    res = await owner.get('/admin/settings');
    check('settings: cleared token = Not configured, token missing',
      res.text.includes('Not configured') && res.text.includes('API Token is missing')
      && !res.text.includes(TURN_SECRET));
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/calls/turn-test', {
      _csrf: csrf, ...callsForm({ turn_enabled: '1', turn_key_id: 'adminkey1234' }),
    });
    check('test: missing token = not-configured result',
      String(res.headers.get('location') || '').includes('turnTest=not-configured'));
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) { console.log('FAILURES:\n- ' + failures.join('\n- ')); process.exit(1); }
})().catch((err) => { console.error(err); process.exit(1); });
