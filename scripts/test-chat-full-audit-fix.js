// fix/chat-full-audit: regression tests for the full audit pass.
// Static checks for UI/CSS/XSS fixes + real-server behaviour for
// booking validation, public rate limits, bulk/export permission
// gates, secret flash and the professional 404.
//
// Run:  node scripts/test-chat-full-audit-fix.js
'use strict';
process.env.NODE_ENV = 'test';
const fs = require('fs');
const path = require('path');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log('  PASS  ' + name); }
  else { failures.push(name); console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// ---------- call bar must not show when there is no call ----------
const widget = read('public/js/live-chat.js');
const thread = read('chat-service/views/conversation.ejs');
const widgetMarkup = read('views/partials/live-chat-widget.ejs');
function callBlock(src) {
  const a = src.indexOf('// ==== GLC CALL CLIENT START ====');
  const b = src.indexOf('// ==== GLC CALL CLIENT END ====');
  return a < 0 || b < 0 ? '' : src.slice(a, b);
}
check('call client identical in widget + console',
  callBlock(widget) === callBlock(thread) && callBlock(widget).length > 1000);
check('call bar show/hide uses inline display (stale CSS cannot resurrect it)',
  widget.includes("bar.style.display = 'flex';")
  && widget.includes("bar.style.display = 'none';"));
check('idle endWithMessage does not pop the call bar',
  widget.includes('if (wasActive && text) { showCallBar(text, \'info\');'));
check('widget call bar + controls start hidden',
  widgetMarkup.includes('id="glc-call-bar" class="glc-call-bar" hidden style="display:none;"')
  && /id="glc-call-end"[^>]*hidden/.test(widgetMarkup)
  && /id="glc-call-mute"[^>]*hidden/.test(widgetMarkup));
check('console call bar starts display:none (was inline display:flex)',
  thread.includes('id="glc-call-bar" hidden style="display:none;')
  && /id="glc-call-end" hidden/.test(thread));

// ---------- XSS / rendering ----------
check('closed-by JSON in script escapes <',
  thread.includes("JSON.stringify(conversation.closed_by_name || null).replace(/</g,")
  && thread.includes("JSON.stringify(conversation.closed_by || null).replace(/</g,"));
check('console escapeHtml is null-safe (no literal "undefined")',
  thread.includes("String(text == null ? '' : text)"));
const server = read('chat-service/server.js');
check('no unescaped JSON.stringify of user data left in thread script',
  !/<%- JSON\.stringify\([^)]*\) %>/.test(thread));

// ---------- widget booking Bangla + guards ----------
check('booking strings exist in en + bn',
  (widget.match(/bookAppointment:/g) || []).length === 2
  && widget.includes('অ্যাপয়েন্টমেন্ট বুক করুন')
  && !widget.includes("btn.textContent = '📅 Book an appointment'"));
check('booking date cannot be in the past + double-submit guarded',
  widget.includes('date.min =') && widget.includes('if (submit.disabled) return;'));

