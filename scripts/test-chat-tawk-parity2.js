// tawk.to parity PR 2 (feat/chat-tawk-parity2, stacked on PR 1):
// Knowledge Base, Contacts CRM, agent-to-agent chat, all-visitors
// live list, widget settings.
//
// Run:  node scripts/test-chat-tawk-parity2.js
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
const SECRET = 'test-chat-tawk-secret';
const uploadDir = path.join(__dirname, '..', '.test-chat-tawk2-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
    departments: [], departmentAgents: [], triggers: [], tickets: [], ticketReplies: [],
    kbArticles: [], contacts: new Map(), agentMessages: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
    nextDept: 1, nextTrigger: 1, nextTicket: 1, nextTicketReply: 1,
    nextKb: 1, nextAgentMsg: 1,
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
    if (s.startsWith('SELECT id, title, body, sort_order, shortcut FROM chat_quick_replies')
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
      const row = {
        id: st.nextTicket++, conversation_id: p[0], subject: p[1], customer_name: p[2],
        customer_phone: p[3], customer_email: p[4], priority: p[5], status: p[6],
        assignee_agent_id: p[7], assignee_name: p[8], department_id: p[9],
        department_name: p[10], source: p[11], created_by_name: p[12],
        resolved_at: null, created_at: new Date(), updated_at: new Date(),
      };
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
    if (s.startsWith('SELECT id, title, category, body, published, sort_order, created_at, updated_at FROM chat_kb_articles')) {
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
    throw new Error('fake DB: unhandled SQL: ' + s);
  }
  return { state: st, query, execute: query };
}



const { createApp } = require('../chat-service/server');
const shopDb = { query: async () => { throw new Error('no shop db in tawk test'); } };
shopDb.execute = shopDb.query;

async function boot(db) {
  const app = createApp(db, {
    serviceSecret: SECRET, shopDb, sessionSecret: 'tawk-test-session',
    allowedOrigins: ['https://goince.com'], uploadDir,
    shopApiUrl: 'https://shop.example',
    knowledgeCacheMs: 1,
    shopFetch: async (url, opts) => {
      global.__shopCalls = global.__shopCalls || [];
      global.__shopCalls.push({ url, body: JSON.parse(opts.body) });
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
  return { server, makeClient };
}


const tawk = require('../chat-service/lib/chat-tawk');
const chatConfig = require('../chat-service/lib/chat-config');
const chatSchema = require('../chat-service/lib/schema');

(async () => {
  const jsonH = { headers: { Accept: 'application/json' } };
  const formH = { headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } };

  // ---------- unit: helpers ----------
  check('kb: article cleaning + validation',
    tawk.cleanKbArticle({ title: ' Delivery ', category: '', body: 'Text', published: '1' }).article.category === 'General'
    && !tawk.cleanKbArticle({ title: '', body: 'x' }).ok
    && !tawk.cleanKbArticle({ title: 'x', body: '' }).ok);
  const kbPool = [
    { id: 1, title: 'Gift wrapping service', category: 'Orders', body: 'Gift wrapping is free. Write gift wrap in the order note.', published: 1 },
    { id: 2, title: 'Secret draft', category: 'Orders', body: 'gift wrapping draft', published: 0 },
    { id: 3, title: 'Delivery time', category: 'Delivery', body: 'Inside Dhaka 1-3 days.', published: 1 },
  ];
  check('kb: search ranks title hits, hides drafts, no match = empty',
    tawk.searchKbArticles(kbPool, 'gift wrapping ache?')[0].id === 1
    && tawk.searchKbArticles(kbPool, 'gift wrapping').every((a) => a.id !== 2)
    && tawk.searchKbArticles(kbPool, 'zxqvbnm').length === 0);
  check('kb: bot quote keeps Bangla intro + article words',
    tawk.kbBotText(kbPool[0]).startsWith('আমাদের হেল্প আর্টিকেল থেকে')
    && tawk.kbBotText(kbPool[0]).includes('Gift wrapping is free'));
  check('contacts: grouping by phone, tags union, search',
    (() => {
      const grouped = tawk.groupContacts([
        { id: 1, customer_name: 'Rahim', customer_phone: '01712345678', status: 'closed', tags: 'vip', last_message_at: new Date('2026-12-01') },
        { id: 2, customer_name: 'Rahim', customer_phone: '01712345678', customer_email: 'r@example.com', status: 'open', tags: 'repeat', last_message_at: new Date('2026-12-10') },
        { id: 3, customer_name: 'Guest', visitor_key: 'b'.repeat(32), status: 'open', last_message_at: new Date('2026-12-09') },
      ], { 'phone:01712345678': { notes: 'Prefers evening delivery', tags: '' } });
      const rahim = grouped.find((c) => c.key === 'phone:01712345678');
      return grouped.length === 2 && rahim.chats === 2 && rahim.openChats === 1
        && rahim.tags.includes('vip') && rahim.tags.includes('repeat')
        && rahim.notes.includes('evening')
        && tawk.contactMatches(rahim, 'evening')
        && !tawk.contactMatches(rahim, 'zzzz');
    })());
  check('agent chat: key cleaning + thread pair',
    tawk.cleanAgentKey('agent:2') === 'agent:2'
    && tawk.cleanAgentKey('shop:owner@example.com') === 'shop:owner@example.com'
    && tawk.cleanAgentKey('agent:2; DROP') === null
    && tawk.agentThreadPair('agent:3', 'agent:2').join(',') === 'agent:2,agent:3'
    && tawk.agentThreadPair('agent:2', 'agent:2') === null);
  check('widget: theme/position/country rules (unknown country shows)',
    tawk.widgetThemeColor('neon', '#123456') === null
    && tawk.widgetThemeColor('blue') === '#2563eb'
    && tawk.widgetThemeColor('custom', 'not-a-colour') === '#7c3aed'
    && tawk.cleanWidgetPosition('LEFT') === 'left'
    && tawk.cleanWidgetPosition('middle') === 'right'
    && tawk.widgetVisibleForCountry('only', ['BD'], 'BD') === true
    && tawk.widgetVisibleForCountry('only', ['BD'], 'US') === false
    && tawk.widgetVisibleForCountry('only', ['BD'], null) === true
    && tawk.widgetVisibleForCountry('hide', ['US'], 'US') === false
    && tawk.widgetVisibleForCountry('all', ['US'], 'US') === true);
  check('config: PR2 defaults (KB on, neon, right, all countries)',
    (() => {
      const cfg = chatConfig.sanitizeConfig({});
      return cfg.kbEnabled === true && cfg.widgetTheme === 'neon'
        && cfg.widgetPosition === 'right' && cfg.widgetCountryMode === 'all'
        && cfg.attentionEnabled === false && cfg.attentionAnimation === true;
    })());
  check('schema: PR2 tables in boot migration',
    ['chat_kb_articles', 'chat_contacts', 'chat_agent_messages'].every((t) =>
      chatSchema.SCHEMA_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS ' + t)))
    && chatSchema.CHARSET_TABLES.includes('chat_kb_articles'));

  // ---------- boot ----------
  const db = makeDb();
  const hash = (pw) => bcrypt.hashSync(pw, 4);
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: hash('owner-pass'), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1 },
    { id: 2, email: 'sales@example.com', password: hash('sales-pass'), name: 'Sales Agent', is_active: 1, is_owner: 0, shop_managed: 0 },
    { id: 3, email: 'support@example.com', password: hash('support-pass'), name: 'Support Agent', is_active: 1, is_owner: 0, shop_managed: 0 });
  db.state.nextAgent = 4;
  const { server, makeClient } = await boot(db);
  try {
    const owner = makeClient();
    await owner.login('owner@example.com', 'owner-pass');
    const sales = makeClient();
    await sales.login('sales@example.com', 'sales-pass');
    const support = makeClient();
    await support.login('support@example.com', 'support-pass');
    const customer = makeClient();

    // ---------- 5. Knowledge Base ----------
    let { csrf } = await owner.csrf('/admin/settings');
    let res = await owner.postForm('/admin/settings/kb', {
      _csrf: csrf, title: 'Gift wrapping service', category: 'Orders',
      body: 'Gift wrapping is free <script>alert(1)</script> for every order.\nWrite gift wrap in the order note.',
      published: '1',
    });
    check('kb: owner creates published article',
      res.status === 302 && db.state.kbArticles.length === 1
      && db.state.kbArticles[0].published === 1, res.status + ' ' + res.text.slice(0, 200));
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/kb', {
      _csrf: csrf, title: 'Unpublished draft', category: 'Orders',
      body: 'draftsecretword only here',
    });
    check('kb: article without Published stays a draft',
      db.state.kbArticles.length === 2 && db.state.kbArticles[1].published === 0);
    const salesKbCsrf = (await sales.csrf('/admin/settings')).csrf;
    res = await sales.postForm('/admin/settings/kb', {
      _csrf: salesKbCsrf, title: 'Hacked', category: 'X', body: 'nope', published: '1',
    });
    check('kb: non-owner cannot create articles (server-side)',
      res.status === 403 && db.state.kbArticles.length === 2);
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/kb', { _csrf: csrf, title: '', body: 'x' });
    check('kb: empty title rejected with plain error',
      db.state.kbArticles.length === 2
      && String(res.headers.get('location') || '').includes('error='));

    res = await customer.get('/help');
    check('help page: published article listed, draft hidden, branded',
      res.status === 200 && res.text.includes('Gift wrapping service')
      && !res.text.includes('Unpublished draft')
      && res.text.includes('Help centre'));
    res = await customer.get('/help?q=wrapping');
    check('help page: search finds the article',
      res.text.includes('Gift wrapping service'));
    res = await customer.get('/help?q=draftsecretword');
    check('help page: search never leaks drafts',
      !res.text.includes('Unpublished draft') && res.text.includes('No help article matches'));
    res = await customer.get('/help?category=Orders');
    check('help page: category filter', res.text.includes('Gift wrapping service'));
    const kbId = db.state.kbArticles[0].id;
    res = await customer.get('/help/' + kbId);
    check('help article: body escaped, no raw HTML injection',
      res.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;')
      && !res.text.includes('<script>alert(1)</script>'));
    res = await customer.get('/help/' + db.state.kbArticles[1].id);
    check('help article: draft redirects to index',
      res.status === 302 && String(res.headers.get('location') || '') === '/help');
    res = await customer.get('/api/help/articles?q=gift');
    check('help API: search JSON with excerpt + url',
      res.json.articles.length === 1 && res.json.articles[0].url === '/help/' + kbId);
    res = await customer.get('/api/config');
    check('widget config: help link enabled with article count',
      res.json.config.help.enabled === true
      && res.json.config.help.url === '/help'
      && res.json.config.help.articleCount === 1);

    // bot searches KB (Bangla intro, article quoted)
    const identifier = 'a'.repeat(32);
    res = await customer.postJson('/api/conversations', { identifier, name: 'Rahim' });
    const convId = res.json.conversation.id;
    res = await customer.postJson('/api/conversations/' + identifier + '/messages', {
      message: 'gift wrapping ache ki?',
    });
    await sleep(50);
    const botMsgs = db.state.messages.filter((m) => m.conversation_id === convId && m.sender === 'bot');
    check('bot: KB answer quoted with Bangla intro, no fallback',
      botMsgs.length === 1
      && botMsgs[0].message.startsWith('আমাদের হেল্প আর্টিকেল থেকে')
      && botMsgs[0].message.includes('Gift wrapping is free'),
      JSON.stringify(botMsgs));
    check('bot: KB hit counts as handled (ring silent)',
      db.state.conversations.find((c) => c.id === convId).bot_handled === 1);

    // settings cards
    const settingsPage = await owner.get('/admin/settings');
    check('settings: Knowledge Base + Widget appearance cards/sections',
      settingsPage.text.includes('data-settings-nav="knowledge-base"')
      && settingsPage.text.includes('data-settings-nav="chat-widget"')
      && settingsPage.text.includes('Help articles')
      && settingsPage.text.includes('Colour theme')
      && settingsPage.text.includes('Chat box position')
      && settingsPage.text.includes('Show chat box by country')
      && settingsPage.text.includes('Proactive message'));

    // ---------- departments master toggle (default OFF) + settings nav ----------
    db.state.departments.push({ id: 1, name: 'Sales', enabled: 1, sort_order: 0 });
    db.state.departmentAgents.push({ department_id: 1, agent_id: 2 });
    const deptConv = db.state.conversations.find((c) => c.id === convId);
    deptConv.department_id = 1; deptConv.department_name = 'Sales';
    res = await customer.get('/api/config');
    check('departments off (default): widget picker empty even with departments',
      res.json.config.departments.enabled === false
      && res.json.config.departments.pickerEnabled === false
      && res.json.config.departments.list.length === 0);
    res = await support.get('/admin/conversations.json?status=all&all=1');
    const ringRow = (res.json.conversations || []).find((c) => c.id === convId);
    check('departments off: no ring restriction for other agents',
      !!ringRow && ringRow.ring_for_me === true, JSON.stringify(ringRow));
    res = await owner.get('/admin');
    check('departments off: no badge or filter in inbox',
      !res.text.includes('chat-department-filter')
      && !res.text.includes('🏢 Sales'));
    res = await owner.get('/admin/settings');
    check('settings nav: tawk-style sections + departments toggle off',
      ['general', 'chat-widget', 'departments', 'triggers', 'shortcuts',
       'knowledge-base', 'tickets', 'agents', 'sounds',
       'security', 'branding'].every((k) => res.text.includes('data-settings-nav="' + k + '"'))
      && res.text.includes('name="departments_enabled"')
      && !res.text.includes('name="departments_enabled" value="1" checked')
      && res.text.includes('Optional and off by default'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings', {
      _csrf: csrf, departments_present: '1', departments_enabled: '1',
      department_picker_enabled: '1',
    });
    res = await customer.get('/api/config');
    check('departments on: owner enables, picker list appears, data kept',
      res.json.config.departments.enabled === true
      && res.json.config.departments.pickerEnabled === true
      && res.json.config.departments.list.length === 1
      && deptConv.department_name === 'Sales');
    res = await owner.get('/admin');
    check('departments on: badge + filter return',
      res.text.includes('chat-department-filter') && res.text.includes('🏢 Sales'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings', {
      _csrf: csrf, departments_present: '1',
    });
    res = await customer.get('/api/config');
    check('departments off again: picker gone, data still kept',
      res.json.config.departments.enabled === false
      && db.state.departments.length === 1
      && deptConv.department_id === 1);

    // ---------- 6. Contacts CRM ----------
    // Seed a second chat for the same phone + another customer.
    const now = new Date();
    db.state.conversations.push(
      { id: 900, chat_identifier: 'c'.repeat(32), visitor_key: 'c'.repeat(32), customer_name: 'Rahim', customer_phone: '01712345678', customer_email: 'rahim@example.com', status: 'closed', blocked: 0, tags: 'vip', unread_admin: 0, joined_agent_id: null, joined_agent_key: null, joined_by_name: null, created_at: now, last_message_at: now },
      { id: 901, chat_identifier: 'd'.repeat(32), visitor_key: 'd'.repeat(32), customer_name: 'Karim', customer_phone: '01812345678', customer_email: null, status: 'open', blocked: 0, tags: null, unread_admin: 0, joined_agent_id: null, joined_agent_key: null, joined_by_name: null, created_at: now, last_message_at: now });
    db.state.nextConv = 902;
    // Rahim's live chat gets the same phone so it groups together.
    const rahimRow = db.state.conversations.find((c) => c.id === convId);
    rahimRow.customer_phone = '01712345678';
    rahimRow.customer_email = 'rahim@example.com';
    res = await owner.get('/admin/contacts');
    check('contacts: list groups chats per customer with counts',
      res.status === 200 && res.text.includes('Rahim') && res.text.includes('Karim')
      && res.text.includes('01712345678') && res.text.includes('vip'));
    res = await owner.get('/admin/contacts?q=karim');
    check('contacts: search filters', res.text.includes('Karim') && !res.text.includes('01712345678'));
    const contactKey = encodeURIComponent('phone:01712345678');
    res = await owner.get('/admin/contacts/' + contactKey);
    check('contact detail: history shows previous chats',
      res.text.includes('Chat history') && res.text.includes('Chat #' + convId)
      && res.text.includes('Chat #900') && res.text.includes('Notes'));
    ({ csrf } = await owner.csrf('/admin/contacts/' + contactKey));
    res = await owner.req('POST', '/admin/contacts/' + contactKey, {
      ...formH,
      body: new URLSearchParams({ _csrf: csrf, notes: 'Prefers evening delivery', tags: 'vip, repeat buyer' }).toString(),
    });
    check('contact: notes/tags saved', res.json && res.json.ok === true
      && db.state.contacts.get('phone:01712345678').notes.includes('evening'));
    res = await owner.get('/admin/contacts?q=evening');
    check('contacts: search finds by note', res.text.includes('Rahim'));
    res = await owner.get('/admin/contacts/' + encodeURIComponent('phone:01999999999'));
    check('contact: unknown key redirects to list', res.status === 302);
    const anon = makeClient();
    res = await anon.get('/admin/contacts');
    check('contacts: signed-out is redirected to login',
      res.status === 302 && String(res.headers.get('location') || '').includes('/admin/login'));

    // ---------- 7. Agent-to-agent chat ----------
    res = await owner.get('/admin/agent-chat');
    check('agent chat: list shows other agents',
      res.text.includes('Sales Agent') && res.text.includes('Support Agent')
      && res.text.includes('Internal messages between agents'));
    ({ csrf } = await owner.csrf('/admin/agent-chat'));
    res = await owner.req('POST', '/admin/agent-chat/agent%3A2', {
      ...formH,
      body: new URLSearchParams({ _csrf: csrf, message: 'Rahim er order ta check koro please' }).toString(),
    });
    check('agent chat: owner sends to Sales Agent',
      res.json && res.json.ok === true && db.state.agentMessages.length === 1);
    res = await sales.get('/admin/conversations.json?status=all&all=1');
    check('agent chat: unread count rides the console poll (badge/sound)',
      res.json.agentUnreadCount === 1);
    res = await support.get('/admin/agent-chat/agent%3A2', jsonH);
    check('agent chat: third agent sees only their own (empty) thread',
      res.json.messages.length === 0);
    res = await sales.get('/admin/agent-chat/agent%3A1', jsonH);
    check('agent chat: receiver reads thread, marked read',
      res.json.messages.length === 1
      && res.json.messages[0].body.includes('Rahim')
      && db.state.agentMessages[0].read_at !== null
      && res.json.agentUnreadCount === 0);
    const salesCsrf = (await sales.csrf('/admin/agent-chat')).csrf;
    res = await sales.req('POST', '/admin/agent-chat/agent%3A1', {
      ...formH,
      body: new URLSearchParams({ _csrf: salesCsrf, message: 'Checked, delivery tomorrow' }).toString(),
    });
    check('agent chat: reply lands', res.json && res.json.ok === true
      && db.state.agentMessages.length === 2);
    res = await owner.get('/admin/agent-chat/agent%3A2');
    check('agent chat: thread page shows both sides',
      res.text.includes('Rahim er order') && res.text.includes('Checked, delivery tomorrow'));
    ({ csrf } = await owner.csrf('/admin/agent-chat'));
    res = await owner.req('POST', '/admin/agent-chat/agent%3A99', {
      ...formH,
      body: new URLSearchParams({ _csrf: csrf, message: 'hello?' }).toString(),
    });
    check('agent chat: unknown agent refused', res.status === 404);
    ({ csrf } = await owner.csrf('/admin/agent-chat'));
    res = await owner.req('POST', '/admin/agent-chat/agent%3A1', {
      ...formH,
      body: new URLSearchParams({ _csrf: csrf, message: 'to myself' }).toString(),
    });
    check('agent chat: messaging yourself refused', res.status === 404);
    const inbox = await owner.get('/admin?status=open');
    check('console: Contacts/Visitors/Agent chat menubar links + badge hook',
      inbox.text.includes('href="/admin/contacts"')
      && inbox.text.includes('href="/admin/visitors"')
      && inbox.text.includes('href="/admin/agent-chat"')
      && inbox.text.includes('data-agent-chat-badge'));

    // ---------- 8. All-visitors live list ----------
    const visitorId = 'e'.repeat(32);
    res = await customer.postJson('/api/visitors/heartbeat', {
      identifier: visitorId, currentPage: '/product/7?secret=1',
      currentPageTitle: 'Mini Chopper', language: 'bn-BD',
      timezone: 'Asia/Dhaka', visitCount: 3,
    }, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/120.0' } });
    check('visitors: heartbeat tracked', res.json.tracked === true);
    res = await owner.get('/admin/visitors.json');
    const visitor = res.json.visitors.find((v) => v.page === '/product/7');
    check('visitors: live row with page/device, query string stripped, no identifier leaked',
      !!visitor && visitor.pageTitle === 'Mini Chopper'
      && visitor.device.includes('Mobile') && visitor.visitCount === 3
      && !JSON.stringify(res.json).includes(visitorId)
      && !JSON.stringify(res.json).includes('secret'));
    res = await owner.get('/admin/visitors');
    check('visitors: page shows visitor + invite form',
      res.text.includes('Mini Chopper') && res.text.includes('Start chat (invite)'));
    ({ csrf } = await owner.csrf('/admin/visitors'));
    res = await owner.req('POST', '/admin/visitors/' + visitor.rowId + '/invite', {
      ...formH,
      body: new URLSearchParams({ _csrf: csrf, message: 'Hello! Need help with the Mini Chopper?' }).toString(),
    });
    check('visitors: invite starts + joins a chat with the message',
      res.json && res.json.ok === true && res.json.invited === true
      && db.state.messages.some((m) => m.conversation_id === res.json.conversationId
        && m.sender === 'admin' && m.message.includes('Mini Chopper'))
      && db.state.conversations.find((c) => c.id === res.json.conversationId).joined_agent_key === 'agent:1',
      res.text.slice(0, 300));
    const inviteConvId = res.json.conversationId;
    res = await owner.get('/admin/visitors.json');
    check('visitors: row now links the open chat',
      res.json.visitors.find((v) => v.rowId === visitor.rowId).conversationId === inviteConvId);
    // Another agent inviting must not take over silently.
    const supportCsrf = (await support.csrf('/admin/visitors')).csrf;
    res = await support.req('POST', '/admin/visitors/' + visitor.rowId + '/invite', {
      ...formH,
      body: new URLSearchParams({ _csrf: supportCsrf, message: 'takeover attempt' }).toString(),
    });
    check('visitors: invite into another agent\'s chat does not take over',
      res.json && res.json.invited === false
      && !db.state.messages.some((m) => m.message === 'takeover attempt'));
    ({ csrf } = await owner.csrf('/admin/visitors'));
    res = await owner.req('POST', '/admin/visitors/deadbeefdeadbeef/invite', {
      ...formH,
      body: new URLSearchParams({ _csrf: csrf, message: 'hi' }).toString(),
    });
    check('visitors: stale visitor invite refused plainly', res.status === 404);
    res = await anon.get('/admin/visitors.json');
    check('visitors: signed-out cannot read the live list', res.status === 302);

    // ---------- 9. Widget settings ----------
    res = await customer.get('/api/config');
    check('widget config: appearance defaults (neon/right/all)',
      res.json.config.widget.theme === 'neon'
      && res.json.config.widget.themeColor === null
      && res.json.config.widget.position === 'right'
      && res.json.config.widget.countryMode === 'all');
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings', {
      _csrf: csrf,
      greeting: 'Hello! How can I help you?', away_message: 'Away',
      expected_reply: 'typically replies within a few minutes',
      quick_chips: 'Order status?', widget_language: 'bn',
      faq_enabled: '1', csat_enabled: '1', uploads_enabled: '1',
      order_lookup_enabled: '1', typing_preview_enabled: '1',
      kb_present: '1', kb_enabled: '1',
      widget_appearance_present: '1',
      widget_theme: 'custom', widget_theme_color: '#123abc',
      widget_position: 'left', widget_country_mode: 'only',
      widget_countries: 'BD, IN',
      attention_enabled: '1', attention_text: 'Need help choosing?',
      attention_animation: '1', attention_delay_seconds: '3',
    });
    check('widget settings: owner save accepted', res.status === 302, res.status + ' ' + res.text.slice(0, 200));
    res = await customer.get('/api/config');
    check('widget config: theme colour/position/country/proactive/language reach widget',
      res.json.config.widget.themeColor === '#123abc'
      && res.json.config.widget.position === 'left'
      && res.json.config.widget.countryMode === 'only'
      && res.json.config.widget.countries.join(',') === 'BD,IN'
      && res.json.config.proactive.enabled === true
      && res.json.config.proactive.message === 'Need help choosing?'
      && res.json.config.proactive.animation === true
      && res.json.config.widget.attention.enabled === false
      && res.json.config.widgetLanguage === 'bn',
      JSON.stringify(res.json.config.widget));
    const salesSettingsCsrf = (await sales.csrf('/admin/settings')).csrf;
    res = await sales.postForm('/admin/settings', {
      _csrf: salesSettingsCsrf, widget_appearance_present: '1',
      widget_theme: 'pink', widget_position: 'right',
    });
    check('widget settings: non-owner cannot save (server-side)', res.status === 403);

    // ---------- widget + console source ----------
    const widgetJs = read('public/js/live-chat.js');
    const widgetEjs = read('views/partials/live-chat-widget.ejs');
    const styleCss = read('public/css/style.css');
    check('widget: help link, appearance, country rule, proactive, heartbeat',
      widgetEjs.includes('glc-help-link')
      && widgetJs.includes('renderHelpLink')
      && widgetJs.includes('applyWidgetAppearance')
      && widgetJs.includes('applyCountryRule')
      && widgetJs.includes('scheduleProactive')
      && widgetJs.includes('/api/visitors/heartbeat')
      && styleCss.includes('.glc-left')
      && styleCss.includes('.glc-themed')
      && styleCss.includes('glcAttentionPulse'));
    const alertsEjs = read('chat-service/views/partials/alerts-script.ejs');
    check('console: agent-chat badge + sound in alert script',
      alertsEjs.includes('data-agent-chat-badge')
      && alertsEjs.includes('agentUnreadCount'));
  } finally {
    server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('FAILURES:\n- ' + failures.join('\n- '));
    process.exit(1);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
