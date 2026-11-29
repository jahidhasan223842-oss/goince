// Static file serving for the shop (server.js mounts this on /).
//
// ONE carve-out, and it is load-bearing: the service-worker script
// (/sw.js) must NEVER be HTTP-cached — Cache-Control: no-cache,
// no-store, must-revalidate (+ Pragma / Expires for old proxies).
//
// Why: the browser checks for a new service worker by fetching this
// file. express.static's default (`public, max-age=0`) still lets the
// response be STORED, so the update check can keep getting a cached
// copy — and then a cache-version bump (v2, v3, ...) never activates
// in that browser, its old caches are never purged, and it keeps
// serving the old JS. That is the delivery failure behind the Village
// picker live failures (PR #104, then PR #105's fix failing live too):
// the origin was new, the picker code was right, but the deploy
// browser kept executing a stale checkout.js. The standard rule for
// service-worker scripts is no-cache — this makes the SW update check
// always fetch the current file, so a version bump always lands.
//
// Everything else is served exactly as express.static does by default
// (max-age=0, ETag, Last-Modified) — only sw.js is carved out.
'use strict';

const express = require('express');
const path = require('path');

function createStaticMiddleware(publicDir) {
  const swPath = path.join(publicDir, 'sw.js');
  return express.static(publicDir, {
    setHeaders: function (res, filePath) {
      if (filePath === swPath) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      }
    },
  });
}

module.exports = { createStaticMiddleware };
