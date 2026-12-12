// Shop-admin login for the chat service (fix/chat-admin-login-shop-accounts).
//
// The chat admin signs in with their EXISTING shop admin email +
// password (or the separate chat login the owner may set from the
// shop admin panel — lib/chat-login.js; there is no env hash). At
// login time this service READS the shop database (read-only):
//   admins — email, password (bcrypt hash), role, role_id
//   roles  — one row per role: name, permissions (JSON array), is_system
// Sign-in is allowed ONLY when the admin's effective permissions
// include 'chats.manage'. Owner always has every permission — the
// same rule as the shop (lib/roles.js resolveAdminPermissions).
//
// This file is deliberately SELF-CONTAINED (it does not require the
// shop's lib/roles.js or lib/permissions.js): the chat service may be
// deployed as its own folder with only chat-service/ in the app root,
// where ../../lib does not exist. The frozen legacy role sets below
// mirror lib/permissions.js SYSTEM_ROLE_PERMISSIONS, and
// scripts/test-chat-subdomain-service.js asserts they stay identical
// to the shop's — if the shop ever changes a frozen set, the test
// fails here first instead of the two services silently disagreeing.
//
// Fail closed throughout: unknown email, wrong password, missing
// chats.manage, shop DB unreachable, malformed hash — every failure
// returns { ok: false } and the caller shows the SAME generic error,
// so the response never reveals which check failed. Only SELECTs are
// ever issued against the shop DB, through parameterised queries.
'use strict';

const bcrypt = require('bcryptjs');

// Frozen legacy sets — mirror of lib/permissions.js
// SYSTEM_ROLE_PERMISSIONS.manager / .staff. Owner needs no list:
// the Owner rule below grants everything, exactly as in the shop.
const LEGACY_ROLE_PERMISSIONS = {
  manager: [
    'dashboard.view',
    'products.view', 'products.manage', 'products.variants',
    'categories.manage', 'banners.manage', 'stock-alerts.manage', 'inventory.manage',
    'orders.view', 'orders.manage', 'activity.view', 'reports.view',
    'customers.manage', 'coupons.manage',
    'reviews.manage', 'chats.manage', 'messages.manage',
  ],
  staff: ['products.view', 'orders.view', 'activity.view'],
};

// A valid bcrypt hash used ONLY to keep an unknown-email refusal
// taking about as long as a wrong-password refusal (no timing oracle
// for whether the email exists). It matches no password anyone would
// type; it is not a credential.
const DUMMY_HASH = '$2a$10$H6tGXBNZcoFRs1hoezFxLeur9pK01eOMuJUyjp8W.ae1z8837sifi';

function cap(name) {
  const s = String(name || 'staff').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Stored role permissions are a JSON array of permission ids.
// Anything unparseable is treated as "no permissions" (fail closed).
function parsePermissions(value) {
  if (Array.isArray(value)) return value.filter((id) => typeof id === 'string');
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((id) => typeof id === 'string');
    } catch (e) { /* fall through */ }
  }
  return [];
}

function isOwnerRoleRow(row) {
  return !!row && (row.is_system === 1 || row.is_system === true) && row.name === 'Owner';
}

