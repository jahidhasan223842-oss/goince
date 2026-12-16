// Chat batch 3 (feat/chat-batch3): attachment preview before send
// (widget + console, no caption), maximum per-type caps
// (photo 25 / video 200 / voice 50 / PDF-file 100 MB, equal both
// sides), browser-storage history identity, auto-clear retention
// (default 30 days), auto-close on client inactivity (default 1h,
// joined+replied only), one-card-per-setting Settings.
//
// Run:  node scripts/test-chat-batch3-preview-caps-retention.js
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' \u2014 ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'test-chat-batch3-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-batch3-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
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
      else if (/^NOW\(\)$/i.test(expr)) row[col] = new Date();
      else if (/^NULL$/i.test(expr)) row[col] = null;
      else if (/^'[^']*'$/.test(expr)) row[col] = expr.slice(1, -1);
      else if (/^-?\d+$/.test(expr)) row[col] = Number(expr);
      else if (/^COALESCE\(\?,\s*[a-z_]+\)$/i.test(expr)) { const v = params[pi++]; if (v !== null && v !== undefined) row[col] = v; }
      else if (/^GREATEST\(COALESCE\([a-z_]+,\s*0\),\s*\?\)$/i.test(expr)) { row[col] = Math.max(row[col] || 0, params[pi++] || 0); }
      else if (/^unread_admin \+ 1$/i.test(expr)) row[col] = (row[col] || 0) + 1;
      else if (expr.includes('?')) pi += (expr.match(/\?/g) || []).length;
    }
    return pi;
  }
  function whereMatches(row, sql, params, usedParams) {
    const where = sql.split(/ WHERE /i)[1] || '';
    let pi = usedParams;
    for (const cond of where.split(/ AND /i)) {
      const c = cond.trim();
      let m;
      if ((m = c.match(/^([a-z_]+) = \?$/i))) { if (String(row[m[1]]) !== String(params[pi++])) return false; }
      else if ((m = c.match(/^([a-z_]+) IS NULL$/i))) { if (row[m[1]] !== null && row[m[1]] !== undefined) return false; }
      else if ((m = c.match(/^COALESCE\(([a-z_]+), ''\) = ''$/i))) { if (row[m[1]]) return false; }
      else if ((m = c.match(/^([a-z_]+) = '([^']*)'$/i))) { if (String(row[m[1]] || '') !== m[2]) return false; }
      else if ((m = c.match(/^([a-z_]+) = (\d+)$/i))) { if (Number(row[m[1]] || 0) !== Number(m[2])) return false; }
      else if ((m = c.match(/^([a-z_]+) IN \((.+)\)$/i))) {
        const vals = m[2].split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
        if (!vals.includes(String(row[m[1]] || ''))) return false;
      }
    }
    return true;
  }
  function updateRows(rows, table, s, p) {
    const setClause = s.slice(('UPDATE ' + table + ' SET').length).split(/ WHERE /i)[0];
    let affected = 0;
    for (const row of rows) {
      const probe = { ...row };
      const used = applySet(probe, setClause, p);
      if (whereMatches(row, s, p, used)) { Object.assign(row, probe); affected++; }
    }
    return [{ affectedRows: affected }];
  }
  async function query(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    const p = params || [];
    if (s.includes('INFORMATION_SCHEMA.COLUMNS')) return [[]];
    if (s.startsWith('ALTER TABLE') || s.startsWith('CREATE TABLE')) return [{ affectedRows: 0 }];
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
    if (s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) return [st.canned.map((r) => ({ ...r }))];
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.nextCanned++, title: p[0], body: p[1], sort_order: p[2] };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, question, answer, sort_order, enabled FROM chat_faqs')) return [st.faqs.map((r) => ({ ...r }))];
    if (s.startsWith('SELECT * FROM chat_visitor_profiles WHERE visitor_key = ?')) {
      const row = st.profiles.get(p[0]);
      return [row ? [{ ...row }] : []];
    }
    if (s.startsWith('INSERT INTO chat_visitor_profiles')) {
      st.profiles.set(p[0], {
        visitor_key: p[0], customer_name: p[1], customer_phone: p[2],
        customer_email: p[3], profile_asked: p[4],
      });
      return [{ affectedRows: 1 }];
    }
    if (s.includes('FROM chat_admin_users')) {
      if (s.startsWith('SELECT')) return [st.agents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_admin_users')) {
      const row = { id: st.nextAgent++, email: p[0], password: p[1], created_at: new Date() };
      const lit = s.match(/VALUES \(\?, \?, \?, (\d), (\d), (\d)\)/);
      if (lit) { row.name = p[2]; row.is_active = Number(lit[1]); row.is_owner = Number(lit[2]); row.shop_managed = Number(lit[3]); }
      st.agents.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_admin_users SET')) return updateRows(st.agents, 'chat_admin_users', s, p);
    if (s.startsWith('DELETE FROM chat_admin_users')) { st.agents = []; return [{ affectedRows: 1 }]; }
    if (s.startsWith('SELECT id, name, stored_name, mime, size, created_at FROM chat_sounds')) return [st.sounds.map((r) => ({ ...r }))];
    if (s.startsWith('INSERT INTO chat_sounds')) {
      const row = { id: st.nextSound++, name: p[0], stored_name: p[1], mime: p[2], size: p[3], created_at: new Date() };
      st.sounds.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_sounds')) {
      st.sounds = st.sounds.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.includes('AS last_message') && s.includes('FROM chat_conversations')) {
      return [[...st.conversations]
        .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at))
        .map((c) => {
          const visible = st.messages.filter((m) => m.conversation_id === c.id && m.sender !== 'note' && !m.event_type)
            .sort((a, b) => b.id - a.id);
          const cust = st.messages.filter((m) => m.conversation_id === c.id && m.sender === 'customer');
          return {
            ...c,
            last_message: visible[0] ? visible[0].message : null,
            last_sender: visible[0] ? visible[0].sender : null,
            last_customer_message_id: cust.length ? Math.max(...cust.map((m) => m.id)) : null,
          };
        })];
    }
    if (s.startsWith('SELECT DISTINCT conversation_id FROM chat_messages WHERE message LIKE')) {
      const q = String(p[0]).replace(/%/g, '').toLowerCase();
      const ids = [...new Set(st.messages.filter((m) => m.message.toLowerCase().includes(q)).map((m) => m.conversation_id))];
      return [ids.map((conversation_id) => ({ conversation_id }))];
    }
    if (s.includes('FROM chat_conversations WHERE chat_identifier = ?')) {
      const rows = st.conversations
        .filter((x) => x.chat_identifier === p[0] || (p[1] && x.visitor_key === p[1]))
        .sort((a, b) => b.id - a.id).map((c) => ({ ...c }));
      return [rows];
    }
    if (s.startsWith('SELECT') && s.includes('FROM chat_conversations WHERE id = ?')) {
      const c = st.conversations.find((x) => String(x.id) === String(p[0]));
      return [c ? [{ ...c }] : []];
    }
    if (s.includes('WHERE ip_hash = ? AND blocked = 1')) {
      return [st.conversations.filter((x) => x.ip_hash === p[0] && x.blocked).map((x) => ({ id: x.id }))];
    }
    if (s.startsWith('INSERT INTO chat_conversations (chat_identifier, customer_name, user_id)')) {
      const c = {
        id: st.nextConv++, chat_identifier: p[0], visitor_key: null,
        customer_name: p[1] || 'Guest', user_id: p[2] || null,
        unread_admin: 0, status: 'open', blocked: 0, tags: null, ip_hash: null,
        customer_phone: null, customer_email: null, last_page: null,
        joined_agent_id: null, joined_agent_key: null, joined_by_name: null, joined_at: null,
        csat_rating: null, csat_at: null, resolved_at: null,
        closed_by: null, closed_at: null, closed_by_name: null,
        created_at: new Date(), last_message_at: new Date(),
      };
      st.conversations.push(c); return [{ insertId: c.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_conversations WHERE id = ?')) {
      st.conversations = st.conversations.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_conversations SET')) return updateRows(st.conversations, 'chat_conversations', s, p);
    if (s.includes('COALESCE(SUM(unread_admin), 0)')) {
      return [[{ c: st.conversations.filter((x) => x.status === 'open').reduce((n, x) => n + (x.unread_admin || 0), 0) }]];
    }
    if (s.startsWith('SELECT attachment_name FROM chat_messages')) {
      return [st.messages.filter((m) => String(m.conversation_id) === String(p[0]) && m.attachment_name)
        .map((m) => ({ attachment_name: m.attachment_name }))];
    }
    if (s.startsWith('DELETE FROM chat_messages WHERE conversation_id = ?')) {
      st.messages = st.messages.filter((m) => String(m.conversation_id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.includes('FROM chat_messages WHERE conversation_id = ?')) {
      const rows = st.messages.filter((m) => String(m.conversation_id) === String(p[0]))
        .sort((a, b) => a.id - b.id).map((m) => ({ ...m }));
      if (s.includes('ORDER BY created_at DESC')) return [rows.length ? [rows[rows.length - 1]] : []];
      return [rows];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message, attachment_name')) {
      const m = {
        id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2],
        attachment_name: p[3], attachment_type: p[4], attachment_size: p[5],
        attachment_original: p[6], sender_agent_id: p[7] || null, sender_name: p[8] || null,
        event_type: null, created_at: new Date(),
      };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message, sender_agent_id')) {
      const m = {
        id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2],
        sender_agent_id: p[3], sender_name: p[4], event_type: p[5], created_at: new Date(),
      };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_messages (conversation_id, sender, message)')) {
      const m = { id: st.nextMsg++, conversation_id: Number(p[0]), sender: p[1], message: p[2], created_at: new Date() };
      st.messages.push(m); return [{ insertId: m.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, created_at') && s.includes('FROM chat_conversations')) {
      return [st.conversations.map((c) => ({ ...c }))];
    }
    if (s.startsWith('SELECT conversation_id, sender, created_at FROM chat_messages')) {
      return [st.messages.filter((m) => ['customer', 'admin'].includes(m.sender))
        .map((m) => ({ conversation_id: m.conversation_id, sender: m.sender, created_at: m.created_at }))];
    }
    if (s.startsWith('SELECT id, chat_identifier, visitor_key, ip_hash, blocked, status')) {
      return [st.conversations.filter((c) => ['closed', 'resolved'].includes(c.status || 'open'))
        .map((c) => ({ ...c }))];
    }
    if (s.startsWith('SELECT attachment_name FROM chat_messages WHERE attachment_name IS NOT NULL')) {
      return [st.messages.filter((m) => m.attachment_name)
        .map((m) => ({ attachment_name: m.attachment_name }))];
    }
    if (s.startsWith('INSERT INTO chat_blocked_visitors')) {
      const existing = st.blockedVisitors.find((b) => b.visitor_key === p[0]);
      if (existing) existing.ip_hash = p[1];
      else st.blockedVisitors.push({ id: st.blockedVisitors.length + 1, visitor_key: p[0], ip_hash: p[1] });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_blocked_visitors')) {
      st.blockedVisitors = st.blockedVisitors.filter((b) => b.visitor_key !== p[0]);
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id FROM chat_blocked_visitors')) {
      return [st.blockedVisitors.filter((b) => b.visitor_key === p[0] || (p[1] && b.ip_hash === p[1]))
        .map((b) => ({ id: b.id }))];
    }
    if (s.startsWith("DELETE FROM chat_conversations WHERE id = ? AND status IN")) {
      const before = st.conversations.length;
      st.conversations = st.conversations.filter(
        (x) => !(String(x.id) === String(p[0]) && ['closed', 'resolved'].includes(x.status || 'open')));
      return [{ affectedRows: before - st.conversations.length }];
    }
    if (s.startsWith('SELECT conversation_id, sender, MAX(created_at) AS last_at, UNIX_TIMESTAMP(MAX(created_at)) AS last_unix')) {
      const out = new Map();
      for (const m of st.messages) {
        if (!p.map(String).includes(String(m.conversation_id))) continue;
        if (!['customer', 'admin'].includes(m.sender) || m.event_type) continue;
        const key = m.conversation_id + ':' + m.sender;
        const prev = out.get(key);
        if (!prev || new Date(m.created_at) > new Date(prev.last_at)) {
          out.set(key, { conversation_id: m.conversation_id, sender: m.sender, last_at: m.created_at, last_unix: Math.floor(new Date(m.created_at).getTime() / 1000), db_now_unix: Math.floor(Date.now() / 1000) });
        }
      }
      return [[...out.values()]];
    }
    throw new Error('fake DB: unhandled SQL: ' + s);
  }
  return { state: st, query, execute: query };
}

const chatConfig = require('../chat-service/lib/chat-config');
const chatRetention = require('../chat-service/lib/chat-retention');
const { createApp } = require('../chat-service/server');
const shopDb = { query: async () => { throw new Error('no shop db in batch3 test'); } };
shopDb.execute = shopDb.query;

function seedConv(st, over) {
  const c = {
    id: st.nextConv++, chat_identifier: 'a'.repeat(32), visitor_key: 'a'.repeat(32),
    customer_name: 'Guest', user_id: null, unread_admin: 0, status: 'open',
    blocked: 0, tags: null, ip_hash: null, customer_phone: null,
    customer_email: null, last_page: null, joined_agent_id: null,
    joined_agent_key: null, joined_by_name: null, joined_at: null,
    csat_rating: null, csat_at: null, resolved_at: null, closed_by: null,
    closed_at: null, closed_by_name: null,
    created_at: new Date(), last_message_at: new Date(), ...(over || {}),
  };
  st.conversations.push(c);
  return c;
}
function seedMsg(st, convId, sender, message, createdAt, over) {
  const m = {
    id: st.nextMsg++, conversation_id: convId, sender, message,
    event_type: null, created_at: createdAt || new Date(), ...(over || {}),
  };
  st.messages.push(m);
  return m;
}
const daysAgo = (d) => new Date(Date.now() - d * 24 * 60 * 60 * 1000);
const minsAgo = (m) => new Date(Date.now() - m * 60 * 1000);

(async () => {
  // ---------- config: caps / retention / inactivity ----------
  const dflt = chatConfig.sanitizeConfig({});
  check('config defaults: photo 25 / video 200 / voice 50 / file 100 MB',
    dflt.uploadMaxMb === 25 && dflt.videoMaxMb === 200
    && dflt.audioMaxMb === 50 && dflt.fileMaxMb === 100);
  check('config defaults: retention 30 days, auto-close 15 minutes',
    dflt.retentionDays === 30 && dflt.autoCloseMinutes === 15);
  const clamped = chatConfig.sanitizeConfig({
    uploadMaxMb: 999, videoMaxMb: 999, audioMaxMb: 999, fileMaxMb: 999,
    retentionDays: 45, autoCloseMinutes: 45,
  });
  check('config clamps: caps at maximums, bad retention/inactivity fall to defaults',
    clamped.uploadMaxMb === 25 && clamped.videoMaxMb === 200
    && clamped.audioMaxMb === 50 && clamped.fileMaxMb === 100
    && clamped.retentionDays === 30 && clamped.autoCloseMinutes === 15);
  const lowered = chatConfig.sanitizeConfig({
    capsVersion: 2, uploadMaxMb: 5, videoMaxMb: 20, audioMaxMb: 10,
    fileMaxMb: 10, retentionDays: 0, autoCloseMinutes: 0,
  });
  check('config: owner-lowered caps + Forever/Never stick',
    lowered.uploadMaxMb === 5 && lowered.videoMaxMb === 20
    && lowered.retentionDays === 0 && lowered.autoCloseMinutes === 0);
  const legacy = chatConfig.configFromRows([
    { setting_key: 'uploadMaxMb', setting_value: '5' },
    { setting_key: 'videoMaxMb', setting_value: '20' },
  ]);
  check('config migration: pre-batch3 stored caps raised to maximums once',
    legacy.uploadMaxMb === 25 && legacy.videoMaxMb === 200
    && legacy.audioMaxMb === 50 && legacy.fileMaxMb === 100
    && legacy.capsVersion === 2);
  const kept = chatConfig.configFromRows([
    { setting_key: 'capsVersion', setting_value: '2' },
    { setting_key: 'uploadMaxMb', setting_value: '5' },
    { setting_key: 'videoMaxMb', setting_value: '20' },
  ]);
  check('config migration: capsVersion 2 stored caps are respected',
    kept.uploadMaxMb === 5 && kept.videoMaxMb === 20);

  // ---------- source contracts: preview / identity / settings ----------
  const widgetJs = read('public/js/live-chat.js');
  const widgetEjs = read('views/partials/live-chat-widget.ejs');
  const threadEjs = read('chat-service/views/conversation.ejs');
  const settingsEjs = read('chat-service/views/settings.ejs');
  const headEjs = read('chat-service/views/partials/head.ejs');
  const serverJs = read('chat-service/server.js');
  check('preview widget: bar + Send/Cancel + stage, no caption field',
    widgetEjs.includes('id="glc-attach-preview"')
    && widgetEjs.includes('id="glc-attach-send"')
    && widgetEjs.includes('id="glc-attach-cancel"')
    && widgetJs.includes('function stageWidgetFile')
    && !widgetEjs.includes('caption') && !widgetJs.includes('caption ='));
  check('preview console: bar + Send/Cancel + stage, no caption field',
    threadEjs.includes('id="chat-attach-preview"')
    && threadEjs.includes('id="chat-attach-send"')
    && threadEjs.includes('id="chat-attach-cancel"')
    && threadEjs.includes('function stageChatFile')
    && !threadEjs.includes('chat-attach-caption'));
  check('preview: photo img / video player / voice audio + duration both sides',
    widgetJs.includes("document.createElement('img')")
    && widgetJs.includes("document.createElement('video')")
    && widgetJs.includes("document.createElement('audio')")
    && widgetJs.includes('formatAttachDuration')
    && threadEjs.includes("document.createElement('video')")
    && threadEjs.includes("document.createElement('audio')")
    && threadEjs.includes('formatChatAttachDuration'));
  check('identity: localStorage glc-chat-id, cookie expired never read',
    widgetJs.includes("localStorage.getItem('glc-chat-id')")
    && widgetJs.includes("localStorage.setItem('glc-chat-id', id)")
    && widgetJs.includes('goince_chat_id=; max-age=0')
    && !widgetJs.includes('match(/(?:^|;\\s*)goince_chat_id='));
  check('caps: 280mb attach-json parser + exact-limit error text',
    serverJs.includes("express.json({ limit: '280mb' })")
    && serverJs.includes('Maximum size is ')
    && serverJs.includes('MB for photos'));
  check('settings: retention + inactivity selects with defaults labelled',
    settingsEjs.includes('name="retention_days"')
    && settingsEjs.includes('30 days (default)')
    && settingsEjs.includes('name="auto_close_minutes"')
    && settingsEjs.includes('15 minutes (default)')
    && settingsEjs.includes('Never (do not auto-close)'));
  check('settings: one card per setting + subheads + per-cap fields',
    headEjs.includes('.chat-settings section > .chat-field')
    && settingsEjs.includes('chat-settings-subhead')
    && settingsEjs.includes('name="upload_max_mb"')
    && settingsEjs.includes('name="file_max_mb"')
    && settingsEjs.includes('name="audio_max_mb"')
    && settingsEjs.includes('name="video_max_mb"')
    && settingsEjs.includes('Sound for each event'));
  check('settings: browser-history help note present',
    settingsEjs.includes('tied to their own browser storage')
    && settingsEjs.includes('never restored from their IP address'));

  // ---------- retention lib ----------
  {
    const db = makeDb();
    const st = db.state;
    const oldClosed = seedConv(st, { status: 'closed', closed_at: daysAgo(40), chat_identifier: 'b'.repeat(32), visitor_key: 'b'.repeat(32) });
    const recentClosed = seedConv(st, { status: 'closed', closed_at: daysAgo(5), chat_identifier: 'c'.repeat(32), visitor_key: 'c'.repeat(32) });
    const oldOpen = seedConv(st, { status: 'open', created_at: daysAgo(90), chat_identifier: 'd'.repeat(32), visitor_key: 'd'.repeat(32) });
    const oldBlocked = seedConv(st, {
      status: 'closed', closed_at: daysAgo(60), blocked: 1,
      chat_identifier: 'e'.repeat(32), visitor_key: 'e'.repeat(32), ip_hash: 'iphash-blocked',
    });
    const attName = 'a'.repeat(32) + '.jpg';
    fs.writeFileSync(path.join(uploadDir, attName), 'photo-bytes');
    seedMsg(st, oldClosed.id, 'customer', 'old', daysAgo(41),
      { attachment_name: attName, attachment_type: 'image/jpeg' });
    seedMsg(st, recentClosed.id, 'customer', 'recent', daysAgo(6));
    seedMsg(st, oldOpen.id, 'customer', 'still open', daysAgo(90));
    seedMsg(st, oldBlocked.id, 'customer', 'spam', daysAgo(61));
    const orphanOld = 'f'.repeat(32) + '.png';
    const orphanNew = '0'.repeat(32) + '.png';
    fs.writeFileSync(path.join(uploadDir, orphanOld), 'orphan');
    fs.writeFileSync(path.join(uploadDir, orphanNew), 'fresh');
    const oldTime = daysAgo(3);
    fs.utimesSync(path.join(uploadDir, orphanOld), oldTime, oldTime);

    const res = await chatRetention.runRetentionCleanup(
      { db, uploadDir, retentionDays: 30 });
    check('retention: old closed deleted (incl. blocked), recent + open kept',
      res.deleted === 2
      && !st.conversations.some((c) => c.id === oldClosed.id)
      && !st.conversations.some((c) => c.id === oldBlocked.id)
      && st.conversations.some((c) => c.id === recentClosed.id)
      && st.conversations.some((c) => c.id === oldOpen.id),
      JSON.stringify(res));
    check('retention: messages + uploaded file deleted from disk',
      !st.messages.some((m) => m.conversation_id === oldClosed.id)
      && !fs.existsSync(path.join(uploadDir, attName))
      && res.filesDeleted === 1);
    check('retention: block record kept after chat deletion',
      st.blockedVisitors.some((b) => b.visitor_key === 'e'.repeat(32)
        && b.ip_hash === 'iphash-blocked'));
    check('retention: old orphan deleted, fresh orphan kept',
      !fs.existsSync(path.join(uploadDir, orphanOld))
      && fs.existsSync(path.join(uploadDir, orphanNew))
      && res.orphansDeleted === 1);
    const forever = await chatRetention.runRetentionCleanup(
      { db, uploadDir, retentionDays: 0 });
    check('retention: Forever deletes nothing',
      forever.deleted === 0 && forever.skipped === 'forever'
      && st.conversations.some((c) => c.id === recentClosed.id));
    const seven = await chatRetention.runRetentionCleanup(
      { db, uploadDir, retentionDays: 7, now: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) });
    check('retention: 7-day setting respected (recent closed now expired)',
      seven.deleted === 1
      && !st.conversations.some((c) => c.id === recentClosed.id)
      && st.conversations.some((c) => c.id === oldOpen.id));
  }

  // ---------- server: caps enforced + auto-close ----------
  const db = makeDb();
  const st = db.state;
  // Owner-lowered 1 MB caps so enforcement is testable without
  // sending hundreds of MB; defaults are checked via /api/config
  // on a second app below.
  for (const [k, v] of Object.entries({
    capsVersion: 2, uploadMaxMb: 1, videoMaxMb: 1, audioMaxMb: 1, fileMaxMb: 1,
    // autoCloseVersion 2 = the owner explicitly chose 1 hour
    // after the 15-minute-default migration, so 60 sticks here.
    // Scope 'agent' = the previous rule this suite pins; the new
    // default scope 'all' is covered by test-chat-autoclose-all.js.
    retentionDays: 30, autoCloseMinutes: 60, autoCloseVersion: 2,
    autoCloseScope: 'agent',
  })) st.settings.set(k, JSON.stringify(v));
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'batch3-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    disableRetentionTimer: true,
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ident = '1'.repeat(32);
  async function attachJson(fileName, bytes, voice) {
    const res = await fetch(`${base}/api/conversations/${ident}/attach-json`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName, dataBase64: bytes.toString('base64'), voice: !!voice, message: '',
      }),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  }
  try {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(1024 * 1024, 1)]);
    let r = await attachJson('big.png', png);
    check('caps: photo over cap refused with exact limit',
      r.status === 413 && /That photo is too large\. Maximum size is 1 MB\./.test(r.json.error || ''),
      r.status + ' ' + JSON.stringify(r.json));
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypisom'), Buffer.alloc(1024 * 1024, 2)]);
    r = await attachJson('big.mp4', mp4);
    check('caps: video over cap refused with exact limit',
      r.status === 413 && /That video is too large\. Maximum size is 1 MB\./.test(r.json.error || ''),
      r.status + ' ' + JSON.stringify(r.json));
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(1024 * 1024, 3)]);
    r = await attachJson('voice-note.ogg', ogg, true);
    check('caps: voice over cap refused with exact limit',
      r.status === 413 && /That voice note is too large\. Maximum size is 1 MB\./.test(r.json.error || ''),
      r.status + ' ' + JSON.stringify(r.json));
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(1024 * 1024, 4)]);
    r = await attachJson('big.pdf', pdf);
    check('caps: PDF over cap refused with exact limit',
      r.status === 413 && /That file is too large\. Maximum size is 1 MB\./.test(r.json.error || ''),
      r.status + ' ' + JSON.stringify(r.json));
    r = await attachJson('small.png', png.slice(0, 2048));
    check('caps: photo under cap accepted', r.status === 201, String(r.status));

    // Auto-close (scope 'agent', the previous rule):
    // joined+replied+client silent closes; others not.
    const waiting = seedConv(st, {
      chat_identifier: '2'.repeat(32), visitor_key: '2'.repeat(32),
      joined_agent_key: 'agent:1', joined_by_name: 'Agent',
    });
    seedMsg(st, waiting.id, 'customer', 'help', minsAgo(120));
    seedMsg(st, waiting.id, 'admin', 'sure', minsAgo(90));
    const unjoined = seedConv(st, { chat_identifier: '3'.repeat(32), visitor_key: '3'.repeat(32) });
    seedMsg(st, unjoined.id, 'customer', 'anyone?', minsAgo(300));
    const custLast = seedConv(st, {
      chat_identifier: '4'.repeat(32), visitor_key: '4'.repeat(32),
      joined_agent_key: 'agent:1', joined_by_name: 'Agent',
    });
    seedMsg(st, custLast.id, 'admin', 'hello', minsAgo(200));
    seedMsg(st, custLast.id, 'customer', 'still here', minsAgo(120));
    const closedCount = await app.chatAutoCloseRun(Date.now() + 61 * 1000);
    check('auto-close: waiting-on-client chat closed with exact system message',
      closedCount === 1 && waiting.status === 'closed' && waiting.closed_by === 'auto'
      && st.messages.some((m) => m.conversation_id === waiting.id
        && m.sender === 'system'
        && m.message === 'Chat closed automatically due to inactivity'),
      closedCount + '/' + waiting.status);
    check('auto-close: unjoined and customer-spoke-last chats stay open',
      unjoined.status === 'open' && custLast.status === 'open');
    // Reopen still works after auto-close (route-level covered in
    // batch2/attach suites; here the closed row is reopenable
    // shape: status closed, not deleted).
    check('auto-close: closed chat remains for History/reopen',
      st.conversations.some((c) => c.id === waiting.id && c.status === 'closed'));
    // Regression (owner report "20 minite par hole o chat close
    // hocce na", live setting 1 hour): the timer counts from the
    // AGENT's last reply. Customer wrote 2h ago, agent replied
    // 20 minutes ago -> still open (a full hour must pass). Agent
    // replied 61 minutes ago with no customer answer -> closes.
    const recentReply = seedConv(st, {
      chat_identifier: '5'.repeat(32), visitor_key: '5'.repeat(32),
      joined_agent_key: 'agent:1', joined_by_name: 'Agent',
    });
    seedMsg(st, recentReply.id, 'customer', 'price?', minsAgo(120));
    seedMsg(st, recentReply.id, 'admin', 'here it is', minsAgo(20));
    const staleReply = seedConv(st, {
      chat_identifier: '6'.repeat(32), visitor_key: '6'.repeat(32),
      joined_agent_key: 'agent:1', joined_by_name: 'Agent',
    });
    seedMsg(st, staleReply.id, 'customer', 'hello?', minsAgo(180));
    seedMsg(st, staleReply.id, 'admin', 'yes, tell me', minsAgo(61));
    const closed2 = await app.chatAutoCloseRun(Date.now() + 122 * 1000);
    check('auto-close: 20m after agent reply (1h setting) stays open',
      recentReply.status === 'open', recentReply.status);
    check('auto-close: 61m after agent reply, no answer, closes + system message',
      closed2 === 1 && staleReply.status === 'closed'
      && staleReply.closed_by === 'auto'
      && st.messages.some((m) => m.conversation_id === staleReply.id
        && m.sender === 'system'
        && m.message === 'Chat closed automatically due to inactivity'),
      closed2 + '/' + staleReply.status);
  } finally {
    server.close();
  }

  // Default caps served to the widget.
  {
    const db2 = makeDb();
    const app2 = createApp(db2, {
      serviceSecret: SECRET, shopDb, sessionSecret: 'batch3-session-2',
      allowedOrigins: ['https://goince.com'], uploadDir,
      disableRetentionTimer: true,
    });
    const server2 = await new Promise((resolve) => {
      const srv = app2.listen(0, '127.0.0.1', () => resolve(srv));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server2.address().port}/api/config`);
      const json = await res.json();
      check('caps: /api/config serves photo 25 / video 200 / voice 50 / file 100',
        json.config.photoMaxMb === 25 && json.config.videoMaxMb === 200
        && json.config.audioMaxMb === 50 && json.config.fileMaxMb === 100,
        JSON.stringify(json.config));
    } finally { server2.close(); }
  }

  // ---------- widget jsdom: identity + preview ----------
  {
    const html = widgetEjs.replace(/<%[\s\S]*?%>/g, 'https://expert.goince.com');
    function bootWidget(cookieId) {
      const dom = new JSDOM('<!DOCTYPE html><body>' + html + '</body>',
        { url: 'https://goince.com/', runScripts: 'outside-only', pretendToBeVisual: true });
      const w = dom.window;
      if (cookieId) w.document.cookie = 'goince_chat_id=' + cookieId + '; path=/';
      const calls = [];
      w.fetch = (url, opts) => {
        calls.push({ url: String(url), body: opts && opts.body });
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => (String(url).includes('/api/config')
            ? { ok: true, config: { uploadsEnabled: true, greeting: 'Hi' } }
            : String(url).includes('/attach-json')
              ? { ok: true, message: { id: 99, sender: 'customer', message: '', created_at: new Date().toISOString() } }
              : { messages: [], status: 'open', profile: null }),
        });
      };
      w.URL.createObjectURL = () => 'blob:preview';
      w.URL.revokeObjectURL = () => {};
      w.eval(widgetJs);
      return { dom, w, calls };
    }
    const first = bootWidget(null);
    await sleep(30);
    const id1 = first.w.localStorage.getItem('glc-chat-id');
    check('identity: identifier stored in localStorage',
      /^[a-f0-9]{32}$/.test(id1 || ''), String(id1));
    first.dom.window.close();
    // Storage cleared, but a legacy cookie with the old id remains:
    // identity must NOT be restored from the cookie.
    const second = bootWidget(id1);
    await sleep(30);
    const id2 = second.w.localStorage.getItem('glc-chat-id');
    check('identity: clearing storage = new identity, cookie does not restore',
      /^[a-f0-9]{32}$/.test(id2 || '') && id2 !== id1, id1 + ' -> ' + id2);
    const w = second.w;
    // Photo preview + Cancel sends nothing.
    const input = w.document.getElementById('glc-attach-input');
    const photo = new w.File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [photo], configurable: true });
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    await sleep(20);
    const bar = w.document.getElementById('glc-attach-preview');
    check('preview jsdom: photo thumbnail + Send/Cancel shown, nothing sent',
      !bar.hidden && !!bar.querySelector('img')
      && !!w.document.getElementById('glc-attach-send')
      && !!w.document.getElementById('glc-attach-cancel')
      && !second.calls.some((c) => c.url.includes('/attach-json')));
    w.document.getElementById('glc-attach-cancel').click();
    await sleep(10);
    check('preview jsdom: Cancel hides preview and sends nothing',
      bar.hidden && !second.calls.some((c) => c.url.includes('/attach-json')));
    // Video preview + Send.
    const video = new w.File([new Uint8Array([0, 0, 0, 24])], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [video], configurable: true });
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    await sleep(20);
    check('preview jsdom: video player shown before send',
      !bar.hidden && !!bar.querySelector('video')
      && !second.calls.some((c) => c.url.includes('/attach-json')));
    w.document.getElementById('glc-attach-send').click();
    await sleep(40);
    check('preview jsdom: Send uploads the staged video',
      second.calls.some((c) => c.url.includes('/attach-json')
        && JSON.parse(c.body).fileName === 'clip.mp4') && bar.hidden);
    second.dom.window.close();
  }

  fs.rmSync(uploadDir, { recursive: true, force: true });
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
