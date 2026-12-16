// Chat console My Profile page (feat/chat-profile-page).
//
// Owner report: "2fa nai. profile e dukhe chat setting dekhay. r
// email change korar optin nai" — 2FA not visible, entering
// Profile showed Chat Settings (the profile-menu link pointed at
// /admin/settings#agents), and there was no email-change option.
// This boots the real chat service on an in-memory DB and checks,
// over HTTP: My Profile opens a dedicated /admin/profile page (not
// Chat Settings) with Photo / Name / Email / Password /
// Two-factor cards; email change refuses a wrong password, an
// invalid address, the same address and another agent's address,
// then succeeds for the owner Chat Login agent and the new email
// signs in (the old one does not); password + name + photo change
// from the profile; the full 2FA manage flow (enable, backup
// codes, regenerate, disable) works from the profile while
// Settings > Security keeps working; the Agents card keeps its
// 2FA on/off pill; a shop-only sign-in (no chat agent) gets a
// clear explanation instead of dead forms.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-profile-page.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const twofa = require('../chat-service/lib/chat-two-factor');

const uploadDir = path.join(__dirname, '..', '.test-chat-profile-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

function makeDb() {
  const st = {
    settings: new Map(), canned: [], faqs: [], sounds: [],
    sessions: new Map(), agents: [], nextAgent: 1,
  };
  function applySet(row, setClause, params) {
    const parts = [];
    let depth = 0; let cur = '';
    for (const ch of setClause) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    let pi = 0;
    for (const part of parts) {
      const m = part.trim().match(/^([a-z_]+)\s*=\s*(.+)$/i);
      if (!m) continue;
      const col = m[1]; const expr = m[2].trim();
      if (expr === '?') row[col] = params[pi++];
      else if (/^NULL$/i.test(expr)) row[col] = null;
      else if (/^-?\d+$/.test(expr)) row[col] = Number(expr);
      else if (/^COALESCE\(NULLIF\([a-z_]+,\s*''\),\s*\?\)$/i.test(expr)) {
        const v = params[pi++]; if (!row[col]) row[col] = v;
      } else if (expr.includes('?')) pi += (expr.match(/\?/g) || []).length;
    }
    return pi;
  }
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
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
    if (s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) return [[]];
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) return [[]];
    if (s.startsWith('SELECT id, name, stored_name, mime, size, created_at FROM chat_sounds')) return [[]];
    if (s.includes('FROM chat_admin_users') && s.startsWith('SELECT')) {
      return [st.agents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('UPDATE chat_admin_users SET')) {
      const setClause = s.slice('UPDATE chat_admin_users SET'.length).split(/ WHERE /i)[0];
      let affected = 0;
      for (const row of st.agents) {
        const probe = { ...row };
        const used = applySet(probe, setClause, p);
        if (String(row.id) === String(p[used])) { Object.assign(row, probe); affected++; }
      }
      return [{ affectedRows: affected }];
    }
    if (s.includes('FROM chat_conversations')) return [[]];
    if (s.includes('FROM chat_messages')) return [[]];
    return [[], []];
  }
  return { query, st };
}

