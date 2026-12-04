// Customer login — progressive lockout ladder
// (fix/customer-login-progressive-lockout).
//
// donal (2026-12-03): 3 wrong passwords → a 2-minute lockout; do it
// again → 5 minutes; again → 1 hour; again → 24 hours; after the
// 24-hour lockout expires the ladder starts over at 2 minutes. A
// successful login at any point resets BOTH the failure counter and
// the ladder level to 0. Customer login only — the admin login and
// the admin 2FA lockout (5 wrong codes = 10 minutes,
// lib/admin-two-factor.js) are untouched.
//
// This REPLACES the old fixed scheme (PR #90 / Admin Ops I15):
// Settings → System had login_lockout_max_attempts (default 5) and
// login_lockout_minutes (default 15). Those two settings are gone —
// the ladder is fixed by donal, not configurable, so a setting that
// did nothing would lie. The ladder durations and the 3-attempt
// trigger below are donal-specified constants, hardcoded here with
// names, not admin settings.
//
// Enforcement is server-side (routes/auth.js): while locked, a login
// attempt fails even with the correct password, until locked_until
// passes. The lockout is PER ACCOUNT (by email), not per IP. A
// non-existent email just fails as before — the lockout never reveals
// whether an email is registered.
//
// State lives on the users row: failed_login_attempts (consecutive
// wrong passwords since the last success or lockout), locked_until
// (when the current lockout ends, NULL when not locked), lockout_level
// (how many lockouts this cycle has already served: 0–3 is the rung
// the NEXT lockout uses, 4 means the 24-hour lockout already ran —
// the next failure round restarts at 2 minutes). A successful login
// resets the counter and the level to 0.
'use strict';

// Wrong passwords in a row before the account locks.
const LOCKOUT_MAX_ATTEMPTS = 3;

// Ladder durations in milliseconds, rung by rung:
//   level 0 → 2 minutes, level 1 → 5 minutes,
//   level 2 → 1 hour, level 3 → 24 hours.
const LOCKOUT_LADDER_MS = [
  2 * 60 * 1000,
  5 * 60 * 1000,
  60 * 60 * 1000,
  24 * 60 * 60 * 1000,
];
const LOCKOUT_TOP_LEVEL = LOCKOUT_LADDER_MS.length - 1; // 3
// Stored level after the top rung (24 hours) has been served: the
// ladder's cycle is done, so the next failure round restarts at
// level 0 (2 minutes). Level 3 alone does NOT mean this — a 1-hour
// lockout (triggered at level 2) also stores level 3, and the round
// after it must still lock for 24 hours.
const LOCKOUT_CYCLE_DONE = LOCKOUT_LADDER_MS.length; // 4

// A level from the DB (or a missing/odd value) clamped to a real rung.
function clampLevel(level) {
  const n = Number(level);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), LOCKOUT_TOP_LEVEL);
}

// How long a lockout at this level lasts (ms).
function lockoutDurationMs(level) {
  return LOCKOUT_LADDER_MS[clampLevel(level)];
}

// The stored level after a lockout at this level — one rung up.
// After the top rung (24 hours) the stored level becomes
// LOCKOUT_CYCLE_DONE (4), so the next round restarts at 2 minutes.
function nextLockoutLevel(level) {
  return Math.min(clampLevel(level) + 1, LOCKOUT_CYCLE_DONE);
}

// Is this account locked right now? secondsLeft is the remaining
// lockout in whole seconds, counted up from the server clock — the
// countdown the customer sees comes from locked_until, never from
// the client clock.
function isAccountLocked(user, now) {
  if (!user || !user.locked_until) return { locked: false, secondsLeft: 0 };
  const t = now instanceof Date ? now.getTime() : new Date(now || Date.now()).getTime();
  const until = new Date(user.locked_until).getTime();
  if (!Number.isFinite(until) || until <= t) return { locked: false, secondsLeft: 0 };
  return { locked: true, secondsLeft: Math.ceil((until - t) / 1000) };
}

// State after one more failed login. The counter goes up by one; on
// the 3rd consecutive failure the account locks for the current
// level's duration, the counter resets to 0, and the stored level
// steps up (after the 24-hour lockout it becomes LOCKOUT_CYCLE_DONE).
// If the stored level is LOCKOUT_CYCLE_DONE, the 24-hour lockout
// already ran and expired — the ladder starts over at level 0
// (2 minutes). Note the level is NOT reset merely because a lockout
// expired: level 3 after an expired 1-hour lockout must still lock
// for 24 hours next.
function nextFailedLoginState(user, now) {
  const attempts = Number((user && user.failed_login_attempts) || 0) + 1;
  const t = now instanceof Date ? now : new Date(now || Date.now());
  let level = Number(user && user.lockout_level);
  if (!Number.isFinite(level) || level < 0) level = 0;
  if (level >= LOCKOUT_CYCLE_DONE) level = 0;
  else level = clampLevel(level);
  if (attempts >= LOCKOUT_MAX_ATTEMPTS) {
    const durationMs = lockoutDurationMs(level);
    return {
      attempts: 0,
      lockedUntil: new Date(t.getTime() + durationMs),
      lockoutLevel: nextLockoutLevel(level),
      lockedNow: true,
      lockSeconds: Math.round(durationMs / 1000),
    };
  }
  return {
    attempts,
    lockedUntil: null,
    lockoutLevel: level,
    lockedNow: false,
    lockSeconds: 0,
  };
}

// State after a successful login: counter AND ladder level to 0,
// any lock cleared.
function resetLockoutState() {
  return { attempts: 0, lockedUntil: null, lockoutLevel: 0 };
}

// Countdown text for the customer: "1:47" under an hour, "1:00:00"
// at an hour or more — a 24-hour lockout reads "24:00:00", never a
// confusing "1440:00".
function formatLockoutCountdown(totalSeconds) {
  const s = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) return `${hours}:${pad(mins)}:${pad(secs)}`;
  return `${mins}:${pad(secs)}`;
}

// Plain-English lockout message for the login page / modal.
function lockoutMessage(secondsLeft) {
  return `Too many wrong password attempts. Try again in ${formatLockoutCountdown(secondsLeft)}.`;
}

module.exports = {
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_LADDER_MS,
  LOCKOUT_TOP_LEVEL,
  LOCKOUT_CYCLE_DONE,
  clampLevel,
  lockoutDurationMs,
  nextLockoutLevel,
  isAccountLocked,
  nextFailedLoginState,
  resetLockoutState,
  formatLockoutCountdown,
  lockoutMessage,
};
