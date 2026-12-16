// Chat auto-close 15 minutes (fix/chat-autoclose-15): owner
// report 2026-12-16 "chat did not auto-close after 15 minutes".
// Root causes: the default was 60 minutes (and every Settings
// save stored that 60), idle math parsed MySQL TIMESTAMPs in JS
// (timezone-skewable), and the minute timer lived inside the
// retention-timer block with no boot run. Covers: default 15,
// one-time stored-60 migration (explicit choices kept), close
// at 15m from the agent's last reply under scope 'agent' (the
// previous rule; scope 'all' is the new default and is covered
// by test-chat-autoclose-all.js), never-close cases under that
// scope (unjoined/human-requested, customer spoke last,
// bot-only, active call), typing resetting the idle clock, a
// pending scheduled message NOT blocking (cancelled + note),
// exactly one customer-visible system line, widget poll sees
// closed, diagnostics status.
//
// Run:  node scripts/test-chat-autoclose-15.js
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' \u2014 ' + detail : ''}`); }
}
const SECRET = 'test-chat-autoclose-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-autoclose-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
    calls: [], scheduled: [],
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
    if (s.startsWith('SELECT conversation_id FROM chat_calls')) {
      return [st.calls.filter((c) => p.map(String).includes(String(c.conversation_id))
        && ['ringing', 'accepted'].includes(c.status))
        .map((c) => ({ conversation_id: c.conversation_id }))];
    }
    if (s.startsWith('SELECT conversation_id FROM chat_scheduled_messages')) {
      return [st.scheduled.filter((c) => p.map(String).includes(String(c.conversation_id))
        && c.status === 'pending')
        .map((c) => ({ conversation_id: c.conversation_id }))];
    }
    if (s.startsWith('UPDATE chat_scheduled_messages')) {
      let affected = 0;
      for (const row of st.scheduled) {
        if (String(row.conversation_id) === String(p[0]) && row.status === 'pending') {
          row.status = 'cancelled'; affected++;
        }
      }
      return [{ affectedRows: affected }];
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
  // ---------- config: default + one-time migration ----------
  check('config: auto-close default is 15 minutes',
    chatConfig.sanitizeConfig({}).autoCloseMinutes === 15);
  const rows = (obj) => Object.entries(obj)
    .map(([k, v]) => ({ setting_key: k, setting_value: JSON.stringify(v) }));
  check('migration: stored old-default 60 becomes 15',
    chatConfig.configFromRows(rows({ autoCloseMinutes: 60 })).autoCloseMinutes === 15);
  check('migration: missing value becomes 15',
    chatConfig.configFromRows(rows({})).autoCloseMinutes === 15);
  check('migration: explicit Never (0) is kept',
    chatConfig.configFromRows(rows({ autoCloseMinutes: 0 })).autoCloseMinutes === 0);
  check('migration: explicit 30 / 180 / 1440 are kept',
    [30, 180, 1440].every((m) => chatConfig
      .configFromRows(rows({ autoCloseMinutes: m })).autoCloseMinutes === m));
  check('migration: 60 re-chosen after migration sticks (version stored)',
    chatConfig.configFromRows(rows({ autoCloseMinutes: 60, autoCloseVersion: 2 }))
      .autoCloseMinutes === 60);

  // ---------- server: 15-minute rule ----------
  const db = makeDb();
  const st = db.state;
  // Stored old-default 60 with no version marker: the live-owner
  // shape. The sweep must behave as 15, not 60.
  st.settings.set('capsVersion', '2');
  st.settings.set('autoCloseMinutes', '60');
  // Previous rule (scope 'agent'): this suite pins the 15-minute
  // default/migration and the agent-replied rule. The new
  // default scope 'all' lives in test-chat-autoclose-all.js.
  st.settings.set('autoCloseScope', JSON.stringify('agent'));
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'autoclose-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    disableRetentionTimer: true, disableAutoCloseTimer: true,
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const joined = { joined_agent_key: 'agent:1', joined_by_name: 'Agent' };
  try {
    const idle16 = seedConv(st, {
      chat_identifier: '1'.repeat(32), visitor_key: '1'.repeat(32), ...joined,
    });
    seedMsg(st, idle16.id, 'customer', 'price?', minsAgo(40));
    seedMsg(st, idle16.id, 'admin', 'here it is', minsAgo(16));
    const idle14 = seedConv(st, {
      chat_identifier: '2'.repeat(32), visitor_key: '2'.repeat(32), ...joined,
    });
    seedMsg(st, idle14.id, 'customer', 'price?', minsAgo(40));
    seedMsg(st, idle14.id, 'admin', 'here it is', minsAgo(10));
    const waitingHuman = seedConv(st, {
      chat_identifier: '3'.repeat(32), visitor_key: '3'.repeat(32),
      human_requested: 1,
    });
    seedMsg(st, waitingHuman.id, 'customer', 'anyone?', minsAgo(90));
    const customerLast = seedConv(st, {
      chat_identifier: '4'.repeat(32), visitor_key: '4'.repeat(32), ...joined,
    });
    seedMsg(st, customerLast.id, 'admin', 'hello', minsAgo(90));
    seedMsg(st, customerLast.id, 'customer', 'still here', minsAgo(60));
    const botOnly = seedConv(st, {
      chat_identifier: '5'.repeat(32), visitor_key: '5'.repeat(32),
    });
    seedMsg(st, botOnly.id, 'customer', 'delivery charge?', minsAgo(90));
    seedMsg(st, botOnly.id, 'bot', '60 taka', minsAgo(89));
    const onCall = seedConv(st, {
      chat_identifier: '6'.repeat(32), visitor_key: '6'.repeat(32), ...joined,
    });
    seedMsg(st, onCall.id, 'customer', 'call me', minsAgo(60));
    seedMsg(st, onCall.id, 'admin', 'calling', minsAgo(30));
    st.calls.push({ conversation_id: onCall.id, status: 'accepted' });
    const typing = seedConv(st, {
      chat_identifier: '7'.repeat(32), visitor_key: '7'.repeat(32), ...joined,
    });
    seedMsg(st, typing.id, 'customer', 'one moment', minsAgo(60));
    seedMsg(st, typing.id, 'admin', 'sure', minsAgo(30));
    const scheduled = seedConv(st, {
      chat_identifier: '8'.repeat(32), visitor_key: '8'.repeat(32), ...joined,
    });
    seedMsg(st, scheduled.id, 'customer', 'ok', minsAgo(60));
    seedMsg(st, scheduled.id, 'admin', 'follow-up soon', minsAgo(30));
    st.scheduled.push({ conversation_id: scheduled.id, status: 'pending' });

    // Customer is typing right now in the typing chat.
    await fetch(`${base}/api/conversations/${'7'.repeat(32)}/typing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const closed1 = await app.chatAutoCloseRun(Date.now() + 61 * 1000);
    check('sweep: agent replied 16m ago, customer silent -> closed (15m rule, stored 60 migrated)',
      closed1 === 2 && idle16.status === 'closed' && idle16.closed_by === 'auto',
      closed1 + '/' + idle16.status);
    const lines = st.messages.filter((m) => m.conversation_id === idle16.id
      && m.sender === 'system'
      && m.message === 'Chat closed automatically due to inactivity');
    check('sweep: exactly one system line, customer-visible (no event_type)',
      lines.length === 1 && !lines[0].event_type, String(lines.length));
    check('sweep: agent replied 10m ago -> still open',
      idle14.status === 'open', idle14.status);
    check('sweep: unjoined human-requested chat never closes',
      waitingHuman.status === 'open', waitingHuman.status);
    check('sweep: customer spoke last -> still open (waiting on agent)',
      customerLast.status === 'open', customerLast.status);
    check('sweep: bot-only chat (no agent reply) -> still open',
      botOnly.status === 'open', botOnly.status);
    check('sweep: active call -> not closed',
      onCall.status === 'open', onCall.status);
    check('sweep: pending scheduled message does not block -> closed, scheduled cancelled + note',
      scheduled.status === 'closed'
      && st.scheduled.every((x) => x.status === 'cancelled')
      && st.messages.some((m) => m.conversation_id === scheduled.id
        && m.sender === 'note' && /scheduled message.*cancelled/.test(m.message)),
      scheduled.status + '/' + st.scheduled.map((x) => x.status).join(','));
    check('sweep: customer typing right now -> not closed',
      typing.status === 'open', typing.status);

    const status1 = app.chatAutoCloseStatus();
    check('diagnostics: status reports minutes, last sweep, last closed count',
      status1.minutes === 15 && status1.scope === 'agent'
      && status1.lastSweepAt > 0
      && status1.lastClosedCount === 2 && !status1.lastError
      && status1.lastReasons['idle-agent-replied'] === 2
      && status1.lastReasons['skipped-call'] === 1
      && status1.lastReasons['typing-active'] === 1
      && status1.lastReasons['scheduled-cancelled'] === 1,
      JSON.stringify(status1));

    // Widget poll reflects the closed state + the notice.
    const poll = await fetch(`${base}/api/conversations/${'1'.repeat(32)}/messages`);
    const pollJson = await poll.json().catch(() => ({}));
    check('widget poll: sees closed + the inactivity notice',
      pollJson.status === 'closed'
      && (pollJson.messages || []).some(
        (m) => m.message === 'Chat closed automatically due to inactivity'),
      pollJson.status);

    // Typing is activity: it resets the idle clock, so the chat
    // closes only once 15 minutes pass with no activity after
    // the typing ping (not after a short guard).
    const closedMid = await app.chatAutoCloseRun(Date.now() + 183 * 1000);
    check('sweep: 3m after typing ping the chat is still open (typing reset the clock)',
      closedMid === 0 && typing.status === 'open',
      closedMid + '/' + typing.status);
    const closed2 = await app.chatAutoCloseRun(Date.now() + 16 * 60 * 1000);
    // closed2 is 2: the typing chat, plus idle14 whose agent
    // reply is now 26m old with no customer answer.
    check('sweep: 16m after last activity (typing) the idle chat closes',
      closed2 === 2 && typing.status === 'closed' && idle14.status === 'closed',
      closed2 + '/' + typing.status);
    check('sweep: active-call chat still open after later sweeps',
      onCall.status === 'open');
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
