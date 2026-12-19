// Guarded schema upgrades for the chat service's OWN database.
//
// The service never ran boot migrations before (sql/schema.sql was
// imported once by hand in phpMyAdmin), so new columns need a safe
// path: one statement at a time, each in its own try/catch — a
// failure (old server, missing privilege) is logged and the service
// keeps running on the columns it has; the code paths that use the
// new columns have their own fallbacks.
//
// fix/chat-join-lock: the statements below are written with
// ADD COLUMN IF NOT EXISTS, which is MariaDB-only syntax — MySQL 8
// rejects it, so on a MySQL host every ALTER silently failed, the
// joined_* columns never appeared, and Join could never land (the
// button just stayed, no error). ensureChatSchema therefore checks
// INFORMATION_SCHEMA first (the shop's proven pattern) and runs a
// plain ADD COLUMN only for columns that are really missing, which
// works on both MySQL 8 and MariaDB.
//
// fix/chat-emoji-voice-preview-live-time: EMOJI became "?" because
// no CREATE TABLE ever named a charset, so the live tables inherited
// the database default (utf8mb3/latin1 on the host) while the pool
// connection is utf8mb4 — MySQL silently replaced every 4-byte
// character (emoji) with "?" on insert. ensureUtf8mb4 below probes
// INFORMATION_SCHEMA and CONVERTs every chat table that is not
// already utf8mb4. Existing "?" rows cannot be recovered; new emoji
// round-trip. CONVERT is idempotent here (only non-utf8mb4 tables
// are touched) and each table is guarded separately.
//
// Columns added here (also present in sql/schema.sql for fresh
// installs):
//   chat_conversations.status    VARCHAR(20) NOT NULL DEFAULT 'open'
//     — 'open' | 'closed' (legacy 'resolved' rows count as closed).
//     Either side can close; an agent can explicitly reopen from
//     History, otherwise the customer starts a new conversation
//     (visitor_key links them).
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
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_settings ADD COLUMN IF NOT EXISTS setting_value TEXT NULL",
  'CREATE TABLE IF NOT EXISTS chat_quick_replies ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'title VARCHAR(120) NOT NULL DEFAULT \'\', '
    + 'body TEXT NULL, '
    + 'sort_order INT NOT NULL DEFAULT 0, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS title VARCHAR(120) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS body TEXT NULL",
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0",
  // Persistent console sessions (restarts must not sign admin out).
  'CREATE TABLE IF NOT EXISTS chat_sessions ('
    + 'session_id VARCHAR(128) NOT NULL PRIMARY KEY, '
    + 'data TEXT NULL, '
    + 'expires_at DATETIME NULL DEFAULT NULL) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS data TEXT NULL",
  "ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS expires_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'open'",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS last_page VARCHAR(255) NULL DEFAULT NULL",
  'CREATE TABLE IF NOT EXISTS chat_admin_users ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'email VARCHAR(255) NOT NULL, '
    + 'password VARCHAR(255) NOT NULL, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS email VARCHAR(255) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS password VARCHAR(255) NOT NULL DEFAULT ''",
  // feat/chat-full-setup-phase-2: attachments on messages (stored
  // file name is unguessable; original name/type/size for display).
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_name VARCHAR(255) NULL DEFAULT NULL",
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_type VARCHAR(100) NULL DEFAULT NULL",
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_size INT NULL DEFAULT NULL",
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_original VARCHAR(255) NULL DEFAULT NULL",
  // Customer context (device/browser from the UA the widget request
  // carries; country/city + signed-in customer + recent orders only
  // from a shop-signed token — see lib/chat-phase2.js).
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS user_agent VARCHAR(500) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS device VARCHAR(100) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS browser VARCHAR(100) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS country VARCHAR(100) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS city VARCHAR(100) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS page_title VARCHAR(255) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS referrer VARCHAR(500) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS visit_count INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS first_seen_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS shop_user_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS shop_customer_name VARCHAR(255) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS shop_context_json TEXT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS shop_context_at DATETIME NULL DEFAULT NULL",
  // CSAT (one thumbs up/down per conversation, after resolve) and
  // the resolve stamp the stats page counts from.
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS csat_rating TINYINT NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS csat_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS resolved_at DATETIME NULL DEFAULT NULL",
  // Owner-written FAQ shown on the widget home. May already exist
  // with unknown columns on a live DB (the chat_quick_replies
  // lesson), so create IF NOT EXISTS + guarded column adds.
  'CREATE TABLE IF NOT EXISTS chat_faqs ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'question VARCHAR(255) NOT NULL DEFAULT \'\', '
    + 'answer TEXT NULL, '
    + 'sort_order INT NOT NULL DEFAULT 0, '
    + 'enabled TINYINT(1) NOT NULL DEFAULT 1, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_faqs ADD COLUMN IF NOT EXISTS question VARCHAR(255) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_faqs ADD COLUMN IF NOT EXISTS answer TEXT NULL",
  "ALTER TABLE chat_faqs ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_faqs ADD COLUMN IF NOT EXISTS enabled TINYINT(1) NOT NULL DEFAULT 1",
  // feat/chat-full-setup-phase-3: away-alert throttle stamp (one
  // alert email per conversation per 15 minutes, persisted so a
  // LiteSpeed restart cannot reset the throttle and spam the owner).
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS last_alert_at DATETIME NULL DEFAULT NULL",
  // feat/chat-agents-join-sounds-video: multiple agents. The old
  // single Chat Login row becomes the owner agent (shop_managed) —
  // flagged in code on first read (lib/chat-agents.js), because a
  // guarded ALTER cannot tell the legacy row from a new agent.
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS is_active TINYINT(1) NOT NULL DEFAULT 1",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS is_owner TINYINT(1) NOT NULL DEFAULT 0",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS shop_managed TINYINT(1) NOT NULL DEFAULT 0",
  // Join/claim: who joined this chat (agent row id when there is
  // one, plus a stable key + name snapshot so shop sign-ins and
  // deleted agents still display honestly).
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS joined_agent_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS joined_agent_key VARCHAR(190) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS joined_by_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS joined_at DATETIME NULL DEFAULT NULL",
  // Sender snapshot on messages + join/leave/takeover system events
  // (event_type set only on those internal events; the widget and
  // email transcript filter them out).
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS sender_agent_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS sender_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS event_type VARCHAR(50) NULL DEFAULT NULL",
  // Owner-uploaded alert sounds (files live in chat-uploads/sounds/).
  'CREATE TABLE IF NOT EXISTS chat_sounds ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'name VARCHAR(120) NOT NULL DEFAULT \'\', '
    + 'stored_name VARCHAR(80) NOT NULL DEFAULT \'\', '
    + 'mime VARCHAR(100) NOT NULL DEFAULT \'\', '
    + 'size INT NOT NULL DEFAULT 0, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_sounds ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_sounds ADD COLUMN IF NOT EXISTS stored_name VARCHAR(80) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_sounds ADD COLUMN IF NOT EXISTS mime VARCHAR(100) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_sounds ADD COLUMN IF NOT EXISTS size INT NOT NULL DEFAULT 0",
  // feat/chat-close-both-sides: close from both sides + remembered
  // visitor profile. visitor_key links every conversation of one
  // visitor (the goince_chat_id cookie value); each conversation
  // keeps its own unique chat_identifier. closed_by/closed_at/
  // closed_by_name record who closed it. chat_visitor_profiles is
  // the remembered name/phone/email + profile_asked (asked at most
  // once per visitor, skip included). May already exist with
  // unknown columns on a live DB, so create IF NOT EXISTS + guarded
  // column adds, like chat_quick_replies.
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS visitor_key VARCHAR(64) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS closed_by VARCHAR(20) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS closed_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS closed_by_name VARCHAR(120) NULL DEFAULT NULL",
  'CREATE TABLE IF NOT EXISTS chat_visitor_profiles ('
    + 'visitor_key VARCHAR(64) NOT NULL PRIMARY KEY, '
    + 'customer_name VARCHAR(255) NULL DEFAULT NULL, '
    + 'customer_phone VARCHAR(32) NULL DEFAULT NULL, '
    + 'customer_email VARCHAR(254) NULL DEFAULT NULL, '
    + 'profile_asked TINYINT(1) NOT NULL DEFAULT 0, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_visitor_profiles ADD COLUMN IF NOT EXISTS customer_name VARCHAR(255) NULL DEFAULT NULL",
  "ALTER TABLE chat_visitor_profiles ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(32) NULL DEFAULT NULL",
  "ALTER TABLE chat_visitor_profiles ADD COLUMN IF NOT EXISTS customer_email VARCHAR(254) NULL DEFAULT NULL",
  "ALTER TABLE chat_visitor_profiles ADD COLUMN IF NOT EXISTS profile_asked TINYINT(1) NOT NULL DEFAULT 0",
  // Audit/completion build: CSAT comment (optional words with the
  // thumbs rating) + visitor language/timezone context reported by
  // the widget (display-only, like device/browser).
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS csat_comment VARCHAR(500) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS visitor_language VARCHAR(35) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS visitor_timezone VARCHAR(64) NULL DEFAULT NULL",
  // Console redesign (feat/chat-console-redesign): ISO country code
  // for the flag avatar (name alone cannot make a flag), the
  // visited-pages trail JSON (shop paths + titles only, capped in
  // code), and the agent avatar photo file name (chat-uploads/
  // avatars/, sniffed image, unguessable stored name).
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS country_code VARCHAR(2) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS visited_pages_json TEXT NULL",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS avatar_name VARCHAR(80) NULL DEFAULT NULL",
  // feat/chat-batch2 live current page: the shop page the customer
  // is on RIGHT NOW (widget reports path + title on navigation and
  // on a heartbeat; path only, never a query string) + when it was
  // reported, so the console can show "Now viewing: ..." live with
  // an honest freshness label. last_page/page_title stay as the
  // older last-known fields and are kept in sync.
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS current_page VARCHAR(255) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS current_page_title VARCHAR(255) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS current_page_at DATETIME NULL DEFAULT NULL",
  // feat/chat-batch3 auto-clear: block records that outlive their
  // conversation. Retention deletes old closed chats, but a blocked
  // visitor stays blocked — the retention job copies visitor_key +
  // ip_hash here before deleting, and the block check consults
  // this table too. May already exist with unknown columns on a
  // live DB, so create IF NOT EXISTS + guarded column adds.
  'CREATE TABLE IF NOT EXISTS chat_blocked_visitors ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'visitor_key VARCHAR(64) NULL DEFAULT NULL, '
    + 'ip_hash VARCHAR(64) NULL DEFAULT NULL, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'UNIQUE KEY uniq_visitor_key (visitor_key), '
    + 'KEY idx_ip_hash (ip_hash)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_blocked_visitors ADD COLUMN IF NOT EXISTS visitor_key VARCHAR(64) NULL DEFAULT NULL",
  "ALTER TABLE chat_blocked_visitors ADD COLUMN IF NOT EXISTS ip_hash VARCHAR(64) NULL DEFAULT NULL",
  // feat/chat-2fa-logo: per-agent two-factor authentication
  // (lib/chat-two-factor.js), same columns as the shop admins
  // table. Branding (logo + brand name) needs no column — it
  // lives in chat_settings config + chat-uploads/branding/.
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS two_factor_secret VARCHAR(64) NULL DEFAULT NULL",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS two_factor_enabled TINYINT(1) NOT NULL DEFAULT 0",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS two_factor_backup_codes TEXT NULL",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS two_factor_failed_attempts INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS two_factor_locked_until DATETIME NULL DEFAULT NULL",
  // feat/chat-account-identity: the signed-in shop customer's
  // profile-photo PATH (/uploads/... on the shop origin, validated
  // in lib/chat-phase2.js), carried by the shop-signed context
  // token next to shop_customer_name so the console can show the
  // account photo. Relative path only — never a full URL.
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS shop_customer_photo_url VARCHAR(255) NULL DEFAULT NULL",
  // feat/chat-auto-reply: automatic replies before an agent joins.
  // human_requested = customer tapped Human Support (or the bot
  // failed twice, or an agent left) — the console ring sounds and
  // the row turns amber until an agent joins. bot_failures counts
  // consecutive unanswered bot attempts (2 = auto-escalate).
  // bot_handled = the bot answered (or showed the fallback for)
  // the customer's latest message, so the ring stays silent.
  // Bot messages themselves are chat_messages rows with
  // sender='bot' (sender_name = the owner's bot name snapshot).
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS human_requested TINYINT(1) NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS human_requested_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS bot_failures INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS bot_handled TINYINT(1) NOT NULL DEFAULT 0",
  // feat/chat-transfer-panel-close: transfer ring flag. Set to the
  // receiving agent's identity key when a chat is transferred to
  // them; their console rings (alerts-script) until they open the
  // thread, which clears it. The ring decision also requires the
  // chat to still be joined by that same agent, so a stale flag
  // (takeover / leave / close / reopen) can never ring wrongly.
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS transfer_pending_agent_key VARCHAR(190) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS transfer_pending_at DATETIME NULL DEFAULT NULL",
  // feat/chat-tawk-parity1 (tawk.to parity PR 1): Departments,
  // Triggers, Shortcuts, Ticketing. New tables may already exist
  // with unknown columns on a live DB, so create IF NOT EXISTS +
  // guarded column adds, like chat_quick_replies. Department name
  // is snapshotted on the conversation/ticket so a renamed or
  // deleted department still displays honestly.
  'CREATE TABLE IF NOT EXISTS chat_departments ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'name VARCHAR(80) NOT NULL DEFAULT \'\', '
    + 'enabled TINYINT(1) NOT NULL DEFAULT 1, '
    + 'sort_order INT NOT NULL DEFAULT 0, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_departments ADD COLUMN IF NOT EXISTS name VARCHAR(80) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_departments ADD COLUMN IF NOT EXISTS enabled TINYINT(1) NOT NULL DEFAULT 1",
  "ALTER TABLE chat_departments ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0",
  'CREATE TABLE IF NOT EXISTS chat_department_agents ('
    + 'department_id INT NOT NULL, '
    + 'agent_id INT NOT NULL, '
    + 'PRIMARY KEY (department_id, agent_id), '
    + 'KEY idx_agent_id (agent_id)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_department_agents ADD COLUMN IF NOT EXISTS department_id INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_department_agents ADD COLUMN IF NOT EXISTS agent_id INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS department_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS department_name VARCHAR(80) NULL DEFAULT NULL",
  // Shortcuts: the /keyword typed in the composer for a canned reply.
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS shortcut VARCHAR(40) NULL DEFAULT NULL",
  'CREATE TABLE IF NOT EXISTS chat_triggers ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'name VARCHAR(80) NOT NULL DEFAULT \'\', '
    + 'condition_type VARCHAR(40) NOT NULL DEFAULT \'\', '
    + 'condition_value VARCHAR(200) NOT NULL DEFAULT \'\', '
    + 'message TEXT NULL, '
    + 'enabled TINYINT(1) NOT NULL DEFAULT 1, '
    + 'sort_order INT NOT NULL DEFAULT 0, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_triggers ADD COLUMN IF NOT EXISTS name VARCHAR(80) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_triggers ADD COLUMN IF NOT EXISTS condition_type VARCHAR(40) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_triggers ADD COLUMN IF NOT EXISTS condition_value VARCHAR(200) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_triggers ADD COLUMN IF NOT EXISTS message TEXT NULL",
  "ALTER TABLE chat_triggers ADD COLUMN IF NOT EXISTS enabled TINYINT(1) NOT NULL DEFAULT 1",
  "ALTER TABLE chat_triggers ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0",
  // Tickets: offline/away messages and closed chats become
  // tickets with priority / assignee / status. conversation_id
  // links back to the chat (reply goes through the chat, or by
  // email when the chat is closed). source: 'offline' (auto,
  // message arrived while away) | 'chat' (converted by an agent).
  'CREATE TABLE IF NOT EXISTS chat_tickets ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'conversation_id INT NULL DEFAULT NULL, '
    + 'subject VARCHAR(255) NOT NULL DEFAULT \'\', '
    + 'customer_name VARCHAR(255) NULL DEFAULT NULL, '
    + 'customer_phone VARCHAR(32) NULL DEFAULT NULL, '
    + 'customer_email VARCHAR(254) NULL DEFAULT NULL, '
    + 'priority VARCHAR(20) NOT NULL DEFAULT \'normal\', '
    + 'status VARCHAR(20) NOT NULL DEFAULT \'open\', '
    + 'assignee_agent_id INT NULL DEFAULT NULL, '
    + 'assignee_name VARCHAR(120) NULL DEFAULT NULL, '
    + 'department_id INT NULL DEFAULT NULL, '
    + 'department_name VARCHAR(80) NULL DEFAULT NULL, '
    + 'source VARCHAR(20) NOT NULL DEFAULT \'chat\', '
    + 'created_by_name VARCHAR(120) NULL DEFAULT NULL, '
    + 'resolved_at DATETIME NULL DEFAULT NULL, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, '
    + 'KEY idx_conversation_id (conversation_id), '
    + 'KEY idx_status (status)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS conversation_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS subject VARCHAR(255) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS customer_name VARCHAR(255) NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS customer_phone VARCHAR(32) NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS customer_email VARCHAR(254) NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS priority VARCHAR(20) NOT NULL DEFAULT 'normal'",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'open'",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS assignee_agent_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS assignee_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS department_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS department_name VARCHAR(80) NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'chat'",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS resolved_at DATETIME NULL DEFAULT NULL",
  'CREATE TABLE IF NOT EXISTS chat_ticket_replies ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'ticket_id INT NOT NULL, '
    + 'agent_name VARCHAR(120) NULL DEFAULT NULL, '
    + 'channel VARCHAR(20) NOT NULL DEFAULT \'chat\', '
    + 'body TEXT NULL, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'KEY idx_ticket_id (ticket_id)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_ticket_replies ADD COLUMN IF NOT EXISTS ticket_id INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_ticket_replies ADD COLUMN IF NOT EXISTS agent_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_ticket_replies ADD COLUMN IF NOT EXISTS channel VARCHAR(20) NOT NULL DEFAULT 'chat'",
  "ALTER TABLE chat_ticket_replies ADD COLUMN IF NOT EXISTS body TEXT NULL",
  // feat/chat-tawk-parity2 (tawk.to parity PR 2): Knowledge Base
  // articles, Contacts notes/tags, agent-to-agent messages.
  // Visitors + widget settings need no table (in-memory presence +
  // chat_settings config). New tables may already exist with
  // unknown columns on a live DB, so create IF NOT EXISTS +
  // guarded column adds, like chat_quick_replies.
  'CREATE TABLE IF NOT EXISTS chat_kb_articles ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'title VARCHAR(160) NOT NULL DEFAULT \'\', '
    + 'category VARCHAR(80) NOT NULL DEFAULT \'General\', '
    + 'body TEXT NULL, '
    + 'published TINYINT(1) NOT NULL DEFAULT 1, '
    + 'sort_order INT NOT NULL DEFAULT 0, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_kb_articles ADD COLUMN IF NOT EXISTS title VARCHAR(160) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_kb_articles ADD COLUMN IF NOT EXISTS category VARCHAR(80) NOT NULL DEFAULT 'General'",
  "ALTER TABLE chat_kb_articles ADD COLUMN IF NOT EXISTS body TEXT NULL",
  "ALTER TABLE chat_kb_articles ADD COLUMN IF NOT EXISTS published TINYINT(1) NOT NULL DEFAULT 1",
  "ALTER TABLE chat_kb_articles ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0",
  // Contacts CRM: owner notes/tags per grouped customer. The
  // contact_key is derived from conversations (user:/phone:/
  // email:/visitor:/chat:) — see lib/chat-tawk.js.
  'CREATE TABLE IF NOT EXISTS chat_contacts ('
    + 'contact_key VARCHAR(190) NOT NULL PRIMARY KEY, '
    + 'notes TEXT NULL, '
    + 'tags VARCHAR(500) NULL DEFAULT NULL, '
    + 'updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_contacts ADD COLUMN IF NOT EXISTS notes TEXT NULL",
  "ALTER TABLE chat_contacts ADD COLUMN IF NOT EXISTS tags VARCHAR(500) NULL DEFAULT NULL",
  // Agent-to-agent internal chat: identity keys (agent:<id> /
  // shop:<email>) + name snapshots, read stamp for unread badges.
  // Completely separate from customer chats.
  'CREATE TABLE IF NOT EXISTS chat_agent_messages ('
    + 'id INT AUTO_INCREMENT PRIMARY KEY, '
    + 'from_key VARCHAR(190) NOT NULL DEFAULT \'\', '
    + 'from_name VARCHAR(120) NULL DEFAULT NULL, '
    + 'to_key VARCHAR(190) NOT NULL DEFAULT \'\', '
    + 'to_name VARCHAR(120) NULL DEFAULT NULL, '
    + 'body TEXT NULL, '
    + 'read_at DATETIME NULL DEFAULT NULL, '
    + 'created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, '
    + 'KEY idx_to_key (to_key), '
    + 'KEY idx_from_key (from_key)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
  "ALTER TABLE chat_agent_messages ADD COLUMN IF NOT EXISTS from_key VARCHAR(190) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_agent_messages ADD COLUMN IF NOT EXISTS from_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_agent_messages ADD COLUMN IF NOT EXISTS to_key VARCHAR(190) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_agent_messages ADD COLUMN IF NOT EXISTS to_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_agent_messages ADD COLUMN IF NOT EXISTS body TEXT NULL",
  "ALTER TABLE chat_agent_messages ADD COLUMN IF NOT EXISTS read_at DATETIME NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_bans (id INT AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(20) NOT NULL DEFAULT 'visitor', value VARCHAR(190) NOT NULL DEFAULT '', label VARCHAR(190) NULL DEFAULT NULL, created_by VARCHAR(120) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_ban (kind, value)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_bans ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'visitor'",
  "ALTER TABLE chat_bans ADD COLUMN IF NOT EXISTS value VARCHAR(190) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_bans ADD COLUMN IF NOT EXISTS label VARCHAR(190) NULL DEFAULT NULL",
  "ALTER TABLE chat_bans ADD COLUMN IF NOT EXISTS created_by VARCHAR(120) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_agent_invites (id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(254) NOT NULL DEFAULT '', code_hash VARCHAR(128) NOT NULL DEFAULT '', role VARCHAR(20) NOT NULL DEFAULT 'agent', expires_at DATETIME NULL DEFAULT NULL, used_at DATETIME NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_agent_invites ADD COLUMN IF NOT EXISTS email VARCHAR(254) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_agent_invites ADD COLUMN IF NOT EXISTS code_hash VARCHAR(128) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_agent_invites ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'agent'",
  "ALTER TABLE chat_agent_invites ADD COLUMN IF NOT EXISTS expires_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_agent_invites ADD COLUMN IF NOT EXISTS used_at DATETIME NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_kb_events (id INT AUTO_INCREMENT PRIMARY KEY, article_id INT NULL DEFAULT NULL, kind VARCHAR(20) NOT NULL DEFAULT 'view', query VARCHAR(190) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, KEY idx_kind (kind)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_kb_events ADD COLUMN IF NOT EXISTS article_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_kb_events ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'view'",
  "ALTER TABLE chat_kb_events ADD COLUMN IF NOT EXISTS query VARCHAR(190) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_contact_attributes (contact_key VARCHAR(190) NOT NULL, attr_key VARCHAR(40) NOT NULL, value VARCHAR(500) NULL DEFAULT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (contact_key, attr_key)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_contact_attributes ADD COLUMN IF NOT EXISTS value VARCHAR(500) NULL DEFAULT NULL",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT \'agent\'",
  "CREATE TABLE IF NOT EXISTS chat_deals (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(190) NOT NULL DEFAULT '', stage VARCHAR(60) NOT NULL DEFAULT 'New', value DECIMAL(12,2) NOT NULL DEFAULT 0, contact_key VARCHAR(190) NULL DEFAULT NULL, conversation_id INT NULL DEFAULT NULL, assigned_name VARCHAR(120) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_deals ADD COLUMN IF NOT EXISTS title VARCHAR(190) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_deals ADD COLUMN IF NOT EXISTS stage VARCHAR(60) NOT NULL DEFAULT 'New'",
  "ALTER TABLE chat_deals ADD COLUMN IF NOT EXISTS value DECIMAL(12,2) NOT NULL DEFAULT 0",
  "ALTER TABLE chat_deals ADD COLUMN IF NOT EXISTS contact_key VARCHAR(190) NULL DEFAULT NULL",
  "ALTER TABLE chat_deals ADD COLUMN IF NOT EXISTS conversation_id INT NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_activities (id INT AUTO_INCREMENT PRIMARY KEY, contact_key VARCHAR(190) NULL DEFAULT NULL, conversation_id INT NULL DEFAULT NULL, type VARCHAR(20) NOT NULL DEFAULT 'task', title VARCHAR(255) NOT NULL DEFAULT '', due_at DATETIME NULL DEFAULT NULL, done TINYINT(1) NOT NULL DEFAULT 0, assigned_key VARCHAR(190) NULL DEFAULT NULL, assigned_name VARCHAR(120) NULL DEFAULT NULL, created_by VARCHAR(120) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_activities ADD COLUMN IF NOT EXISTS type VARCHAR(20) NOT NULL DEFAULT 'task'",
  "ALTER TABLE chat_activities ADD COLUMN IF NOT EXISTS title VARCHAR(255) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_activities ADD COLUMN IF NOT EXISTS due_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_activities ADD COLUMN IF NOT EXISTS done TINYINT(1) NOT NULL DEFAULT 0",
  "CREATE TABLE IF NOT EXISTS chat_feedback (id INT AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(20) NOT NULL DEFAULT 'idea', title VARCHAR(190) NOT NULL DEFAULT '', body TEXT NULL, author_name VARCHAR(120) NULL DEFAULT NULL, status VARCHAR(30) NOT NULL DEFAULT 'open', votes INT NOT NULL DEFAULT 0, published TINYINT(1) NOT NULL DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_feedback ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'idea'",
  "ALTER TABLE chat_feedback ADD COLUMN IF NOT EXISTS title VARCHAR(190) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_feedback ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'open'",
  "ALTER TABLE chat_feedback ADD COLUMN IF NOT EXISTS votes INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_feedback ADD COLUMN IF NOT EXISTS published TINYINT(1) NOT NULL DEFAULT 1",
  "CREATE TABLE IF NOT EXISTS chat_feedback_votes (feedback_id INT NOT NULL, voter_key VARCHAR(190) NOT NULL, PRIMARY KEY (feedback_id, voter_key)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "CREATE TABLE IF NOT EXISTS chat_automations (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160) NOT NULL DEFAULT '', event VARCHAR(40) NOT NULL DEFAULT 'new_chat', condition_type VARCHAR(40) NOT NULL DEFAULT 'none', condition_value VARCHAR(190) NULL DEFAULT NULL, action_type VARCHAR(40) NOT NULL DEFAULT 'add_tag', action_value TEXT NULL, enabled TINYINT(1) NOT NULL DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_automations ADD COLUMN IF NOT EXISTS name VARCHAR(160) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_automations ADD COLUMN IF NOT EXISTS event VARCHAR(40) NOT NULL DEFAULT 'new_chat'",
  "ALTER TABLE chat_automations ADD COLUMN IF NOT EXISTS condition_type VARCHAR(40) NOT NULL DEFAULT 'none'",
  "ALTER TABLE chat_automations ADD COLUMN IF NOT EXISTS action_type VARCHAR(40) NOT NULL DEFAULT 'add_tag'",
  "ALTER TABLE chat_automations ADD COLUMN IF NOT EXISTS enabled TINYINT(1) NOT NULL DEFAULT 1",
  "CREATE TABLE IF NOT EXISTS chat_automation_runs (id INT AUTO_INCREMENT PRIMARY KEY, automation_id INT NOT NULL DEFAULT 0, conversation_id INT NULL DEFAULT NULL, result VARCHAR(255) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, KEY idx_auto (automation_id)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_automation_runs ADD COLUMN IF NOT EXISTS result VARCHAR(255) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_organizations (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(160) NOT NULL DEFAULT '', domain VARCHAR(190) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_organizations ADD COLUMN IF NOT EXISTS name VARCHAR(160) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_organizations ADD COLUMN IF NOT EXISTS domain VARCHAR(190) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_segments (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL DEFAULT '', tag VARCHAR(60) NULL DEFAULT NULL, country VARCHAR(80) NULL DEFAULT NULL, last_chat_days INT NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_segments ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_segments ADD COLUMN IF NOT EXISTS tag VARCHAR(60) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_webhooks (id INT AUTO_INCREMENT PRIMARY KEY, url VARCHAR(500) NOT NULL DEFAULT '', secret VARCHAR(128) NULL DEFAULT NULL, events VARCHAR(255) NOT NULL DEFAULT 'chat_started', enabled TINYINT(1) NOT NULL DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_webhooks ADD COLUMN IF NOT EXISTS url VARCHAR(500) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_webhooks ADD COLUMN IF NOT EXISTS events VARCHAR(255) NOT NULL DEFAULT 'chat_started'",
  "ALTER TABLE chat_webhooks ADD COLUMN IF NOT EXISTS enabled TINYINT(1) NOT NULL DEFAULT 1",
  "CREATE TABLE IF NOT EXISTS chat_api_keys (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL DEFAULT '', key_hash VARCHAR(128) NOT NULL DEFAULT '', prefix VARCHAR(20) NULL DEFAULT NULL, last_used_at DATETIME NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_api_keys ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_api_keys ADD COLUMN IF NOT EXISTS key_hash VARCHAR(128) NOT NULL DEFAULT ''",
  "CREATE TABLE IF NOT EXISTS chat_widget_profiles (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL DEFAULT '', theme VARCHAR(30) NOT NULL DEFAULT 'neon', color VARCHAR(20) NULL DEFAULT NULL, position VARCHAR(10) NOT NULL DEFAULT 'right', language VARCHAR(5) NOT NULL DEFAULT 'en', greeting VARCHAR(500) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_widget_profiles ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_widget_profiles ADD COLUMN IF NOT EXISTS theme VARCHAR(30) NOT NULL DEFAULT 'neon'",
  "CREATE TABLE IF NOT EXISTS chat_bookings (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NULL DEFAULT NULL, phone VARCHAR(30) NULL DEFAULT NULL, email VARCHAR(254) NULL DEFAULT NULL, booking_date VARCHAR(20) NOT NULL DEFAULT '', booking_time VARCHAR(20) NOT NULL DEFAULT '', note VARCHAR(500) NULL DEFAULT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_bookings ADD COLUMN IF NOT EXISTS booking_date VARCHAR(20) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_bookings ADD COLUMN IF NOT EXISTS booking_time VARCHAR(20) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_bookings ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'pending'",
  "ALTER TABLE chat_contacts ADD COLUMN IF NOT EXISTS organization VARCHAR(160) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_agent_aliases (id INT AUTO_INCREMENT PRIMARY KEY, agent_key VARCHAR(190) NOT NULL DEFAULT '', name VARCHAR(120) NOT NULL DEFAULT '', photo_name VARCHAR(80) NULL DEFAULT NULL, job_title VARCHAR(120) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_agent_aliases ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT ''",
  "ALTER TABLE chat_agent_aliases ADD COLUMN IF NOT EXISTS job_title VARCHAR(120) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_notification_prefs (agent_key VARCHAR(190) NOT NULL, event VARCHAR(40) NOT NULL, sound TINYINT(1) NOT NULL DEFAULT 1, preview TINYINT(1) NOT NULL DEFAULT 1, volume INT NOT NULL DEFAULT 80, repeat_count INT NOT NULL DEFAULT 1, desktop TINYINT(1) NOT NULL DEFAULT 0, email TINYINT(1) NOT NULL DEFAULT 0, PRIMARY KEY (agent_key, event)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_notification_prefs ADD COLUMN IF NOT EXISTS sound TINYINT(1) NOT NULL DEFAULT 1",
  "ALTER TABLE chat_notification_prefs ADD COLUMN IF NOT EXISTS preview TINYINT(1) NOT NULL DEFAULT 1",
  "CREATE TABLE IF NOT EXISTS chat_agent_groups (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL DEFAULT '', created_by VARCHAR(190) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_agent_groups ADD COLUMN IF NOT EXISTS name VARCHAR(120) NOT NULL DEFAULT ''",
  "CREATE TABLE IF NOT EXISTS chat_agent_group_members (group_id INT NOT NULL, agent_key VARCHAR(190) NOT NULL, agent_name VARCHAR(120) NULL DEFAULT NULL, last_read_id INT NOT NULL DEFAULT 0, PRIMARY KEY (group_id, agent_key)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_agent_group_members ADD COLUMN IF NOT EXISTS agent_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_agent_group_members ADD COLUMN IF NOT EXISTS last_read_id INT NOT NULL DEFAULT 0",
  "CREATE TABLE IF NOT EXISTS chat_agent_group_messages (id INT AUTO_INCREMENT PRIMARY KEY, group_id INT NOT NULL, sender_key VARCHAR(190) NOT NULL DEFAULT '', sender_name VARCHAR(120) NULL DEFAULT NULL, message TEXT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_agent_group_messages ADD COLUMN IF NOT EXISTS message TEXT NULL",
  "ALTER TABLE chat_agent_group_messages ADD COLUMN IF NOT EXISTS sender_name VARCHAR(120) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_custom_tabs (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(80) NOT NULL DEFAULT '', kind VARCHAR(20) NOT NULL DEFAULT 'text', url VARCHAR(500) NULL DEFAULT NULL, body TEXT NULL, enabled TINYINT(1) NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_custom_tabs ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'text'",
  "ALTER TABLE chat_custom_tabs ADD COLUMN IF NOT EXISTS enabled TINYINT(1) NOT NULL DEFAULT 1",
  "CREATE TABLE IF NOT EXISTS chat_kb_feedback (id INT AUTO_INCREMENT PRIMARY KEY, article_id INT NOT NULL, helpful TINYINT(1) NOT NULL DEFAULT 1, voter_key VARCHAR(80) NOT NULL DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_kb_feedback ADD COLUMN IF NOT EXISTS helpful TINYINT(1) NOT NULL DEFAULT 1",
  "CREATE TABLE IF NOT EXISTS chat_calls (id INT AUTO_INCREMENT PRIMARY KEY, conversation_id INT NOT NULL, kind VARCHAR(20) NOT NULL DEFAULT 'voice', status VARCHAR(20) NOT NULL DEFAULT 'ringing', started_by VARCHAR(20) NOT NULL DEFAULT 'agent', started_by_name VARCHAR(120) NULL DEFAULT NULL, started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, answered_at DATETIME NULL DEFAULT NULL, ended_at DATETIME NULL DEFAULT NULL, duration_seconds INT NOT NULL DEFAULT 0) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_calls ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'voice'",
  "ALTER TABLE chat_calls ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ringing'",
  "ALTER TABLE chat_calls ADD COLUMN IF NOT EXISTS duration_seconds INT NOT NULL DEFAULT 0",
  "CREATE TABLE IF NOT EXISTS chat_call_signals (id INT AUTO_INCREMENT PRIMARY KEY, call_id INT NOT NULL, sender VARCHAR(20) NOT NULL DEFAULT 'agent', signal_type VARCHAR(20) NOT NULL DEFAULT 'ice', payload TEXT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_call_signals ADD COLUMN IF NOT EXISTS signal_type VARCHAR(20) NOT NULL DEFAULT 'ice'",
  "ALTER TABLE chat_call_signals ADD COLUMN IF NOT EXISTS payload TEXT NULL",
  "ALTER TABLE chat_kb_articles ADD COLUMN IF NOT EXISTS is_private TINYINT(1) NOT NULL DEFAULT 0",
  "ALTER TABLE chat_tickets ADD COLUMN IF NOT EXISTS custom_fields TEXT NULL",
  "ALTER TABLE chat_quick_replies ADD COLUMN IF NOT EXISTS category VARCHAR(80) NULL DEFAULT NULL",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS agent_status VARCHAR(20) NOT NULL DEFAULT 'online'",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS max_chats INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS deleted_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS spam TINYINT(1) NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS joined_alias_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_admin_users ADD COLUMN IF NOT EXISTS job_title VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_contacts ADD COLUMN IF NOT EXISTS merged_into VARCHAR(190) NULL DEFAULT NULL",
  // feat/chat-improvements: CSAT reason chip key (fixed keys in
  // lib/chat-improvements.js) + scheduled follow-up messages an
  // agent parks for later (sent by the minute sweep in server.js;
  // cancelled/failed rows keep their reason, never auto-reopen a
  // closed chat). Callback requests reuse chat_tickets +
  // chat_activities, so they need no table of their own.
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS csat_reason VARCHAR(40) NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_scheduled_messages (id INT AUTO_INCREMENT PRIMARY KEY, conversation_id INT NOT NULL, body TEXT NULL, send_at DATETIME NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending', created_by_key VARCHAR(190) NULL DEFAULT NULL, created_by_name VARCHAR(120) NULL DEFAULT NULL, sent_message_id INT NULL DEFAULT NULL, fail_reason VARCHAR(255) NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, KEY idx_status_send (status, send_at), KEY idx_conversation_id (conversation_id)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS conversation_id INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS body TEXT NULL",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS send_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'pending'",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS created_by_key VARCHAR(190) NULL DEFAULT NULL",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(120) NULL DEFAULT NULL",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS sent_message_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_scheduled_messages ADD COLUMN IF NOT EXISTS fail_reason VARCHAR(255) NULL DEFAULT NULL",
  // feat/chat-whatsapp-group: group calls, call links, scheduled
  // calls and the voice-chat room. One room table for all four;
  // participants carry a public key + hashed token (the token is
  // the guest credential, never stored in plain text); mesh
  // signaling is addressed per participant (to_key NULL =
  // broadcast event). Column adds go through the
  // INFORMATION_SCHEMA probe + plain ADD COLUMN above.
  "CREATE TABLE IF NOT EXISTS chat_call_rooms (id INT AUTO_INCREMENT PRIMARY KEY, code VARCHAR(24) NOT NULL DEFAULT '', kind VARCHAR(20) NOT NULL DEFAULT 'link', title VARCHAR(160) NULL DEFAULT NULL, host_name VARCHAR(120) NULL DEFAULT NULL, host_key VARCHAR(190) NULL DEFAULT NULL, conversation_id INT NULL DEFAULT NULL, scheduled_at DATETIME NULL DEFAULT NULL, reminder_sent TINYINT(1) NOT NULL DEFAULT 0, status VARCHAR(20) NOT NULL DEFAULT 'open', waiting_room TINYINT(1) NOT NULL DEFAULT 1, video TINYINT(1) NOT NULL DEFAULT 1, duration_seconds INT NOT NULL DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, ended_at DATETIME NULL DEFAULT NULL, UNIQUE KEY uniq_code (code), KEY idx_status_sched (status, scheduled_at), KEY idx_conversation_id (conversation_id)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_call_rooms ADD COLUMN IF NOT EXISTS title VARCHAR(160) NULL DEFAULT NULL",
  "ALTER TABLE chat_call_rooms ADD COLUMN IF NOT EXISTS scheduled_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_call_rooms ADD COLUMN IF NOT EXISTS waiting_room TINYINT(1) NOT NULL DEFAULT 1",
  "ALTER TABLE chat_call_rooms ADD COLUMN IF NOT EXISTS duration_seconds INT NOT NULL DEFAULT 0",
  "CREATE TABLE IF NOT EXISTS chat_call_participants (id INT AUTO_INCREMENT PRIMARY KEY, room_id INT NOT NULL, participant_key VARCHAR(64) NOT NULL DEFAULT '', token_hash VARCHAR(64) NOT NULL DEFAULT '', name VARCHAR(120) NOT NULL DEFAULT '', role VARCHAR(20) NOT NULL DEFAULT 'guest', status VARCHAR(20) NOT NULL DEFAULT 'waiting', muted TINYINT(1) NOT NULL DEFAULT 0, cam_off TINYINT(1) NOT NULL DEFAULT 0, hand_raised_at DATETIME NULL DEFAULT NULL, agent_key VARCHAR(190) NULL DEFAULT NULL, conversation_id INT NULL DEFAULT NULL, joined_at DATETIME NULL DEFAULT NULL, last_seen_at DATETIME NULL DEFAULT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uniq_room_key (room_id, participant_key), KEY idx_room_status (room_id, status), KEY idx_agent_key (agent_key)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_call_participants ADD COLUMN IF NOT EXISTS hand_raised_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_call_participants ADD COLUMN IF NOT EXISTS last_seen_at DATETIME NULL DEFAULT NULL",
  "CREATE TABLE IF NOT EXISTS chat_call_room_signals (id INT AUTO_INCREMENT PRIMARY KEY, room_id INT NOT NULL, from_key VARCHAR(64) NOT NULL DEFAULT '', to_key VARCHAR(64) NULL DEFAULT NULL, signal_type VARCHAR(20) NOT NULL DEFAULT 'ice', payload TEXT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, KEY idx_room_id (room_id, id)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_call_room_signals ADD COLUMN IF NOT EXISTS payload TEXT NULL",
  "CREATE TABLE IF NOT EXISTS chat_call_room_messages (id INT AUTO_INCREMENT PRIMARY KEY, room_id INT NOT NULL, from_key VARCHAR(64) NOT NULL DEFAULT '', name VARCHAR(120) NULL DEFAULT NULL, body TEXT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, KEY idx_room_id (room_id, id)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "ALTER TABLE chat_call_room_messages ADD COLUMN IF NOT EXISTS body TEXT NULL",
  // feat/chat-advanced: product/order cards ride on the message
  // (meta_json), the conversation remembers its latest chat order
  // (console badge + visitor panel) and when the one follow-up
  // reminder was sent. Address is NOT stored here — the shop
  // order owns it. Column adds go through the INFORMATION_SCHEMA
  // probe + plain ADD COLUMN above (MySQL 8 + MariaDB).
  "ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS meta_json TEXT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS last_chat_order_id INT NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS last_chat_order_total DECIMAL(12,2) NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS last_chat_order_at DATETIME NULL DEFAULT NULL",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS chat_order_count INT NOT NULL DEFAULT 0",
  "ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS followup_sent_at DATETIME NULL DEFAULT NULL",
];