// Resolve one shop admin row to its effective chat access, following
// the shop's resolveAdminPermissions (lib/roles.js): role_id (custom
// or system role row) wins; otherwise the seeded system role row for
// the legacy `role` string; otherwise the frozen in-code set. Owner
// always gets every permission. Never throws — on any roles-table
// problem it falls back to the legacy role string.
async function canChatShopAdmin(shopDb, adminRow) {
  if (!adminRow) return { canChat: false, roleName: null, isOwner: false };
  const legacy = String(adminRow.role || 'staff').toLowerCase();
  const legacyFallback = () => {
    if (legacy === 'owner') return { canChat: true, roleName: 'Owner', isOwner: true };
    const perms = LEGACY_ROLE_PERMISSIONS[legacy] || LEGACY_ROLE_PERMISSIONS.staff;
    return { canChat: perms.includes('chats.manage'), roleName: cap(legacy), isOwner: false };
  };
  try {
    if (adminRow.role_id) {
      const [rows] = await shopDb.query('SELECT * FROM roles WHERE id = ?', [adminRow.role_id]);
      if (rows && rows[0]) {
        if (isOwnerRoleRow(rows[0])) return { canChat: true, roleName: rows[0].name, isOwner: true };
        return {
          canChat: parsePermissions(rows[0].permissions).includes('chats.manage'),
          roleName: rows[0].name,
          isOwner: false,
        };
      }
    }
    // No role_id (or a dangling one): prefer the seeded system role row
    // for the legacy role string, else the frozen in-code set.
    const [srows] = await shopDb.query(
      'SELECT * FROM roles WHERE name = ? AND is_system = 1', [cap(legacy)]);
    if (srows && srows[0]) {
      if (legacy === 'owner') return { canChat: true, roleName: srows[0].name, isOwner: true };
      return {
        canChat: parsePermissions(srows[0].permissions).includes('chats.manage'),
        roleName: srows[0].name,
        isOwner: false,
      };
    }
    return legacyFallback();
  } catch (err) {
    return legacyFallback();
  }
}

// Verify a submitted email + password against the SHOP DB's admins
// table, and allow sign-in only when the admin may manage live chat.
// Returns { ok: true, email, roleName, isOwner } on success, or
// { ok: false } for every failure — the caller must show the same
// generic error for all of them.
async function verifyShopAdminLogin(shopDb, email, password) {
  const fail = { ok: false };
  if (!shopDb || typeof shopDb.query !== 'function') return fail;
  const cleanEmail = String(email || '').trim().toLowerCase();
  const submitted = String(password || '');
  if (!cleanEmail || !submitted) return fail;
  let rows;
  try {
    // display_name is the shop admin's chosen name (shown as the
    // agent name in chat); older shop DBs may not have the column.
    try {
      [rows] = await shopDb.query(
        'SELECT id, email, password, role, role_id, display_name FROM admins WHERE email = ? LIMIT 1',
        [cleanEmail]);
    } catch (e) {
      [rows] = await shopDb.query(
        'SELECT id, email, password, role, role_id FROM admins WHERE email = ? LIMIT 1',
        [cleanEmail]);
    }
  } catch (err) {
    // Shop DB unreachable — fail closed, same generic error as a wrong password.
    return fail;
  }
  const adminRow = rows && rows[0];
  if (!adminRow || typeof adminRow.password !== 'string') {
    // Unknown email: still run a bcrypt comparison so the refusal takes
    // about as long as a wrong-password refusal (no timing oracle).
    try { await bcrypt.compare(submitted, DUMMY_HASH); } catch (e) { /* ignore */ }
    return fail;
  }
  let passwordOk = false;
  try {
    passwordOk = await bcrypt.compare(submitted, adminRow.password);
  } catch (err) {
    return fail; // malformed stored hash — fail closed
  }
  if (!passwordOk) return fail;
  const resolved = await canChatShopAdmin(shopDb, adminRow);
  if (!resolved.canChat) return fail;
  return {
    ok: true,
    email: adminRow.email,
    name: String(adminRow.display_name || '').trim() || adminRow.email,
    agentId: null,
    key: 'shop:' + String(adminRow.email || '').trim().toLowerCase(),
    source: 'shop',
    roleName: resolved.roleName,
    isOwner: resolved.isOwner,
  };
}

module.exports = {
  verifyShopAdminLogin,
  canChatShopAdmin,
  parsePermissions,
  LEGACY_ROLE_PERMISSIONS,
  // Shared with lib/chat-login.js so both login paths refuse unknown
  // emails in the same time (no timing oracle on either path).
  DUMMY_HASH,
};
