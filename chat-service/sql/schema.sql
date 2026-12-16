-- Chat service database (chat.goince.com's OWN database — separate
-- from the shop's). Run once in cPanel > phpMyAdmin on the new chat
-- database (see README.md). Same tables as the shop's old in-app
-- chat, with unread_admin included from the start.
CREATE TABLE IF NOT EXISTS chat_conversations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  chat_identifier VARCHAR(100) NOT NULL UNIQUE,
  customer_name VARCHAR(255) DEFAULT 'Guest',
  user_id INT DEFAULT NULL,
  unread_admin INT NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  last_page VARCHAR(255) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  last_message_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The ONE separate chat-login identity the owner sets from the shop
-- admin panel (Settings > Messages > Chat Login). Only the bcrypt
-- hash is stored; the shop pushes it server-to-server. Empty = the
-- chat accepts shop-admin sign-in only. Also created by the guarded
-- boot migration (lib/schema.js) on databases that predate it.
CREATE TABLE IF NOT EXISTS chat_admin_users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  password VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  conversation_id INT NOT NULL,
  sender VARCHAR(20) NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-full-setup-phase-1 (also added by the guarded boot
-- migration in lib/schema.js on existing databases; the ALTERs are
-- listed here for reference — fresh installs get the tables below).
-- ALTER TABLE chat_conversations ADD COLUMN customer_phone VARCHAR(32) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN customer_email VARCHAR(254) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN tags VARCHAR(500) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN blocked TINYINT(1) NOT NULL DEFAULT 0;
-- ALTER TABLE chat_conversations ADD COLUMN ip_hash VARCHAR(64) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN customer_seen_at DATETIME NULL;
-- ALTER TABLE chat_conversations ADD COLUMN admin_seen_at DATETIME NULL;

CREATE TABLE IF NOT EXISTS chat_settings (
  setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
  setting_value TEXT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_quick_replies (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(120) NOT NULL DEFAULT '',
  body TEXT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_sessions (
  session_id VARCHAR(128) NOT NULL PRIMARY KEY,
  data TEXT NULL,
  expires_at DATETIME NULL DEFAULT NULL
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-full-setup-phase-2 (also added by the guarded boot
-- migration in lib/schema.js on existing databases; the ALTERs are
-- listed here for reference — fresh installs get the table below).
-- ALTER TABLE chat_messages ADD COLUMN attachment_name VARCHAR(255) NULL;
-- ALTER TABLE chat_messages ADD COLUMN attachment_type VARCHAR(100) NULL;
-- ALTER TABLE chat_messages ADD COLUMN attachment_size INT NULL;
-- ALTER TABLE chat_messages ADD COLUMN attachment_original VARCHAR(255) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN user_agent VARCHAR(500) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN device VARCHAR(100) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN browser VARCHAR(100) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN country VARCHAR(100) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN city VARCHAR(100) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN page_title VARCHAR(255) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN referrer VARCHAR(500) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN visit_count INT NOT NULL DEFAULT 0;
-- ALTER TABLE chat_conversations ADD COLUMN first_seen_at DATETIME NULL;
-- ALTER TABLE chat_conversations ADD COLUMN shop_user_id INT NULL;
-- ALTER TABLE chat_conversations ADD COLUMN shop_customer_name VARCHAR(255) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN shop_customer_photo_url VARCHAR(255) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN shop_context_json TEXT NULL;
-- ALTER TABLE chat_conversations ADD COLUMN shop_context_at DATETIME NULL;
-- ALTER TABLE chat_conversations ADD COLUMN csat_rating TINYINT NULL;
-- ALTER TABLE chat_conversations ADD COLUMN csat_at DATETIME NULL;
-- ALTER TABLE chat_conversations ADD COLUMN resolved_at DATETIME NULL;

CREATE TABLE IF NOT EXISTS chat_faqs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  question VARCHAR(255) NOT NULL DEFAULT '',
  answer TEXT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-full-setup-phase-3 (also added by the guarded boot
-- migration in lib/schema.js on existing databases).
-- ALTER TABLE chat_conversations ADD COLUMN last_alert_at DATETIME NULL;

-- feat/chat-agents-join-sounds-video (also added by the guarded boot
-- migration in lib/schema.js on existing databases).
-- ALTER TABLE chat_admin_users ADD COLUMN name VARCHAR(120) NULL;
-- ALTER TABLE chat_admin_users ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1;
-- ALTER TABLE chat_admin_users ADD COLUMN is_owner TINYINT(1) NOT NULL DEFAULT 0;
-- ALTER TABLE chat_admin_users ADD COLUMN shop_managed TINYINT(1) NOT NULL DEFAULT 0;
-- ALTER TABLE chat_conversations ADD COLUMN joined_agent_id INT NULL;
-- ALTER TABLE chat_conversations ADD COLUMN joined_agent_key VARCHAR(190) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN joined_by_name VARCHAR(120) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN joined_at DATETIME NULL;
-- ALTER TABLE chat_messages ADD COLUMN sender_agent_id INT NULL;
-- ALTER TABLE chat_messages ADD COLUMN sender_name VARCHAR(120) NULL;
-- ALTER TABLE chat_messages ADD COLUMN event_type VARCHAR(50) NULL;
CREATE TABLE IF NOT EXISTS chat_sounds (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL DEFAULT '',
  stored_name VARCHAR(80) NOT NULL DEFAULT '',
  mime VARCHAR(100) NOT NULL DEFAULT '',
  size INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-close-both-sides (also added by the guarded boot
-- migration in lib/schema.js on existing databases). Closed is
-- final from both sides ('closed'; legacy 'resolved' rows count as
-- closed); visitor_key links one visitor's conversations, and
-- chat_visitor_profiles remembers name/phone/email so the customer
-- is asked at most once (profile_asked covers a skip too).
-- ALTER TABLE chat_conversations ADD COLUMN visitor_key VARCHAR(64) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN closed_by VARCHAR(20) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN closed_at DATETIME NULL;
-- ALTER TABLE chat_conversations ADD COLUMN closed_by_name VARCHAR(120) NULL;
CREATE TABLE IF NOT EXISTS chat_visitor_profiles (
  visitor_key VARCHAR(64) NOT NULL PRIMARY KEY,
  customer_name VARCHAR(255) NULL DEFAULT NULL,
  customer_phone VARCHAR(32) NULL DEFAULT NULL,
  customer_email VARCHAR(254) NULL DEFAULT NULL,
  profile_asked TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Audit/completion build (also added by the guarded boot migration
-- in lib/schema.js on existing databases):
-- ALTER TABLE chat_conversations ADD COLUMN csat_comment VARCHAR(500) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN visitor_language VARCHAR(35) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN visitor_timezone VARCHAR(64) NULL;

-- feat/chat-console-redesign (also added by the guarded boot
-- migration in lib/schema.js on existing databases): ISO country
-- code for flag avatars, visited-pages trail JSON, agent avatar.
-- ALTER TABLE chat_conversations ADD COLUMN country_code VARCHAR(2) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN visited_pages_json TEXT NULL;
-- ALTER TABLE chat_admin_users ADD COLUMN avatar_name VARCHAR(80) NULL;

-- feat/chat-batch2 live current page (also added by the guarded
-- boot migration in lib/schema.js on existing databases):
-- ALTER TABLE chat_conversations ADD COLUMN current_page VARCHAR(255) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN current_page_title VARCHAR(255) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN current_page_at DATETIME NULL;

-- feat/chat-batch3 auto-clear (also added by the guarded boot
-- migration in lib/schema.js on existing databases): block records
-- that outlive their conversation, so retention deleting an old
-- closed chat can never unblock a spammer.
CREATE TABLE IF NOT EXISTS chat_blocked_visitors (
  id INT AUTO_INCREMENT PRIMARY KEY,
  visitor_key VARCHAR(64) NULL DEFAULT NULL,
  ip_hash VARCHAR(64) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_visitor_key (visitor_key),
  KEY idx_ip_hash (ip_hash)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-2fa-logo (also added by the guarded boot migration in
-- lib/schema.js on existing databases). Per-agent 2FA columns;
-- branding (logo + brand name) lives in chat_settings config.
-- ALTER TABLE chat_admin_users ADD COLUMN two_factor_secret VARCHAR(64) NULL;
-- ALTER TABLE chat_admin_users ADD COLUMN two_factor_enabled TINYINT(1) NOT NULL DEFAULT 0;
-- ALTER TABLE chat_admin_users ADD COLUMN two_factor_backup_codes TEXT NULL;
-- ALTER TABLE chat_admin_users ADD COLUMN two_factor_failed_attempts INT NOT NULL DEFAULT 0;
-- ALTER TABLE chat_admin_users ADD COLUMN two_factor_locked_until DATETIME NULL;

-- feat/chat-auto-reply (also added by the guarded boot migration
-- in lib/schema.js on existing databases): human-requested ring
-- state + bot failure/handling counters. Bot messages are
-- chat_messages rows with sender='bot'.
-- ALTER TABLE chat_conversations ADD COLUMN human_requested TINYINT(1) NOT NULL DEFAULT 0;
-- ALTER TABLE chat_conversations ADD COLUMN human_requested_at DATETIME NULL;
-- ALTER TABLE chat_conversations ADD COLUMN bot_failures INT NOT NULL DEFAULT 0;
-- ALTER TABLE chat_conversations ADD COLUMN bot_handled TINYINT(1) NOT NULL DEFAULT 0;

-- feat/chat-transfer-panel-close (also added by the guarded boot
-- migration in lib/schema.js): transfer ring flag for the
-- receiving agent, cleared when they open the thread.
-- ALTER TABLE chat_conversations ADD COLUMN transfer_pending_agent_key VARCHAR(190) NULL;
-- ALTER TABLE chat_conversations ADD COLUMN transfer_pending_at DATETIME NULL;

-- feat/chat-tawk-parity1 (tawk.to parity PR 1; also added by the
-- guarded boot migration in lib/schema.js): Departments,
-- Triggers, Shortcuts, Ticketing.
-- ALTER TABLE chat_conversations ADD COLUMN department_id INT NULL;
-- ALTER TABLE chat_conversations ADD COLUMN department_name VARCHAR(80) NULL;
-- ALTER TABLE chat_quick_replies ADD COLUMN shortcut VARCHAR(40) NULL;
CREATE TABLE IF NOT EXISTS chat_departments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL DEFAULT '',
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_department_agents (
  department_id INT NOT NULL,
  agent_id INT NOT NULL,
  PRIMARY KEY (department_id, agent_id),
  KEY idx_agent_id (agent_id)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_triggers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL DEFAULT '',
  condition_type VARCHAR(40) NOT NULL DEFAULT '',
  condition_value VARCHAR(200) NOT NULL DEFAULT '',
  message TEXT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_tickets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  conversation_id INT NULL DEFAULT NULL,
  subject VARCHAR(255) NOT NULL DEFAULT '',
  customer_name VARCHAR(255) NULL DEFAULT NULL,
  customer_phone VARCHAR(32) NULL DEFAULT NULL,
  customer_email VARCHAR(254) NULL DEFAULT NULL,
  priority VARCHAR(20) NOT NULL DEFAULT 'normal',
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  assignee_agent_id INT NULL DEFAULT NULL,
  assignee_name VARCHAR(120) NULL DEFAULT NULL,
  department_id INT NULL DEFAULT NULL,
  department_name VARCHAR(80) NULL DEFAULT NULL,
  source VARCHAR(20) NOT NULL DEFAULT 'chat',
  created_by_name VARCHAR(120) NULL DEFAULT NULL,
  resolved_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_conversation_id (conversation_id),
  KEY idx_status (status)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_ticket_replies (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ticket_id INT NOT NULL,
  agent_name VARCHAR(120) NULL DEFAULT NULL,
  channel VARCHAR(20) NOT NULL DEFAULT 'chat',
  body TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ticket_id (ticket_id)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-tawk-parity2 (tawk.to parity PR 2; also added by the
-- guarded boot migration in lib/schema.js): Knowledge Base,
-- Contacts notes/tags, agent-to-agent messages.
CREATE TABLE IF NOT EXISTS chat_kb_articles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL DEFAULT '',
  category VARCHAR(80) NOT NULL DEFAULT 'General',
  body TEXT NULL,
  published TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_contacts (
  contact_key VARCHAR(190) NOT NULL PRIMARY KEY,
  notes TEXT NULL,
  tags VARCHAR(500) NULL DEFAULT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_agent_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  from_key VARCHAR(190) NOT NULL DEFAULT '',
  from_name VARCHAR(120) NULL DEFAULT NULL,
  to_key VARCHAR(190) NOT NULL DEFAULT '',
  to_name VARCHAR(120) NULL DEFAULT NULL,
  body TEXT NULL,
  read_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_to_key (to_key),
  KEY idx_from_key (from_key)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- tawk.to parity PR 3: bans, agent invites, KB events, contact attributes.
CREATE TABLE IF NOT EXISTS chat_bans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL DEFAULT 'visitor',
  value VARCHAR(190) NOT NULL DEFAULT '',
  label VARCHAR(190) NULL DEFAULT NULL,
  created_by VARCHAR(120) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ban (kind,
  value)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_agent_invites (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(254) NOT NULL DEFAULT '',
  code_hash VARCHAR(128) NOT NULL DEFAULT '',
  role VARCHAR(20) NOT NULL DEFAULT 'agent',
  expires_at DATETIME NULL DEFAULT NULL,
  used_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_kb_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  article_id INT NULL DEFAULT NULL,
  kind VARCHAR(20) NOT NULL DEFAULT 'view',
  query VARCHAR(190) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_kind (kind)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_contact_attributes (
  contact_key VARCHAR(190) NOT NULL,
  attr_key VARCHAR(40) NOT NULL,
  value VARCHAR(500) NULL DEFAULT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (contact_key,
  attr_key)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- tawk.to parity PR 4: deals, activities, feedback, automations, orgs, segments, webhooks, API keys, widget profiles, bookings.
CREATE TABLE IF NOT EXISTS chat_deals (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(190) NOT NULL DEFAULT '',
  stage VARCHAR(60) NOT NULL DEFAULT 'New',
  value DECIMAL(12,2) NOT NULL DEFAULT 0,
  contact_key VARCHAR(190) NULL DEFAULT NULL,
  conversation_id INT NULL DEFAULT NULL,
  assigned_name VARCHAR(120) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_activities (
  id INT AUTO_INCREMENT PRIMARY KEY,
  contact_key VARCHAR(190) NULL DEFAULT NULL,
  conversation_id INT NULL DEFAULT NULL,
  type VARCHAR(20) NOT NULL DEFAULT 'task',
  title VARCHAR(255) NOT NULL DEFAULT '',
  due_at DATETIME NULL DEFAULT NULL,
  done TINYINT(1) NOT NULL DEFAULT 0,
  assigned_key VARCHAR(190) NULL DEFAULT NULL,
  assigned_name VARCHAR(120) NULL DEFAULT NULL,
  created_by VARCHAR(120) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_feedback (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL DEFAULT 'idea',
  title VARCHAR(190) NOT NULL DEFAULT '',
  body TEXT NULL,
  author_name VARCHAR(120) NULL DEFAULT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'open',
  votes INT NOT NULL DEFAULT 0,
  published TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_feedback_votes (
  feedback_id INT NOT NULL,
  voter_key VARCHAR(190) NOT NULL,
  PRIMARY KEY (feedback_id,
  voter_key)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_automations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL DEFAULT '',
  event VARCHAR(40) NOT NULL DEFAULT 'new_chat',
  condition_type VARCHAR(40) NOT NULL DEFAULT 'none',
  condition_value VARCHAR(190) NULL DEFAULT NULL,
  action_type VARCHAR(40) NOT NULL DEFAULT 'add_tag',
  action_value TEXT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_automation_runs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  automation_id INT NOT NULL DEFAULT 0,
  conversation_id INT NULL DEFAULT NULL,
  result VARCHAR(255) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_auto (automation_id)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_organizations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL DEFAULT '',
  domain VARCHAR(190) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_segments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL DEFAULT '',
  tag VARCHAR(60) NULL DEFAULT NULL,
  country VARCHAR(80) NULL DEFAULT NULL,
  last_chat_days INT NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_webhooks (
  id INT AUTO_INCREMENT PRIMARY KEY,
  url VARCHAR(500) NOT NULL DEFAULT '',
  secret VARCHAR(128) NULL DEFAULT NULL,
  events VARCHAR(255) NOT NULL DEFAULT 'chat_started',
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_api_keys (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL DEFAULT '',
  key_hash VARCHAR(128) NOT NULL DEFAULT '',
  prefix VARCHAR(20) NULL DEFAULT NULL,
  last_used_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_widget_profiles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL DEFAULT '',
  theme VARCHAR(30) NOT NULL DEFAULT 'neon',
  color VARCHAR(20) NULL DEFAULT NULL,
  position VARCHAR(10) NOT NULL DEFAULT 'right',
  language VARCHAR(5) NOT NULL DEFAULT 'en',
  greeting VARCHAR(500) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_bookings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NULL DEFAULT NULL,
  phone VARCHAR(30) NULL DEFAULT NULL,
  email VARCHAR(254) NULL DEFAULT NULL,
  booking_date VARCHAR(20) NOT NULL DEFAULT '',
  booking_time VARCHAR(20) NOT NULL DEFAULT '',
  note VARCHAR(500) NULL DEFAULT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- tawk.to parity PR 5: trash/spam, aliases, notification prefs, contact merges.
CREATE TABLE IF NOT EXISTS chat_agent_aliases (
  id INT AUTO_INCREMENT PRIMARY KEY,
  agent_key VARCHAR(190) NOT NULL DEFAULT '',
  name VARCHAR(120) NOT NULL DEFAULT '',
  photo_name VARCHAR(80) NULL DEFAULT NULL,
  job_title VARCHAR(120) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_notification_prefs (
  agent_key VARCHAR(190) NOT NULL,
  event VARCHAR(40) NOT NULL,
  sound TINYINT(1) NOT NULL DEFAULT 1,
  preview TINYINT(1) NOT NULL DEFAULT 1,
  volume INT NOT NULL DEFAULT 80,
  repeat_count INT NOT NULL DEFAULT 1,
  desktop TINYINT(1) NOT NULL DEFAULT 0,
  email TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_key,
  event)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- tawk.to parity PR 6: agent groups, custom tabs.
CREATE TABLE IF NOT EXISTS chat_agent_groups (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL DEFAULT '',
  created_by VARCHAR(190) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_agent_group_members (
  group_id INT NOT NULL,
  agent_key VARCHAR(190) NOT NULL,
  agent_name VARCHAR(120) NULL DEFAULT NULL,
  last_read_id INT NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id,
  agent_key)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_agent_group_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  group_id INT NOT NULL,
  sender_key VARCHAR(190) NOT NULL DEFAULT '',
  sender_name VARCHAR(120) NULL DEFAULT NULL,
  message TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_custom_tabs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL DEFAULT '',
  kind VARCHAR(20) NOT NULL DEFAULT 'text',
  url VARCHAR(500) NULL DEFAULT NULL,
  body TEXT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- tawk.to parity PR 8: KB feedback, ticket fields, shortcut categories, agent status.
CREATE TABLE IF NOT EXISTS chat_kb_feedback (
  id INT AUTO_INCREMENT PRIMARY KEY,
  article_id INT NOT NULL,
  helpful TINYINT(1) NOT NULL DEFAULT 1,
  voter_key VARCHAR(80) NOT NULL DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- tawk.to parity PR 9: WebRTC voice/video calls.
CREATE TABLE IF NOT EXISTS chat_calls (
  id INT AUTO_INCREMENT PRIMARY KEY,
  conversation_id INT NOT NULL,
  kind VARCHAR(20) NOT NULL DEFAULT 'voice',
  status VARCHAR(20) NOT NULL DEFAULT 'ringing',
  started_by VARCHAR(20) NOT NULL DEFAULT 'agent',
  started_by_name VARCHAR(120) NULL DEFAULT NULL,
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  answered_at DATETIME NULL DEFAULT NULL,
  ended_at DATETIME NULL DEFAULT NULL,
  duration_seconds INT NOT NULL DEFAULT 0
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_call_signals (
  id INT AUTO_INCREMENT PRIMARY KEY,
  call_id INT NOT NULL,
  sender VARCHAR(20) NOT NULL DEFAULT 'agent',
  signal_type VARCHAR(20) NOT NULL DEFAULT 'ice',
  payload TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-improvements: CSAT reason chips + scheduled follow-ups.
-- (Boot migration in lib/schema.js adds these on existing DBs;
-- callback requests reuse chat_tickets + chat_activities.)
-- ALTER TABLE chat_conversations ADD COLUMN csat_reason VARCHAR(40) NULL DEFAULT NULL;
CREATE TABLE IF NOT EXISTS chat_scheduled_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  conversation_id INT NOT NULL,
  body TEXT NULL,
  send_at DATETIME NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_by_key VARCHAR(190) NULL DEFAULT NULL,
  created_by_name VARCHAR(120) NULL DEFAULT NULL,
  sent_message_id INT NULL DEFAULT NULL,
  fail_reason VARCHAR(255) NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_status_send (status, send_at),
  KEY idx_conversation_id (conversation_id)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- feat/chat-whatsapp-group: group calls / call links / scheduled
-- calls / voice-chat room (boot migration in lib/schema.js adds
-- these on existing DBs).
CREATE TABLE IF NOT EXISTS chat_call_rooms (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(24) NOT NULL DEFAULT '',
  kind VARCHAR(20) NOT NULL DEFAULT 'link',
  title VARCHAR(160) NULL DEFAULT NULL,
  host_name VARCHAR(120) NULL DEFAULT NULL,
  host_key VARCHAR(190) NULL DEFAULT NULL,
  conversation_id INT NULL DEFAULT NULL,
  scheduled_at DATETIME NULL DEFAULT NULL,
  reminder_sent TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  waiting_room TINYINT(1) NOT NULL DEFAULT 1,
  video TINYINT(1) NOT NULL DEFAULT 1,
  duration_seconds INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME NULL DEFAULT NULL,
  UNIQUE KEY uniq_code (code),
  KEY idx_status_sched (status, scheduled_at),
  KEY idx_conversation_id (conversation_id)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_call_participants (
  id INT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  participant_key VARCHAR(64) NOT NULL DEFAULT '',
  token_hash VARCHAR(64) NOT NULL DEFAULT '',
  name VARCHAR(120) NOT NULL DEFAULT '',
  role VARCHAR(20) NOT NULL DEFAULT 'guest',
  status VARCHAR(20) NOT NULL DEFAULT 'waiting',
  muted TINYINT(1) NOT NULL DEFAULT 0,
  cam_off TINYINT(1) NOT NULL DEFAULT 0,
  hand_raised_at DATETIME NULL DEFAULT NULL,
  agent_key VARCHAR(190) NULL DEFAULT NULL,
  conversation_id INT NULL DEFAULT NULL,
  joined_at DATETIME NULL DEFAULT NULL,
  last_seen_at DATETIME NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_room_key (room_id, participant_key),
  KEY idx_room_status (room_id, status),
  KEY idx_agent_key (agent_key)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_call_room_signals (
  id INT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  from_key VARCHAR(64) NOT NULL DEFAULT '',
  to_key VARCHAR(64) NULL DEFAULT NULL,
  signal_type VARCHAR(20) NOT NULL DEFAULT 'ice',
  payload TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_room_id (room_id, id)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS chat_call_room_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  from_key VARCHAR(64) NOT NULL DEFAULT '',
  name VARCHAR(120) NULL DEFAULT NULL,
  body TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_room_id (room_id, id)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
