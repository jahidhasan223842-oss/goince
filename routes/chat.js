// Live Chat: customer side. chat_identifier (cookie theke asha) diye
// conversation track kora hoy, jate session/browser bondho korleo
// (ba server restart holeo) purono chat history thake jay.
const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { createChatShopApi } = require('../lib/chat-shop-api');

// Phase 2 shop-side chat API (lib/chat-shop-api.js): signed customer
// context for the widget + secret-guarded order-status for the chat
// service. The chat service never queries this DB directly.
const chatShopApi = createChatShopApi(db);
// DB-first chat connection: refresh secret/url from settings (3s
// cache) so Admin save applies without restart.
router.use('/api/chat', async (req, res, next) => {
  try { await require('../lib/chat-service').refreshChatConnection(db); } catch (e) {}
  next();
});
router.get('/api/chat/context', chatShopApi.contextHandler);
router.post('/api/chat/order-status', chatShopApi.orderStatusHandler);
// Phase 3: away-alert + transcript emails (chat service -> shop,
// secret-guarded; the shop mailer sends, gated on EMAIL_USER/PASS).
router.post('/api/chat/email-webhook', chatShopApi.emailWebhookHandler);
// Auto-reply knowledge (feat/chat-auto-reply): live products /
// delivery / payment / contact for the chat bot, secret-guarded.
router.post('/api/chat/knowledge', chatShopApi.knowledgeHandler);
// Order-from-chat (feat/chat-advanced): the chat widget COD form,
// forwarded by the chat service — secret-guarded, amounts computed
// in lib/chat-shop-api.js from live DB rows.
router.post('/api/chat/create-order', chatShopApi.createOrderHandler);
// Live Chat & WhatsApp on/off + number from the chat console
// Settings card (secret-guarded; writes only those shop settings).
router.post('/api/chat/settings-webhook', chatShopApi.settingsWebhookHandler);

// Ekta conversation ber kora, na thakle notun toiri kora
async function getOrCreateConversation(chatId, req) {
  const [rows] = await db.query('SELECT * FROM chat_conversations WHERE chat_identifier = ?', [chatId]);
  if (rows.length > 0) return rows[0];

  const customerName = req.session.userName || 'Guest';
  const userId = req.session.userId || null;
  const [result] = await db.query(
    'INSERT INTO chat_conversations (chat_identifier, customer_name, user_id) VALUES (?, ?, ?)',
    [chatId, customerName, userId]
  );
  return { id: result.insertId, chat_identifier: chatId, customer_name: customerName, user_id: userId };
}

// ---------- GET MESSAGES (polling diye customer er widget ei call kore) ----------
router.get('/chat/messages', async (req, res) => {
  try {
    const [convRows] = await db.query('SELECT * FROM chat_conversations WHERE chat_identifier = ?', [req.chatId]);
    if (convRows.length === 0) {
      return res.json({ messages: [] }); // Ekhono kono message pathay ni, tai conversation nei
    }
    const [messages] = await db.query(
      'SELECT sender, message, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC',
      [convRows[0].id]
    );
    res.json({ messages });
  } catch (err) {
    console.error('Chat messages fetch error:', err);
    res.status(500).json({ messages: [] });
  }
});

// ---------- SEND MESSAGE (customer theke) ----------
router.post('/chat/send', async (req, res) => {
  try {
    const message = (req.body.message || '').trim();
    if (!message) return res.status(400).json({ error: 'Message cannot be empty' });

    const conversation = await getOrCreateConversation(req.chatId, req);

    await db.query(
      'INSERT INTO chat_messages (conversation_id, sender, message) VALUES (?, ?, ?)',
      [conversation.id, 'customer', message]
    );
    // I9 (feat/admin-ops): a customer message is an unread admin
    // notification until an admin opens the conversation (Admin >
    // Live Chat shows the badge; the bell counts it too). Guarded:
    // old DBs have no unread_admin column yet.
    try {
      await db.query('UPDATE chat_conversations SET last_message_at = NOW(), unread_admin = unread_admin + 1 WHERE id = ?', [conversation.id]);
    } catch (e) {
      await db.query('UPDATE chat_conversations SET last_message_at = NOW() WHERE id = ?', [conversation.id]);
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Chat send error:', err);
    res.status(500).json({ error: 'The message could not be sent. Please try again.' });
  }
});

module.exports = router;
