// Test helper ONLY — simulates the LiteSpeed launcher (lsnode.js).
// It requires chat-service/server.js as a MODULE (so require.main is
// THIS file, not server.js — exactly the launcher's situation) and
// prints the port the service binds. The parent suite
// (scripts/test-chat-subdomain-service.js) spawns this, reads the
// port, proves GET /health answers, then kills it. Never run in
// production; it binds PORT env (0 = an ephemeral port).
'use strict';

const path = require('path');

const serverModule = require(path.join(__dirname, '..', 'chat-service', 'server.js'));
const server = serverModule.getServer ? serverModule.getServer() : null;

if (!server) {
  // Base behaviour (before the listen fix): the module exports no
  // server and nothing listens — the launcher's process exited at
  // once and every request 503'd.
  console.log('NO_SERVER');
  process.exit(2);
}
server.once('error', (err) => {
  console.log('LISTEN_ERROR ' + (err && err.message ? err.message : String(err)));
  process.exit(3);
});
function announce() {
  const addr = server.address();
  if (addr && addr.port) console.log('LISTENING ' + addr.port);
  else console.log('NO_SERVER');
}
if (server.listening) announce();
else server.once('listening', announce);
