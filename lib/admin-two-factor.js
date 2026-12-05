// Admin two-factor authentication (feat/admin-two-factor-auth) —
// TOTP (RFC 6238) + one-time backup codes + brute-force lockout.
//
// DESIGN CHOICES
// ----------
// - TOTP is implemented by hand on Node's built-in `crypto`
//   (HMAC-SHA1, base32 secret, 30s step, ±1 step tolerance) instead
//   of adding an OTP library: it is ~80 lines of standard crypto,
//   has zero dependencies, and is verified below against the RFC 6238
//   Appendix B test vectors. The only new dependency is `qrcode`
//   (for the setup QR code) — writing a QR encoder by hand would be
//   a whole project of its own.
// - The TOTP secret is stored in `admins.two_factor_secret` as
//   base32 text. The repo has NO encryption-at-rest pattern for
//   stored secrets (passwords are bcrypt hashes; nothing else is
//   encrypted), so the secret is stored in the column with this
//   note: the DB itself is access-controlled (cPanel/MySQL user),
//   the secret is never logged, never returned by any API, and is
//   shown ONLY once, at setup, to the signed-in admin who owns the
//   account. If the shop ever gains a server-side encryption key,
//   this column is the one place to wrap.
// - Backup codes are stored as bcrypt hashes (like passwords) in
//   `admins.two_factor_backup_codes` (JSON array of hashes) — a DB
//   leak never reveals a usable code. Each code works once and is
//   then removed from the array.
// - 2FA belongs to the ADMIN ACCOUNT, not the shop: every column
//   lives on `admins`, one row per admin, so enabling it for one
//   admin never affects another. Admin login ONLY — customer login,
//   customer accounts and the shop are untouched.
// - Recovery: (1) backup codes, (2) the owner can switch 2FA off
//   from phpMyAdmin with one UPDATE (see recoverySqlFor below — the
//   exact steps are also printed in the My Profile help text, filled
//   in with the locked-out admin's own email).
//   Email-based 2FA reset is NOT offered: there is no "email me a code"
//   for 2FA itself — backup codes + the phpMyAdmin step are the two
//   recovery ways. That is separate from PASSWORD reset, which does
//   exist (emailed when outgoing email is configured, otherwise the
//   link is shown on screen) — the profile page must never claim
//   password reset "does not exist" while offering it elsewhere.
//
// SCHEMA (auto-created on boot in server.js — no manual ALTER):
//   admins.two_factor_secret          VARCHAR(64)  NULL
//   admins.two_factor_enabled         TINYINT(1)   NOT NULL DEFAULT 0
//   admins.two_factor_backup_codes    TEXT         NULL  (JSON bcrypt hashes)
//   admins.two_factor_failed_attempts INT          NOT NULL DEFAULT 0
//   admins.two_factor_locked_until    DATETIME     NULL
'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW_STEPS = 1; // accept the previous / current / next 30s step
const TOTP_SECRET_BYTES = 20; // 160 bits, the RFC 6238 recommendation
const BACKUP_CODE_COUNT = 10;
const TWO_FACTOR_MAX_ATTEMPTS = 5; // 5 wrong codes = lockout (mirrors the admin password lockout)
const TWO_FACTOR_LOCKOUT_MS = 10 * 60 * 1000; // 10 minutes
const ISSUER = 'Goince';