async function main() {
  const db = makeDb();
  const ownerHash = await bcrypt.hash('owner-pass-123', 10);
  const agentHash = await bcrypt.hash('agent-pass-123', 10);
  const managerHash = await bcrypt.hash('manager-pass-123', 10);
  db.st.agents.push(
    { id: 1, email: 'owner@example.com', password: ownerHash, name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, avatar_name: null },
    { id: 2, email: 'agent@example.com', password: agentHash, name: 'Agent', is_active: 1, is_owner: 0, shop_managed: 0, avatar_name: null },
  );
  // Shop sign-in with chats.manage but NO chat agent row.
  const shopDb = {
    async query(sql, params) {
      const s = String(sql);
      if (s.includes('FROM admins')) {
        return [params[0] === 'manager@example.com'
          ? [{ id: 7, email: 'manager@example.com', password: managerHash, role: 'manager', role_id: null, display_name: 'Manager' }]
          : []];
      }
      if (s.includes('FROM roles')) return [[]];
      return [[]];
    },
  };

  const { createApp } = require('../chat-service/server');
  const app = createApp(db, {
    serviceSecret: 'test-secret', sessionSecret: 'test-session',
    shopDb, uploadDir,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  function client() {
    let cookie = '';
    async function req(method, urlPath, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      if (cookie) headers.Cookie = cookie;
      let body;
      if (o.form) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(o.form).toString();
      } else if (o.raw) {
        body = o.raw;
        if (o.contentType) headers['Content-Type'] = o.contentType;
      }
      const res = await fetch(base + urlPath, { method, headers, body, redirect: 'manual' });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const text = await res.text();
      return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
    }
    return { req };
  }
  const csrfOf = (html) => {
    const m = html.match(/name="_csrf" value="([^"]+)"/);
    return m ? m[1] : null;
  };
  async function login(c, email, password) {
    const page = await c.req('GET', '/admin/login');
    return c.req('POST', '/admin/login', {
      form: { _csrf: csrfOf(page.text), email, password },
    });
  }
  const profile = (c) => c.req('GET', '/admin/profile');
  const errOf = (r) => decodeURIComponent(r.location || '');

  console.log('My Profile link + dedicated page');
  const owner = client();
  let r = await login(owner, 'owner@example.com', 'owner-pass-123');
  check('owner Chat Login signs in', r.status === 302 && r.location === '/admin');
  r = await owner.req('GET', '/admin');
  check('profile menu My Profile -> /admin/profile (not Chat Settings)',
    r.text.includes('href="/admin/profile">👤 My Profile')
    && !r.text.includes('href="/admin/settings#agents">👤 My Profile'));
  r = await profile(owner);
  check('profile page renders (200, My Profile title, no Chat Settings)',
    r.status === 200 && r.text.includes('<h1>My Profile</h1>')
    && !r.text.includes('<h1>Chat Settings</h1>'), String(r.status));
  for (const section of ['id="photo"', 'id="name"', 'id="email"', 'id="password"', 'id="two-factor"']) {
    check(`profile section ${section}`, r.text.includes(section));
  }
  check('profile shows current email + change form',
    r.text.includes('Current email: <strong>owner@example.com</strong>')
    && r.text.includes('action="/admin/profile/email"')
    && r.text.includes('Change email'));
  check('profile shows shop-panel Chat Login sync caveat',
    r.text.includes('Chat Login also shown in the shop admin panel')
    && r.text.includes('push that old email'));
  check('profile 2FA card visible with enable form (profile routes)',
    r.text.includes('two-factor authentication (2FA)')
    && r.text.includes('Enable two-factor authentication')
    && r.text.includes('action="/admin/profile/two-factor/start"'));
  check('profile shows 2FA off pill + owner pill',
    r.text.includes('2FA off') && r.text.includes('>Owner</span>'));
  let csrf = csrfOf(r.text);

  console.log('Email change refusals');
  r = await owner.req('POST', '/admin/profile/email', {
    form: { _csrf: csrf, email: 'new-owner@example.com', password: 'wrong-pass' },
  });
  check('wrong password refused, email unchanged',
    errOf(r).includes('password is not correct')
    && db.st.agents[0].email === 'owner@example.com', r.location);
  r = await profile(owner); csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/email', {
    form: { _csrf: csrf, email: 'agent@example.com', password: 'owner-pass-123' },
  });
  check('another agent\'s email refused (duplicate), unchanged',
    errOf(r).includes('already belongs to another chat agent')
    && db.st.agents[0].email === 'owner@example.com', r.location);
  r = await profile(owner); csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/email', {
    form: { _csrf: csrf, email: 'not-an-email', password: 'owner-pass-123' },
  });
  check('invalid email refused, unchanged',
    errOf(r).includes('does not look valid')
    && db.st.agents[0].email === 'owner@example.com', r.location);
  r = await profile(owner); csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/email', {
    form: { _csrf: csrf, email: 'OWNER@example.com', password: 'owner-pass-123' },
  });
  check('same email refused, unchanged',
    errOf(r).includes('already your email')
    && db.st.agents[0].email === 'owner@example.com', r.location);

  console.log('Email change success + login with new email');
  r = await profile(owner); csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/email', {
    form: { _csrf: csrf, email: 'New-Owner@Example.com', password: 'owner-pass-123' },
  });
  check('email change succeeds (normalised lowercase)',
    errOf(r).includes('email was changed to new-owner@example.com')
    && db.st.agents[0].email === 'new-owner@example.com', r.location);
  r = await profile(owner);
  check('session stays signed in, profile shows new email',
    r.status === 200 && r.text.includes('Current email: <strong>new-owner@example.com</strong>'));
  await owner.req('GET', '/admin/logout');
  r = await login(owner, 'owner@example.com', 'owner-pass-123');
  check('old email no longer signs in', !(r.status === 302 && r.location === '/admin'));
  r = await login(owner, 'new-owner@example.com', 'owner-pass-123');
  check('new email signs in with same password',
    r.status === 302 && r.location === '/admin', `${r.status} ${r.location}`);

  console.log('2FA manage from profile');
  r = await profile(owner); csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/two-factor/start', {
    form: { _csrf: csrf, password: 'wrong-pass' },
  });
  check('2FA start wrong password refused (back to profile)',
    errOf(r).includes('/admin/profile?error=')
    && errOf(r).includes('password is not correct'), r.location);
  r = await profile(owner); csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/two-factor/start', {
    form: { _csrf: csrf, password: 'owner-pass-123' },
  });
  check('2FA start redirects to profile#two-factor',
    (r.location || '') === '/admin/profile#two-factor', r.location);
  r = await profile(owner);
  const secret = ((r.text.match(/id="chat-2fa-secret">([A-Z2-7 ]+)</) || [])[1] || '').replace(/\s+/g, '');
  check('profile setup shows secret + confirm form (profile route)',
    secret.length >= 26
    && r.text.includes('action="/admin/profile/two-factor/confirm"'), secret);
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/two-factor/confirm', {
    form: { _csrf: csrf, code: twofa.totp(secret) },
  });
  check('confirm from profile enables 2FA',
    errOf(r).includes('/admin/profile?saved=')
    && Number(db.st.agents[0].two_factor_enabled) === 1, r.location);
  r = await profile(owner);
  const codes = [...r.text.matchAll(/<li><code>(\d{4}-\d{4})<\/code><\/li>/g)].map((m) => m[1]);
  check('backup codes shown once on profile + 2FA on pill',
    codes.length === 10 && r.text.includes('2FA is ON for your account')
    && r.text.includes('2FA on'), String(codes.length));
  r = await owner.req('GET', '/admin/settings#agents');
  check('Agents card keeps 2FA on pill', r.text.includes('2FA on'));
  check('auto-close help states configured time + all-chats scope + call exception',
    r.text.includes('Right now this is set to: 15 minutes')
    && r.text.includes('whether an agent joined or not')
    && r.text.includes('All chats (default)')
    && r.text.includes('Only agent-replied')
    && r.text.includes('only exception is a call in progress'));
  check('Settings > Security still renders with settings routes',
    r.text.includes('data-settings-panel="security"')
    && r.text.includes('action="/admin/settings/security/two-factor/disable"'));
  // Regenerate + disable from profile
  r = await profile(owner); csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/two-factor/backup-codes/regenerate', {
    form: { _csrf: csrf, password: 'owner-pass-123', code: twofa.totp(secret) },
  });
  check('regenerate backup codes from profile ok',
    errOf(r).includes('/admin/profile?saved='), r.location);
  r = await profile(owner);
  const codes2 = [...r.text.matchAll(/<li><code>(\d{4}-\d{4})<\/code><\/li>/g)].map((m) => m[1]);
  check('regenerated codes shown on profile', codes2.length === 10 && !codes2.includes(codes[0]));
  csrf = csrfOf(r.text);
  r = await owner.req('POST', '/admin/profile/two-factor/disable', {
    form: { _csrf: csrf, password: 'owner-pass-123', code: twofa.totp(secret), confirm_disable: '1' },
  });
  check('disable 2FA from profile turns off',
    Number(db.st.agents[0].two_factor_enabled) === 0
    && !db.st.agents[0].two_factor_secret, r.location);

  console.log('Agent profile: name, password, photo');
  const agent = client();
  r = await login(agent, 'agent@example.com', 'agent-pass-123');
  check('agent signs in', r.status === 302);
  r = await profile(agent);
  check('agent profile shows own email, no shop caveat',
    r.text.includes('Current email: <strong>agent@example.com</strong>')
    && !r.text.includes('Chat Login also shown in the shop admin panel'));
  csrf = csrfOf(r.text);
  r = await agent.req('POST', '/admin/profile/name', {
    form: { _csrf: csrf, name: 'Rahim Uddin' },
  });
  check('agent name change saved', db.st.agents[1].name === 'Rahim Uddin', r.location);
  r = await profile(agent); csrf = csrfOf(r.text);
  r = await agent.req('POST', '/admin/profile/password', {
    form: { _csrf: csrf, password: 'agent-pass-123', new_password: 'new-agent-pass-1', new_password_confirm: 'different-1' },
  });
  check('password mismatch refused', errOf(r).includes('do not match'), r.location);
  r = await profile(agent); csrf = csrfOf(r.text);
  r = await agent.req('POST', '/admin/profile/password', {
    form: { _csrf: csrf, password: 'wrong', new_password: 'new-agent-pass-1', new_password_confirm: 'new-agent-pass-1' },
  });
  check('password wrong current refused', errOf(r).includes('current password is not correct'), r.location);
  r = await profile(agent); csrf = csrfOf(r.text);
  r = await agent.req('POST', '/admin/profile/password', {
    form: { _csrf: csrf, password: 'agent-pass-123', new_password: 'new-agent-pass-1', new_password_confirm: 'new-agent-pass-1' },
  });
  check('password change succeeds', errOf(r).includes('password was changed'), r.location);
  // Photo upload from profile redirects back to profile
  r = await profile(agent); csrf = csrfOf(r.text);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7),
  ]);
  const boundary = '----testboundary1234';
  const raw = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="me.png"\r\nContent-Type: image/png\r\n\r\n`),
    png,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  r = await agent.req('POST', `/admin/settings/agents/2/avatar?_csrf=${csrf}&from=profile`,
    { raw, contentType: `multipart/form-data; boundary=${boundary}` });
  check('photo upload from profile returns to profile + saved',
    errOf(r).includes('/admin/profile?saved=') && !!db.st.agents[1].avatar_name, r.location);
  r = await profile(agent);
  check('profile shows uploaded photo + remove form',
    r.text.includes('/avatars/' + db.st.agents[1].avatar_name)
    && r.text.includes('Remove photo'));
  csrf = csrfOf(r.text);
  r = await agent.req('POST', '/admin/settings/agents/2/avatar/remove',
    { form: { _csrf: csrf, from: 'profile' } });
  check('photo remove from profile returns to profile + cleared',
    errOf(r).includes('/admin/profile?saved=') && !db.st.agents[1].avatar_name, r.location);
  await agent.req('GET', '/admin/logout');
  r = await login(agent, 'agent@example.com', 'agent-pass-123');
  check('old agent password no longer signs in', !(r.status === 302 && r.location === '/admin'));
  r = await login(agent, 'agent@example.com', 'new-agent-pass-1');
  check('new agent password signs in', r.status === 302 && r.location === '/admin');

  console.log('Shop-only sign-in profile');
  const manager = client();
  r = await login(manager, 'manager@example.com', 'manager-pass-123');
  check('shop manager signs in', r.status === 302 && r.location === '/admin', `${r.status} ${r.location}`);
  r = await profile(manager);
  check('shop-only profile explains, no dead email/password forms',
    r.status === 200
    && r.text.includes('signed in with your shop admin account')
    && !r.text.includes('action="/admin/profile/email"')
    && r.text.includes('2FA is for chat agent accounts'));
  csrf = csrfOf(r.text);
  r = await manager.req('POST', '/admin/profile/email', {
    form: { _csrf: csrf, email: 'x@example.com', password: 'manager-pass-123' },
  });
  check('shop-only email change refused with clear message',
    errOf(r).includes('chat agent accounts'), r.location);

  console.log('Signed-out profile');
  r = await client().req('GET', '/admin/profile');
  check('signed-out profile redirects to login',
    r.status === 302 && (r.location || '').includes('/admin/login'));

  server.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('FAILURES:', failures.join('; '));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
