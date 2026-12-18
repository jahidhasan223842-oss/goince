// Merge duplicate pages/sections (feat/chat-merge-stats-reports-settings):
// Stats merged into Reports (old URL redirects, period preserved),
// duplicate Settings sections/controls merged into one place each
// with all functionality kept, one presence control, one search per
// surface, one call-room copy-link, short hints, gradient contrast
// >= 4.5:1 for white text. Static + render checks, plus live
// redirect / Reports / settings-save through createApp with a stub DB.
//
// Run:  node scripts/test-chat-merge-pages.js
'use strict';
process.env.NODE_ENV = 'test';
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0; let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  PASS  ' + name); }
  else { failed += 1; console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}
const count = (s, sub) => s.split(sub).length - 1;

const server = read('chat-service/server.js');
const settings = read('chat-service/views/settings.ejs');
const reports = read('chat-service/views/reports.ejs');
const head = read('chat-service/views/partials/head.ejs');
const callRoom = read('chat-service/views/call-room.ejs');
const widgetJs = read('public/js/live-chat.js');
const widgetCss = read('public/css/style.css');

// ---------- Stats merged into Reports ----------
check('stats: separate page + menu link gone',
  !fs.existsSync(path.join(root, 'chat-service/views/stats.ejs'))
  && !head.includes('/admin/stats') && !head.includes('Chat Stats'));
check('stats: old URL redirects to Reports preserving period',
  server.includes("app.get('/admin/stats', requireAdminUi")
  && server.includes("'/admin/reports?' + params.toString() + '#stats'"));
check('reports: contains all Stats cards + period tabs + comments',
  ['Chat stats', 'Chats started', 'First response (median', 'First response (average)',
   'First replies within', 'Time to close (median', 'Time to close (average)',
   'Chats with no agent reply yet', 'Customer satisfaction', 'Recent rating comments']
    .every((t) => reports.includes(t))
  && reports.includes('aria-label="Stats period"')
  && reports.includes('&days=<%= d %>#stats'));
check('reports: summary, filters, CSV (incl. stats rows) kept',
  reports.includes('Download CSV') && reports.includes('Missed chats')
  && server.includes("'stats_first_response_median_seconds'")
  && server.includes('async function statsData(days)'));

// ---------- Settings merges ----------
check('settings: one Departments heading (toggle + list together)',
  count(settings, '<h2>Departments</h2>') === 1
  && !settings.includes('<h2>Your departments</h2>')
  && settings.includes('name="departments_enabled"')
  && settings.includes('action="/admin/settings/departments"'));
check('settings: one Knowledge Base heading (toggle + articles together)',
  count(settings, '<h2>Knowledge Base</h2>') === 1
  && !settings.includes('<h2>Help articles</h2>')
  && settings.includes('name="kb_enabled"')
  && settings.includes('action="/admin/settings/kb"'));
check('settings: one Agents heading, sounds stay in Sounds card',
  !settings.includes('Agents &amp; sounds')
  && count(settings, 'data-settings-nav="sounds"') === 1
  && settings.includes('name="ring_sound"') || settings.includes('ring_sound'));
check('settings: one Email notifications section with every email option',
  count(settings, '<h2>Email notifications</h2>') === 1
  && !settings.includes('<h2>Mail Notifications</h2>')
  && !settings.includes('<h2>Weekly roundup email</h2>')
  && !settings.includes('data-settings-nav="mail-notifications"')
  && ['away_alert_enabled', 'alert_email', 'transcript_enabled',
    'weekly_roundup_enabled', 'roundup_email', 'mail_notify_transcript',
    'mail_notify_ticket', 'mail_notify_offline', 'mail_notify_missed']
    .every((f) => settings.includes('name="' + f + '"')));
check('settings: one Chat Widget card holds behaviour/content/profiles',
  count(settings, 'data-settings-nav="chat-widget"') === 1
  && !settings.includes('data-settings-nav="widget-behavior"')
  && !settings.includes('data-settings-nav="widget-content"')
  && !settings.includes('data-settings-nav="widget-profiles"')
  && settings.includes('data-panels="widget,widget-appearance,features,widget-behavior,widget-content,widget-profiles"')
  && settings.includes('data-settings-panel="widget-profiles"'));
check('settings: Overview is summary/links only, no duplicate fields',
  settings.includes('Summary only')
  && !settings.includes('name="property_name"')
  && !settings.includes('name="property_url"')
  && !settings.includes('name="property_language"')
  && !settings.includes('name="ticket_forwarding_email"')
  && count(settings, 'name="property_active"') === 1
  && count(settings, 'name="brand_name"') === 1
  && count(settings, 'name="widget_language"') === 1);
