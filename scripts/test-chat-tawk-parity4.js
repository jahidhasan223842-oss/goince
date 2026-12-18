// tawk.to parity PR 4 (feat/chat-tawk-parity4, stacked on PR 3):
// pipeline, activities, feedback, automations, organizations,
// segments, channels/Telegram, integrations, widget profiles, booking.
//
// Run:  node scripts/test-chat-tawk-parity4.js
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
const uploadDir = path.join(__dirname, '..', '.test-chat-tawk4-uploads');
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
    widgetProfiles: [], bookings: [],
    nextDeal: 1, nextActivity: 1, nextFeedback: 1, nextAutomation: 1,
    nextOrg: 1, nextSegment: 1, nextWebhook: 1, nextApiKey: 1, nextProfile: 1, nextBooking: 1,
    nextBan: 1, nextInvite: 1, nextKbEvent: 1,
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
      if (!s.includes('customer_phone')) {
        const cols = s.match(/INSERT INTO chat_tickets \(([^)]+)\)/)[1].split(',').map((c) => c.trim());
        const row = { id: st.nextTicket++, created_at: new Date(), updated_at: new Date() };
        let pi = 0;
        const tokens = (s.split(/VALUES/i)[1] || '').replace(/[()]/g, '').split(',').map((t) => t.trim());
        cols.forEach((col, i) => {
          const tok = tokens[i];
          if (tok === '?') row[col] = p[pi++];
          else if (/^'.*'$/.test(tok || '')) row[col] = tok.slice(1, -1);
          else if (tok === 'NULL') row[col] = null;
        });
        st.tickets.push(row); return [{ insertId: row.id, affectedRows: 1 }];
      }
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
    // PR 4 generic tables
    const generic = [
      ['chat_deals', st.deals, 'nextDeal'], ['chat_activities', st.activities, 'nextActivity'],
      ['chat_feedback', st.feedback, 'nextFeedback'], ['chat_automations', st.automations, 'nextAutomation'],
      ['chat_organizations', st.organizations, 'nextOrg'], ['chat_segments', st.segments, 'nextSegment'],
      ['chat_webhooks', st.webhooks, 'nextWebhook'], ['chat_api_keys', st.apiKeys, 'nextApiKey'],
      ['chat_widget_profiles', st.widgetProfiles, 'nextProfile'], ['chat_bookings', st.bookings, 'nextBooking'],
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
  // ---------- unit ----------
  check('automation match: tag/department/page/none + disabled',
    tawk.automationMatches({ enabled: 1, condition_type: 'tag', condition_value: 'vip' }, { tags: 'vip, repeat' })
    && !tawk.automationMatches({ enabled: 1, condition_type: 'tag', condition_value: 'vip' }, { tags: 'repeat' })
    && tawk.automationMatches({ enabled: 1, condition_type: 'page', condition_value: '/product' }, { current_page: '/product/7' })
    && !tawk.automationMatches({ enabled: 0, condition_type: 'none' }, {}));
  check('segment match + deal totals',
    tawk.segmentMatches({ tag: 'vip', country: 'BD' }, { tags: ['vip'], countryCode: 'BD', lastChatAt: new Date() })
    && !tawk.segmentMatches({ tag: 'vip' }, { tags: ['repeat'] })
    && tawk.dealStageTotals([{ stage: 'New', value: 100 }, { stage: 'New', value: 50 }], ['New']).New.total === 150);
  check('schema: PR4 tables', ['chat_deals', 'chat_activities', 'chat_feedback',
    'chat_automations', 'chat_webhooks', 'chat_api_keys', 'chat_bookings']
    .every((t) => chatSchema.SCHEMA_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS ' + t))));

  const db = makeDb();
  const hash = (pw) => bcrypt.hashSync(pw, 4);
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: hash('owner-pass'), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1, role: 'admin' },
    { id: 2, email: 'sales@example.com', password: hash('sales-pass'), name: 'Sales Agent', is_active: 1, is_owner: 0, shop_managed: 0, role: 'agent' });
  db.state.nextAgent = 3;
  const { server, makeClient } = await boot(db);
  try {
    const owner = makeClient(); await owner.login('owner@example.com', 'owner-pass');
    const customer = makeClient();
    let { csrf } = await owner.csrf('/admin/pipeline');
    let res = await owner.postForm('/admin/pipeline', {
      _csrf: csrf, title: 'Bulk watch order', stage: 'New', value: '5000',
    });
    check('pipeline: deal created', db.state.deals.length === 1 && db.state.deals[0].value === 5000);
    ({ csrf } = await owner.csrf('/admin/pipeline'));
    await owner.postForm('/admin/pipeline/1/stage', { _csrf: csrf, stage: 'Won' });
    res = await owner.get('/admin/pipeline');
    check('pipeline: board shows stage totals + moved deal',
      db.state.deals[0].stage === 'Won' && res.text.includes('Bulk watch order')
      && res.text.includes('Won: 1 deal'));

    ({ csrf } = await owner.csrf('/admin/activities'));
    await owner.postForm('/admin/activities', {
      _csrf: csrf, type: 'task', title: 'Call Rahim', due_at: '2020-01-01T10:00',
    });
    res = await owner.get('/admin/activities?mine=1');
    check('activities: my tasks + overdue highlight',
      res.text.includes('Call Rahim') && res.text.includes('Overdue'));
    ({ csrf } = await owner.csrf('/admin/activities'));
    await owner.postForm('/admin/activities/1/done', { _csrf: csrf, done: '1' });
    check('activities: mark done', db.state.activities[0].done === 1);

    // feedback public + vote + moderation
    res = await customer.postForm('/feedback', { name: 'Rahim', title: 'Faster delivery', body: 'Please' });
    check('feedback: public idea posted', db.state.feedback.length === 1);
    res = await customer.req('POST', '/feedback/1/vote', { ...formH, body: '' });
    check('feedback: vote counts once per visitor',
      db.state.feedback[0].votes === 1, res.status + ' ' + res.text.slice(0,150) + ' votes=' + db.state.feedback[0].votes + ' voteRows=' + db.state.feedbackVotes.length);
    await customer.req('POST', '/feedback/1/vote', { ...formH, body: '' });
    check('feedback: second vote same visitor ignored', db.state.feedback[0].votes === 1);
    ({ csrf } = await owner.csrf('/admin/feedback'));
    await owner.postForm('/admin/feedback', {
      _csrf: csrf, kind: 'roadmap', title: 'New checkout', status: 'planned', published: '1',
    });
    res = await customer.get('/feedback');
    check('feedback: roadmap shown publicly',
      res.text.includes('Faster delivery') && res.text.includes('New checkout'));

    // automation: new chat -> add tag + task; run log
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/automations', {
      _csrf: csrf, name: 'Tag new chats', event: 'new_chat', condition_type: 'none',
      action_type: 'add_tag', action_value: 'new-lead', enabled: '1',
    });
    const identifier = 'b'.repeat(32);
    res = await customer.postJson('/api/conversations', {
      identifier, name: 'Karim', phone: '01812345678',
    });
    await sleep(80);
    const conv = db.state.conversations[0];
    check('automation: new_chat rule ran + logged',
      String(conv.tags || '').includes('new-lead')
      && db.state.automationRuns.length >= 1);

    // organizations + segments + timeline
    ({ csrf } = await owner.csrf('/admin/contacts'));
    await owner.postForm('/admin/organizations', { _csrf: csrf, name: 'Acme Ltd', domain: 'acme.example' });
    ({ csrf } = await owner.csrf('/admin/contacts'));
    await owner.postForm('/admin/segments', { _csrf: csrf, name: 'New leads', tag: 'new-lead' });
    res = await owner.get('/admin/contacts?segment=1');
    check('segments: saved filter finds tagged contact',
      res.text.includes('Karim') && res.text.includes('Acme Ltd'));
    const key = encodeURIComponent('phone:01812345678');
    ({ csrf } = await owner.csrf('/admin/contacts/' + key));
    await owner.postForm('/admin/contacts/' + key + '/organization', {
      _csrf: csrf, organization: 'Acme Ltd',
    });
    res = await owner.get('/admin/contacts/' + key);
    check('contact: organization + timeline sections',
      res.text.includes('Acme Ltd') && res.text.includes('Timeline'));

    // channels: telegram token write-only + webhook ticket
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/channels', {
      _csrf: csrf, telegram_bot_token: '123:secret-token', telegram_chat_id: '999',
      whatsapp_number: '01814697896',
    });
    res = await owner.get('/admin/settings');
    check('channels: token never shown back, status honest',
      !res.text.includes('123:secret-token')
      && res.text.includes('Two-way WhatsApp sync still needs Meta WhatsApp Business API credentials'));
    const secret = db.state.settings.get('telegramWebhookSecret');
    const secretValue = secret ? JSON.parse(secret) : '';
    res = await customer.postJson('/api/telegram/webhook/' + secretValue, {
      message: { text: 'Need help with order', from: { first_name: 'Telegram', last_name: 'User' } },
    });
    check('telegram: webhook message becomes ticket',
      db.state.tickets.some((t) => t.source === 'telegram'));
    res = await customer.postJson('/api/telegram/webhook/wrong', {
      message: { text: 'spam', from: {} },
    });
    check('telegram: wrong secret refused', res.status === 403);
    res = await customer.req('POST', '/api/email-to-ticket', {
      headers: { 'Content-Type': 'application/json', 'X-Chat-Service-Secret': SECRET },
      body: JSON.stringify({ subject: 'Email order question', email: 'a@example.com', name: 'A' }),
    });
    check('email-to-ticket: secret-guarded ticket created',
      res.json.ok === true && db.state.tickets.some((t) => t.source === 'email'));

    // integrations: webhook + api key
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/webhooks', {
      _csrf: csrf, url: 'https://example.com/hook', secret: 'whsec', event_chat_started: '1',
    });
    check('webhooks: saved (max 10 rule in route)', db.state.webhooks.length === 1);
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/api-keys', { _csrf: csrf, name: 'Test app' });
    check('api keys: key never travels in the URL',
      !String(res.headers.get('location') || '').includes('apiKey='));
    res = await owner.get('/admin/settings?saved=1');
    const apiKey = (res.text.match(/New API key \(shown once\): <b>(glc_[a-f0-9]+)<\/b>/) || [])[1] || '';
    check('api keys: created, shown once, stored hashed',
      apiKey.startsWith('glc_') && !db.state.apiKeys[0].key_hash.includes(apiKey));
    res = await customer.req('GET', '/api/v1/conversations', {
      headers: { 'X-Api-Key': apiKey },
    });
    check('chat API: list with key', res.json && res.json.ok === true && res.json.conversations.length >= 1, res.status + ' ' + res.text.slice(0, 200));
    res = await customer.req('GET', '/api/v1/conversations', { headers: { 'X-Api-Key': 'wrong' } });
    check('chat API: wrong key refused', res.status === 401);
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/api-keys/1/delete', { _csrf: csrf });
    check('api keys: revoke works', db.state.apiKeys.length === 0);

    // widget profiles
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/widget-profiles', {
      _csrf: csrf, name: 'Landing page', theme: 'blue', color: '#2563eb',
      position: 'left', language: 'bn', greeting: 'Hello from landing',
    });
    res = await customer.get('/api/widget-profile/1');
    check('widget profile: JSON config served',
      res.json.profile.name === 'Landing page' && res.json.profile.position === 'left');

    // booking
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings', {
      _csrf: csrf, pipeline_present: '1', deal_stages: 'New, Won',
      feedback_enabled: '1', booking_enabled: '1',
      booking_days: 'sun,mon,tue,wed,thu,fri,sat', booking_times: '10:00,12:00',
    });
    res = await customer.get('/api/booking/options');
    check('booking: options exposed', res.json.enabled === true && res.json.times.includes('10:00'));
    res = await customer.postJson('/api/booking', {
      date: '2026-12-20', time: '10:00', name: 'Rahim', phone: '01712345678',
    });
    check('booking: created', res.json.ok === true && db.state.bookings.length === 1);
    res = await customer.postJson('/api/booking', { date: '2026-12-20', time: '23:00' });
    check('booking: invalid time refused', res.status === 400);
    res = await owner.get('/admin/bookings');
    check('booking: admin list', res.text.includes('Rahim') && res.text.includes('2026-12-20'));

    // agent profile page
    res = await customer.get('/agents/2');
    check('agent profile page: public, branded',
      res.status === 200 && res.text.includes('Sales Agent') && res.text.includes('/chat'));
    res = await owner.get('/admin/settings');
    check('settings: PR4 nav sections',
      ['automations', 'channels', 'integrations', 'pipeline-booking']
        .every((k) => res.text.includes('data-settings-nav="' + k + '"'))
      && res.text.includes('data-settings-panel="widget-profiles"'));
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
