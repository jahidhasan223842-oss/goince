// Guarded schema upgrades for the chat service's OWN database.
//
// The service never ran boot migrations before (sql/schema.sql was
// imported once by hand in phpMyAdmin), so new columns need a safe
// path: ADD COLUMN IF NOT EXISTS, one statement at a time, each in
// its own try/catch — a failure (old server, missing privilege) is
// logged and the service keeps running on the columns it has; the
// code paths that use the new columns have their own fallbacks.
//
// Columns added here (also present in sql/schema.sql for fresh
// installs):
//   chat_conversations.status    VARCHAR(20) NOT NULL DEFAULT 'open'
//     — 'open' | 'resolved'; a customer message reopens a resolved
//     conversation, an admin reply reopens it too.
//   chat_conversations.last_page VARCHAR(255) NULL DEFAULT NULL
//     — the last shop page path the customer was on (the widget sends
//     window.location.pathname); shown in the admin context panel.
//     Device / browser / country are NOT stored anywhere, so the
//     panel says so honestly instead of inventing them.
//   chat_admin_users (feat/chat-login-admin-control)
//     — the ONE separate chat-login identity the owner sets from the
//     shop admin panel (Settings > Messages > Chat Login): email +
//     bcrypt hash, pushed server-to-server by the shop. The table
//     may already exist (empty) on the live DB, so it is created IF
//     NOT EXISTS and the two columns are added the same guarded way;
//     an existing table with these columns is left untouched.
'use strict';

const STATEMENTS = [
  // feat/chat-full-setup-phase-1: profile capture, tags, block,
  // seen ticks, IP hash (never the raw IP).
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(32) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS customer_email VARCHAR(254) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS tags VARCHAR(500) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS blocked TINYINT(1) NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS ip_hash VARCHAR(64) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS customer_seen_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS admin_seen_at DATETIME NULL DEFAULT NULL",
  // Owner-editable config (console Settings page) + canned replies.
  // chat_quick_replies may already exist (empty) on the live DB with
  // unknown columns, so it is created IF NOT EXISTS and every column
  // the code uses is added the same guarded way.
  'CREATE TABLE IF NOT EXISTS chat_settings ('
    + 'setting_key VARCHAR(100) NOT NULL PRIMARY KEY, '
    + 'setting_value TEXT NULL, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)',
  "ALTER TABLE chat_settings ADD COLUMN IF NOT EXISTS setting_value TEXT NULL",
  'CREATE TABLE IF NOT EXISTS chat_quick_replies ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'title VARCHAR(120) NOT NULL DEFAULT \'\', '
    + 'body TEXT NULL, '
    + 'sort_order INT NOT NULL DEFAULT 0, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)',
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS title VARCHAR(120) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS body TEXT NULL",
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0",
  // Persistent console sessions (restarts must not sign admin out).
  'CREATE TABLE IF NOT EXISTS chat_sessions ('
    + 'session_id VARCHAR(128) NOT NULL PRIMARY KEY, '
    + 'data TEXT NULL, '
    + 'expires_at DATETIME NULL DEFAULT NULL)',
  "ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS data TEXT NULL",
  "ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS expires_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'open'",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS last_page VARCHAR(255) NULL DEFAULT NULL",
  'CREATE TABLE IF NOT EXISTS chat_admin_users ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'email VARCHAR(255) NOT NULL, '
    + 'password VARCHAR(255) NOT NULL, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)',
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS email VARCHAR(255) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS password VARCHAR(255) NOT NULL DEFAULT ''",
];

// ensureChatSchema(db): db is a mysql2 promise pool (or anything with
// a query(sql) that resolves). Runs every statement, logs failures,
// never throws — the service must start even on a DB that cannot be
// altered. Returns the list of statements that applied cleanly.
async function ensureChatSchema(db) {
  const applied = [];
  if (!db || typeof db.query !== 'function') return applied;
  for (const sql of STATEMENTS) {
    try {
      await db.query(sql);
      applied.push(sql);
    } catch (err) {
      console.error('Chat service: schema upgrade skipped:', err && err.message ? err.message : err);
    }
  }
  return applied;
}

module.exports = { ensureChatSchema, SCHEMA_STATEMENTS: STATEMENTS };