check('settings: duplicate switches gone, canonical ones kept',
  ['visitor_typing_shown', 'file_upload_enabled', 'chat_rating_enabled',
   'email_transcript_enabled', 'attention_enabled', 'attention_text',
   'attention_delay_seconds']
    .every((f) => !settings.includes('name="' + f + '"'))
  && ['typing_preview_enabled', 'uploads_enabled', 'csat_enabled',
    'transcript_enabled', 'proactive_enabled', 'attention_animation']
    .every((f) => settings.includes('name="' + f + '"')));
check('settings: trigger/KB one control each (checkbox, no toggle button)',
  !settings.includes('/toggle">') || !settings.includes("t.enabled ? 'Turn off'")
  && !settings.includes("a.published ? 'Unpublish'")
  && settings.includes('name="enabled"') && settings.includes('name="published"'));
check('settings: 9 essential cards + Advanced collapsed kept',
  (settings.match(/data-essential="1"/g) || []).length === 9
  && settings.includes('id="settings-advanced" hidden'));
check('settings: long wall-of-text hints shortened',
  !settings.includes('Before an agent joins, auto reply answers customer questions from your live website data')
  && !settings.includes('Every event has its own sound — pick from the built-in library')
  && settings.includes('Instant answers from your live shop data'));

// ---------- presence / search / copy-link ----------
check('presence: one control in menubar profile menu, no pill/line duplicates',
  !head.includes('chat-top-pill chat-presence-pill')
  && !head.includes('<span class="chat-presence-line">')
  && count(head, 'action="/admin/presence"') === 1
  && head.includes('Go away (you are Online)'));
check('search: top-bar search hidden where page has its own',
  head.includes("_t !== 'Inbox' && _t !== 'Chat Settings' && _t !== 'Search'")
  && settings.includes('id="settings-search"'));
check('call room: one copy-link button',
  count(callRoom, 'id="copy-link"') === 1 && !callRoom.includes('id="invite-copy"'));
check('widget: one invitation bubble (proactive, animation kept)',
  !widgetJs.includes('scheduleAttention')
  && widgetJs.includes('proactiveCfg.animation')
  && server.includes('attention: { enabled: false'));

