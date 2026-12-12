// Staff role control (fix/staff-role-control) — unit + stubbed-DB test.
//
// Donal corrected this twice (2026-12-05): "ami tomake jahid role bante
// bolci na" — NO role is pre-built for him, and no "Jahid" role is ever
// created. He gets the CONTROL: Manager / Staff permissions are now
// editable (Owner stays fully locked), any role can be duplicated into
// the add form (unsaved), and the features that had no permission entry
// get one — one Settings permission per tab (settings.manage stays as
// the legacy all-tabs grant), analytics.export, analytics.live_ip and
// activity.confirm — each with a REAL route/UI guard.
//
// No live MySQL needed: config/db is stubbed in the require cache with
// in-memory roles/admins/orders/settings stores, the real server.js +
// routers + EJS render over real HTTP on a throwaway port.
// Checks:
//   1. Unit: registry is 37 entries; the per-tab Settings model
//      (settings.manage = all tabs, per-tab = one tab); every key the
//      Settings save can write maps to exactly one tab (fail closed);
//      canSaveSettingsTab / allowedSettingsTabs; filterGrantable.
//   2. HTTP (a): an Owner edits Manager's permissions and the change
//      takes effect on the next permission check (next login); the
//      rename in the same post is ignored; the change is audit-logged.
//   3. HTTP (b): the Owner role edit still refuses (read-only).
//   4. HTTP (c): a system role still cannot be deleted or renamed.
//   5. HTTP (d): Duplicate copies all permissions into the edit form
//      and saves as a new custom role; nothing is created before save.
//   6. HTTP (e): a role WITHOUT analytics.export gets refused on the
//      export route while analytics.view still opens the page.
//   7. HTTP (f): a role WITHOUT analytics.live_ip sees the live list
//      without IPs (page + /analytics/live JSON).
//   8. HTTP (g): a role WITHOUT the Delivery settings-tab permission
//      cannot save Delivery settings (server refuses) and does not see
//      the Delivery tab; a smuggled Shop field is dropped, never saved.
//   9. HTTP (h): a role WITHOUT activity.confirm cannot confirm/claim
//      a call (or log a 'confirmed' outcome); a role WITH it can.
//  10. Security: a Manager (no staff.manage) cannot open Roles at all;
//      a non-Owner with staff.manage cannot grant a permission they
//      lack (stripped on save, incl. the new entries).
//  11. Direct EJS: role form (permissions-only + duplicate), settings
//      with one allowed tab, analytics without live_ip, activity
//      without activity.confirm.
//  12. Source: no "Jahid" role is created anywhere; the registry drives
//      the editor; every requirePermission id is a real registry id.
//
// Run:  node scripts/test-staff-role-control.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const util = require('util');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const PORT = process.env.TEST_PORT || '3465';
process.env.PORT = PORT;
process.env.SESSION_SECRET = 'test-secret-for-staff-role-control';

const { PERMISSION_GROUPS, ALL_PERMISSIONS, SYSTEM_ROLE_PERMISSIONS, filterGrantable, parsePermissions } = require('../lib/permissions');
const saveSettings = require('../lib/settings-save');
const { CHECKOUT_SETTING_KEYS } = require('../lib/checkout-settings');
const { PRODUCT_DELIVERY_SETTING_KEYS } = require('../lib/product-delivery-settings');
const { RETENTION_SETTING_KEYS } = require('../lib/retention');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(html, needle) { return html.includes(needle); }

// ---------- (1) unit: registry + per-tab Settings model ----------
console.log('Unit (registry + Settings tab model)');
check('registry has 37 permissions', ALL_PERMISSIONS.length === 37, String(ALL_PERMISSIONS.length));
check('all permission ids unique', new Set(ALL_PERMISSIONS).size === ALL_PERMISSIONS.length);
for (const tab of saveSettings.SETTINGS_TABS) {
  check(`per-tab permission exists: settings.${tab}`, ALL_PERMISSIONS.includes(`settings.${tab}`));
}
check('legacy settings.manage still exists (all-tabs grant)',
  ALL_PERMISSIONS.includes('settings.manage'));
check('analytics.export exists', ALL_PERMISSIONS.includes('analytics.export'));
check('analytics.live_ip exists', ALL_PERMISSIONS.includes('analytics.live_ip'));
check('activity.confirm exists', ALL_PERMISSIONS.includes('activity.confirm'));
check('no role named Jahid in the registry or frozen sets',
  !ALL_PERMISSIONS.some((p) => /jahid/i.test(p))
  && !Object.keys(SYSTEM_ROLE_PERMISSIONS).some((r) => /jahid/i.test(r)));

// The model, pinned: settings.manage = every tab; a per-tab entry =
// that one tab only; nothing else opens a tab.
check('canSaveSettingsTab: settings.manage opens every tab',
  saveSettings.SETTINGS_TABS.every((t) => saveSettings.canSaveSettingsTab(['settings.manage'], t)));
check('canSaveSettingsTab: settings.delivery opens Delivery only',
  saveSettings.canSaveSettingsTab(['settings.delivery'], 'delivery')
  && !saveSettings.canSaveSettingsTab(['settings.delivery'], 'shop')
  && !saveSettings.canSaveSettingsTab(['settings.delivery'], 'system'));
check('canSaveSettingsTab: no Settings permission opens no tab',
  saveSettings.SETTINGS_TABS.every((t) => !saveSettings.canSaveSettingsTab(['orders.view'], t)));
check('allowedSettingsTabs: delivery-only admin gets exactly [delivery]',
  JSON.stringify(saveSettings.allowedSettingsTabs(['settings.delivery'])) === JSON.stringify(['delivery']));
check('allowedSettingsTabs: settings.manage gets all 7 tabs in order',
  JSON.stringify(saveSettings.allowedSettingsTabs(['settings.manage'])) === JSON.stringify(saveSettings.SETTINGS_TABS));
check('allowedSettingsTabs: owner (all permissions) gets all 7 tabs',
  saveSettings.allowedSettingsTabs(ALL_PERMISSIONS).length === 7);

// Every key the Settings save can write maps to exactly one tab, so a
// save can never write a key from another tab by accident. The full
// key list is the POST handler's save list, rebuilt here from the
// same sources the handler uses (literals + the three key lists).
const EXPECTED_TAB_KEYS = {
  shop: ['logo_url', 'favicon_url', 'og_image_url', 'shop_phone', 'shop_address', 'facebook_url', 'youtube_url', 'instagram_url', 'shop_email', 'footer_hours', 'footer_about', 'announcement_text', 'hero_title', 'hero_subtitle', 'hero_product_id'],
  payments: ['payment_mode', 'gateway_provider', 'gateway_enabled', 'gateway_mode', 'gateway_store_id', 'gateway_store_password'],
  checkout: CHECKOUT_SETTING_KEYS,
  customers: RETENTION_SETTING_KEYS,
  delivery: ['delivery_charge_inside', 'delivery_charge_outside', 'courier_provider', 'courier_enabled', 'courier_mode', 'steadfast_api_key', 'steadfast_secret_key', 'pathao_client_id', 'pathao_client_secret', 'pathao_username', 'pathao_password', 'pathao_store_id', ...PRODUCT_DELIVERY_SETTING_KEYS],
  // feat/chat-login-admin-control: chat_login_email (display only,
  // written by its own route after the chat service confirms).
  messages: ['sms_provider', 'sms_enabled', 'sms_sender_id', 'sms_endpoint', 'sms_api_key', 'sms_order_status_enabled', 'whatsapp_phone_number_id', 'whatsapp_access_token', 'whatsapp_template_name', 'live_chat_enabled', 'chat_login_email'],
  system: ['backup_retention_days'],
};
let keyMapOk = true;
let keyMapDetail = '';
for (const [tab, keys] of Object.entries(EXPECTED_TAB_KEYS)) {
  for (const key of keys) {
    if (saveSettings.settingsKeyTab(key) !== tab) { keyMapOk = false; keyMapDetail = `${key} -> ${saveSettings.settingsKeyTab(key)} (want ${tab})`; }
  }
  if (JSON.stringify(saveSettings.keysForTab(tab).slice().sort()) !== JSON.stringify(keys.slice().sort())) {
    keyMapOk = false; keyMapDetail = `keysForTab(${tab}) mismatch`;
  }
}
check('settingsKeyTab: every saveable key maps to exactly its own tab', keyMapOk, keyMapDetail);
check('settingsKeyTab: an unmapped key maps to null (fail closed, never saved)',
  saveSettings.settingsKeyTab('shop_phone_number') === null && saveSettings.settingsKeyTab('') === null
  && saveSettings.settingsKeyTab('hero_title2') === null);
