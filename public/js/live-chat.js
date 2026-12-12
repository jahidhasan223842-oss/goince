// Live-chat widget (feat/chat-full-setup-phase-1).
//
// Talks to the SEPARATE chat service (CORS, polling only). Crisp-style
// home state (shop identity, honest presence, owner greeting, quick
// chips from the console Settings), then the thread: gentle name +
// mobile ask (skippable, remembered in localStorage), multiline
// composer with emoji, grouped bubbles, Seen receipt, real typing
// dots. All owner text comes from GET /api/config on the chat
// service; the defaults below only cover the first paint / a service
// that has not answered yet. Widget strings are structured per
// language (en default; bn behind the owner toggle — Phase 3 fills
// in any remaining Bangla strings).
(function () {
  var root = document.getElementById('goince-live-chat');
  if (!root) return;
  var serviceUrl = (root.getAttribute('data-chat-service-url') || '').replace(/\/+$/, '');
  var pollMs = parseInt(root.getAttribute('data-poll-ms') || '5000', 10) || 5000;

  var STRINGS = {
    en: {
      online: 'Online — ', away: 'Away right now — leave a message and we will get back to you',
      start: 'Start chat', placeholder: 'Type your message...', seen: 'Seen ',
      profile: 'So we can help faster, may we have your name and mobile number? (Optional)',
      name: 'Your name', phone: 'Mobile number (01...)', email: 'Email (optional)',
      save: 'Save', skip: 'Skip',
      couldNotSend: 'Could not send. Please check your connection and try again.',
      unavailable: 'Chat is unavailable right now. Please try again later or message us on WhatsApp.',
      blocked: 'Messaging is unavailable for this visitor.',
    },
    // Bangla strings land in Phase 3 (owner toggle already wired,
    // default English). Until then bn falls back to en per-key.
    bn: {},
  };
  var lang = 'en';
  function t(key) { return (STRINGS[lang] && STRINGS[lang][key]) || STRINGS.en[key] || key; }

  var toggle = document.getElementById('glc-toggle');
  var badge = document.getElementById('glc-badge');
  var panel = document.getElementById('glc-panel');
  var home = document.getElementById('glc-home');
  var thread = document.getElementById('glc-thread');
  var box = document.getElementById('glc-messages');
  var form = document.getElementById('glc-form');
  var input = document.getElementById('glc-input');
  var typing = document.getElementById('glc-typing');
  var presenceEl = document.getElementById('glc-presence');
  var presenceDot = document.getElementById('glc-dot');
  var seenEl = document.getElementById('glc-seen');
  if (!toggle || !panel || !box || !form || !input) return;

  var open = false;
  var inThread = false;
  var greeted = false;
  var greetingText = 'Hello! How can I help you?';
  var greetingBubble = null;
  var lastSeenId = 0;
  var unseenAdmin = 0;
  var renderedIds = {};
  var pollTimer = null;
  var lastPresenceAt = 0;
  var noticeEl = null;
  var loadFailedShown = false;
  var lastSender = null;
  var lastTs = 0;
  var expectedReply = 'typically replies within a few minutes';
  var awayMessage = null;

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

  // Remembered profile (name/phone/email) — asked once, skippable.
  var profile = null;
  try { profile = JSON.parse(localStorage.getItem('glc-profile') || 'null'); } catch (e) { profile = null; }
  var profileAsked = false;
  try { profileAsked = localStorage.getItem('glc-profile-asked') === '1'; } catch (e) { /* ignore */ }

  function timeText(value) {
    var d = value ? new Date(value) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    var h = d.getHours(); var m = d.getMinutes();
    return (h < 10 ? '0' + h : '' + h) + ':' + (m < 10 ? '0' + m : '' + m);
  }

  function addBubble(sender, text, createdAt) {
    var ts = createdAt ? Date.parse(createdAt) : Date.now();
    var grouped = lastSender === sender && (ts - lastTs) <= 5 * 60 * 1000;
    var bubble = document.createElement('div');
    bubble.className = 'glc-bubble ' + (sender === 'admin' ? 'glc-admin' : 'glc-customer') + (grouped ? ' glc-grouped' : '');
    var body = document.createElement('span');
    body.className = 'glc-text';
    body.textContent = text;
    var time = document.createElement('span');
    time.className = 'glc-time';
    time.textContent = timeText(createdAt);
    bubble.appendChild(body);
    bubble.appendChild(time);
    box.appendChild(bubble);
    if (seenEl && seenEl.parentNode === box.parentNode) { /* seen stays below */ }
    box.scrollTop = box.scrollHeight;
    lastSender = sender; lastTs = ts;
    return bubble;
  }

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
  function hideNotice() { if (noticeEl) noticeEl.hidden = true; }
  function setTypingVisible(visible) { if (typing) typing.hidden = !visible; }

  function setPresence(online) {
    if (!presenceEl) return;
    if (online) {
      presenceEl.textContent = t('online') + expectedReply;
      if (presenceDot) presenceDot.classList.remove('glc-dot-away');
    } else {
      presenceEl.textContent = awayMessage || t('away');
      if (presenceDot) presenceDot.classList.add('glc-dot-away');
    }
  }
  function applyConfig(cfg) {
    if (!cfg) return;
    if (cfg.widgetLanguage === 'bn' || cfg.widgetLanguage === 'en') lang = cfg.widgetLanguage;
    if (cfg.expectedReply) expectedReply = cfg.expectedReply;
    if (cfg.awayMessage) awayMessage = cfg.awayMessage;
    if (cfg.greeting) {
      greetingText = cfg.greeting;
      var homeGreeting = document.getElementById('glc-home-greeting');
      if (homeGreeting) homeGreeting.textContent = greetingText;
      if (greetingBubble) {
        var span = greetingBubble.querySelector('.glc-text');
        if (span) span.textContent = greetingText;
      }
    }
    if (cfg.shopName) {
      var nameEl = document.getElementById('glc-shop-name');
      if (nameEl) nameEl.textContent = cfg.shopName;
    }
    if (Array.isArray(cfg.quickChips) && cfg.quickChips.length) {
      var chipsBox = document.getElementById('glc-chips');
      if (chipsBox) {
        chipsBox.innerHTML = '';
        cfg.quickChips.forEach(function (chipText) {
          var b = document.createElement('button');
          b.type = 'button'; b.className = 'glc-chip'; b.textContent = chipText;
          b.addEventListener('click', function () { showThread(); send(chipText); });
          chipsBox.appendChild(b);
        });
      }
    }
    var startBtn = document.getElementById('glc-start');
    if (startBtn) startBtn.textContent = t('start');
    input.placeholder = t('placeholder');
    if (typeof cfg.online === 'boolean') setPresence(cfg.online);
  }
  function loadConfig() {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve();
    return fetch(serviceUrl + '/api/config', { headers: { 'Accept': 'application/json' } })
      .then(function (res) { return res.json(); })
      .then(function (data) { applyConfig(data && data.config); })
      .catch(function () { /* defaults stay */ });
  }
  function checkPresence() {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve();
    lastPresenceAt = Date.now();
    return fetch(serviceUrl + '/api/presence', { headers: { 'Accept': 'application/json' } })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (data && data.expectedReply) expectedReply = data.expectedReply;
        if (data && data.awayMessage) awayMessage = data.awayMessage;
        setPresence(!!(data && data.online));
      })
      .catch(function () { /* keep last known */ });
  }

  function setBadge() {
    if (!badge) return;
    if (unseenAdmin > 0) { badge.textContent = String(unseenAdmin); badge.hidden = false; }
    else badge.hidden = true;
  }

  function updateSeen(adminSeenAt) {
    if (!seenEl) return;
    var mine = box.querySelectorAll('.glc-bubble.glc-customer');
    if (!mine.length || !adminSeenAt) { seenEl.hidden = true; return; }
    seenEl.textContent = t('seen') + timeText(adminSeenAt);
    seenEl.hidden = false;
  }
  function markSeen() {
    if (!serviceUrl || typeof fetch !== 'function' || !open) return;
    fetch(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/seen', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }).catch(function () { /* best effort */ });
  }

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
        if (messages.length > 0 && !inThread && open) showThread();
        if (sawAdmin) { setTypingVisible(false); markSeen(); }
        if (messages.length > 0) hideNotice();
        if (data && data.blocked) showNotice(t('blocked'));
        updateSeen(data && data.adminSeenAt);
        setBadge();
        if (open) {
          fetch(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/typing', {
            headers: { 'Accept': 'application/json' },
          })
            .then(function (r) { return r.json(); })
            .then(function (ty) { setTypingVisible(!!(ty && ty.typing)); })
            .catch(function () { /* best effort */ });
          if (Date.now() - lastPresenceAt > 30000) checkPresence();
        }
      })
      .catch(function () {
        if (Object.keys(renderedIds).length === 0 && !loadFailedShown) {
          loadFailedShown = true;
          showNotice(t('unavailable'));
        }
      });
  }

  function send(text) {
    var message = String(text || '').trim();
    if (!message) return Promise.resolve(false);
    if (!serviceUrl || typeof fetch !== 'function') {
      showNotice(t('unavailable'));
      return Promise.resolve(false);
    }
    var payload = { message: message, page: window.location.pathname };
    if (profile) {
      if (profile.name) payload.name = profile.name;
      if (profile.phone) payload.phone = profile.phone;
      if (profile.email) payload.email = profile.email;
    }
    return fetch(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) {
            showNotice(((res.status === 400 || res.status === 403 || res.status === 429) && data && data.error) || t('couldNotSend'));
            return false;
          }
          var saved = (data && data.message) || null;
          if (saved && saved.id && !renderedIds[saved.id]) {
            renderedIds[saved.id] = true;
            if (saved.id > lastSeenId) lastSeenId = saved.id;
            addBubble(saved.sender || 'customer', saved.message, saved.created_at);
          } else if (!saved) {
            addBubble('customer', message, null);
          }
          hideNotice();
          setTimeout(refresh, 800);
          return true;
        });
      })
      .catch(function () {
        showNotice(t('couldNotSend'));
        return false;
      });
  }

  function maybeAskProfile() {
    var boxEl = document.getElementById('glc-profile');
    if (!boxEl) return;
    if (profile || profileAsked) { boxEl.hidden = true; return; }
    boxEl.hidden = false;
    var text = document.getElementById('glc-profile-text');
    if (text) text.textContent = t('profile');
  }
  function dismissProfile(save) {
    var boxEl = document.getElementById('glc-profile');
    if (save) {
      profile = {
        name: (document.getElementById('glc-profile-name') || {}).value || '',
        phone: (document.getElementById('glc-profile-phone') || {}).value || '',
        email: (document.getElementById('glc-profile-email') || {}).value || '',
      };
      try { localStorage.setItem('glc-profile', JSON.stringify(profile)); } catch (e) { /* ignore */ }
      if (serviceUrl && typeof fetch === 'function') {
        fetch(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/profile', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(profile),
        }).catch(function () { /* sent again with next message */ });
      }
    }
    profileAsked = true;
    try { localStorage.setItem('glc-profile-asked', '1'); } catch (e) { /* ignore */ }
    if (boxEl) boxEl.hidden = true;
  }

  function showThread() {
    inThread = true;
    if (home) home.hidden = true;
    if (thread) thread.hidden = false;
    maybeAskProfile();
    if (!greeted) {
      greeted = true;
      if (Object.keys(renderedIds).length === 0) {
        greetingBubble = addBubble('admin', greetingText, null);
      }
    }
  }

  function setOpen(next) {
    open = next;
    panel.classList.toggle('glc-open', open);
    panel.classList.toggle('glc-closed', !open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      unseenAdmin = 0;
      setBadge();
      if (!inThread && Object.keys(renderedIds).length > 0) showThread();
      if (!greeted && inThread) showThread();
      // Greeting bubble exists from first open even on the home
      // state, so the thread is never empty when entered.
      if (!greeted) {
        greeted = true;
        if (Object.keys(renderedIds).length === 0) greetingBubble = addBubble('admin', greetingText, null);
      }
      loadConfig();
      checkPresence();
      refresh();
      markSeen();
      if (inThread && input.focus) input.focus();
    }
  }

  toggle.addEventListener('click', function () { setOpen(!open); });
  var closeBtn = document.getElementById('glc-close');
  if (closeBtn) closeBtn.addEventListener('click', function () { setOpen(false); });
  var startBtn = document.getElementById('glc-start');
  if (startBtn) startBtn.addEventListener('click', function () {
    showThread();
    if (input.focus) input.focus();
  });
  var saveBtn = document.getElementById('glc-profile-save');
  if (saveBtn) saveBtn.addEventListener('click', function () { dismissProfile(true); });
  var skipBtn = document.getElementById('glc-profile-skip');
  if (skipBtn) skipBtn.addEventListener('click', function () { dismissProfile(false); });

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(110, input.scrollHeight) + 'px';
  }
  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      if (form.requestSubmit) form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  });
  form.addEventListener('submit', function (e) {
    if (e.preventDefault) e.preventDefault();
    var value = input.value;
    input.value = '';
    autoGrow();
    send(value);
  });

  // Emoji picker (small hand-rolled set).
  var EMOJIS = ['😊','👍','🙏','❤️','😂','😍','🎉','✅','📦','🚚','💰','📞','👋','🤔','😢','🔥','⭐','🛒','✔️','⏰','📍','💬','😀','🥰'];
  var emojiBtn = document.getElementById('glc-emoji-btn');
  var emojiMenu = document.getElementById('glc-emoji-menu');
  if (emojiBtn && emojiMenu) {
    EMOJIS.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = e;
      b.addEventListener('click', function () {
        input.value += e; emojiMenu.hidden = true; input.focus(); autoGrow();
      });
      emojiMenu.appendChild(b);
    });
    emojiBtn.addEventListener('click', function () {
      emojiMenu.hidden = !emojiMenu.hidden;
      emojiBtn.setAttribute('aria-expanded', emojiMenu.hidden ? 'false' : 'true');
    });
  }

  var chips = root.querySelectorAll('.glc-chip');
  for (var i = 0; i < chips.length; i++) {
    chips[i].addEventListener('click', function () {
      showThread();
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
  loadConfig();
  refresh();

  window.GoinceLiveChat = { refresh: refresh, send: send, checkPresence: checkPresence, loadConfig: loadConfig };
})();
