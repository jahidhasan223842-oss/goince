// Lazy sharp loader (fix/process-cause).
//
// Measured 2026-12-22 (Node 24, /proc/self/status Threads):
//   bare HTTP server ............ 7 threads
//   + require('sharp') .......... 11 threads (libvips/glib start
//                                 their threads on LOAD, before
//                                 any image work)
//   + one WebP conversion ....... 14 threads, kept while idle
// CloudLinux LVE "Number of Processes" counts threads, and the
// host (Passenger/LiteSpeed) runs several shop workers side by
// side — so loading sharp in every worker at boot cost ~4 tasks
// per worker toward the 100 limit even though most workers never
// convert an image. 8 workers x 11 threads = 88, matching the
// 89/100 seen in cPanel with only 8 entry processes.
//
// So: never require sharp at module load. The first real image
// conversion/crop in a worker loads it (once, configured to one
// libvips thread + no operation cache); workers that only serve
// pages never pay for it.
'use strict';

let _sharp = null;

function getSharp() {
  if (_sharp) return _sharp;
  const sharp = require('sharp');
  // One libvips thread + no operation cache is plenty for
  // product photos and keeps the thread count down (above).
  try { sharp.concurrency(1); sharp.cache(false); } catch (e) { /* older sharp */ }
  _sharp = sharp;
  return _sharp;
}

function isSharpLoaded() {
  return _sharp !== null;
}

module.exports = { getSharp, isSharpLoaded };
