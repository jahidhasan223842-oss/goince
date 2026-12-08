// Staff permission refresh (fix/staff-permission-refresh) — unit + stubbed-DB test.
//
// THE BUG (reported by donal): he gives a staff member admin access and
// the person GETS it — but when he later gives that SAME person
// ADDITIONAL access, the person does NOT get the new access.
//
// ROOT CAUSE: permissions were resolved ONCE at login and cached in the
// session (completeAdminLogin -> resolveAdminPermissions -> session).
// Every guard, the nav and the Settings tabs read only the session copy,
// and nothing ever re-read the DB. The first grant worked because the
// staff member logged in fresh after being created; later grants
// silently did not apply until a re-login.
//
// THE FIX: lib/roles.js refreshAdminSession() re-reads the admin's role
// + permissions from the DB on every admin request (server.js global
// view-variables middleware), so grants, role changes and deletions take
// effect on the very next click — no re-login. A deleted admin is logged
// out on their next request; a DB error leaves the session untouched
// (fail to last-known-good). Plus lib/roles.js effectiveRolePermissions():
// the Owner system role's STORED permissions JSON was seeded when the
// registry had 27 entries and was never updated when PR #148 added 10
// more, so duplicating the Owner (or the roles list/edit display) used
// to silently drop the 10 newer permissions. The Owner now always uses
// the live registry (37 entries) in those three display places.
//
// No live MySQL needed: config/db is stubbed in the require cache with
// in-memory roles/admins/settings stores, the real server.js + routers
// + EJS render over real HTTP on a throwaway port.
// Checks:
//   Unit: refreshAdminSession skips (not an admin session / no email),
//     logs out when the admin row is gone, refreshes role+permissions
//     from the DB, never throws on DB error; effectiveRolePermissions
//     returns all 37 for the Owner row and the stored set otherwise.
//   HTTP (1): Owner grants the Staff role analytics.view; the logged-in
//     staff member's NEXT GET /admin/analytics (same session, NO
//     re-login) returns 200.
//   HTTP (2): Owner changes the staff member's role (Staff -> Delivery
//     Admin); the staff member's next GET /admin/settings returns 200
//     and shows ONLY the Delivery tab, still without re-login.
//   HTTP (3): Owner deletes the staff account; the staff member's next
//     GET /admin/dashboard redirects to /admin/login.
//   HTTP (4): Duplicate Owner with a STALE stored Owner row (only the
//     27 pre-PR-#148 entries): GET /admin/roles/duplicate/1 pre-ticks
//     ALL 37 permissions (on base this fails — the production defect).
//   HTTP (5): the roles list shows the Owner with all 37 permissions
//     even when its stored row has only 27 (list shows "All
//     permissions"; the Owner view page pre-ticks all 37).
//
// Run:  node scripts/test-staff-permission-refresh.js
// Exit code 0 = all checks passed.
'use strict';

const Module = require('module');
const bcrypt = require('bcryptjs');

const PORT = process.env.TEST_PORT || '3466';
process.env.PORT = PORT;
process.env.SESSION_SECRET = 'test-secret-for-staff-permission-refresh';

const { ALL_PERMISSIONS, SYSTEM_ROLE_PERMISSIONS, parsePermissions } = require('../lib/permissions');
// On the base SHA these two exports do not exist yet — the safe wrappers
// below turn that into individual FAILs instead of a crash, so the base
// spot-check shows exactly which behaviour checks fail without the fix.
const rolesLib = require('../lib/roles');
const refreshAdminSession = rolesLib.refreshAdminSession;
const effectiveRolePermissions = rolesLib.effectiveRolePermissions;
async function callRefresh(db, req) {
  if (typeof refreshAdminSession !== 'function') return 'MISSING';
  return refreshAdminSession(db, req);
}
function callEffective(row) {
  if (typeof effectiveRolePermissions !== 'function') return 'MISSING';
  return effectiveRolePermissions(row);
}

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(html, needle) { return html.includes(needle); }

// The 10 registry entries PR #148 added — the production Owner row was
// seeded BEFORE them, so it still stores only the other 27.
const PR148_ENTRIES = [
  'settings.shop', 'settings.payments', 'settings.checkout', 'settings.customers',
  'settings.delivery', 'settings.messages', 'settings.system',
  'analytics.export', 'analytics.live_ip', 'activity.confirm',
];
const STALE_OWNER_PERMS = ALL_PERMISSIONS.filter((p) => !PR148_ENTRIES.includes(p));

