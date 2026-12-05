// Migrate any existing live-chat rows from the SHOP database into the
// CHAT service database (chat.goince.com's own database).
//
// Run at deploy time, from the chat-service folder, with the shop and
// chat credentials in the environment (see ../.env.example):
//   SHOP_DB_HOST / SHOP_DB_USER / SHOP_DB_PASSWORD / SHOP_DB_NAME
//   CHAT_DB_HOST / CHAT_DB_USER / CHAT_DB_PASSWORD / CHAT_DB_NAME
//   node scripts/migrate-from-shop.js
//
// Safe by design:
//   - Conversations are matched by chat_identifier (unique in both
//     databases): a conversation that is already in the chat DB is
//     reused, never duplicated.
//   - Messages are matched by (sender, message, created_at) inside
//     their conversation, and the original created_at is preserved —
//     a second run copies nothing (idempotent).
//   - Empty shop tables copy nothing and exit 0 (safe no-op).
//   - Nothing is ever deleted from the shop database.
//
// This script never runs on its own: the parent runs it once at
// deploy time, after the chat database is created in cPanel.
'use strict';

const mysql = require('mysql2/promise');

async function migrate(shopPool, chatPool) {
  const [shopConversations] = await shopPool.query(
    'SELECT * FROM chat_conversations ORDER BY id ASC');
  let conversationsCopied = 0;
  let messagesCopied = 0;

  for (const conv of shopConversations) {
    const [[existing]] = await chatPool.query(
      'SELECT id FROM chat_conversations WHERE chat_identifier = ?', [conv.chat_identifier]);
    let chatConversationId;
    if (existing) {
      chatConversationId = existing.id;
    } else {
      const [result] = await chatPool.query(
        'INSERT INTO chat_conversations (chat_identifier, customer_name, user_id) VALUES (?, ?, ?)',
        [conv.chat_identifier, conv.customer_name || 'Guest', conv.user_id || null]);
      chatConversationId = result.insertId;
      conversationsCopied += 1;
    }

    const [shopMessages] = await shopPool.query(
      'SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY id ASC', [conv.id]);
    const [chatMessages] = await chatPool.query(
      'SELECT sender, message, created_at FROM chat_messages WHERE conversation_id = ?', [chatConversationId]);
    const seen = new Set(chatMessages.map((m) =>
      `${m.sender}\n${m.message}\n${new Date(m.created_at).toISOString()}`));

    for (const m of shopMessages) {
      const key = `${m.sender}\n${m.message}\n${new Date(m.created_at).toISOString()}`;
      if (seen.has(key)) continue;
      await chatPool.query(
        'INSERT INTO chat_messages (conversation_id, sender, message, created_at) VALUES (?, ?, ?, ?)',
        [chatConversationId, m.sender, m.message, m.created_at]);
      seen.add(key);
      messagesCopied += 1;
    }
  }

  return { conversations: conversationsCopied, messages: messagesCopied };
}

async function main() {
  const shopPool = mysql.createPool({
    host: process.env.SHOP_DB_HOST || 'localhost',
    user: process.env.SHOP_DB_USER || '',
    password: process.env.SHOP_DB_PASSWORD || '',
    database: process.env.SHOP_DB_NAME || '',
    port: process.env.SHOP_DB_PORT ? Number(process.env.SHOP_DB_PORT) : 3306,
    charset: 'utf8mb4',
  });
  const chatPool = mysql.createPool({
    host: process.env.CHAT_DB_HOST || 'localhost',
    user: process.env.CHAT_DB_USER || '',
    password: process.env.CHAT_DB_PASSWORD || '',
    database: process.env.CHAT_DB_NAME || '',
    port: process.env.CHAT_DB_PORT ? Number(process.env.CHAT_DB_PORT) : 3306,
    charset: 'utf8mb4',
  });
  try {
    const result = await migrate(shopPool, chatPool);
    console.log(`Migrated ${result.conversations} conversation(s), ${result.messages} message(s) from the shop DB into the chat DB.`);
  } finally {
    await shopPool.end();
    await chatPool.end();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error('Migration failed:', err); process.exit(1); });
}

module.exports = { migrate };