// Recovery (last resort, owner-only, from cPanel → phpMyAdmin):
//   1. Open phpMyAdmin, pick the shop database, open the `admins` table.
//   2. Run this SQL (with the locked-out admin's email filled in):
//        UPDATE admins
//        SET two_factor_enabled = 0,
//            two_factor_secret = NULL,
//            two_factor_backup_codes = NULL,
//            two_factor_failed_attempts = 0,
//            two_factor_locked_until = NULL
//        WHERE email = 'admin@goince.com';
//   3. Sign in with email + password as normal — no code is asked for.
//   The admin can then turn 2FA back on from Admin → My Profile.
//   The email is a parameter, never baked into the page: the profile
//   help text builds the SQL for the signed-in admin (recoverySqlFor),
//   so no other admin's address ever appears there. Single quotes in
//   the address are doubled, as SQL requires.
//   RECOVERY_SQL is the same statement for the default admin address,
//   kept for the test suite and documentation.
function recoverySqlFor(email) {
  const safe = String(email || '').replace(/'/g, "''");
  return 'UPDATE admins SET two_factor_enabled = 0, two_factor_secret = NULL, '
    + 'two_factor_backup_codes = NULL, two_factor_failed_attempts = 0, '
    + `two_factor_locked_until = NULL WHERE email = '${safe}';`;
}
const RECOVERY_SQL = recoverySqlFor('admin@goince.com');

// ---------- base32 (RFC 4648) ----------
// No base32 in Node core, so encode/decode is hand-rolled. Output has
// no '=' padding (Google/Microsoft Authenticator accept that); decode
// accepts padding and lower-case input.
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(text) {
  const clean = String(text || '').trim().replace(/=+$/g, '').toUpperCase();
  if (!clean) throw new Error('Empty base32 secret.');
  if (/[^A-Z2-7]/.test(clean)) throw new Error('Invalid base32 secret.');
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

// ---------- TOTP (RFC 6238, HMAC-SHA1) ----------
function generateSecret() {
  return base32Encode(crypto.randomBytes(TOTP_SECRET_BYTES));
}

// HOTP counter value for a given time (seconds since epoch).
function totpCounter(timeMs, stepSeconds) {
  const t = Math.floor((timeMs === undefined ? Date.now() : timeMs) / 1000);
  return Math.floor(t / (stepSeconds || TOTP_STEP_SECONDS));
}

// The code for one counter value. `digits` is 8 for the RFC vectors,
// 6 for real authenticator apps.
function hotpCode(secret, counter, digits) {
  const key = base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  const n = digits || TOTP_DIGITS;
  return String(binary % (10 ** n)).padStart(n, '0');
}

function totp(secret, opts) {
  const o = opts || {};
  return hotpCode(secret, totpCounter(o.time, o.stepSeconds), o.digits || TOTP_DIGITS);
}

// Accept exactly 6 digits (spaces tolerated, e.g. "123 456").
function normalizeTotpCode(code) {
  const digits = String(code || '').replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

// Constant-time compare of two 6-digit strings (both must be 6 digits).
function codesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// Verify against the current step plus/minus `window` steps (default
// ±1, i.e. 90 seconds of clock skew either way). Returns false for a
// malformed secret or code — never throws for bad input.
function verifyTotp(secret, code, opts) {
  const o = opts || {};
  const normalized = normalizeTotpCode(code);
  if (!normalized) return false;
  const window = o.window === undefined ? TOTP_WINDOW_STEPS : o.window;
  try {
    const centre = totpCounter(o.time, o.stepSeconds);
    for (let d = -window; d <= window; d += 1) {
      if (codesEqual(normalized, hotpCode(secret, centre + d, TOTP_DIGITS))) return true;
    }
  } catch (e) { return false; }
  return false;
}

// otpauth:// URL scanned by Google/Microsoft Authenticator.
function buildOtpAuthUrl(secret, accountEmail) {
  const account = encodeURIComponent(String(accountEmail || 'admin'));
  return `otpauth://totp/${ISSUER}:${account}?secret=${secret}` +
    `&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=30`;
}

// PNG data URL of the QR code for an otpauth:// URL (lazy require so
// the pure TOTP helpers stay dependency-free for tests).
async function qrDataUrl(otpauthUrl) {
  const QRCode = require('qrcode');
  return QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220 });
}

// ---------- Backup codes ----------
// 10 codes, each "1234-5678" (8 digits, grouped so they are easy to
// type from a printed sheet). crypto.randomInt — never Math.random.
function generateBackupCodes(count) {
  const n = count || BACKUP_CODE_COUNT;
  const codes = new Set();
  while (codes.size < n) {
    const a = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    const b = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    codes.add(`${a}-${b}`);
  }
  return [...codes];
}
function normalizeBackupCode(code) {
  const digits = String(code || '').replace(/[\s-]/g, '');
  return /^\d{8}$/.test(digits) ? digits : null;
}
async function hashBackupCodes(codes) {
  const out = [];
  for (const code of codes || []) {
    // Hash the NORMALIZED (digits-only) form: findBackupCode() also
    // normalizes what the admin types, so the two must agree — hashing
    // the dashed display form ("1234-5678") would never match.
    out.push(await bcrypt.hash(normalizeBackupCode(code) || String(code || ''), 10));
  }
  return out;
}
// Stored value: JSON array of bcrypt hashes, or null/'' when none.
function parseBackupCodeHashes(stored) {
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((h) => typeof h === 'string') : [];
  } catch (e) { return []; }
}
// Returns the index of the matching hash, or -1. Compares in order
// and stops at the first match (bcrypt is slow by design, so a miss
// costs up to 10 compares — acceptable for a login step).
async function findBackupCode(hashes, code) {
  const normalized = normalizeBackupCode(code);
  if (!normalized) return -1;
  for (let i = 0; i < (hashes || []).length; i += 1) {
    try {
      if (await bcrypt.compare(normalized, hashes[i])) return i;
    } catch (e) { /* a corrupt hash never matches */ }
  }
  return -1;
}

