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
);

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
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  conversation_id INT NOT NULL,
  sender VARCHAR(20) NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE
);
