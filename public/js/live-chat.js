// Simple modern live-chat widget (fix/chat-subdomain-service).
//
// A small chat box on goince.com that talks to the SEPARATE chat
// service on chat.goince.com (CORS, polling only — no websockets).
// No login or name is asked before chatting: guests write
// immediately. The chat identifier is the goince_chat_id cookie the
// shop already sets for 1 year (Domain=.goince.com, so the history
// persists across goince.com subdomains); when it is missing the
// widget issues one the same way.
//
// Design (donal-approved): small round button bottom-right with an
// unread-count badge; clean white panel, small header (shop name,
// presence line, "typically replies within a few minutes");
// bubbles — customer right, shop left — with small timestamps;
// typing indicator while the admin is actually typing; greeting on
// first open; quick-reply chips for the shop's top questions.
//
// Honest behaviour (PR #152): the "Online" line is real — it comes
// from the service's presence endpoint and says "Away" when no admin
// is in the console; the typing dots show only while the admin is
// actually typing (polled from the service); polling pauses while the
// tab is hidden; a failed send or a dead service shows a plain system
// notice, never a fake shop message.
//
// The widget never talks to the shop server about chat, and it never
// sees the chat service's shared secret (server-to-server only).
(function () {
  var root = document.getElementById('goince-live-chat');
  if (!root) return;
  var serviceUrl = (root.getAttribute('data-chat-service-url') || '').replace(/\/+$/, '');
  var pollMs = parseInt(root.getAttribute('data-poll-ms') || '5000', 10) || 5000;

  var toggle = document.getElementById('glc-toggle');
  var badge = document.getElementById('glc-badge');
  var panel = document.getElementById('glc-panel');
  var box = document.getElementById('glc-messages');
  var form = document.getElementById('glc-form');
  var input = document.getElementById('glc-input');
  var typing = document.getElementById('glc-typing');
  var presenceEl = document.getElementById('glc-presence');
  var presenceDot = document.getElementById('glc-dot');
  if (!toggle || !panel || !box || !form || !input) return;

  var open = false;
  var greeted = false;
  var lastSeenId = 0;
  var unseenAdmin = 0;
  var renderedIds = {};
  var pollTimer = null;
  var lastPresenceAt = 0;
  var noticeEl = null;
  var loadFailedShown = false;

  function chatId() {
    var match = String(document.cookie || '').match(/(?:^|;\s*)goince_chat_id=([^;]+)/);
    if (match && /^[a-f0-9]{32}$/i.test(decodeURIComponent(match[1]))) {
      return decodeURIComponent(match[1]);
    }
    var id = '';
    var hex = '0123456789abcdef';
    if (window.crypto && window.crypto.getRandomValues) {
      var bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      for (var i = 0; i < bytes.length; i++) id += hex[bytes[i] >> 4] + hex[bytes[i] & 15];
    } else {
      for (var j = 0; j < 32; j++) id += hex[Math.floor(Math.random() * 16)];
    }
    var cookie = 'goince_chat_id=' + id + '; max-age=' + (365 * 24 * 60 * 60) + '; path=/; SameSite=Lax';
    if (window.location.protocol === 'https:') cookie += '; Secure';
    if (/(^|\.)goince\.com$/.test(window.location.hostname)) cookie += '; Domain=.goince.com';
    document.cookie = cookie;
    return id;
  }
  var identifier = chatId();

  function timeText(value) {
    var d = value ? new Date(value) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    var h = d.getHours();
    var m = d.getMinutes();
    return (h < 10 ? '0' + h : '' + h) + ':' + (m < 10 ? '0' + m : '' + m);
  }

  function addBubble(sender, text, createdAt) {
    var bubble = document.createElement('div');
    bubble.className = 'glc-bubble ' + (sender === 'admin' ? 'glc-admin' : 'glc-customer');
    var body = document.createElement('span');
    body.className = 'glc-text';
    body.textContent = text;
    var time = document.createElement('span');
    time.className = 'glc-time';
    time.textContent = timeText(createdAt);
    bubble.appendChild(body);
    bubble.appendChild(time);
    box.appendChild(bubble);
    box.scrollTop = box.scrollHeight;
    return bubble;
  }

  // A plain system notice (grey/red box), used for send failures and
  // for a dead service — deliberately NOT an admin bubble, so it can
  // never be mistaken for a message from the shop.
  function showNotice(text) {
    if (!noticeEl) {
      noticeEl = document.createElement('div');
      noticeEl.className = 'glc-notice';
      box.appendChild(noticeEl);
    }
    noticeEl.textContent = text;
    noticeEl.hidden = false;
    box.scrollTop = box.scrollHeight;
  }
  function hideNotice() {
    if (noticeEl) noticeEl.hidden = true;
  }

  function setTypingVisible(visible) {
    if (typing) typing.hidden = !visible;
  }

  // Presence: "Online" only while an admin is actually in the
  // console (the service answers from real admin activity); otherwise
  // the header says honestly that the shop is away.
  function setPresence(online) {
    if (!presenceEl) return;
    if (online) {
      presenceEl.textContent = 'Online — typically replies within a few minutes';
      if (presenceDot) presenceDot.classList.remove('glc-dot-away');
    } else {
      presenceEl.textContent = 'Away right now — leave a message and we will get back to you';
      if (presenceDot) presenceDot.classList.add('glc-dot-away');
    }
  }
  function checkPresence() {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve();
    lastPresenceAt = Date.now();
    return fetch(serviceUrl + '/api/presence', { headers: { 'Accept': 'application/json' } })
      .then(function (res) { return res.json(); })
      .then(function (data) { setPresence(!!(data && data.online)); })
      .catch(function () { /* keep the last known presence */ });
  }

  function setBadge() {
    if (!badge) return;
    if (unseenAdmin > 0) {
      badge.textContent = String(unseenAdmin);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }

  // Poll the service for messages. New admin messages render as
  // shop bubbles; while the panel is closed they only raise the
  // unread badge. While the panel is open the same poll also asks
  // whether the admin is typing, and presence is re-checked every
  // 30s. Paused while the tab is hidden. Returns a promise (tests
  // drive it directly).
  function refresh() {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve();
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve();
    return fetch(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/messages', {
      headers: { 'Accept': 'application/json' },
    })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        var messages = (data && data.messages) || [];
        var sawAdmin = false;
        messages.forEach(function (m) {
          if (renderedIds[m.id]) return;
          renderedIds[m.id] = true;
          if (m.id > lastSeenId) lastSeenId = m.id;
          addBubble(m.sender, m.message, m.created_at);
          if (m.sender === 'admin') {
            sawAdmin = true;
            if (!open) unseenAdmin += 1;
          }
        });
        if (sawAdmin) setTypingVisible(false);
        if (messages.length > 0) hideNotice();
        setBadge();
        if (open) {
          fetch(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/typing', {
            headers: { 'Accept': 'application/json' },
          })
            .then(function (r) { return r.json(); })
            .then(function (t) { setTypingVisible(!!(t && t.typing)); })
            .catch(function () { /* typing is best-effort */ });
          if (Date.now() - lastPresenceAt > 30000) checkPresence();
        }
      })
      .catch(function () {
        // The service is unreachable: say so once (a plain notice),
        // instead of leaving an empty panel with no explanation.
        if (Object.keys(renderedIds).length === 0 && !loadFailedShown) {
          loadFailedShown = true;
          showNotice('Chat is unavailable right now. Please try again later or message us on WhatsApp.');
        }
      });
  }

  function send(text) {
    var message = String(text || '').trim();
    if (!message) return Promise.resolve(false);
    if (!serviceUrl || typeof fetch !== 'function') {
      showNotice('Chat is not available right now. Please try again later.');
      return Promise.resolve(false);
    }
    return fetch(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      // The shop page the customer is on rides along, so the admin
      // console can show it in the customer context panel.
      body: JSON.stringify({ message: message, page: window.location.pathname }),
    })
      .then(function (res) {
        if (!res.ok) throw new Error('send failed');
        return res.json();
      })
      .then(function (data) {
        var saved = (data && data.message) || null;
        if (saved && saved.id && !renderedIds[saved.id]) {
          renderedIds[saved.id] = true;
          if (saved.id > lastSeenId) lastSeenId = saved.id;
          addBubble(saved.sender || 'customer', saved.message, saved.created_at);
        } else if (!saved) {
          addBubble('customer', message, null);
        }
        hideNotice();
        // The reply arrives on the next poll; refresh soon so the
        // customer does not wait a full interval.
        setTimeout(refresh, 800);
        return true;
      })
      .catch(function () {
        showNotice('Could not send. Please check your connection and try again.');
        return false;
      });
  }

  function setOpen(next) {
    open = next;
    panel.classList.toggle('glc-open', open);
    panel.classList.toggle('glc-closed', !open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      unseenAdmin = 0;
      setBadge();
      if (!greeted) {
        greeted = true;
        // Greeting on first open, shown only when there is no history
        // yet — a returning customer sees their real messages instead.
        if (Object.keys(renderedIds).length === 0) {
          addBubble('admin', 'Hello! How can I help you?', null);
        }
      }
      checkPresence();
      refresh();
      if (input.focus) input.focus();
    }
  }

  toggle.addEventListener('click', function () { setOpen(!open); });
  var closeBtn = document.getElementById('glc-close');
  if (closeBtn) closeBtn.addEventListener('click', function () { setOpen(false); });
  form.addEventListener('submit', function (e) {
    if (e.preventDefault) e.preventDefault();
    var value = input.value;
    input.value = '';
    send(value);
  });
  var chips = root.querySelectorAll('.glc-chip');
  for (var i = 0; i < chips.length; i++) {
    chips[i].addEventListener('click', function () {
      send(this.textContent);
    });
  }

  if (pollTimer === null && typeof setInterval === 'function') {
    pollTimer = setInterval(refresh, pollMs);
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refresh();
    });
  }
  // First load: fetch history quietly so the badge is right even
  // before the customer opens the panel.
  refresh();

  // Small seam for tests (and only for tests): drive a poll on demand.
  window.GoinceLiveChat = { refresh: refresh, send: send, checkPresence: checkPresence };
})();