// ensureChatSchema(db): db is a mysql2 promise pool (or anything with
// a query(sql) that resolves). Never throws — the service must start
// even on a DB that cannot be altered. Returns the list of
// statements now in effect (applied, or already present).
//
// Column adds are checked against INFORMATION_SCHEMA in ONE query
// and executed as plain ADD COLUMN (MySQL 8 + MariaDB both accept
// it; ADD COLUMN IF NOT EXISTS is MariaDB-only and silently failed
// every ALTER on MySQL hosts — see header). CREATE TABLE IF NOT
// EXISTS is valid on both and runs as written. If the
// INFORMATION_SCHEMA probe itself fails, the statements run as
// written (the old MariaDB path) rather than not at all.
const ADD_COLUMN_RE = /^ALTER TABLE ([a-z_]+) ADD COLUMN IF NOT EXISTS ([a-z_]+) (.+)$/i;
async function ensureChatSchema(db) {
  const applied = [];
  if (!db || typeof db.query !== 'function') return applied;
  let existing = null; // Set of "table.column", or null if probe failed
  try {
    const tables = [...new Set(STATEMENTS
      .map((sql) => (sql.match(ADD_COLUMN_RE) || [])[1])
      .filter(Boolean))];
    const [rows] = await db.query(
      'SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS '
      + 'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('
      + tables.map(() => '?').join(', ') + ')',
      tables);
    existing = new Set((Array.isArray(rows) ? rows : []).map(
      (r) => String(r.TABLE_NAME).toLowerCase() + '.' + String(r.COLUMN_NAME).toLowerCase()));
  } catch (err) {
    console.error('Chat service: schema probe failed, running guarded statements as written:',
      err && err.message ? err.message : err);
  }
  for (const sql of STATEMENTS) {
    const m = sql.match(ADD_COLUMN_RE);
    if (m && existing) {
      if (existing.has(m[1].toLowerCase() + '.' + m[2].toLowerCase())) {
        applied.push(sql); // already present — nothing to do
        continue;
      }
      try {
        await db.query('ALTER TABLE ' + m[1] + ' ADD COLUMN ' + m[2] + ' ' + m[3]);
        existing.add(m[1].toLowerCase() + '.' + m[2].toLowerCase());
        applied.push(sql);
      } catch (err) {
        console.error('Chat service: schema upgrade skipped:', err && err.message ? err.message : err);
      }
      continue;
    }
    try {
      await db.query(sql);
      applied.push(sql);
    } catch (err) {
      console.error('Chat service: schema upgrade skipped:', err && err.message ? err.message : err);
    }
  }
  await ensureUtf8mb4(db).catch(() => { /* logged inside */ });
  await ensureIndexes(db).catch(() => { /* logged inside */ });
  return applied;
}

