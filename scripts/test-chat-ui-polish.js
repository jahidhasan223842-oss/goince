// Chat UI professional polish (fix/chat-ui-polish): source checks
// that both the customer widget and the agent console carry the
// modern bubble discipline — 20px radius, small tail corner,
// grouped corners, inline timestamp, attachment sizing, one
// consistent composer icon-button size, login card polish.
// Run: node scripts/test-chat-ui-polish.js
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const widgetCss = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const consoleCss = fs.readFileSync(path.join(root, 'chat-service/views/partials/head.ejs'), 'utf8');
const consoleView = fs.readFileSync(path.join(root, 'chat-service/views/conversation.ejs'), 'utf8');
let passed = 0; let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; console.log('  PASS  ' + name); }
  else { failed += 1; console.log('  FAIL  ' + name); }
}
// Widget bubbles
check('widget: 20px bubble radius + fit-content width', /\.glc-bubble \{[^}]*border-radius: 20px/.test(widgetCss) && /\.glc-bubble \{[^}]*width: fit-content/.test(widgetCss));
check('widget: tail corners both sides', widgetCss.includes('.glc-customer { border-bottom-right-radius: 6px') && widgetCss.includes('border-bottom-left-radius: 6px'));
check('widget: grouped corners squared', widgetCss.includes('.glc-customer.glc-grouped { border-top-right-radius: 8px') && widgetCss.includes('.glc-admin.glc-grouped { border-top-left-radius: 8px'));
check('widget: timestamp bottom-right, admin bottom-left', /\.glc-bubble \.glc-time \{[^}]*text-align: right/.test(widgetCss) && widgetCss.includes('.glc-admin .glc-time { text-align: left'));
check('widget: system pill centred', /\.glc-system \{[^}]*border-radius: 999px/.test(widgetCss));
check('widget: attachment media sized + rounded', widgetCss.includes('.glc-attachment img { max-width: 100%; width: 240px; border-radius: 14px') && widgetCss.includes('.glc-attachment audio { width: 240px'));
check('widget: composer icon buttons one 40px size', /\.glc-attach-btn, \.glc-emoji-btn \{ width: 40px; height: 40px/.test(widgetCss));
check('widget: dark notice + focus ring', widgetCss.includes('html[data-theme="dark"] .glc-notice') && widgetCss.includes('#goince-live-chat button:focus-visible'));
// Console bubbles
check('console: 20px bubble radius + fit-content', /\.chat-bubble \{ width: fit-content; border-radius: 20px/.test(consoleCss));
check('console: tail corners both sides', consoleCss.includes('.chat-admin-bubble { border-bottom-right-radius: 6px') && /\.chat-customer \{ border: 1px solid var\(--border\); border-bottom-left-radius: 6px/.test(consoleCss));
check('console: grouped corners squared', consoleCss.includes('.chat-msg-row.is-grouped .chat-customer { border-top-left-radius: 8px') && consoleCss.includes('.chat-msg-row.is-grouped .chat-admin-bubble { border-top-right-radius: 8px'));
check('console: timestamp not floated, bottom-right', /\.chat-bubble \.chat-time \{ float: none; display: block; text-align: right/.test(consoleCss));
check('console: attachment media sized + rounded', consoleCss.includes('.chat-attachment img { max-width: 100%; width: 300px; border-radius: 14px') && consoleCss.includes('.chat-attachment audio { width: 280px'));
check('console: composer + tabs + login polish', consoleCss.includes('.chat-composer-inner { border-radius: 20px') && consoleCss.includes('.chat-login-card { border-radius: 20px') && consoleCss.includes('.chat-primary-tabs { border-radius: 14px'));
check('console: waiting rows + Active/History kept', consoleCss.includes('.chat-conv-list li.is-waiting') && consoleCss.includes('.chat-primary-tabs a.chat-primary-tab'));

// Tall-pill regression: pre-wrap only on message text, bubble content-sized
check('console: bubble white-space normal, height auto, max-width 75%', /\.chat-bubble \{ white-space: normal; height: auto; min-height: 0; width: fit-content; max-width: min\(75%, 560px\)/.test(consoleCss));
check('console: pre-wrap only on .chat-text', /\.chat-text \{ display: block; white-space: pre-wrap/.test(consoleCss));
check('console: message wrapped in chat-text (server + JS render)', (consoleView.match(/chat-text/g) || []).length >= 3);
check('console: bubble not stretched in row', consoleCss.includes('.chat-msg-row .chat-bubble { flex: 0 1 auto; min-width: 0; }') && !/\.chat-bubble \{[^}]*height: 100%/.test(consoleCss));
check('widget: bubble white-space normal, pre-wrap on glc-text', /\.glc-bubble \{ white-space: normal; height: auto/.test(widgetCss) && /\.glc-bubble \.glc-text \{ display: block; white-space: pre-wrap/.test(widgetCss));
check('widget neon gradient kept; console own bubble is admin blue/gold', widgetCss.includes('linear-gradient(130deg, #06b6d4 0%, #3b82f6 34%, #8b5cf6 70%, #d946ef 100%)') && consoleCss.includes('.chat-admin-bubble { background: var(--admin-blue)') && !consoleCss.includes('--neon-grad'));
check('neon: widget deep-space panel + neon border/glow', widgetCss.includes('--glc-bg: #070b16') && /#glc-panel \{[^}]*rgba\(217,70,239/.test(widgetCss) && widgetCss.includes('#glc-toggle { background: var(--glc-neon-grad)'));
check('neon: widget header cyan-violet-magenta gradient', widgetCss.includes('linear-gradient(115deg, #0891b2 0%, #2563eb 34%, #7c3aed 70%, #c026d3 100%)'));
check('admin copy: teal topbar + soft light surface + navy dark bg', consoleCss.includes('--admin-topbar: #0f4c5c') && consoleCss.includes('--surface: #f7f9fb') && consoleCss.includes('--bg: #0b1120'));
check('admin copy: Active tab + send are admin blue, waiting amber kept', consoleCss.includes('#chat-send-btn { background: var(--admin-blue)') && consoleCss.includes('--waiting-border: #f0a500'));
check('admin copy: login is the admin login card (392px, gold top edge)', consoleCss.includes('.admin-login-box {') && consoleCss.includes('width: 392px') && consoleCss.includes('border-top: 3px solid var(--accent-gold)'));
check('presence/unread admin colours; widget lime dot kept', consoleCss.includes('--online: #1f7a30') && widgetCss.includes('.glc-dot { background: #a3e635') && consoleCss.includes('--unread: #d62839'));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
