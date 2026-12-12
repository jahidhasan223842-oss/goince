// Separate chat login identity — now the shop-managed OWNER agent.
//
// Historically chat_admin_users held exactly one row: the email +
// password the owner sets from shop Settings > Messages > Chat
// Login. With multiple agents (lib/chat-agents.js) that row is the
// owner agent flagged shop_managed; setting/clearing it from the
// shop touches only that identity and never deletes other agents.
// This module stays as the stable import path for the endpoint.
'use strict';

const agents = require('./chat-agents');

module.exports = {
  isValidEmail: agents.isValidEmail,
  isBcryptHash: agents.isBcryptHash,
  setChatLogin: agents.setChatLogin,
  clearChatLogin: agents.clearChatLogin,
  verifyLocalChatLogin: agents.verifyLocalChatLogin,
};
