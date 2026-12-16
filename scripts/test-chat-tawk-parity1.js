// tawk.to parity PR 1 (feat/chat-tawk-parity1): Departments,
// Triggers, Shortcuts, Ticketing.
//
// Run:  node scripts/test-chat-tawk-parity1.js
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
const uploadDir = path.join(__dirname, '..', '.test-chat-tawk-uploads');
fs.rmSync(uploadDir, { recursive: true, force: true });
fs.mkdirSync(uploadDir, { recursive: true });
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function makeDb() {
  const st = {
    conversations: [], messages: [], settings: new Map(), canned: [], faqs: [],
    sessions: new Map(), agents: [], sounds: [], profiles: new Map(), blockedVisitors: [],
    departments: [], departmentAgents: [], triggers: [], tickets: [], ticketReplies: [],
    nextConv: 1, nextMsg: 1, nextAgent: 1, nextSound: 1, nextCanned: 1, nextFaq: 1,
    nextDept: 1, nextTrigger: 1, nextTicket: 1, nextTicketReply: 1,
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
const chatSounds = require('../chat-service/lib/chat-sounds');
const chatSchema = require('../chat-service/lib/schema');
const shopApi = require('../lib/chat-shop-api');

(async () => {
  const jsonH = { headers: { Accept: 'application/json' } };
  const formH = { headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } };

  // ---------- unit: helpers ----------
  check('dept: ring only department agents, owner always, empty dept rings all',
    tawk.ringForAgent([2], { agentId: 2, isOwner: false }) === true
    && tawk.ringForAgent([2], { agentId: 3, isOwner: false }) === false
    && tawk.ringForAgent([2], { agentId: 1, isOwner: true }) === true
    && tawk.ringForAgent([], { agentId: 3, isOwner: false }) === true
    && tawk.ringForAgent(null, { agentId: 3, isOwner: false }) === true);
  check('trigger: conditions match correctly',
    tawk.triggerMatches({ conditionType: 'time_on_page', conditionValue: '30' }, { secondsOnPage: 31 })
    && !tawk.triggerMatches({ conditionType: 'time_on_page', conditionValue: '30' }, { secondsOnPage: 5 })
    && tawk.triggerMatches({ conditionType: 'url_contains', conditionValue: '/product/' }, { pagePath: '/product/7' })
    && !tawk.triggerMatches({ conditionType: 'url_contains', conditionValue: '/product/' }, { pagePath: '/cart' })
    && tawk.triggerMatches({ conditionType: 'returning_visitor' }, { visitCount: 2 })
    && !tawk.triggerMatches({ conditionType: 'returning_visitor' }, { visitCount: 1 })
    && tawk.triggerMatches({ conditionType: 'widget_opened' }, { widgetOpened: true })
    && !tawk.triggerMatches({ conditionType: 'widget_opened', enabled: false }, { widgetOpened: true }));
  check('trigger: invalid rules rejected with plain errors',
    !tawk.cleanTrigger({ name: 'x', conditionType: 'time_on_page', conditionValue: '0', message: 'hi' }).ok
    && !tawk.cleanTrigger({ name: 'x', conditionType: 'url_contains', conditionValue: '', message: 'hi' }).ok
    && !tawk.cleanTrigger({ name: '', conditionType: 'widget_opened', message: 'hi' }).ok
    && tawk.cleanTrigger({ name: 'x', conditionType: 'widget_opened', message: 'hi' }).ok);
  check('shortcut: clean + filter by /keyword',
    tawk.cleanShortcut('/Delivery') === 'delivery'
    && tawk.cleanShortcut('') === null
    && tawk.cleanShortcut('two words') === undefined
    && tawk.filterShortcuts(
      [{ title: 'Delivery charge', shortcut: 'delivery' }, { title: 'Greeting', shortcut: 'hello' }, { title: 'No shortcut' }],
      'del').length === 1);
  check('ticket: priority/status cleaning + rank',
    tawk.cleanTicketPriority('URGENT') === 'urgent'
    && tawk.cleanTicketPriority('bogus') === 'normal'
    && tawk.cleanTicketStatus('pending') === 'pending'
    && tawk.ticketPriorityRank('urgent') > tawk.ticketPriorityRank('low'));
  check('ring: decideAlerts skips ring_for_me=false (other department)',
    chatSounds.decideAlerts(
      [{ id: 1, status: 'open', needs_human: true, ring_for_me: false }], {}, 'agent:3').ring === false
    && chatSounds.decideAlerts(
      [{ id: 1, status: 'open', needs_human: true, ring_for_me: true }], {}, 'agent:2').ring === true);
  check('schema: new tables + columns in boot migration',
    ['chat_departments', 'chat_department_agents', 'chat_triggers', 'chat_tickets',
      'chat_ticket_replies'].every((t) =>
      chatSchema.SCHEMA_STATEMENTS.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS ' + t)))
    && chatSchema.SCHEMA_STATEMENTS.some((sql) => sql.includes('chat_conversations ADD COLUMN IF NOT EXISTS department_id'))
    && chatSchema.SCHEMA_STATEMENTS.some((sql) => sql.includes('chat_quick_replies ADD COLUMN IF NOT EXISTS shortcut')));
  const ticketEmail = shopApi.buildTicketReplyEmail({
    shopName: 'Goince', customerName: 'Rahim', agentName: 'Owner',
    message: 'Your <b>order</b> is ready', ticketId: 5,
  });
  check('ticket email: subject + escaped body',
    ticketEmail.subject.includes('ticket #5')
    && ticketEmail.html.includes('&lt;b&gt;order&lt;/b&gt;')
    && ticketEmail.text.includes('Your <b>order</b> is ready'));
  check('config: departments + picker off by default, auto-ticket on by default',
    chatConfig.sanitizeConfig({}).departmentsEnabled === false
    && chatConfig.sanitizeConfig({}).departmentPickerEnabled === false
    && chatConfig.sanitizeConfig({}).autoTicketOfflineEnabled === true);

  // ---------- boot with owner + two agents, away presence ----------
  const db = makeDb();
  const hash = (pw) => bcrypt.hashSync(pw, 4);
  db.state.agents.push(
    { id: 1, email: 'owner@example.com', password: hash('owner-pass'), name: 'Owner', is_active: 1, is_owner: 1, shop_managed: 1 },
    { id: 2, email: 'sales@example.com', password: hash('sales-pass'), name: 'Sales Agent', is_active: 1, is_owner: 0, shop_managed: 0 },
    { id: 3, email: 'support@example.com', password: hash('support-pass'), name: 'Support Agent', is_active: 1, is_owner: 0, shop_managed: 0 });
  db.state.nextAgent = 4;
  db.state.settings.set('presenceOverride', JSON.stringify('away'));
  db.state.settings.set('departmentsEnabled', JSON.stringify(true));
  db.state.settings.set('departmentPickerEnabled', JSON.stringify(true));
  const { server, makeClient } = await boot(db);
  try {
    const owner = makeClient();
    await owner.login('owner@example.com', 'owner-pass');
    const sales = makeClient();
    await sales.login('sales@example.com', 'sales-pass');
    const support = makeClient();
    await support.login('support@example.com', 'support-pass');
    const customer = makeClient();

    // ---------- departments CRUD (owner only) ----------
    let { csrf } = await owner.csrf('/admin/settings');
    let res = await owner.req('POST', '/admin/settings/departments', {
      ...formH,
      body: new URLSearchParams([['_csrf', csrf], ['name', 'Sales'], ['agent_ids', '2']]).toString(),
    });
    check('dept: owner creates Sales with Sales Agent', res.status === 302
      && db.state.departments.length === 1
      && db.state.departmentAgents.length === 1
      && db.state.departmentAgents[0].agent_id === 2, res.status + ' ' + res.text.slice(0, 200));
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.req('POST', '/admin/settings/departments', {
      ...formH,
      body: new URLSearchParams([['_csrf', csrf], ['name', 'Support'], ['agent_ids', '3']]).toString(),
    });
    check('dept: owner creates Support with Support Agent',
      db.state.departments.length === 2);
    const salesDept = db.state.departments.find((d) => d.name === 'Sales');
    const supportDept = db.state.departments.find((d) => d.name === 'Support');
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.req('POST', '/admin/settings/departments', {
      ...formH,
      body: new URLSearchParams([['_csrf', csrf], ['name', 'sales']]).toString(),
    });
    check('dept: duplicate name rejected', db.state.departments.length === 2
      && String(res.headers.get('location') || '').includes('already%20exists'));
    const salesCsrf = (await sales.csrf('/admin/settings')).csrf;
    res = await sales.req('POST', '/admin/settings/departments', {
      ...formH,
      body: new URLSearchParams([['_csrf', salesCsrf], ['name', 'Hacked']]).toString(),
    });
    check('dept: non-owner cannot create departments (server-side)',
      res.status === 403 && db.state.departments.length === 2);

    // settings page cards
    const settingsPage = await owner.get('/admin/settings');
    check('settings: Departments/Triggers/Tickets cards + sections',
      settingsPage.text.includes('data-settings-nav="departments"')
      && settingsPage.text.includes('data-settings-nav="triggers"')
      && settingsPage.text.includes('data-settings-nav="tickets"')
      && settingsPage.text.includes('Show department picker to customers')
      && settingsPage.text.includes('Create a ticket from offline / away messages')
      && settingsPage.text.includes('Agents in this department'));

    // ---------- widget config + department routing ----------
    res = await customer.get('/api/config');
    check('widget config: picker departments listed',
      res.json.config.departments.pickerEnabled === true
      && res.json.config.departments.list.length === 2);
    const identifier = 'a'.repeat(32);
    res = await customer.postJson('/api/conversations', {
      identifier, name: 'Rahim', departmentId: salesDept.id,
    });
    const convId = res.json.conversation.id;
    check('dept: widget choice assigns department to chat',
      res.json.conversation.departmentId === salesDept.id
      && res.json.conversation.departmentName === 'Sales');
    // customer message while away + bot cannot answer -> offline ticket
    res = await customer.postJson('/api/conversations/' + identifier + '/messages', {
      message: 'xyzabc qwerty asdfgh jkl;',
      email: 'rahim@example.com', name: 'Rahim',
    });
    check('ticket: offline message accepted', res.status === 201, res.text.slice(0, 200));
    await sleep(50);
    check('ticket: offline/away message became an Open ticket',
      db.state.tickets.length === 1
      && db.state.tickets[0].source === 'offline'
      && db.state.tickets[0].status === 'open'
      && db.state.tickets[0].department_name === 'Sales'
      && db.state.tickets[0].customer_email === 'rahim@example.com',
      JSON.stringify(db.state.tickets));
    res = await customer.postJson('/api/conversations/' + identifier + '/messages', {
      message: 'hello, keu achen?',
    });
    await sleep(50);
    check('ticket: second offline message does not duplicate the ticket',
      db.state.tickets.length === 1);
    const ticketId = db.state.tickets[0].id;

    // ring routing per agent
    const asSales = await sales.get('/admin/conversations.json?status=all&all=1');
    const asSupport = await support.get('/admin/conversations.json?status=all&all=1');
    const asOwner = await owner.get('/admin/conversations.json?status=all&all=1');
    const rowFor = (r) => r.json.conversations.find((c) => c.id === convId);
    check('dept ring: Sales agent + owner ring, Support agent does not',
      rowFor(asSales).ring_for_me === true
      && rowFor(asOwner).ring_for_me === true
      && rowFor(asSupport).ring_for_me === false
      && rowFor(asSales).department_name === 'Sales');
    const filtered = await owner.get('/admin/conversations.json?status=open&department=' + supportDept.id);
    check('dept filter: Support filter hides the Sales chat',
      !filtered.json.conversations.some((c) => c.id === convId));
    const inbox = await owner.get('/admin?status=open');
    check('console: department badge + filter + Tickets menubar link',
      inbox.text.includes('🏢 Sales')
      && inbox.text.includes('chat-department-filter')
      && inbox.text.includes('href="/admin/tickets"'));

    // ---------- transfer can change department ----------
    ({ csrf } = await owner.csrf('/admin/conversations/' + convId));
    res = await owner.req('POST', '/admin/conversations/' + convId + '/transfer', {
      ...formH,
      body: new URLSearchParams({
        _csrf: csrf, agent_id: '3', department_id: String(supportDept.id),
      }).toString(),
    });
    const convRow = db.state.conversations.find((c) => c.id === convId);
    check('transfer: agent + department both change',
      res.json && res.json.ok === true
      && convRow.joined_agent_id === 3
      && convRow.department_id === supportDept.id
      && res.json.department.name === 'Support', res.text.slice(0, 300));
    // department change gate: Sales agent (not joined) refused
    const salesThreadCsrf = (await sales.csrf('/admin/conversations/' + convId)).csrf;
    res = await sales.req('POST', '/admin/conversations/' + convId + '/department', {
      ...formH,
      body: new URLSearchParams({ _csrf: salesThreadCsrf, department_id: String(salesDept.id) }).toString(),
    });
    check('dept change: non-joined agent refused server-side',
      res.status === 409 && convRow.department_id === supportDept.id);
    const supportCsrf = (await support.csrf('/admin/conversations/' + convId)).csrf;
    res = await support.req('POST', '/admin/conversations/' + convId + '/department', {
      ...formH,
      body: new URLSearchParams({ _csrf: supportCsrf, department_id: String(salesDept.id) }).toString(),
    });
    check('dept change: joined agent can change department',
      res.json && res.json.ok === true && convRow.department_id === salesDept.id);

    // ---------- triggers ----------
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/triggers', {
      _csrf: csrf, name: 'Product help', condition_type: 'url_contains',
      condition_value: '/product/', message: 'Questions about this product?', enabled: '1',
    });
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/triggers', {
      _csrf: csrf, name: 'Welcome back', condition_type: 'returning_visitor',
      condition_value: '', message: 'Welcome back to {shop}!', enabled: '1',
    });
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/triggers', {
      _csrf: csrf, name: 'Bad', condition_type: 'time_on_page',
      condition_value: '0', message: 'hi', enabled: '1',
    });
    check('triggers: created, invalid rejected',
      db.state.triggers.length === 2
      && String(res.headers.get('location') || '').includes('error='));
    res = await customer.get('/api/config');
    check('triggers: enabled rules reach the widget (variables substituted)',
      res.json.config.triggers.length === 2
      && res.json.config.triggers.some((t) => t.message === 'Welcome back to Goince!'));
    const triggerId = db.state.triggers[0].id;
    ({ csrf } = await owner.csrf('/admin/settings'));
    await owner.postForm('/admin/settings/triggers/' + triggerId + '/toggle', { _csrf: csrf });
    res = await customer.get('/api/config');
    check('triggers: turning one off hides it from the widget',
      res.json.config.triggers.length === 1);
    const salesTrigCsrf = (await sales.csrf('/admin/settings')).csrf;
    res = await sales.postForm('/admin/settings/triggers', {
      _csrf: salesTrigCsrf, name: 'Hacked', condition_type: 'widget_opened',
      condition_value: '', message: 'hi', enabled: '1',
    });
    check('triggers: non-owner cannot create (server-side)',
      res.status === 403 && db.state.triggers.length === 2);

    // ---------- shortcuts ----------
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/canned', {
      _csrf: csrf, title: 'Payment', shortcut: 'payment',
      body: 'You can pay by Cash on Delivery.',
    });
    check('shortcut: canned reply saved with /payment',
      db.state.canned.some((c) => c.shortcut === 'payment'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/canned', {
      _csrf: csrf, title: 'Payment again', shortcut: 'payment', body: 'dup',
    });
    check('shortcut: duplicate /payment rejected',
      !db.state.canned.some((c) => c.title === 'Payment again')
      && String(res.headers.get('location') || '').includes('already%20used'));
    ({ csrf } = await owner.csrf('/admin/settings'));
    res = await owner.postForm('/admin/settings/canned', {
      _csrf: csrf, title: 'Bad', shortcut: 'two words', body: 'x',
    });
    check('shortcut: invalid shortcut rejected',
      !db.state.canned.some((c) => c.title === 'Bad'));
    const thread = await support.get('/admin/conversations/' + convId);
    check('shortcut: composer picker shows /payment + department/ticket panels',
      thread.text.includes('data-shortcut="payment"')
      && thread.text.includes('/payment')
      && thread.text.includes('chat-department-select')
      && thread.text.includes('/admin/tickets/' + ticketId));

    // ---------- tickets view / update / reply ----------
    const ticketsPage = await owner.get('/admin/tickets');
    check('tickets: list shows offline ticket with priority/status',
      ticketsPage.text.includes('Ticket') && ticketsPage.text.includes('#' + ticketId)
      && ticketsPage.text.includes('Offline message'));
    // assign to Sales agent + urgent (owner)
    ({ csrf } = await owner.csrf('/admin/tickets/' + ticketId));
    res = await owner.req('POST', '/admin/tickets/' + ticketId + '/update', {
      ...formH,
      body: new URLSearchParams({
        _csrf: csrf, priority: 'urgent', status: 'open',
        assignee_agent_id: '2', department_id: String(salesDept.id),
      }).toString(),
    });
    check('ticket update: priority/assignee/department saved',
      res.json && res.json.ok === true
      && res.json.ticket.priority === 'urgent'
      && res.json.ticket.assigneeName === 'Sales Agent');
    // Support agent cannot update or reply (not assignee/owner/joined? joined is Support!)
    // Support IS joined to the chat, so reply is allowed for them;
    // update is assignee/owner only.
    const supportTicketCsrf = (await support.csrf('/admin/tickets/' + ticketId)).csrf;
    res = await support.req('POST', '/admin/tickets/' + ticketId + '/update', {
      ...formH,
      body: new URLSearchParams({
        _csrf: supportTicketCsrf, priority: 'low', status: 'resolved',
        assignee_agent_id: '3', department_id: '',
      }).toString(),
    });
    check('ticket update: non-assignee agent refused server-side',
      res.status === 403 && db.state.tickets[0].priority === 'urgent');
    // assignee replies via chat: chat is joined by Support, so
    // Sales gets a plain refusal; owner unassigns via leave first.
    const salesTicketCsrf = (await sales.csrf('/admin/tickets/' + ticketId)).csrf;
    res = await sales.req('POST', '/admin/tickets/' + ticketId + '/reply', {
      ...formH,
      body: new URLSearchParams({ _csrf: salesTicketCsrf, message: 'Checking now', channel: 'chat' }).toString(),
    });
    check('ticket reply: chat joined by another agent refuses plainly',
      res.status === 409 && /already joined/.test(res.json.error));
    // Support leaves, then assignee reply claims + sends
    const supportLeaveCsrf = (await support.csrf('/admin/conversations/' + convId)).csrf;
    await support.req('POST', '/admin/conversations/' + convId + '/leave', {
      ...formH, body: new URLSearchParams({ _csrf: supportLeaveCsrf }).toString(),
    });
    const salesTicketCsrf2 = (await sales.csrf('/admin/tickets/' + ticketId)).csrf;
    res = await sales.req('POST', '/admin/tickets/' + ticketId + '/reply', {
      ...formH,
      body: new URLSearchParams({
        _csrf: salesTicketCsrf2, message: 'Your parcel is on the way.', channel: 'auto',
      }).toString(),
    });
    check('ticket reply: assignee reply goes into the chat, ticket Pending',
      res.json && res.json.ok === true && res.json.channel === 'chat'
      && db.state.messages.some((m) => m.sender === 'admin' && m.message === 'Your parcel is on the way.')
      && db.state.tickets[0].status === 'pending'
      && db.state.ticketReplies.length === 1, res.text.slice(0, 300));
    // close the chat, reply by email through the shop webhook
    const salesCloseCsrf = (await sales.csrf('/admin/conversations/' + convId)).csrf;
    await sales.req('POST', '/admin/conversations/' + convId + '/status', {
      ...formH,
      body: new URLSearchParams({ _csrf: salesCloseCsrf, status: 'closed' }).toString(),
    });
    global.__shopCalls = [];
    const salesTicketCsrf3 = (await sales.csrf('/admin/tickets/' + ticketId)).csrf;
    res = await sales.req('POST', '/admin/tickets/' + ticketId + '/reply', {
      ...formH,
      body: new URLSearchParams({
        _csrf: salesTicketCsrf3, message: 'Delivered today, thank you!', channel: 'auto',
      }).toString(),
    });
    await sleep(50);
    check('ticket reply: closed chat replies by email via shop webhook',
      res.json && res.json.ok === true && res.json.channel === 'email'
      && (global.__shopCalls || []).some((c) => c.body.type === 'ticket-reply'
        && c.body.to === 'rahim@example.com'
        && c.body.message === 'Delivered today, thank you!'),
      JSON.stringify(global.__shopCalls));
    // resolve the ticket, then convert the closed chat -> new ticket
    ({ csrf } = await owner.csrf('/admin/tickets/' + ticketId));
    await owner.req('POST', '/admin/tickets/' + ticketId + '/update', {
      ...formH,
      body: new URLSearchParams({
        _csrf: csrf, priority: 'urgent', status: 'resolved',
        assignee_agent_id: '2', department_id: String(salesDept.id),
      }).toString(),
    });
    check('ticket: resolved stamps resolved_at',
      db.state.tickets[0].status === 'resolved' && !!db.state.tickets[0].resolved_at);
    const ownerThreadCsrf = (await owner.csrf('/admin/conversations/' + convId)).csrf;
    res = await owner.req('POST', '/admin/conversations/' + convId + '/ticket', {
      ...formH,
      body: new URLSearchParams({ _csrf: ownerThreadCsrf, priority: 'high' }).toString(),
    });
    check('ticket: closed chat converts to a new ticket',
      res.json && res.json.ok === true && res.json.created === true
      && db.state.tickets.length === 2
      && res.json.ticket.priority === 'high'
      && res.json.ticket.source === 'chat');
    const ownerThreadCsrf2 = (await owner.csrf('/admin/conversations/' + convId)).csrf;
    res = await owner.req('POST', '/admin/conversations/' + convId + '/ticket', {
      ...formH,
      body: new URLSearchParams({ _csrf: ownerThreadCsrf2 }).toString(),
    });
    check('ticket: converting again returns the existing ticket',
      res.json && res.json.created === false && db.state.tickets.length === 2);
    const detail = await owner.get('/admin/tickets/' + res.json.ticket.id);
    check('ticket detail: reply form + conversation + controls',
      detail.text.includes('Reply to customer')
      && detail.text.includes('Send by')
      && detail.text.includes('Assignee'));

    // ---------- widget source: picker + once-per-session triggers ----------
    const widgetJs = read('public/js/live-chat.js');
    const widgetEjs = read('views/partials/live-chat-widget.ejs');
    check('widget: department picker + trigger engine (once per session)',
      widgetEjs.includes('glc-department-select')
      && widgetJs.includes('renderDepartments')
      && widgetJs.includes('departmentId: selectedDepartmentId')
      && widgetJs.includes("sessionStorage.setItem('glc-trigger-'")
      && widgetJs.includes('fireWidgetOpenedTriggers')
      && widgetJs.includes('returning_visitor')
      && widgetJs.includes('url_contains')
      && widgetJs.includes('time_on_page'));
    const convEjs = read('chat-service/views/conversation.ejs');
    check('composer: /shortcut picker filters by shortcut, Tab inserts',
      convEjs.includes("getAttribute('data-shortcut')")
      && convEjs.includes("ev.key === 'Tab'"));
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