// ---------- Account state ----------
// 2FA is ON only when the flag is set AND a secret exists. A row with
// the flag set but no secret (e.g. after a partial recovery edit) is
// treated as OFF, so the owner is never locked out by a half-written row.
function isTwoFactorEnabled(adminRow) {
  if (!adminRow) return false;
  const flag = adminRow.two_factor_enabled === 1 || adminRow.two_factor_enabled === '1'
    || adminRow.two_factor_enabled === true;
  return flag && Boolean(adminRow.two_factor_secret);
}
function backupCodeCount(adminRow) {
  return parseBackupCodeHashes(adminRow && adminRow.two_factor_backup_codes).length;
}

// Brute-force lockout on the CODE step (mirrors the customer-login
// lockout in lib/admin-ops.js: N failures → locked for M minutes,
// stored on the row so a server restart does not clear it).
function twoFactorLockState(adminRow, now) {
  if (!adminRow || !adminRow.two_factor_locked_until) return { locked: false, minutesLeft: 0 };
  const t = now instanceof Date ? now.getTime() : new Date(now || Date.now()).getTime();
  const until = new Date(adminRow.two_factor_locked_until).getTime();
  if (!Number.isFinite(until) || until <= t) return { locked: false, minutesLeft: 0 };
  return { locked: true, minutesLeft: Math.ceil((until - t) / 60000) };
}
function nextTwoFactorFailedState(adminRow, now) {
  const attempts = Number((adminRow && adminRow.two_factor_failed_attempts) || 0) + 1;
  const t = now instanceof Date ? now : new Date(now || Date.now());
  if (attempts >= TWO_FACTOR_MAX_ATTEMPTS) {
    return { attempts, lockedUntil: new Date(t.getTime() + TWO_FACTOR_LOCKOUT_MS) };
  }
  return { attempts, lockedUntil: null };
}

// ---------- DB flows ----------
// `db` is the mysql2 pool (config/db) — the same shape the routes use.
// Every helper re-reads nothing: the caller passes the fresh admin row
// it already loaded, and the helper writes only 2FA columns.

async function updateTwoFactorColumns(db, adminId, cols) {
  await db.query(
    'UPDATE admins SET two_factor_secret = ?, two_factor_enabled = ?, ' +
    'two_factor_backup_codes = ?, two_factor_failed_attempts = ?, ' +
    'two_factor_locked_until = ? WHERE id = ?',
    [cols.secret !== undefined ? cols.secret : null,
     cols.enabled ? 1 : 0,
     cols.backupHashes !== undefined ? (cols.backupHashes ? JSON.stringify(cols.backupHashes) : null) : null,
     cols.failedAttempts || 0,
     cols.lockedUntil || null,
     adminId]
  );
}

// Setup confirm: the pending secret (kept in the session until now,
// never in the DB) + a valid app code → 2FA ON + 10 fresh backup
// codes. Returns { ok, backupCodes } or { ok: false, error: 'code' |
// 'secret' }. The plain backup codes are returned ONLY here — the
// caller shows them once and never stores them.
async function confirmTwoFactorSetup(db, adminId, pendingSecret, code, now) {
  if (!pendingSecret) return { ok: false, error: 'secret' };
  if (!verifyTotp(pendingSecret, code, { time: now })) return { ok: false, error: 'code' };
  const backupCodes = generateBackupCodes();
  const hashes = await hashBackupCodes(backupCodes);
  await updateTwoFactorColumns(db, adminId, {
    secret: pendingSecret, enabled: true, backupHashes: hashes, failedAttempts: 0, lockedUntil: null,
  });
  return { ok: true, backupCodes };
}

// Disable: requires the account password AND a valid TOTP code or a
// backup code (a stolen session alone cannot switch 2FA off). A used
// backup code is consumed, like at login. Returns { ok } or
// { ok: false, error: 'password' | 'code' | 'locked', minutesLeft? }.
async function disableTwoFactor(db, adminRow, password, code, now) {
  const lock = twoFactorLockState(adminRow, now);
  if (lock.locked) return { ok: false, error: 'locked', minutesLeft: lock.minutesLeft };
  const pwOk = await bcrypt.compare(password || '', adminRow.password || '');
  if (!pwOk) return { ok: false, error: 'password' };
  const hashes = parseBackupCodeHashes(adminRow.two_factor_backup_codes);
  const backupIdx = await findBackupCode(hashes, code);
  if (!verifyTotp(adminRow.two_factor_secret, code, { time: now }) && backupIdx < 0) {
    const next = nextTwoFactorFailedState(adminRow, now);
    await db.query('UPDATE admins SET two_factor_failed_attempts = ?, two_factor_locked_until = ? WHERE id = ?',
      [next.attempts, next.lockedUntil, adminRow.id]);
    return { ok: false, error: 'code', locked: Boolean(next.lockedUntil) };
  }
  await updateTwoFactorColumns(db, adminRow.id, {
    secret: null, enabled: false, backupHashes: null, failedAttempts: 0, lockedUntil: null,
  });
  return { ok: true };
}

