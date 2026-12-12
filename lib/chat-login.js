// Chat Login card validation (feat/chat-login-admin-control).
//
// Admin > Settings > Messages > Chat Login lets the owner set ONE
// separate email + password for the chat service, so the chat's
// login can be changed from the admin panel without touching the
// shop admin account. The route (routes/admin.js) bcrypt-hashes the
// password and pushes { email, passwordHash } to the chat service
// (lib/chat-service.js postChatLogin); the shop stores ONLY the
// email (settings key chat_login_email, for display) — never the
// password, never its hash.
//
// This file holds the pure input decisions so they are unit-testable
// without a database or the chat service, in the style of
// lib/settings-save.js. The chat service applies the same email
// check again before storing (chat-service/lib/chat-login.js) — the
// two copies are deliberate: each side validates what it accepts.
'use strict';

const CHAT_LOGIN_MIN_PASSWORD = 8;

// Plain email shape check: one @, a dot in the domain, no spaces,
// sane length. Same rule as chat-service/lib/chat-login.js.
function isValidEmail(value) {
  const email = String(value || '').trim();
  return email.length >= 3 && email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Validate one Chat Login save. Returns { ok: true, email } with the
// cleaned (trimmed, lower-cased) email, or { ok: false, code } where
// code names the flash the Settings page shows:
//   bademail — not a valid email address
//   short    — password missing or under 8 characters (a password is
//              required on every save: saving always sets BOTH the
//              email and the password on the chat service)
//   mismatch — confirm does not match the new password
function validateChatLoginInput(input) {
  const body = input || {};
  const email = String(body.chat_login_email || '').trim().toLowerCase();
  const password = String(body.chat_login_password || '');
  const confirm = String(body.chat_login_password_confirm || '');
  if (!isValidEmail(email)) return { ok: false, code: 'bademail' };
  if (password.length < CHAT_LOGIN_MIN_PASSWORD) return { ok: false, code: 'short' };
  if (password !== confirm) return { ok: false, code: 'mismatch' };
  return { ok: true, email };
}

// The flash for each outcome code, shown on the Chat Login card.
// Success text is used ONLY after the chat service confirms the save
// — an unreachable or rejecting service gets 'unreachable' and the
// stored email is left exactly as it was.
const CHAT_LOGIN_MESSAGES = {
  saved: { ok: true, text: 'Chat login saved. You can now sign in to the chat with this email and password.' },
  removed: { ok: true, text: 'Chat login removed. Other chat agents (if any) and shop admin sign-in still work.' },
  bademail: { ok: false, text: 'That email address does not look valid — the chat login was not changed.' },
  short: { ok: false, text: 'The chat password must be at least 8 characters — the chat login was not changed.' },
  mismatch: { ok: false, text: 'The two passwords do not match — the chat login was not changed.' },
  unreachable: { ok: false, text: 'The chat service could not be reached, so the chat login was NOT changed. Please try again in a moment.' },
  agentexists: { ok: false, text: 'That email already belongs to another chat agent, so the chat login was NOT changed. Use a different email, or remove that agent in the chat console Settings > Agents first.' },
  notconfigured: { ok: false, text: 'The chat service is not connected yet, so the chat login cannot be changed from here.' },
};

function chatLoginFlash(code) {
  return CHAT_LOGIN_MESSAGES[String(code || '')] || null;
}

module.exports = {
  CHAT_LOGIN_MIN_PASSWORD,
  isValidEmail,
  validateChatLoginInput,
  CHAT_LOGIN_MESSAGES,
  chatLoginFlash,
};