// ---------- z-index vs WhatsApp float ----------
const css = read('public/css/style.css');
const chatZ = Number((css.match(/#goince-live-chat \{[^}]*z-index: (\d+)/) || [])[1]);
const waZ = Number((css.match(/\.whatsapp-float \{[^}]*z-index: (\d+)/) || [])[1]);
check('chat sits above WhatsApp float (mobile panel not covered)',
  chatZ > waZ, 'chat=' + chatZ + ' whatsapp=' + waZ);

// ---------- server: stub DB + real HTTP ----------
const settings = {
  bookingEnabled: true,
  bookingDays: ['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri'],
  bookingTimes: ['10:00'],
  feedbackEnabled: true,
};
const bookings = [];
const feedbackRows = [];
const kbVotes = [];
const stubDb = {
  async query(sql, params) {
    const s = String(sql);
    if (s.includes('FROM chat_settings')) {
      return [Object.entries(settings).map(([k, v]) => ({
        setting_key: k, setting_value: JSON.stringify(v),
      }))];
    }
    if (s.startsWith('INSERT INTO chat_bookings')) {
      bookings.push(params);
      return [{ insertId: bookings.length, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_feedback (')) {
      feedbackRows.push(params);
      return [{ insertId: feedbackRows.length, affectedRows: 1 }];
    }
    if (s.includes('FROM chat_kb_feedback')) {
      return [kbVotes.filter((v) => v[0] === params[0] && v[2] === params[1])
        .map(() => ({ id: 1 }))];
    }
    if (s.startsWith('INSERT INTO chat_kb_feedback')) {
      kbVotes.push(params);
      return [{ insertId: kbVotes.length, affectedRows: 1 }];
    }
    if (s.includes('FROM chat_feedback')) return [[]];
    return [[], []];
  },
};

async function main() {
  const { createApp } = require('../chat-service/server');
  const app = createApp(stubDb, {
    serviceSecret: 'test-secret', sessionSecret: 'test-session',
    disableRetentionTimer: true,
  });
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  async function req(method, p, body, headers) {
    const res = await fetch(base + p, {
      method, redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* html */ }
    return { status: res.status, text, json, headers: res.headers };
  }
  try {
    // 404 professional
    let r = await req('GET', '/admin/no-such-page');
    check('unknown page: friendly 404, no Express default',
      r.status === 404 && r.text.includes('Page not found')
      && !r.text.includes('Cannot GET'));
    r = await req('GET', '/api/no-such-thing');
    check('unknown API: JSON 404', r.status === 404 && r.json && r.json.ok === false);
    r = await req('GET', '/health');
    check('health still ok', r.status === 200 && r.json.ok === true);

    // booking validation
    const future = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    r = await req('POST', '/api/booking',
      { date: '2020-01-06', time: '10:00', name: 'Rahim', phone: '01712345678' });
    check('booking: past date refused', r.status === 400 && bookings.length === 0,
      r.status + ' ' + r.text.slice(0, 120));
    r = await req('POST', '/api/booking',
      { date: future, time: '10:00', name: '', phone: '' });
    check('booking: missing name/phone refused', r.status === 400 && bookings.length === 0);
    r = await req('POST', '/api/booking',
      { date: future, time: '10:00', name: 'Rahim', phone: '123' });
    check('booking: invalid mobile refused', r.status === 400 && bookings.length === 0);
    r = await req('POST', '/api/booking',
      { date: future, time: '10:00', name: 'Rahim', phone: '01712345678' });
    check('booking: valid booking saved with normalized phone',
      r.status === 200 && r.json.ok === true && bookings.length === 1
      && String(bookings[0][1]).includes('1712345678'),
      r.status + ' ' + r.text.slice(0, 160));

    // help feedback dedup
    const formH = { 'Content-Type': 'application/x-www-form-urlencoded' };
    async function postForm(p, body) {
      const res = await fetch(base + p, {
        method: 'POST', redirect: 'manual', headers: formH, body,
      });
      return { status: res.status, text: await res.text() };
    }
    await postForm('/help/7/feedback', 'helpful=1');
    await postForm('/help/7/feedback', 'helpful=1');
    await postForm('/help/7/feedback', 'helpful=0');
    check('help feedback: one vote per visitor per article', kbVotes.length === 1,
      'votes=' + kbVotes.length);

    // feedback rate limit (5/hour/IP): 7 posts -> at most 5 rows
    for (let i = 0; i < 7; i++) {
      await postForm('/feedback', 'name=A&title=Idea+' + i + '&body=x');
    }
    check('feedback: public posts rate-limited', feedbackRows.length === 5,
      'rows=' + feedbackRows.length);

    // unauthenticated admin + exports still refused (redirect to login)
    r = await req('GET', '/admin/export/chats.json');
    check('exports: unauthenticated refused',
      r.status === 302 && String(r.headers.get('location') || '').includes('/admin/login'));
    check('exports: owner/admin gate in route',
      server.includes("app.get('/admin/export/chats.json', requireAdminUi, requireSettingsUi")
      && server.includes("app.get('/admin/export/contacts.csv', requireAdminUi, requireSettingsUi"));
    check('bulk delete/spam/export joined-or-owner gate',
      server.includes('requireJoinedOrOwner(conv, identity)')
      && server.includes("action !== 'purge'"));
    check('secrets flash via session, never URL',
      !server.includes("inviteCode=' + encodeURIComponent(code)")
      && !server.includes("apiKey=' + encodeURIComponent(key)")
      && server.includes('req.session.apiKeyFlash = key')
      && server.includes('req.session.inviteFlash = { code, email }'));
    check('public widget event/tags/attributes rate-limited',
      server.includes("actionAllowed('widget-event'")
      && server.includes("actionAllowed('widget-tags'")
      && server.includes("actionAllowed('attributes'"));
    check('accept-invite rate-limited',
      server.includes("actionAllowed('accept-invite-ip'"));
  } finally {
    srv.close();
  }
  console.log('\n' + passes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
}
main().catch((err) => { console.error(err); process.exit(1); });
