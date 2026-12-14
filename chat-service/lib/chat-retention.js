// Chat auto-clear / retention (feat/chat-batch3).
//
// Owner rule: closed conversations — with their messages and their
// uploaded files — are deleted automatically after the retention
// period chosen in console Settings (Keep closed chats: 7 / 30 /
// 90 days / Forever; default 30 days). Open/active chats are NEVER
// deleted here, however old. Block records survive: before a
// blocked conversation is deleted its visitor key + IP hash are
// copied to chat_blocked_visitors, which the block check also
// consults, so auto-clear can never unblock a spammer.
//
// Orphan uploads (files in the upload dir no message references —
// e.g. an upload that stored the file then failed to insert) are
// deleted once they are more than a day old, so an in-flight
// upload is never raced. Only top-level stored-name files are
// touched; sounds/ and avatars/ subfolders are not ours to clear.
//
// The job is deliberately small and bounded (batch caps below) and
// logs counts only — never names, messages or file contents.
'use strict';

const fs = require('fs');
const path = require('path');
const phase2 = require('./chat-phase2');

const MAX_CONVERSATIONS_PER_RUN = 200;
const MAX_ORPHANS_PER_RUN = 500;
const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

// When a closed chat's retention clock starts: the close stamp
// (closed_at, else the legacy resolved_at), falling back to the
// last message / creation time for legacy rows with no stamp.
function closedAtMs(row) {
  const raw = row && (row.closed_at || row.resolved_at
    || row.last_message_at || row.created_at);
  const ms = raw ? new Date(raw).getTime() : NaN;
  return Number.isFinite(ms) ? ms : null;
}

function isClosedRow(row) {
  const status = (row && row.status) || 'open';
  return status === 'closed' || status === 'resolved';
}

// runRetentionCleanup({ db, uploadDir, retentionDays, now })
//   -> { deleted, filesDeleted, orphansDeleted, skipped }
// Never throws: a DB without the tables yet (or a missing upload
// dir) is a logged no-op, because this runs on boot + daily timer.
async function runRetentionCleanup(options) {
  const opts = options || {};
  const db = opts.db;
  const uploadDir = opts.uploadDir;
  const days = Number(opts.retentionDays);
  const nowMs = opts.now ? new Date(opts.now).getTime() : Date.now();
  const result = { deleted: 0, filesDeleted: 0, orphansDeleted: 0, skipped: null };
  if (!db || typeof db.query !== 'function') { result.skipped = 'no-db'; return result; }
  if (!days || days <= 0) { result.skipped = 'forever'; return result; }
  const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000;

  let rows;
  try {
    [rows] = await db.query(
      'SELECT id, chat_identifier, visitor_key, ip_hash, blocked, status, '
      + 'closed_at, resolved_at, last_message_at, created_at '
      + "FROM chat_conversations WHERE status IN ('closed', 'resolved')");
  } catch (e) {
    // Unmigrated DB (no status/closed_at columns yet): nothing is
    // provably closed, so nothing is deleted.
    console.error('Chat service: retention cleanup skipped:', e && e.message);
    result.skipped = 'query-failed';
    return result;
  }
  const expired = (rows || [])
    .filter((row) => isClosedRow(row))
    .filter((row) => {
      const at = closedAtMs(row);
      return at !== null && at <= cutoffMs;
    })
    .slice(0, MAX_CONVERSATIONS_PER_RUN);

  for (const row of expired) {
    try {
      // Keep the block record before the conversation goes.
      if (Number(row.blocked || 0)) {
        try {
          await db.query(
            'INSERT INTO chat_blocked_visitors (visitor_key, ip_hash) VALUES (?, ?) '
            + 'ON DUPLICATE KEY UPDATE ip_hash = VALUES(ip_hash)',
            [row.visitor_key || row.chat_identifier || null, row.ip_hash || null]);
        } catch (e) { /* table not migrated yet — keep the chat instead */
          continue;
        }
      }
      let attachments = [];
      try {
        const [found] = await db.query(
          'SELECT attachment_name FROM chat_messages '
          + 'WHERE conversation_id = ? AND attachment_name IS NOT NULL',
          [row.id]);
        attachments = found || [];
      } catch (e) { attachments = []; }
      await db.query('DELETE FROM chat_messages WHERE conversation_id = ?', [row.id]);
      const [del] = await db.query(
        "DELETE FROM chat_conversations WHERE id = ? AND status IN ('closed', 'resolved')",
        [row.id]);
      if (!del || !Number(del.affectedRows || 0)) continue; // reopened mid-run
      result.deleted += 1;
      for (const att of attachments) {
        const name = att && att.attachment_name;
        if (!name || !phase2.STORED_NAME_RE.test(name) || !uploadDir) continue;
        try {
          await fs.promises.unlink(path.join(uploadDir, name));
          result.filesDeleted += 1;
        } catch (e) { /* already gone — the record is what matters */ }
      }
    } catch (e) {
      console.error('Chat service: retention delete failed for one chat:', e && e.message);
    }
  }

  // Orphan upload files: stored-name files no message references,
  // older than a day (never race an upload still being inserted).
  if (uploadDir) {
    try {
      const [referenced] = await db.query(
        'SELECT attachment_name FROM chat_messages WHERE attachment_name IS NOT NULL');
      const keep = new Set((referenced || [])
        .map((r) => r && r.attachment_name).filter(Boolean));
      const entries = await fs.promises.readdir(uploadDir, { withFileTypes: true });
      for (const entry of entries) {
        if (result.orphansDeleted >= MAX_ORPHANS_PER_RUN) break;
        if (!entry.isFile() || !phase2.STORED_NAME_RE.test(entry.name)) continue;
        if (keep.has(entry.name)) continue;
        const full = path.join(uploadDir, entry.name);
        try {
          const stat = await fs.promises.stat(full);
          if (nowMs - stat.mtimeMs < ORPHAN_MIN_AGE_MS) continue;
          await fs.promises.unlink(full);
          result.orphansDeleted += 1;
        } catch (e) { /* vanished mid-scan — fine */ }
      }
    } catch (e) {
      console.error('Chat service: orphan upload cleanup skipped:', e && e.message);
    }
  }

  console.log('Chat service: retention cleanup deleted ' + result.deleted
    + ' closed chat(s), ' + result.filesDeleted + ' uploaded file(s), '
    + result.orphansDeleted + ' orphan file(s).');
  return result;
}

module.exports = { runRetentionCleanup, closedAtMs, isClosedRow };
