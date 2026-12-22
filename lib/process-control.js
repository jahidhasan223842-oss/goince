'use strict';
// Safe process control for Admin > Settings > System (owner request
// 2026-12-19, after the host process limit filled 100/100).
//
// What this CAN do:
//   * show this app process: uptime, memory, PID, Node version;
//   * restart this app (touch tmp/restart.txt so Passenger/LiteSpeed
//     respawns it, then exit gracefully);
//   * kill child processes THIS app spawned and registered here
//     (video generation, mysqldump backups) — SIGTERM, then SIGKILL
//     after a grace period.
// What this can NEVER do: kill arbitrary PIDs or host-level stuck
// processes (cPanel "Number Of Processes 100/100"). Those belong to
// the hosting account as a whole; only host support can clear them.
// The UI says so honestly. No PID is ever accepted from a request.
const fs = require('fs');
const path = require('path');

const children = new Map(); // pid -> { child, label, startedAt }

function trackChild(child, label) {
  if (!child || !child.pid) return child;
  children.set(child.pid, { child, label: String(label || 'child process'), startedAt: Date.now() });
  const forget = () => children.delete(child.pid);
  child.once('exit', forget);
  child.once('error', forget);
  return child;
}

function listChildren(now) {
  const t = now || Date.now();
  return [...children.values()]
    .filter((e) => e.child && e.child.exitCode === null && !e.child.signalCode)
    .map((e) => ({
      pid: e.child.pid,
      label: e.label,
      runningSeconds: Math.max(0, Math.round((t - e.startedAt) / 1000)),
    }));
}

function formatUptime(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return d + 'd ' + h + 'h ' + m + 'm';
  if (h) return h + 'h ' + m + 'm';
  if (m) return m + 'm ' + (s % 60) + 's';
  return s + 's';
}

// Thread count of THIS worker (Linux /proc). CloudLinux counts
// threads toward the cPanel "Number of Processes" limit, so one
// worker showing e.g. 11 threads x 8 workers = 88/100 with the
// site nearly idle. null where /proc is unavailable.
function threadCount() {
  try {
    const m = fs.readFileSync('/proc/self/status', 'utf8').match(/^Threads:\s*(\d+)/m);
    return m ? Number(m[1]) : null;
  } catch (e) { return null; }
}

function appStatus() {
  const mem = process.memoryUsage();
  const mb = (n) => Math.round((n / 1048576) * 10) / 10;
  return {
    pid: process.pid,
    nodeVersion: process.version,
    uptimeSeconds: Math.floor(process.uptime()),
    uptimeText: formatUptime(process.uptime()),
    threads: threadCount(),
    memoryMb: mb(mem.rss),
    heapUsedMb: mb(mem.heapUsed),
    children: listChildren(),
  };
}

// Kill ONLY registered children of this app. SIGTERM first; anything
// still alive after graceMs gets SIGKILL. Returns what was signalled.
async function killTrackedChildren(graceMs) {
  const grace = graceMs == null ? 3000 : graceMs;
  const targets = [...children.values()]
    .filter((e) => e.child && e.child.exitCode === null && !e.child.signalCode);
  const killed = [];
  for (const e of targets) {
    try { e.child.kill('SIGTERM'); killed.push({ pid: e.child.pid, label: e.label, signal: 'SIGTERM' }); }
    catch (err) { /* already gone */ }
  }
  if (targets.length && grace > 0) {
    await new Promise((r) => setTimeout(r, grace));
    for (const e of targets) {
      if (e.child.exitCode === null && !e.child.signalCode) {
        try { e.child.kill('SIGKILL'); } catch (err) { /* already gone */ }
        const row = killed.find((k) => k.pid === e.child.pid);
        if (row) row.signal = 'SIGKILL';
      }
    }
  }
  return killed;
}

// Restart: touch tmp/restart.txt (Passenger/LiteSpeed respawn
// trigger), then exit gracefully after the response is sent so the
// host starts a fresh process. exitFn/delay injectable for tests.
function restartApp(opts) {
  const o = opts || {};
  const appRoot = o.appRoot || path.join(__dirname, '..');
  const tmpDir = path.join(appRoot, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const file = path.join(tmpDir, 'restart.txt');
  fs.writeFileSync(file, 'restart ' + new Date().toISOString() + '\n');
  const exitFn = o.exitFn || ((code) => process.exit(code));
  const delayMs = o.delayMs == null ? 800 : o.delayMs;
  const timer = setTimeout(() => exitFn(0), delayMs);
  if (timer.unref) timer.unref();
  return { restartFile: file };
}

function isOwnerSession(req) {
  const role = String((req && req.session && req.session.adminRole) || '').toLowerCase();
  return role === 'owner';
}

module.exports = {
  trackChild, listChildren, appStatus, killTrackedChildren, threadCount,
  restartApp, formatUptime, isOwnerSession,
  _children: children,
};