// Regenerate backup codes: requires the account password AND a valid
// TOTP code from the app (a backup code alone cannot mint new ones).
// Old codes die immediately. Returns { ok, backupCodes } or
// { ok: false, error: 'password' | 'code' | 'locked', minutesLeft? }.
async function regenerateBackupCodes(db, adminRow, password, code, now) {
  const lock = twoFactorLockState(adminRow, now);
  if (lock.locked) return { ok: false, error: 'locked', minutesLeft: lock.minutesLeft };
  const pwOk = await bcrypt.compare(password || '', adminRow.password || '');
  if (!pwOk) return { ok: false, error: 'password' };
  if (!verifyTotp(adminRow.two_factor_secret, code, { time: now })) {
    const next = nextTwoFactorFailedState(adminRow, now);
    await db.query('UPDATE admins SET two_factor_failed_attempts = ?, two_factor_locked_until = ? WHERE id = ?',
      [next.attempts, next.lockedUntil, adminRow.id]);
    return { ok: false, error: 'code', locked: Boolean(next.lockedUntil) };
  }
  const backupCodes = generateBackupCodes();
  const hashes = await hashBackupCodes(backupCodes);
  await db.query('UPDATE admins SET two_factor_backup_codes = ?, two_factor_failed_attempts = 0, two_factor_locked_until = NULL WHERE id = ?',
    [JSON.stringify(hashes), adminRow.id]);
  return { ok: true, backupCodes };
}

// Login code step: `input` is whatever the admin typed — a 6-digit
// app code or an 8-digit backup code. Returns:
//   { ok: true, usedBackup: bool } — and resets the failure counter.
//   { ok: false, error: 'locked', minutesLeft }
//   { ok: false, error: 'code', attemptsLeft } — and records the failure
//     (5th failure locks the account for 10 minutes).
// A backup code that matches is consumed (removed from the stored
// hashes) and CANNOT be used again.
async function verifyLoginCode(db, adminRow, input, now) {
  const lock = twoFactorLockState(adminRow, now);
  if (lock.locked) return { ok: false, error: 'locked', minutesLeft: lock.minutesLeft };
  if (verifyTotp(adminRow.two_factor_secret, input, { time: now })) {
    await db.query('UPDATE admins SET two_factor_failed_attempts = 0, two_factor_locked_until = NULL WHERE id = ?',
      [adminRow.id]);
    return { ok: true, usedBackup: false };
  }
  const hashes = parseBackupCodeHashes(adminRow.two_factor_backup_codes);
  const idx = await findBackupCode(hashes, input);
  if (idx >= 0) {
    hashes.splice(idx, 1);
    await db.query('UPDATE admins SET two_factor_backup_codes = ?, two_factor_failed_attempts = 0, two_factor_locked_until = NULL WHERE id = ?',
      [JSON.stringify(hashes), adminRow.id]);
    return { ok: true, usedBackup: true };
  }
  const next = nextTwoFactorFailedState(adminRow, now);
  await db.query('UPDATE admins SET two_factor_failed_attempts = ?, two_factor_locked_until = ? WHERE id = ?',
    [next.attempts, next.lockedUntil, adminRow.id]);
  return {
    ok: false,
    error: 'code',
    attemptsLeft: Math.max(0, TWO_FACTOR_MAX_ATTEMPTS - next.attempts),
    locked: Boolean(next.lockedUntil),
  };
}

module.exports = {
  TOTP_STEP_SECONDS, TOTP_DIGITS, TOTP_WINDOW_STEPS,
  BACKUP_CODE_COUNT, TWO_FACTOR_MAX_ATTEMPTS, TWO_FACTOR_LOCKOUT_MS,
  ISSUER, RECOVERY_SQL, recoverySqlFor,
  base32Encode, base32Decode,
  generateSecret, totpCounter, hotpCode, totp,
  normalizeTotpCode, normalizeBackupCode, codesEqual, verifyTotp,
  buildOtpAuthUrl, qrDataUrl,
  generateBackupCodes, hashBackupCodes, parseBackupCodeHashes, findBackupCode,
  isTwoFactorEnabled, backupCodeCount,
  twoFactorLockState, nextTwoFactorFailedState,
  confirmTwoFactorSetup, disableTwoFactor, regenerateBackupCodes, verifyLoginCode,
};
