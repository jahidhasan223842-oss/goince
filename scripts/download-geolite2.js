// Download / refresh the MaxMind GeoLite2-City database
// (fix/visitor-geoip-country-city, PR #142).
//
//   GEOLITE2_LICENSE_KEY=<key> node scripts/download-geolite2.js [--out-dir <dir>]
//
// Downloads GeoLite2-City.tar.gz from MaxMind, extracts the .mmdb
// into data/ under the app root (or --out-dir), and prints the byte
// size + SHA-256 of the written file.
//
// Built-in modules only (https, fs, path, crypto, zlib) — no new
// dependency. The tar is parsed by hand (512-byte headers) because
// Node has no built-in tar reader; only the .mmdb entry is written.
//
// The license key comes ONLY from the GEOLITE2_LICENSE_KEY
// environment variable — it is never written to any file. MaxMind
// answers the first request with a redirect to a presigned URL; the
// redirect is followed WITHOUT the key (the presigned URL carries
// its own signature).
//
// This script is for the live server's monthly refresh (GeoLite2
// updates on Tuesdays and Fridays). The initial .mmdb is placed on
// the live server by hand at deploy time (cPanel file upload).
// The .mmdb must NEVER be committed to the repo (GeoLite licence
// forbids redistributing the live database — data/*.mmdb is
// gitignored).
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const zlib = require('zlib');

const EDITION = 'GeoLite2-City';
const DB_FILENAME = 'GeoLite2-City.mmdb';
const MAX_REDIRECTS = 5;

function fail(message) {
  console.error('download-geolite2: ' + message);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { outDir: path.join(__dirname, '..', 'data') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) { out.outDir = argv[++i]; }
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('Usage: GEOLITE2_LICENSE_KEY=<key> node scripts/download-geolite2.js [--out-dir <dir>]');
      process.exit(0);
    } else {
      fail('unknown argument: ' + argv[i] + ' (see --help)');
    }
  }
  return out;
}

// GET with manual redirect following. `sendKey` is true only for the
// first request to download.maxmind.com; redirects go to a presigned
// URL and must NOT carry the license key.
function fetchOnce(url, sendKey) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'goince-geolite2-download/1.0' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('download timed out after 120s')));
  });
}

async function downloadTarGz(licenseKey) {
  const base = 'https://download.maxmind.com/app/geoip_download'
    + '?edition_id=' + encodeURIComponent(EDITION)
    + '&license_key=' + encodeURIComponent(licenseKey)
    + '&suffix=tar.gz';
  let url = base;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchOnce(url, hop === 0);
    if (res.status >= 300 && res.status < 400 && res.location) {
      if (hop === MAX_REDIRECTS) throw new Error('too many redirects');
      url = new URL(res.location, url).toString();
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('MaxMind rejected the license key (HTTP ' + res.status + ') — check GEOLITE2_LICENSE_KEY is a GeoLite license key, not the numeric account id, and that the GeoLite service signup is complete');
    }
    if (res.status !== 200) {
      throw new Error('download failed (HTTP ' + res.status + ')');
    }
    return res.body;
  }
  throw new Error('too many redirects');
}

// Minimal tar reader: walk 512-byte headers, return the bytes of the
// first entry whose name ends in .mmdb. Handles ustar prefix,
// GNU longname ('L') and pax extended headers ('x'/'g') by skipping.
function extractMmdb(tar) {
  const BLOCK = 512;
  let offset = 0;
  let longName = null;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) break; // end-of-archive zero blocks
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const name = longName || (prefix ? prefix + '/' + rawName : rawName);
    longName = null;
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0/g, '').trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('corrupt tar header at offset ' + offset);
    const typeflag = String.fromCharCode(header[156] || 48);
    const dataStart = offset + BLOCK;
    const dataBlocks = Math.ceil(size / BLOCK) * BLOCK;
    if (typeflag === 'L') {
      longName = tar.subarray(dataStart, dataStart + size).toString('utf8').replace(/\0.*$/s, '');
    } else if ((typeflag === '0' || typeflag === '\0') && name.endsWith('.mmdb')) {
      return Buffer.from(tar.subarray(dataStart, dataStart + size));
    }
    // 'x'/'g' (pax headers) and anything else: skip the data blocks.
    offset = dataStart + dataBlocks;
  }
  return null;
}

async function main() {
  const { outDir } = parseArgs(process.argv.slice(2));
  const licenseKey = process.env.GEOLITE2_LICENSE_KEY;
  if (!licenseKey) {
    fail('GEOLITE2_LICENSE_KEY is not set.\n'
      + 'Get a license key from your MaxMind account (Manage License Keys — the account must first sign up for the GeoLite service), then run:\n'
      + '  GEOLITE2_LICENSE_KEY=<key> node scripts/download-geolite2.js');
  }
  console.log('Downloading ' + EDITION + ' from MaxMind...');
  const tarGz = await downloadTarGz(licenseKey);
  let tar;
  try {
    tar = zlib.gunzipSync(tarGz);
  } catch (e) {
    fail('downloaded file is not a valid gzip archive: ' + e.message);
  }
  const mmdb = extractMmdb(tar);
  if (!mmdb) fail('no .mmdb file found inside the downloaded archive');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, DB_FILENAME);
  fs.writeFileSync(outPath, mmdb);
  const sha256 = crypto.createHash('sha256').update(mmdb).digest('hex');
  console.log('Wrote ' + outPath);
  console.log('Size: ' + mmdb.length + ' bytes');
  console.log('SHA-256: ' + sha256);
}

if (require.main === module) {
  main().catch((err) => fail(err.message));
} else {
  // Test-only exports (scripts/test-visitor-geoip.js builds a small
  // tar.gz with a fake .mmdb and checks the extractor round-trips).
  module.exports = { extractMmdb, EDITION, DB_FILENAME };
}