// Every table this service owns. The charset sweep converts any of
// these whose text columns are not utf8mb4 yet (see header).
const CHARSET_TABLES = [
  'chat_conversations', 'chat_messages', 'chat_admin_users',
  'chat_settings', 'chat_quick_replies', 'chat_sessions',
  'chat_faqs', 'chat_sounds', 'chat_visitor_profiles',
  'chat_blocked_visitors', 'chat_departments', 'chat_department_agents',
  'chat_triggers', 'chat_tickets', 'chat_ticket_replies',
  'chat_kb_articles', 'chat_contacts', 'chat_agent_messages',
  'chat_bans', 'chat_agent_invites', 'chat_kb_events',
  'chat_contact_attributes', 'chat_deals', 'chat_activities',
  'chat_feedback', 'chat_feedback_votes', 'chat_automations',
  'chat_automation_runs', 'chat_organizations', 'chat_segments',
  'chat_webhooks', 'chat_api_keys', 'chat_widget_profiles',
  'chat_bookings', 'chat_agent_aliases',
  'chat_notification_prefs', 'chat_agent_groups',
  'chat_agent_group_members', 'chat_agent_group_messages',
  'chat_custom_tabs', 'chat_kb_feedback', 'chat_calls',
  'chat_call_signals', 'chat_scheduled_messages',
  'chat_call_rooms', 'chat_call_participants',
  'chat_call_room_signals', 'chat_call_room_messages',
];
async function ensureUtf8mb4(db) {
  const converted = [];
  if (!db || typeof db.query !== 'function') return converted;
  let rows;
  try {
    [rows] = await db.query(
      'SELECT TABLE_NAME, CHARACTER_SET_NAME FROM INFORMATION_SCHEMA.COLUMNS '
      + 'WHERE TABLE_SCHEMA = DATABASE() AND CHARACTER_SET_NAME IS NOT NULL '
      + "AND CHARACTER_SET_NAME <> 'utf8mb4' AND TABLE_NAME IN ("
      + CHARSET_TABLES.map(() => '?').join(', ') + ')',
      CHARSET_TABLES);
  } catch (err) {
    console.error('Chat service: charset probe failed, emoji may not store:',
      err && err.message ? err.message : err);
    return converted;
  }
  const tables = [...new Set((Array.isArray(rows) ? rows : [])
    .map((r) => String((r && r.TABLE_NAME) || '').toLowerCase())
    .filter((t) => CHARSET_TABLES.includes(t)))];
  for (const table of tables) {
    try {
      await db.query('ALTER TABLE ' + table
        + ' CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
      converted.push(table);
      console.log('Chat service: converted ' + table + ' to utf8mb4 (emoji fix).');
    } catch (err) {
      console.error('Chat service: utf8mb4 convert skipped for ' + table + ':',
        err && err.message ? err.message : err);
    }
  }
  return converted;
}

// Resource fix: the 5-second widget/console polls filter/order by
// these columns; without indexes every poll scans the tables.
// Guarded INFORMATION_SCHEMA probe + plain CREATE INDEX (MySQL 8
// and MariaDB both), each in its own try/catch.
const INDEXES = [
  ['chat_messages', 'idx_chat_messages_conv_id', 'conversation_id, id'],
  ['chat_conversations', 'idx_chat_conversations_visitor', 'visitor_key, id'],
  ['chat_conversations', 'idx_chat_conversations_last_msg', 'last_message_at'],
];
async function ensureIndexes(db) {
  const created = [];
  if (!db || typeof db.query !== 'function') return created;
  let existing;
  try {
    const [rows] = await db.query(
      'SELECT TABLE_NAME, INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS '
      + 'WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME IN ('
      + INDEXES.map(() => '?').join(', ') + ')',
      INDEXES.map((i) => i[1]));
    existing = new Set((Array.isArray(rows) ? rows : []).map(
      (r) => String(r.TABLE_NAME).toLowerCase() + '.' + String(r.INDEX_NAME).toLowerCase()));
  } catch (err) {
    console.error('Chat service: index probe failed, polls may scan:',
      err && err.message ? err.message : err);
    return created;
  }
  for (const [table, name, cols] of INDEXES) {
    if (existing.has(table + '.' + name)) continue;
    try {
      await db.query('CREATE INDEX ' + name + ' ON ' + table + ' (' + cols + ')');
      created.push(name);
    } catch (err) {
      console.error('Chat service: index create skipped:', err && err.message ? err.message : err);
    }
  }
  return created;
}

module.exports = { ensureChatSchema, ensureUtf8mb4, ensureIndexes, INDEXES, CHARSET_TABLES, SCHEMA_STATEMENTS: STATEMENTS };
