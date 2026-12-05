// Admin two-factor authentication (feat/admin-two-factor-auth) —
// TOTP + backup codes + lockout + recovery + login gating.
//
//   1. TOTP: RFC 6238 Appendix B test vectors (8-digit and 6-digit),
//      base32 round-trip, ±1 step tolerance, wrong / expired /
//      malformed codes rejected.
//   2. Setup: secret → QR/manual key → confirm code → 2FA ON, with
//      10 backup codes shown once; disable needs password + code.
//   3. Backup codes: 10 generated, hashed in storage (no plain code
//      anywhere), each works once then is consumed, regenerate kills
//      the old ones.
//   4. Login flow (lib-level, with a fake DB): 2FA off = no code
//      needed; 2FA on = password alone does NOT log in (the route
//      parks the login in twoFactorPendingLogin and never sets
//      isAdmin), correct code logs in, wrong code does not, backup
//      code logs in once.
//   5. Lockout: 5 wrong codes = 10-minute lockout; a valid code is
//      rejected while locked.
//   6. Recovery: the phpMyAdmin flag (two_factor_enabled = 0 +
//      secret NULL) switches 2FA off for that account only; the boot
//      block auto-creates all 5 columns; the profile help text prints
//      the recovery SQL filled in with the SIGNED-IN admin's email
//      (recoverySqlFor), never a hardcoded address; the page says
//      honestly that 2FA itself has no email reset while password
//      reset follows the same emailConfigured story as the Forgot
//      Password card.
//   7. Customer login untouched: routes/auth.js has no 2FA code.
//
// No live MySQL needed: pure lib functions + a fake in-memory DB +
// direct EJS renders + route/source checks.
//
// Run:  node scripts/test-admin-two-factor.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const renderFile = util.promisify(ejs.renderFile);
const read = (p) => fs.readFileSync(p, 'utf8');
const twofa = require('../lib/admin-two-factor');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
const authJs = read(path.join(__dirname, '..', 'routes', 'auth.js'));
const serverJs = read(path.join(__dirname, '..', 'server.js'));
const loginEjs = read(path.join(__dirname, '..', 'views', 'admin', 'login.ejs'));
const profileEjs = read(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'));
const headerEjs = read(path.join(__dirname, '..', 'views', 'partials', 'admin-header.ejs'));
const libSrc = read(path.join(__dirname, '..', 'lib', 'admin-two-factor.js'));
const count = (text, needle) => text.split(needle).length - 1;

// RFC 6238 Appendix B secret: ASCII "12345678901234567890".
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

// ---------- Fake DB ----------
// One admin row + the exact UPDATE shapes lib/admin-two-factor.js
// issues. Anything else throws, so a helper that issues an unexpected
// query fails loudly instead of silently passing.
class FakeDb {
  constructor(row) { this.row = row; this.queries = []; }
  async query(sql, params) {
    this.queries.push(sql);
    const p = params || [];
    const r = this.row;
    if (sql.startsWith('UPDATE admins SET two_factor_secret')) {
      [r.two_factor_secret, r.two_factor_enabled, r.two_factor_backup_codes,
        r.two_factor_failed_attempts, r.two_factor_locked_until] = [p[0], p[1], p[2], p[3], p[4]];
    } else if (sql.startsWith('UPDATE admins SET two_factor_backup_codes')) {
      r.two_factor_backup_codes = p[0];
      if (sql.includes('two_factor_failed_attempts = 0')) { r.two_factor_failed_attempts = 0; r.two_factor_locked_until = null; }
    } else if (sql.startsWith('UPDATE admins SET two_factor_failed_attempts = ?')) {
      r.two_factor_failed_attempts = p[0];
      r.two_factor_locked_until = p[1];
    } else if (sql.startsWith('UPDATE admins SET two_factor_failed_attempts = 0')) {
      r.two_factor_failed_attempts = 0;
      r.two_factor_locked_until = null;
    } else {
      throw new Error('FakeDb: unexpected query: ' + sql);
    }
    return [[]];
  }
}
async function makeAdminRow(overrides) {
  const row = {
    id: 1,
    email: 'admin@goince.com',
    password: await bcrypt.hash('correct-password', 10),
    two_factor_secret: null,
    two_factor_enabled: 0,
    two_factor_backup_codes: null,
    two_factor_failed_attempts: 0,
    two_factor_locked_until: null,
    ...(overrides || {}),
  };
  return row;
}
// Enable 2FA on a fake row via the real confirm helper, at a fixed time.
async function enableRow(db, row, now) {
  const secret = twofa.generateSecret();
  const code = twofa.totp(secret, { time: now });
  const result = await twofa.confirmTwoFactorSetup(db, row.id, secret, code, now);
  if (!result.ok) throw new Error('enableRow failed: ' + result.error);
  row.two_factor_secret = secret;
  return result.backupCodes;
}

(async () => {
  const NOW = Date.now();
  const AT = (ms) => new Date(ms);

  // ================= 1 — TOTP vs RFC 6238 =================
  const vectors = [
    [59, '94287082', '287082'],
    [1111111109, '07081804', '081804'],
    [1111111111, '14050471', '050471'],
    [1234567890, '89005924', '005924'],
    [2000000000, '69279037', '279037'],
    [20000000000, '65353130', '353130'],
  ];
  for (const [time, want8, want6] of vectors) {
    check(`RFC 6238 vector t=${time} → ${want8} (8-digit)`,
      twofa.hotpCode(RFC_SECRET, Math.floor(time / 30), 8) === want8,
      'got ' + twofa.hotpCode(RFC_SECRET, Math.floor(time / 30), 8));
    check(`RFC 6238 vector t=${time} → ${want6} (6-digit)`,
      twofa.totp(RFC_SECRET, { time: time * 1000 }) === want6,
      'got ' + twofa.totp(RFC_SECRET, { time: time * 1000 }));
    check(`RFC 6238 vector t=${time} verifies`,
      twofa.verifyTotp(RFC_SECRET, want6, { time: time * 1000 }));
  }
  check('base32 round-trip: generated secret decodes to 20 bytes',
    twofa.base32Decode(twofa.generateSecret()).length === 20);
  check('base32 decode accepts lower-case + padding',
    twofa.base32Decode('jbswy3dpehpk3pxp').equals(twofa.base32Decode('JBSWY3DPEHPK3PXP===')));
  check('base32 decode rejects bad characters',
    (() => { try { twofa.base32Decode('JBSW!3DP'); return false; } catch (e) { return true; } })());
  check('±1 step tolerance: previous step code verifies now',
    twofa.verifyTotp(RFC_SECRET, twofa.totp(RFC_SECRET, { time: 59 * 1000 }), { time: 89 * 1000 }));
  check('±1 step tolerance: next step code verifies now',
    twofa.verifyTotp(RFC_SECRET, twofa.totp(RFC_SECRET, { time: 119 * 1000 }), { time: 89 * 1000 }));
  check('code from 2 steps away is rejected',
    !twofa.verifyTotp(RFC_SECRET, twofa.totp(RFC_SECRET, { time: 59 * 1000 }), { time: 1000 * 1000 }));
  check('wrong code is rejected', !twofa.verifyTotp(RFC_SECRET, '000000', { time: 59 * 1000 }));
  check('short / non-digit / empty codes are rejected',
    !twofa.verifyTotp(RFC_SECRET, '12345', { time: 59 * 1000 })
    && !twofa.verifyTotp(RFC_SECRET, 'abcdef', { time: 59 * 1000 })
    && !twofa.verifyTotp(RFC_SECRET, '', { time: 59 * 1000 }));
  check('code with a space ("123 456") is accepted',
    twofa.verifyTotp(RFC_SECRET, twofa.totp(RFC_SECRET, { time: 59 * 1000 }).replace(/(\d{3})(\d{3})/, '$1 $2'), { time: 59 * 1000 }));
  check('garbage secret never verifies (no throw)',
    !twofa.verifyTotp('!!!not-base32!!!', '123456', { time: 59 * 1000 }));

  // otpauth URL + QR code.
  const otpUrl = twofa.buildOtpAuthUrl('JBSWY3DPEHPK3PXP', 'admin@goince.com');
  check('otpauth URL is a standard totp URL for Goince',
    otpUrl === 'otpauth://totp/Goince:admin%40goince.com?secret=JBSWY3DPEHPK3PXP&issuer=Goince&algorithm=SHA1&digits=6&period=30',
    'got ' + otpUrl);
  const qr = await twofa.qrDataUrl(otpUrl);
  check('QR code renders as a PNG data URL',
    typeof qr === 'string' && qr.startsWith('data:image/png;base64,') && qr.length > 1000,
    'got ' + String(qr).slice(0, 40));

  // ================= 2 — Setup: enable + disable =================
  const row = await makeAdminRow();
  const db = new FakeDb(row);
  check('2FA is OFF for a fresh admin row', !twofa.isTwoFactorEnabled(row));
  const pendingSecret = twofa.generateSecret();
  const confirmWrong = await twofa.confirmTwoFactorSetup(db, row.id, pendingSecret, '000000', AT(NOW));
  check('setup confirm with a wrong code does NOT turn 2FA on',
    !confirmWrong.ok && confirmWrong.error === 'code' && !twofa.isTwoFactorEnabled(row));
  check('failed setup confirm writes nothing to the DB', db.queries.length === 0, `wrote ${db.queries.length} queries`);
  const confirmNoSecret = await twofa.confirmTwoFactorSetup(db, row.id, null, '123456', AT(NOW));
  check('setup confirm with no pending secret fails cleanly',
    !confirmNoSecret.ok && confirmNoSecret.error === 'secret');
  const goodCode = twofa.totp(pendingSecret, { time: NOW });
  const confirmed = await twofa.confirmTwoFactorSetup(db, row.id, pendingSecret, goodCode, AT(NOW));
  check('setup confirm with the correct app code turns 2FA ON',
    confirmed.ok && twofa.isTwoFactorEnabled(row) && row.two_factor_secret === pendingSecret);
  check('setup returns exactly 10 backup codes',
    confirmed.ok && confirmed.backupCodes.length === 10 && new Set(confirmed.backupCodes).size === 10,
    'got ' + (confirmed.backupCodes || []).length);
  check('backup codes look like 1234-5678',
    confirmed.backupCodes.every((c) => /^\d{4}-\d{4}$/.test(c)));
  check('stored backup codes are hashes, not plain codes',
    !String(row.two_factor_backup_codes).includes(confirmed.backupCodes[0])
    && !String(row.two_factor_backup_codes).includes(confirmed.backupCodes[0].replace('-', ''))
    && twofa.parseBackupCodeHashes(row.two_factor_backup_codes).length === 10,
    'plain code found in stored value');

  // Disable flow.
  const disWrongPw = await twofa.disableTwoFactor(db, row, 'wrong-password', goodCode, AT(NOW));
  check('disable with the wrong password fails and 2FA stays ON',
    !disWrongPw.ok && disWrongPw.error === 'password' && twofa.isTwoFactorEnabled(row));
  const disWrongCode = await twofa.disableTwoFactor(db, row, 'correct-password', '000000', AT(NOW));
  check('disable with the wrong code fails and 2FA stays ON',
    !disWrongCode.ok && disWrongCode.error === 'code' && twofa.isTwoFactorEnabled(row));
  const disOk = await twofa.disableTwoFactor(db, row, 'correct-password', twofa.totp(pendingSecret, { time: NOW }), AT(NOW));
  check('disable with password + valid app code turns 2FA OFF and clears the secret',
    disOk.ok && !twofa.isTwoFactorEnabled(row) && row.two_factor_secret === null
    && row.two_factor_backup_codes === null && row.two_factor_enabled === 0);
  const disBackup = await (async () => {
    const codes = await enableRow(db, row, NOW);
    return twofa.disableTwoFactor(db, row, 'correct-password', codes[0], AT(NOW));
  })();
  check('disable with password + a backup code also works',
    disBackup.ok && !twofa.isTwoFactorEnabled(row));

  // ================= 3 — Backup codes =================
  const row3 = await makeAdminRow();
  const db3 = new FakeDb(row3);
  const codes3 = await enableRow(db3, row3, NOW);
  check('generated backup codes are 10 unique codes',
    codes3.length === 10 && new Set(codes3).size === 10);
  check('backup code verifies dashed, digits-only and spaced',
    (await twofa.findBackupCode(twofa.parseBackupCodeHashes(row3.two_factor_backup_codes), codes3[2])) >= 0
    && (await twofa.findBackupCode(twofa.parseBackupCodeHashes(row3.two_factor_backup_codes), codes3[2].replace('-', ''))) >= 0
    && (await twofa.findBackupCode(twofa.parseBackupCodeHashes(row3.two_factor_backup_codes), codes3[2].replace('-', ' '))) >= 0);
  check('a made-up backup code does not match',
    (await twofa.findBackupCode(twofa.parseBackupCodeHashes(row3.two_factor_backup_codes), '0000-0000')) < 0);
  check('corrupt stored hashes parse to an empty list, never throw',
    twofa.parseBackupCodeHashes('not-json{{{').length === 0
    && twofa.parseBackupCodeHashes(null).length === 0);
  const loginBackup = await twofa.verifyLoginCode(db3, row3, codes3[4], AT(NOW));
  check('a backup code logs in (usedBackup)',
    loginBackup.ok && loginBackup.usedBackup === true);
  check('the used backup code is consumed (9 left)',
    twofa.backupCodeCount(row3) === 9);
  const loginBackupAgain = await twofa.verifyLoginCode(db3, row3, codes3[4], AT(NOW));
  check('the same backup code does NOT work a second time',
    !loginBackupAgain.ok && loginBackupAgain.error === 'code');
  const regenWrongPw = await twofa.regenerateBackupCodes(db3, row3, 'wrong-password', twofa.totp(row3.two_factor_secret, { time: NOW }), AT(NOW));
  check('regenerate with the wrong password fails and old codes survive',
    !regenWrongPw.ok && regenWrongPw.error === 'password' && twofa.backupCodeCount(row3) === 9);
  const regenWrongCode = await twofa.regenerateBackupCodes(db3, row3, 'correct-password', '000000', AT(NOW));
  check('regenerate with a wrong app code fails',
    !regenWrongCode.ok && regenWrongCode.error === 'code');
  const regenBackupOnly = await twofa.regenerateBackupCodes(db3, row3, 'correct-password', codes3[0], AT(NOW));
  check('regenerate with a backup code (not an app code) fails',
    !regenBackupOnly.ok && regenBackupOnly.error === 'code');
  const regen = await twofa.regenerateBackupCodes(db3, row3, 'correct-password', twofa.totp(row3.two_factor_secret, { time: NOW }), AT(NOW));
  check('regenerate with password + app code returns 10 fresh codes',
    regen.ok && regen.backupCodes.length === 10);
  check('regenerate kills the old codes (none of them verifies any more)',
    (await twofa.findBackupCode(twofa.parseBackupCodeHashes(row3.two_factor_backup_codes), codes3[0])) < 0
    && (await twofa.findBackupCode(twofa.parseBackupCodeHashes(row3.two_factor_backup_codes), codes3[1])) < 0);
  check('regenerated codes are the ones stored (new code verifies)',
    (await twofa.findBackupCode(twofa.parseBackupCodeHashes(row3.two_factor_backup_codes), regen.backupCodes[0])) >= 0);

  // ================= 4 — Login flow states =================
  const row4 = await makeAdminRow();
  const db4 = new FakeDb(row4);
  check('2FA OFF: isTwoFactorEnabled is false, so no code step exists',
    !twofa.isTwoFactorEnabled(row4));
  const codes4 = await enableRow(db4, row4, NOW);
  const loginTotp = await twofa.verifyLoginCode(db4, row4, twofa.totp(row4.two_factor_secret, { time: NOW }), AT(NOW));
  check('2FA ON: correct app code logs in', loginTotp.ok && loginTotp.usedBackup === false);
  const loginWrong = await twofa.verifyLoginCode(db4, row4, '000000', AT(NOW));
  check('2FA ON: wrong code does NOT log in', !loginWrong.ok && loginWrong.error === 'code');
  const loginBackup4 = await twofa.verifyLoginCode(db4, row4, codes4[7], AT(NOW));
  check('2FA ON: backup code logs in (once)', loginBackup4.ok && loginBackup4.usedBackup === true);
  check('successful code login resets the failure counter',
    row4.two_factor_failed_attempts === 0 && row4.two_factor_locked_until === null);

  // Route-level gating (source checks — the session must never become
  // admin before the code verifies).
  check('POST /admin/login parks a 2FA login in twoFactorPendingLogin',
    adminJs.includes('twoFactorPendingLogin') && adminJs.includes("req.session.twoFactorPendingLogin = {"));
  check('the pending 2FA login never sets isAdmin (only completeAdminLogin does)',
    count(adminJs, 'req.session.isAdmin = true') === 1
    && adminJs.includes('completeAdminLogin'),
    `isAdmin = true appears ${count(adminJs, 'req.session.isAdmin = true')} times`);
  check('POST /admin/login/two-factor exists and verifies via verifyLoginCode',
    adminJs.includes("router.post('/login/two-factor'") && adminJs.includes('verifyLoginCode'));
  check('the code step clears the pending login on success',
    adminJs.includes('delete req.session.twoFactorPendingLogin'));
  check('a backup-code login sets the one-time banner flag',
    adminJs.includes('twoFactorBackupNotice = true'));
  check('GET /admin/login re-shows the code step when a login is pending',
    adminJs.includes("pending.adminId") && adminJs.includes('twoFactor: true'));
  check('logout clears the pending 2FA login',
    adminJs.includes('twoFactorPendingLogin = null'));
  check('2FA switched off mid-login lets the admin straight in (recovery path)',
    adminJs.includes('2FA was switched off meanwhile'));

  // ================= 5 — Lockout =================
  const row5 = await makeAdminRow();
  const db5 = new FakeDb(row5);
  await enableRow(db5, row5, NOW);
  check('lockout constants: 2FA code lockout is 5 wrong codes / 10 minutes (separate from the admin password lockout: 3 attempts / 5 minutes)',
    twofa.TWO_FACTOR_MAX_ATTEMPTS === 5 && twofa.TWO_FACTOR_LOCKOUT_MS === 10 * 60 * 1000);
  let last = null;
  for (let i = 1; i <= 5; i += 1) {
    last = await twofa.verifyLoginCode(db5, row5, '000000', AT(NOW));
  }
  check('5th wrong code locks the account',
    !last.ok && last.locked === true && row5.two_factor_failed_attempts === 5
    && row5.two_factor_locked_until !== null,
    JSON.stringify(last));
  const lockState = twofa.twoFactorLockState(row5, AT(NOW));
  check('lock state reports locked with minutes left',
    lockState.locked && lockState.minutesLeft === 10, JSON.stringify(lockState));
  const lockedValid = await twofa.verifyLoginCode(db5, row5, twofa.totp(row5.two_factor_secret, { time: NOW }), AT(NOW));
  check('a VALID app code is rejected while locked',
    !lockedValid.ok && lockedValid.error === 'locked');
  const lockedBackup = await twofa.verifyLoginCode(db5, row5, '1234-5678', AT(NOW));
  check('a backup code is also rejected while locked',
    !lockedBackup.ok && lockedBackup.error === 'locked');
  check('the lock expires after 10 minutes (lock state clears)',
    !twofa.twoFactorLockState(row5, AT(NOW + 11 * 60 * 1000)).locked);
  check('nextTwoFactorFailedState matches the admin-ops lockout shape',
    (() => {
      const s = twofa.nextTwoFactorFailedState({ two_factor_failed_attempts: 4 }, AT(NOW));
      return s.attempts === 5 && s.lockedUntil instanceof Date
        && s.lockedUntil.getTime() === NOW + 10 * 60 * 1000;
    })());
  check('disable is also blocked while locked',
    (await twofa.disableTwoFactor(db5, row5, 'correct-password', twofa.totp(row5.two_factor_secret, { time: NOW }), AT(NOW))).error === 'locked');

  // ================= 6 — Recovery flag =================
  const row6 = await makeAdminRow();
  const db6 = new FakeDb(row6);
  await enableRow(db6, row6, NOW);
  check('recovery precondition: 2FA is ON for this account', twofa.isTwoFactorEnabled(row6));
  // The exact phpMyAdmin step: flip the flag + clear the secret.
  row6.two_factor_enabled = 0;
  row6.two_factor_secret = null;
  row6.two_factor_backup_codes = null;
  row6.two_factor_failed_attempts = 0;
  row6.two_factor_locked_until = null;
  check('recovery flag switches 2FA OFF for that account', !twofa.isTwoFactorEnabled(row6));
  const other = await makeAdminRow({ id: 2, email: 'staff@goince.com' });
  const dbOther = new FakeDb(other);
  await enableRow(dbOther, other, NOW);
  check('recovery on one account does not touch another account',
    twofa.isTwoFactorEnabled(other) && !twofa.isTwoFactorEnabled(row6));
  check('flag set without a secret is treated as OFF (half-written row cannot lock anyone out)',
    !twofa.isTwoFactorEnabled({ two_factor_enabled: 1, two_factor_secret: null }));
  check('RECOVERY_SQL names the admins table + the exact columns',
    twofa.RECOVERY_SQL.includes('UPDATE admins')
    && twofa.RECOVERY_SQL.includes('two_factor_enabled = 0')
    && twofa.RECOVERY_SQL.includes('two_factor_secret = NULL')
    && twofa.RECOVERY_SQL.includes("WHERE email = 'admin@goince.com'"));
  check('recoverySqlFor builds the same statement for any admin email',
    twofa.recoverySqlFor('staff@goince.com')
      === "UPDATE admins SET two_factor_enabled = 0, two_factor_secret = NULL, two_factor_backup_codes = NULL, two_factor_failed_attempts = 0, two_factor_locked_until = NULL WHERE email = 'staff@goince.com';"
    && twofa.recoverySqlFor('admin@goince.com') === twofa.RECOVERY_SQL);
  check('recoverySqlFor doubles single quotes in the email (SQL escaping)',
    twofa.recoverySqlFor("o'brien@goince.com").includes("WHERE email = 'o''brien@goince.com';"));
  check('server.js boot block auto-creates all 5 two-factor columns',
    ['two_factor_secret', 'two_factor_enabled', 'two_factor_backup_codes',
     'two_factor_failed_attempts', 'two_factor_locked_until']
      .every((c) => serverJs.includes(c) && serverJs.includes(`ADD COLUMN ${c}`)),
    'a column is missing from the boot block');
  // The rendered recovery block must carry the CURRENT admin's email
  // and no hardcoded address — render as a different admin to prove it.
  const htmlStaff = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'), {
    siteName: 'Goince', siteSettings: {}, theme: 'light', csrfToken: 'test-csrf',
    adminEmail: 'staff@goince.com', adminRole: 'Owner', adminPermissions: null,
    adminNotifications: { pendingOrders: 0, phoneQueue: 0, unreadMessages: 0, pendingReviews: 0, openOrders: 0, total: 0 },
    adminCurrentPath: '/admin/profile', searchQuery: '',
    adminName: 'staff', adminRoleLabel: 'Owner', memberSince: '19 Sep 2026',
    pwOk: false, pwMessage: null, emailConfigured: false,
    profileOk: false, profileMessage: null,
    twoFactorEnabled: false, twoFactorBackupCount: 0, twoFactorSetup: null, twoFactorNewBackupCodes: null,
  });
  const recoveryStart = htmlStaff.indexOf('Locked out? How to get back in');
  const recoveryBlock = recoveryStart > -1 ? htmlStaff.slice(recoveryStart, htmlStaff.indexOf('</details>', recoveryStart)) : '';
  check('profile recovery SQL contains the current admin email',
    recoveryBlock.includes("WHERE email = 'staff@goince.com';"),
    'recovery block did not use the signed-in admin email');
  check('profile recovery SQL has no hardcoded admin@goince.com',
    !recoveryBlock.includes('admin@goince.com'),
    'hardcoded admin@goince.com still in the recovery block');
  check('profile recovery SQL matches the lib helper output for the same email',
    recoveryBlock.replace(/\s+/g, ' ').includes(twofa.recoverySqlFor('staff@goince.com').replace(/\s+/g, ' ')));
  check('profile help text says backup codes are a recovery way',
    profileEjs.includes('Backup codes') && profileEjs.includes('Use a backup code instead'));
  check('profile no longer claims email reset "does NOT exist" anywhere',
    !profileEjs.includes('Email reset is NOT available')
    && !profileEjs.includes('no Gmail App Password'));
  check('profile 2FA note is honest: no email reset for 2FA itself, password reset is separate',
    profileEjs.includes('no email reset for 2FA itself')
    && profileEjs.includes('Password reset is separate'));

  // ================= 7 — Customer login untouched =================
  check('customer auth routes contain no 2FA code at all',
    !authJs.includes('twoFactor') && !authJs.includes('two_factor') && !authJs.includes('two-factor'));
  check('customer login lockout lives in lib/customer-lockout.js (progressive ladder), not in admin-ops.js',
    read(path.join(__dirname, '..', 'lib', 'customer-lockout.js')).includes('nextFailedLoginState') &&
    !read(path.join(__dirname, '..', 'lib', 'admin-ops.js')).includes('function nextFailedLoginState'));

  // ================= 8 — Routes: profile setup endpoints =================
  for (const route of [
    "router.post('/profile/two-factor/start'",
    "router.post('/profile/two-factor/confirm'",
    "router.post('/profile/two-factor/disable'",
    "router.post('/profile/two-factor/backup-codes/regenerate'",
    "router.post('/profile/two-factor/cancel'",
  ]) {
    check(`profile 2FA endpoint exists: ${route}`, adminJs.includes(route));
  }
  check('all profile 2FA endpoints require a signed-in admin',
    count(adminJs, "two-factor/start', requireAdmin") === 1
    && count(adminJs, "two-factor/confirm', requireAdmin") === 1
    && count(adminJs, "two-factor/disable', requireAdmin") === 1
    && count(adminJs, "backup-codes/regenerate', requireAdmin") === 1
    && count(adminJs, "two-factor/cancel', requireAdmin") === 1);
  check('2FA setup secret is kept in the session, never written before confirm',
    adminJs.includes('req.session.twoFactorSetup = { secret')
    && adminJs.includes('confirmTwoFactorSetup'));
  check('backup codes are flashed once via the session, never stored plain',
    adminJs.includes('twoFactorNewBackupCodes') && !adminJs.includes('backupCodes.join'));
  check('2FA changes are audit-logged (enable / disable / regenerate / backup login)',
    adminJs.includes("audit(req, 'two_factor_enabled'") && adminJs.includes("audit(req, 'two_factor_disabled'")
    && adminJs.includes("audit(req, 'two_factor_backup_codes_regenerated'")
    && adminJs.includes("audit(req, 'two_factor_login'"));
  check('no 2FA code logs a secret or a code',
    !/console\.(log|error)\([^)]*(secret|backupCodes|req\.body\.code)/.test(adminJs)
    && !/console\.(log|error)\([^)]*(secret|backupCode)/.test(libSrc));
  check('every 2FA form action carries ?_csrf=',
    profileEjs.includes('/admin/profile/two-factor/start')
    && profileEjs.includes("?_csrf=' + csrfToken")
    && loginEjs.includes("/admin/login/two-factor"));
  check('lib documents the plain-secret storage risk honestly',
    libSrc.includes('encryption-at-rest') && libSrc.includes('never logged'));

  // ================= 9 — EJS renders =================
  const baseLocals = {
    siteName: 'Goince', siteSettings: {}, theme: 'light', csrfToken: 'test-csrf',
    adminEmail: 'admin@goince.com', adminRole: 'Owner', adminPermissions: null,
    adminNotifications: { pendingOrders: 0, phoneQueue: 0, unreadMessages: 0, pendingReviews: 0, openOrders: 0, total: 0 },
    adminCurrentPath: '/admin/profile', searchQuery: '',
    adminName: 'admin', adminRoleLabel: 'Owner', memberSince: '19 Sep 2026',
    pwOk: false, pwMessage: null, emailConfigured: false,
    profileOk: false, profileMessage: null,
    twoFactorEnabled: false, twoFactorBackupCount: 0, twoFactorSetup: null, twoFactorNewBackupCodes: null,
  };
  const htmlOff = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'), baseLocals);
  check('profile renders the 2FA card when 2FA is OFF, with an Enable button',
    htmlOff.includes('Two-Factor Authentication') && htmlOff.includes('Enable Two-Factor Authentication')
    && htmlOff.includes('/admin/profile/two-factor/start'));
  check('profile OFF render shows the recovery help (SQL + backup codes + honest 2FA note)',
    htmlOff.includes('Locked out? How to get back in') && htmlOff.includes('UPDATE admins')
    && htmlOff.includes('no email reset for 2FA itself')
    && !htmlOff.includes('Email reset is NOT available'));
  check('profile OFF render does NOT show the QR code or disable form',
    !htmlOff.includes('two-factor-qr') && !htmlOff.includes('/admin/profile/two-factor/disable'));
  const htmlSetup = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'), {
    ...baseLocals,
    twoFactorSetup: { secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Goince:admin%40goince.com?secret=JBSWY3DPEHPK3PXP&issuer=Goince&algorithm=SHA1&digits=6&period=30', qrDataUrl: 'data:image/png;base64,FAKEQR' },
  });
  check('profile SETUP render shows the QR code, the manual key and the confirm form',
    htmlSetup.includes('data:image/png;base64,FAKEQR') && htmlSetup.includes('JBSWY3DPEHPK3PXP')
    && htmlSetup.includes('/admin/profile/two-factor/confirm')
    && htmlSetup.includes('Confirm &amp; Turn On 2FA'));
  check('profile SETUP render offers Cancel setup',
    htmlSetup.includes('/admin/profile/two-factor/cancel'));
  const htmlOn = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'), {
    ...baseLocals,
    twoFactorEnabled: true, twoFactorBackupCount: 7,
    twoFactorNewBackupCodes: ['1111-2222', '3333-4444'],
    profileOk: true, profileMessage: 'Two-factor authentication is now ON for your account.',
  });
  check('profile ON render shows the ON state + remaining backup-code count',
    htmlOn.includes('2FA is ON') && htmlOn.includes('7 backup code(s)')
    && htmlOn.includes('/admin/profile/two-factor/disable')
    && htmlOn.includes('/admin/profile/two-factor/backup-codes/regenerate'));
  check('profile ON render shows the one-time backup codes with copy + download + codes-only print',
    htmlOn.includes('1111-2222') && htmlOn.includes('3333-4444')
    && htmlOn.includes('Copy all codes')
    && htmlOn.includes('download="goince-backup-codes.txt"')
    && htmlOn.includes('data:text/plain')
    && htmlOn.includes('two-factor-print-codes-block')
    && htmlOn.includes('Print codes'));
  check('profile ON render never prints the whole page (no bare window.print button)',
    !profileEjs.includes('onclick="window.print()"')
    && !htmlOn.includes('onclick="window.print()"'));
  check('profile ON render warns the codes are shown only once',
    htmlOn.includes('shown only once'));

  const loginHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'login.ejs'),
    { siteName: 'Goince', error: null, siteSettings: {}, csrfToken: 'test-csrf' });
  check('login renders the normal password form when 2FA is not pending',
    loginHtml.includes('action="/admin/login"') && loginHtml.includes('name="password"')
    && !loginHtml.includes('/admin/login/two-factor'));
  const login2faHtml = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'login.ejs'),
    { siteName: 'Goince', error: null, siteSettings: {}, csrfToken: 'test-csrf', twoFactor: true, twoFactorEmail: 'admin@goince.com' });
  check('login 2FA step shows the code form (no password field)',
    login2faHtml.includes('action="/admin/login/two-factor') && login2faHtml.includes('name="code"')
    && !login2faHtml.includes('name="password"'));
  check('login 2FA step shows the backup-code link + field and the account email',
    login2faHtml.includes('Use a backup code instead') && login2faHtml.includes('name="backup_code"')
    && login2faHtml.includes('admin@goince.com'));
  check('login 2FA step keeps the login page intact (logo, heading) — and has NO forgot-password link (fix/admin-login-2fa-professional: the password was already accepted)',
    !login2faHtml.includes('Forgot Password?') && login2faHtml.includes('Goince Admin'));
  // ================= 10 — Modern profile + 2FA rebuild (fix/admin-profile-modern-2fa) =================
  const css = read(path.join(__dirname, '..', 'public', 'css', 'style.css'));
  check('profile OFF render shows the hero 2FA pill OFF',
    htmlOff.includes('admin-profile-2fa-pill--off') && htmlOff.includes('2FA Off'));
  check('profile ON render shows the hero 2FA pill ON',
    htmlOn.includes('admin-profile-2fa-pill--on') && htmlOn.includes('2FA On'));
  check('stepped setup: OFF state is Step 1 (get an authenticator app)',
    htmlOff.includes('Step 1') && htmlOff.includes('Get an authenticator app'));
  check('stepped setup: SETUP state shows Step 2 (QR) and Step 3 (confirm code)',
    htmlSetup.includes('Step 2') && htmlSetup.includes('Scan the QR code')
    && htmlSetup.includes('Step 3') && htmlSetup.includes('Enter the code from the app'));
  check('stepped setup: the setup secret has a one-tap copy button',
    htmlSetup.includes('id="two-factor-copy-secret"') && htmlSetup.includes('Copy setup key')
    && htmlSetup.includes('id="two-factor-secret"'));
  check('codes-only print: print stylesheet scopes printing to the codes block',
    css.includes('@media print') && css.includes('.two-factor-print-codes')
    && css.includes('.admin-wrapper:has(.two-factor-print-codes)')
    && /\.two-factor-print-codes\s*\{\s*display:\s*none;/.test(css));
  check('backup-codes download link is present (data URI + .txt filename)',
    profileEjs.includes('download="goince-backup-codes.txt"')
    && profileEjs.includes('data:text/plain'));
  const renderOnWithCount = async (n) => renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'), {
    ...baseLocals, twoFactorEnabled: true, twoFactorBackupCount: n, twoFactorNewBackupCodes: null,
  });
  check('low-code warning shows at 2 codes left',
    (await renderOnWithCount(2)).includes('Only 2 backup code(s) left'));
  check('low-code warning shows at 1 code left',
    (await renderOnWithCount(1)).includes('Only 1 backup code(s) left'));
  check('zero-code warning is strong at 0 codes left',
    (await renderOnWithCount(0)).includes('no backup codes left'));
  check('no low-code warning at 7 codes left',
    !(await renderOnWithCount(7)).includes('backup code(s) left — get new backup codes'));
  check('turn-off 2FA has NO native confirm() popup',
    !profileEjs.includes('confirm('));
  check('turn-off 2FA uses a styled in-page confirmation (required checkbox)',
    profileEjs.includes('name="confirm_disable"') && profileEjs.includes('required')
    && profileEjs.includes('two-factor-disable-confirm'));
  check('danger actions carry the danger class (Remove photo + Turn Off 2FA)',
    profileEjs.includes('class="btn-danger">Remove photo')
    && profileEjs.includes('class="btn-danger">Turn Off 2FA'));
  check('the danger button class reuses the existing --danger palette',
    /\.btn-danger\s*\{[^}]*background:\s*var\(--danger-solid\)/.test(css));
  // One honest password-reset story in both emailConfigured states:
  // the same sentence must appear in BOTH the 2FA recovery help and
  // the Forgot Password card (twice), and the other state's sentence
  // must appear nowhere.
  const notConfiguredLine = 'Email is not set up on the server yet, so the reset link will be shown on screen after you submit the form instead of being emailed.';
  const configuredLine = 'A reset link will be emailed to the address you enter on the next page.';
  check('email not configured: the same reset line appears in the 2FA note AND the Forgot card',
    count(htmlOff, notConfiguredLine) === 2 && !htmlOff.includes(configuredLine),
    `not-configured line appears ${count(htmlOff, notConfiguredLine)} times`);
  const htmlConfigured2fa = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'),
    { ...baseLocals, emailConfigured: true, twoFactorEnabled: true, twoFactorBackupCount: 7 });
  check('email configured: the same reset line appears in the 2FA note AND the Forgot card',
    count(htmlConfigured2fa, configuredLine) === 2 && !htmlConfigured2fa.includes(notConfiguredLine),
    `configured line appears ${count(htmlConfigured2fa, configuredLine)} times`);
  check('emoji section headings are gone from the profile page',
    !/[\u{1F4F7}\u{1F464}\u{2709}\u{1F511}\u{1F510}\u{26A0}\u{2705}]/u.test(profileEjs),
    'an emoji heading or status icon is still in profile.ejs');
  check('all profile anchor ids are preserved',
    ['id="profile-overview"', 'id="profile-photo"', 'id="profile-details"',
     'id="change-email"', 'id="change-password"', 'id="two-factor"', 'id="forgot-password"']
      .every((id) => profileEjs.includes(id)));
  check('section nav links to every anchor',
    ['href="#profile-overview"', 'href="#profile-photo"', 'href="#profile-details"',
     'href="#change-email"', 'href="#change-password"', 'href="#two-factor"', 'href="#forgot-password"']
      .every((href) => profileEjs.includes(href)));
  check('no inline style="..." attributes remain in the profile template',
    !profileEjs.includes('style="'));
  check('all 2FA form actions and field names are unchanged',
    ['action="/admin/profile/two-factor/start', 'action="/admin/profile/two-factor/confirm',
     'action="/admin/profile/two-factor/cancel', 'action="/admin/profile/two-factor/disable',
     'action="/admin/profile/two-factor/backup-codes/regenerate',
     'name="current_password"', 'name="code"', 'name="display_name"', 'name="phone"',
     'name="new_email"', 'name="confirm_new_email"', 'name="new_password"',
     'name="confirm_password"', 'name="return_to" value="/admin/profile"']
      .every((s) => profileEjs.includes(s)));
  check('login 2FA step has the polished code input + the lockout rule stated',
    login2faHtml.includes('admin-login-2fa-code')
    && login2faHtml.includes('After 5 wrong codes, sign-in is locked for 10 minutes.'));
  check('login 2FA step adds NO ticking countdown (static message only, per PR #140)',
    !loginEjs.includes('countdown') || !loginEjs.includes('two-factor-countdown'));
  check('login 2FA step keeps the same form action and field names',
    loginEjs.includes('action="/admin/login/two-factor') && loginEjs.includes('name="code"')
    && loginEjs.includes('name="backup_code"'));

  const headerBanner = await renderFile(path.join(__dirname, '..', 'views', 'partials', 'admin-header.ejs'), {
    ...baseLocals, twoFactorBackupNotice: true, adminCurrentPath: '/admin/dashboard',
  });
  check('admin header shows the backup-code banner after a backup-code login',
    headerBanner.includes('signed in with a backup code') && headerBanner.includes('/admin/profile#two-factor'));
  const headerPlain = await renderFile(path.join(__dirname, '..', 'views', 'partials', 'admin-header.ejs'), {
    ...baseLocals, adminCurrentPath: '/admin/dashboard',
  });
  check('admin header shows NO banner on a normal login',
    !headerPlain.includes('signed in with a backup code'));

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failed checks:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => { console.error('SUITE ERROR:', e); process.exit(1); });