// ---------- unit: refreshAdminSession + effectiveRolePermissions ----------
console.log('Unit (refreshAdminSession + effectiveRolePermissions)');
check('stale Owner row really holds only 27 of 37 permissions',
  STALE_OWNER_PERMS.length === 27 && ALL_PERMISSIONS.length === 37,
  `${STALE_OWNER_PERMS.length} stale / ${ALL_PERMISSIONS.length} live`);

const unitRoles = [
  { id: 1, name: 'Owner', description: 'Everything.', permissions: JSON.stringify(STALE_OWNER_PERMS), is_system: 1 },
  { id: 3, name: 'Staff', description: 'Orders + products, view only.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.staff), is_system: 1 },
];
const unitAdmins = [
  { id: 1, email: 'admin@goince.com', role: 'owner', role_id: 1 },
  { id: 3, email: 'staff@goince.com', role: 'staff', role_id: 3 },
];
const unitDb = {
  query: async (sql, params) => {
    const s = String(sql).replace(/\s+/g, ' ');
    if (s.includes('FROM admins WHERE email = ?')) {
      const a = unitAdmins.find((x) => x.email === params[0]);
      return [a ? [{ ...a }] : []];
    }
    if (s.includes('SELECT * FROM roles WHERE id = ?')) {
      const r = unitRoles.find((x) => String(x.id) === String(params[0]));
      return [r ? [{ ...r }] : []];
    }
    if (s.includes('SELECT * FROM roles WHERE name = ? AND is_system = 1')) {
      const r = unitRoles.find((x) => x.name === params[0] && x.is_system === 1);
      return [r ? [{ ...r }] : []];
    }
    return [[]];
  },
};
const throwingDb = { query: async () => { throw new Error('boom'); } };

(async () => {
  check('refresh skips when there is no session',
    (await callRefresh(unitDb, {})) === 'skipped');
  check('refresh skips when the session is not an admin session',
    (await callRefresh(unitDb, { session: { isAdmin: false, adminId: 3, adminEmail: 'staff@goince.com' } })) === 'skipped');
  check('refresh skips when the admin session has no email',
    (await callRefresh(unitDb, { session: { isAdmin: true, adminId: 3, adminEmail: null } })) === 'skipped');

  const goneReq = { session: { isAdmin: true, adminId: 99, adminEmail: 'gone@goince.com', adminRole: 'Staff', adminRoleId: 3, adminPermissions: ['orders.view'] } };
  check('refresh logs out when the admin row is gone',
    (await callRefresh(unitDb, goneReq)) === 'logged-out');
  check('logged-out session has every admin field cleared',
    goneReq.session.isAdmin === false && goneReq.session.adminId === null
    && goneReq.session.adminEmail === null && goneReq.session.adminRole === null
    && goneReq.session.adminRoleId === null && goneReq.session.adminPermissions === null);

  // The DB now grants the Staff role one more permission; the session
  // still holds the old set until the refresh runs.
  unitRoles.find((r) => r.id === 3).permissions = JSON.stringify([...SYSTEM_ROLE_PERMISSIONS.staff, 'analytics.view']);
  const staffReq = { session: { isAdmin: true, adminId: 3, adminEmail: 'staff@goince.com', adminRole: 'Staff', adminRoleId: 3, adminPermissions: SYSTEM_ROLE_PERMISSIONS.staff.slice() } };
  check('refresh re-reads role + permissions from the DB',
    (await callRefresh(unitDb, staffReq)) === 'refreshed');
  check('refreshed session carries the newly granted permission',
    staffReq.session.adminPermissions.includes('analytics.view')
    && staffReq.session.adminRole === 'Staff' && staffReq.session.adminRoleId === 3,
    JSON.stringify(staffReq.session.adminPermissions));

  const errReq = { session: { isAdmin: true, adminId: 3, adminEmail: 'staff@goince.com', adminRole: 'Staff', adminRoleId: 3, adminPermissions: ['orders.view'] } };
  let threw = false;
  let errResult = null;
  if (typeof refreshAdminSession !== 'function') { errResult = 'MISSING'; }
  else { try { errResult = await refreshAdminSession(throwingDb, errReq); } catch (e) { threw = true; } }
  check('refresh never throws on a DB error (returns skipped)',
    !threw && errResult === 'skipped', threw ? 'threw' : String(errResult));
  check('refresh on DB error leaves the session untouched (last-known-good)',
    errReq.session.isAdmin === true && errReq.session.adminEmail === 'staff@goince.com'
    && JSON.stringify(errReq.session.adminPermissions) === JSON.stringify(['orders.view']));

  const effOwner = callEffective(unitRoles[0]);
  check('effectiveRolePermissions returns all 37 for the Owner row',
    Array.isArray(effOwner) && JSON.stringify(effOwner.slice().sort())
    === JSON.stringify(ALL_PERMISSIONS.slice().sort()),
    Array.isArray(effOwner) ? '' : 'effectiveRolePermissions not exported');
  const effStaff = callEffective(unitRoles[1]);
  check('effectiveRolePermissions returns the stored set for other roles',
    Array.isArray(effStaff) && JSON.stringify(effStaff.slice().sort())
    === JSON.stringify(['activity.view', 'analytics.view', 'orders.view', 'products.view']),
    Array.isArray(effStaff) ? '' : 'effectiveRolePermissions not exported');
  const effNull = callEffective(null);
  check('effectiveRolePermissions returns [] for a missing row',
    Array.isArray(effNull) && JSON.stringify(effNull) === JSON.stringify([]),
    Array.isArray(effNull) ? '' : 'effectiveRolePermissions not exported');

  // ---------- fixture stores (HTTP) ----------
  const ADMIN_PASSWORD = 'admin123';
  const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 8);
  const now = new Date();

  // NOTE: the Owner row is deliberately STALE (27 entries, as in
  // production) — the live registry has 37. The Owner himself is fine
  // at login (resolveAdminPermissions returns live ALL_PERMISSIONS),
  // but the Duplicate / list / edit display must not trust the stored
  // JSON or the copy silently lacks the 10 newer permissions.
  const rolesStore = [
    { id: 1, name: 'Owner', description: 'Everything — the shop owner.', permissions: JSON.stringify(STALE_OWNER_PERMS), is_system: 1, created_at: now },
    { id: 2, name: 'Manager', description: 'Products, orders, customers and inventory.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.manager), is_system: 1, created_at: now },
    { id: 3, name: 'Staff', description: 'Orders + products, view only.', permissions: JSON.stringify(SYSTEM_ROLE_PERMISSIONS.staff), is_system: 1, created_at: now },
    { id: 5, name: 'Delivery Admin', description: 'Delivery settings only.', permissions: JSON.stringify(['settings.delivery']), is_system: 0, created_at: now },
  ];
  const adminsStore = [
    { id: 1, email: 'admin@goince.com', password: adminHash, role: 'owner', role_id: 1, created_at: now },
    { id: 3, email: 'staff@goince.com', password: adminHash, role: 'staff', role_id: 3, created_at: now },
  ];
  const settingsStore = { shop_phone: '01814697896', delivery_charge_inside: '60', delivery_charge_outside: '120' };
  const auditLog = [];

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
    // --- admin login (the refresh uses this EXACT lookup too) ---
    if (s.includes('FROM admins WHERE email = ?')) {
      const a = adminsStore.find((x) => x.email === p[0]);
      return a ? [{ ...a }] : [];
    }
    // --- role resolution (login + per-request refresh) ---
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
    if (s.includes('DELETE FROM admins WHERE id = ?')) {
      const i = adminsStore.findIndex((x) => String(x.id) === String(p[0]));
      if (i >= 0) adminsStore.splice(i, 1);
      return [{ affectedRows: i >= 0 ? 1 : 0 }];
    }
    // --- roles list / load / save ---
    if (s.includes('SELECT r.*, COUNT(a.id) AS member_count FROM roles r LEFT JOIN admins a')) {
      return rolesStore.map((r) => ({ ...r, member_count: adminsStore.filter((a) => a.role_id === r.id).length }));
    }
    if (s.includes('UPDATE roles SET permissions = ? WHERE id = ?')) {
      const r = rolesStore.find((x) => String(x.id) === String(p[1]));
      if (r) r.permissions = p[0];
      return [{ affectedRows: r ? 1 : 0 }];
    }
    // --- audit log ---
    if (s.includes('INSERT INTO admin_audit_log')) {
      auditLog.push({ adminId: p[0], adminEmail: p[1], action: p[2], entityType: p[3], entityId: p[4], details: p[5] });
      return [{ insertId: auditLog.length }];
    }
    // --- settings page ---
    if (s.includes('SELECT id, name FROM products ORDER BY created_at DESC')) return [];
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

  // Two separate cookie jars: the Owner and the staff member keep their
  // own sessions, exactly like two different browsers.
  class Jar {
    constructor() { this.jar = {}; }
    storeCookies(res) {
      const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of setCookie) {
        const [pair] = c.split(';');
        const idx = pair.indexOf('=');
        if (idx > 0) this.jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
    }
    cookieHeader() {
      return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    clear() { for (const k of Object.keys(this.jar)) delete this.jar[k]; }
    async get(pathname) {
      const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
        headers: this.cookieHeader() ? { Cookie: this.cookieHeader() } : {},
        redirect: 'manual',
      });
      this.storeCookies(res);
      return { status: res.status, headers: res.headers, text: await res.text() };
    }
    async postForm(pathname, fields) {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) {
        if (Array.isArray(v)) v.forEach((x) => body.append(k, x));
        else if (v !== undefined) body.append(k, v);
      }
      const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(this.cookieHeader() ? { Cookie: this.cookieHeader() } : {}),
        },
        body: body.toString(),
        redirect: 'manual',
      });
      this.storeCookies(res);
      return { status: res.status, headers: res.headers, text: await res.text() };
    }
    async loginAs(email) {
      this.clear();
      const login = await this.get('/admin/login');
      const csrf = (login.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
      return this.postForm('/admin/login', { email, password: ADMIN_PASSWORD, _csrf: csrf || '' });
    }
    async csrfFrom(pathname) {
      const page = await this.get(pathname);
      return (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    }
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

  console.log('HTTP (stubbed DB, real server)');
  if (!(await waitForServer())) {
    console.log('FAIL  server did not start');
    process.exit(1);
  }

  const owner = new Jar();
  const staff = new Jar();

  // ---------- (1) a later grant reaches a logged-in staff member ----------
  const staffLogin = await staff.loginAs('staff@goince.com');
  check('(1) staff login redirects', staffLogin.status === 302, 'got ' + staffLogin.status);
  const analyticsBefore = await staff.get('/admin/analytics');
  check('(1) staff CANNOT open Analytics before the grant (403)',
    analyticsBefore.status === 403, 'got ' + analyticsBefore.status);
  const ownerLogin = await owner.loginAs('admin@goince.com');
  check('(1) owner login redirects', ownerLogin.status === 302, 'got ' + ownerLogin.status);
  const staffPermsBefore = parsePermissions(roleByName('Staff').permissions);
  check('(1) Staff role starts WITHOUT analytics.view',
    !staffPermsBefore.includes('analytics.view'));
  const grantPost = await owner.postForm('/admin/roles/edit/3', {
    permissions: [...staffPermsBefore, 'analytics.view'],
    _csrf: await owner.csrfFrom('/admin/roles/edit/3'),
  });
  check('(1) granting analytics.view to Staff redirects with a message',
    grantPost.status === 302 && String(grantPost.headers.get('location') || '').includes('/admin/roles?msg='),
    'got ' + grantPost.status + ' -> ' + grantPost.headers.get('location'));
  check('(1) Staff role now holds analytics.view in the DB',
    parsePermissions(roleByName('Staff').permissions).includes('analytics.view'));
  // Same session, NO re-login: the very next click must see the grant.
  const analyticsAfter = await staff.get('/admin/analytics');
  check('(1) staff CAN open Analytics on the next click WITHOUT re-login (200)',
    analyticsAfter.status === 200, 'got ' + analyticsAfter.status);

  // ---------- (2) a role change reaches a logged-in staff member ----------
  const rolePost = await owner.postForm('/admin/staff/3/role', {
    role: 'role:5', // Delivery Admin — settings.delivery only
    _csrf: await owner.csrfFrom('/admin/staff'),
  });
  check('(2) changing the staff role redirects with a message',
    rolePost.status === 302 && String(rolePost.headers.get('location') || '').includes('/admin/staff?msg='),
    'got ' + rolePost.status + ' -> ' + rolePost.headers.get('location'));
  check('(2) staff row now points at the Delivery Admin role',
    adminsStore.find((a) => a.id === 3).role_id === 5);
  const settingsAfter = await staff.get('/admin/settings');
  check('(2) staff CAN open Settings on the next click WITHOUT re-login (200)',
    settingsAfter.status === 200, 'got ' + settingsAfter.status);
  check('(2) staff Settings shows ONLY the Delivery tab',
    has(settingsAfter.text, 'settings-tab-delivery') && has(settingsAfter.text, 'settings-panel-delivery')
    && !has(settingsAfter.text, 'settings-tab-shop') && !has(settingsAfter.text, 'settings-panel-shop')
    && !has(settingsAfter.text, 'settings-tab-system'));

  // ---------- (3) a deleted staff member loses access on the next click ----------
  const deletePost = await owner.postForm('/admin/staff/3/delete', {
    _csrf: await owner.csrfFrom('/admin/staff'),
  });
  check('(3) deleting the staff account redirects with a message',
    deletePost.status === 302 && String(deletePost.headers.get('location') || '').includes('/admin/staff?msg='),
    'got ' + deletePost.status + ' -> ' + deletePost.headers.get('location'));
  check('(3) staff row is gone from the DB', !adminsStore.find((a) => a.id === 3));
  const dashAfterDelete = await staff.get('/admin/dashboard');
  check('(3) deleted staff is sent to /admin/login on the next click',
    dashAfterDelete.status === 302 && String(dashAfterDelete.headers.get('location') || '').includes('/admin/login'),
    'got ' + dashAfterDelete.status + ' -> ' + dashAfterDelete.headers.get('location'));
  const analyticsAfterDelete = await staff.get('/admin/analytics');
  check('(3) deleted staff cannot open Analytics either (login redirect)',
    analyticsAfterDelete.status === 302 && String(analyticsAfterDelete.headers.get('location') || '').includes('/admin/login'),
    'got ' + analyticsAfterDelete.status + ' -> ' + analyticsAfterDelete.headers.get('location'));

  // ---------- (4) Duplicate Owner with a STALE stored row ----------
  check('(4) stored Owner row still holds only 27 permissions (production shape)',
    parsePermissions(roleByName('Owner').permissions).length === 27);
  const rolesBeforeDup = rolesStore.length;
  const dupOwnerPage = await owner.get('/admin/roles/duplicate/1');
  check('(4) duplicating the Owner opens the form (200)',
    dupOwnerPage.status === 200, 'got ' + dupOwnerPage.status);
  check('(4) Duplicate Owner pre-ticks ALL 37 permissions (incl. the 10 PR #148 entries)',
    ALL_PERMISSIONS.every((id) => has(dupOwnerPage.text, `value="${id}" checked`)),
    'a permission is not pre-ticked — the stale stored row leaked through');
  check('(4) duplicating the Owner created nothing', rolesStore.length === rolesBeforeDup);

  // ---------- (5) roles list shows the Owner with all 37 permissions ----------
  const rolesList = await owner.get('/admin/roles');
  check('(5) roles list renders (200)', rolesList.status === 200, 'got ' + rolesList.status);
  check('(5) roles list shows the Owner as "All permissions"',
    has(rolesList.text, 'All permissions') && has(rolesList.text, 'Owner'));
  // The list view hardcodes "All permissions" for the Owner, so the
  // countable evidence is the Owner view page (same effective list):
  const ownerViewPage = await owner.get('/admin/roles/edit/1');
  check('(5) Owner view page pre-ticks ALL 37 permissions despite the stale stored row',
    ownerViewPage.status === 200
    && ALL_PERMISSIONS.every((id) => has(ownerViewPage.text, `value="${id}" checked`)),
    'got ' + ownerViewPage.status);

  console.log(`\n${passes.length} checks: ${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failures:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  process.exit(0);
})().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
