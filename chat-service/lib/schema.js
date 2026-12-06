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
'use strict';

const STATEMENTS = [
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'open'",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS last_page VARCHAR(255) NULL DEFAULT NULL",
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
