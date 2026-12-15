// Multiple chat agents (feat/chat-agents-join-sounds-video).
//
// chat_admin_users is no longer "the one chat login": it is the agent
// table. The pre-existing single Chat Login row migrates to the owner
// agent (shop_managed = 1) — see ensureLegacyOwnerAgent below — and
// the owner adds further agents from console Settings > Agents.
// Passwords are bcrypt hashes only. Shop-admin sign-in (shop-auth.js)
// remains a separate path; a shop Owner session is owner-level here,
// a shop Manager/Staff session with chats.manage is a non-owner agent
// identity (the shop role already distinguishes them, so agent
// management is not handed to every chats.manage holder).
'use strict';

const bcrypt = require('bcryptjs');
const { DUMMY_HASH } = require('./shop-auth');

function cleanEmail(value) {
  return String(value || '').trim().toLowerCase();
}
function isValidEmail(value) {
  const email = String(value || '').trim();
  return email.length >= 3 && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function isBcryptHash(value) {
  return typeof value === 'string'
    && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value);
}
function cleanName(value) {
  return String(value == null ? '' : value).trim().slice(0, 120);
}
function agentKeyFor(row) {
  if (!row) return null;
  if (row.id) return 'agent:' + row.id;
  return 'agent-email:' + cleanEmail(row.email);
}
// Stable identity key for joined_by / sender snapshots. Local agents
// use their row id; shop sign-ins (no chat_admin_users row) use their
// shop email, so two shop admins never look like the same person.
function identityKey(identity) {
  if (!identity) return null;
  if (identity.agentId) return 'agent:' + identity.agentId;
  if (identity.key) return identity.key;
  if (identity.source === 'shop') return 'shop:' + cleanEmail(identity.email);
  if (identity.email) return 'agent-email:' + cleanEmail(identity.email);
  return null;
}
function publicAgent(row) {
  if (!row) return null;
  return {
    id: row.id ? Number(row.id) : null,
    name: cleanName(row.name) || cleanEmail(row.email),
    email: cleanEmail(row.email),
    isActive: row.is_active === undefined || row.is_active === null ? true : !!Number(row.is_active),
    isOwner: !!Number(row.is_owner || 0),
    role: (!!Number(row.is_owner || 0) || row.role === 'admin') ? 'admin' : 'agent',
    shopManaged: !!Number(row.shop_managed || 0),
    key: agentKeyFor(row),
    avatarName: /^[a-f0-9]{32}\.(jpg|png|gif|webp)$/.test(String(row.avatar_name || ''))
      ? String(row.avatar_name) : null,
    avatarUrl: /^[a-f0-9]{32}\.(jpg|png|gif|webp)$/.test(String(row.avatar_name || ''))
      ? '/avatars/' + String(row.avatar_name) : null,
    // 2FA state for the Agents list pill — the secret/hashes
    // themselves never leave the row (feat/chat-2fa-logo).
    twoFactorEnabled: (Number(row.two_factor_enabled || 0) === 1
      || row.two_factor_enabled === true) && !!row.two_factor_secret,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

const AGENT_COLUMNS = 'id, email, password, name, is_active, is_owner, shop_managed, role, avatar_name, two_factor_secret, two_factor_enabled, two_factor_backup_codes, two_factor_failed_attempts, two_factor_locked_until, created_at, updated_at';
async function listAgentRows(db) {
  try {
    const [rows] = await db.query(
      'SELECT ' + AGENT_COLUMNS + ' FROM chat_admin_users ORDER BY id ASC');
    return rows || [];
  } catch (e) {
    try {
      const [rows] = await db.query(
        'SELECT id, email, password, name, is_active, is_owner, shop_managed, avatar_name, created_at, updated_at FROM chat_admin_users ORDER BY id ASC');
      return rows || [];
    } catch (e2) { /* fall through to the older shapes */ }
    try {
      const [rows] = await db.query(
        'SELECT id, email, password, name, is_active, is_owner, shop_managed, created_at, updated_at FROM chat_admin_users ORDER BY id ASC');
      return rows || [];
    } catch (e3) { /* fall through to the legacy shape */ }
    // DB the boot migration has not reached yet (no agent columns):
    // the old single-row shape still reads as one legacy identity.
    const [rows] = await db.query('SELECT id, email, password FROM chat_admin_users ORDER BY id ASC')
      .catch(() => [[]]);
    return rows || [];
  }
}

// Migration of the old single Chat Login: exactly one row and nobody
// flagged owner/shop-managed yet => that row IS the owner identity
// the shop panel manages. Persist the flags best-effort so adding a
// second agent later cannot lose track of which row is the owner's.
async function ensureLegacyOwnerAgent(db, rows) {
  const list = rows || await listAgentRows(db);
  if (list.length === 1 && !Number(list[0].is_owner || 0) && !Number(list[0].shop_managed || 0)) {
    list[0].is_owner = 1;
    list[0].shop_managed = 1;
    if (!cleanName(list[0].name)) list[0].name = 'Owner';
    if (list[0].is_active === undefined || list[0].is_active === null) list[0].is_active = 1;
    try {
      await db.query(
        'UPDATE chat_admin_users SET is_owner = 1, shop_managed = 1, name = COALESCE(NULLIF(name, \'\'), ?) WHERE id = ?',
        ['Owner', list[0].id]);
    } catch (e) { /* columns not migrated yet — in-memory flags still apply */ }
  }
  return list;
}
async function listAgents(db) {
  const rows = await ensureLegacyOwnerAgent(db);
  return rows.map(publicAgent);
}

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
function requireOwner(actor) {
  if (!actor || !actor.isOwner) {
    throw fail(403, 'Only the owner can manage chat agents.');
  }
}
function activeAgents(rows) {
  return rows.map(publicAgent).filter((a) => a.isActive);
}
function guardRemoval(rows, target, actor, verb) {
  const agents = rows.map(publicAgent);
  const me = agents.find((a) => a.id === Number(target.id));
  if (actor && actor.agentId && Number(actor.agentId) === Number(target.id)) {
    throw fail(400, 'You cannot ' + verb + ' your own agent account while signed in with it.');
  }
  if (me && me.shopManaged) {
    throw fail(400, 'This is the Chat Login set from the shop admin panel. Remove or change it in shop Settings > Messages > Chat Login.');
  }
  const remainingActive = agents.filter((a) => a.isActive && a.id !== Number(target.id));
  if (me && me.isActive && me.isOwner
    && !remainingActive.some((a) => a.isOwner)) {
    throw fail(400, 'At least one active owner must remain, so this agent cannot be ' + (verb === 'delete' ? 'deleted' : 'disabled') + '.');
  }
  if (me && me.isActive && remainingActive.length === 0) {
    throw fail(400, 'At least one active agent must remain, so this agent cannot be ' + (verb === 'delete' ? 'deleted' : 'disabled') + '.');
  }
}

async function createAgent(db, actor, input) {
  requireOwner(actor);
  const name = cleanName(input && input.name);
  const email = cleanEmail(input && input.email);
  const password = String((input && input.password) || '');
  if (!name) throw fail(400, 'Please give the agent a name.');
  if (!isValidEmail(email)) throw fail(400, 'That email address does not look valid.');
  if (password.length < 8) throw fail(400, 'The agent password must be at least 8 characters.');
  const rows = await ensureLegacyOwnerAgent(db);
  if (rows.some((r) => cleanEmail(r.email) === email)) {
    throw fail(409, 'An agent with that email already exists.');
  }
  const hash = await bcrypt.hash(password, 10);
  const role = input && input.role === 'admin' ? 'admin' : 'agent';
  const [result] = await db.query(
    'INSERT INTO chat_admin_users (email, password, name, is_active, is_owner, shop_managed) VALUES (?, ?, ?, 1, 0, 0)',
    [email, hash, name]);
  if (role === 'admin') {
    try {
      await db.query('UPDATE chat_admin_users SET role = ? WHERE id = ?', [role, result.insertId]);
    } catch (e) { /* role column not migrated yet */ }
  }
  return { id: result.insertId, name, email, isActive: true, isOwner: false, shopManaged: false, role };
}

async function findAgentRow(db, id) {
  const rows = await ensureLegacyOwnerAgent(db);
  return { rows, row: rows.find((r) => Number(r.id) === Number(id)) || null };
}

async function renameAgent(db, actor, id, nameInput) {
  requireOwner(actor);
  const name = cleanName(nameInput);
  if (!name) throw fail(400, 'Please give the agent a name.');
  const { row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  await db.query('UPDATE chat_admin_users SET name = ? WHERE id = ?', [name, row.id]);
  return publicAgent({ ...row, name });
}

async function resetAgentPassword(db, actor, id, passwordInput) {
  requireOwner(actor);
  const password = String(passwordInput || '');
  if (password.length < 8) throw fail(400, 'The agent password must be at least 8 characters.');
  const { row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  const hash = await bcrypt.hash(password, 10);
  await db.query('UPDATE chat_admin_users SET password = ? WHERE id = ?', [hash, row.id]);
  return publicAgent(row);
}

async function setAgentActive(db, actor, id, active) {
  requireOwner(actor);
  const { rows, row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  if (!active) guardRemoval(rows, row, actor, 'disable');
  await db.query('UPDATE chat_admin_users SET is_active = ? WHERE id = ?', [active ? 1 : 0, row.id]);
  return publicAgent({ ...row, is_active: active ? 1 : 0 });
}

async function setAgentRole(db, actor, id, roleInput) {
  requireOwner(actor);
  const role = roleInput === 'admin' ? 'admin' : 'agent';
  const { row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  if (Number(row.is_owner || 0)) throw fail(400, 'The owner is always an Admin.');
  await db.query('UPDATE chat_admin_users SET role = ? WHERE id = ?', [role, row.id]);
  return publicAgent({ ...row, role });
}

async function deleteAgent(db, actor, id) {
  requireOwner(actor);
  const { rows, row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  guardRemoval(rows, row, actor, 'delete');
  // Past messages keep their sender_name snapshot; nothing else is
  // deleted with the agent.
  await db.query('DELETE FROM chat_admin_users WHERE id = ?', [row.id]);
  return publicAgent(row);
}

// My Profile (feat/chat-profile-page): an agent changes their OWN
// email / password. The caller (server.js) has already proven the
// signed-in identity owns this row and confirmed the current
// password; these helpers own validation + uniqueness only. The
// owner Chat Login (shop_managed) row is NOT exempt: changing its
// email here works and the new email signs in — but saving Chat
// Login again in the shop panel pushes the shop-stored email +
// password back over it (the profile page says so).
async function changeAgentEmail(db, id, emailInput) {
  const email = cleanEmail(emailInput);
  if (!isValidEmail(email)) throw fail(400, 'That email address does not look valid — please check it and try again. Nothing was changed.');
  const { rows, row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  if (cleanEmail(row.email) === email) {
    throw fail(400, 'That is already your email address — nothing was changed.');
  }
  if (rows.some((r) => Number(r.id) !== Number(row.id) && cleanEmail(r.email) === email)) {
    throw fail(409, 'That email already belongs to another chat agent, so it cannot be used here. Nothing was changed.');
  }
  await db.query('UPDATE chat_admin_users SET email = ? WHERE id = ?', [email, row.id]);
  return publicAgent({ ...row, email });
}

async function changeAgentPassword(db, id, passwordInput) {
  const password = String(passwordInput || '');
  if (password.length < 8) throw fail(400, 'The new password must be at least 8 characters. Nothing was changed.');
  const { row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  const hash = await bcrypt.hash(password, 10);
  await db.query('UPDATE chat_admin_users SET password = ? WHERE id = ?', [hash, row.id]);
  return publicAgent(row);
}

async function renameOwnAgent(db, id, nameInput) {
  const name = cleanName(nameInput);
  if (!name) throw fail(400, 'Please give your name. Nothing was changed.');
  const { row } = await findAgentRow(db, id);
  if (!row) throw fail(404, 'Agent not found.');
  await db.query('UPDATE chat_admin_users SET name = ? WHERE id = ?', [name, row.id]);
  return publicAgent({ ...row, name });
}

// Shop-pushed Chat Login (Settings > Messages): maps to the ONE
// shop-managed owner agent. Setting it updates/creates that identity
// only — other agents are never touched. An email that already
// belongs to a different (non-shop-managed) agent is refused 409
// rather than stealing that agent's account.
async function setChatLogin(db, emailInput, passwordHash) {
  const email = cleanEmail(emailInput);
  const rows = await ensureLegacyOwnerAgent(db);
  const shopManaged = rows.find((r) => Number(r.shop_managed || 0)) || null;
  const byEmail = rows.find((r) => cleanEmail(r.email) === email) || null;
  if (byEmail && (!shopManaged || Number(byEmail.id) !== Number(shopManaged.id))) {
    throw fail(409, 'That email already belongs to another chat agent. Use a different email for the Chat Login, or remove that agent first.');
  }
  if (shopManaged) {
    try {
      await db.query(
        'UPDATE chat_admin_users SET email = ?, password = ?, is_active = 1, is_owner = 1, shop_managed = 1, name = COALESCE(NULLIF(name, \'\'), ?) WHERE id = ?',
        [email, passwordHash, 'Owner', shopManaged.id]);
    } catch (e) {
      // Unmigrated DB: old columns only.
      await db.query('UPDATE chat_admin_users SET email = ?, password = ? WHERE id = ?',
        [email, passwordHash, shopManaged.id]);
    }
    return { id: shopManaged.id, email };
  }
  try {
    const [result] = await db.query(
      'INSERT INTO chat_admin_users (email, password, name, is_active, is_owner, shop_managed) VALUES (?, ?, ?, 1, 1, 1)',
      [email, passwordHash, 'Owner']);
    return { id: result.insertId, email };
  } catch (e) {
    const [result] = await db.query(
      'INSERT INTO chat_admin_users (email, password) VALUES (?, ?)', [email, passwordHash]);
    return { id: result.insertId, email };
  }
}

// Clearing removes ONLY the shop-managed identity. Other agents stay.
// Removing the last local agent is allowed here (unlike console
// agent management) because shop-admin sign-in remains — that was
// the original Chat Login contract.
async function clearChatLogin(db) {
  const rows = await ensureLegacyOwnerAgent(db);
  const shopManaged = rows.find((r) => Number(r.shop_managed || 0));
  if (!shopManaged) return { removed: false };
  await db.query('DELETE FROM chat_admin_users WHERE id = ?', [shopManaged.id]);
  return { removed: true, id: shopManaged.id, key: agentKeyFor(shopManaged) };
}

// Verify any active agent's email + password. Same fail-closed /
// dummy-compare behaviour as before; disabled agents cannot sign in.
async function verifyLocalChatLogin(db, email, password) {
  const failResult = { ok: false };
  const submitted = String(password || '');
  const wanted = cleanEmail(email);
  if (!db || typeof db.query !== 'function' || !wanted || !submitted) {
    try { await bcrypt.compare(submitted || 'x', DUMMY_HASH); } catch (e) { /* ignore */ }
    return failResult;
  }
  let rows;
  try {
    rows = await ensureLegacyOwnerAgent(db);
  } catch (err) {
    try { await bcrypt.compare(submitted, DUMMY_HASH); } catch (e) { /* ignore */ }
    return failResult;
  }
  const row = rows.find((r) => cleanEmail(r.email) === wanted) || null;
  const agent = row ? publicAgent(row) : null;
  if (!row || !agent.isActive || typeof row.password !== 'string') {
    try { await bcrypt.compare(submitted, DUMMY_HASH); } catch (e) { /* ignore */ }
    return failResult;
  }
  let passwordOk = false;
  try {
    passwordOk = await bcrypt.compare(submitted, row.password);
  } catch (err) {
    return failResult;
  }
  if (!passwordOk) return failResult;
  return {
    ok: true,
    email: agent.email,
    name: agent.name,
    agentId: agent.id,
    key: agent.key,
    source: 'agent',
    roleName: agent.isOwner ? 'Owner' : 'Agent',
    isOwner: agent.isOwner,
    avatarUrl: agent.avatarUrl || null,
  };
}

module.exports = {
  cleanEmail, isValidEmail, isBcryptHash, cleanName,
  agentKeyFor, identityKey, publicAgent,
  listAgentRows, ensureLegacyOwnerAgent, listAgents,
  createAgent, renameAgent, resetAgentPassword, setAgentActive, setAgentRole, deleteAgent,
  changeAgentEmail, changeAgentPassword, renameOwnAgent,
  setChatLogin, clearChatLogin, verifyLocalChatLogin,
};
