'use strict';
// Server / Process card: status, tracked-child kill (SIGTERM->SIGKILL,
// never arbitrary PIDs), restart file + graceful exit, owner gate.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const pc = require('../lib/process-control');

let passed = 0;
function ok(name, fn) { return Promise.resolve().then(fn).then(() => { passed++; console.log('ok -', name); }); }

(async () => {
  await ok('status shows pid/node/uptime/memory', () => {
    const s = pc.appStatus();
    assert.strictEqual(s.pid, process.pid);
    assert.ok(/^v\d+/.test(s.nodeVersion));
    assert.ok(s.uptimeText.length);
    assert.ok(s.memoryMb > 0);
    assert.ok(Array.isArray(s.children));
  });
  await ok('uptime format', () => {
    assert.strictEqual(pc.formatUptime(45), '45s');
    assert.strictEqual(pc.formatUptime(125), '2m 5s');
    assert.strictEqual(pc.formatUptime(3725), '1h 2m');
    assert.strictEqual(pc.formatUptime(90061), '1d 1h 1m');
  });
  await ok('owner gate', () => {
    assert.strictEqual(pc.isOwnerSession({ session: { adminRole: 'Owner' } }), true);
    assert.strictEqual(pc.isOwnerSession({ session: { adminRole: 'owner' } }), true);
    assert.strictEqual(pc.isOwnerSession({ session: { adminRole: 'Manager' } }), false);
    assert.strictEqual(pc.isOwnerSession({ session: {} }), false);
    assert.strictEqual(pc.isOwnerSession(null), false);
  });
  await ok('kill tracked child only', async () => {
    const child = pc.trackChild(spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)']), 'test job');
    const bystander = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)']);
    assert.strictEqual(pc.listChildren().length, 1);
    const exited = new Promise((r) => child.once('exit', r));
    const killed = await pc.killTrackedChildren(200);
    assert.strictEqual(killed.length, 1);
    assert.strictEqual(killed[0].pid, child.pid);
    await exited;
    assert.strictEqual(bystander.exitCode, null, 'untracked process untouched');
    bystander.kill('SIGKILL');
  });
  await ok('SIGKILL after grace when SIGTERM ignored', async () => {
    const child = pc.trackChild(spawn(process.execPath,
      ['-e', 'process.on("SIGTERM",()=>{}); setInterval(()=>{},1000)']), 'stubborn');
    await new Promise((r) => setTimeout(r, 300));
    const exited2 = new Promise((r) => child.once('exit', r));
    const killed = await pc.killTrackedChildren(300);
    assert.strictEqual(killed[0].signal, 'SIGKILL');
    await exited2;
  });
  await ok('restart touches tmp/restart.txt and exits gracefully', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proc-'));
    let exitCode = null;
    pc.restartApp({ appRoot: root, delayMs: 10, exitFn: (c) => { exitCode = c; } });
    assert.ok(fs.existsSync(path.join(root, 'tmp', 'restart.txt')));
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(exitCode, 0);
  });
  await ok('routes + view wired, honest limit in UI, no PID input', () => {
    const admin = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
    const view = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'), 'utf8');
    assert.ok(admin.includes("'/settings/process/restart'"));
    assert.ok(admin.includes("'/settings/process/kill-children'"));
    assert.ok(admin.includes('requireOwner'));
    assert.ok(admin.includes('system.process.restart'));
    assert.ok(!/req\.body\.pid/.test(admin), 'never accepts a PID from request');
    assert.ok(view.includes('Server / Process'));
    assert.ok(view.includes('Restart App'));
    assert.ok(view.includes('Stop Helper Jobs'));
    assert.ok(view.includes('only host support can kill them'));
    assert.ok(view.includes("confirm('Restart the shop app"));
    const chat = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'server.js'), 'utf8');
    const chatView = fs.readFileSync(path.join(__dirname, '..', 'chat-service', 'views', 'settings.ejs'), 'utf8');
    assert.ok(chat.includes("'/admin/settings/process/restart'"));
    assert.ok(chat.includes("'/admin/settings/process/kill-children'"));
    assert.ok(chat.includes('requireOwnerUi'));
    assert.ok(chatView.includes('Server / Process'));
    assert.ok(chatView.includes('only host support can kill them'));
  });
  console.log(passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
