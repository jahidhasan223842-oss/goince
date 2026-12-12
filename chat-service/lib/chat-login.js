// Separate chat login identity (feat/chat-login-admin-control).
//
// The owner can set ONE extra email + password for this chat service
// from the shop admin panel (Settings > Messages > Chat Login). The
// shop bcrypt-hashes the password and pushes { email, passwordHash }
// to POST /api/admin/chat-login (shared-secret guarded); only the
// hash is stored here, in this service's OWN database, as the single
// row of chat_admin_users. The shop never stores the password or its
// hash — only the email, for display.
//
// This identity is an ALTERNATIVE sign-in, not a replacement: the
// shop-admin login (lib/shop-auth.js, chats.manage-gated) keeps
// working exactly as before, and either path succeeding signs in.
// That matters when the shop database is unreachable from here — the
// chat login still works because it reads only this service's DB.
//
// Fail closed throughout, same as shop-auth: no identity set, email
// mismatch, wrong password, malformed hash, DB error — every failure
// returns { ok: false } and the caller shows the SAME generic error.
// A dummy bcrypt comparison runs whenever there is no matching row,
// so timing does not reveal whether a chat login is set.
//
// SELF-CONTAINED like shop-auth.js: this folder may be deployed on
// its own, so nothing here requires the shop's lib/.
'use strict';

const bcrypt = require('bcryptjs');
const { DUMMY_HASH } = require('./shop-auth');

// Plain email shape check — the same one the shop applies before it
// pushes (lib/chat-login.js there). Deliberately simple: one @, a dot
// in the domain, no spaces, sane length.
function isValidEmail(value) {
  const email = String(value || '').trim();
  return email.length >= 3 && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// A bcrypt hash as bcryptjs produces it: $2a$/$2b$/$2y$, two-digit
// cost, then 53 chars of the bcrypt base64 alphabet (60 total). The
// endpoint accepts ONLY this shape, so a plain password can never be
// stored by mistake.
function isBcryptHash(value) {
  return typeof value === 'string'
    && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value);
}

function cleanEmail(value) {
  return String(value || '').trim().toLowerCase();
}

// Store the single chat-login identity, replacing any previous one.
// Delete-then-insert keeps exactly one row without needing a unique
// key on a table that may predate this feature. Throws on DB error —
// the endpoint turns that into a 500 and the shop shows an error
// instead of claiming it saved.
async function setChatLogin(db, email, passwordHash) {
  await db.query('DELETE FROM chat_admin_users');
  await db.query(
    'INSERT INTO chat_admin_users (email, password) VALUES (?, ?)',
    [cleanEmail(email), passwordHash]);
}

// Remove the chat-login identity. Shop-admin sign-in is unaffected.
async function clearChatLogin(db) {
  await db.query('DELETE FROM chat_admin_users');
}

// Verify a submitted email + password against the stored chat login.
// Returns { ok: true, email, roleName, isOwner } — the same shape
// verifyShopAdminLogin returns, so the session the console expects
// is identical whichever path signed in. roleName is 'Chat login'
// (not a shop role) and isOwner false: this identity exists only to
// answer chat, it grants nothing in the shop.
async function verifyLocalChatLogin(db, email, password) {
  const fail = { ok: false };
  const submitted = String(password || '');
  const wanted = cleanEmail(email);
  if (!db || typeof db.query !== 'function' || !wanted || !submitted) {
    try { await bcrypt.compare(submitted || 'x', DUMMY_HASH); } catch (e) { /* ignore */ }
    return fail;
  }
  let row = null;
  try {
    const [rows] = await db.query(
      'SELECT email, password FROM chat_admin_users LIMIT 1');
    row = (rows && rows[0]) || null;
  } catch (err) {
    // Table missing (boot migration has not run yet) or DB down —
    // fail closed with the same generic error, after a dummy compare.
    try { await bcrypt.compare(submitted, DUMMY_HASH); } catch (e) { /* ignore */ }
    return fail;
  }
  if (!row || cleanEmail(row.email) !== wanted || typeof row.password !== 'string') {
    // No chat login set, or a different email: dummy compare so the
    // refusal takes about as long as a wrong-password refusal.
    try { await bcrypt.compare(submitted, DUMMY_HASH); } catch (e) { /* ignore */ }
    return fail;
  }
  let passwordOk = false;
  try {
    passwordOk = await bcrypt.compare(submitted, row.password);
  } catch (err) {
    return fail; // malformed stored hash — fail closed
  }
  if (!passwordOk) return fail;
  return { ok: true, email: cleanEmail(row.email), roleName: 'Chat login', isOwner: false };
}

module.exports = {
  isValidEmail,
  isBcryptHash,
  setChatLogin,
  clearChatLogin,
  verifyLocalChatLogin,
};
