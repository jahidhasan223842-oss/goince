// Visitor GeoIP — country/city from the local MaxMind GeoLite2-City
// database (fix/visitor-geoip-country-city, PR #142).
//
// The database is a plain .mmdb file read locally by the official
// `maxmind` package — there are NO API calls at runtime, no network,
// and no new paid service. Only the DERIVED country/city is ever
// returned; the raw IP address is never stored anywhere (see
// lib/visitor-analytics.js logFirstPageOfDay — the lookup result is
// the only thing written to the DB).
//
// Lookup is synchronous and lazy: the reader is opened on the first
// lookup only (maxmind 5.x: `new Reader(buffer)` over the file bytes),
// then cached for the life of the process. When the DB file is absent,
// package is not installed, every lookup degrades to Unknown
// (all-null) and visit logging carries on — a missing GeoIP database
// must never break or slow a shop page.
//
// DB location: <app root>/data/GeoLite2-City.mmdb, or the
// GEOLITE2_DB_PATH env override. The file is placed on the live
// server by hand (cPanel file upload at deploy time) and refreshed
// monthly with scripts/download-geolite2.js; it must NEVER be
// committed to the repo (GeoLite licence forbids redistributing the
// live database — data/*.mmdb is gitignored).
'use strict';

const fs = require('fs');
const path = require('path');

let maxmind = null;
try {
  maxmind = require('maxmind');
} catch (e) {
  // Package not installed (e.g. npm install skipped): lookups degrade
  // to Unknown instead of crashing the shop. The package is a real
  // dependency in package.json; this is only a safety net.
  maxmind = null;
}

// All-null = "Unknown" — callers store NULL in the DB, the Analytics
// page renders that as "Unknown".
const UNKNOWN = Object.freeze({ countryCode: null, countryName: null, city: null });

// Resolved on every call so tests can point at a different DB file
// via the env var without restarting the process.
function dbPath() {
  if (process.env.GEOLITE2_DB_PATH) return process.env.GEOLITE2_DB_PATH;
  return path.join(__dirname, '..', 'data', 'GeoLite2-City.mmdb');
}

let _reader = null; // cached reader, or false when unavailable
let _readerPath = null;

function _getReader() {
  const p = dbPath();
  if (_reader && _readerPath === p) return _reader;
  _readerPath = p;
  _reader = false;
  try {
    if (!maxmind || typeof maxmind.Reader !== 'function') return false;
    if (!fs.existsSync(p)) return false;
    _reader = new maxmind.Reader(fs.readFileSync(p));
    return _reader;
  } catch (e) {
    // Missing/corrupt DB file: degrade to Unknown, never throw.
    _reader = false;
    return false;
  }
}

// Look up one IP. Returns { countryCode, countryName, city } — each
// null when unknown (private/reserved IP, no match in the DB, or no
// DB file). Never throws, never returns the IP itself.
function lookupIp(ip) {
  try {
    const clean = String(ip || '').trim();
    if (!clean) return UNKNOWN;
    const reader = _getReader();
    if (!reader) return UNKNOWN;
    const result = reader.get(clean);
    if (!result) return UNKNOWN;
    // Some IPs (e.g. anycast resolvers like 1.1.1.1) have no `country`
    // — only a `registered_country`. Fall back to it: it is still the
    // country the block is registered in.
    const country = result.country || result.registered_country || {};
    const city = result.city || {};
    return {
      countryCode: (typeof country.iso_code === 'string' && country.iso_code) || null,
      countryName: (country.names && country.names.en) || null,
      city: (city.names && city.names.en) || null,
    };
  } catch (e) {
    return UNKNOWN;
  }
}

// Test-only: drop the cached reader so the next lookup re-opens the
// DB at the (possibly changed) path.
function _resetReaderForTests() {
  _reader = null;
  _readerPath = null;
}

module.exports = { UNKNOWN, dbPath, lookupIp, _resetReaderForTests };
