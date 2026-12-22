// Duplicate guard (fix/admin-fix2).
//
// The live shop already has duplicate rows the owner must decide on
// himself (e.g. two "Winter Collection" categories, two "Rohim"
// customers) — this guard NEVER deletes or merges existing rows. It
// only stops NEW duplicates being created by accident: a name that
// differs only by letter case or extra spaces ("winter  collection"
// vs "Winter Collection") counts as the same name, and the admin
// gets a friendly error naming the existing row instead of a second
// copy. Pure helpers, no DB — routes fetch the candidate rows and
// ask here, so the rule is unit-testable without MySQL.
'use strict';

const { normalizeBdPhone } = require('./bd-phone');

// "  Winter   Collection " -> "winter collection". Unicode-aware
// lower-casing so Bangla names compare sensibly too.
function normalizeNameKey(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// First row whose name matches (case/space-insensitive), optionally
// ignoring one id (the row being edited). `nameOf` reads the name
// from a row (categories/customers use `name`, payment methods use
// `method_name`).
function findDuplicateName(rows, name, options) {
  const opts = options || {};
  const key = normalizeNameKey(name);
  if (!key) return null;
  const nameOf = typeof opts.nameOf === 'function' ? opts.nameOf : (r) => r && r.name;
  for (const row of rows || []) {
    if (!row) continue;
    if (opts.excludeId !== undefined && opts.excludeId !== null
      && String(row.id) === String(opts.excludeId)) continue;
    if (normalizeNameKey(nameOf(row)) === key) return row;
  }
  return null;
}

// Customer duplicate: same person = same normalized name AND same
// normalized phone (01… / +8801… are the same number). Name alone
// is NOT enough — two different customers can share a name — and a
// blank phone never matches, so phone-less customers are not
// blocked. Email duplicates keep their existing separate check.
function findDuplicateCustomer(rows, candidate, options) {
  const opts = options || {};
  const nameKey = normalizeNameKey(candidate && candidate.name);
  const phone = normalizeBdPhone(candidate && candidate.phone);
  if (!nameKey || !phone) return null;
  for (const row of rows || []) {
    if (!row) continue;
    if (opts.excludeId !== undefined && opts.excludeId !== null
      && String(row.id) === String(opts.excludeId)) continue;
    if (normalizeNameKey(row.name) === nameKey
      && normalizeBdPhone(row.phone) === phone) return row;
  }
  return null;
}

module.exports = { normalizeNameKey, findDuplicateName, findDuplicateCustomer };
