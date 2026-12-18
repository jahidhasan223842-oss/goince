// Live-chat improvements (feat/chat-improvements): smart reply
// suggestions, canned variables, queue position + estimated wait,
// callback requests, CSAT reason chips + report counts, rule-based
// chat summary, scheduled follow-up messages, installable PWA.
//
// Run:  node scripts/test-chat-improvements.js
'use strict';
process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { JSDOM } = require('jsdom');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' \u2014 ' + detail : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'test-chat-improvements-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-improvements-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
    departments: [], departmentAgents: [], triggers: [], tickets: [], ticketReplies: [],
    kbArticles: [], contacts: new Map(), agentMessages: [],
    bans: [], invites: [], kbEvents: [], contactAttributes: [],
    deals: [], activities: [], feedback: [], feedbackVotes: [], automations: [],
    automationRuns: [], organizations: [], segments: [], webhooks: [], apiKeys: [],
    widgetProfiles: [], bookings: [], aliases: [], notificationPrefs: [], agentGroups: [], groupMembers: [], groupMessages: [], customTabs: [], kbFeedback: [], calls: [], callSignals: [], scheduled: [],
    nextDeal: 1, nextActivity: 1, nextFeedback: 1, nextAutomation: 1,
    nextOrg: 1, nextSegment: 1, nextWebhook: 1, nextApiKey: 1, nextProfile: 1, nextBooking: 1, nextAlias: 1, nextGroup: 1, nextGroupMsg: 1, nextTab: 1, nextCall: 1, nextSignal: 1,
    nextBan: 1, nextInvite: 1, nextKbEvent: 1,
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
    nextDept: 1, nextTrigger: 1, nextTicket: 1, nextTicketReply: 1,
    nextKb: 1, nextAgentMsg: 1, nextScheduled: 1,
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
      else if (/^COALESCE\([a-z_]+,\s*\?\)$/i.test(expr)) { const v = params[pi++]; if ((row[col] === null || row[col] === undefined) && v !== null && v !== undefined) row[col] = v; }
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
      else if ((m = c.match(/^([a-z_]+) <= \?$/i))) { if (!(new Date(row[m[1]]) <= new Date(params[pi++])) ) return false; }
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
    if (s.startsWith('SELECT id, title, body, sort_order, shortcut, category FROM chat_quick_replies')
      || s.startsWith('SELECT id, title, body, sort_order, shortcut FROM chat_quick_replies')
      || s.startsWith('SELECT id, title, body, sort_order FROM chat_quick_replies')) {
      return [st.canned.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_quick_replies')) {
      const row = { id: st.nextCanned++, title: p[0], body: p[1], sort_order: p[2], shortcut: p[3] || null };
      st.canned.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_quick_replies SET')) return updateRows(st.canned, 'chat_quick_replies', s, p);
    if (s.startsWith('DELETE FROM chat_quick_replies')) {
      st.canned = st.canned.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_quick_replies')) {
      return [[{ m: st.canned.reduce((m, r) => Math.max(m, r.sort_order || 0), -1) }]];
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
      if (lit) { row.name = p[2]; row.is_active = Number(lit[1]); row.is_owner = Number(lit[2]); row.shop_managed = Number(lit[3]); row.role = p[3] || 'agent'; }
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
    if (s.startsWith('SELECT conversation_id, sender, created_at')) {
      return [st.messages.filter((m) => ['customer', 'admin'].includes(m.sender))
        .map((m) => ({ conversation_id: m.conversation_id, sender: m.sender, created_at: m.created_at, sender_name: m.sender_name || null }))];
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
    // ---- tawk parity tables ----
    if (s.startsWith('SELECT id, name, enabled, sort_order FROM chat_departments')) {
      return [[...st.departments].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT department_id, agent_id FROM chat_department_agents')) {
      return [st.departmentAgents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_departments')) {
      return [[{ m: st.departments.reduce((m, r) => Math.max(m, r.sort_order || 0), -1) }]];
    }
    if (s.startsWith('INSERT INTO chat_departments')) {
      const row = { id: st.nextDept++, name: p[0], enabled: p[1], sort_order: p[2], created_at: new Date(), updated_at: new Date() };
      st.departments.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_departments SET')) return updateRows(st.departments, 'chat_departments', s, p);
    if (s.startsWith('DELETE FROM chat_departments')) {
      st.departments = st.departments.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_department_agents')) {
      st.departmentAgents = st.departmentAgents.filter((x) => String(x.department_id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_department_agents')) {
      st.departmentAgents.push({ department_id: Number(p[0]), agent_id: Number(p[1]) });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, name, condition_type, condition_value, message, enabled, sort_order FROM chat_triggers')) {
      return [[...st.triggers].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_triggers')) {
      return [[{ m: st.triggers.reduce((m, r) => Math.max(m, r.sort_order || 0), -1) }]];
    }
    if (s.startsWith('INSERT INTO chat_triggers')) {
      const row = { id: st.nextTrigger++, name: p[0], condition_type: p[1], condition_value: p[2], message: p[3], enabled: p[4], sort_order: p[5], created_at: new Date(), updated_at: new Date() };
      st.triggers.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_triggers SET')) return updateRows(st.triggers, 'chat_triggers', s, p);
    if (s.startsWith('DELETE FROM chat_triggers')) {
      st.triggers = st.triggers.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith("SELECT id FROM chat_tickets WHERE conversation_id = ? AND source = 'callback'")) {
      return [st.tickets.filter((t) => String(t.conversation_id) === String(p[0])
        && t.source === 'callback' && ['open', 'pending'].includes(t.status))
        .sort((a, b) => b.id - a.id).map((r) => ({ id: r.id }))];
    }
    if (s.startsWith('SELECT * FROM chat_tickets WHERE conversation_id = ?')) {
      return [st.tickets.filter((t) => String(t.conversation_id) === String(p[0])
        && ['open', 'pending'].includes(t.status)).sort((a, b) => b.id - a.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT * FROM chat_tickets WHERE id = ?')) {
      const t = st.tickets.find((x) => String(x.id) === String(p[0]));
      return [t ? [{ ...t }] : []];
    }
    if (s.startsWith('SELECT * FROM chat_tickets ORDER BY')) {
      return [[...st.tickets].sort((a, b) => b.id - a.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_tickets')) {
      const cols = s.match(/INSERT INTO chat_tickets \(([^)]+)\)/)[1].split(',').map((c) => c.trim());
      const row = { id: st.nextTicket++, created_at: new Date(), updated_at: new Date(), resolved_at: null };
      let pi = 0;
      const tokens = (s.split(/VALUES/i)[1] || '').replace(/[()]/g, '').split(',').map((t) => t.trim());
      cols.forEach((col, i) => {
        const tok = tokens[i];
        if (tok === '?') row[col] = p[pi++];
        else if (/^'.*'$/.test(tok || '')) row[col] = tok.slice(1, -1);
        else if (tok === 'NULL') row[col] = null;
        else if (/^\d+$/.test(tok || '')) row[col] = Number(tok);
      });
      st.tickets.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_tickets SET')) {
      const r = updateRows(st.tickets, 'chat_tickets', s, p);
      st.tickets.forEach((t) => { t.updated_at = new Date(); });
      return r;
    }
    if (s.startsWith('INSERT INTO chat_ticket_replies')) {
      const row = { id: st.nextTicketReply++, ticket_id: Number(p[0]), agent_name: p[1], channel: p[2], body: p[3], created_at: new Date() };
      st.ticketReplies.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, ticket_id, agent_name, channel, body, created_at FROM chat_ticket_replies')) {
      return [st.ticketReplies.filter((r) => String(r.ticket_id) === String(p[0])).map((r) => ({ ...r }))];
    }

    // ---- tawk parity PR 2 tables ----
    if (s.startsWith('SELECT id, title, category, body, published') && s.includes('FROM chat_kb_articles')) {
      return [[...st.kbArticles].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT COALESCE(MAX(sort_order), -1) AS m FROM chat_kb_articles')) {
      return [[{ m: st.kbArticles.reduce((m, r) => Math.max(m, r.sort_order || 0), -1) }]];
    }
    if (s.startsWith('INSERT INTO chat_kb_articles')) {
      const row = { id: st.nextKb++, title: p[0], category: p[1], body: p[2], published: p[3], sort_order: p[4], created_at: new Date(), updated_at: new Date() };
      st.kbArticles.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('UPDATE chat_kb_articles SET')) return updateRows(st.kbArticles, 'chat_kb_articles', s, p);
    if (s.startsWith('DELETE FROM chat_kb_articles')) {
      st.kbArticles = st.kbArticles.filter((x) => String(x.id) !== String(p[0]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT contact_key, notes, tags FROM chat_contacts')) {
      return [[...st.contacts.entries()].map(([contact_key, v]) => ({ contact_key, notes: v.notes, tags: v.tags }))];
    }
    if (s.startsWith('INSERT INTO chat_contacts')) {
      st.contacts.set(p[0], { notes: p[1], tags: p[2] });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_agent_messages')) {
      const row = { id: st.nextAgentMsg++, from_key: p[0], from_name: p[1], to_key: p[2], to_name: p[3], body: p[4], read_at: null, created_at: new Date() };
      st.agentMessages.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id FROM chat_agent_messages WHERE to_key = ? AND read_at IS NULL')) {
      return [st.agentMessages.filter((m) => m.to_key === p[0] && !m.read_at).map((m) => ({ id: m.id }))];
    }
    if (s.startsWith('SELECT id, from_key, from_name, to_key, to_name, body, read_at, created_at FROM chat_agent_messages WHERE (from_key')) {
      return [st.agentMessages.filter((m) =>
        (m.from_key === p[0] && m.to_key === p[1]) || (m.from_key === p[2] && m.to_key === p[3]))
        .sort((a, b) => a.id - b.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT id, from_key, from_name, to_key, to_name, body, read_at, created_at FROM chat_agent_messages WHERE from_key')) {
      return [st.agentMessages.filter((m) => m.from_key === p[0] || m.to_key === p[1])
        .sort((a, b) => b.id - a.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('UPDATE chat_agent_messages SET')) return updateRows(st.agentMessages, 'chat_agent_messages', s, p);

    // PR 3 tables
    if (s.startsWith('SELECT id, kind, value, label, created_by, created_at FROM chat_bans')) {
      return [st.bans.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_bans')) {
      const existing = st.bans.find((b) => b.kind === p[0] && b.value === p[1]);
      if (existing) { existing.label = p[2]; return [{ affectedRows: 1 }]; }
      const row = { id: st.nextBan++, kind: p[0], value: p[1], label: p[2], created_by: p[3], created_at: new Date() };
      st.bans.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_bans')) {
      st.bans = st.bans.filter((x) => String(x.id) !== String(p[0])); return [{ affectedRows: 1 }];
    }
    if (s.startsWith("SELECT id FROM chat_bans WHERE (kind = 'visitor'")) {
      return [st.bans.filter((b) => (b.kind === 'visitor' && b.value === p[0]) || (b.kind === 'ip' && b.value === p[1])).map((b) => ({ id: b.id }))];
    }
    if (s.startsWith('SELECT id, email, role, expires_at, used_at, created_at FROM chat_agent_invites')) {
      return [st.invites.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_agent_invites')) {
      const row = { id: st.nextInvite++, email: p[0], code_hash: p[1], role: p[2], expires_at: new Date(Date.now() + 7 * 86400000), used_at: null, created_at: new Date() };
      st.invites.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, role, expires_at, used_at FROM chat_agent_invites')) {
      return [st.invites.filter((i) => i.email === p[0] && i.code_hash === p[1]).map((r) => ({ ...r }))];
    }
    if (s.startsWith('UPDATE chat_agent_invites SET')) return updateRows(st.invites, 'chat_agent_invites', s, p);
    if (s.startsWith('INSERT INTO chat_kb_events')) {
      const row = { id: st.nextKbEvent++, article_id: p[0], kind: p[1], query: p[2], created_at: new Date() };
      st.kbEvents.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT article_id, kind, created_at FROM chat_kb_events')) {
      return [st.kbEvents.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_contact_attributes')) {
      const existing = st.contactAttributes.find((a) => a.contact_key === p[0] && a.attr_key === p[1]);
      if (existing) existing.value = p[2];
      else st.contactAttributes.push({ contact_key: p[0], attr_key: p[1], value: p[2] });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT attr_key, value FROM chat_contact_attributes')) {
      return [st.contactAttributes.filter((a) => a.contact_key === p[0]).map((r) => ({ ...r }))];
    }
    if (s.startsWith('DELETE FROM chat_contact_attributes')) {
      st.contactAttributes = st.contactAttributes.filter((a) => !(a.contact_key === p[0] && a.attr_key === p[1]));
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT conversation_id, sender, created_at FROM chat_messages')) {
      return [st.messages.map((m) => ({ conversation_id: m.conversation_id, sender: m.sender, created_at: m.created_at }))];
    }
    if (s.startsWith('SELECT id, status, created_at FROM chat_tickets')) {
      return [st.tickets.map((t) => ({ id: t.id, status: t.status, created_at: t.created_at }))];
    }

    if (s.startsWith('UPDATE chat_feedback SET votes = votes + 1')) {
      const row = st.feedback.find((f) => String(f.id) === String(p[0]));
      if (row) row.votes = (row.votes || 0) + 1;
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_notification_prefs')) {
      const existing = st.notificationPrefs.find((r) => r.agent_key === p[0] && r.event === p[1]);
      const row = { agent_key: p[0], event: p[1], sound: p[2], preview: p[3], volume: p[4], repeat_count: p[5], desktop: p[6], email: p[7] };
      if (existing) Object.assign(existing, row); else st.notificationPrefs.push(row);
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT event, sound, preview, volume, repeat_count, desktop, email FROM chat_notification_prefs')) {
      return [st.notificationPrefs.filter((r) => r.agent_key === p[0]).map((r) => ({ ...r }))];
    }
    if (s.startsWith('UPDATE chat_contact_attributes SET contact_key')) {
      st.contactAttributes.forEach((a) => { if (a.contact_key === p[1]) a.contact_key = p[0]; });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT conversation_id, COUNT(*) AS n FROM chat_messages')) {
      const counts = {};
      st.messages.forEach((m) => { counts[m.conversation_id] = (counts[m.conversation_id] || 0) + 1; });
      return [Object.keys(counts).map((id) => ({ conversation_id: Number(id), n: counts[id] }))];
    }
    if (s.startsWith('INSERT INTO chat_agent_group_members')) {
      st.groupMembers.push({ group_id: p[0], agent_key: p[1], agent_name: p[2], last_read_id: 0 });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT group_id, agent_key, agent_name, last_read_id FROM chat_agent_group_members')) {
      return [st.groupMembers.map((r) => ({ ...r }))];
    }
    if (s.startsWith('UPDATE chat_agent_group_members SET last_read_id')) {
      const row = st.groupMembers.find((m) => m.group_id === p[1] && m.agent_key === p[2]);
      if (row) row.last_read_id = p[0];
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_agent_group_messages')) {
      const row = { id: st.nextGroupMsg++, group_id: p[0], sender_key: p[1], sender_name: p[2], message: p[3], created_at: new Date() };
      st.groupMessages.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, group_id, sender_key, sender_name, message, created_at FROM chat_agent_group_messages')) {
      let out = st.groupMessages.map((r) => ({ ...r }));
      if (s.includes('WHERE group_id = ?')) out = out.filter((r) => r.group_id === p[0]);
      return [out];
    }
    if (s.startsWith('DELETE FROM chat_contacts')) {
      st.contacts.delete(p[0]); return [{ affectedRows: 1 }];
    }
    if (s.startsWith('DELETE FROM chat_contact_attributes WHERE contact_key = ?') && !s.includes('attr_key')) {
      st.contactAttributes = st.contactAttributes.filter((a) => a.contact_key !== p[0]);
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_kb_feedback')) {
      st.kbFeedback.push({ id: st.kbFeedback.length + 1, article_id: p[0], helpful: p[1], voter_key: p[2] });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_calls')) {
      const row = { id: st.nextCall++, conversation_id: p[0], kind: p[1], status: p[2], started_by: p[3], started_by_name: p[4], started_at: new Date(), answered_at: null, ended_at: null, duration_seconds: 0 };
      st.calls.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT * FROM chat_calls')) {
      // Latest call first (fix/chat-call-audit: poll needs the
      // terminal call too, to deliver reject/end/missed reasons).
      return [st.calls.filter((c) => c.conversation_id === p[0])
        .sort((a, b) => b.id - a.id).map((r) => ({ ...r }))];
    }
    if (s.startsWith('SELECT chat_calls.id')) {
      return [st.calls
        .filter((c) => c.status === 'ringing' && c.started_by === 'customer')
        .map((c) => {
          const conv = st.conversations.find((x) => x.id === c.conversation_id) || {};
          return {
            id: c.id, conversation_id: c.conversation_id, kind: c.kind,
            started_at: c.started_at, customer_name: conv.customer_name,
            joined_agent_key: conv.joined_agent_key || null,
          };
        })];
    }
    if (s.startsWith('UPDATE chat_calls SET')) {
      // Conditional transitions: WHERE id = ? AND status = <prev>.
      if (s.includes("status = 'accepted'")) {
        const row = st.calls.find((c) => String(c.id) === String(p[0]));
        if (!row || row.status !== 'ringing') return [{ affectedRows: 0 }];
        row.status = 'accepted'; row.answered_at = new Date();
        return [{ affectedRows: 1 }];
      }
      const row = st.calls.find((c) => String(c.id) === String(p[2]));
      if (!row || row.status !== p[3]) return [{ affectedRows: 0 }];
      row.status = p[0]; row.ended_at = new Date(); row.duration_seconds = p[1];
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_call_signals')) {
      const row = { id: st.nextSignal++, call_id: p[0], sender: p[1], signal_type: p[2], payload: p[3], created_at: new Date() };
      st.callSignals.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, sender, signal_type, payload FROM chat_call_signals')) {
      return [st.callSignals.filter((r) => r.call_id === p[0] && r.id > p[1]).map((r) => ({ ...r }))];
    }
    if (s.startsWith("SELECT sender FROM chat_call_signals")) {
      const offers = st.callSignals.filter((r) => r.call_id === p[0] && r.signal_type === 'offer');
      const last = offers[offers.length - 1];
      return [last ? [{ sender: last.sender }] : []];
    }
    if (s.startsWith('SELECT sender, MAX(created_at)')) {
      const bySender = {};
      st.callSignals.filter((r) => r.call_id === p[0]).forEach((r) => {
        if (!bySender[r.sender] || r.created_at > bySender[r.sender]) {
          bySender[r.sender] = r.created_at;
        }
      });
      return [Object.entries(bySender).map(([sender, last_at]) => ({ sender, last_at }))];
    }
    // PR 4 generic tables
    const generic = [
      ['chat_deals', st.deals, 'nextDeal'], ['chat_activities', st.activities, 'nextActivity'],
      ['chat_feedback', st.feedback, 'nextFeedback'], ['chat_automations', st.automations, 'nextAutomation'],
      ['chat_organizations', st.organizations, 'nextOrg'], ['chat_segments', st.segments, 'nextSegment'],
      ['chat_webhooks', st.webhooks, 'nextWebhook'], ['chat_api_keys', st.apiKeys, 'nextApiKey'],
      ['chat_widget_profiles', st.widgetProfiles, 'nextProfile'], ['chat_bookings', st.bookings, 'nextBooking'],
      ['chat_agent_aliases', st.aliases, 'nextAlias'],
      ['chat_agent_groups', st.agentGroups, 'nextGroup'],
      ['chat_custom_tabs', st.customTabs, 'nextTab'],
      ['chat_scheduled_messages', st.scheduled, 'nextScheduled'],
    ];
    for (const [table, rows, counter] of generic) {
      if (s.startsWith('INSERT INTO ' + table + ' ')) {
        const cols = s.match(new RegExp('INSERT INTO ' + table + ' \\(([^)]+)\\)'))[1]
          .split(',').map((c) => c.trim());
        const valuesPart = s.split(/VALUES/i)[1] || '';
        const row = { id: st[counter]++, created_at: new Date(), updated_at: new Date() };
        let pi = 0;
        const tokens = valuesPart.replace(/[()]/g, '').split(',').map((t) => t.trim());
        cols.forEach((col, i) => {
          const tok = tokens[i];
          if (tok === '?') row[col] = p[pi++];
          else if (/^\d+$/.test(tok || '')) row[col] = Number(tok);
          else if (/^'.*'$/.test(tok || '')) row[col] = tok.slice(1, -1);
          else if (tok === 'NULL') row[col] = null;
        });
        rows.push(row);
        return [{ insertId: row.id, affectedRows: 1 }];
      }
      if (s.startsWith('SELECT') && (s.includes('FROM ' + table + ' ') || s.endsWith('FROM ' + table))) {
        let out = rows.map((r) => ({ ...r }));
        if (s.includes('WHERE id = ?')) out = out.filter((r) => String(r.id) === String(p[0]));
        if (s.includes('WHERE key_hash = ?')) out = out.filter((r) => r.key_hash === p[0]);
        if (s.includes('WHERE agent_key = ?')) out = out.filter((r) => r.agent_key === p[0]);
        if (s.includes('WHERE conversation_id = ?')) out = out.filter((r) => String(r.conversation_id) === String(p[0]));
        if (s.includes("status = 'pending'")) out = out.filter((r) => r.status === 'pending');
        if (s.includes('send_at <= ?')) out = out.filter((r) => new Date(r.send_at) <= new Date(p[0]));
        if (s.includes('WHERE id = ? AND conversation_id = ?')) {
          out = rows.filter((r) => String(r.id) === String(p[0]) && String(r.conversation_id) === String(p[1])).map((r) => ({ ...r }));
        }
        return [out];
      }
      if (s.startsWith('UPDATE ' + table + ' SET ')) return updateRows(rows, table, s, p);
      if (s.startsWith('DELETE FROM ' + table + ' ')) {
        const kept = rows.filter((x) => String(x.id) !== String(p[0]));
        rows.length = 0; rows.push(...kept);
        return [{ affectedRows: 1 }];
      }
    }
    if (s.startsWith('INSERT INTO chat_feedback_votes')) {
      st.feedbackVotes.push({ feedback_id: p[0], voter_key: p[1] });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT feedback_id FROM chat_feedback_votes')) {
      return [st.feedbackVotes.filter((v) => v.feedback_id === p[0] && v.voter_key === p[1])];
    }
    if (s.startsWith('UPDATE chat_feedback SET votes = votes + 1')) {
      const row = st.feedback.find((f) => String(f.id) === String(p[0]));
      if (row) row.votes = (row.votes || 0) + 1;
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_automation_runs')) {
      st.automationRuns.push({ id: st.automationRuns.length + 1, automation_id: p[0], conversation_id: p[1], result: p[2], created_at: new Date() });
      return [{ affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id FROM chat_automation_runs')) {
      return [st.automationRuns.filter((r) => r.automation_id === p[0] && r.conversation_id === p[1])];
    }
    if (s.startsWith('SELECT id, automation_id, conversation_id, result, created_at FROM chat_automation_runs')) {
      return [st.automationRuns.map((r) => ({ ...r }))];
    }
    if (s.startsWith('INSERT INTO chat_tickets') && s.includes('conversation_id, subject, customer_name, priority')) {
      const row = { id: st.nextTicket++, conversation_id: null, subject: p[0], customer_name: p[1], priority: p[2], status: p[3], source: p[4], created_by_name: p[5], created_at: new Date() };
      st.tickets.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('INSERT INTO chat_tickets') && s.includes('customer_email, priority')) {
      const row = { id: st.nextTicket++, conversation_id: null, subject: p[0], customer_name: p[1], customer_email: p[2], priority: p[3], status: p[4], source: p[5], created_by_name: p[6], created_at: new Date() };
      st.tickets.push(row); return [{ insertId: row.id, affectedRows: 1 }];
    }
    if (s.startsWith('SELECT id, subject, status, conversation_id, created_at FROM chat_tickets')) {
      return [st.tickets.map((t) => ({ ...t }))];
    }
    if (s.startsWith('SELECT contact_key, notes, tags, organization FROM chat_contacts')) {
      return [[...st.contacts.entries()].map(([contact_key, v]) => ({ contact_key, notes: v.notes, tags: v.tags, organization: v.organization }))];
    }
    if (s.startsWith('INSERT INTO chat_contacts (contact_key, organization)')) {
      const existing = st.contacts.get(p[0]) || {};
      st.contacts.set(p[0], { ...existing, organization: p[1] });
      return [{ affectedRows: 1 }];
    }
    throw new Error('fake DB: unhandled SQL: ' + s);
  }
  return { state: st, query, execute: query };
}



const { createApp } = require('../chat-service/server');
const shopDb = { query: async () => { throw new Error('no shop db in improvements test'); } };
shopDb.execute = shopDb.query;

async function boot(db) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'improvements-test-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example',
    knowledgeCacheMs: 1,
    disableRetentionTimer: true,
    disableScheduledTimer: true,
    shopFetch: async (url, opts) => {
      global.__shopCalls = global.__shopCalls || [];
      global.__shopCalls.push({ url, body: JSON.parse(opts.body) });
      if (url.includes('/api/chat/knowledge')) {
        return { ok: true, status: 200, json: async () => ({
          ok: true, shopName: 'Goince',
          products: [{ id: 7, name: 'BINBOND Watch', price: 1250, stock: 9, path: '/product/7' }],
          delivery: { inside: 60, outside: 120, insideMin: 1, insideMax: 3, outsideMin: 3, outsideMax: 6 },
          payment: { cod: true, methods: [{ name: 'bKash', number: '01814697896' }] },
          contact: { phone: '01814697896' },
          returnPolicy: { hours: 24 },
        }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  function makeClient() {
    const jar = {};
    async function req(method, pathname, opts) {
      const o = opts || {};
      const headers = { ...(o.headers || {}) };
      const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(base + pathname, { method, headers, body: o.body, redirect: 'manual' });
      for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        const [pair] = c.split(';');
        const idx = pair.indexOf('=');
        if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
      const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
      return { status: res.status, headers: res.headers, text, json };
    }
    const client = {
      req,
      get: (p, o) => req('GET', p, o),
      postJson: (p, body, o) => req('POST', p, {
        ...(o || {}),
        headers: { 'Content-Type': 'application/json', ...((o && o.headers) || {}) },
        body: JSON.stringify(body),
      }),
      postForm: (p, fields, o) => req('POST', p, {
        ...(o || {}),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...((o && o.headers) || {}) },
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
  return { server, makeClient, app };
}



const chatConfig = require('../chat-service/lib/chat-config');
const chatSchema = require('../chat-service/lib/schema');
const improvements = require('../chat-service/lib/chat-improvements');

(async () => {
  // ---------- unit: variables ----------
  check('variables: all double-brace forms expand',
    improvements.expandVariables(
      'Hi {{customer_name}}, I am {{agent_name}} from {{shop_name}}. Order {{order_id}}, phone {{customer_phone}}, email {{customer_email}}, delivery {{delivery_inside}}/{{delivery_outside}}',
      { customerName: 'Karim', agentName: 'Owner', shopName: 'Goince', orderId: '#1234', customerPhone: '01814697896', customerEmail: 'k@example.com', deliveryInside: 60, deliveryOutside: 120 })
      === 'Hi Karim, I am Owner from Goince. Order 1234, phone 01814697896, email k@example.com, delivery ৳60/৳120');
  check('variables: missing values are honest prompts, unknown names stay visible',
    improvements.expandVariables('{{customer_name}} {{order_id}} {{nope}}', {})
      === 'there [order number] {{nope}}');
  check('variables: single-brace legacy still works through chat-config',
    chatConfig.substituteVariables('Hi {name}, {{customer_name}}, {delivery_inside}',
      { shopName: 'Goince', deliveryInside: 60, deliveryOutside: 120 }, { name: 'Karim' })
      === 'Hi Karim, Karim, ৳60');
  check('variables: latest order id from thread, never invented',
    improvements.latestOrderId([{ sender: 'customer', message: 'amar order 1234 koi?' }], null) === '1234'
    && improvements.latestOrderId([{ sender: 'customer', message: 'hello' }], null) === null);

  // ---------- unit: smart suggestions ----------
  const sug = improvements.buildSuggestions({
    customerText: 'delivery charge koto?',
    botAnswer: { answered: true, intent: 'delivery', text: 'ডেলিভারি চার্জ: ঢাকার ভিতরে ৳60' },
    canned: [
      { title: 'Delivery charge', shortcut: 'delivery', body: 'Delivery is ৳60 inside Dhaka.' },
      { title: 'Greeting', shortcut: 'hello', body: 'Hello there!' },
    ],
    kbArticles: [{ title: 'Delivery information', category: 'Shipping', body: 'Delivery takes 1-3 days inside Dhaka.' }],
    faqs: [{ question: 'Delivery charge?', answer: 'FAQ delivery answer' }],
  });
  check('smart: bot answer first, scored canned/KB/FAQ follow, unrelated dropped',
    sug.length >= 3 && sug[0].source === 'auto-reply'
    && sug.some((x) => x.source === 'saved-reply')
    && !sug.some((x) => x.title === 'Greeting'), JSON.stringify(sug));
  check('smart: duplicate texts de-duplicated',
    improvements.buildSuggestions({
      customerText: 'delivery',
      botAnswer: { answered: true, text: 'Same answer' },
      canned: [{ title: 'Delivery', body: 'Same answer' }],
    }).length === 1);

  // ---------- unit: queue / callback / csat / summary / schedule ----------
  const q = improvements.queueState([{ id: 1 }, { id: 2 }, { id: 3 }], 2, 1);
  check('queue: position, ahead count and capped estimate',
    q.queued && q.position === 2 && q.ahead === 1 && q.estimatedWaitMinutes >= 2
    && improvements.queueState([{ id: 1 }], 9, 1).queued === false);
  check('callback: BD mobile required, preferred time cleaned',
    improvements.cleanCallback({ phone: '123' }, chatConfig.normalizeBdPhone).ok === false
    && improvements.cleanCallback({ phone: '+8801814697896', preferredTime: 'evening' }, chatConfig.normalizeBdPhone).phone === '01814697896');
  check('csat reasons: key must match rating; counts ignore unknown keys',
    improvements.cleanCsatReason('fast_reply', 1) === 'fast_reply'
    && improvements.cleanCsatReason('fast_reply', -1) === null
    && improvements.cleanCsatReason('hacked', 1) === null
    && improvements.csatReasonCounts([
      { csat_rating: 1, csat_reason: 'fast_reply', csat_comment: 'great' },
      { csat_rating: -1, csat_reason: 'slow_reply' },
      { csat_rating: 1, csat_reason: 'bogus' },
    ]).reasons.length === 2);
  const summary = improvements.summarizeConversation(
    { status: 'closed', closed_by: 'customer', tags: 'vip, order', created_at: new Date(Date.now() - 30 * 60000), closed_at: new Date(), csat_rating: 1, csat_reason: 'solved' },
    [
      { sender: 'customer', message: 'delivery charge koto? order 1234', created_at: new Date(Date.now() - 29 * 60000) },
      { sender: 'admin', message: '৳60', created_at: new Date(Date.now() - 25 * 60000) },
      { sender: 'bot', message: 'auto', created_at: new Date(Date.now() - 28 * 60000) },
    ]);
  check('summary: topic, outcome, duration, counts, reason',
    summary.topics.includes('Delivery') && summary.outcome === 'Closed by customer'
    && summary.durationMinutes === 30 && summary.customerMessages === 1
    && summary.csatReason === 'Problem solved', JSON.stringify(summary));
  check('schedule time: past and >30 days refused',
    improvements.cleanScheduleTime(new Date(Date.now() - 60000).toISOString()).ok === false
    && improvements.cleanScheduleTime(new Date(Date.now() + 31 * 86400000).toISOString()).ok === false
    && improvements.cleanScheduleTime(new Date(Date.now() + 3600000).toISOString()).ok === true);
  check('config: improvement toggles default ON, departments stay OFF',
    (() => { const c = chatConfig.sanitizeConfig({});
      return c.smartRepliesEnabled && c.queuePositionEnabled && c.callbackEnabled
        && c.csatReasonsEnabled && c.chatSummaryEnabled && c.scheduledMessagesEnabled
        && c.departmentsEnabled === false; })());
  check('schema: csat_reason + scheduled table statements',
    chatSchema.SCHEMA_STATEMENTS.some((sql) => sql.includes('csat_reason'))
    && chatSchema.SCHEMA_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS chat_scheduled_messages')));


  // ---------- unit: dashboard data (real rows only) ----------
  {
    const t0 = new Date('2026-12-15T10:00:00+06:00');
    const dash = improvements.buildDashboard({
      now: t0, days: 7,
      conversations: [
        { id: 1, customer_name: 'Karim', status: 'open', needs_human: true, unread_admin: 2, created_at: new Date(t0 - 3600000), last_message_at: new Date(t0 - 1800000), human_requested_at: new Date(t0 - 1800000), last_message: 'delivery?' },
        { id: 2, customer_name: 'Rahim', status: 'open', needs_human: true, unread_admin: 0, created_at: new Date(t0 - 7200000), last_message_at: new Date(t0 - 3600000), human_requested_at: new Date(t0 - 3600000), last_message: 'price?' },
        { id: 3, customer_name: 'Old', status: 'closed', needs_human: false, unread_admin: 0, csat_rating: 1, created_at: new Date(t0 - 86400000), last_message_at: new Date(t0 - 80000000), closed_at: new Date(t0 - 3600000) },
        { id: 4, customer_name: 'Yday', status: 'closed', needs_human: false, unread_admin: 0, csat_rating: -1, created_at: new Date(t0 - 90000000), last_message_at: new Date(t0 - 89000000), closed_at: new Date(t0 - 89000000) },
      ],
      messages: [
        { conversation_id: 1, sender: 'customer', created_at: new Date(t0 - 3600000) },
        { conversation_id: 1, sender: 'admin', sender_name: 'Owner', created_at: new Date(t0 - 3300000) },
        { conversation_id: 2, sender: 'customer', created_at: new Date(t0 - 7200000) },
        { conversation_id: 2, sender: 'admin', sender_name: 'Owner', created_at: new Date(t0 - 6600000) },
        { conversation_id: 2, sender: 'admin', sender_name: 'Sales Agent', created_at: new Date(t0 - 6500000) },
      ],
      agents: [
        { name: 'Owner', status: 'online', isYou: true, role: 'admin' },
        { name: 'Sales Agent', status: 'away', role: 'agent' },
      ],
    });
    check('dashboard unit: KPIs from real rows', dash.kpis.waiting === 2 && dash.kpis.open === 2
      && dash.kpis.todayChats === 2 && dash.kpis.yesterdayChats === 2 && dash.kpis.todayTrendPct === 0
      && dash.kpis.unread === 2 && dash.kpis.csatPercent === 50
      && dash.kpis.agentsOnline === 1 && dash.kpis.agentsAway === 1 && dash.kpis.resolvedToday === 1,
      JSON.stringify(dash.kpis));
    check('dashboard unit: first-response median + volume + hourly',
      dash.kpis.firstResponseMedianSeconds === 450 && dash.volume.length === 7
      && dash.volume[6].count === 2 && dash.volumeTotal === 4
      && dash.hourly.reduce((n, h) => n + h.count, 0) === 2,
      JSON.stringify({ fr: dash.kpis.firstResponseMedianSeconds, vol: dash.volume }));
    check('dashboard unit: waiting oldest first with wait, leaderboard ranked',
      dash.waiting[0].name === 'Rahim' && dash.waiting[0].waitMinutes === 60
      && dash.leaderboard[0].name === 'Owner' && dash.leaderboard[0].replies === 2
      && dash.leaderboard[0].status === 'online' && dash.recent.length === 4);
    const empty = improvements.buildDashboard({ now: t0, days: 30, conversations: [], messages: [], agents: [] });
    check('dashboard unit: empty state is honest zeros, no fake trend',
      empty.kpis.todayTrendPct === null && empty.kpis.csatPercent === null
      && empty.kpis.firstResponseMedianSeconds === null && empty.volume.length === 30
      && empty.volumeTotal === 0 && empty.waiting.length === 0 && empty.leaderboard.length === 0);
  }

  // ---------- integration ----------
  const db = makeDb();
  const hash = (pw) => bcrypt.hashSync(pw, 4);
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: hash('owner-pass'), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin' },
    { id: 2, email: 'sales@example.com', password: hash('sales-pass'), name: 'Sales Agent', is_active: 1, is_owner: 0, shop_managed: 0, role: 'agent' });
  db.state.nextAgent = 3;
  db.state.canned.push(
    { id: 1, title: 'Delivery charge', body: 'Hi {{customer_name}}, I am {{agent_name}}. Order {{order_id}} delivery is {{delivery_inside}} inside Dhaka.', sort_order: 0, shortcut: 'delivery', category: 'Delivery' },
    { id: 2, title: 'Greeting', body: 'Hello {{customer_name}}!', sort_order: 1, shortcut: 'hello', category: null });
  db.state.nextCanned = 3;
  db.state.kbArticles.push(
    { id: 1, title: 'Delivery information', category: 'Shipping', body: 'Delivery takes 1-3 days inside Dhaka.', published: 1, is_private: 0, sort_order: 0, created_at: new Date(), updated_at: new Date() });
  db.state.nextKb = 2;
  db.state.faqs.push({ id: 1, question: 'Delivery charge?', answer: 'FAQ: ৳60 inside Dhaka.', sort_order: 0, enabled: 1 });
  db.state.nextFaq = 2;
  const now = Date.now();
  const mkConv = (id, identifier, name, extra) => ({
    id, chat_identifier: identifier, visitor_key: identifier, customer_name: name,
    customer_phone: '01814697896', customer_email: 'k@example.com', user_id: null,
    unread_admin: 1, status: 'open', blocked: 0, tags: 'vip', ip_hash: null,
    joined_agent_id: null, joined_agent_key: null, joined_by_name: null, joined_at: null,
    csat_rating: null, csat_reason: null, csat_comment: null, csat_at: null,
    resolved_at: null, closed_by: null, closed_at: null, closed_by_name: null,
    human_requested: 1, human_requested_at: new Date(now - (10 - id) * 60000),
    bot_handled: 0, bot_failures: 0, department_id: null, department_name: null,
    created_at: new Date(now - 30 * 60000), last_message_at: new Date(now - (10 - id) * 60000),
    ...(extra || {}),
  });
  const idA = 'a'.repeat(32); const idB = 'b'.repeat(32); const idC = 'c'.repeat(32);
  db.state.conversations.push(
    mkConv(1, idA, 'Karim'),
    mkConv(2, idB, 'Rahim'),
    mkConv(3, idC, 'Closed Customer', {
      status: 'closed', closed_by: 'customer', closed_at: new Date(), human_requested: 0,
    }));
  db.state.nextConv = 4;
  db.state.messages.push(
    { id: 1, conversation_id: 1, sender: 'customer', message: 'amar order 1234', created_at: new Date(now - 10 * 60000), event_type: null },
      { id: 2, conversation_id: 1, sender: 'customer', message: 'delivery charge koto?', created_at: new Date(now - 9 * 60000), event_type: null },
    { id: 3, conversation_id: 2, sender: 'customer', message: 'hello, price koto?', created_at: new Date(now - 8 * 60000), event_type: null },
    { id: 4, conversation_id: 3, sender: 'customer', message: 'thanks', created_at: new Date(now - 20 * 60000), event_type: null },
    { id: 5, conversation_id: 3, sender: 'admin', message: 'welcome', sender_name: 'Owner', created_at: new Date(now - 19 * 60000), event_type: null });
  db.state.nextMsg = 6;

  const { server, makeClient, app } = await boot(db);
  try {
    const owner = makeClient(); await owner.login('owner@example.com', 'owner-pass');
    const sales = makeClient(); await sales.login('sales@example.com', 'sales-pass');
    const customer = makeClient();
    let res;

    // PWA
    res = await customer.get('/manifest.webmanifest');
    check('pwa: manifest installable shape',
      res.status === 200 && res.json && res.json.display === 'standalone'
      && res.json.start_url === '/admin' && res.json.icons.length === 2, res.text.slice(0, 160));
    res = await customer.get('/sw.js');
    check('pwa: service worker network-only + offline page, no cache of console',
      res.status === 200 && res.text.includes("addEventListener('fetch'")
      && res.text.includes('You are offline') && !res.text.includes('caches.open'));
    res = await customer.get('/pwa/icon-192.png');
    check('pwa: icon served', res.status === 200
      && String(res.headers.get('content-type')).includes('image/png'));
    res = await customer.get('/pwa/../server.js');
    check('pwa: icon route refuses other files', res.status === 404 || res.status === 400);

    // Queue position on the poll
    res = await customer.get('/api/conversations/' + idA + '/messages');
    check('queue: first waiting customer is position 1',
      res.json && res.json.queue && res.json.queue.queued && res.json.queue.position === 1,
      JSON.stringify(res.json && res.json.queue));
    res = await customer.get('/api/conversations/' + idB + '/messages');
    check('queue: second waiting customer is position 2 with estimate',
      res.json && res.json.queue && res.json.queue.position === 2
      && res.json.queue.ahead === 1 && res.json.queue.estimatedWaitMinutes >= 2,
      JSON.stringify(res.json && res.json.queue));
    res = await customer.get('/api/config');
    check('config: queue/callback/csat-reason flags reach widget',
      res.json && res.json.config.queuePositionEnabled === true
      && res.json.config.callback.enabled === true
      && res.json.config.csatReasonsEnabled === true);

    // Smart replies (agent only)
    res = await customer.get('/admin/conversations/1/smart-replies');
    check('smart: signed-out request refused (redirect to login)',
      res.status === 302 || res.status === 401 || res.status === 403, String(res.status));
    res = await owner.get('/admin/conversations/1/smart-replies');
    const suggestions = (res.json && res.json.suggestions) || [];
    check('smart: bot + saved reply + KB/FAQ suggestions, variables expanded',
      res.status === 200 && suggestions.length >= 2
      && suggestions.some((x) => x.source === 'auto-reply' && /ডেলিভারি চার্জ/.test(x.text))
      && suggestions.some((x) => x.text.includes('Hi Karim, I am Owner. Order 1234')),
      JSON.stringify(suggestions).slice(0, 400));
    check('smart: nothing was sent by asking for suggestions',
      db.state.messages.filter((m) => m.conversation_id === 1).length === 2);

    // Thread page: summary + canned variables + smart/schedule UI
    res = await owner.get('/admin/conversations/1');
    check('thread: summary, smart button, schedule form, expanded canned',
      res.status === 200 && res.text.includes('Chat summary')
      && res.text.includes('chat-smart-btn') && res.text.includes('chat-schedule-form')
      && res.text.includes('Hi Karim, I am Owner. Order 1234')
      && res.text.includes('/manifest.webmanifest')
      && res.text.includes('chat-pwa-install'), res.text.slice(0, 200));

    // Callback: bad phone, good request, duplicate, ticket + task
    res = await customer.postJson('/api/conversations/' + idB + '/callback',
      { name: 'Rahim', phone: '123', preferredTime: 'evening' });
    check('callback: invalid mobile refused', res.status === 400, res.text.slice(0, 160));
    res = await customer.postJson('/api/conversations/' + idB + '/callback',
      { name: 'Rahim', phone: '01814697896', preferredTime: 'evening', note: 'order niye kotha' });
    check('callback: request saved as ticket',
      res.status === 201 && res.json && res.json.ok && res.json.ticketId,
      res.text.slice(0, 200));
    const cbTicket = db.state.tickets.find((t) => t.source === 'callback');
    check('callback: ticket carries phone + preferred time, activity task created',
      !!cbTicket && cbTicket.customer_phone === '01814697896'
      && /Evening/.test(cbTicket.subject)
      && db.state.activities.some((a) => a.type === 'call' && /Call back Rahim/.test(a.title) && a.due_at),
      JSON.stringify({ cbTicket, activities: db.state.activities }).slice(0, 400));
    const ticketCount = db.state.tickets.length;
    res = await customer.postJson('/api/conversations/' + idB + '/callback',
      { name: 'Rahim', phone: '01814697896', preferredTime: 'asap' });
    check('callback: repeat tap returns existing, no duplicate ticket',
      res.status === 200 && res.json.alreadyRequested === true
      && db.state.tickets.length === ticketCount);

    // CSAT reason chips
    res = await customer.postJson('/api/conversations/' + idC + '/csat',
      { rating: 1, reason: 'slow_reply', conversationId: 3 });
    check('csat: reason that does not match rating refused', res.status === 400);
    res = await customer.postJson('/api/conversations/' + idC + '/csat',
      { rating: 1, reason: 'fast_reply', comment: 'Very fast', conversationId: 3 });
    const conv3 = db.state.conversations.find((c) => c.id === 3);
    check('csat: rating + reason + comment saved',
      res.status === 200 && conv3.csat_rating === 1
      && conv3.csat_reason === 'fast_reply' && conv3.csat_comment === 'Very fast',
      JSON.stringify(conv3).slice(0, 300));
    res = await owner.get('/admin/reports');
    check('reports: csat reason + comment counts shown',
      res.status === 200 && res.text.includes('Rating reason: Fast reply')
      && res.text.includes('Rating comments'));
    res = await owner.get('/admin/reports?format=csv');
    check('reports CSV: csat reason rows exported',
      res.status === 200 && res.text.includes('csat_reason_fast_reply,1'));
    res = await owner.get('/admin/stats');
    check('stats merged: old URL redirects, rating reasons in Reports',
      res.status === 302
      && String(res.headers.get('location') || '').includes('/admin/reports?days=30#stats'));

    // Scheduled follow-up: join gate, create, cancel, send sweep
    let csrfRes = await sales.csrf('/admin/conversations/1');
    res = await sales.postJson('/admin/conversations/1/schedule',
      { _csrf: csrfRes.csrf, message: 'follow up', delay_minutes: 60 }, { headers: { Accept: 'application/json' } });
    check('schedule: unjoined agent refused', res.status === 409, res.text.slice(0, 160));
    csrfRes = await owner.csrf('/admin/conversations/1');
    res = await owner.postJson('/admin/conversations/1/join', { _csrf: csrfRes.csrf }, { headers: { Accept: 'application/json' } });
    check('schedule setup: owner joins chat 1', res.status === 200, res.text.slice(0, 160));
    csrfRes = await owner.csrf('/admin/conversations/1');
    res = await owner.postJson('/admin/conversations/1/schedule',
      { _csrf: csrfRes.csrf, message: 'Hi {{customer_name}}, order {{order_id}} update janaben?', delay_minutes: 60 }, { headers: { Accept: 'application/json' } });
    check('schedule: joined agent parks a follow-up',
      res.status === 201 && res.json.scheduled.status === 'pending',
      res.text.slice(0, 200));
    const scheduledId = res.json.scheduled.id;
    csrfRes = await sales.csrf('/admin/conversations/1');
    res = await sales.postJson('/admin/conversations/1/scheduled/' + scheduledId + '/cancel',
      { _csrf: csrfRes.csrf }, { headers: { Accept: 'application/json' } });
    check('schedule: other unjoined agent cannot cancel', res.status === 403);
    csrfRes = await owner.csrf('/admin/conversations/1');
    res = await owner.postJson('/admin/conversations/1/scheduled/' + scheduledId + '/cancel',
      { _csrf: csrfRes.csrf }, { headers: { Accept: 'application/json' } });
    check('schedule: creator cancels before send',
      res.status === 200 && db.state.scheduled.find((x) => x.id === scheduledId).status === 'cancelled');
    // Due row sends via the sweep, variables expanded at send time.
    db.state.scheduled.push({
      id: 99, conversation_id: 1, body: 'Hi {{customer_name}}, order {{order_id}} ready.',
      send_at: new Date(Date.now() - 60000), status: 'pending',
      created_by_key: 'agent:1', created_by_name: 'Owner', created_at: new Date(),
    });
    db.state.nextScheduled = 100;
    const sweep = await app.chatScheduledRun(new Date());
    const sentMsg = db.state.messages.find((m) => m.sender === 'admin' && /order 1234 ready/.test(m.message));
    check('schedule: due message sent once with variables expanded',
      sweep.sent === 1 && !!sentMsg && sentMsg.message.includes('Hi Karim')
      && db.state.scheduled.find((x) => x.id === 99).status === 'sent',
      JSON.stringify({ sweep, sentMsg }).slice(0, 300));
    const sweep2 = await app.chatScheduledRun(new Date());
    check('schedule: second sweep does not resend', sweep2.sent === 0);
    // Closed chat: scheduled row fails honestly, never reopens.
    db.state.scheduled.push({
      id: 100, conversation_id: 3, body: 'should not send',
      send_at: new Date(Date.now() - 60000), status: 'pending',
      created_by_key: 'agent:1', created_by_name: 'Owner', created_at: new Date(),
    });
    const sweep3 = await app.chatScheduledRun(new Date());
    check('schedule: closed chat row fails with reason, chat stays closed',
      sweep3.failed === 1
      && db.state.scheduled.find((x) => x.id === 100).status === 'failed'
      && db.state.conversations.find((c) => c.id === 3).status === 'closed');


    // Dashboard overview (professional redo)
    res = await owner.get('/admin/dashboard');
    check('dashboard: KPI cards, charts, waiting queue with Join, leaderboard, quick actions',
      res.status === 200 && res.text.includes('Dashboard Overview')
      && res.text.includes('Waiting for agent') && res.text.includes('Chats today')
      && res.text.includes('First response') && res.text.includes('Satisfaction')
      && res.text.includes('Agents online') && res.text.includes('Chat volume')
      && res.text.includes('Chats by hour') && res.text.includes('Waiting chats')
      && res.text.includes('Recent chats') && res.text.includes('Agent leaderboard')
      && res.text.includes('Multi-chat') && res.text.includes('dash-chart')
      && /action="\/admin\/conversations\/\d+\/join"/.test(res.text),
      res.text.slice(0, 200));
    res = await owner.get('/admin/dashboard?days=30');
    check('dashboard: 30-day volume toggle renders', res.status === 200
      && res.text.includes('last 30 days') && res.text.includes('aria-current="true">30 days'));
    res = await customer.get('/admin/dashboard');
    check('dashboard: signed-out refused', res.status === 302 || res.status === 401 || res.status === 403);


    // Tidy inbox / filter bars (owner screenshot: cluttered left panel)
    res = await owner.get('/admin');
    check('inbox tidy: clean view tabs, Filters button, exports in menu, panel fields',
      res.status === 200 && res.text.includes('chat-view-row')
      && res.text.includes('⚙ Filters') && res.text.includes('chat-menu-panel')
      && res.text.includes('Export chats') && res.text.includes('chat-filter-panel')
      && res.text.includes('Min messages') && res.text.includes('Apply filters')
      && !res.text.includes('Clear all')
      && !res.text.includes('style="display:flex;gap:6px;flex-wrap:wrap;margin:0 14px 10px;"'),
      res.text.slice(0, 200));
    res = await owner.get('/admin?assign=mine&tag=vip&rating=positive');
    check('inbox tidy: active filter count badge + summary chips',
      res.status === 200 && res.text.includes('chat-filter-badge')
      && res.text.includes('aria-label="3 active filters"')
      && res.text.includes('Tag: vip') && res.text.includes('chat-active-chip'));
    res = await owner.get('/admin/tickets?status=open&mine=1');
    check('tickets tidy: Filters button with badge + panel',
      res.status === 200 && res.text.includes('⚙ Filters')
      && res.text.includes('chat-filter-badge') && res.text.includes('Assigned to me')
      && res.text.includes('Apply filters'));
    res = await owner.get('/admin/reports?agent=Owner');
    check('reports tidy: Filters badge + visible CSV button (no hidden menu)',
      res.status === 200 && res.text.includes('⚙ Filters')
      && res.text.includes('Download CSV')
      && res.text.includes('Show report'));
    res = await owner.get('/admin/contacts');
    check('contacts tidy: segment/org forms collapsed behind a button',
      res.status === 200 && res.text.includes('New segment / organization')
      && res.text.includes('Save segment'));

    // Settings toggles save + take effect
    csrfRes = await owner.csrf('/admin/settings');
    check('settings: improvement toggles rendered',
      csrfRes.page.text.includes('smart_replies_enabled')
      && csrfRes.page.text.includes('queue_position_enabled')
      && csrfRes.page.text.includes('callback_enabled')
      && csrfRes.page.text.includes('{{customer_name}}'));
    res = await owner.postForm('/admin/settings', {
      _csrf: csrfRes.csrf, improvements_present: '1',
      // every toggle unchecked = all off
    });
    check('settings: improvements save accepted', res.status === 302, String(res.status));
    res = await owner.get('/admin/conversations/1/smart-replies');
    check('settings: smart replies off honoured',
      res.json && res.json.enabled === false && res.json.suggestions.length === 0);
    res = await customer.get('/api/conversations/' + idB + '/messages');
    check('settings: queue off honoured on poll',
      res.json && res.json.queue && res.json.queue.enabled === false);
    res = await customer.postJson('/api/conversations/' + idA + '/callback',
      { phone: '01814697896' });
    check('settings: callback off honoured', res.status === 403);
    // Restore defaults for any later checks.
    csrfRes = await owner.csrf('/admin/settings');
    await owner.postForm('/admin/settings', {
      _csrf: csrfRes.csrf, improvements_present: '1',
      smart_replies_enabled: '1', queue_position_enabled: '1', callback_enabled: '1',
      csat_reasons_enabled: '1', chat_summary_enabled: '1', scheduled_messages_enabled: '1',
    });

    // Widget wiring (static + jsdom smoke)
    const widgetJs = read('public/js/live-chat.js');
    const widgetEjs = read('views/partials/live-chat-widget.ejs');
    check('widget: queue bar, callback form, csat chips wired in Bangla',
      widgetEjs.includes('glc-queue') && widgetEjs.includes('glc-callback')
      && widgetEjs.includes('glc-csat-reasons')
      && widgetJs.includes('applyQueue') && widgetJs.includes('/callback')
      && widgetJs.includes('renderCsatReasons')
      && widgetJs.includes('আপনি সারিতে'));
    const dom = new JSDOM(`<!DOCTYPE html><body>
      <div id="goince-live-chat" data-chat-service-url="https://expert.goince.com">
      ${widgetEjs.replace(/<script[\s\S]*?<\/script>/g, '')
        .replace(/^[\s\S]*?<div id="glc-proactive"/, '<div id="glc-proactive"')}
      </div></body>`, { url: 'https://goince.com/', runScripts: 'outside-only' });
    const calls = [];
    dom.window.fetch = (url, opts) => {
      calls.push({ url: String(url), opts });
      const body = String(url).includes('/api/config')
        ? { config: { greeting: 'Hi', online: false, widgetLanguage: 'bn', csatEnabled: true, csatReasonsEnabled: true, callback: { enabled: true, online: false }, queuePositionEnabled: true, uploadsEnabled: true, faqs: [] } }
        : String(url).includes('/callback')
          ? { ok: true, ticketId: 5, conversationId: 9 }
          : String(url).includes('/csat')
            ? { ok: true }
            : { messages: [], status: 'open', conversationId: 9, csatRating: null, queue: { enabled: true, queued: true, position: 2, ahead: 1, estimatedWaitMinutes: 6 }, callbackEnabled: true };
      return Promise.resolve({ ok: true, status: 200, json: async () => body });
    };
    dom.window.eval(widgetJs);
    await sleep(300);
    const doc = dom.window.document;
    const queueBar = doc.getElementById('glc-queue');
    check('widget jsdom: queue bar shows Bangla position + estimate',
      queueBar && queueBar.hidden === false
      && doc.getElementById('glc-queue-text').textContent.includes('২') === false
      && doc.getElementById('glc-queue-text').textContent.includes('2')
      && doc.getElementById('glc-queue-text').textContent.includes('6'),
      queueBar ? doc.getElementById('glc-queue-text').textContent : 'no queue bar');
    const cbBtn = doc.getElementById('glc-callback-btn');
    check('widget jsdom: callback button shows while offline',
      cbBtn && cbBtn.hidden === false);
    cbBtn.click();
    const cbForm = doc.getElementById('glc-callback');
    check('widget jsdom: callback form opens', cbForm && cbForm.hidden === false);
    doc.getElementById('glc-callback-phone').value = '01814697896';
    doc.getElementById('glc-callback-send').click();
    await sleep(200);
    check('widget jsdom: callback submits phone to the service',
      calls.some((c) => c.url.includes('/callback')
        && JSON.parse(c.opts.body).phone === '01814697896'),
      JSON.stringify(calls.map((c) => c.url)));
    // CSAT chips
    const csatEl = doc.getElementById('glc-csat');
    csatEl.hidden = false;
    doc.getElementById('glc-csat-up').click();
    const chips = doc.querySelectorAll('.glc-csat-reason');
    check('widget jsdom: csat reason chips render in Bangla',
      chips.length === 4 && chips[0].textContent === 'দ্রুত উত্তর',
      String(chips.length));
    chips[0].click();
    doc.getElementById('glc-csat-send').click();
    await sleep(200);
    const csatCall = calls.find((c) => c.url.includes('/csat'));
    check('widget jsdom: csat sends rating + selected reason',
      !!csatCall && JSON.parse(csatCall.opts.body).rating === 1
      && JSON.parse(csatCall.opts.body).reason === 'fast_reply',
      csatCall ? csatCall.opts.body : 'no csat call');
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('FAILURES:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
