// Boot-migration gate (fix/process-cause).
//
// server.js runs 14 boot blocks on every start: ~112 queries
// (44 CREATE TABLE IF NOT EXISTS, 23 INFORMATION_SCHEMA probes,
// column adds, seeds, content fixes). Under Passenger/LiteSpeed
// the host runs several workers of the same app, and EVERY
// worker ran all of it on boot — the herd competed for the
// 10-connection pool, first requests queued behind migration
// queries, and the host spawned yet more workers (each one
// ~11 threads toward the CloudLinux LVE process limit).
//
// This gate lets ONE worker per app version run the boot
// blocks; the others skip straight to serving. The claim is a
// marker file in tmp/ keyed by a hash of server.js, so:
//   * a deploy (server.js changes) re-runs migrations once;
//   * workers spawned later the same day skip them;
//   * after 24h the next spawned worker re-runs them once, so
//     a DB restored/changed outside a deploy still heals;
//   * any filesystem problem fails OPEN (migrations run, as
//     before) — the gate can only ever skip work it proved
//     another worker already claimed for this exact code.
// Force a run any time with GOINCE_BOOT_MIGRATIONS=always in
// the app environment (or delete tmp/boot-migrations.json).
// Tests (NODE_ENV=test) always run, exactly as before.
'use strict';

const fs = require('fs');
const path = require('path');

const MARKER_TTL_MS = 24 * 60 * 60 * 1000;
const LOCK_STALE_MS = 60 * 1000;

function claimBootMigrations(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  if (env.GOINCE_BOOT_MIGRATIONS === 'always' || env.NODE_ENV === 'test') return true;
  const appRoot = o.appRoot || path.join(__dirname, '..');
  const version = String(o.version || '');
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const tmpDir = path.join(appRoot, 'tmp');
  const markerPath = path.join(tmpDir, 'boot-migrations.json');
  const lockPath = path.join(tmpDir, 'boot-migrations.lock');
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      // Fresh marker for this exact code: another worker has
      // already claimed (or finished) the boot blocks.
      try {
        const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
        if (marker && marker.version === version
          && now - Number(marker.claimedAt || 0) < MARKER_TTL_MS) {
          return false;
        }
      } catch (e) { /* no marker yet — try to claim below */ }
      let fd = null;
      try {
        fd = fs.openSync(lockPath, 'wx'); // atomic claim
      } catch (e) {
        // Someone else is claiming right now. If their lock is
        // fresh they are about to write the marker and run the
        // blocks — skip. A stale lock (crashed claimer) is
        // cleared and the claim retried once.
        try {
          const st = fs.statSync(lockPath);
          if (now - st.mtimeMs < LOCK_STALE_MS) return false;
          fs.unlinkSync(lockPath);
          continue;
        } catch (e2) {
          return true; // cannot tell — fail open
        }
      }
      try {
        fs.writeSync(fd, String(process.pid));
        fs.closeSync(fd);
        fs.writeFileSync(markerPath, JSON.stringify({ version, claimedAt: now, pid: process.pid }));
      } finally {
        try { fs.unlinkSync(lockPath); } catch (e) { /* already gone */ }
      }
      return true;
    }
    return true; // claim kept failing — fail open
  } catch (e) {
    return true; // any fs problem — migrations run as before
  }
}

module.exports = { claimBootMigrations, MARKER_TTL_MS, LOCK_STALE_MS };
