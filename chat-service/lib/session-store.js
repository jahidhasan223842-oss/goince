// MySQL-backed express-session store (feat/chat-full-setup-phase-1).
//
// Console logins used to live in process memory, so every app
// restart (deploy STOP->START on delta) signed the admin out.
// Sessions now persist in chat_sessions in the chat service's OWN
// database, using mysql2 directly — no new dependency. If the DB is
// unreachable (or the table has not been created yet) the store
// falls back to an in-memory map so sign-in still works exactly as
// before; it never throws into a request.
'use strict';

const session = require('express-session');

class MysqlSessionStore extends session.Store {
  constructor(db) {
    super();
    this.db = db;
    this.memory = new Map(); // fallback: sid -> { data, expiresAt }
    this._lastPruneAt = 0;
    this._lastTouchAt = new Map(); // sid -> ms of last DB expiry write
  }

  _memoryGet(sid) {
    const row = this.memory.get(sid);
    if (!row) return null;
    if (row.expiresAt && row.expiresAt < Date.now()) { this.memory.delete(sid); return null; }
    return row.data;
  }

  get(sid, callback) {
    (async () => {
      try {
        const [rows] = await this.db.query(
          'SELECT data, expires_at FROM chat_sessions WHERE session_id = ?', [sid]);
        if (!rows.length) return callback(null, this._memoryGet(sid));
        const row = rows[0];
        if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
          await this.destroy(sid, () => {});
          return callback(null, null);
        }
        return callback(null, JSON.parse(row.data));
      } catch (e) {
        return callback(null, this._memoryGet(sid));
      }
    })();
  }

  set(sid, sess, callback) {
    const done = callback || (() => {});
    const maxAge = sess && sess.cookie && sess.cookie.maxAge ? sess.cookie.maxAge : 12 * 60 * 60 * 1000;
    const expiresAt = Date.now() + maxAge;
    let data;
    try { data = JSON.stringify(sess); } catch (e) { return done(e); }
    this.memory.set(sid, { data: JSON.parse(data), expiresAt });
    (async () => {
      try {
        // Opportunistic cleanup (audit): expired rows used to pile
        // up forever; prune at most once an hour, best-effort.
        if (Date.now() - this._lastPruneAt > 60 * 60 * 1000) {
          this._lastPruneAt = Date.now();
          await this.db.query(
            'DELETE FROM chat_sessions WHERE expires_at IS NOT NULL AND expires_at < NOW()')
            .catch(() => {});
          for (const [sid2, row] of this.memory) {
            if (row.expiresAt && row.expiresAt < Date.now()) this.memory.delete(sid2);
          }
        }
        await this.db.query(
          'INSERT INTO chat_sessions (session_id, data, expires_at) VALUES (?, ?, FROM_UNIXTIME(?)) '
          + 'ON DUPLICATE KEY UPDATE data = VALUES(data), expires_at = VALUES(expires_at)',
          [sid, data, Math.floor(expiresAt / 1000)]);
      } catch (e) { /* memory fallback already holds it */ }
      done();
    })();
  }

  destroy(sid, callback) {
    const done = callback || (() => {});
    this.memory.delete(sid);
    (async () => {
      try {
        await this.db.query('DELETE FROM chat_sessions WHERE session_id = ?', [sid]);
      } catch (e) { /* already gone from memory */ }
      done();
    })();
  }

  touch(sid, sess, callback) {
    // Refresh expiry only; set() already keeps data current.
    // fix/process-cause: rolling sessions touch on EVERY
    // request, so console/widget polling wrote the session row
    // every few seconds per agent. The expiry is 12h — writing
    // it at most once per 5 minutes per session keeps the
    // rolling behaviour and drops ~99% of those writes.
    const done = callback || (() => {});
    const now = Date.now();
    if (now - (this._lastTouchAt.get(sid) || 0) < 5 * 60 * 1000) return done();
    this._lastTouchAt.set(sid, now);
    if (this._lastTouchAt.size > 1000) {
      for (const [k, t] of this._lastTouchAt) {
        if (now - t >= 5 * 60 * 1000) this._lastTouchAt.delete(k);
      }
    }
    this.set(sid, sess, done);
  }
}

module.exports = { MysqlSessionStore };