// ---------- contrast ----------
function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrastWhite = (hex) => 1.05 / (luminance(hex) + 0.05);
for (const [label, grad] of [
  ['console --mn-grad', (head.match(/--mn-grad: linear-gradient\(90deg, ([^)]+)\)/) || [])[1]],
  ['console --mn-grad-bright', (head.match(/--mn-grad-bright: linear-gradient\(90deg, ([^)]+)\)/) || [])[1]],
  ['widget --glc-neon-grad', (widgetCss.match(/--glc-neon-grad: linear-gradient\(120deg, ([^)]+)\)/) || [])[1]],
]) {
  const stops = (grad || '').match(/#[0-9a-f]{6}/gi) || [];
  check('contrast >=4.5:1 white on ' + label + ' (' + stops.join(' ') + ')',
    stops.length >= 3 && stops.every((h) => contrastWhite(h) >= 4.5),
    stops.map((h) => h + '=' + contrastWhite(h).toFixed(2)).join(' '));
}

// ---------- render: shell search/presence per surface ----------
function renderHead(title) {
  return ejs.render(head, {
    title, adminEmail: 'owner@example.com', adminName: 'Owner',
    isOwner: true, csrfToken: 'tok', presenceOnline: true, unreadCount: 0,
  }, { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
}
check('render Inbox: no top-bar search, one presence control',
  !renderHead('Inbox').includes('id="admin-topbar-search-btn"')
  && count(renderHead('Inbox'), 'action="/admin/presence"') === 1);
check('render Dashboard: top-bar conversation search present',
  renderHead('Dashboard').includes('id="admin-topbar-search-btn"')
  && renderHead('Dashboard').includes('placeholder="Search conversations…"'));
check('render Settings: no top-bar search (settings search is the one)',
  !renderHead('Chat Settings').includes('id="admin-topbar-search-btn"'));

// ---------- live: redirect, reports, settings save ----------
async function live() {
  const { createApp } = require(path.join(root, 'chat-service', 'server.js'));
  const settingsMap = new Map();
  const sessions = new Map();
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
      return [[]];
    },
  };
  db.execute = db.query;
  const app = createApp(db, {
    sessionSecret: 'merge-pages-test', serviceSecret: 'merge-pages-secret',
    shopDb: null, disableRetentionTimer: true, disableScheduledTimer: true,
  });
  const srv = await new Promise((resolve) => {
    const x = app.listen(0, '127.0.0.1', () => resolve(x));
  });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const jar = {};
  async function req(method, pathname, fields) {
    const headers = {};
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    if (cookie) headers.Cookie = cookie;
    let body;
    if (fields) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(fields).toString();
    }
    const res = await fetch(base + pathname, { method, headers, body, redirect: 'manual' });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const pair = c.split(';')[0]; const i = pair.indexOf('=');
      if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
    return { status: res.status, headers: res.headers, text: await res.text() };
  }
  try {
    let r = await req('GET', '/admin/login');
    const csrf = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    r = await req('POST', '/admin/login', { email: 'owner@example.com', password: 'owner-pass', _csrf: csrf || '' });
    check('live: owner login works', r.status === 302, 'status ' + r.status);

    r = await req('GET', '/admin/stats?days=7');
    check('live: /admin/stats?days=7 redirects to Reports keeping period',
      r.status === 302 && String(r.headers.get('location') || '') === '/admin/reports?days=7#stats',
      r.status + ' ' + r.headers.get('location'));
    r = await req('GET', '/admin/stats');
    check('live: /admin/stats defaults to 30 days on Reports',
      String(r.headers.get('location') || '') === '/admin/reports?days=30#stats',
      String(r.headers.get('location')));

    r = await req('GET', '/admin/reports?days=14');
    check('live: Reports renders summary + merged stats (14 days)',
      r.status === 200 && r.text.includes('<h1>Reports</h1>')
      && r.text.includes('Chat stats') && r.text.includes('last 14 days')
      && r.text.includes('First response (median')
      && !r.text.includes('href="/admin/stats"'), 'status ' + r.status);
    r = await req('GET', '/admin/reports?days=7&format=csv');
    check('live: Reports CSV includes stats rows',
      r.status === 200 && r.text.includes('stats_days,7')
      && r.text.includes('stats_chats_started,'), r.text.slice(0, 120));

    r = await req('GET', '/admin/settings');
    check('live: Settings renders merged sections, no duplicates',
      r.status === 200 && r.text.includes('<h2>Email notifications</h2>')
      && !r.text.includes('<h2>Mail Notifications</h2>')
      && !r.text.includes('data-settings-nav="widget-behavior"')
      && !r.text.includes('name="property_name"')
      && r.text.includes('name="mail_notify_ticket"'), 'status ' + r.status);
    const csrf2 = (r.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    // Save merged email + widget fields through the one main form.
    r = await req('POST', '/admin/settings', {
      _csrf: csrf2 || '', main_settings_present: '1',
      greeting: 'Hello', away_message: 'Away', expected_reply: 'soon',
      quick_chips: '', widget_language: 'en',
      proactive_enabled: '1', proactive_message: 'Need help?',
      proactive_product_message: '', proactive_delay_seconds: '9',
      attention_animation: '1',
      uploads_enabled: '1', csat_enabled: '1', transcript_enabled: '1',
      typing_preview_enabled: '1',
      roundup_present: '1', weekly_roundup_enabled: '1',
      roundup_email: 'roundup@example.com',
      mail_notifications_present: '1',
      mail_notify_transcript: 't@example.com', mail_notify_ticket: 'ticket@example.com',
      mail_notify_offline: '', mail_notify_missed: '',
      widget_appearance_present: '1', widget_theme: 'neon',
      widget_theme_color: '#7c3aed', widget_position: 'right',
      widget_country_mode: 'all', widget_countries: '',
      widget_behavior_present: '1', property_active: '1',
      widget_status_enabled: '1', widget_click_action: 'maximize',
    });
    check('live: merged settings form saves (redirect saved)',
      r.status === 302 && String(r.headers.get('location') || '').includes('saved=1'),
      r.status + ' ' + r.headers.get('location'));
    const saved = {}; for (const [k, v] of settingsMap) { try { saved[k] = JSON.parse(v); } catch (e) { saved[k] = v; } }
    check('live: saved values land in config (email/widget/proactive)',
      saved.weeklyRoundupEnabled === true
      && saved.roundupEmail === 'roundup@example.com'
      && saved.mailNotifyTicket === 'ticket@example.com'
      && saved.ticketForwardingEmail === 'ticket@example.com'
      && saved.proactiveEnabled === true
      && saved.attentionEnabled === false
      && saved.propertyActive === true
      && saved.fileUploadEnabled === true
      && saved.chatRatingEnabled === true
      && saved.emailTranscriptEnabled === true
      && saved.visitorTypingShown === true,
      JSON.stringify(saved).slice(0, 300));
  } finally {
    srv.close();
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
live().catch((e) => { console.error(e); process.exit(1); });
