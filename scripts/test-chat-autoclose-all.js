// Chat auto-close, scope 'all' (owner clarification
// 2026-12-16: "whether anyone joins or not, no activity within
// 15 minutes = auto-close. Activity = message/call/typing by
// either side. NO exceptions except active call in progress.").
// Covers: old (1h idle) chats close under the default scope —
// unjoined, bot-only, customer spoke last, human-requested
// (follow-up ticket + task created, deduplicated on repeated
// sweeps/reopen), no-message chats; active call blocks; typing
// resets the idle clock; a pending scheduled message does not
// block (cancelled + internal note); exactly one
// customer-visible system line; widget poll sees closed;
// diagnostics reason counts; scope 'agent' preserves the
// previous agent-replied rule; Settings scope options exist.
//
// Run:  node scripts/test-chat-autoclose-all.js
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
const SECRET = 'test-chat-autoclose-all-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-autoclose-all-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
    calls: [], scheduled: [], tickets: [], activities: [],
    nextTicket: 1, nextActivity: 1,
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
    if (s.includes('AS last_message,') && s.includes('FROM chat_conversations')) {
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
        if (!['customer', 'admin', 'bot'].includes(m.sender) || m.event_type) continue;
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
    if (s.startsWith('SELECT id, UNIX_TIMESTAMP(last_message_at)')) {
      return [st.conversations.filter((c) => p.map(String).includes(String(c.id)))
        .map((c) => ({
          id: c.id,
          last_message_unix: c.last_message_at ? Math.floor(new Date(c.last_message_at).getTime() / 1000) : 0,
          created_unix: c.created_at ? Math.floor(new Date(c.created_at).getTime() / 1000) : 0,
          human_requested_unix: c.human_requested_at ? Math.floor(new Date(c.human_requested_at).getTime() / 1000) : 0,
          db_now_unix: Math.floor(Date.now() / 1000),
        }))];
    }
    if (s.startsWith('SELECT id FROM chat_tickets WHERE conversation_id = ?')) {
      return [st.tickets.filter((t) => String(t.conversation_id) === String(p[0])
        && ['open', 'pending'].includes(t.status))
        .sort((a, b) => b.id - a.id).map((t) => ({ id: t.id }))];
    }
    if (s.startsWith('INSERT INTO chat_tickets')) {
      const row = {
        id: st.nextTicket++, conversation_id: p[0], subject: p[1],
        customer_name: p[2], customer_phone: p[3], customer_email: p[4],
        priority: p[5], status: p[6], department_id: p[7],
        department_name: p[8], source: p[9], created_by_name: p[10],
        created_at: new Date(), updated_at: new Date(),
      };
      st.tickets.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id FROM chat_activities WHERE conversation_id = ?')) {
      return [st.activities.filter((a) => String(a.conversation_id) === String(p[0])
        && a.created_by === 'Auto-close' && !a.done)
        .sort((a, b) => b.id - a.id).map((a) => ({ id: a.id }))];
    }
    if (s.startsWith('INSERT INTO chat_activities')) {
      const row = {
        id: st.nextActivity++, contact_key: p[0], conversation_id: p[1],
        type: p[2], title: p[3], due_at: p[4], created_by: p[5], done: 0,
        created_at: new Date(),
      };
      st.activities.push(row); return [{ insertId: row.id, affectedRows: 1 }];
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
  // ---------- config: scope default + sanitize ----------
  check('config: auto-close scope defaults to all chats',
    chatConfig.sanitizeConfig({}).autoCloseScope === 'all');
  check('config: scope agent is kept, junk falls back to all',
    chatConfig.sanitizeConfig({ autoCloseScope: 'agent' }).autoCloseScope === 'agent'
    && chatConfig.sanitizeConfig({ autoCloseScope: 'everything' }).autoCloseScope === 'all');
  const rows = (obj) => Object.entries(obj)
    .map(([k, v]) => ({ setting_key: k, setting_value: JSON.stringify(v) }));
  check('config: stored config without scope reads as all (new default)',
    chatConfig.configFromRows(rows({ autoCloseMinutes: 15, autoCloseVersion: 2 }))
      .autoCloseScope === 'all');
  const settingsEjs = fs.readFileSync(
    path.join(__dirname, '..', 'chat-service', 'views', 'settings.ejs'), 'utf8');
  check('settings: scope select offers All chats (default) / Only agent-replied',
    settingsEjs.includes('name="auto_close_scope"')
    && settingsEjs.includes('All chats (default)')
    && settingsEjs.includes('Only agent-replied'));
  check('settings: diagnostics show reason counts',
    settingsEjs.includes('human-requested follow-ups created')
    && settingsEjs.includes('skipped for a call in progress')
    && settingsEjs.includes('kept open by typing')
    && settingsEjs.includes('scheduled messages cancelled'));

  // ---------- server: default scope 'all' ----------
  const db = makeDb();
  const st = db.state;
  st.settings.set('capsVersion', '2');
  // No autoCloseMinutes / autoCloseScope stored: defaults must
  // be 15 minutes, all chats.
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'autoclose-all-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    disableRetentionTimer: true, disableAutoCloseTimer: true,
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const joined = { joined_agent_key: 'agent:1', joined_by_name: 'Agent' };
  const old = (m) => ({ created_at: minsAgo(m + 5), last_message_at: minsAgo(m) });
  try {
    const unjoinedOld = seedConv(st, {
      chat_identifier: '1'.repeat(32), visitor_key: '1'.repeat(32), ...old(60),
    });
    seedMsg(st, unjoinedOld.id, 'customer', 'anyone there?', minsAgo(60));
    const botOnly = seedConv(st, {
      chat_identifier: '2'.repeat(32), visitor_key: '2'.repeat(32), ...old(69),
    });
    seedMsg(st, botOnly.id, 'customer', 'delivery charge?', minsAgo(70));
    seedMsg(st, botOnly.id, 'bot', '60 taka', minsAgo(69));
    const customerLast = seedConv(st, {
      chat_identifier: '3'.repeat(32), visitor_key: '3'.repeat(32), ...joined, ...old(60),
    });
    seedMsg(st, customerLast.id, 'admin', 'hello', minsAgo(90));
    seedMsg(st, customerLast.id, 'customer', 'still waiting', minsAgo(60));
    const humanReq = seedConv(st, {
      chat_identifier: '4'.repeat(32), visitor_key: '4'.repeat(32),
      customer_name: 'Rahim', customer_phone: '01814697896',
      human_requested: 1, human_requested_at: minsAgo(60), ...old(60),
    });
    seedMsg(st, humanReq.id, 'customer', 'I need a human please', minsAgo(65));
    const humanExisting = seedConv(st, {
      chat_identifier: '5'.repeat(32), visitor_key: '5'.repeat(32),
      customer_name: 'Karim', human_requested: 1,
      human_requested_at: minsAgo(60), ...old(60),
    });
    seedMsg(st, humanExisting.id, 'customer', 'human please', minsAgo(65));
    st.tickets.push({
      id: st.nextTicket++, conversation_id: humanExisting.id,
      subject: 'Offline message from Karim', status: 'open',
      priority: 'normal', source: 'offline', created_at: minsAgo(60),
    });
    const onCall = seedConv(st, {
      chat_identifier: '6'.repeat(32), visitor_key: '6'.repeat(32), ...old(60),
    });
    seedMsg(st, onCall.id, 'customer', 'calling you', minsAgo(60));
    // Accepted + reconnecting (side silent for hours, never-expire
    // grace): auto-close must still skip this chat.
    st.calls.push({ conversation_id: onCall.id, status: 'accepted' });
    const scheduled = seedConv(st, {
      chat_identifier: '7'.repeat(32), visitor_key: '7'.repeat(32), ...joined, ...old(60),
    });
    seedMsg(st, scheduled.id, 'customer', 'ok', minsAgo(70));
    seedMsg(st, scheduled.id, 'admin', 'follow-up soon', minsAgo(60));
    st.scheduled.push({ conversation_id: scheduled.id, status: 'pending' });
    const typing = seedConv(st, {
      chat_identifier: '8'.repeat(32), visitor_key: '8'.repeat(32), ...old(60),
    });
    seedMsg(st, typing.id, 'customer', 'one moment', minsAgo(60));
    const recent = seedConv(st, {
      chat_identifier: '9'.repeat(32), visitor_key: '9'.repeat(32), ...old(2),
    });
    seedMsg(st, recent.id, 'customer', 'just now', minsAgo(2));
    const noMsgOld = seedConv(st, {
      chat_identifier: 'a'.repeat(32), visitor_key: 'a'.repeat(32), ...old(60),
    });

    // Customer is typing right now in the typing chat: typing
    // is activity and resets its idle clock.
    await fetch(`${base}/api/conversations/${'8'.repeat(32)}/typing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const closed1 = await app.chatAutoCloseRun(Date.now() + 61 * 1000);
    check('all: 1h-idle unjoined chat closes',
      unjoinedOld.status === 'closed' && unjoinedOld.closed_by === 'auto',
      unjoinedOld.status);
    check('all: 1h-idle bot-only chat closes', botOnly.status === 'closed', botOnly.status);
    check('all: customer spoke last 1h ago closes',
      customerLast.status === 'closed', customerLast.status);
    check('all: no-message chat idle 1h closes',
      noMsgOld.status === 'closed', noMsgOld.status);
    check('all: human-requested chat closes + follow-up ticket + task + note',
      humanReq.status === 'closed'
      && st.tickets.filter((t) => t.conversation_id === humanReq.id).length === 1
      && st.tickets.some((t) => t.conversation_id === humanReq.id
        && t.source === 'auto-close' && t.priority === 'high' && t.status === 'open'
        && /Missed human support request: Rahim/.test(t.subject))
      && st.activities.filter((a) => a.conversation_id === humanReq.id
        && a.type === 'task' && a.created_by === 'Auto-close').length === 1
      && st.messages.some((m) => m.conversation_id === humanReq.id
        && m.sender === 'note' && /requested human support/.test(m.message)
        && /Follow-up ticket #\d+/.test(m.message)),
      humanReq.status + '/' + JSON.stringify(st.tickets));
    check('all: human-requested with existing open ticket reuses it (no duplicate)',
      humanExisting.status === 'closed'
      && st.tickets.filter((t) => t.conversation_id === humanExisting.id).length === 1
      && st.activities.filter((a) => a.conversation_id === humanExisting.id).length === 1,
      String(st.tickets.filter((t) => t.conversation_id === humanExisting.id).length));
    check('all: ringing call is the only exception -> stays open',
      onCall.status === 'open', onCall.status);
    check('all: pending scheduled message does not block -> closed, cancelled + note',
      scheduled.status === 'closed'
      && st.scheduled.every((x) => x.status === 'cancelled')
      && st.messages.some((m) => m.conversation_id === scheduled.id
        && m.sender === 'note' && /scheduled message.*cancelled/.test(m.message)),
      scheduled.status);
    check('all: typing right now resets the clock -> stays open',
      typing.status === 'open', typing.status);
    check('all: chat active 2m ago stays open', recent.status === 'open', recent.status);
    check('all: sweep closed exactly the 7 idle chats', closed1 === 7, String(closed1));

    for (const c of [unjoinedOld, botOnly, customerLast, humanReq, scheduled, noMsgOld]) {
      const lines = st.messages.filter((m) => m.conversation_id === c.id
        && m.sender === 'system'
        && m.message === 'Chat closed automatically due to inactivity');
      check('all: exactly one customer-visible system line (chat ' + c.id + ')',
        lines.length === 1 && !lines[0].event_type, String(lines.length));
    }

    const status1 = app.chatAutoCloseStatus();
    check('diagnostics: scope/minutes/last check/closed + reason counts',
      status1.scope === 'all' && status1.minutes === 15
      && status1.lastSweepAt > 0 && status1.lastClosedCount === 7
      && status1.lastReasons['idle-all'] === 7
      && status1.lastReasons['human-requested-followup'] === 2
      && status1.lastReasons['skipped-call'] === 1
      && status1.lastReasons['typing-active'] === 1
      && status1.lastReasons['scheduled-cancelled'] === 1
      && !status1.lastError,
      JSON.stringify(status1));

    // Widget poll reflects the closed state + the notice.
    const poll = await fetch(`${base}/api/conversations/${'1'.repeat(32)}/messages`);
    const pollJson = await poll.json().catch(() => ({}));
    check('widget poll: sees closed + the inactivity notice',
      pollJson.status === 'closed'
      && (pollJson.messages || []).some(
        (m) => m.message === 'Chat closed automatically due to inactivity'),
      pollJson.status);

    // 16 minutes later: typing chat has been idle 16m since the
    // typing ping, recent chat 18m since its message — both
    // close. The reconnecting accepted-call chat still does not.
    const closed2 = await app.chatAutoCloseRun(Date.now() + 16 * 60 * 1000);
    check('all: typing chat closes 15m+ after typing stopped',
      typing.status === 'closed', typing.status);
    check('all: recent chat closes once idle past the limit',
      recent.status === 'closed', recent.status);
    check('all: reconnecting accepted-call chat still open', onCall.status === 'open', onCall.status);
    check('all: second sweep closed exactly 2', closed2 === 2, String(closed2));

    // Dedupe on a reopen + second auto-close of the same missed
    // human request: no second ticket, no second task.
    humanReq.status = 'open';
    humanReq.closed_by = null;
    humanReq.last_message_at = minsAgo(60);
    const closed3 = await app.chatAutoCloseRun(Date.now() + 17 * 60 * 1000);
    check('all: reopened idle human-requested chat closes again, follow-up not duplicated',
      closed3 === 1 && humanReq.status === 'closed'
      && st.tickets.filter((t) => t.conversation_id === humanReq.id).length === 1
      && st.activities.filter((a) => a.conversation_id === humanReq.id).length === 1,
      closed3 + '/' + st.tickets.filter((t) => t.conversation_id === humanReq.id).length);
  } finally {
    server.close();
  }

  // ---------- server: scope 'agent' keeps the previous rule ----------
  const db2 = makeDb();
  const st2 = db2.state;
  st2.settings.set('capsVersion', '2');
  st2.settings.set('autoCloseMinutes', '15');
  st2.settings.set('autoCloseVersion', '2');
  st2.settings.set('autoCloseScope', JSON.stringify('agent'));
  const app2 = createApp(db2, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'autoclose-all-session-2',
    allowedOrigins: ['https://goince.com'], uploadDir,
    disableRetentionTimer: true, disableAutoCloseTimer: true,
  });
  const server2 = await new Promise((resolve) => {
    const srv = app2.listen(0, '127.0.0.1', () => resolve(srv));
  });
  try {
    const unjoined = seedConv(st2, {
      chat_identifier: '1'.repeat(32), visitor_key: '1'.repeat(32), ...old(60),
    });
    seedMsg(st2, unjoined.id, 'customer', 'anyone?', minsAgo(60));
    const custLast = seedConv(st2, {
      chat_identifier: '2'.repeat(32), visitor_key: '2'.repeat(32), ...joined, ...old(60),
    });
    seedMsg(st2, custLast.id, 'admin', 'hello', minsAgo(90));
    seedMsg(st2, custLast.id, 'customer', 'still here', minsAgo(60));
    const waiting = seedConv(st2, {
      chat_identifier: '3'.repeat(32), visitor_key: '3'.repeat(32), ...joined, ...old(60),
    });
    seedMsg(st2, waiting.id, 'customer', 'price?', minsAgo(70));
    seedMsg(st2, waiting.id, 'admin', 'here it is', minsAgo(60));
    const closedAgent = await app2.chatAutoCloseRun(Date.now() + 61 * 1000);
    check('agent scope: unjoined + customer-last stay open, agent-replied idle closes',
      closedAgent === 1 && unjoined.status === 'open'
      && custLast.status === 'open' && waiting.status === 'closed',
      closedAgent + '/' + [unjoined.status, custLast.status, waiting.status].join(','));
    const status2 = app2.chatAutoCloseStatus();
    check('agent scope: diagnostics reason is idle-agent-replied',
      status2.scope === 'agent'
      && status2.lastReasons['idle-agent-replied'] === 1
      && status2.lastReasons['idle-all'] === 0,
      JSON.stringify(status2));
  } finally {
    server2.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