check('filterGrantable strips a new per-tab permission the saver lacks',
  !filterGrantable(['settings.delivery', 'orders.view'], ['orders.view']).includes('settings.delivery'));
check('filterGrantable strips analytics.export / live_ip / activity.confirm the saver lacks',
  JSON.stringify(filterGrantable(['analytics.export', 'analytics.live_ip', 'activity.confirm'], ['analytics.view'])) === JSON.stringify([]));

// ---------- fixture stores ----------
const ADMIN_PASSWORD = 'admin123';
const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 8);
const now = new Date();

let rolesStore = [
  { id: 1, name: 'Owner', description: 'Everything — the shop owner.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.owner), is_system: 1, created_at: now },
  { id: 2, name: 'Manager', description: 'Products, orders, customers and inventory.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.manager), is_system: 1, created_at: now },
  { id: 3, name: 'Staff', description: 'Orders + products, view only.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.staff), is_system: 1, created_at: now },
  { id: 4, name: 'Analyst', description: 'Analytics view only.', permissions: JSON.stringify(['analytics.view']), is_system: 0, created_at: now },
  { id: 5, name: 'Delivery Admin', description: 'Delivery settings only.', permissions: JSON.stringify(['settings.delivery']), is_system: 0, created_at: now },
  { id: 6, name: 'Queue Viewer', description: 'Sees the call queue and logs calls, cannot confirm.', permissions: JSON.stringify(['orders.view', 'activity.view', 'orders.manage']), is_system: 0, created_at: now },
  { id: 7, name: 'Queue Confirmer', description: 'Sees the queue and can confirm/claim.', permissions: JSON.stringify(['orders.view', 'activity.view', 'orders.manage', 'activity.confirm']), is_system: 0, created_at: now },
  { id: 8, name: 'Role Manager', description: 'Can manage staff and roles.', permissions: JSON.stringify(['staff.manage', 'orders.view']), is_system: 0, created_at: now },
  { id: 9, name: 'Analyst With IP', description: 'Analytics view + live IPs.', permissions: JSON.stringify(['analytics.view', 'analytics.live_ip']), is_system: 0, created_at: now },
  { id: 10, name: 'Exporter', description: 'Analytics view + CSV export.', permissions: JSON.stringify(['analytics.view', 'analytics.export']), is_system: 0, created_at: now },
];
let adminsStore = [
  { id: 1, email: 'admin@goince.com', password: adminHash, role: 'owner', role_id: 1, created_at: now },
  { id: 2, email: 'manager@goince.com', password: adminHash, role: 'manager', role_id: 2, created_at: now },
  { id: 3, email: 'staff@goince.com', password: adminHash, role: 'staff', role_id: 3, created_at: now },
  { id: 4, email: 'analyst@goince.com', password: adminHash, role: 'staff', role_id: 4, created_at: now },
  { id: 5, email: 'delivery@goince.com', password: adminHash, role: 'staff', role_id: 5, created_at: now },
  { id: 6, email: 'queueviewer@goince.com', password: adminHash, role: 'staff', role_id: 6, created_at: now },
  { id: 7, email: 'queueconfirmer@goince.com', password: adminHash, role: 'staff', role_id: 7, created_at: now },
  { id: 8, email: 'rolemgr@goince.com', password: adminHash, role: 'staff', role_id: 8, created_at: now },
  { id: 9, email: 'analystip@goince.com', password: adminHash, role: 'staff', role_id: 9, created_at: now },
  { id: 10, email: 'exporter@goince.com', password: adminHash, role: 'staff', role_id: 10, created_at: now },
];
let nextRoleId = 11;
let nextAdminId = 11;

let settingsStore = { shop_phone: '01814697896', delivery_charge_inside: '60', delivery_charge_outside: '120' };
let auditLog = [];
let callAttempts = [];

const orderRows = [
  { id: 1, customer_name: 'Buyer One', phone: '01810000001', email: '', address: 'Dhaka', delivery_zone: 'Inside Dhaka', delivery_charge: 60, status: 'Pending', payment_method: 'Cash on Delivery', payment_status: 'Unpaid', total_amount: 370, discount_amount: 0, coupon_code: '', created_at: now, phone_confirmed: 0, phone_confirmed_at: null, cod_collected: 0, cod_collected_at: null, cancel_reason: '', transaction_id: '', courier_name: '', courier_status: '', courier_consignment_id: '', tracking_number: '', claimed_by: null, claimed_at: null },
  { id: 2, customer_name: 'Buyer Two', phone: '01810000002', email: '', address: 'Chittagong', delivery_zone: 'Outside Dhaka', delivery_charge: 120, status: 'Delivered', payment_method: 'Cash on Delivery', payment_status: 'Paid', total_amount: 990, discount_amount: 0, coupon_code: '', created_at: now, phone_confirmed: 1, phone_confirmed_at: now, cod_collected: 1, cod_collected_at: now, cancel_reason: '', transaction_id: '', courier_name: '', courier_status: '', courier_consignment_id: '', tracking_number: '', claimed_by: null, claimed_at: null },
];
const liveVisitorRow = {
  ip: '203.0.113.9', page: '/product/3', last_seen: new Date(Date.now() - 30 * 1000),
  device: 'Mobile', browser: 'Chrome', country_code: 'BD', country_name: 'Bangladesh', city: 'Dhaka',
};

function effectiveOwnerCount() {
  return adminsStore.filter((a) => {
    if (a.role_id) {
      const r = rolesStore.find((x) => x.id === a.role_id);
      return r && r.is_system === 1 && r.name === 'Owner';
    }
    return a.role === 'owner';
  }).length;
}
function effectiveRoleRow(admin) {
  if (admin.role_id) {
    const r = rolesStore.find((x) => x.id === admin.role_id);
    return { id: admin.id, role: admin.role, role_id: admin.role_id, role_name: r ? r.name : null, is_system: r ? r.is_system : 0 };
  }
  return { id: admin.id, role: admin.role, role_id: null, role_name: null, is_system: 0 };
}
function roleByName(name) { return rolesStore.find((r) => r.name === name); }

function rowsFor(sql, params) {
  const s = String(sql).replace(/\s+/g, ' ');
  const p = params || [];
  // --- global middleware (server.js) ---
  if (s.includes("setting_key = 'shop_phone'")) return [{ setting_value: settingsStore.shop_phone || '' }];
  if (s.includes('FROM settings WHERE setting_key IN')) {
    return Object.entries(settingsStore).map(([k, v]) => ({ setting_key: k, setting_value: v }));
  }
  if (s.includes('COUNT(products.id) AS product_count')) return [];
  // --- startup content fixes ---
  if (s.startsWith('UPDATE settings SET setting_value') || s.startsWith('UPDATE products SET name')) return [{ affectedRows: 0 }];
  // --- startup: delivery zones seed check ---
  if (s.includes('zoneCount')) return [{ zoneCount: 1 }];
  if (s === 'SELECT COUNT(*) AS cnt FROM admins') return [{ cnt: adminsStore.length }];
  // --- startup: custom roles table ---
  if (s.includes("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS") && s.includes("TABLE_NAME = 'admins'")) {
    return [{ COLUMN_NAME: 'role' }, { COLUMN_NAME: 'role_id' }];
  }
  if (s.includes('SELECT id, name FROM roles WHERE is_system = 1')) return rolesStore.filter((r) => r.is_system === 1).map((r) => ({ id: r.id, name: r.name }));
  if (s.includes('SELECT id, role FROM admins WHERE role_id IS NULL')) return [];
  if (s.startsWith('CREATE TABLE IF NOT EXISTS roles') || s.startsWith('ALTER TABLE admins ADD COLUMN role_id')) return [];
  // --- admin login ---
  if (s.includes('FROM admins WHERE email = ?')) {
    const a = adminsStore.find((x) => x.email === p[0]);
    return a ? [{ ...a }] : [];
  }
  // --- role resolution (login + systemRoleId) ---
  if (s.includes('SELECT * FROM roles WHERE id = ?')) {
    const r = rolesStore.find((x) => String(x.id) === String(p[0]));
    return r ? [{ ...r }] : [];
  }
  if (s.includes('SELECT * FROM roles WHERE name = ? AND is_system = 1')) {
    const r = rolesStore.find((x) => x.name === p[0] && x.is_system === 1);
    return r ? [{ ...r }] : [];
  }
  if (s.includes('SELECT id FROM roles WHERE name = ? AND is_system = 1')) {
    const r = rolesStore.find((x) => x.name === p[0] && x.is_system === 1);
    return r ? [{ id: r.id }] : [];
  }
  // --- staff page ---
  if (s.includes('SELECT id, email, role, role_id, created_at FROM admins ORDER BY id ASC')) {
    return adminsStore.map((a) => ({ id: a.id, email: a.email, role: a.role, role_id: a.role_id, created_at: a.created_at }));
  }
  if (s.includes('SELECT id, name, description, is_system FROM roles ORDER BY')) {
    return rolesStore.map((r) => ({ id: r.id, name: r.name, description: r.description, is_system: r.is_system }));
  }
  // --- effective role / owner count helpers ---
  if (s.includes('FROM admins a LEFT JOIN roles r ON r.id = a.role_id WHERE a.id = ?')) {
    const a = adminsStore.find((x) => String(x.id) === String(p[0]));
    return a ? [effectiveRoleRow(a)] : [];
  }
  if (s.includes("SELECT COUNT(*) AS cnt FROM admins a LEFT JOIN roles r")) return [{ cnt: effectiveOwnerCount() }];
  if (s.includes('UPDATE admins SET role = ?, role_id = ? WHERE id = ?')) {
    const a = adminsStore.find((x) => String(x.id) === String(p[2]));
    if (a) { a.role = p[0]; a.role_id = p[1]; }
    return [{ affectedRows: a ? 1 : 0 }];
  }
  // --- roles list / load / save / delete ---
  if (s.includes('SELECT r.*, COUNT(a.id) AS member_count FROM roles r LEFT JOIN admins a')) {
    return rolesStore.map((r) => ({ ...r, member_count: adminsStore.filter((a) => a.role_id === r.id).length }));
  }
  if (s.includes('SELECT id FROM roles WHERE name = ? AND id != ?')) {
    const r = rolesStore.find((x) => x.name === p[0] && String(x.id) !== String(p[1]));
    return r ? [{ id: r.id }] : [];
  }
  if (s.includes('SELECT id FROM roles WHERE name = ?')) {
    const r = rolesStore.find((x) => x.name === p[0]);
    return r ? [{ id: r.id }] : [];
  }
  if (s.includes('INSERT INTO roles (name, description, permissions, is_system)')) {
    rolesStore.push({ id: nextRoleId, name: p[0], description: p[1], permissions: p[2], is_system: 0, created_at: now });
    return [{ insertId: nextRoleId++ }];
  }
  if (s.includes('UPDATE roles SET permissions = ? WHERE id = ?')) {
    const r = rolesStore.find((x) => String(x.id) === String(p[1]));
    if (r) r.permissions = p[0];
    return [{ affectedRows: r ? 1 : 0 }];
  }
  if (s.includes('UPDATE roles SET name = ?, description = ?, permissions = ? WHERE id = ?')) {
    const r = rolesStore.find((x) => String(x.id) === String(p[3]));
    if (r) { r.name = p[0]; r.description = p[1]; r.permissions = p[2]; }
    return [{ affectedRows: r ? 1 : 0 }];
  }
  if (s.includes('SELECT COUNT(*) AS cnt FROM admins WHERE role_id = ?')) {
    return [{ cnt: adminsStore.filter((a) => String(a.role_id) === String(p[0])).length }];
  }
  if (s.includes('DELETE FROM roles WHERE id = ?')) {
    const i = rolesStore.findIndex((x) => String(x.id) === String(p[0]));
    if (i >= 0) rolesStore.splice(i, 1);
    return [{ affectedRows: i >= 0 ? 1 : 0 }];
  }
  // --- audit log ---
  if (s.includes('INSERT INTO admin_audit_log')) {
    auditLog.push({ adminId: p[0], adminEmail: p[1], action: p[2], entityType: p[3], entityId: p[4], details: p[5] });
    return [{ insertId: auditLog.length }];
  }
  // --- settings save / re-read ---
  if (s.includes('INSERT INTO settings (setting_key, setting_value)')) {
    settingsStore[p[0]] = p[1];
    return [{ affectedRows: 1 }];
  }
  if (s.includes("SELECT setting_value FROM settings WHERE setting_key = '")) {
    const key = s.match(/setting_key = '([^']+)'/)[1];
    return settingsStore[key] !== undefined ? [{ setting_value: settingsStore[key] }] : [];
  }
  if (s.includes('SELECT id, name FROM products ORDER BY created_at DESC')) return [];
  // --- analytics ---
  if (s.includes('FROM site_visits v')) return [{ ...liveVisitorRow }];
  if (s.includes('COUNT(DISTINCT session_key) AS c FROM site_visits WHERE last_seen_at >=')) return [{ c: 1 }];
  if (s.includes('COUNT(DISTINCT session_key) AS c FROM site_visits WHERE visit_date = ?')) return [{ c: 5 }];
  if (s.includes('COUNT(DISTINCT CASE WHEN visit_date')) {
    return [{ today: 5, yesterday: 3, week: 12, month: 40, year: 120, allTime: 120 }];
  }
  if (s.includes('SELECT visit_date AS day, COUNT(DISTINCT session_key) AS visitors FROM site_visits')) return [];
  if (s.includes('SELECT session_key, MIN(visit_date) AS first_seen FROM site_visits')) return [];
  if (s.includes('FROM site_visit_details') || s.includes('FROM site_visits')) return [];
  // --- orders (activity + confirm/claim) ---
  if (s.includes('SELECT * FROM orders WHERE id = ?')) {
    const o = orderRows.find((x) => String(x.id) === String(p[0]));
    return o ? [{ ...o }] : [];
  }
  if (s.includes("UPDATE orders SET phone_confirmed = 1, phone_confirmed_at = NOW() WHERE id = ?")) {
    const o = orderRows.find((x) => String(x.id) === String(p[0]));
    if (o) { o.phone_confirmed = 1; o.phone_confirmed_at = now; }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  if (s.includes('UPDATE orders SET claimed_by = NULL, claimed_at = NULL WHERE id = ?')) {
    const o = orderRows.find((x) => String(x.id) === String(p[0]));
    if (o) { o.claimed_by = null; o.claimed_at = null; }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  if (s.includes('UPDATE orders SET claimed_by = ?, claimed_at = NOW() WHERE id = ?')) {
    const o = orderRows.find((x) => String(x.id) === String(p[1]));
    if (o) { o.claimed_by = p[0]; o.claimed_at = now; }
    return [{ affectedRows: o ? 1 : 0 }];
  }
  if (s.includes('INSERT INTO call_attempts')) {
    callAttempts.push({ order_id: p[0], admin_email: p[1], outcome: p[2], note: p[3], callback_at: p[4] });
    return [{ insertId: callAttempts.length }];
  }
  if (s.includes('INSERT INTO order_status_history')) return [{ insertId: 1 }];
  // --- activity page: a real queue row, so the page renders its forms
  // (and a CSRF token) instead of the empty state ---
  if (s.includes('SELECT COUNT(*) AS c FROM orders') && s.includes('phone_confirmed')) return [{ c: 1 }];
  if (s === 'SELECT COUNT(*) AS c FROM orders') return [{ c: orderRows.length }];
  if (s.includes('SELECT COUNT(*) AS c FROM order_status_history')) return [{ c: 0 }];
  if (s.includes('FROM orders o') && s.includes('LEFT JOIN (SELECT order_id, MAX(callback_at)')) {
    return [{ ...orderRows[0], next_callback: null }];
  }
  if (s.includes('FROM orders') && s.includes('phone_confirmed')) return [];
  // --- anything else: empty result (safe default) ---
  return [];
}

const stubDb = {
  query: async (sql, params) => [rowsFor(sql, params)],
  execute: async (sql, params) => [rowsFor(sql, params)],
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (typeof request === 'string' && /(^|\/)config\/db$/.test(request.replace(/\\/g, '/'))) {
    return stubDb;
  }
  return originalLoad.apply(this, arguments);
};

// The real server (listens on PORT as a side effect of being required).
require('../server.js');

const jar = {};
function storeCookies(res) {
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of setCookie) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
}
function cookieHeader() {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}
function clearJar() { for (const k of Object.keys(jar)) delete jar[k]; }
async function get(pathname) {
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    headers: cookieHeader() ? { Cookie: cookieHeader() } : {},
    redirect: 'manual',
  });
  storeCookies(res);
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function postForm(pathname, fields) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) v.forEach((x) => body.append(k, x));
    else if (v !== undefined) body.append(k, v);
  }
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
    },
    body: body.toString(),
    redirect: 'manual',
  });
  storeCookies(res);
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function loginAs(email) {
  clearJar();
  const login = await get('/admin/login');
  const csrf = (login.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  const res = await postForm('/admin/login', { email, password: ADMIN_PASSWORD, _csrf: csrf || '' });
  return res;
}
async function csrfFrom(pathname) {
  const page = await get(pathname);
  return { page, csrf: (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] };
}
async function waitForServer(tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { redirect: 'manual' });
      await res.text();
      return true;
    } catch (e) { await new Promise((r) => setTimeout(r, 200)); }
  }
  return false;
}
(async () => {
  console.log('HTTP (stubbed DB, real server)');
  if (!(await waitForServer())) {
    console.log('FAIL  server did not start');
    process.exit(1);
  }

  // ---------- (a) Owner edits Manager's permissions; takes effect on next login ----------
  const ownerLogin = await loginAs('admin@goince.com');
  check('(a) owner login redirects', ownerLogin.status === 302, 'got ' + ownerLogin.status);
  const mgrEditPage = await get('/admin/roles/edit/2');
  check('(a) owner can open the Manager editor', mgrEditPage.status === 200, 'got ' + mgrEditPage.status);
  check('(a) Manager editor is permissions-only (name disabled, checkboxes live, Save Permissions)',
    has(mgrEditPage.text, 'Edit Permissions: Manager')
    && has(mgrEditPage.text, 'name="name"') && has(mgrEditPage.text, 'disabled')
    && has(mgrEditPage.text, 'Save Permissions')
    && !has(mgrEditPage.text, 'System roles cannot be edited'),
    'heading/button mismatch');
  const mgrPermsBefore = parsePermissions(roleByName('Manager').permissions);
  check('(a) Manager starts WITHOUT analytics.view / settings.delivery',
    !mgrPermsBefore.includes('analytics.view') && !mgrPermsBefore.includes('settings.delivery'));
  const auditBefore = auditLog.length;
  const mgrEditPost = await postForm('/admin/roles/edit/2', {
    // A hand-posted rename must be ignored for a system role.
    name: 'Renamed Manager', description: 'Hacked description.',
    permissions: [...mgrPermsBefore, 'analytics.view', 'settings.delivery'],
    _csrf: (await csrfFrom('/admin/roles/edit/2')).csrf,
  });
  check('(a) saving Manager permissions redirects to /admin/roles with a message',
    mgrEditPost.status === 302 && String(mgrEditPost.headers.get('location') || '').includes('/admin/roles?msg='),
    'got ' + mgrEditPost.status + ' -> ' + mgrEditPost.headers.get('location'));
  const mgrAfter = roleByName('Manager');
  check('(a) Manager was NOT renamed by the post (name still Manager)',
    mgrAfter && mgrAfter.name === 'Manager', mgrAfter ? mgrAfter.name : 'role gone');
  check('(a) Manager description was NOT changed by the post',
    mgrAfter && mgrAfter.description === 'Products, orders, customers and inventory.');
  check('(a) Manager still a system role', mgrAfter && mgrAfter.is_system === 1);
  check('(a) Manager gained analytics.view + settings.delivery',
    parsePermissions(mgrAfter.permissions).includes('analytics.view')
    && parsePermissions(mgrAfter.permissions).includes('settings.delivery'));
  check('(a) the permission change was audit-logged',
    auditLog.length > auditBefore
    && auditLog.some((e) => e.action === 'role.permissions.update' && String(e.entityId) === '2'),
    JSON.stringify(auditLog.slice(auditBefore)));
  // The change takes effect on the NEXT permission check (next login).
  await loginAs('manager@goince.com');
  const mgrAnalytics = await get('/admin/analytics');
  check('(a) Manager can now open Analytics after the grant', mgrAnalytics.status === 200, 'got ' + mgrAnalytics.status);
  const mgrSettings = await get('/admin/settings');
  check('(a) Manager can now open Settings after the delivery-tab grant', mgrSettings.status === 200, 'got ' + mgrSettings.status);
  check('(a) Manager Settings shows ONLY the Delivery tab',
    has(mgrSettings.text, 'settings-tab-delivery') && has(mgrSettings.text, 'settings-panel-delivery')
    && !has(mgrSettings.text, 'settings-tab-shop') && !has(mgrSettings.text, 'settings-panel-shop')
    && !has(mgrSettings.text, 'settings-tab-system'));

  // ---------- (b) Owner role edit still refuses ----------
  await loginAs('admin@goince.com');
  const ownerEditPage = await get('/admin/roles/edit/1');
  check('(b) Owner editor is fully read-only',
    ownerEditPage.status === 200 && has(ownerEditPage.text, 'System roles cannot be edited')
    && has(ownerEditPage.text, 'disabled') && !has(ownerEditPage.text, 'Save Permissions')
    && !has(ownerEditPage.text, 'Save Role'), 'got ' + ownerEditPage.status);
  const ownerPermsBefore = roleByName('Owner').permissions;
  const ownerEditPost = await postForm('/admin/roles/edit/1', {
    name: 'Owner', permissions: ['orders.view'],
    _csrf: (await csrfFrom('/admin/roles/edit/1')).csrf,
  });
  check('(b) editing the Owner role via POST is blocked',
    ownerEditPost.status === 302 && String(ownerEditPost.headers.get('location') || '').includes('err='),
    'got ' + ownerEditPost.status + ' -> ' + ownerEditPost.headers.get('location'));
  check('(b) Owner permissions unchanged (still all 37)',
    roleByName('Owner').permissions === ownerPermsBefore
    && parsePermissions(roleByName('Owner').permissions).length === ALL_PERMISSIONS.length);

  // ---------- (c) a system role still cannot be deleted or renamed ----------
  const delManager = await postForm('/admin/roles/delete/2', { _csrf: (await csrfFrom('/admin/roles')).csrf });
  check('(c) deleting the Manager system role is blocked',
    delManager.status === 302 && String(delManager.headers.get('location') || '').includes('err='),
    'got ' + delManager.status + ' -> ' + delManager.headers.get('location'));
  check('(c) Manager still exists after the blocked delete', !!roleByName('Manager'));
  const delStaff = await postForm('/admin/roles/delete/3', { _csrf: (await csrfFrom('/admin/roles')).csrf });
  check('(c) deleting the Staff system role is blocked',
    delStaff.status === 302 && String(delStaff.headers.get('location') || '').includes('err='),
    'got ' + delStaff.status + ' -> ' + delStaff.headers.get('location'));
  check('(c) Staff still exists after the blocked delete', !!roleByName('Staff'));

  // ---------- (d) Duplicate: unsaved until he saves, then a new custom role ----------
  const rolesBeforeDup = rolesStore.length;
  const dupPage = await get('/admin/roles/duplicate/2');
  check('(d) Duplicate opens the add form (200)', dupPage.status === 200, 'got ' + dupPage.status);
  check('(d) Duplicate form posts to /admin/roles/add (unsaved)',
    has(dupPage.text, 'action="/admin/roles/add"'), 'form action mismatch');
  check('(d) Duplicate name is "Manager copy"',
    has(dupPage.text, 'value="Manager copy"'), 'name field mismatch');
  check('(d) Duplicate pre-ticks ALL of Manager\'s permissions',
    parsePermissions(roleByName('Manager').permissions)
      .every((id) => has(dupPage.text, `value="${id}" checked`)),
    'a Manager permission is not pre-ticked');
  check('(d) nothing was created by opening the Duplicate form',
    rolesStore.length === rolesBeforeDup);
  const dupSave = await postForm('/admin/roles/add', {
    name: 'Manager copy', description: 'Copy of Manager.',
    permissions: parsePermissions(roleByName('Manager').permissions),
    _csrf: (await csrfFrom('/admin/roles/duplicate/2')).csrf,
  });
  check('(d) saving the duplicate redirects to /admin/roles with a message',
    dupSave.status === 302 && String(dupSave.headers.get('location') || '').includes('/admin/roles?msg='),
    'got ' + dupSave.status + ' -> ' + dupSave.headers.get('location'));
  const copy = roleByName('Manager copy');
  check('(d) "Manager copy" was created as a CUSTOM role', !!copy && copy.is_system === 0, copy ? JSON.stringify(copy) : 'missing');
  check('(d) the copy holds all of Manager\'s permissions',
    copy && JSON.stringify(parsePermissions(copy.permissions).slice().sort())
    === JSON.stringify(parsePermissions(roleByName('Manager').permissions).slice().sort()));
  check('(d) the source Manager is untouched by the duplicate',
    roleByName('Manager').is_system === 1 && roleByName('Manager').name === 'Manager');
  // Duplicate of the Owner is allowed too (it is just a custom role
  // with all permissions ticked — the Owner itself stays locked).
  const dupOwnerPage = await get('/admin/roles/duplicate/1');
  check('(d) duplicating the Owner opens the form with all permissions ticked',
    dupOwnerPage.status === 200 && has(dupOwnerPage.text, 'value="Owner copy"')
    && ALL_PERMISSIONS.every((id) => has(dupOwnerPage.text, `value="${id}" checked`)),
    'got ' + dupOwnerPage.status);
  check('(d) duplicating the Owner created nothing', rolesStore.length === rolesBeforeDup + 1);
  // The roles list offers Duplicate on every role, system + custom.
  const rolesList = await get('/admin/roles');
  check('(d) roles list shows a Duplicate link for Owner, Manager and a custom role',
    has(rolesList.text, '/admin/roles/duplicate/1') && has(rolesList.text, '/admin/roles/duplicate/2')
    && has(rolesList.text, '/admin/roles/duplicate/' + copy.id));
  check('(d) roles list labels Manager "Edit permissions" and Owner "View"',
    has(rolesList.text, 'Edit permissions') && has(rolesList.text, '>View<'));

  // ---------- (e) analytics.export guards the CSV separately ----------
  await loginAs('analyst@goince.com');
  const anPage = await get('/admin/analytics');
  check('(e) analytics.view still opens the page (200)', anPage.status === 200, 'got ' + anPage.status);
  check('(e) without analytics.export the page shows no CSV download link',
    !has(anPage.text, '/admin/analytics/export'));
  const anExport = await get('/admin/analytics/export?days=30');
  check('(e) without analytics.export the export route refuses (403)', anExport.status === 403, 'got ' + anExport.status);
  await loginAs('exporter@goince.com');
  const exExport = await get('/admin/analytics/export?days=30');
  check('(e) with analytics.export the CSV downloads (200 + header)',
    exExport.status === 200 && has(exExport.text, 'Date,Visitors'),
    'got ' + exExport.status + ' :: ' + exExport.text.slice(0, 80));
  const exPage = await get('/admin/analytics');
  check('(e) with analytics.export the page shows the CSV download link',
    has(exPage.text, '/admin/analytics/export?days=30'));

  // ---------- (f) analytics.live_ip gates the IPs ----------
  await loginAs('analyst@goince.com');
  const noIpPage = await get('/admin/analytics');
  check('(f) without analytics.live_ip the page still opens (200)', noIpPage.status === 200, 'got ' + noIpPage.status);
  check('(f) without analytics.live_ip the live list shows NO IP address',
    !has(noIpPage.text, '203.0.113.9') && !has(noIpPage.text, '<th>IP address</th>'),
    'IP leaked into the page');
  check('(f) without analytics.live_ip the row still shows browser/page/location',
    has(noIpPage.text, 'Chrome') && has(noIpPage.text, '/product/3') && has(noIpPage.text, 'Dhaka, Bangladesh'));
  const noIpJson = await get('/admin/analytics/live');
  const noIpData = JSON.parse(noIpJson.text);
  check('(f) without analytics.live_ip the live JSON carries no ip field',
    noIpJson.status === 200 && Array.isArray(noIpData.visitors) && noIpData.visitors.length === 1
    && !('ip' in noIpData.visitors[0]) && noIpData.visitors[0].browser === 'Chrome',
    noIpJson.text.slice(0, 200));
  await loginAs('analystip@goince.com');
  const ipPage = await get('/admin/analytics');
  check('(f) with analytics.live_ip the page shows the IP',
    ipPage.status === 200 && has(ipPage.text, '203.0.113.9') && has(ipPage.text, '<th>IP address</th>'));
  const ipJson = await get('/admin/analytics/live');
  const ipData = JSON.parse(ipJson.text);
  check('(f) with analytics.live_ip the live JSON carries the ip field',
    ipData.visitors[0].ip === '203.0.113.9', ipJson.text.slice(0, 200));

  // ---------- (g) per-tab Settings: Delivery only ----------
  await loginAs('delivery@goince.com');
  const dPage = await get('/admin/settings');
  check('(g) Delivery-only admin can open Settings (200)', dPage.status === 200, 'got ' + dPage.status);
  check('(g) Delivery-only admin sees the Delivery tab and NOT the Shop tab',
    has(dPage.text, 'settings-tab-delivery') && has(dPage.text, 'settings-panel-delivery')
    && !has(dPage.text, 'settings-tab-shop') && !has(dPage.text, 'settings-panel-shop')
    && !has(dPage.text, 'settings-tab-payments') && !has(dPage.text, 'settings-tab-system'));
  check('(g) the sidebar still shows Settings for a per-tab admin',
    has(dPage.text, '/admin/settings'));
  // Saving the Delivery tab works, and only Delivery keys are written.
  const dSave = await postForm('/admin/settings', {
    settings_tab: 'delivery', shop_phone: '', // blank phone must NOT block a Delivery save
    delivery_charge_inside: '99', delivery_charge_outside: '150',
    shop_phone_smuggled: 'x',
    _csrf: (await csrfFrom('/admin/settings')).csrf,
  });
  check('(g) saving the Delivery tab succeeds (200, Delivery message)',
    dSave.status === 200 && has(dSave.text, 'Delivery settings saved.'), 'got ' + dSave.status);
  check('(g) the Delivery charge was actually saved',
    settingsStore.delivery_charge_inside === '99' && settingsStore.delivery_charge_outside === '150',
    JSON.stringify(settingsStore));
  check('(g) the re-render after a Delivery save still hides the Shop tab',
    !has(dSave.text, 'settings-tab-shop') && has(dSave.text, 'settings-tab-delivery'));
  // A smuggled Shop field on a Delivery save is dropped, never saved.
  const phoneBefore = settingsStore.shop_phone;
  const dSmuggle = await postForm('/admin/settings', {
    settings_tab: 'delivery', shop_phone: '01999999999', delivery_charge_inside: '99',
    _csrf: (await csrfFrom('/admin/settings')).csrf,
  });
  check('(g) a smuggled shop_phone on a Delivery save is dropped (not saved)',
    dSmuggle.status === 200 && settingsStore.shop_phone === phoneBefore,
    'shop_phone is now ' + settingsStore.shop_phone);
  // Saving a tab the admin lacks is refused server-side (403), even
  // when the tab is hand-posted.
  const dShopSave = await postForm('/admin/settings', {
    settings_tab: 'shop', shop_phone: '01814697896',
    _csrf: (await csrfFrom('/admin/settings')).csrf,
  });
  check('(g) saving the Shop tab without the permission is refused (403)',
    dShopSave.status === 403, 'got ' + dShopSave.status);
  const dShopTab = await get('/admin/settings?tab=shop');
  check('(g) ?tab=shop falls back to the first allowed tab (Delivery)',
    dShopTab.status === 200 && has(dShopTab.text, 'settings-tab-delivery')
    && !has(dShopTab.text, 'settings-tab-shop'));
  // No Settings permission at all: the door stays shut.
  await loginAs('analyst@goince.com');
  const noSettings = await get('/admin/settings');
  check('(g) a role with no Settings permission cannot open Settings (403)',
    noSettings.status === 403, 'got ' + noSettings.status);
  const noSettingsPost = await postForm('/admin/settings', {
    settings_tab: 'delivery', delivery_charge_inside: '1',
    _csrf: (await csrfFrom('/admin/login')).csrf,
  });
  check('(g) a role with no Settings permission cannot POST Settings (403)',
    noSettingsPost.status === 403, 'got ' + noSettingsPost.status);
  // Owner (legacy settings.manage) still saves every tab, phone rule
  // included: a blank phone on the Shop tab still saves nothing.
  await loginAs('admin@goince.com');
  const oShopBlank = await postForm('/admin/settings', {
    settings_tab: 'shop', shop_phone: '',
    _csrf: (await csrfFrom('/admin/settings')).csrf,
  });
  check('(g) owner: a blank phone on the Shop tab still saves nothing (visible error)',
    oShopBlank.status === 200 && has(oShopBlank.text, 'Shop Phone Number (Shop tab) is needed'),
    'got ' + oShopBlank.status);

  // ---------- (h) activity.confirm guards Confirm / Claim ----------
  await loginAs('queueviewer@goince.com');
  const qvConfirm = await postForm('/admin/activity/phone/confirm', {
    order_id: '1', _csrf: (await csrfFrom('/admin/activity')).csrf,
  });
  check('(h) without activity.confirm the queue Confirm refuses (403)',
    qvConfirm.status === 403, 'got ' + qvConfirm.status);
  check('(h) the order is still unconfirmed after the refused Confirm',
    orderRows[0].phone_confirmed === 0);
  const qvClaim = await postForm('/admin/activity/phone/claim', {
    order_id: '1', action: 'claim', _csrf: (await csrfFrom('/admin/activity')).csrf,
  });
  check('(h) without activity.confirm the queue Claim refuses (403)',
    qvClaim.status === 403, 'got ' + qvClaim.status);
  check('(h) the order is still unclaimed after the refused Claim',
    orderRows[0].claimed_by === null);
  const qvBulk = await postForm('/admin/activity/phone/bulk-confirm', {
    order_ids: ['1'], _csrf: (await csrfFrom('/admin/activity')).csrf,
  });
  check('(h) without activity.confirm bulk-confirm refuses (403)',
    qvBulk.status === 403, 'got ' + qvBulk.status);
  const qvLogConfirmed = await postForm('/admin/activity/phone/log-call', {
    order_id: '1', outcome: 'confirmed', note: 'picked up',
    _csrf: (await csrfFrom('/admin/activity')).csrf,
  });
  check('(h) without activity.confirm a log-call with outcome=confirmed is refused (redirect err)',
    qvLogConfirmed.status === 302 && String(qvLogConfirmed.headers.get('location') || '').includes('err=no-confirm-permission'),
    'got ' + qvLogConfirmed.status + ' -> ' + qvLogConfirmed.headers.get('location'));
  check('(h) the refused log-call left the order unconfirmed and logged nothing',
    orderRows[0].phone_confirmed === 0 && callAttempts.length === 0);
  const qvLogOther = await postForm('/admin/activity/phone/log-call', {
    order_id: '1', outcome: 'no_answer', note: 'no pick up',
    _csrf: (await csrfFrom('/admin/activity')).csrf,
  });
  check('(h) without activity.confirm a log-call with a non-confirm outcome still works',
    qvLogOther.status === 302 && String(qvLogOther.headers.get('location') || '').includes('msg=call-logged'),
    'got ' + qvLogOther.status + ' -> ' + qvLogOther.headers.get('location'));
  check('(h) the non-confirm call was logged', callAttempts.length === 1 && callAttempts[0].outcome === 'no_answer');
  // With activity.confirm, Confirm + Claim work.
  await loginAs('queueconfirmer@goince.com');
  const qcClaim = await postForm('/admin/activity/phone/claim', {
    order_id: '1', action: 'claim', _csrf: (await csrfFrom('/admin/activity')).csrf,
  });
  check('(h) with activity.confirm the queue Claim works',
    qcClaim.status === 302 && String(qcClaim.headers.get('location') || '').includes('msg=claim-set'),
    'got ' + qcClaim.status + ' -> ' + qcClaim.headers.get('location'));
  check('(h) the order is claimed by the confirmer',
    orderRows[0].claimed_by === 'queueconfirmer@goince.com', String(orderRows[0].claimed_by));
  const qcConfirm = await postForm('/admin/activity/phone/confirm', {
    order_id: '1', _csrf: (await csrfFrom('/admin/activity')).csrf,
  });
  check('(h) with activity.confirm the queue Confirm works',
    qcConfirm.status === 302 && String(qcConfirm.headers.get('location') || '').includes('msg=queue-confirmed'),
    'got ' + qcConfirm.status + ' -> ' + qcConfirm.headers.get('location'));
  check('(h) the order is phone-confirmed after the Confirm',
    orderRows[0].phone_confirmed === 1);

  // ---------- (10) security: staff.manage gating + filterGrantable ----------
  await loginAs('manager@goince.com');
  const mgrRoles = await get('/admin/roles');
  check('(10) Manager (no staff.manage) cannot open Roles at all (403)',
    mgrRoles.status === 403, 'got ' + mgrRoles.status);
  const mgrRolesPost = await postForm('/admin/roles/edit/3', {
    permissions: ['products.view'], _csrf: (await csrfFrom('/admin/login')).csrf,
  });
  check('(10) Manager cannot POST a role edit either (403)',
    mgrRolesPost.status === 403, 'got ' + mgrRolesPost.status);
  await loginAs('rolemgr@goince.com');
  const grantForm = await csrfFrom('/admin/roles/add');
  const grantRes = await postForm('/admin/roles/add', {
    name: 'Sneaky Settings', description: 'Tries to grab Delivery settings.',
    permissions: ['settings.delivery', 'analytics.export', 'activity.confirm', 'orders.view'],
    _csrf: grantForm.csrf,
  });
  check('(10) role-manager can create a role', grantRes.status === 302, 'got ' + grantRes.status);
  const sneaky = roleByName('Sneaky Settings');
  check('(10) settings.delivery was stripped (saver lacks it)',
    sneaky && !parsePermissions(sneaky.permissions).includes('settings.delivery'),
    sneaky ? sneaky.permissions : 'no role');
  check('(10) analytics.export was stripped (saver lacks it)',
    sneaky && !parsePermissions(sneaky.permissions).includes('analytics.export'),
    sneaky ? sneaky.permissions : 'no role');
  check('(10) activity.confirm was stripped (saver lacks it)',
    sneaky && !parsePermissions(sneaky.permissions).includes('activity.confirm'),
    sneaky ? sneaky.permissions : 'no role');
  check('(10) a permission the saver HAS was kept (orders.view)',
    sneaky && parsePermissions(sneaky.permissions).includes('orders.view'),
    sneaky ? sneaky.permissions : 'no role');
  if (sneaky) await postForm('/admin/roles/delete/' + sneaky.id, { _csrf: (await csrfFrom('/admin/roles')).csrf });
  // A non-Owner with staff.manage cannot use the Manager-permissions
  // edit to escalate the Manager beyond what they hold themselves:
  // permissions they lack are stripped server-side.
  const escForm = await csrfFrom('/admin/roles/edit/2');
  const escRes = await postForm('/admin/roles/edit/2', {
    permissions: ['settings.delivery', 'analytics.export', 'orders.view'],
    _csrf: escForm.csrf,
  });
  check('(10) role-manager CAN open the Manager permissions editor (has staff.manage)',
    escRes.status === 302, 'got ' + escRes.status);
  check('(10) settings.delivery was stripped from the Manager edit (saver lacks it)',
    !parsePermissions(roleByName('Manager').permissions).includes('settings.delivery'),
    roleByName('Manager').permissions);
  check('(10) analytics.export was stripped from the Manager edit (saver lacks it)',
    !parsePermissions(roleByName('Manager').permissions).includes('analytics.export'),
    roleByName('Manager').permissions);
  check('(10) the Manager kept only the permissions the saver holds',
    JSON.stringify(parsePermissions(roleByName('Manager').permissions)) === JSON.stringify(['orders.view']),
    roleByName('Manager').permissions);

  // ---------- (11) Direct EJS renders ----------
  console.log('EJS render');
  const renderFile = util.promisify(ejs.renderFile);
  const ejsLocals = {
    siteName: 'Goince', siteSettings: { logo_url: '/icons/icon-192.png' },
    csrfToken: 'test-csrf', assetUrl: (p) => p, adminPermissions: ALL_PERMISSIONS.slice(),
    adminEmail: 'admin@goince.com', adminRole: 'Owner',
    adminNotifications: { pendingOrders: 0, phoneQueue: 0, unreadMessages: 0, pendingReviews: 0, openOrders: 0, unreadChats: 0, pendingReturns: 0, total: 0 },
    adminCurrentPath: '/admin/roles', searchQuery: '',
  };
  const mgrFormHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'role-form.ejs'), {
    ...ejsLocals,
    role: { id: 2, name: 'Manager', description: 'Products, orders…', permissions: parsePermissions(roleByName('Manager').permissions) },
    readOnly: false, permissionsOnly: true, permissionGroups: PERMISSION_GROUPS, message: null, error: null,
  });
  check('(11) role-form (permissions-only) disables name/description but keeps checkboxes live',
    has(mgrFormHtml, 'Edit Permissions: Manager')
    && /name="name"[^>]*disabled/.test(mgrFormHtml)
    && /name="description"[^>]*disabled/.test(mgrFormHtml)
    && has(mgrFormHtml, 'value="orders.view"') && !/value="orders\.view"[^>]*disabled/.test(mgrFormHtml)
    && has(mgrFormHtml, 'Save Permissions'));
  check('(11) role-form (permissions-only) renders every registry permission incl. the new ones',
    ALL_PERMISSIONS.every((id) => has(mgrFormHtml, `value="${id}"`)));
  const dupFormHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'role-form.ejs'), {
    ...ejsLocals,
    role: { id: null, name: 'Staff copy', description: 'Orders + products, view only.', permissions: ['products.view', 'orders.view', 'activity.view'] },
    readOnly: false, permissionsOnly: false, isDuplicate: true, duplicateFrom: 'Staff',
    permissionGroups: PERMISSION_GROUPS, message: null, error: null,
  });
  check('(11) role-form (duplicate) posts to /admin/roles/add with "Staff copy" + pre-ticked perms',
    has(dupFormHtml, 'action="/admin/roles/add"') && has(dupFormHtml, 'value="Staff copy"')
    && has(dupFormHtml, 'value="orders.view" checked') && has(dupFormHtml, 'Duplicate Role: Staff')
    && !has(dupFormHtml, 'value="settings.manage" checked'));
  // Settings with one allowed tab renders only that panel.
  const settingsLocals = {
    shopPhone: '01814697896', deliveryChargeInside: 60, deliveryChargeOutside: 120,
    heroTitle: '', heroSubtitle: '', announcementText: '', shopAddress: '', facebookUrl: '',
    heroProductId: '', footerAbout: '', shopEmail: '', footerHours: '', youtubeUrl: '', instagramUrl: '',
    paymentMode: 'manual', gatewayProvider: 'none', gatewayEnabled: '0', gatewayStoreId: '',
    gatewayMode: 'sandbox', gatewayPasswordSet: false,
    courierProvider: 'none', courierEnabled: '0', courierMode: 'sandbox',
    courierSteadfastKeySet: false, courierPathaoSecretSet: false, courierPathaoPasswordSet: false,
    pathaoClientId: '', pathaoUsername: '', pathaoStoreId: '',
    whatsappPhoneNumberId: '', whatsappTokenSet: false, whatsappTemplateName: 'invoice_pdf',
    logoUrl: '/icons/icon-192.png', faviconUrl: '/icons/icon-192.png', ogImageUrl: '/icons/icon-512.png',
    retention: { loyalty_enabled: '1', loyalty_earn_per: '100', loyalty_redeem_points: '100', loyalty_redeem_taka: '10', loyalty_max_redeem_taka: '500', referral_enabled: '1', referral_reward_points: '200', winback_enabled: '1', winback_days: '60', winback_discount_percent: '10', order_status_email_enabled: '1', back_in_stock_enabled: '1', price_drop_enabled: '1', abandoned_cart_email_enabled: '1', abandoned_cart_cooldown_hours: '24', campaigns_enabled: '0', campaign_max_recipients: '200', push_enabled: '0', vapid_public_key: '', vapidPrivateKeySet: false },
    sms: { provider: 'none', enabled: '0', apiKeySet: false, senderId: '', endpoint: '', orderStatusEnabled: '0' },
    backupRetentionDays: '14',
    checkout: {}, productDelivery: {},
    products: [], message: null, error: null, pwMessage: null,
    activeTab: 'delivery', allowedTabs: ['delivery'],
  };
  const settingsHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'), {
    ...ejsLocals, ...settingsLocals,
  });
  check('(11) settings render with allowedTabs=[delivery] shows only the Delivery tab/panel',
    has(settingsHtml, 'settings-panel-delivery') && has(settingsHtml, 'settings-tab-delivery')
    && !has(settingsHtml, 'settings-panel-shop') && !has(settingsHtml, 'settings-tab-shop')
    && !has(settingsHtml, 'settings-panel-system'));
  // Analytics without live_ip hides the IP column; with it, shows it.
  const analyticsBase = {
    days: 30, from: '2026-11-06', to: '2026-12-05',
    funnel: { visitors: 100, viewers: 40, checkouts: 10, orders: 5, visitorRate: null, checkoutRate: null, orderRate: null },
    topSearches: [], topProducts: [], daily: [], countingFrom: '2026-11-25',
    periodCounts: { today: 5, yesterday: 3, week: 12, month: 40, year: 120, allTime: 120, ranges: { yesterday: { from: '2026-12-04', to: '2026-12-04' } } },
    liveCount: 1, dailyVisitors: [], newVsReturning: { newCount: 0, returningCount: 0, total: 0 },
    topPages: [], topDevices: [], topBrowsers: [], topReferrers: [], topCountries: [], topCities: [],
    liveVisitors: [{ ip: '203.0.113.9', page: '/product/3', device: 'Mobile', browser: 'Chrome', countryCode: 'BD', countryName: 'Bangladesh', city: 'Dhaka', lastSeenAt: new Date().toISOString(), lastSeen: 'just now' }],
  };
  const noIpHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'), {
    ...ejsLocals, ...analyticsBase, showLiveIp: false, canExport: false,
  });
  check('(11) analytics render without live_ip hides the IP + the CSV link',
    !has(noIpHtml, '203.0.113.9') && !has(noIpHtml, '<th>IP address</th>')
    && !has(noIpHtml, '/admin/analytics/export') && has(noIpHtml, '/product/3'));
  const withIpHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'analytics.ejs'), {
    ...ejsLocals, ...analyticsBase, showLiveIp: true, canExport: true,
  });
  check('(11) analytics render with live_ip + export shows the IP + the CSV link',
    has(withIpHtml, '203.0.113.9') && has(withIpHtml, 'IP address')
    && has(withIpHtml, '/admin/analytics/export?days=30'));
  // Activity without activity.confirm hides Confirm/Claim/bulk; with it, shows them.
  const activityLocals = {
    tab: 'phone', page: 1, totalPages: 1, totalCount: 1, perPage: 20, phoneTotal: 1, activityTotal: 0,
    phoneRows: [{
      id: 1, customer_name: 'Buyer One', phone: '01810000001', email: '', total_amount: 370,
      payment_method: 'Cash on Delivery', payment_status: 'Unpaid', status: 'Pending',
      created_at: now, placedAgo: '2 h ago', tries: 0, answered: 0, lastAttemptBy: null,
      lastOutcomeLabel: null, lastOutcome: null, lastAgo: null, lastNote: null,
      nextCallbackAt: null, claimedBy: null, claimedByName: '', claimedByYou: false,
      isRepeat: false, isUnpaid: true, waiting: null, waitingLong: false,
      items: [], triedBy: [], waLink: null,
    }],
    activityRows: [], q: '', sort: 'newest',
    callStats: { confirmedToday: 0, confirmed30: 0, waiting30: 1, confirmationRate: null },
    queueMsg: null, queueErr: null, smsNotConfigured: true,
  };
  const noConfirmHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), {
    ...ejsLocals, ...activityLocals, adminPermissions: ['orders.view', 'activity.view', 'orders.manage'],
  });
  check('(11) activity render without activity.confirm hides Confirm/Claim/bulk-confirm',
    !has(noConfirmHtml, '/admin/activity/phone/confirm')
    && !has(noConfirmHtml, '/admin/activity/phone/claim')
    && !has(noConfirmHtml, '/admin/activity/phone/bulk-confirm')
    && !has(noConfirmHtml, '✓ Confirmed'));
  check('(11) activity render without activity.confirm still shows the Call button + log-call form',
    has(noConfirmHtml, 'tel:01810000001') && has(noConfirmHtml, '/admin/activity/phone/log-call'));
  const withConfirmHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'activity.ejs'), {
    ...ejsLocals, ...activityLocals, adminPermissions: ['orders.view', 'activity.view', 'activity.confirm', 'orders.manage'],
  });
  check('(11) activity render with activity.confirm shows Confirm/Claim/bulk-confirm',
    has(withConfirmHtml, '/admin/activity/phone/confirm')
    && has(withConfirmHtml, '/admin/activity/phone/claim')
    && has(withConfirmHtml, '/admin/activity/phone/bulk-confirm')
    && has(withConfirmHtml, '✓ Confirmed'));

  // ---------- (12) Source checks ----------
  console.log('Source checks');
  const adminJs = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
  const permsJs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'permissions.js'), 'utf8');
  check('(12) no role named Jahid is created anywhere (no quoted Jahid role name in code)',
    !/'Jahid'/.test(adminJs) && !/"Jahid"/.test(adminJs)
    && !/'Jahid'/.test(permsJs) && !/"Jahid"/.test(permsJs));
  check('(12) the only INSERT INTO roles is the add route (duplicate creates nothing)',
    (adminJs.match(/INSERT INTO roles/g) || []).length === 1);
  const usedPerms = [...new Set([...adminJs.matchAll(/requirePermission\('([^']+)'\)/g)].map((m) => m[1]))];
  check('(12) every requirePermission id is a real registry id',
    usedPerms.every((id) => ALL_PERMISSIONS.includes(id)), 'bad: ' + usedPerms.filter((id) => !ALL_PERMISSIONS.includes(id)).join(','));
  check('(12) the new permissions are actually used as route guards',
    adminJs.includes("requirePermission('analytics.export')")
    && adminJs.includes("requirePermission('activity.confirm')")
    && adminJs.includes('canSaveSettingsTab'));
  check('(12) the Owner role stays fully locked in code (read-only + no delete)',
    adminJs.includes("role.name === 'Owner'") && adminJs.includes('The Owner role cannot be edited.'));
  check('(12) the role editor still loops PERMISSION_GROUPS (new entries appear automatically)',
    fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'role-form.ejs'), 'utf8').includes('permissionGroups')
    && !ALL_PERMISSIONS.some((id) => fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'role-form.ejs'), 'utf8').includes(id)));
  const headerSrc = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'admin-header.ejs'), 'utf8');
  check('(12) the sidebar Settings link shows for any Settings permission (perms array)',
    headerSrc.includes("perms: ['settings.manage', 'settings.shop'"));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
