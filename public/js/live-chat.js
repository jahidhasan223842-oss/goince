// Live-chat widget (feat/chat-full-setup-phase-1 + Phase 2:
// photo/PDF upload, customer context, CSAT, proactive bubble, FAQ,
// order-status lookup).
//
// Talks to the SEPARATE chat service (CORS, polling only). Crisp-style
// home state (shop identity, honest presence, owner greeting, quick
// chips from the console Settings), then the thread: gentle name +
// mobile ask (skippable, remembered in localStorage), multiline
// composer with emoji, grouped bubbles, Seen receipt, real typing
// dots. All owner text comes from GET /api/config on the chat
// service; the defaults below only cover the first paint / a service
// that has not answered yet. Widget strings are structured per
// language (en default; bn behind the owner toggle — Phase 3
// filled every built-in chrome string in Bangla. Owner-written
// texts — greeting, away message, expected-reply, chips, FAQ,
// proactive, canned replies — always stay exactly as the owner
// wrote them, in either language; only built-in labels translate).
(function () {
  var root = document.getElementById('goince-live-chat');
  if (!root) return;
  var serviceUrl = (root.getAttribute('data-chat-service-url') || '').replace(/\/+$/, '');
  var pollMs = parseInt(root.getAttribute('data-poll-ms') || '5000', 10) || 5000;

  // Every widget request gets a timeout (fix/chat-www-cors): on a
  // flaky mobile connection a hung fetch otherwise leaves the
  // customer staring at a panel that never answers and never says
  // why. Uploads get longer — a 5 MB photo on a slow connection is
  // legitimately slow.
  function fetchWithTimeout(url, options, timeoutMs) {
    var opts = options || {};
    if (typeof AbortController === 'undefined') return fetch(url, opts);
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 15000);
    opts.signal = controller.signal;
    return fetch(url, opts).then(function (res) {
      clearTimeout(timer);
      return res;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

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
      talkToUs: 'Talk to us',
      csat: 'Was this chat helpful?',
      csatThanks: 'Thank you for your feedback!',
      orderChecking: 'Checking your order...',
      orderGeneric: 'We could not find an order with that number and phone. Please check both and try again.',
      fileTooLarge: 'That file is too large.',
      fileType: 'Only photos (JPG, PNG, GIF, WebP), videos (MP4, WebM) and PDF files can be sent.',
      movType: 'MOV videos cannot be played in chat. Please send the video as MP4 or WebM instead.',
      videoTooLarge: 'That video is too large.',
      sendingFile: 'Sending file...',
      sendingVideo: 'Sending video...',
      faqTitle: 'Frequently asked questions',
      helpCentre: '📚 Help centre — search articles',
      previousChats: 'Previous conversations',
      departmentLabel: 'Choose a department', departmentAny: 'General (any agent)',
      trackOrder: 'Track my order',
      orderFormIntro: 'Enter your order number and the mobile number you ordered with.',
      orderNumber: 'Order number (e.g. 1234)',
      checkStatus: 'Check status', cancel: 'Cancel',
      attachLabel: 'Send a photo, video or PDF', emojiLabel: 'Emoji',
      sendLabel: 'Send message', closeLabel: 'Minimize chat',
      endChat: 'End chat',
      closeConfirm: 'Close this chat? It will be closed for us too, and you will need to start a new chat to message us again.',
      closedTitle: 'This chat has been closed',
      closedText: 'To message us again, please start a new chat.',
      startNewChat: 'Start new chat',
      chattingAs: 'Chatting as', edit: 'Edit',
      editDetails: 'Your details — we will remember these for your next chats.',
      couldNotClose: 'The chat could not be closed. Please check your connection and try again.',
      couldNotStartNew: 'A new chat could not be started. Please check your connection and try again.',
      chatWithUs: 'Chat with us', liveChat: 'Live chat',
      dismiss: 'Dismiss', dismissRating: 'Dismiss rating',
      thumbsUp: 'Thumbs up', thumbsDown: 'Thumbs down',
      closePhoto: 'Close photo', chatPhoto: 'Chat photo',
      photo: 'Photo', video: 'Video', pdfFile: 'PDF file', orderLabel: 'Order',
      maximum: 'Maximum', typingLabel: 'Agent is typing',
      tooLong: 'That message is too long (maximum 2000 characters). Please shorten it and try again.',
      downloadTranscript: 'Download transcript',
      csatComment: 'Tell us more (optional)',
      csatSend: 'Send feedback',
      invalidEmail: 'That email address does not look valid. Please check it and try again.',
      invalidPhone: 'That mobile number does not look valid. Please check it and try again.',
      dropFile: 'Drop the file to preview it',
      attachPreview: 'Preview before sending', sendAttachment: 'Send',
      removeAttachment: 'Cancel',
      voiceLabel: 'Record a voice note', voiceNote: 'Voice note',
      recording: 'Recording…', sendVoice: 'Send voice note',
      micDenied: 'Microphone access was denied. Please allow the microphone for this site, then try again.',
      micUnsupported: 'Voice recording is not supported in this browser. Please type your message instead.',
      sendingVoice: 'Sending voice note...',
      stopRecording: 'Stop recording',
      agoSeconds: 's ago', agoMinutes: 'm ago',
      noSound: 'No sound detected — please check your microphone, then record again.',
      autoReply: 'অটো রিপ্লাই',
      humanSupport: 'মানব সাপোর্ট',
      connectingHuman: 'মানব সাপোর্টে যুক্ত করা হচ্ছে...',
      humanRequested: 'মানব সাপোর্ট চাওয়া হয়েছে — একজন এজেন্ট শীঘ্রই এই চ্যাটে যোগ দেবেন।',
      humanFailed: 'মানব সাপোর্ট চাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      bookAppointment: '📅 Book an appointment',
      book: 'Book',
      booked: '✅ Booked! We will confirm soon.',
      bookFailed: 'Could not book. Please try again.',
      bookNeedDetails: 'Please choose a date and give your name and a valid mobile number (01...).',
      bookingSending: 'Booking...',
      queuePosition: 'আপনি সারিতে {position} নম্বরে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      queueNext: 'আপনি সারির সামনে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      callbackDone: 'ধন্যবাদ! আপনার কলব্যাক অনুরোধ পেয়েছি — আমরা ফোন করব।',
      callbackAlready: 'আপনার কলব্যাক অনুরোধ আগেই পেয়েছি — আমরা ফোন করব।',
      callbackFailed: 'কলব্যাক অনুরোধ পাঠানো যায়নি। অনুগ্রহ করে সঠিক মোবাইল নম্বর (01...) দিয়ে আবার চেষ্টা করুন।',
      callbackSending: 'পাঠানো হচ্ছে...',
    },
    // Bangla (Phase 3): every built-in chrome string, behind the
    // owner toggle in console Settings (default English).
    bn: {
      online: 'অনলাইন — ', away: 'এখন আমরা নেই — বার্তা রেখে যান, আমরা যত তাড়াতাড়ি সম্ভব উত্তর দেব',
      start: 'চ্যাট শুরু করুন', placeholder: 'আপনার বার্তা লিখুন...', seen: 'দেখা হয়েছে ',
      profile: 'দ্রুত সাহায্য করতে আপনার নাম ও মোবাইল নম্বর দেবেন কি? (ঐচ্ছিক)',
      name: 'আপনার নাম', phone: 'মোবাইল নম্বর (01...)', email: 'ইমেইল (ঐচ্ছিক)',
      save: 'সেভ করুন', skip: 'বাদ দিন',
      couldNotSend: 'পাঠানো যায়নি। অনুগ্রহ করে ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।',
      unavailable: 'এখন চ্যাট পাওয়া যাচ্ছে না। অনুগ্রহ করে পরে আবার চেষ্টা করুন অথবা WhatsApp-এ বার্তা পাঠান।',
      blocked: 'এই ভিজিটরের জন্য বার্তা পাঠানো যাচ্ছে না।',
      talkToUs: 'আমাদের সাথে কথা বলুন',
      csat: 'এই চ্যাটটি কি সহায়ক ছিল?',
      csatThanks: 'আপনার মতামতের জন্য ধন্যবাদ!',
      orderChecking: 'আপনার অর্ডার পরীক্ষা করা হচ্ছে...',
      orderGeneric: 'ওই নম্বর ও মোবাইল নম্বরে কোনো অর্ডার পাওয়া যায়নি। অনুগ্রহ করে দুটোই পরীক্ষা করে আবার চেষ্টা করুন।',
      fileTooLarge: 'ফাইলটি অনেক বড়।',
      fileType: 'শুধু ছবি (JPG, PNG, GIF, WebP), ভিডিও (MP4, WebM) ও PDF ফাইল পাঠানো যাবে।',
      movType: 'MOV ভিডিও চ্যাটে চালানো যায় না। অনুগ্রহ করে ভিডিওটি MP4 বা WebM হিসেবে পাঠান।',
      videoTooLarge: 'ভিডিওটি অনেক বড়।',
      sendingFile: 'ফাইল পাঠানো হচ্ছে...',
      sendingVideo: 'ভিডিও পাঠানো হচ্ছে...',
      faqTitle: 'সাধারণ জিজ্ঞাসা',
      helpCentre: '📚 হেল্প সেন্টার — আর্টিকেল খুঁজুন',
      previousChats: 'আগের কথোপকথন',
      departmentLabel: 'একটি বিভাগ বেছে নিন', departmentAny: 'সাধারণ (যেকোনো এজেন্ট)',
      trackOrder: 'আমার অর্ডার ট্র্যাক করুন',
      orderFormIntro: 'আপনার অর্ডার নম্বর ও যে মোবাইল নম্বর দিয়ে অর্ডার করেছেন তা দিন।',
      orderNumber: 'অর্ডার নম্বর (যেমন 1234)',
      checkStatus: 'স্ট্যাটাস দেখুন', cancel: 'বাতিল',
      attachLabel: 'ছবি, ভিডিও বা PDF পাঠান', emojiLabel: 'ইমোজি',
      sendLabel: 'বার্তা পাঠান', closeLabel: 'চ্যাট ছোট করুন',
      endChat: 'চ্যাট শেষ করুন',
      closeConfirm: 'এই চ্যাটটি বন্ধ করবেন? আমাদের দিক থেকেও এটি বন্ধ হয়ে যাবে, আবার বার্তা পাঠাতে নতুন চ্যাট শুরু করতে হবে।',
      closedTitle: 'এই চ্যাটটি বন্ধ করা হয়েছে',
      closedText: 'আবার বার্তা পাঠাতে অনুগ্রহ করে নতুন চ্যাট শুরু করুন।',
      startNewChat: 'নতুন চ্যাট শুরু করুন',
      chattingAs: 'আপনি চ্যাট করছেন', edit: 'পরিবর্তন করুন',
      editDetails: 'আপনার তথ্য — পরের চ্যাটগুলোর জন্য আমরা এগুলো মনে রাখব।',
      couldNotClose: 'চ্যাটটি বন্ধ করা যায়নি। অনুগ্রহ করে ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।',
      couldNotStartNew: 'নতুন চ্যাট শুরু করা যায়নি। অনুগ্রহ করে ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।',
      chatWithUs: 'আমাদের সাথে চ্যাট করুন', liveChat: 'লাইভ চ্যাট',
      dismiss: 'বন্ধ করুন', dismissRating: 'রেটিং বন্ধ করুন',
      thumbsUp: 'ভালো লেগেছে', thumbsDown: 'ভালো লাগেনি',
      closePhoto: 'ছবি বন্ধ করুন', chatPhoto: 'চ্যাটের ছবি',
      photo: 'ছবি', video: 'ভিডিও', pdfFile: 'PDF ফাইল', orderLabel: 'অর্ডার',
      maximum: 'সর্বোচ্চ', typingLabel: 'টাইপ করছেন...',
      tooLong: 'বার্তাটি অনেক বড় (সর্বোচ্চ 2000 অক্ষর)। অনুগ্রহ করে ছোট করে আবার চেষ্টা করুন।',
      downloadTranscript: 'ট্রান্সক্রিপ্ট ডাউনলোড করুন',
      csatComment: 'আরও কিছু বলুন (ঐচ্ছিক)',
      csatSend: 'মতামত পাঠান',
      invalidEmail: 'ইমেইল ঠিকানাটি সঠিক মনে হচ্ছে না। অনুগ্রহ করে পরীক্ষা করে আবার চেষ্টা করুন।',
      invalidPhone: 'মোবাইল নম্বরটি সঠিক মনে হচ্ছে না। অনুগ্রহ করে পরীক্ষা করে আবার চেষ্টা করুন।',
      dropFile: 'ফাইলটি ছেড়ে দিন পাঠানোর জন্য',
      attachPreview: 'পাঠানোর আগে দেখুন', sendAttachment: 'পাঠান',
      removeAttachment: 'বাতিল',
      voiceLabel: 'ভয়েস নোট রেকর্ড করুন', voiceNote: 'ভয়েস নোট',
      recording: 'রেকর্ড হচ্ছে…', sendVoice: 'ভয়েস নোট পাঠান',
      micDenied: 'মাইক্রোফোনের অনুমতি দেওয়া হয়নি। অনুগ্রহ করে এই সাইটের জন্য মাইক্রোফোনের অনুমতি দিয়ে আবার চেষ্টা করুন।',
      micUnsupported: 'এই ব্রাউজারে ভয়েস রেকর্ড করা যাবে না। অনুগ্রহ করে লিখে বার্তা পাঠান।',
      sendingVoice: 'ভয়েস নোট পাঠানো হচ্ছে...',
      stopRecording: 'রেকর্ড বন্ধ করুন',
      agoSeconds: ' সেকেন্ড আগে', agoMinutes: ' মিনিট আগে',
      noSound: 'কোনো শব্দ পাওয়া যায়নি — অনুগ্রহ করে মাইক্রোফোন পরীক্ষা করে আবার রেকর্ড করুন।',
      autoReply: 'অটো রিপ্লাই',
      humanSupport: 'মানব সাপোর্ট',
      connectingHuman: 'মানব সাপোর্টে যুক্ত করা হচ্ছে...',
      humanRequested: 'মানব সাপোর্ট চাওয়া হয়েছে — একজন এজেন্ট শীঘ্রই এই চ্যাটে যোগ দেবেন।',
      humanFailed: 'মানব সাপোর্ট চাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      bookAppointment: '📅 অ্যাপয়েন্টমেন্ট বুক করুন',
      book: 'বুক করুন',
      booked: '✅ বুক করা হয়েছে! আমরা শীঘ্রই নিশ্চিত করব।',
      bookFailed: 'বুক করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      bookNeedDetails: 'অনুগ্রহ করে তারিখ, আপনার নাম ও সঠিক মোবাইল নম্বর (01...) দিন।',
      bookingSending: 'বুক করা হচ্ছে...',
      queuePosition: 'আপনি সারিতে {position} নম্বরে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      queueNext: 'আপনি সারির সামনে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      callbackDone: 'ধন্যবাদ! আপনার কলব্যাক অনুরোধ পেয়েছি — আমরা ফোন করব।',
      callbackAlready: 'আপনার কলব্যাক অনুরোধ আগেই পেয়েছি — আমরা ফোন করব।',
      callbackFailed: 'কলব্যাক অনুরোধ পাঠানো যায়নি। অনুগ্রহ করে সঠিক মোবাইল নম্বর (01...) দিয়ে আবার চেষ্টা করুন।',
      callbackSending: 'পাঠানো হচ্ছে...',
    },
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
  // Phase 2 state
  var contextToken = null;
  var contextFetchedAt = 0;
  var contextAttemptedAt = 0;
  var contextPushedToken = null;
  // Signed-in shop account identity (feat/chat-account-identity),
  // learned from the chat service (which verified the shop-signed
  // token) — never from anything typed into the widget.
  var accountIdentity = { signedIn: false, name: null, photoUrl: null };
  var proactiveCfg = null;
  var proactiveTimer = null;
  // Departments + triggers (tawk parity PR 1). The chosen
  // department rides every create/send payload; the server only
  // honours it while the owner picker is on and the chat has no
  // department yet.
  var selectedDepartmentId = null;
  try {
    selectedDepartmentId = parseInt(localStorage.getItem('glc-department-id') || '', 10) || null;
  } catch (e) { selectedDepartmentId = null; }
  var triggerRules = [];
  // Widget appearance + Knowledge Base + visitors (tawk parity PR 2)
  var helpCfg = null;
  var widgetCfg = null;
  var behaviorCfg = null; // PR 3 widget behaviour
  var allowedDomainsCfg = null; // PR 6 domain restriction
  var contentCfg = null; // PR 3 widget content
  var isOnlineNow = false;
  var originalTitle = document.title;
  var titleTimer = null;
  var visitorCountryCode = null;
  var attentionTimer = null;
  var triggerTimers = {};
  var pageLoadedAt = Date.now();
  var hasOpened = false;
  var csatEnabled = true;
  var csatRating = null;
  // CSAT dismissal is per conversation: dismissing one chat's
  // rating must not silence every future chat's.
  var csatDismissedFor = null;
  try { csatDismissedFor = localStorage.getItem('glc-csat-dismissed-id'); } catch (e) { /* ignore */ }
  // Close-from-both-sides state: once closed (by customer or
  // agent) the composer is replaced by Start new chat.
  var chatClosed = false;
  var conversationId = null;
  var editingProfile = false;
  var profileSyncDone = false;
  var uploadsEnabled = false;
  // Live typing preview (owner toggle, default ON in Settings):
  // stays off here until the chat config says otherwise, so a
  // draft is never sent before the owner's setting is known.
  var typingPreviewEnabled = false;
  // Auto-open + widget sounds (owner Settings > Sounds & alerts):
  // a new agent message opens the minimized widget (default ON)
  // and plays the owner's chosen widget sound; sending plays the
  // soft sent pop. Sounds come from /api/config (built-in note
  // pattern or uploaded file URL). Browsers only allow audio
  // after a user gesture, so the context unlocks on the first
  // tap/keypress anywhere on the page and stays silent (never an
  // error) until then.
  var autoOpenEnabled = true;
  var widgetSounds = null;
  var audioCtx = null;
  var pollBaselineDone = false;
  // Auto reply (feat/chat-auto-reply): owner labels from
  // /api/config; the Human Support button element + state.
  var autoReplyCfg = { enabled: true, name: null, humanLabel: null };
  var humanButtonEl = null;
  var humanRequested = false;
  // Improvements: queue position, callback form, CSAT reasons.
  var callbackEnabled = true;
  var csatReasonsEnabled = true;
  var pendingCsatReason = null;
  function unlockAudio() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended' && audioCtx.resume) {
        audioCtx.resume().catch(function () { /* still locked */ });
      }
    } catch (e) { /* audio unavailable — chat still works */ }
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('pointerdown', unlockAudio);
    document.addEventListener('keydown', unlockAudio);
  }
  function playWidgetSound(kind) {
    if (behaviorCfg && behaviorCfg.visitorSoundEnabled === false) return;
    try {
      if (!widgetSounds || widgetSounds.enabled === false) return;
      var sel = widgetSounds[kind];
      if (!sel || !sel.selection || sel.selection === 'none') return;
      var volume = widgetSounds.volume === undefined ? 0.8
        : Math.min(1, Math.max(0, (Number(widgetSounds.volume) || 0) / 100));
      if (volume <= 0) return;
      if (sel.url) {
        var audio = new Audio(serviceUrl + sel.url);
        audio.volume = volume;
        var played = audio.play();
        if (played && played.catch) played.catch(function () { /* autoplay locked */ });
        return;
      }
      if (!sel.notes || !sel.notes.length) return;
      unlockAudio();
      if (!audioCtx || audioCtx.state !== 'running') return;
      sel.notes.forEach(function (note) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = note[3] || 'sine';
        osc.frequency.value = note[0];
        var start = audioCtx.currentTime + note[1];
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.16 * volume), start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + note[2]);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(start); osc.stop(start + note[2] + 0.05);
      });
    } catch (e) { /* sound is a bonus, never break the chat */ }
  }
  var draftTimer = null;
  var draftPendingSince = 0;
  var lastDraftSentText = null;
  // Per-type caps (feat/chat-batch3), equal both sides; /api/config
  // overwrites these with the owner's Settings values. Defaults are
  // the maximums: photo 25 / video 200 / voice 50 / PDF-file 100 MB.
  var uploadMaxMb = 25;
  var videoUploadEnabled = true;
  var videoMaxMb = 200;
  var audioMaxMb = 50;
  var fileMaxMb = 100;
  // Visit count / first seen (remembered per visitor; a "visit" is
  // one browser session, not every page view).
  var visitCount = 1;
  var firstSeenAt = Date.now();
  try {
    var storedFirst = parseInt(localStorage.getItem('glc-first-seen') || '', 10);
    if (storedFirst > 0) firstSeenAt = storedFirst;
    else localStorage.setItem('glc-first-seen', String(firstSeenAt));
    visitCount = parseInt(localStorage.getItem('glc-visit-count') || '0', 10) || 0;
    if (!sessionStorage.getItem('glc-visit-counted')) {
      visitCount += 1;
      localStorage.setItem('glc-visit-count', String(visitCount));
      sessionStorage.setItem('glc-visit-counted', '1');
    }
    if (visitCount < 1) visitCount = 1;
  } catch (e) { /* private mode — context just stays thin */ }
  // Visited-pages trail (console redesign): remember the last shop
  // pages this visitor viewed (title + path only — never the query
  // string) so the agent sees "Visited before the chat". Stored in
  // this browser, sent with the chat context, capped at 10.
  var visitedPages = [];
  try {
    visitedPages = JSON.parse(localStorage.getItem('glc-visited-pages') || '[]');
    if (!Array.isArray(visitedPages)) visitedPages = [];
    var here = {
      title: String(document.title || '').slice(0, 160),
      path: window.location.pathname,
      ts: Date.now(),
    };
    var lastPage = visitedPages[visitedPages.length - 1];
    if (lastPage && lastPage.path === here.path) visitedPages[visitedPages.length - 1] = here;
    else visitedPages.push(here);
    visitedPages = visitedPages.slice(-10);
    localStorage.setItem('glc-visited-pages', JSON.stringify(visitedPages));
  } catch (e) { visitedPages = []; }
  function contextFields() {
    var referrer = '';
    try {
      if (document.referrer) {
        var u = new URL(document.referrer);
        referrer = u.origin + u.pathname;
      }
    } catch (e) { referrer = ''; }
    var tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { tz = ''; }
    return {
      language: (navigator && navigator.language) || '',
      timezone: tz,
      page: window.location.pathname,
      pageTitle: document.title || '',
      currentPage: window.location.pathname,
      currentPageTitle: document.title || '',
      referrer: referrer,
      visitCount: visitCount,
      firstSeenAt: firstSeenAt,
      contextToken: contextToken,
      visitedPages: visitedPages,
      departmentId: selectedDepartmentId,
    };
  }
  // Signed context token from the shop (own session only): country +
  // signed-in customer (account name + profile-photo path) + recent
  // orders for the console panel. The token lives 30 minutes; it is
  // refetched when stale so a long-lived page (or a login that
  // reloaded the page) always presents current identity.
  var contextPromise = null;
  function contextStale() {
    if (contextToken) return Date.now() - contextFetchedAt > 20 * 60 * 1000;
    // No token (shop secret unset / fetch failed): retry at most
    // once a minute, and never block sending on it.
    return Date.now() - contextAttemptedAt > 60 * 1000;
  }
  function loadContext() {
    if (contextPromise) return contextPromise;
    if (!contextStale()) return Promise.resolve();
    if (typeof fetch !== 'function') return Promise.resolve();
    // Lazy: only fetched when the chat is first opened (or first
    // sent from), so ordinary shop pages pay nothing for it.
    contextAttemptedAt = Date.now();
    contextPromise = fetchWithTimeout('/api/chat/context', { headers: { 'Accept': 'application/json' }, credentials: 'same-origin' }, 8000)
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (data && data.token) {
          contextToken = data.token;
          contextFetchedAt = Date.now();
        }
        if (data && data.countryCode) {
          visitorCountryCode = String(data.countryCode).toUpperCase();
          applyCountryRule();
        }
      })
      .catch(function () { /* context is a bonus, chat still works */ })
      .then(function () {
        contextPromise = null;
        maybePushContext();
      });
    return contextPromise;
  }
  // Push the signed token to the chat service for the EXISTING
  // conversation (once per token): a guest who signed in and came
  // back shows their account name/photo in the console on the next
  // poll, without sending another message. No conversation yet =
  // nothing to push; the token rides the first send instead.
  function maybePushContext() {
    if (!serviceUrl || typeof fetch !== 'function') return;
    if (!contextToken || contextPushedToken === contextToken) return;
    if (!conversationId) return;
    var token = contextToken;
    contextPushedToken = token;
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(contextFields()),
    }, 8000).then(function (res) {
      return res.json().catch(function () { return {}; });
    }).then(function (data) {
      if (data && data.account) applyAccountIdentity(data.account);
      if (data && data.profile) applyServerProfile(data.profile);
    }).catch(function () {
      // Retry on the next open/poll instead of losing the update.
      if (contextPushedToken === token) contextPushedToken = null;
    });
  }

  // Customer identity (feat/chat-batch3): the chat identifier
  // lives ONLY in this browser's localStorage ('glc-chat-id').
  // History is therefore visible only while that browser storage
  // remains — clearing site/browser storage makes a brand-new
  // identity with an empty history, and nothing (no cookie, no IP
  // address, no device fingerprint) restores the old chat. The
  // legacy goince_chat_id cookie is expired and never read, so it
  // cannot resurrect an identity after storage is cleared. Note:
  // localStorage is per host, so www and the apex now keep
  // separate chat identities in the same browser.
  function chatId() {
    var id = '';
    try {
      var stored = localStorage.getItem('glc-chat-id') || '';
      if (/^[a-f0-9]{32}$/i.test(stored)) id = stored.toLowerCase();
    } catch (e) { /* storage unavailable — session-only identity below */ }
    if (!id) {
      var hex = '0123456789abcdef';
      if (window.crypto && window.crypto.getRandomValues) {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        for (var i = 0; i < bytes.length; i++) id += hex[bytes[i] >> 4] + hex[bytes[i] & 15];
      } else {
        for (var j = 0; j < 32; j++) id += hex[Math.floor(Math.random() * 16)];
      }
      try { localStorage.setItem('glc-chat-id', id); } catch (e) { /* private mode */ }
    }
    // Expire the legacy identity cookie (host-only and shared-domain
    // shapes) so it can never be used to restore this identity.
    try {
      document.cookie = 'goince_chat_id=; max-age=0; path=/; SameSite=Lax';
      if (/(^|\.)goince\.com$/.test(window.location.hostname)) {
        document.cookie = 'goince_chat_id=; max-age=0; path=/; SameSite=Lax; Domain=.goince.com';
      }
    } catch (e) { /* ignore */ }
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
  // Live time (owner: per-second, then minute): bubble + Seen
  // labels tick every second for the first hour, then settle to
  // the clock time. Elements carry data-ts; one 1s ticker.
  function liveLabel(value) {
    var then = value ? Date.parse(value) : Date.now();
    if (!then || isNaN(then)) then = Date.now();
    var secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
    if (secs < 60) return secs + t('agoSeconds');
    if (secs < 3600) return Math.floor(secs / 60) + t('agoMinutes');
    return timeText(value);
  }
  function tickWidgetTimes() {
    var els = box.querySelectorAll('[data-glc-ts]');
    for (var i = 0; i < els.length; i++) {
      var label = liveLabel(els[i].getAttribute('data-glc-ts'));
      if (els[i].textContent !== label) els[i].textContent = label;
    }
    if (seenEl && !seenEl.hidden && seenEl.getAttribute('data-glc-ts')) {
      var seenLabel = t('seen') + liveLabel(seenEl.getAttribute('data-glc-ts'));
      if (seenEl.textContent !== seenLabel) seenEl.textContent = seenLabel;
    }
  }
  if (typeof setInterval === 'function') setInterval(tickWidgetTimes, 1000);

  function addBubble(sender, text, createdAt, attachment, senderName) {
    var ts = createdAt ? Date.parse(createdAt) : Date.now();
    var grouped = lastSender === sender && (ts - lastTs) <= 5 * 60 * 1000;
    var bubble = document.createElement('div');
    bubble.className = 'glc-bubble ' + (sender === 'admin' ? 'glc-admin' : sender === 'bot' ? 'glc-bot' : sender === 'system' ? 'glc-system' : 'glc-customer') + (grouped ? ' glc-grouped' : '');
    if (sender === 'bot') {
      // Clearly labelled automatic answer — never mistaken for a
      // person. The owner's bot name wins over the built-in label.
      var label = document.createElement('span');
      label.className = 'glc-bot-label';
      label.textContent = '🤖 ' + (senderName || autoReplyCfg.name || t('autoReply'));
      bubble.appendChild(label);
    }
    var body = document.createElement('span');
    body.className = 'glc-text';
    if (sender === 'bot' || sender === 'admin') {
      // Product links in bot/agent answers are tappable. Built
      // with text nodes only — message text is never innerHTML.
      String(text || '').split(/(https?:\/\/[^\s]+)/g).forEach(function (part) {
        if (/^https?:\/\//.test(part)) {
          var a = document.createElement('a');
          a.href = part;
          a.target = '_blank';
          a.rel = 'noopener';
          a.className = 'glc-text-link';
          a.textContent = part;
          body.appendChild(a);
        } else if (part) {
          body.appendChild(document.createTextNode(part));
        }
      });
    } else {
      body.textContent = text;
    }
    var time = document.createElement('span');
    time.className = 'glc-time';
    time.setAttribute('data-glc-ts', createdAt || new Date().toISOString());
    time.textContent = liveLabel(createdAt);
    bubble.appendChild(body);
    if (attachment && attachment.url) {
      var wrap = document.createElement('span');
      wrap.className = 'glc-attachment';
      var fileUrl = attachment.url.indexOf('http') === 0 ? attachment.url : serviceUrl + attachment.url;
      if (String(attachment.type || '').indexOf('image/') === 0) {
        var img = document.createElement('img');
        img.src = fileUrl;
        img.alt = attachment.name || t('photo');
        img.loading = 'lazy';
        img.setAttribute('data-glc-lightbox', '1');
        wrap.appendChild(img);
      } else if (String(attachment.type || '').indexOf('audio/') === 0) {
        var audio = document.createElement('audio');
        audio.controls = true;
        audio.preload = 'metadata';
        audio.src = fileUrl;
        audio.setAttribute('aria-label', t('voiceNote'));
        wrap.appendChild(audio);
      } else if (String(attachment.type || '').indexOf('video/') === 0) {
        var video = document.createElement('video');
        video.controls = true;
        video.preload = 'metadata';
        video.playsInline = true;
        video.src = fileUrl;
        video.setAttribute('aria-label', attachment.name || t('video'));
        wrap.appendChild(video);
        var vlink = document.createElement('a');
        vlink.className = 'glc-attachment-file';
        vlink.href = fileUrl;
        vlink.target = '_blank';
        vlink.rel = 'noopener';
        vlink.textContent = '🎬 ' + (attachment.name || t('video'));
        wrap.appendChild(vlink);
      } else {
        var link = document.createElement('a');
        link.className = 'glc-attachment-file';
        link.href = fileUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = '📄 ' + (attachment.name || t('pdfFile'));
        wrap.appendChild(link);
      }
      bubble.appendChild(wrap);
    }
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
      noticeEl.setAttribute('role', 'alert');
    }
    noticeEl.textContent = text;
    noticeEl.hidden = false;
    // Always the LAST element in the thread: a notice left above
    // newer bubbles scrolls out of sight and the failure looks
    // silent (fix/chat-www-cors).
    box.appendChild(noticeEl);
    box.scrollTop = box.scrollHeight;
  }
  function hideNotice() { if (noticeEl) noticeEl.hidden = true; }

  // Human Support button (feat/chat-auto-reply): shown under a
  // bot fallback message. Tapping it asks the chat service to
  // mark the chat waiting-for-human — the console ring starts
  // until an agent joins. One button at a time, always last in
  // the thread; hidden once requested / joined / closed.
  function hideHumanButton() {
    if (humanButtonEl) { humanButtonEl.remove(); humanButtonEl = null; }
  }
  function showHumanButton() {
    if (chatClosed || humanRequested) return;
    if (!humanButtonEl) {
      humanButtonEl = document.createElement('button');
      humanButtonEl.type = 'button';
      humanButtonEl.className = 'glc-human-btn';
      humanButtonEl.id = 'glc-human-btn';
      humanButtonEl.addEventListener('click', requestHumanSupport);
    }
    humanButtonEl.textContent = '🧑 ' + (autoReplyCfg.humanLabel || t('humanSupport'));
    humanButtonEl.disabled = false;
    box.appendChild(humanButtonEl);
    box.scrollTop = box.scrollHeight;
  }
  function requestHumanSupport() {
    if (!serviceUrl || typeof fetch !== 'function') { showNotice(t('unavailable')); return; }
    if (humanButtonEl) {
      humanButtonEl.disabled = true;
      humanButtonEl.textContent = t('connectingHuman');
    }
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/human-support', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: '{}',
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          if (data && data.closed) setClosed(true);
          showNotice((data && data.error) || t('humanFailed'));
          if (humanButtonEl) {
            humanButtonEl.disabled = false;
            humanButtonEl.textContent = '🧑 ' + (autoReplyCfg.humanLabel || t('humanSupport'));
          }
          return;
        }
        humanRequested = true;
        hideHumanButton();
        var ack = data && data.message;
        if (ack && ack.id && !renderedIds[ack.id]) {
          renderedIds[ack.id] = true;
          if (ack.id > lastSeenId) lastSeenId = ack.id;
          addBubble(ack.sender || 'bot', ack.message, ack.created_at, ack.attachment, ack.senderName);
        }
        if (data && data.autoReply) applyAutoReplyState(data.autoReply);
        if (data && data.queue) applyQueue(data.queue);
        showNotice(t('humanRequested'));
        setTimeout(refresh, 800);
      });
    }).catch(function () {
      showNotice(t('humanFailed'));
      if (humanButtonEl) {
        humanButtonEl.disabled = false;
        humanButtonEl.textContent = '🧑 ' + (autoReplyCfg.humanLabel || t('humanSupport'));
      }
    });
  }
  // Auto-reply state from the poll / send answers: labels, and
  // whether the Human Support button belongs on screen now.
  function applyAutoReplyState(state) {
    if (!state) return;
    if (typeof state.enabled === 'boolean') autoReplyCfg.enabled = state.enabled;
    if (state.name) autoReplyCfg.name = String(state.name).slice(0, 60);
    if (state.humanLabel) autoReplyCfg.humanLabel = String(state.humanLabel).slice(0, 60);
    if (state.humanRequested) humanRequested = true;
    if (humanRequested || state.joined || chatClosed || autoReplyCfg.enabled === false) {
      hideHumanButton();
    } else if (state.showHumanButton) {
      showHumanButton();
    }
  }
  // A bot answer riding a send/upload response: render it at
  // once (the poll dedupes by id) and sync the button.
  function applyBotAnswer(autoReply) {
    if (!autoReply) return;
    if (autoReply.name) autoReplyCfg.name = String(autoReply.name).slice(0, 60);
    if (autoReply.humanLabel) autoReplyCfg.humanLabel = String(autoReply.humanLabel).slice(0, 60);
    var m = autoReply.message;
    if (m && m.id && !renderedIds[m.id]) {
      renderedIds[m.id] = true;
      if (m.id > lastSeenId) lastSeenId = m.id;
      addBubble(m.sender || 'bot', m.message, m.created_at, m.attachment, m.senderName);
      playWidgetSound('widget');
    }
    if (autoReply.humanRequested) humanRequested = true;
    if (humanRequested || chatClosed) hideHumanButton();
    else if (autoReply.showHumanButton) showHumanButton();
    else if (m) hideHumanButton();
  }
  // Queue position + estimated wait (Bangla, like the human
  // support strings): shown only while this chat is really
  // waiting for a human; the estimate is labelled approximate.
  function applyQueue(queue) {
    var bar = document.getElementById('glc-queue');
    if (!bar) return;
    if (!queue || queue.enabled === false || !queue.queued || chatClosed) {
      bar.hidden = true;
      return;
    }
    var text = document.getElementById('glc-queue-text');
    var minutes = queue.estimatedWaitMinutes || 2;
    if (text) {
      text.textContent = (queue.position <= 1 ? t('queueNext') : t('queuePosition'))
        .replace('{position}', String(queue.position))
        .replace('{minutes}', String(minutes));
    }
    var cb = document.getElementById('glc-queue-callback');
    if (cb) cb.hidden = !callbackEnabled;
    bar.hidden = false;
  }
  function showCallbackForm() {
    showThread();
    var formEl = document.getElementById('glc-callback');
    if (!formEl) return;
    formEl.hidden = false;
    var nameEl = document.getElementById('glc-callback-name');
    var phoneEl = document.getElementById('glc-callback-phone');
    if (nameEl && !nameEl.value && profile && profile.name) nameEl.value = profile.name;
    if (phoneEl && !phoneEl.value && profile && profile.phone) phoneEl.value = profile.phone;
    if (phoneEl && phoneEl.focus) phoneEl.focus();
  }
  function hideCallbackForm() {
    var formEl = document.getElementById('glc-callback');
    if (formEl) formEl.hidden = true;
  }
  function submitCallback() {
    var sendBtn = document.getElementById('glc-callback-send');
    var phoneEl = document.getElementById('glc-callback-phone');
    var nameEl = document.getElementById('glc-callback-name');
    var timeEl = document.getElementById('glc-callback-time');
    var noteEl = document.getElementById('glc-callback-note');
    if (!serviceUrl || typeof fetch !== 'function') { showNotice(t('unavailable')); return; }
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = t('callbackSending'); }
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        name: nameEl ? nameEl.value.trim() : '',
        phone: phoneEl ? phoneEl.value.trim() : '',
        preferredTime: timeEl ? timeEl.value : 'asap',
        note: noteEl ? noteEl.value.trim() : '',
      }),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = 'কলব্যাক পাঠান'; }
        if (!res.ok) { showNotice(t('callbackFailed')); return; }
        hideCallbackForm();
        if (data.conversationId) conversationId = data.conversationId;
        showNotice(data.alreadyRequested ? t('callbackAlready') : t('callbackDone'));
        setTimeout(refresh, 800);
      });
    }).catch(function () {
      if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = 'কলব্যাক পাঠান'; }
      showNotice(t('callbackFailed'));
    });
  }
  function setTypingVisible(visible) { if (typing) typing.hidden = !visible || (behaviorCfg && behaviorCfg.agentTypingShown === false); }

  function setPresence(online) {
    isOnlineNow = !!online;
    if (behaviorCfg && (behaviorCfg.statusEnabled === false
        || (behaviorCfg.hideWhenOffline && !online))) {
      root.style.display = 'none';
      if (open) setOpen(false);
    } else if (!widgetCfg || !widgetCfg.countryMode || widgetCfg.countryMode === 'all') {
      root.style.display = '';
    }
    if (!presenceEl) return;
    if (online) {
      var wait = (!behaviorCfg || behaviorCfg.estimatedWaitEnabled !== false)
        ? ' — ' + expectedReply : '';
      presenceEl.textContent = ((contentCfg && contentCfg.onlineText) || t('online')) + wait;
      if (presenceDot) presenceDot.classList.remove('glc-dot-away');
    } else {
      presenceEl.textContent = awayMessage
        || (contentCfg && (contentCfg.awayText || contentCfg.offlineText)) || t('away');
      if (presenceDot) presenceDot.classList.add('glc-dot-away');
    }
  }
  function flashTabTitle() {
    if (!behaviorCfg || behaviorCfg.tabTitleNotification === false || !document.hidden) return;
    if (titleTimer) return;
    var flip = false;
    titleTimer = setInterval(function () {
      flip = !flip;
      document.title = flip ? '(1) New message — ' + originalTitle : originalTitle;
      if (!document.hidden) { clearInterval(titleTimer); titleTimer = null; document.title = originalTitle; }
    }, 1000);
  }
  function showMessagePreview(text) {
    if (!behaviorCfg || open) return;
    var mobile = window.innerWidth <= 640;
    if (mobile ? behaviorCfg.messagePreviewMobile === false
               : behaviorCfg.messagePreviewDesktop === false) return;
    var bubble = document.getElementById('glc-proactive');
    var bubbleText = document.getElementById('glc-proactive-text');
    if (!bubble || !bubbleText || !text) return;
    bubbleText.textContent = String(text).slice(0, 120);
    bubble.hidden = false;
  }
  // Built-in chrome labels (Phase 3): every static label in the
  // widget markup is (re)applied through t() once the owner
  // language is known. Owner-written texts are NOT touched here.
  function applyChrome() {
    function setText(id, key) {
      var el = document.getElementById(id);
      if (el) el.textContent = t(key);
    }
    function setAttr(id, attr, key) {
      var el = document.getElementById(id);
      if (el) el.setAttribute(attr, t(key));
    }
    setAttr('glc-toggle', 'aria-label', 'chatWithUs');
    setAttr('glc-panel', 'aria-label', 'liveChat');
    setAttr('glc-close', 'aria-label', 'closeLabel');
    setText('glc-end-chat', 'endChat');
    setText('glc-identity-edit', 'edit');
    setText('glc-closed-title', 'closedTitle');
    setText('glc-closed-text', 'closedText');
    setText('glc-start-new', 'startNewChat');
    setText('glc-download-transcript', 'downloadTranscript');
    updateIdentity();
    setAttr('glc-proactive-close', 'aria-label', 'dismiss');
    setText('glc-faq-title', 'faqTitle');
    setText('glc-help-link', 'helpCentre');
    var orderBtnEl = document.getElementById('glc-order-btn');
    if (orderBtnEl) orderBtnEl.textContent = '📦 ' + t('trackOrder');
    setText('glc-profile-text', 'profile');
    setAttr('glc-profile-name', 'placeholder', 'name');
    setAttr('glc-profile-phone', 'placeholder', 'phone');
    setAttr('glc-profile-email', 'placeholder', 'email');
    setText('glc-profile-save', 'save');
    setText('glc-profile-skip', 'skip');
    setText('glc-order-intro', 'orderFormIntro');
    setAttr('glc-order-number', 'placeholder', 'orderNumber');
    setAttr('glc-order-phone', 'placeholder', 'phone');
    setText('glc-order-check', 'checkStatus');
    setText('glc-order-cancel', 'cancel');
    setText('glc-csat-text', 'csat');
    setAttr('glc-csat-up', 'aria-label', 'thumbsUp');
    setAttr('glc-csat-down', 'aria-label', 'thumbsDown');
    setAttr('glc-csat-dismiss', 'aria-label', 'dismissRating');
    setAttr('glc-typing', 'aria-label', 'typingLabel');
    setAttr('glc-attach-btn', 'aria-label', 'attachLabel');
    setAttr('glc-attach-btn', 'title', 'attachLabel');
    setAttr('glc-mic-btn', 'aria-label', 'voiceLabel');
    setAttr('glc-mic-btn', 'title', 'voiceLabel');
    setAttr('glc-emoji-btn', 'aria-label', 'emojiLabel');
    setAttr('glc-send', 'aria-label', 'sendLabel');
    setAttr('glc-input', 'aria-label', 'placeholder');
    setAttr('glc-lightbox-close', 'aria-label', 'closePhoto');
    var lightboxImgEl = document.getElementById('glc-lightbox-img');
    if (lightboxImgEl) lightboxImgEl.alt = t('chatPhoto');
  }
  function applyPreChatFields() {
    if (!contentCfg) return;
    var fields = isOnlineNow ? contentCfg.preChat : contentCfg.offlineForm;
    if (!fields) fields = contentCfg.preChat;
    var map = [['glc-profile-name', 'name'], ['glc-profile-phone', 'phone'],
      ['glc-profile-email', 'email']];
    map.forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (!el) return;
      el.hidden = fields[pair[1]] === false;
      el.required = !!fields[pair[1] + 'Required'];
      if (el.required && el.placeholder.indexOf('*') === -1) el.placeholder += ' *';
    });
    var deptWrap = document.getElementById('glc-department');
    if (deptWrap && contentCfg.preChat && contentCfg.preChat.department === false) deptWrap.hidden = true;
    if (contentCfg.consentEnabled && !document.getElementById('glc-consent')) {
      var profile = document.getElementById('glc-profile');
      if (profile) {
        var label = document.createElement('label');
        label.className = 'glc-consent';
        var boxEl = document.createElement('input');
        boxEl.type = 'checkbox'; boxEl.id = 'glc-consent';
        label.appendChild(boxEl);
        label.appendChild(document.createTextNode(' ' + (contentCfg.consentText || '')));
        profile.appendChild(label);
      }
    }
  }
  function loadPreviousConversations() {
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/previous',
      { headers: { 'Accept': 'application/json' } }, 8000)
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var list = (data && data.conversations) || [];
        var home = document.getElementById('glc-home');
        if (!home || !list.length || document.getElementById('glc-previous')) return;
        var wrap = document.createElement('div');
        wrap.id = 'glc-previous'; wrap.className = 'glc-previous';
        var title = document.createElement('p');
        title.className = 'glc-faq-title'; title.textContent = t('previousChats') || 'Previous conversations';
        wrap.appendChild(title);
        list.slice(0, 5).forEach(function (c) {
          var item = document.createElement('button');
          item.type = 'button'; item.className = 'glc-faq-item';
          item.textContent = (c.status === 'closed' ? '✓ ' : '● ')
            + (c.lastMessage || ('Chat #' + c.id));
          item.addEventListener('click', function () { showThread(); });
          wrap.appendChild(item);
        });
        home.appendChild(wrap);
      }).catch(function () { /* previous chats are a bonus */ });
  }
  function renderBooking(booking) {
    var home = document.getElementById('glc-home');
    if (!home || document.getElementById('glc-booking')) return;
    var wrap = document.createElement('div');
    wrap.id = 'glc-booking'; wrap.className = 'glc-booking';
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'glc-order-btn';
    btn.textContent = t('bookAppointment');
    var form = document.createElement('div');
    form.hidden = true;
    var date = document.createElement('input');
    date.type = 'date'; date.id = 'glc-booking-date';
    date.min = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
    var time = document.createElement('select');
    time.id = 'glc-booking-time';
    (booking.times || []).forEach(function (t) {
      var o = document.createElement('option'); o.value = t; o.textContent = t; time.appendChild(o);
    });
    var name = document.createElement('input');
    name.type = 'text'; name.placeholder = t('name'); name.id = 'glc-booking-name'; name.maxLength = 120;
    var phone = document.createElement('input');
    phone.type = 'tel'; phone.placeholder = t('phone'); phone.id = 'glc-booking-phone'; phone.maxLength = 20;
    var submit = document.createElement('button');
    submit.type = 'button'; submit.className = 'glc-start'; submit.textContent = t('book');
    var status = document.createElement('p');
    status.className = 'glc-booking-status';
    btn.addEventListener('click', function () { form.hidden = !form.hidden; });
    submit.addEventListener('click', function () {
      if (submit.disabled) return;
      if (!date.value || !name.value.trim()
        || !/^01[3-9]\d{8}$/.test(phone.value.trim().replace(/[\s-]/g, ''))) {
        status.textContent = t('bookNeedDetails');
        return;
      }
      submit.disabled = true;
      status.textContent = t('bookingSending');
      fetchWithTimeout(serviceUrl + '/api/booking', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: date.value, time: time.value,
          name: name.value.trim(), phone: phone.value.trim(),
        }),
      }, 10000).then(function (r) { return r.json(); }).then(function (data) {
        submit.disabled = false;
        status.textContent = data && data.ok
          ? t('booked')
          : (lang === 'bn' ? t('bookFailed') : ((data && data.error) || t('bookFailed')));
      }).catch(function () {
        submit.disabled = false;
        status.textContent = t('bookFailed');
      });
    });
    form.appendChild(date); form.appendChild(time);
    form.appendChild(name); form.appendChild(phone);
    form.appendChild(submit); form.appendChild(status);
    wrap.appendChild(btn); wrap.appendChild(form);
    home.appendChild(wrap);
  }
  function applyConfig(cfg) {
    if (!cfg) return;
    if (cfg.widgetLanguage === 'bn' || cfg.widgetLanguage === 'en') lang = cfg.widgetLanguage;
    if (cfg.expectedReply) expectedReply = cfg.expectedReply;
    if (cfg.awayMessage) awayMessage = cfg.awayMessage;
    if (cfg.greeting) {
      greetingText = cfg.greeting;
      // Per-page greeting (owner-set, optional): product/cart/
      // checkout wording wins on those pages only.
      if (cfg.greetings) {
        var pathNow = window.location.pathname;
        if (pathNow.indexOf('/product/') === 0 && cfg.greetings.product) greetingText = cfg.greetings.product;
        else if (pathNow === '/cart' && cfg.greetings.cart) greetingText = cfg.greetings.cart;
        else if (pathNow.indexOf('/checkout') === 0 && cfg.greetings.checkout) greetingText = cfg.greetings.checkout;
      }
      var homeGreeting = document.getElementById('glc-home-greeting');
      if (homeGreeting) homeGreeting.textContent = greetingText;
      if (greetingBubble) {
        var span = greetingBubble.querySelector('.glc-text');
        if (span) span.textContent = greetingText;
      }
    }
    // Branding (feat/chat-2fa-logo): owner logo + brand name from
    // console Settings > Branding, via /api/config. logoUrl is on
    // the chat service origin; null/absent = default mark.
    var brandName = cfg.brandName || cfg.shopName;
    if (brandName) {
      var nameEl = document.getElementById('glc-shop-name');
      if (nameEl) nameEl.textContent = brandName;
      var homeNameEl = document.getElementById('glc-home-name');
      if (homeNameEl) homeNameEl.textContent = brandName;
    }
    var logoUrl = cfg.logoUrl || (cfg.branding && cfg.branding.logoUrl) || null;
    var logoEl = document.getElementById('glc-brand-logo');
    var homeAvatarEl = document.getElementById('glc-home-avatar');
    if (logoUrl && /^\/branding\/[a-f0-9]{32}\.(png|jpg|webp)$/.test(logoUrl)) {
      if (logoEl) {
        logoEl.src = serviceUrl + logoUrl;
        logoEl.alt = brandName || '';
        logoEl.hidden = false;
      }
      if (homeAvatarEl) {
        homeAvatarEl.innerHTML = '';
        var homeImg = document.createElement('img');
        homeImg.src = serviceUrl + logoUrl;
        homeImg.alt = '';
        homeAvatarEl.appendChild(homeImg);
      }
    } else {
      if (logoEl) { logoEl.hidden = true; logoEl.removeAttribute('src'); }
      if (homeAvatarEl && homeAvatarEl.querySelector('img')) {
        homeAvatarEl.innerHTML = '';
        homeAvatarEl.textContent = (brandName || 'G').charAt(0).toUpperCase();
      }
    }
    var suggested = Array.isArray(cfg.suggestedMessages) ? cfg.suggestedMessages.slice(0, 4) : [];
    var chipTexts = suggested.length ? suggested
      : (Array.isArray(cfg.quickChips) ? cfg.quickChips : []);
    if (chipTexts.length) {
      var chipsBox = document.getElementById('glc-chips');
      if (chipsBox) {
        chipsBox.innerHTML = '';
        chipTexts.forEach(function (chipText) {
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
    applyChrome();
    if (typeof cfg.online === 'boolean') setPresence(cfg.online);
    // Phase 2: FAQ on the home state
    if (cfg.help) helpCfg = cfg.help;
    if (Array.isArray(cfg.allowedDomains)) allowedDomainsCfg = cfg.allowedDomains;
    if (cfg.propertyActive === false && typeof widgetApi !== 'undefined') widgetApi.hideWidget();
    if (cfg.callsEnabled === false) {
      ['glc-call-voice', 'glc-call-video'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.hidden = true;
      });
    }
    if (Array.isArray(cfg.faqs)) renderFaqs(cfg.faqs);
    else renderHelpLink();
    // Widget appearance (PR 2): theme colour, position, country
    // rule, attention grabber.
    if (cfg.widget) {
      widgetCfg = cfg.widget;
      applyWidgetAppearance();
      scheduleAttention();
      if (widgetCfg.countryMode && widgetCfg.countryMode !== 'all'
          && Array.isArray(widgetCfg.countries) && widgetCfg.countries.length
          && !visitorCountryCode) {
        loadContext();
      }
    }
    // Phase 2: attach + order lookup visibility
    uploadsEnabled = !!cfg.uploadsEnabled;
    if (cfg.uploadMaxMb) uploadMaxMb = cfg.uploadMaxMb;
    if (cfg.photoMaxMb) uploadMaxMb = cfg.photoMaxMb;
    videoUploadEnabled = cfg.videoUploadEnabled !== false;
    if (cfg.videoMaxMb) videoMaxMb = cfg.videoMaxMb;
    if (cfg.audioMaxMb) audioMaxMb = cfg.audioMaxMb;
    if (cfg.fileMaxMb) fileMaxMb = cfg.fileMaxMb;
    var attachInputEl = document.getElementById('glc-attach-input');
    if (attachInputEl) {
      attachInputEl.accept = 'image/jpeg,image/png,image/gif,image/webp,application/pdf'
        + (videoUploadEnabled ? ',video/mp4,video/webm' : '');
    }
    var attachBtn = document.getElementById('glc-attach-btn');
    if (attachBtn) attachBtn.hidden = !uploadsEnabled;
    var micBtnEl = document.getElementById('glc-mic-btn');
    if (micBtnEl) micBtnEl.hidden = !uploadsEnabled;
    var orderBtn = document.getElementById('glc-order-btn');
    if (orderBtn) orderBtn.hidden = !cfg.orderLookupEnabled;
    csatEnabled = cfg.csatEnabled !== false;
    if (cfg.callback) callbackEnabled = cfg.callback.enabled !== false;
    if (typeof cfg.csatReasonsEnabled === 'boolean') csatReasonsEnabled = cfg.csatReasonsEnabled;
    var callbackBtn = document.getElementById('glc-callback-btn');
    if (callbackBtn) callbackBtn.hidden = !callbackEnabled || cfg.online !== false;
    if (cfg.autoReply) applyAutoReplyState(cfg.autoReply);
    typingPreviewEnabled = cfg.typingPreviewEnabled !== false;
    if (!typingPreviewEnabled) cancelDraftSync();
    if (typeof cfg.autoOpenEnabled === 'boolean') autoOpenEnabled = cfg.autoOpenEnabled;
    if (cfg.sounds) widgetSounds = cfg.sounds;
    // Phase 2: proactive bubble scheduling
    if (cfg.proactive) {
      proactiveCfg = cfg.proactive;
      scheduleProactive();
    }
    if (cfg.behavior) {
      behaviorCfg = cfg.behavior;
      var emojiBtnEl = document.getElementById('glc-emoji-btn');
      if (emojiBtnEl) emojiBtnEl.hidden = behaviorCfg.emojiEnabled === false;
      var dlEl = document.getElementById('glc-download-transcript');
      if (dlEl && behaviorCfg.emailTranscriptEnabled === false) dlEl.hidden = true;
      var mobileNow = window.innerWidth <= 640;
      if (!hasOpened && ((mobileNow && behaviorCfg.hideOnLoadMobile)
          || (!mobileNow && behaviorCfg.hideOnLoadDesktop))) {
        root.style.display = 'none';
      }
      if (typeof cfg.online === 'boolean') setPresence(cfg.online);
    }
    if (cfg.content) {
      contentCfg = cfg.content;
      if (contentCfg.homeHeading) {
        var hh = document.getElementById('glc-home-name');
        if (hh) hh.textContent = contentCfg.homeHeading;
      }
      if (contentCfg.homeText) {
        var ht = document.getElementById('glc-home-greeting');
        if (ht) ht.textContent = contentCfg.homeText;
      }
      var faqWrap = document.getElementById('glc-faq');
      if (faqWrap && contentCfg.cardKb === false) faqWrap.hidden = true;
      var startEl = document.getElementById('glc-start');
      if (startEl && contentCfg.cardChat === false) startEl.hidden = true;
      applyPreChatFields();
      if (contentCfg.cardPrevious !== false) loadPreviousConversations();
      if (typeof cfg.online === 'boolean') setPresence(cfg.online);
    }
    if (cfg.booking && cfg.booking.enabled) renderBooking(cfg.booking);
    renderDepartments(cfg.departments);
    if (Array.isArray(cfg.triggers)) {
      triggerRules = cfg.triggers;
      scheduleTriggers();
    }
  }
  function renderFaqs(faqs) {
    var wrap = document.getElementById('glc-faq');
    var list = document.getElementById('glc-faq-list');
    if (!wrap || !list) return;
    list.innerHTML = '';
    if (!faqs.length) { wrap.hidden = !(helpCfg && helpCfg.enabled); renderHelpLink(); return; }
    wrap.hidden = false;
    faqs.forEach(function (faq) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'glc-faq-item';
      b.textContent = faq.question;
      b.addEventListener('click', function () {
        if (chatClosed) { showThread(); showNotice(t('closedTitle') + '. ' + t('closedText')); return; }
        showThread();
        addBubble('customer', faq.question, null);
        addBubble('system', faq.answer, null);
        var talk = document.createElement('button');
        talk.type = 'button';
        talk.className = 'glc-talk-btn';
        talk.textContent = t('talkToUs');
        talk.addEventListener('click', function () {
          talk.remove();
          if (input.focus) input.focus();
        });
        box.appendChild(talk);
        box.scrollTop = box.scrollHeight;
      });
      list.appendChild(b);
    });
    renderHelpLink();
  }
  // Knowledge Base link in the FAQ area (PR 2): opens the public
  // help page on the chat service in a new tab.
  function renderHelpLink() {
    var link = document.getElementById('glc-help-link');
    var wrap = document.getElementById('glc-faq');
    if (!link) return;
    if (helpCfg && helpCfg.enabled && helpCfg.url) {
      link.href = serviceUrl + helpCfg.url;
      link.textContent = t('helpCentre');
      link.hidden = false;
      if (wrap) wrap.hidden = false;
    } else {
      link.hidden = true;
    }
  }
  // Widget appearance (PR 2). Mirrors lib/chat-tawk.js rules:
  // theme colour null = neon design untouched; unknown country
  // always shows the widget.
  function applyWidgetAppearance() {
    if (typeof applyDomainRestriction === 'function' && typeof widgetApi !== 'undefined') applyDomainRestriction();
    if (!widgetCfg) return;
    if (widgetCfg.themeColor && /^#[0-9a-f]{6}$/i.test(widgetCfg.themeColor)) {
      root.style.setProperty('--glc-theme', widgetCfg.themeColor);
      root.classList.add('glc-themed');
    } else {
      root.classList.remove('glc-themed');
      root.style.removeProperty('--glc-theme');
    }
    root.classList.toggle('glc-left', widgetCfg.position === 'left');
    applyCountryRule();
  }
  function applyCountryRule() {
    if (!widgetCfg) return;
    var mode = widgetCfg.countryMode || 'all';
    var codes = Array.isArray(widgetCfg.countries) ? widgetCfg.countries : [];
    var visible = true;
    if (mode !== 'all' && codes.length && visitorCountryCode) {
      var listed = codes.indexOf(visitorCountryCode) !== -1;
      visible = mode === 'only' ? listed : !listed;
    }
    root.style.display = visible ? '' : 'none';
    if (!visible && open) setOpen(false);
  }
  // Attention grabber: bubble + optional button animation, once
  // per visit (dismissing the bubble remembers for the session).
  function scheduleAttention() {
    var att = widgetCfg && widgetCfg.attention;
    if (!att || !att.enabled || !att.text) return;
    var dismissed = false;
    try { dismissed = sessionStorage.getItem('glc-attention-dismissed') === '1'; } catch (e) { /* ignore */ }
    if (dismissed || open || hasOpened || attentionTimer !== null) return;
    var delay = Math.max(0, Number(att.delaySeconds) || 0) * 1000;
    attentionTimer = setTimeout(function () {
      attentionTimer = null;
      if (open || hasOpened || Object.keys(renderedIds).length > 0) return;
      var bubble = document.getElementById('glc-proactive');
      var text = document.getElementById('glc-proactive-text');
      if (!bubble || !text || !bubble.hidden) return;
      text.textContent = att.text;
      bubble.hidden = false;
      if (att.animation !== false) root.classList.add('glc-attention');
    }, delay);
  }
  function scheduleProactive() {
    if (!proactiveCfg || !proactiveCfg.enabled) return;
    var dismissed = false;
    try { dismissed = localStorage.getItem('glc-proactive-dismissed') === '1'; } catch (e) { /* ignore */ }
    if (dismissed || open || hasOpened) return;
    if (proactiveTimer !== null) return; // already scheduled
    var delay = Math.max(0, Number(proactiveCfg.delaySeconds) || 0) * 1000;
    proactiveTimer = setTimeout(function () {
      proactiveTimer = null;
      // Never over an open chat, and never once a conversation
      // exists (any real message rendered).
      if (open || hasOpened || Object.keys(renderedIds).length > 0) return;
      var bubble = document.getElementById('glc-proactive');
      var text = document.getElementById('glc-proactive-text');
      if (!bubble || !text) return;
      var isProduct = window.location.pathname.indexOf('/product/') === 0;
      text.textContent = (isProduct && proactiveCfg.productMessage)
        ? proactiveCfg.productMessage : (proactiveCfg.message || '');
      if (!text.textContent) return;
      bubble.hidden = false;
    }, delay);
  }
  function hideProactive(remember) {
    var bubble = document.getElementById('glc-proactive');
    if (bubble) bubble.hidden = true;
    root.classList.remove('glc-attention');
    if (attentionTimer !== null) { clearTimeout(attentionTimer); attentionTimer = null; }
    if (remember) {
      try { sessionStorage.setItem('glc-attention-dismissed', '1'); } catch (e) { /* ignore */ }
    }
    if (proactiveTimer !== null) { clearTimeout(proactiveTimer); proactiveTimer = null; }
    if (remember) {
      try { localStorage.setItem('glc-proactive-dismissed', '1'); } catch (e) { /* ignore */ }
    }
  }
  function renderDepartments(departments) {
    var wrap = document.getElementById('glc-department');
    var select = document.getElementById('glc-department-select');
    var label = document.getElementById('glc-department-label');
    if (!wrap || !select) return;
    var list = departments && departments.pickerEnabled && Array.isArray(departments.list)
      ? departments.list : [];
    if (!list.length) { wrap.hidden = true; return; }
    if (label) label.textContent = t('departmentLabel');
    select.innerHTML = '';
    var any = document.createElement('option');
    any.value = '';
    any.textContent = t('departmentAny');
    select.appendChild(any);
    list.forEach(function (d) {
      var opt = document.createElement('option');
      opt.value = String(d.id);
      opt.textContent = d.name;
      select.appendChild(opt);
    });
    if (selectedDepartmentId
      && list.some(function (d) { return Number(d.id) === Number(selectedDepartmentId); })) {
      select.value = String(selectedDepartmentId);
    } else {
      selectedDepartmentId = null;
      select.value = '';
    }
    wrap.hidden = false;
    if (!select.getAttribute('data-bound')) {
      select.setAttribute('data-bound', '1');
      select.addEventListener('change', function () {
        selectedDepartmentId = parseInt(select.value, 10) || null;
        try {
          if (selectedDepartmentId) {
            localStorage.setItem('glc-department-id', String(selectedDepartmentId));
          } else {
            localStorage.removeItem('glc-department-id');
          }
        } catch (e) { /* ignore */ }
      });
    }
  }
  // Triggers: owner rules (Settings > Triggers) — time on page,
  // page URL contains, returning visitor, widget opened. Each
  // rule fires once per session (sessionStorage), as the
  // proactive bubble while the chat is closed, or as a message
  // bubble when the widget is open. Mirrors lib/chat-tawk.js.
  function triggerFired(rule) {
    try { return sessionStorage.getItem('glc-trigger-' + rule.id) === '1'; }
    catch (e) { return false; }
  }
  function fireTrigger(rule) {
    if (!rule || !rule.message || triggerFired(rule)) return;
    // A real conversation already exists: never interrupt it,
    // except the widget-opened greeting rule.
    if (rule.conditionType !== 'widget_opened'
      && Object.keys(renderedIds).length > 0) return;
    try { sessionStorage.setItem('glc-trigger-' + rule.id, '1'); } catch (e) { /* ignore */ }
    if (open) {
      showThread();
      addBubble('admin', rule.message, null);
      return;
    }
    var bubble = document.getElementById('glc-proactive');
    var text = document.getElementById('glc-proactive-text');
    if (!bubble || !text) return;
    text.textContent = rule.message;
    bubble.hidden = false;
  }
  function scheduleTriggers() {
    (triggerRules || []).forEach(function (rule) {
      if (!rule || triggerFired(rule) || triggerTimers[rule.id]) return;
      if (rule.conditionType === 'time_on_page') {
        var need = parseInt(rule.conditionValue, 10);
        if (!Number.isFinite(need) || need < 1) return;
        var wait = Math.max(0, need * 1000 - (Date.now() - pageLoadedAt));
        triggerTimers[rule.id] = setTimeout(function () {
          delete triggerTimers[rule.id];
          fireTrigger(rule);
        }, wait);
      } else if (rule.conditionType === 'url_contains') {
        if (rule.conditionValue
          && window.location.pathname.indexOf(rule.conditionValue) !== -1) {
          triggerTimers[rule.id] = setTimeout(function () {
            delete triggerTimers[rule.id];
            fireTrigger(rule);
          }, 800);
        }
      } else if (rule.conditionType === 'returning_visitor') {
        if (visitCount > 1) {
          triggerTimers[rule.id] = setTimeout(function () {
            delete triggerTimers[rule.id];
            fireTrigger(rule);
          }, 800);
        }
      }
      // widget_opened fires from setOpen below.
    });
  }
  function fireWidgetOpenedTriggers() {
    (triggerRules || []).forEach(function (rule) {
      if (rule && rule.conditionType === 'widget_opened') fireTrigger(rule);
    });
  }
  function loadConfig() {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve();
    return fetchWithTimeout(serviceUrl + '/api/config', { headers: { 'Accept': 'application/json' } })
      .then(function (res) { if (!res.ok) throw new Error('config ' + res.status); return res.json(); })
      .then(function (data) { applyConfig(data && data.config); })
      .catch(function () { setPresence(false); });
  }
  function checkPresence() {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve();
    lastPresenceAt = Date.now();
    return fetchWithTimeout(serviceUrl + '/api/presence', { headers: { 'Accept': 'application/json' } })
      .then(function (res) { if (!res.ok) throw new Error('presence ' + res.status); return res.json(); })
      .then(function (data) {
        if (data && data.expectedReply) expectedReply = data.expectedReply;
        if (data && data.awayMessage) awayMessage = data.awayMessage;
        setPresence(!!(data && data.online));
      })
      .catch(function () { setPresence(false); });
  }

  function setBadge() {
    if (!badge) return;
    if (unseenAdmin > 0) { badge.textContent = String(unseenAdmin); badge.hidden = false; }
    else badge.hidden = true;
  }

  var lastCustomerTs = 0;
  function updateSeen(adminSeenAt) {
    if (!seenEl) return;
    // Seen only when the agent saw AT/AFTER my last message
    // (audit: an old admin_seen_at showed "Seen" under a brand
    // new message nobody had read yet).
    var seenTs = adminSeenAt ? Date.parse(adminSeenAt) : 0;
    if (!lastCustomerTs || !seenTs || seenTs < lastCustomerTs) {
      seenEl.hidden = true; return;
    }
    seenEl.setAttribute('data-glc-ts', adminSeenAt);
    seenEl.textContent = t('seen') + liveLabel(adminSeenAt);
    seenEl.hidden = false;
  }
  function markSeen() {
    if (!serviceUrl || typeof fetch !== 'function' || !open) return;
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/seen', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }).catch(function () { /* best effort */ });
  }

  function refresh() {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve();
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve();
    // since_id: poll only for NEW messages (fix/chat-www-cors) —
    // re-downloading the whole history every 5 seconds wastes a
    // mobile customer's data on a long conversation. Status /
    // blocked / CSAT / Seen still ride every answer.
    var pollUrl = serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/messages'
      + (lastSeenId > 0 ? '?since_id=' + encodeURIComponent(lastSeenId) : '');
    return fetchWithTimeout(pollUrl, {
      headers: { 'Accept': 'application/json' },
    })
      .then(function (res) { if (!res.ok) throw new Error('messages ' + res.status); return res.json(); })
      .then(function (data) {
        var messages = (data && data.messages) || [];
        var sawAdmin = false;
        var newAdminCount = 0;
        var lastAdminPreviewText = '';
        // First poll after load (or after a conversation switch)
        // renders history — old agent messages must not auto-open
        // the widget or play a sound. Only later polls count.
        var isBaselinePoll = !pollBaselineDone;
        messages.forEach(function (m) {
          if (renderedIds[m.id]) return;
          renderedIds[m.id] = true;
          if (m.id > lastSeenId) lastSeenId = m.id;
          addBubble(m.sender, m.message, m.created_at, m.attachment, m.senderName);
          if (m.sender === 'customer' && m.created_at) {
            lastCustomerTs = Math.max(lastCustomerTs, Date.parse(m.created_at) || 0);
          }
          if (m.sender === 'admin' || m.sender === 'bot') {
            sawAdmin = true;
            newAdminCount += 1;
            if (m.message) lastAdminPreviewText = m.message;
            if (!open) unseenAdmin += 1;
          }
        });
        var knownCount = Object.keys(renderedIds).length;
        if (knownCount > 0) hideProactive(false);
        if (knownCount > 0 && !inThread && open) showThread();
        if (sawAdmin) { setTypingVisible(false); markSeen(); }
        if (loadFailedShown) { loadFailedShown = false; hideNotice(); }
        setBlocked(!!(data && data.blocked));
        if (data && data.csatRating) csatRating = data.csatRating;
        if (data && data.profile) applyServerProfile(data.profile);
        if (data && data.autoReply) applyAutoReplyState(data.autoReply);
        if (data && data.queue) applyQueue(data.queue);
        if (data && typeof data.callbackEnabled === 'boolean') callbackEnabled = data.callbackEnabled;
        if (data && data.account) applyAccountIdentity(data.account);
        // Agent closed it (or another tab started a new chat):
        // reflect within one poll, composer locked / fresh thread.
        var statusClosed = data && (data.status === 'closed' || data.status === 'resolved');
        if (data && typeof data.autoOpenEnabled === 'boolean') {
          autoOpenEnabled = data.autoOpenEnabled;
        }
        var switchedConversation = !!(data && data.conversationId && conversationId
          && data.conversationId !== conversationId);
        if (switchedConversation) {
          // A different conversation than the one on screen (new
          // chat started in another tab): fresh thread, full reload
          // of its messages, never a mix of two chats.
          conversationId = data.conversationId;
          pollBaselineDone = false;
          resetThreadForNewChat();
          setClosed(statusClosed);
          setTimeout(refresh, 100);
        } else {
          if (data && data.conversationId) conversationId = data.conversationId;
          if (statusClosed && !chatClosed) {
            if (open && !inThread) showThread();
            setClosed(true);
          } else if (!statusClosed && chatClosed && data && data.status === 'open'
            && data.conversationId && conversationId === data.conversationId) {
            // Same conversation open again: an agent reopened it
            // from History — composer unlocks on this poll.
            setClosed(false);
          }
        }
        maybePushContext();
        maybeShowCsat(data && data.status, Object.keys(renderedIds).length);
        updateSeen(data && data.adminSeenAt);
        // New agent message (incl. after an agent reopened a chat
        // the customer had ended): play the widget sound, and
        // auto-open the minimized box when the owner toggle is on.
        // Never for history (baseline poll), a conversation switch,
        // or a closed chat.
        if (!isBaselinePoll && !switchedConversation && newAdminCount > 0
          && !statusClosed) {
          playWidgetSound('widget');
          flashTabTitle();
          if (!open) showMessagePreview(lastAdminPreviewText);
          if (!open && autoOpenEnabled) {
            setOpen(true);
            showThread();
          }
        }
        if (!switchedConversation) pollBaselineDone = true;
        reportCurrentPage(false);
        setBadge();
        if (open) {
          fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/typing', {
            headers: { 'Accept': 'application/json' },
          }, 8000)
            .then(function (r) { return r.json(); })
            .then(function (ty) { setTypingVisible(!!(ty && ty.typing)); })
            .catch(function () { /* best effort */ });
          if (Date.now() - lastPresenceAt > 30000) checkPresence();
        }
      })
      .catch(function () {
        // Once per outage, and never silently when the customer is
        // looking at the panel — a mid-conversation outage used to
        // fail with no notice at all (fix/chat-www-cors). The flag
        // resets on the next successful poll.
        if (!loadFailedShown && (open || Object.keys(renderedIds).length === 0)) {
          loadFailedShown = true;
          showNotice(t('unavailable'));
          setPresence(false);
        }
      });
  }

  // Sends run one at a time, in order (fix/chat-www-cors): a double
  // tap / Enter+click cannot race two POSTs or render replies out
  // of order, and a second message typed while the first is in
  // flight is queued, not dropped.
  var sendQueue = Promise.resolve();
  function send(text) {
    var run = sendQueue.then(function () { return sendNow(text); });
    sendQueue = run.then(function () {}, function () {});
    return run;
  }
  function sendNow(text) {
    var message = String(text || '').trim();
    if (!message) return Promise.resolve(false);
    if (message.length > 2000) {
      showNotice(t('tooLong'));
      return Promise.resolve(false);
    }
    if (chatClosed) {
      showNotice(t('closedTitle') + '. ' + t('closedText'));
      return Promise.resolve(false);
    }
    if (contextStale() && !contextPromise && typeof fetch === 'function') {
      return loadContext().then(function () { return sendNow(text); });
    }
    if (!serviceUrl || typeof fetch !== 'function') {
      showNotice(t('unavailable'));
      return Promise.resolve(false);
    }
    var payload = Object.assign({ message: message }, contextFields());
    if (profile) {
      if (profile.name) payload.name = profile.name;
      if (profile.phone) payload.phone = profile.phone;
      if (profile.email) payload.email = profile.email;
    }
    return fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) {
            if (data && data.closed) setClosed(true);
            showNotice(((res.status === 400 || res.status === 403 || res.status === 409 || res.status === 413 || res.status === 429) && data && data.error) || t('couldNotSend'));
            return false;
          }
          var saved = (data && data.message) || null;
          if (saved && saved.id && !renderedIds[saved.id]) {
            renderedIds[saved.id] = true;
            if (saved.id > lastSeenId) lastSeenId = saved.id;
            addBubble(saved.sender || 'customer', saved.message, saved.created_at, saved.attachment);
            lastCustomerTs = Math.max(lastCustomerTs,
              saved.created_at ? (Date.parse(saved.created_at) || Date.now()) : Date.now());
            updateSeen(null);
          } else if (!saved) {
            addBubble('customer', message, null);
          }
          hideNotice();
          playWidgetSound('sent');
          applyBotAnswer(data && data.autoReply);
          reportCurrentPage(true);
          setTimeout(refresh, 800);
          return true;
        });
      })
      .catch(function () {
        showNotice(t('couldNotSend'));
        return false;
      });
  }

  function profileHasDetails() {
    return !!(profile && (profile.name || profile.phone || profile.email));
  }
  // Signed-in account identity from the chat service: the account
  // name/photo win over typed details, the name form is skipped
  // (the shop already knows the name), and the home + thread show
  // "Chatting as <name>" with the profile photo. The photo is only
  // ever a shop-uploads path on this origin — anything else is
  // ignored here too, not just on the servers.
  function applyAccountIdentity(account) {
    if (!account) return;
    var photo = typeof account.photoUrl === 'string'
      && /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*\.(webp|jpg|jpeg|png|gif)$/i.test(account.photoUrl)
      && account.photoUrl.indexOf('..') === -1
      ? account.photoUrl : null;
    accountIdentity = {
      signedIn: !!account.signedIn,
      name: account.name ? String(account.name).slice(0, 120) : null,
      photoUrl: photo,
    };
    if (accountIdentity.name) {
      profile = {
        name: accountIdentity.name,
        phone: (profile && profile.phone) || '',
        email: (profile && profile.email) || '',
      };
      try { localStorage.setItem('glc-profile', JSON.stringify(profile)); } catch (e) { /* ignore */ }
      profileAsked = true;
      try { localStorage.setItem('glc-profile-asked', '1'); } catch (e) { /* ignore */ }
    }
    updateIdentity();
    if (inThread && !editingProfile) maybeAskProfile();
  }
  // "Chatting as <name>" + Edit: details are remembered, so this
  // is how the customer corrects them without being asked again.
  // A signed-in account shows its profile photo beside the name.
  function updateIdentity() {
    var homeAccount = document.getElementById('glc-home-account');
    if (homeAccount) {
      var homeText = document.getElementById('glc-home-account-text');
      var homePhoto = document.getElementById('glc-home-account-photo');
      if (accountIdentity.name) {
        if (homeText) homeText.textContent = t('chattingAs') + ' ' + accountIdentity.name;
        if (homePhoto) {
          if (accountIdentity.photoUrl) { homePhoto.src = accountIdentity.photoUrl; homePhoto.hidden = false; }
          else { homePhoto.hidden = true; homePhoto.removeAttribute('src'); }
        }
        homeAccount.hidden = false;
      } else {
        homeAccount.hidden = true;
      }
    }
    var bar = document.getElementById('glc-identity');
    var text = document.getElementById('glc-identity-text');
    if (!bar || !text) return;
    var who = accountIdentity.name
      || (profile && (profile.name || profile.email || profile.phone));
    if (!who || !inThread) { bar.hidden = true; return; }
    text.textContent = t('chattingAs') + ' ' + who;
    var photoEl = document.getElementById('glc-identity-photo');
    if (photoEl) {
      if (accountIdentity.photoUrl) { photoEl.src = accountIdentity.photoUrl; photoEl.hidden = false; }
      else { photoEl.hidden = true; photoEl.removeAttribute('src'); }
    }
    bar.hidden = false;
  }
  // Server-remembered profile wins over local blanks: once name /
  // email / phone were given (on any device with this visitor
  // cookie, or derived from an old conversation), never ask again.
  function applyServerProfile(serverProfile) {
    if (!serverProfile) return;
    var merged = {
      name: serverProfile.name || (profile && profile.name) || '',
      phone: serverProfile.phone || (profile && profile.phone) || '',
      email: serverProfile.email || (profile && profile.email) || '',
    };
    if (merged.name || merged.phone || merged.email) {
      profile = merged;
      try { localStorage.setItem('glc-profile', JSON.stringify(profile)); } catch (e) { /* ignore */ }
    }
    if (serverProfile.asked || serverProfile.hasDetails) {
      profileAsked = true;
      try { localStorage.setItem('glc-profile-asked', '1'); } catch (e) { /* ignore */ }
    } else if (profileAsked && !profileSyncDone && serviceUrl && typeof fetch === 'function') {
      // Asked/skipped before this feature (local flag only): tell
      // the server once so the skip is remembered everywhere.
      profileSyncDone = true;
      fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/profile', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipped: true }),
      }).catch(function () { /* local flag still protects this browser */ });
    }
    updateIdentity();
    if (inThread && !editingProfile) maybeAskProfile();
  }
  function maybeAskProfile() {
    var boxEl = document.getElementById('glc-profile');
    if (!boxEl) return;
    if (editingProfile) { boxEl.hidden = false; return; }
    // Asked at most once per visitor, ever: saved details, a skip,
    // a closed chat, or a signed-in account whose name the shop
    // already knows all mean no form. Edit is the only way back.
    if (chatClosed || profileHasDetails() || profileAsked || accountIdentity.name) { boxEl.hidden = true; return; }
    boxEl.hidden = false;
    var text = document.getElementById('glc-profile-text');
    if (text) text.textContent = t('profile');
    var skip = document.getElementById('glc-profile-skip');
    if (skip) skip.textContent = t('skip');
  }
  function postProfile(payload) {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve(false);
    return fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/profile', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload),
    }).then(function (res) {
      if (!res.ok) return false;
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (data && data.profile) applyServerProfile(data.profile);
        return true;
      });
    }).catch(function () { return false; });
  }
  function dismissProfile(save) {
    var boxEl = document.getElementById('glc-profile');
    var wasEditing = editingProfile;
    if (save) {
      var entered = {
        name: ((document.getElementById('glc-profile-name') || {}).value || '').trim(),
        phone: ((document.getElementById('glc-profile-phone') || {}).value || '').trim(),
        email: ((document.getElementById('glc-profile-email') || {}).value || '').trim(),
      };
      if (entered.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entered.email)) {
        showNotice(t('invalidEmail')); return;
      }
      if (entered.phone && entered.phone.replace(/\D/g, '').length < 7) {
        showNotice(t('invalidPhone')); return;
      }
      if (entered.name || entered.phone || entered.email) {
        // Blank fields keep the remembered value (never overwrite
        // a known name/email with nothing).
        profile = {
          name: entered.name || (profile && profile.name) || '',
          phone: entered.phone || (profile && profile.phone) || '',
          email: entered.email || (profile && profile.email) || '',
        };
        try { localStorage.setItem('glc-profile', JSON.stringify(profile)); } catch (e) { /* ignore */ }
        postProfile(profile).then(function (ok) {
          if (!ok) showNotice(t('couldNotSend'));
        });
      } else if (!wasEditing) {
        postProfile({ skipped: true });
      }
    } else if (!wasEditing) {
      // Skip is remembered on the server too — never nag again.
      postProfile({ skipped: true });
    }
    editingProfile = false;
    profileAsked = true;
    try { localStorage.setItem('glc-profile-asked', '1'); } catch (e) { /* ignore */ }
    if (boxEl) boxEl.hidden = true;
    updateIdentity();
  }
  function openProfileEditor() {
    editingProfile = true;
    var boxEl = document.getElementById('glc-profile');
    if (!boxEl) return;
    var nameEl = document.getElementById('glc-profile-name');
    var phoneEl = document.getElementById('glc-profile-phone');
    var emailEl = document.getElementById('glc-profile-email');
    if (nameEl) nameEl.value = (profile && profile.name) || '';
    if (phoneEl) phoneEl.value = (profile && profile.phone) || '';
    if (emailEl) emailEl.value = (profile && profile.email) || '';
    var text = document.getElementById('glc-profile-text');
    if (text) text.textContent = t('editDetails');
    var skip = document.getElementById('glc-profile-skip');
    if (skip) skip.textContent = t('cancel');
    boxEl.hidden = false;
    if (nameEl && nameEl.focus) nameEl.focus();
  }
  // Closed view: read-only thread, composer replaced by a
  // prominent Start new chat. CSAT (existing setting) may still
  // show — skippable, never blocks closing or starting again.
  var chatBlocked = false;
  function setBlocked(blocked) {
    if (blocked === chatBlocked) {
      if (blocked && open && inThread) showNotice(t('blocked'));
      return;
    }
    chatBlocked = blocked;
    if (blocked) cancelDraftSync();
    // Blocked: composer disabled with a plain notice (audit: it
    // stayed enabled and every send failed one by one). Unblock
    // on a later poll re-enables it.
    if (form) {
      Array.prototype.forEach.call(form.querySelectorAll('button, textarea'), function (el) {
        el.disabled = blocked;
      });
    }
    if (blocked) showNotice(t('blocked'));
    else hideNotice();
  }
  function setClosed(closed) {
    chatClosed = !!closed;
    if (chatClosed) cancelDraftSync();
    var dl = document.getElementById('glc-download-transcript');
    if (dl && serviceUrl) {
      dl.href = serviceUrl + '/api/conversations/' + encodeURIComponent(identifier)
        + '/transcript' + (conversationId ? '?conversationId=' + conversationId : '');
    }
    var panelEl = document.getElementById('glc-closed');
    if (panelEl) panelEl.hidden = !chatClosed;
    if (form) form.hidden = chatClosed;
    var endBtn = document.getElementById('glc-end-chat');
    if (endBtn) endBtn.hidden = chatClosed || !inThread;
    if (chatClosed) {
      hideHumanButton();
      var queueBar = document.getElementById('glc-queue');
      if (queueBar) queueBar.hidden = true;
      hideCallbackForm();
      setTypingVisible(false);
      var orderFormEl = document.getElementById('glc-order-form');
      if (orderFormEl) orderFormEl.hidden = true;
      var emojiMenuEl = document.getElementById('glc-emoji-menu');
      if (emojiMenuEl) emojiMenuEl.hidden = true;
      if (!editingProfile) {
        var profileEl = document.getElementById('glc-profile');
        if (profileEl) profileEl.hidden = true;
      }
    }
    updateIdentity();
    maybeShowCsat(chatClosed ? 'closed' : 'open', Object.keys(renderedIds).length);
  }
  function resetThreadForNewChat() {
    humanRequested = false;
    humanButtonEl = null;
    box.innerHTML = '';
    renderedIds = {};
    lastSeenId = 0;
    lastSender = null;
    lastTs = 0;
    csatRating = null;
    pendingCsatReason = null;
    var queueBar2 = document.getElementById('glc-queue');
    if (queueBar2) queueBar2.hidden = true;
    hideCallbackForm();
    noticeEl = null;
    greeted = true;
    greetingBubble = addBubble('admin', greetingText, null);
    hideNotice();
  }
  function endChat() {
    if (chatClosed) return;
    if (typeof window.confirm === 'function' && !window.confirm(t('closeConfirm'))) return;
    var endBtn = document.getElementById('glc-end-chat');
    if (endBtn) endBtn.disabled = true;
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/close', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: '{}',
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (endBtn) endBtn.disabled = false;
        if (!res.ok) { showNotice(t('couldNotClose')); return; }
        if (data.conversationId) conversationId = data.conversationId;
        if (data.csatRating) csatRating = data.csatRating;
        if (data.profile) applyServerProfile(data.profile);
        setClosed(true);
        box.scrollTop = box.scrollHeight;
      });
    }).catch(function () {
      if (endBtn) endBtn.disabled = false;
      showNotice(t('couldNotClose'));
    });
  }
  function startNewChat() {
    var btn = document.getElementById('glc-start-new');
    if (btn) btn.disabled = true;
    // Fresh signed token first, so the new chat carries the current
    // account identity even if this page has been open a while.
    if (contextStale() && !contextPromise && typeof fetch === 'function') {
      loadContext().then(function () {
        if (btn) btn.disabled = false;
        startNewChat();
      });
      return;
    }
    var payload = Object.assign({}, contextFields());
    if (profile) {
      if (profile.name) payload.name = profile.name;
      if (profile.phone) payload.phone = profile.phone;
      if (profile.email) payload.email = profile.email;
    }
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/new', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (btn) btn.disabled = false;
        if (!res.ok) {
          showNotice((data && data.error) || t('couldNotStartNew'));
          return;
        }
        if (data.profile) applyServerProfile(data.profile);
        if (data.created) {
          conversationId = data.conversationId || null;
          resetThreadForNewChat();
        }
        setClosed(false);
        showThread();
        if (input.focus) input.focus();
        refresh();
      });
    }).catch(function () {
      if (btn) btn.disabled = false;
      showNotice(t('couldNotStartNew'));
    });
  }

  function showThread() {
    inThread = true;
    if (home) home.hidden = true;
    if (thread) thread.hidden = false;
    var endBtn = document.getElementById('glc-end-chat');
    if (endBtn) endBtn.hidden = chatClosed;
    updateIdentity();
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
    if (open) { hasOpened = true; hideProactive(false); fireWidgetOpenedTriggers(); }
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
      loadContext();
      loadConfig();
      checkPresence();
      refresh();
      markSeen();
      if (inThread && input.focus) input.focus();
    }
  }

  toggle.addEventListener('click', function () {
    if (!open && behaviorCfg && behaviorCfg.clickAction === 'popout') {
      window.open(serviceUrl + (behaviorCfg.directChatUrl || '/chat'), '_blank', 'noopener');
      return;
    }
    if (behaviorCfg && behaviorCfg.clickAction === 'slide') root.classList.add('glc-slide');
    root.style.display = '';
    setOpen(!open);
  });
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
  var endChatBtn = document.getElementById('glc-end-chat');
  if (endChatBtn) endChatBtn.addEventListener('click', endChat);
  var startNewBtn = document.getElementById('glc-start-new');
  if (startNewBtn) startNewBtn.addEventListener('click', startNewChat);
  var identityEditBtn = document.getElementById('glc-identity-edit');
  if (identityEditBtn) identityEditBtn.addEventListener('click', openProfileEditor);

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(110, input.scrollHeight) + 'px';
  }
  // Live typing preview sync: send the current unsent draft to
  // the chat service so the agent console can show it live.
  // Debounced 500ms after the last change, but never held back
  // more than ~900ms during continuous typing; erasing
  // everything syncs at once so the preview clears immediately.
  // Capped at 500 chars (the console preview cap). Best-effort
  // only: a failed sync is silent and the next change retries —
  // it must never break typing or sending. Nothing is sent
  // while the owner toggle is off, or the chat is closed or
  // this visitor is blocked (the server enforces the same).
  function cancelDraftSync() {
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
    draftPendingSince = 0;
    lastDraftSentText = null;
  }
  function sendDraftSync() {
    draftTimer = null;
    draftPendingSince = 0;
    if (!typingPreviewEnabled || chatClosed || chatBlocked
      || !serviceUrl || typeof fetch !== 'function') return;
    var text = String(input.value || '').slice(0, 500);
    if (text === lastDraftSentText) return;
    lastDraftSentText = text;
    fetchWithTimeout(serviceUrl + '/api/conversations/'
      + encodeURIComponent(identifier) + '/typing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draft: text }),
    }, 5000).catch(function () {
      // Silent: forget we sent it so the next change retries.
      if (lastDraftSentText === text) lastDraftSentText = null;
    });
  }
  function queueDraftSync() {
    if (!typingPreviewEnabled || chatClosed || chatBlocked) return;
    if (!String(input.value || '').trim()) {
      // Cleared (erased, or just sent): sync now.
      if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
      draftPendingSince = 0;
      sendDraftSync();
      return;
    }
    var now = Date.now();
    if (!draftPendingSince) draftPendingSince = now;
    var delay = Math.min(500, Math.max(0, 900 - (now - draftPendingSince)));
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(sendDraftSync, delay);
  }
  var lastTypingPingAt = 0;
  input.addEventListener('input', function () {
    autoGrow();
    queueDraftSync();
    if (input.value.length >= 2000) showNotice(t('tooLong'));
    // Customer typing indicator for the console (throttled).
    if (input.value.trim() && !chatClosed && serviceUrl
      && typeof fetch === 'function'
      && Date.now() - lastTypingPingAt > 2500) {
      lastTypingPingAt = Date.now();
      fetchWithTimeout(serviceUrl + '/api/conversations/'
        + encodeURIComponent(identifier) + '/typing', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }, 5000).catch(function () { /* best effort */ });
    }
  });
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
    if (!String(value || '').trim()) return;
    input.value = '';
    autoGrow();
    queueDraftSync();
    send(value).then(function (ok) {
      // A failed send gives the customer their words back
      // (fix/chat-www-cors) — the notice says it failed, and the
      // text is sitting in the composer ready to retry instead of
      // having to be retyped. Never overwrites newer typing.
      if (!ok && !input.value) {
        input.value = value;
        autoGrow();
        queueDraftSync();
      }
    });
  });

  // ---- CSAT prompt (once per chat, after close, dismissible) ----
  function maybeShowCsat(status, messageCount) {
    var el = document.getElementById('glc-csat');
    if (!el) return;
    var show = csatEnabled && (status === 'closed' || status === 'resolved') && !csatRating
      && String(csatDismissedFor || '') !== String(conversationId || '')
      && messageCount > 0;
    el.hidden = !show;
    if (show) {
      var text = document.getElementById('glc-csat-text');
      if (text) text.textContent = t('csat');
    }
  }
  var pendingCsatRating = null;
  function sendCsat(rating, comment, reason) {
    var el = document.getElementById('glc-csat');
    if (!serviceUrl || typeof fetch !== 'function') {
      showNotice(t('unavailable'));
      return;
    }
    if (el) el.hidden = true;
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/csat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ rating: rating, comment: comment || '', reason: reason || pendingCsatReason || '', conversationId: conversationId }),
    }).then(function (res) {
      // 409 = already rated / not closed yet: the first rating
      // stands, thanking the customer is still honest.
      if (res.ok || res.status === 409) {
        csatRating = rating;
        showNotice(t('csatThanks'));
        setTimeout(hideNotice, 4000);
        return;
      }
      throw new Error('csat ' + res.status);
    }).catch(function () {
      // Never thank for a rating that did not save
      // (fix/chat-www-cors): say so and offer the prompt again.
      showNotice(t('couldNotSend'));
      if (el) el.hidden = false;
    });
  }
  // CSAT reason chips (Bangla labels, fixed keys the server
  // counts in Reports). Optional — tapping again deselects.
  var CSAT_REASON_LABELS = {
    1: [['fast_reply', 'দ্রুত উত্তর'], ['helpful', 'সহায়ক উত্তর'],
      ['solved', 'সমস্যার সমাধান হয়েছে'], ['polite', 'ভদ্র ব্যবহার']],
    '-1': [['slow_reply', 'দেরিতে উত্তর'], ['not_helpful', 'সহায়ক হয়নি'],
      ['not_solved', 'সমস্যার সমাধান হয়নি'], ['wrong_info', 'ভুল তথ্য']],
  };
  function renderCsatReasons(rating) {
    var boxEl = document.getElementById('glc-csat-reasons');
    if (!boxEl) return;
    boxEl.innerHTML = '';
    if (!csatReasonsEnabled) return;
    (CSAT_REASON_LABELS[String(rating)] || []).forEach(function (pair) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'glc-csat-reason';
      b.textContent = pair[1];
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', function () {
        var selected = pendingCsatReason === pair[0];
        pendingCsatReason = selected ? null : pair[0];
        Array.prototype.forEach.call(boxEl.children, function (child) {
          child.classList.remove('is-selected');
          child.setAttribute('aria-pressed', 'false');
        });
        if (!selected) {
          b.classList.add('is-selected');
          b.setAttribute('aria-pressed', 'true');
        }
      });
      boxEl.appendChild(b);
    });
  }
  var csatUp = document.getElementById('glc-csat-up');
  var csatDown = document.getElementById('glc-csat-down');
  var csatDismiss = document.getElementById('glc-csat-dismiss');
  function chooseCsat(rating) {
    // Rating first, then an optional comment (Send feedback /
    // dismiss). The rating is only sent with the comment step so
    // one request carries both; dismissing sends the rating alone.
    pendingCsatRating = rating;
    pendingCsatReason = null;
    renderCsatReasons(rating);
    var wrap = document.getElementById('glc-csat-comment-wrap');
    if (wrap) wrap.hidden = false;
    ['glc-csat-up', 'glc-csat-down'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.hidden = true;
    });
    var commentEl = document.getElementById('glc-csat-comment');
    if (commentEl) {
      commentEl.placeholder = t('csatComment');
      if (commentEl.focus) commentEl.focus();
    }
    var sendBtn = document.getElementById('glc-csat-send');
    if (sendBtn) sendBtn.textContent = t('csatSend');
  }
  if (csatUp) csatUp.addEventListener('click', function () { chooseCsat(1); });
  if (csatDown) csatDown.addEventListener('click', function () { chooseCsat(-1); });
  var csatSendBtn = document.getElementById('glc-csat-send');
  if (csatSendBtn) csatSendBtn.addEventListener('click', function () {
    var commentEl = document.getElementById('glc-csat-comment');
    sendCsat(pendingCsatRating || 1, commentEl ? commentEl.value.trim() : '');
  });
  if (csatDismiss) csatDismiss.addEventListener('click', function () {
    if (pendingCsatRating) { sendCsat(pendingCsatRating, ''); return; }
    csatDismissedFor = conversationId ? String(conversationId) : 'unknown';
    try { localStorage.setItem('glc-csat-dismissed-id', csatDismissedFor); } catch (e) { /* ignore */ }
    var el = document.getElementById('glc-csat');
    if (el) el.hidden = true;
  });

  // ---- Callback request buttons ----
  var callbackBtnEl = document.getElementById('glc-callback-btn');
  if (callbackBtnEl) callbackBtnEl.addEventListener('click', showCallbackForm);
  var queueCallbackEl = document.getElementById('glc-queue-callback');
  if (queueCallbackEl) queueCallbackEl.addEventListener('click', showCallbackForm);
  var callbackSendEl = document.getElementById('glc-callback-send');
  if (callbackSendEl) callbackSendEl.addEventListener('click', submitCallback);
  var callbackCancelEl = document.getElementById('glc-callback-cancel');
  if (callbackCancelEl) callbackCancelEl.addEventListener('click', hideCallbackForm);

  // ---- Phase 2: proactive bubble buttons ----
  var proactiveText = document.getElementById('glc-proactive-text');
  var proactiveClose = document.getElementById('glc-proactive-close');
  if (proactiveText) proactiveText.addEventListener('click', function () {
    hideProactive(false);
    setOpen(true);
    showThread();
    if (input.focus) input.focus();
  });
  if (proactiveClose) proactiveClose.addEventListener('click', function () { hideProactive(true); });

  // ---- Phase 2: photo/PDF attach ----
  var attachBtn = document.getElementById('glc-attach-btn');
  var attachInput = document.getElementById('glc-attach-input');
  // Attachment preview before send (feat/chat-batch3, owner ask,
  // superseding batch-2 direct send): selecting, pasting or
  // dropping a photo/video/PDF — or stopping a voice recording —
  // shows a preview first (photo thumbnail, video player, voice
  // player with duration, PDF name) with Send and Cancel buttons.
  // There is NO caption field; the attachment sends bare and any
  // text typed in the composer stays untouched in the box.
  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      if (typeof FileReader === 'undefined') { reject(new Error('no FileReader')); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var result = String(reader.result || '');
        var comma = result.indexOf(',');
        resolve(comma === -1 ? result : result.slice(comma + 1));
      };
      reader.onerror = function () { reject(reader.error || new Error('read failed')); };
      reader.readAsDataURL(file);
    });
  }
  function widgetFileKind(file, isVoice) {
    if (isVoice) return 'audio';
    var type = String(file.type || '');
    if (type.indexOf('image/') === 0) return 'image';
    if (type === 'video/mp4' || type === 'video/webm'
      || /\.(mp4|webm)$/i.test(file.name || '')) return 'video';
    if (type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) return 'pdf';
    if (type.indexOf('audio/') === 0) return 'audio';
    return 'file';
  }
  function widgetCapMb(kind) {
    if (kind === 'video') return videoMaxMb;
    if (kind === 'audio') return audioMaxMb;
    if (kind === 'pdf' || kind === 'file') return fileMaxMb;
    return uploadMaxMb;
  }
  // Early, plain-language validation (the server still sniffs magic
  // bytes and enforces the same per-type caps exactly). Returns the
  // kind, or null after showing why the file cannot be sent.
  function validateWidgetFile(file, isVoice) {
    if (file.type === 'video/quicktime' || /\.mov$/i.test(file.name || '')) {
      showNotice(t('movType'));
      return null;
    }
    var kind = widgetFileKind(file, isVoice);
    if (kind === 'video' && !videoUploadEnabled) {
      showNotice(t('fileType'));
      return null;
    }
    var maxMb = widgetCapMb(kind);
    if (file.size > maxMb * 1024 * 1024) {
      showNotice((kind === 'video' ? t('videoTooLarge') : t('fileTooLarge'))
        + ' ' + t('maximum') + ' ' + maxMb + ' MB.');
      return null;
    }
    var okTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'video/mp4', 'video/webm'];
    if (!isVoice && file.type && okTypes.indexOf(file.type) === -1) {
      showNotice(t('fileType'));
      return null;
    }
    return kind;
  }
  function formatAttachSize(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (Math.round(n / 1024 / 1024 * 10) / 10) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }
  function formatAttachDuration(seconds) {
    var secs = Math.max(0, Math.round(Number(seconds) || 0));
    return Math.floor(secs / 60) + ':' + ('0' + (secs % 60)).slice(-2);
  }
  var stagedWidgetFile = null; // { file, isVoice, kind, objectUrl }
  function clearWidgetPreview() {
    var bar = document.getElementById('glc-attach-preview');
    var media = document.getElementById('glc-attach-preview-media');
    if (stagedWidgetFile && stagedWidgetFile.objectUrl
      && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      try { URL.revokeObjectURL(stagedWidgetFile.objectUrl); } catch (e) { /* ignore */ }
    }
    stagedWidgetFile = null;
    if (media) media.innerHTML = '';
    if (bar) bar.hidden = true;
  }
  function stageWidgetFile(file, isVoice, durationSeconds) {
    if (!file || !attachBtn) return;
    var kind = validateWidgetFile(file, isVoice);
    if (!kind) return;
    clearWidgetPreview();
    var bar = document.getElementById('glc-attach-preview');
    var media = document.getElementById('glc-attach-preview-media');
    var meta = document.getElementById('glc-attach-preview-meta');
    var sendBtn = document.getElementById('glc-attach-send');
    var cancelBtn = document.getElementById('glc-attach-cancel');
    if (!bar || !media || !meta || !sendBtn || !cancelBtn) {
      // Preview markup missing (stale cached page): send directly
      // rather than silently dropping the customer's file.
      sendWidgetFile(file, isVoice);
      return;
    }
    var objectUrl = null;
    try {
      if (typeof URL !== 'undefined' && URL.createObjectURL) {
        objectUrl = URL.createObjectURL(file);
      }
    } catch (e) { objectUrl = null; }
    stagedWidgetFile = { file: file, isVoice: !!isVoice, kind: kind, objectUrl: objectUrl };
    media.innerHTML = '';
    var durationText = durationSeconds
      ? ' · ' + formatAttachDuration(durationSeconds) : '';
    if (kind === 'image' && objectUrl) {
      var img = document.createElement('img');
      img.src = objectUrl;
      img.alt = file.name || t('photo');
      media.appendChild(img);
    } else if (kind === 'video' && objectUrl) {
      var video = document.createElement('video');
      video.controls = true;
      video.setAttribute('playsinline', '');
      video.preload = 'metadata';
      video.src = objectUrl;
      video.addEventListener('loadedmetadata', function () {
        if (isFinite(video.duration)) {
          meta.textContent = (file.name || t('video')) + ' · '
            + formatAttachSize(file.size) + ' · '
            + formatAttachDuration(video.duration);
        }
      });
      media.appendChild(video);
    } else if (kind === 'audio' && objectUrl) {
      var audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = objectUrl;
      audio.setAttribute('aria-label', t('voiceNote'));
      audio.addEventListener('loadedmetadata', function () {
        if (isFinite(audio.duration) && audio.duration > 0) {
          meta.textContent = t('voiceNote') + ' · '
            + formatAttachDuration(audio.duration) + ' · '
            + formatAttachSize(file.size);
        }
      });
      media.appendChild(audio);
    } else {
      var icon = document.createElement('span');
      icon.className = 'glc-attach-preview-icon';
      icon.textContent = kind === 'pdf' ? '📄' : kind === 'video' ? '🎬'
        : kind === 'audio' ? '🎙' : '🖼';
      media.appendChild(icon);
    }
    meta.textContent = (isVoice ? t('voiceNote') : (file.name || t('pdfFile')))
      + durationText + ' · ' + formatAttachSize(file.size);
    sendBtn.textContent = t('sendAttachment');
    cancelBtn.textContent = t('cancel');
    bar.setAttribute('aria-label', t('attachPreview'));
    bar.hidden = false;
    hideNotice();
    if (sendBtn.focus) sendBtn.focus();
  }
  (function wireWidgetPreviewButtons() {
    var sendBtn = document.getElementById('glc-attach-send');
    var cancelBtn = document.getElementById('glc-attach-cancel');
    if (sendBtn) sendBtn.addEventListener('click', function () {
      if (!stagedWidgetFile) return;
      var staged = stagedWidgetFile;
      clearWidgetPreview();
      sendWidgetFile(staged.file, staged.isVoice);
    });
    if (cancelBtn) cancelBtn.addEventListener('click', function () {
      clearWidgetPreview();
    });
  })();
  function sendWidgetFile(file, isVoice) {
      if (!file || !attachBtn) return;
      var kind = validateWidgetFile(file, isVoice);
      if (!kind) return;
      var isVideo = kind === 'video';
      if (!serviceUrl || typeof fetch !== 'function' || typeof FileReader === 'undefined') {
        showNotice(t('unavailable'));
        return;
      }
      showNotice(isVoice ? t('sendingVoice') : isVideo ? t('sendingVideo') : t('sendingFile'));
      attachBtn.disabled = true;
      // Send as base64-in-JSON, NOT multipart: cross-origin multipart
      // POSTs to the chat host never reach the app (hosting-layer
      // dispatch mangles them — "Could not send" for every photo/
      // video/voice note), while JSON sends work. FileReader does
      // the base64 conversion natively, so even a 200 MB video never
      // builds a giant string by hand or blows the stack. The
      // timeout is generous for large files on slow connections;
      // hosting request limits may still cut the biggest uploads.
      readFileAsBase64(file).then(function (dataBase64) {
        return fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/attach-json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({
            fileName: file.name || 'file',
            dataBase64: dataBase64,
            voice: !!isVoice,
            message: '',
          }),
        }, isVideo ? 900000 : 300000);
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (resp) {
            attachBtn.disabled = false;
            if (!res.ok) {
              if (resp && resp.closed) setClosed(true);
              showNotice((resp && resp.error) || t('couldNotSend'));
              return;
            }
            hideNotice();
            playWidgetSound('sent');
            var saved = resp && resp.message;
            if (saved && saved.id && !renderedIds[saved.id]) {
              renderedIds[saved.id] = true;
              if (saved.id > lastSeenId) lastSeenId = saved.id;
              addBubble(saved.sender || 'customer', saved.message, saved.created_at, saved.attachment);
            }
            applyBotAnswer(resp && resp.autoReply);
            setTimeout(refresh, 800);
          });
        })
        .catch(function () { attachBtn.disabled = false; showNotice(t('couldNotSend')); });
  }
  // Copy-paste a photo: clipboard files, with the items fallback
  // some browsers need (files empty, items carry the image).
  function pasteFileFromEvent(ev) {
    var data = ev && ev.clipboardData;
    if (!data) return null;
    if (data.files && data.files.length) return data.files[0];
    var items = data.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].kind === 'file' && items[i].getAsFile) {
        var f = items[i].getAsFile();
        if (f) return f;
      }
    }
    return null;
  }
  if (attachBtn && attachInput) {
    attachBtn.addEventListener('click', function () { attachInput.click(); });
    attachInput.addEventListener('change', function () {
      var file = attachInput.files && attachInput.files[0];
      attachInput.value = '';
      stageWidgetFile(file);
    });
    // Paste a screenshot into the composer — preview, then Send.
    input.addEventListener('paste', function (ev) {
      var file = pasteFileFromEvent(ev);
      if (file && uploadsEnabled && !chatClosed) {
        ev.preventDefault(); stageWidgetFile(file);
      }
    });
    // ...or paste anywhere while the chat is open (focus may be
    // on the panel, not the composer). Other form fields on the
    // shop page keep their own paste behaviour.
    document.addEventListener('paste', function (ev) {
      if (!open || !inThread || !uploadsEnabled || chatClosed) return;
      var target = ev.target;
      if (target === input) return; // composer listener above
      var tag = (target && target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
        || (target && target.isContentEditable)) return;
      var file = pasteFileFromEvent(ev);
      if (file) { ev.preventDefault(); stageWidgetFile(file); }
    });
    ['dragenter', 'dragover'].forEach(function (name) {
      panel.addEventListener(name, function (ev) {
        ev.preventDefault(); panel.classList.add('glc-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (name) {
      panel.addEventListener(name, function (ev) {
        ev.preventDefault(); panel.classList.remove('glc-dragover');
      });
    });
    panel.addEventListener('drop', function (ev) {
      var files = (ev.dataTransfer && ev.dataTransfer.files) || [];
      if (files.length && uploadsEnabled && !chatClosed) stageWidgetFile(files[0]);
    });
  }

  // ---- Voice notes (console redesign): record + send ----
  var micBtn = document.getElementById('glc-mic-btn');
  var micRecorder = null;
  var micChunks = [];
  var micStream = null;
  var micSendOnStop = false;
  var micStartedAt = 0;
  function micStopTracks() {
    stopMicLevel();
    if (micStream) micStream.getTracks().forEach(function (tr) { tr.stop(); });
    micStream = null;
    if (micBtn) { micBtn.classList.remove('glc-mic-recording'); micBtn.textContent = '🎙'; micBtn.setAttribute('aria-label', t('voiceLabel')); micBtn.title = t('voiceLabel'); }
  }
  var micLevelCtx = null;
  var micLevelTimer = null;
  var micPeak = 0;
  function stopMicLevel() {
    if (micLevelTimer) clearInterval(micLevelTimer);
    micLevelTimer = null;
    if (micLevelCtx && micLevelCtx.close) micLevelCtx.close().catch(function () {});
    micLevelCtx = null;
  }
  // Level check while recording: a muted/wrong microphone is
  // called out instead of sending a silent voice note.
  function startMicLevel(stream) {
    micPeak = 0;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      micLevelCtx = new Ctx();
      var source = micLevelCtx.createMediaStreamSource(stream);
      var analyser = micLevelCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      var buf = new Uint8Array(analyser.fftSize);
      var started = Date.now();
      micLevelTimer = setInterval(function () {
        analyser.getByteTimeDomainData(buf);
        var peak = 0;
        for (var i = 0; i < buf.length; i++) {
          var v = Math.abs(buf[i] - 128) / 128;
          if (v > peak) peak = v;
        }
        if (peak > micPeak) micPeak = peak;
        if (Date.now() - started > 2500 && micPeak < 0.02) showNotice(t('noSound'));
      }, 150);
    } catch (e) { /* meter is a bonus; recording continues */ }
  }
  if (micBtn) micBtn.addEventListener('click', function () {
    if (micRecorder && micRecorder.state === 'recording') {
      micSendOnStop = true;
      micRecorder.stop();
      return;
    }
    if (chatClosed) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia
      || typeof MediaRecorder === 'undefined') {
      showNotice(t('micUnsupported'));
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (stream) {
      micStream = stream;
      startMicLevel(stream);
      micChunks = [];
      var candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
      var mime = '';
      for (var i = 0; i < candidates.length; i++) {
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(candidates[i])) { mime = candidates[i]; break; }
      }
      try {
        micRecorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      } catch (e) {
        micStopTracks();
        showNotice(t('micUnsupported'));
        return;
      }
      micRecorder.ondataavailable = function (ev) {
        if (ev.data && ev.data.size) micChunks.push(ev.data);
      };
      micRecorder.onstop = function () {
        var type = (micRecorder && micRecorder.mimeType) || mime || 'audio/webm';
        var shouldSend = micSendOnStop;
        micSendOnStop = false;
        micStopTracks();
        micRecorder = null;
        hideNotice();
        if (!shouldSend || !micChunks.length) return;
        var ext = type.indexOf('mp4') !== -1 ? 'm4a' : type.indexOf('ogg') !== -1 ? 'ogg' : 'webm';
        var blob = new Blob(micChunks, { type: type });
        var file = new File([blob], 'voice-note.' + ext, { type: type });
        // Preview first (player + duration + Send/Cancel).
        stageWidgetFile(file, true,
          micStartedAt ? (Date.now() - micStartedAt) / 1000 : 0);
      };
      micRecorder.start();
      micStartedAt = Date.now();
      micBtn.classList.add('glc-mic-recording');
      micBtn.textContent = '⏹';
      showNotice(t('recording') + ' — ' + t('stopRecording') + ': ⏹');
      micBtn.setAttribute('aria-label', t('stopRecording'));
      micBtn.title = t('stopRecording');
    }).catch(function () { showNotice(t('micDenied')); });
  });

  // ---- Phase 2: order-status lookup ----
  var orderBtn = document.getElementById('glc-order-btn');
  var orderForm = document.getElementById('glc-order-form');
  if (orderBtn && orderForm) {
    orderBtn.addEventListener('click', function () {
      showThread();
      orderForm.hidden = false;
      var num = document.getElementById('glc-order-number');
      if (num && num.focus) num.focus();
    });
  }
  var orderCancel = document.getElementById('glc-order-cancel');
  if (orderCancel && orderForm) orderCancel.addEventListener('click', function () { orderForm.hidden = true; });
  var orderCheck = document.getElementById('glc-order-check');
  if (orderCheck) orderCheck.addEventListener('click', function () {
    var numEl = document.getElementById('glc-order-number');
    var phoneEl = document.getElementById('glc-order-phone');
    var orderNumber = numEl ? numEl.value.trim() : '';
    var phone = phoneEl ? phoneEl.value.trim() : '';
    if (!orderNumber || !phone) { showNotice(t('orderGeneric')); return; }
    if (!serviceUrl || typeof fetch !== 'function') { showNotice(t('unavailable')); return; }
    orderCheck.disabled = true;
    showNotice(t('orderChecking'));
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/order-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ orderNumber: orderNumber, phone: phone }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          orderCheck.disabled = false;
          if (!res.ok || !data.ok || !data.order) {
            if (data && data.closed) setClosed(true);
            showNotice((data && data.error) || t('orderGeneric'));
            return;
          }
          hideNotice();
          if (orderForm) orderForm.hidden = true;
          var text = '📦 ' + t('orderLabel') + ' #' + data.order.id + ': ' + data.order.status
            + (data.order.estimate ? '\n' + data.order.estimate : '');
          if (data.message && data.message.id) {
            renderedIds[data.message.id] = true;
            if (data.message.id > lastSeenId) lastSeenId = data.message.id;
          }
          addBubble('system', text, null);
        });
      })
      .catch(function () {
        orderCheck.disabled = false;
        showNotice(t('couldNotSend'));
      });
  });

  // ---- Phase 2: image lightbox ----
  var lightbox = document.getElementById('glc-lightbox');
  var lightboxImg = document.getElementById('glc-lightbox-img');
  if (lightbox && lightboxImg) {
    box.addEventListener('click', function (ev) {
      var img = ev.target && ev.target.closest ? ev.target.closest('img[data-glc-lightbox]') : null;
      if (!img) return;
      lightboxImg.src = img.src;
      lightbox.hidden = false;
    });
    lightbox.addEventListener('click', function () { lightbox.hidden = true; lightboxImg.src = ''; });
  }

  // Emoji picker (small hand-rolled set).
  var EMOJIS = ['😊','👍','🙏','❤️','😂','😍','🎉','✅','📦','🚚','💰','📞','👋','🤔','😢','🔥','⭐','🛒','✔️','⏰','📍','💬','😀','🥰'];
  var emojiBtn = document.getElementById('glc-emoji-btn');
  var emojiMenu = document.getElementById('glc-emoji-menu');
  if (emojiBtn && emojiMenu) {
    EMOJIS.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = e;
      b.addEventListener('click', function () {
        emojiMenu.hidden = true;
        var start = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
        var end = typeof input.selectionEnd === 'number' ? input.selectionEnd : input.value.length;
        input.value = input.value.slice(0, start) + e + input.value.slice(end);
        if (input.setSelectionRange) input.setSelectionRange(start + e.length, start + e.length);
        input.focus(); autoGrow(); queueDraftSync();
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

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    var lb = document.getElementById('glc-lightbox');
    if (lb && !lb.hidden) { lb.hidden = true; return; }
    var em = document.getElementById('glc-emoji-menu');
    if (em && !em.hidden) { em.hidden = true; return; }
    if (open) setOpen(false);
  });
  ['glc-order-number', 'glc-order-phone'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        var check = document.getElementById('glc-order-check');
        if (check) check.click();
      }
    });
  });
  ['glc-profile-name', 'glc-profile-phone', 'glc-profile-email'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); dismissProfile(true); }
    });
  });
  if (pollTimer === null && typeof setInterval === 'function') {
    pollTimer = setInterval(refresh, pollMs);
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refresh();
    });
  }
  // Live current page: report the shop page this customer is on
  // (path + title only, never the query string) so the console
  // shows "Now viewing: ..." in real time. Reported on navigation
  // (popstate/hashchange + the poll noticing a path change) and on
  // a 30s heartbeat while the tab is visible, so the console's
  // freshness label stays honest. Only once a conversation exists
  // — browsing alone never creates a chat.
  var lastReportedPageKey = '';
  var lastPageReportAt = 0;
  function reportCurrentPage(force) {
    if (!serviceUrl || typeof fetch !== 'function' || !conversationId) return;
    var path = window.location.pathname;
    var title = document.title || '';
    var key = path + '|' + title;
    var now = Date.now();
    if (!force && key === lastReportedPageKey && now - lastPageReportAt < 30000) return;
    lastReportedPageKey = key;
    lastPageReportAt = now;
    var lastVisited = visitedPages[visitedPages.length - 1];
    if (!lastVisited || lastVisited.path !== path) {
      visitedPages.push({ title: String(title).slice(0, 160), path: path, ts: now });
      visitedPages = visitedPages.slice(-10);
      try { localStorage.setItem('glc-visited-pages', JSON.stringify(visitedPages)); } catch (e) { /* ignore */ }
    }
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        page: path, pageTitle: title,
        currentPage: path, currentPageTitle: title,
        visitedPages: visitedPages,
      }),
    }, 8000).catch(function () { /* best effort; heartbeat retries */ });
  }
  if (typeof setInterval === 'function') {
    setInterval(function () {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        reportCurrentPage(false);
      }
    }, 10000);
  }
  if (window.addEventListener) {
    window.addEventListener('popstate', function () { reportCurrentPage(true); });
    window.addEventListener('hashchange', function () { reportCurrentPage(true); });
  }
  // Visitors live list (PR 2): heartbeat the page being viewed
  // (path/title + the same context fields a chat sends) every 30s
  // while visible, conversation or not, so the console Visitors
  // view shows who is on the site now. In-memory on the server,
  // expires in 2 minutes; no new data is collected.
  function reportVisitor() {
    if (!serviceUrl || typeof fetch !== 'function') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    var fields = contextFields();
    fields.identifier = identifier;
    fetchWithTimeout(serviceUrl + '/api/visitors/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(fields),
    }, 8000).catch(function () { /* best effort; heartbeat retries */ });
  }
  if (typeof setInterval === 'function') setInterval(reportVisitor, 30000);
  if (window.addEventListener) {
    window.addEventListener('popstate', reportVisitor);
    window.addEventListener('hashchange', reportVisitor);
  }
  // ---- Widget JavaScript API (tawk.to parity PR 6) ----
  var apiEvents = {};
  function fireApiEvent(name, data) {
    (apiEvents[name] || []).forEach(function (fn) {
      try { fn(data); } catch (e) { /* host page callback */ }
    });
    if (typeof window.Tawk_API === 'object' && typeof window.Tawk_API[name] === 'function') {
      try { window.Tawk_API[name](data); } catch (e) { /* host page callback */ }
    }
  }
  function onApiEvent(name) {
    return function (fn) {
      if (typeof fn !== 'function') return;
      (apiEvents[name] = apiEvents[name] || []).push(fn);
    };
  }
  function apiPost(path, body) {
    if (!serviceUrl || typeof fetch !== 'function') return Promise.resolve(null);
    return fetchWithTimeout(serviceUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body || {}),
    }, 8000).then(function (r) { return r.json().catch(function () { return null; }); })
      .catch(function () { return null; });
  }
  var widgetApi = {
    showWidget: function () { if (toggle) toggle.style.display = ''; if (panel) panel.style.display = ''; },
    hideWidget: function () { if (toggle) toggle.style.display = 'none'; if (panel) panel.style.display = 'none'; },
    toggle: function () { setOpen(!open); },
    maximize: function () { setOpen(true); fireApiEvent('onChatMaximized'); },
    minimize: function () { setOpen(false); fireApiEvent('onChatMinimized'); },
    popup: function () {
      if (serviceUrl && window.open) window.open(serviceUrl + '/chat', '_blank', 'noopener');
    },
    endChat: function () { endChat(); fireApiEvent('onChatEnded'); },
    setAttributes: function (attrs, callback) {
      var clean = {};
      Object.keys(attrs || {}).slice(0, 50).forEach(function (k) { clean[k] = attrs[k]; });
      apiPost('/api/conversations/' + identifier + '/attributes', { attributes: clean })
        .then(function (r) { if (callback) callback(r); });
    },
    addEvent: function (name, metadata, callback) {
      apiPost('/api/conversations/' + identifier + '/event', { name: name, metadata: metadata || {} })
        .then(function (r) { if (callback) callback(r); });
    },
    addTags: function (tags, callback) {
      apiPost('/api/conversations/' + identifier + '/tags',
        { add: (tags || []).slice(0, 10) }).then(function (r) {
          fireApiEvent('onTagsUpdated', r && r.tags);
          if (callback) callback(r);
        });
    },
    removeTags: function (tags, callback) {
      apiPost('/api/conversations/' + identifier + '/tags',
        { remove: (tags || []).slice(0, 10) }).then(function (r) {
          fireApiEvent('onTagsUpdated', r && r.tags);
          if (callback) callback(r);
        });
    },
    customStyle: function (style) {
      if (!style || typeof style !== 'object') return;
      var el = document.getElementById('glc-custom-style');
      if (!el) {
        el = document.createElement('style');
        el.id = 'glc-custom-style';
        document.head.appendChild(el);
      }
      el.textContent = String(style.css || '');
      if (style.zIndex && panel) panel.style.zIndex = String(style.zIndex);
    },
    switchWidget: function (profileId, callback) {
      if (!serviceUrl || typeof fetch !== 'function') return;
      fetchWithTimeout(serviceUrl + '/api/widget-profile/' + encodeURIComponent(profileId), {}, 8000)
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data && data.profile) {
            widgetCfg = widgetCfg || {};
            widgetCfg.theme = data.profile.theme;
            widgetCfg.color = data.profile.color;
            widgetCfg.position = data.profile.position;
            applyWidgetAppearance();
          }
          if (callback) callback(data);
        }).catch(function () { if (callback) callback(null); });
    },
    visitor: {},
    setVisitor: function (visitor) {
      widgetApi.visitor = visitor || {};
      if (visitor && visitor.name) fireApiEvent('onVisitorNameChanged', visitor.name);
      if (visitor && visitor.hash) {
        apiPost('/api/widget/verify', { identifier: identifier, hash: visitor.hash });
      }
    },
    onLoad: onApiEvent('onLoad'),
    onBeforeLoad: onApiEvent('onBeforeLoad'),
    onStatusChange: onApiEvent('onStatusChange'),
    onChatMaximized: onApiEvent('onChatMaximized'),
    onChatMinimized: onApiEvent('onChatMinimized'),
    onChatStarted: onApiEvent('onChatStarted'),
    onChatEnded: onApiEvent('onChatEnded'),
    onChatSatisfaction: onApiEvent('onChatSatisfaction'),
    onVisitorNameChanged: onApiEvent('onVisitorNameChanged'),
    onFileUpload: onApiEvent('onFileUpload'),
    onTagsUpdated: onApiEvent('onTagsUpdated'),
  };
  window.GoinceChat = widgetApi;
  window.Tawk_API = window.Tawk_API || {};
  Object.keys(widgetApi).forEach(function (key) {
    if (typeof window.Tawk_API[key] === 'undefined') window.Tawk_API[key] = widgetApi[key];
  });
  fireApiEvent('onBeforeLoad');
  // Domain restriction: hide the widget on non-allowed domains.
  function applyDomainRestriction() {
    var domains = allowedDomainsCfg;
    if (!domains || !domains.length) return;
    var host = String(window.location.hostname || '').toLowerCase();
    if (!domains.includes(host)) widgetApi.hideWidget();
  }
  // Call config for the shared call client below (Bangla UI,
  // cross-origin to the chat service: no cookie is needed or sent,
  // the chat identifier in the path is the credential).
  var callRingTimer = null;
  function stopCallRing() {
    if (callRingTimer) { clearInterval(callRingTimer); callRingTimer = null; }
  }
  var callCfg = {
    base: serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/call',
    csrf: '',
    self: 'customer',
    lang: 'bn',
    credentials: 'omit',
    onIncoming: function () {
      // Incoming call opens the minimized widget and rings until
      // answered/rejected (sound needs a prior tap on the page —
      // the open panel + Accept button show either way).
      setOpen(true);
      showThread();
      stopCallRing();
      playWidgetSound('widget');
      callRingTimer = setInterval(function () { playWidgetSound('widget'); }, 3000);
    },
    onRingStop: stopCallRing,
    onOutgoing: null,
    // Who the customer is calling: the shop (name + logo from
    // the widget header, read live so branding changes apply).
    peerName: function () {
      var el = document.getElementById('glc-shop-name');
      return el && el.textContent ? el.textContent.trim() : '';
    },
    peerAvatar: function () {
      var img = document.getElementById('glc-brand-logo');
      return img && !img.hidden && img.src ? img.src : '';
    },
    // PC call popup hosts on the home page (widget is there);
    // the popup page opens the panel full-window.
    popupUrl: '/?glc-call=popup',
    onPopupPage: function () { setOpen(true); showThread(); },
    onPillTap: function () { setOpen(true); showThread(); },
  };
  // ==== GLC CALL CLIENT START ====
  // WebRTC voice/video call (fix/chat-call-audit). This block is
  // IDENTICAL in the shop widget (public/js/live-chat.js, Bangla)
  // and the console thread (chat-service/views/conversation.ejs,
  // English) — only callCfg above it differs. A test asserts the
  // two copies match, so fix both or neither.
  //
  // Flow: caller takes media first (permission error = no server
  // call at all), then rings. Callee sees Accept/Reject with NO
  // camera/mic prompt; media is taken on Accept, accept is sent,
  // only then does the caller offer. ICE candidates that arrive
  // before the remote description are queued, never dropped.
  var CALL_STRINGS = {
    en: {
      voice: 'Voice', video: 'Video', call: 'call',
      ringingOut: 'Ringing… waiting for an answer',
      calling: 'Calling…', cancel: 'Cancel',
      speakerOn: 'Speaker on', speakerOff: 'Speaker off',
      minimize: 'Minimize', restore: 'Back to call',
      you: 'You', mutedLabel: 'Muted', duration: 'Duration',
      reconnecting: 'Reconnecting…', endShort: 'End',
      pip: 'Mini player',
      speakerHint: 'Tip: Speaker off is quieter, like an earpiece — or use headphones.',
      incoming: 'Incoming {kind} call from {name}',
      connecting: 'Connecting…', connected: 'Connected',
      weak: 'Connection weak — reconnecting…',
      failed: 'Connection failed. Check the internet and tap Retry.',
      retry: 'Retry', accept: 'Accept', reject: 'Reject',
      end: 'End call', mute: 'Mute', unmute: 'Unmute',
      camOff: 'Camera off', camOn: 'Camera on', share: 'Share screen',
      stopShare: 'Stop sharing',
      ended: 'Call ended', rejected: 'Call rejected',
      missed: 'No answer — call missed', busy: 'The other side is already calling — answer that call instead.',
      cancelled: 'Call cancelled',
      couldNotStart: 'Call could not start. Please try again.',
      callsOff: 'Calls are turned off.',
      chatClosed: 'This chat is closed, so calling is not possible.',
      joinFirst: 'Join this chat first to call.',
      alreadyJoined: 'Another agent has already joined this chat.',
      permDenied: 'Microphone/camera permission was denied. Allow it for this site in the browser, then try again.',
      noDevice: 'No microphone/camera was found on this device.',
      noCameraVoice: 'No camera found — continuing as a voice call.',
      deviceBusy: 'The microphone/camera is busy in another app. Close it there, then try again.',
      unsupported: 'Calls are not supported in this browser. Please use a recent Chrome/Edge/Safari over HTTPS.',
      shareDenied: 'Screen sharing was cancelled or denied.',
      shareUnsupported: 'Screen sharing is not supported in this browser.',
      shareOff: 'Screen sharing is turned off in Settings.',
      tapToHear: 'Connected — tap the call screen if you cannot hear sound.',
      otherSide: 'the other side',
    },
    bn: {
      voice: 'ভয়েস', video: 'ভিডিও', call: 'কল',
      ringingOut: 'রিং হচ্ছে… উত্তরের অপেক্ষায়',
      calling: 'কল করা হচ্ছে…', cancel: 'কল বাতিল করুন',
      speakerOn: 'স্পিকার চালু করুন', speakerOff: 'স্পিকার বন্ধ করুন',
      minimize: 'ছোট করুন', restore: 'কলে ফিরুন',
      you: 'আপনি', mutedLabel: 'মিউট করা', duration: 'সময়কাল',
      reconnecting: 'আবার সংযোগ হচ্ছে…', endShort: 'শেষ করুন',
      pip: 'ছোট প্লেয়ার',
      speakerHint: 'পরামর্শ: স্পিকার বন্ধ করলে শব্দ কম হবে, কানের কাছে ধরার মতো — অথবা হেডফোন ব্যবহার করুন।',
      incoming: '{name} থেকে {kind} কল আসছে',
      connecting: 'সংযোগ হচ্ছে…', connected: 'কল সংযুক্ত হয়েছে',
      weak: 'সংযোগ দুর্বল — আবার সংযোগের চেষ্টা চলছে…',
      failed: 'সংযোগ ব্যর্থ হয়েছে। ইন্টারনেট পরীক্ষা করে আবার চেষ্টা করুন।',
      retry: 'আবার চেষ্টা', accept: 'গ্রহণ করুন', reject: 'বাতিল করুন',
      end: 'কল শেষ করুন', mute: 'মিউট', unmute: 'মিউট তুলুন',
      camOff: 'ক্যামেরা বন্ধ', camOn: 'ক্যামেরা চালু', share: 'স্ক্রিন শেয়ার',
      stopShare: 'শেয়ার বন্ধ করুন',
      ended: 'কল শেষ হয়েছে', rejected: 'কল বাতিল করা হয়েছে',
      missed: 'উত্তর পাওয়া যায়নি — কলটি মিস হয়েছে', busy: 'অপর পক্ষ ইতিমধ্যে কল করছেন — সেই কলটি গ্রহণ করুন।',
      cancelled: 'কল বাতিল করা হয়েছে',
      couldNotStart: 'কল শুরু করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      callsOff: 'কল বন্ধ রাখা হয়েছে।',
      chatClosed: 'এই চ্যাট বন্ধ, তাই কল করা যাবে না।',
      joinFirst: 'কল করতে আগে এই চ্যাটে যোগ দিন।',
      alreadyJoined: 'অন্য একজন এজেন্ট ইতিমধ্যে এই চ্যাটে যোগ দিয়েছেন।',
      permDenied: 'মাইক্রোফোন/ক্যামেরার অনুমতি দেওয়া হয়নি। ব্রাউজারে এই সাইটের জন্য অনুমতি দিয়ে আবার চেষ্টা করুন।',
      noDevice: 'এই ডিভাইসে মাইক্রোফোন/ক্যামেরা পাওয়া যায়নি।',
      noCameraVoice: 'ক্যামেরা পাওয়া যায়নি — ভয়েস কল হিসেবে চলছে।',
      deviceBusy: 'মাইক্রোফোন/ক্যামেরা অন্য অ্যাপে ব্যস্ত আছে। সেখানে বন্ধ করে আবার চেষ্টা করুন।',
      unsupported: 'এই ব্রাউজারে কল করা যাবে না। অনুগ্রহ করে HTTPS-এ সাম্প্রতিক Chrome/Edge/Safari ব্যবহার করুন।',
      shareDenied: 'স্ক্রিন শেয়ার বাতিল করা হয়েছে বা অনুমতি পাওয়া যায়নি।',
      shareUnsupported: 'এই ব্রাউজারে স্ক্রিন শেয়ার করা যাবে না।',
      shareOff: 'সেটিংসে স্ক্রিন শেয়ার বন্ধ রাখা হয়েছে।',
      tapToHear: 'সংযুক্ত হয়েছে — শব্দ না শুনলে কল স্ক্রিনে ট্যাপ করুন।',
      otherSide: 'অপর পক্ষ',
    },
  };
  var CS = CALL_STRINGS[callCfg.lang] || CALL_STRINGS.en;
  var callState = {
    phase: 'idle', // idle|ringing-out|ringing-in|connecting|connected
    call: null, pc: null, stream: null, screenStream: null,
    since: 0, pollTimer: null, pollInFlight: false, lastEndedId: 0,
    muted: false, camOff: false, sharing: false, shareAddedTrack: false,
    pendingIce: [], pendingOffer: null, remoteDescSet: false,
    makingOffer: false, restartAttempts: 0, disconnectTimer: null,
    connectedAt: 0, durationTimer: null, hideTimer: null,
    callsEnabled: true, screenShareEnabled: true, lastPingAt: 0,
    kind: 'voice', iceServers: null,
    // Call-UX state (feat/chat-call-ux): the UI phase is derived
    // from phase + these flags — idle / outgoing / incoming /
    // connecting / connected / weak / failed / ended.
    minimized: false, weak: false, failedUi: false,
    ringStartedAt: 0, speakerOn: true, lastStatusText: '',
    lastMode: 'info', uiTimer: null, levelTimer: null,
    audioCtx: null, analyser: null, remoteStream: null,
    hostId: null, remoteHost: null, resumePending: false,
    sessionSavedAt: 0, autoAcceptCallId: 0,
  };
  function callEl(id) { return document.getElementById(id); }
  function callApi(path, body, keepalive) {
    var opts = {
      method: body ? 'POST' : 'GET',
      credentials: callCfg.credentials || 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    };
    if (keepalive) opts.keepalive = true;
    return fetch(callCfg.base + path, opts)
      .then(function (r) {
        return r.json().catch(function () { return null; })
          .then(function (data) {
            if (data && typeof data === 'object') data._status = r.status;
            return data;
          });
      })
      .catch(function () { return null; });
  }
  function signal(type, payload) {
    var body = { type: type, _csrf: callCfg.csrf || '' };
    if (payload !== undefined) body.payload = payload;
    return callApi('/signal', body);
  }
  function kindLabel(kind) { return kind === 'video' ? CS.video : CS.voice; }
  // ---- Persistence, popup host, cross-page pill ----
  // PC: the call lives in a small popup window opened from the
  // Call/Accept click, so refreshing or navigating the main
  // page cannot touch the audio (zero gap). The main page (and
  // every other page) shows a floating pill synced over
  // BroadcastChannel + a localStorage session heartbeat.
  // Mobile / popup blocked: the call runs inline, the pill is
  // site-wide, and navigation/refresh auto-resumes the same
  // call by renegotiating (brief gap, "Reconnecting…" shown).
  var CALL_SESSION_KEY = 'glc-call-session';
  var CALL_INTENT_KEY = 'glc-call-intent';
  var callChannel = null;
  function storageGet(key) {
    try {
      var raw = typeof localStorage !== 'undefined'
        && localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, JSON.stringify(value));
      }
    } catch (e) { /* private mode: inline call still works */ }
  }
  function storageRemove(key) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
    } catch (e) { /* ignore */ }
  }
  function myHostId() {
    if (!callState.hostId) {
      callState.hostId = 'h' + Date.now().toString(36)
        + Math.random().toString(36).slice(2, 9);
    }
    return callState.hostId;
  }
  function isPopupPage() {
    return typeof location !== 'undefined'
      && /[?&]glc-call=popup(&|$)/.test(location.search || '');
  }
  function isMobileCall() {
    try {
      if (typeof window !== 'undefined' && window.matchMedia) {
        return window.matchMedia('(max-width: 640px)').matches
          || window.matchMedia('(pointer: coarse)').matches;
      }
    } catch (e) { /* fall through */ }
    return typeof window !== 'undefined'
      && typeof window.innerWidth === 'number' && window.innerWidth < 640;
  }
  function readSession() { return storageGet(CALL_SESSION_KEY); }
  function saveSession() {
    if (!callState.call || callState.phase === 'idle') return;
    storageSet(CALL_SESSION_KEY, {
      callId: callState.call.id, kind: callState.kind,
      peerName: peerName(), base: callCfg.base,
      mode: isPopupPage() ? 'popup' : 'inline',
      hostId: myHostId(), muted: callState.muted,
      answeredAt: callState.connectedAt || 0,
      ringStartedAt: callState.ringStartedAt || 0,
      phase: uiPhase(callState.lastMode),
      ts: Date.now(),
    });
    callState.sessionSavedAt = Date.now();
  }
  function clearSession(callId) {
    var session = readSession();
    if (!session || !callId || session.callId === callId) {
      storageRemove(CALL_SESSION_KEY);
    }
    callState.remoteHost = null;
  }
  function hostElsewhere(session) {
    session = session || readSession();
    return !!(session && session.hostId
      && session.hostId !== myHostId()
      && !session.hostGoneAt
      && Date.now() - (session.ts || 0) < 3500);
  }
  function remoteHostFresh() {
    return !!(callState.remoteHost
      && Date.now() - (callState.remoteHost.ts || 0) < 6000);
  }
  function broadcastCall(msg) {
    if (!callChannel) return;
    try {
      msg.hostId = myHostId();
      callChannel.postMessage(msg);
    } catch (e) { /* channel closed */ }
  }
  function broadcastState() {
    if (callState.phase === 'idle' || !callState.call) return;
    broadcastCall({
      type: 'state', callId: callState.call.id,
      phase: uiPhase(callState.lastMode),
      status: callState.lastStatusText, peerName: peerName(),
      kind: callState.kind, elapsed: callElapsedSecs(),
      muted: callState.muted, ts: Date.now(),
    });
  }
  function toggleMute() {
    callState.muted = !callState.muted;
    if (callState.stream) callState.stream.getAudioTracks()
      .forEach(function (t) { t.enabled = !callState.muted; });
    setBtn('glc-call-mute', true,
      callState.muted ? CS.unmute : CS.mute, callState.muted);
    renderCallHead();
    saveSession();
    broadcastState();
    updatePill();
  }
  function setupCallChannel() {
    if (callChannel || typeof BroadcastChannel === 'undefined') return;
    try {
      callChannel = new BroadcastChannel('glc-call:' + callCfg.base);
    } catch (e) { return; }
    callChannel.onmessage = function (ev) {
      var msg = ev && ev.data;
      if (!msg || msg.hostId === myHostId()) return;
      if (msg.type === 'state') {
        callState.remoteHost = msg;
        if (callState.phase === 'idle') updatePill();
      } else if (msg.type === 'ended') {
        if (callState.phase === 'idle') {
          clearSession(msg.callId);
          updatePill();
        }
      } else if (msg.type === 'host-gone') {
        if (callState.remoteHost) callState.remoteHost.ts = 0;
        pollCallNow();
      } else if (msg.type === 'cmd' && callState.phase !== 'idle') {
        if (msg.cmd === 'end') endCall('end');
        else if (msg.cmd === 'mute') toggleMute();
        else if (msg.cmd === 'focus' || msg.cmd === 'restore') {
          setMinimized(false);
          if (typeof window !== 'undefined' && window.focus) window.focus();
        }
      }
    };
  }
  // Open the compact call popup from the user's click (that
  // gesture is what popup blockers allow). Returns false on
  // mobile or when blocked — the caller then runs inline.
  function tryOpenCallPopup(intent) {
    if (isPopupPage() || isMobileCall()) return false;
    if (typeof window === 'undefined' || !window.open) return false;
    intent.ts = Date.now();
    storageSet(CALL_INTENT_KEY, intent);
    var url = typeof callCfg.popupUrl === 'function'
      ? callCfg.popupUrl() : callCfg.popupUrl;
    if (!url && typeof location !== 'undefined') {
      url = location.pathname + '?glc-call=popup';
    }
    var win = null;
    try {
      win = window.open(url, 'glc-call-popup',
        'popup=yes,width=440,height=700,menubar=no,toolbar=no,location=no,status=no');
    } catch (e) { win = null; }
    if (!win || win.closed) {
      storageRemove(CALL_INTENT_KEY);
      return false;
    }
    if (win.focus) win.focus();
    // Pending pill until the popup host broadcasts its state.
    callState.remoteHost = {
      peerName: peerName(), elapsed: 0, muted: false, ts: Date.now(),
      phase: intent.action === 'start' ? 'outgoing' : 'connecting',
    };
    if (callCfg.onRingStop) callCfg.onRingStop();
    updatePill();
    return true;
  }
  function resetPeer() {
    if (callState.pc) {
      try { callState.pc.close(); } catch (e) { /* already closed */ }
    }
    callState.pc = null;
    callState.remoteDescSet = false;
    callState.pendingIce = [];
    callState.makingOffer = false;
  }
  // Rejoin the same accepted call after navigation/refresh (or
  // a popup crash): fresh peer connection + renegotiation. The
  // other side gets a 'resume' signal and shows Reconnecting…
  // instead of the call ending. Brief audio gap is unavoidable
  // inline — the popup host is the zero-gap route on PC.
  function resumeCall() {
    var kind = callState.kind;
    acquireMedia(kind).then(function () {
      return fetchIceServers();
    }).then(function () {
      resetPeer();
      ensurePeer();
      return signal('resume');
    }).then(function (data) {
      if (!data || !data.ok) throw new Error('resume refused');
      callState.resumePending = false;
      saveSession();
      broadcastState();
      if (isStarter()) sendOffer({ iceRestart: true });
      pollCallNow();
    }).catch(function (err) {
      callState.resumePending = true;
      callState.failedUi = true;
      showCallBar(err && err.name === 'UnsupportedError'
        ? CS.unsupported
        : (err && err.name ? mediaErrorText(err) : CS.failed), 'failed');
    });
  }
  // ---- Call UX rendering (feat/chat-call-ux) ----
  // One render path for every call state, both sides: avatar +
  // name, a plain-words status line, a big timer and labelled
  // controls (icon + words, never icon-only). The bar carries
  // data-phase="idle|outgoing|incoming|connecting|connected|
  // weak|failed|ended" and the stylesheet does the rest; when
  // idle the whole call UI (bar + pill) is display:none.
  function uiPhase(mode) {
    if (callState.phase === 'ringing-out') return 'outgoing';
    if (callState.phase === 'ringing-in') {
      return mode === 'info' ? 'connecting' : 'incoming';
    }
    if (callState.phase === 'connecting') return 'connecting';
    if (callState.phase === 'connected') {
      if (callState.failedUi) return 'failed';
      if (callState.weak) return 'weak';
      return 'connected';
    }
    // Idle: an info flash is the ended/missed/rejected summary
    // (or a plain notice); the pre-media "Connecting…" is not.
    return mode === 'info' && callState.lastStatusText === CS.connecting
      ? 'connecting' : 'ended';
  }
  function fmtClock(secs) {
    secs = Math.max(0, Math.floor(secs || 0));
    var h = Math.floor(secs / 3600);
    var m = Math.floor((secs % 3600) / 60);
    var s = ('0' + (secs % 60)).slice(-2);
    return h ? h + ':' + ('0' + m).slice(-2) + ':' + s : m + ':' + s;
  }
  function peerName() {
    var call = callState.call;
    // Incoming: the caller's own name from the server wins.
    if (call && call.startedBy !== callCfg.self && call.startedByName) {
      return call.startedByName;
    }
    var name = typeof callCfg.peerName === 'function'
      ? callCfg.peerName() : callCfg.peerName;
    return name || CS.otherSide;
  }
  function peerAvatar() {
    var src = typeof callCfg.peerAvatar === 'function'
      ? callCfg.peerAvatar() : callCfg.peerAvatar;
    // Only a real http(s)/root-relative image URL, never markup.
    return typeof src === 'string' && /^(https?:\/\/|\/)[^"'<>\s]+$/.test(src)
      ? src : '';
  }
  function setBtnLabel(btn, label) {
    if (!btn || !label) return;
    var span = btn.querySelector
      ? btn.querySelector('.glc-call-btn-label') : null;
    if (span) span.textContent = label;
    else btn.textContent = label;
    if (btn.setAttribute) btn.setAttribute('aria-label', label);
  }
  function setBtn(id, visible, label, pressed) {
    var btn = callEl(id);
    if (!btn) return;
    btn.hidden = !visible;
    if (label) setBtnLabel(btn, label);
    if (pressed !== undefined && btn.setAttribute) {
      btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    }
    if (btn.classList && pressed !== undefined) {
      btn.classList.toggle('is-on', !!pressed);
    }
  }
  function renderCallHead() {
    var name = peerName();
    var nameEl = callEl('glc-call-name');
    if (nameEl) nameEl.textContent = name;
    var initial = callEl('glc-call-avatar-initial');
    if (initial) initial.textContent = (name || '?').trim().charAt(0).toUpperCase() || '?';
    var img = callEl('glc-call-avatar-img');
    if (img) {
      var src = peerAvatar();
      if (src) {
        if (img.getAttribute && img.getAttribute('src') !== src) img.src = src;
        else if (!img.getAttribute) img.src = src;
        img.hidden = false;
        if (initial) initial.hidden = true;
      } else {
        img.hidden = true;
        if (initial) initial.hidden = false;
      }
    }
    var remoteLabel = callEl('glc-call-remote-label');
    if (remoteLabel) remoteLabel.textContent = name;
    var selfLabel = callEl('glc-call-self-label');
    if (selfLabel) {
      selfLabel.textContent = CS.you
        + (callState.muted ? ' · ' + CS.mutedLabel : '');
    }
  }
  function callElapsedSecs() {
    var from = callState.connectedAt || callState.ringStartedAt;
    return from ? (Date.now() - from) / 1000 : 0;
  }
  function tickCallUi() {
    if (callState.phase === 'idle') {
      updatePill();
      if (!remoteHostFresh() && !hostElsewhere()
        && callState.uiTimer) {
        clearInterval(callState.uiTimer);
        callState.uiTimer = null;
      }
      return;
    }
    var timer = callEl('glc-call-timer');
    if (timer) timer.textContent = fmtClock(callElapsedSecs());
    if (Date.now() - callState.sessionSavedAt > 1000) {
      saveSession();
      broadcastState();
    }
    updatePill();
  }
  function startUiTimer() {
    tickCallUi();
    if (!callState.uiTimer && (callState.phase !== 'idle'
      || remoteHostFresh() || hostElsewhere())) {
      callState.uiTimer = setInterval(tickCallUi, 500);
    }
  }
  function updatePill() {
    var pill = callEl('glc-call-pill');
    if (!pill) return;
    var local = callState.minimized && callState.phase !== 'idle';
    var remote = !local && callState.phase === 'idle'
      && (remoteHostFresh() || hostElsewhere());
    var show = local || remote;
    pill.hidden = !show;
    if (pill.style) pill.style.display = show ? 'flex' : 'none';
    if (!show) return;
    var name; var elapsed; var muted;
    if (local) {
      name = peerName();
      elapsed = callElapsedSecs();
      muted = callState.muted;
    } else if (remoteHostFresh()) {
      name = callState.remoteHost.peerName || peerName();
      elapsed = (callState.remoteHost.elapsed || 0)
        + (Date.now() - callState.remoteHost.ts) / 1000;
      muted = !!callState.remoteHost.muted;
    } else {
      var session = readSession() || {};
      name = session.peerName || peerName();
      elapsed = session.answeredAt
        ? (Date.now() - session.answeredAt) / 1000 : 0;
      muted = !!session.muted;
    }
    var label = name + ' · ' + fmtClock(elapsed);
    var text = callEl('glc-call-pill-text');
    if (text) text.textContent = label;
    var main = callEl('glc-call-pill-main');
    if (main && main.setAttribute) {
      main.setAttribute('aria-label', CS.restore + ' — ' + label);
    }
    setBtn('glc-call-pill-mute', true,
      muted ? CS.unmute : CS.mute, muted);
    setBtn('glc-call-pill-end', true, CS.endShort);
  }
  function setMinimized(minimized) {
    if (minimized && callState.phase === 'idle') return;
    callState.minimized = !!minimized;
    // Re-render the last state: minimized hides the sheet and
    // shows the floating pill; restoring brings the sheet back.
    showCallBar(callState.lastStatusText || CS.connected,
      callState.lastMode || 'active');
    var focusEl = callEl(minimized ? 'glc-call-pill' : 'glc-call-minimize');
    if (focusEl && focusEl.focus) focusEl.focus();
  }
  function currentStatusText() {
    if (callState.failedUi) return CS.failed;
    if (callState.weak) return CS.weak;
    if (callState.phase === 'connected') return CS.connected;
    if (callState.phase === 'ringing-out') {
      return CS.calling + ' · ' + kindLabel(callState.kind) + ' ' + CS.call;
    }
    return CS.connecting;
  }
  function showCallBar(text, mode) {
    // mode: 'incoming' | 'active' | 'info' | 'failed'
    var bar = callEl('glc-call-bar');
    if (!bar) return;
    if (callState.hideTimer) { clearTimeout(callState.hideTimer); callState.hideTimer = null; }
    callState.lastStatusText = text;
    callState.lastMode = mode;
    if (mode === 'failed') callState.failedUi = true;
    var ui = uiPhase(mode);
    var minimized = callState.minimized && callState.phase !== 'idle';
    bar.hidden = minimized;
    // Inline display too: a stale cached stylesheet without the
    // [hidden] rule must never leave the call controls on screen
    // when there is no call (owner live bug).
    if (bar.style && minimized) bar.style.display = 'none';
    if (bar.style && !minimized) bar.style.display = 'flex';
    if (bar.setAttribute) {
      bar.setAttribute('data-phase', ui);
      bar.setAttribute('aria-label', text);
    }
    var status = callEl('glc-call-status');
    if (status) status.textContent = text;
    renderCallHead();
    var incoming = ui === 'incoming';
    var outgoing = ui === 'outgoing';
    var inCall = ui === 'connecting' || ui === 'connected'
      || ui === 'weak' || ui === 'failed';
    var live = callState.phase !== 'idle';
    // Incoming: only the two big answers — no duplicate End.
    setBtn('glc-call-accept', incoming, CS.accept);
    setBtn('glc-call-reject', incoming, CS.reject);
    // Outgoing: one big labelled Cancel, nothing else to guess.
    // In call: End call. Ended/info: no controls at all.
    setBtn('glc-call-end', outgoing
      || callState.phase === 'connecting'
      || callState.phase === 'connected',
      outgoing ? CS.cancel : CS.end);
    var mediaControls = inCall && callState.phase !== 'ringing-in';
    setBtn('glc-call-mute', mediaControls,
      callState.muted ? CS.unmute : CS.mute, callState.muted);
    setBtn('glc-call-cam', mediaControls && callState.kind === 'video',
      callState.camOff ? CS.camOn : CS.camOff, callState.camOff);
    setBtn('glc-call-share', mediaControls && callState.screenShareEnabled,
      callState.sharing ? CS.stopShare : CS.share, callState.sharing);
    setBtn('glc-call-speaker', mediaControls,
      callState.speakerOn ? CS.speakerOff : CS.speakerOn,
      callState.speakerOn);
    setBtn('glc-call-retry', ui === 'failed', CS.retry);
    var pipSupported = typeof document !== 'undefined'
      && document.pictureInPictureEnabled
      && callEl('glc-call-remote')
      && callEl('glc-call-remote').requestPictureInPicture;
    setBtn('glc-call-pip',
      mediaControls && callState.kind === 'video' && !!pipSupported,
      CS.pip);
    var hint = callEl('glc-call-hint');
    if (hint) {
      var showHint = isMobileCall() && callState.kind === 'voice'
        && (ui === 'connected' || ui === 'connecting' || ui === 'weak');
      hint.textContent = showHint ? CS.speakerHint : '';
      hint.hidden = !showHint;
    }
    setBtn('glc-call-minimize', live && !incoming, CS.minimize);
    updatePill();
    startUiTimer();
    if (callState.phase !== 'idle' && callState.call) {
      saveSession();
      broadcastState();
    }
    // An incoming call must not be missed: focus lands on the
    // big green Accept (the widget/console also auto-opens).
    if (incoming) {
      var accept = callEl('glc-call-accept');
      if (accept && accept.focus) accept.focus();
    }
  }
  function hideCallBarSoon(ms) {
    if (callState.hideTimer) clearTimeout(callState.hideTimer);
    callState.hideTimer = setTimeout(function () {
      var bar = callEl('glc-call-bar');
      if (bar && callState.phase === 'idle') {
        bar.hidden = true;
        if (bar.style) bar.style.display = 'none';
        if (bar.setAttribute) bar.setAttribute('data-phase', 'idle');
      }
      updatePill();
    }, ms || 4000);
  }
  function stopCallMedia() {
    if (callState.stream) callState.stream.getTracks().forEach(function (t) { t.stop(); });
    if (callState.screenStream) callState.screenStream.getTracks().forEach(function (t) { t.stop(); });
    if (callState.pc) { try { callState.pc.close(); } catch (e) { /* already closed */ } }
    ['glc-call-remote', 'glc-call-local'].forEach(function (id) {
      var el = callEl(id);
      if (el) { el.srcObject = null; el.hidden = true; }
    });
    if (callState.disconnectTimer) clearTimeout(callState.disconnectTimer);
    if (callState.durationTimer) clearInterval(callState.durationTimer);
    if (callState.uiTimer) clearInterval(callState.uiTimer);
    callState.uiTimer = null;
    stopLevelMeter();
    var barEl = callEl('glc-call-bar');
    if (barEl && barEl.classList) {
      barEl.classList.remove('has-remote-video');
      barEl.classList.remove('has-local-video');
      barEl.classList.remove('is-speaking');
    }
    callState.minimized = false; callState.weak = false;
    callState.failedUi = false; callState.ringStartedAt = 0;
    callState.speakerOn = true; callState.remoteStream = null;
    callState.resumePending = false;
    updatePill();
    callState.pc = null; callState.stream = null; callState.screenStream = null;
    callState.iceServers = null;
    callState.phase = 'idle'; callState.call = null;
    callState.pendingIce = []; callState.pendingOffer = null;
    callState.remoteDescSet = false; callState.makingOffer = false;
    callState.muted = false; callState.camOff = false;
    callState.sharing = false; callState.shareAddedTrack = false;
    callState.restartAttempts = 0; callState.connectedAt = 0;
    callState.disconnectTimer = null; callState.durationTimer = null;
    if (callCfg.onRingStop) callCfg.onRingStop();
  }
  function endWithMessage(text) {
    var wasActive = callState.phase !== 'idle';
    var endedCallId = callState.call && callState.call.id;
    // The summary carries how long the call actually lasted
    // (the server also writes it as a system line in the thread).
    var secs = callState.connectedAt
      ? Math.round((Date.now() - callState.connectedAt) / 1000)
      : Number(callState.call && callState.call.durationSeconds) || 0;
    if (wasActive && text === CS.ended && secs > 0) {
      text = text + ' · ' + CS.duration + ' ' + fmtClock(secs);
    }
    if (callState.call) callState.lastEndedId = callState.call.id;
    stopCallMedia();
    // Only a call that was actually live earns the closing notice.
    // A late 'closed' event after the bar already hid must not pop
    // the call controls back up with no call behind them.
    if (wasActive && text) { showCallBar(text, 'info'); hideCallBarSoon(4000); }
    if (wasActive) {
      clearSession(endedCallId);
      broadcastCall({ type: 'ended', callId: endedCallId });
      updatePill();
    }
  }
  function mediaErrorText(err) {
    var name = err && err.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') return CS.permDenied;
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return CS.noDevice;
    if (name === 'NotReadableError' || name === 'AbortError') return CS.deviceBusy;
    return CS.permDenied;
  }
  function mediaSupported() {
    return typeof window !== 'undefined' && window.isSecureContext !== false
      && typeof navigator !== 'undefined' && navigator.mediaDevices
      && navigator.mediaDevices.getUserMedia
      && typeof RTCPeerConnection !== 'undefined';
  }
  // Take local media. Video with no camera falls back to voice
  // (with a notice) instead of failing the whole call.
  function acquireMedia(kind) {
    if (!mediaSupported()) return Promise.reject({ name: 'UnsupportedError' });
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: kind === 'video'
        ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
        : false,
    }).then(function (stream) {
      callState.stream = stream;
      callState.kind = stream.getVideoTracks().length ? 'video' : 'voice';
      return stream;
    }).catch(function (err) {
      if (kind === 'video' && err.name === 'OverconstrainedError') {
        // Fancy constraints rejected (some desktop cameras): retry
        // plain video before giving up on the camera entirely.
        return navigator.mediaDevices.getUserMedia({ audio: true, video: true })
          .then(function (stream) {
            callState.stream = stream;
            callState.kind = stream.getVideoTracks().length ? 'video' : 'voice';
            return stream;
          })
          .catch(function () { return acquireMedia('voice'); });
      }
      if (kind === 'video' && err.name === 'NotFoundError') {
        return navigator.mediaDevices.getUserMedia({ audio: true, video: false })
          .then(function (stream) {
            callState.stream = stream;
            callState.kind = 'voice';
            showCallBar(CS.noCameraVoice, 'info');
            return stream;
          });
      }
      throw err;
    });
  }
  function playEl(el) {
    if (!el) return;
    el.playsInline = true;
    var p = el.play && el.play();
    if (p && p.catch) {
      p.catch(function () {
        // Autoplay refused (no gesture yet on this side): say so
        // and let a tap on the bar start the sound.
        if (callState.phase === 'connected' || callState.phase === 'connecting') {
          showCallBar(CS.tapToHear, 'active');
        }
      });
    }
  }
  // Public STUN: the direct-connection fallback. When the owner
  // has set up the Cloudflare TURN relay (Settings > Calls), the
  // server adds short-lived TURN credentials for THIS call only
  // (fetched below, participants only); without them — TURN off,
  // not set up, or any error — the call still tries STUN exactly
  // as before. The TURN secret itself never reaches the browser.
  var DEFAULT_ICE_SERVERS = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: ['stun:stun2.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  ];
  function cleanIceServers(list) {
    if (!Array.isArray(list)) return null;
    var out = [];
    list.slice(0, 8).forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
        .filter(function (u) {
          return typeof u === 'string'
            && /^(stun|stuns|turn|turns):[A-Za-z0-9.-]+(:\d{1,5})?(\?transport=(udp|tcp))?$/.test(u);
        }).slice(0, 12);
      if (!urls.length) return;
      var server = { urls: urls };
      if (typeof entry.username === 'string' && entry.username
        && typeof entry.credential === 'string' && entry.credential) {
        server.username = entry.username.slice(0, 512);
        server.credential = entry.credential.slice(0, 512);
      }
      out.push(server);
    });
    return out.length ? out : null;
  }
  // Fetch this call's ICE servers from the chat service (needs the
  // active call, so only a participant gets TURN credentials).
  // Never blocks the call for long and never fails it: any error
  // or a slow answer falls back to public STUN.
  function fetchIceServers() {
    var done = false;
    return new Promise(function (resolve) {
      var timer = setTimeout(function () {
        if (!done) { done = true; resolve(DEFAULT_ICE_SERVERS); }
      }, 3500);
      callApi('/ice-servers').then(function (data) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve((data && data.ok && cleanIceServers(data.iceServers))
          || DEFAULT_ICE_SERVERS);
      }).catch(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(DEFAULT_ICE_SERVERS);
      });
    }).then(function (servers) {
      callState.iceServers = servers;
      return servers;
    });
  }
  function ensurePeer() {
    if (callState.pc) return callState.pc;
    var pc = new RTCPeerConnection({
      iceServers: callState.iceServers || DEFAULT_ICE_SERVERS,
      iceCandidatePoolSize: 4,
      bundlePolicy: 'max-bundle',
    });
    callState.pc = pc;
    if (callState.stream) {
      callState.stream.getTracks().forEach(function (t) {
        pc.addTrack(t, callState.stream);
      });
      var local = callEl('glc-call-local');
      if (local && callState.kind === 'video') {
        local.srcObject = callState.stream;
        local.muted = true;
        local.hidden = false;
        var barLocal = callEl('glc-call-bar');
        if (barLocal && barLocal.classList) {
          barLocal.classList.add('has-local-video');
        }
        renderCallHead();
        playEl(local);
      }
    }
    pc.onicecandidate = function (ev) {
      if (ev.candidate) {
        signal('ice', {
          candidate: ev.candidate.candidate,
          sdpMid: ev.candidate.sdpMid,
          sdpMLineIndex: ev.candidate.sdpMLineIndex,
          usernameFragment: ev.candidate.usernameFragment || null,
        });
      }
    };
    pc.ontrack = function (ev) {
      var remote = callEl('glc-call-remote');
      if (!remote) return;
      var stream = ev.streams && ev.streams[0];
      if (!stream) {
        stream = remote.srcObject || new MediaStream();
        stream.addTrack(ev.track);
      }
      if (remote.srcObject !== stream) remote.srcObject = stream;
      remote.muted = !callState.speakerOn;
      callState.remoteStream = stream;
      // Voice calls keep the (black) video box hidden and show
      // the centred avatar instead; audio still plays through
      // the element. Video fills the stage, self preview in
      // the corner (stylesheet, via has-remote-video).
      var hasVideo = !!(stream.getVideoTracks
        && stream.getVideoTracks().length);
      remote.hidden = !hasVideo;
      var barRemote = callEl('glc-call-bar');
      if (barRemote && barRemote.classList) {
        barRemote.classList.toggle('has-remote-video', hasVideo);
      }
      renderCallHead();
      startLevelMeter(stream);
      playEl(remote);
    };
    pc.onconnectionstatechange = function () { onConnState(pc.connectionState); };
    pc.oniceconnectionstatechange = function () {
      if (pc.iceConnectionState === 'failed') onConnState('failed');
      else if (pc.iceConnectionState === 'disconnected') onConnState('disconnected');
      else if (pc.iceConnectionState === 'connected'
        || pc.iceConnectionState === 'completed') onConnState('connected');
    };
    return pc;
  }
  // Speaking pulse from the real remote audio level (WebAudio
  // analyser). Any failure (no AudioContext, autoplay policy)
  // just leaves the stylesheet's gentle CSS pulse in charge.
  function stopLevelMeter() {
    if (callState.levelTimer) clearInterval(callState.levelTimer);
    callState.levelTimer = null;
    callState.analyser = null;
    if (callState.audioCtx && callState.audioCtx.close) {
      callState.audioCtx.close().catch(function () {});
    }
    callState.audioCtx = null;
  }
  function startLevelMeter(stream) {
    if (!stream || !stream.getAudioTracks
      || !stream.getAudioTracks().length) return;
    try {
      var AC = typeof window !== 'undefined'
        && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      if (!callState.audioCtx) callState.audioCtx = new AC();
      var ctx = callState.audioCtx;
      if (ctx.resume) ctx.resume().catch(function () {});
      var source = ctx.createMediaStreamSource(stream);
      var analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      callState.analyser = analyser;
      if (callState.levelTimer) clearInterval(callState.levelTimer);
      var data = new Uint8Array(analyser.frequencyBinCount);
      callState.levelTimer = setInterval(function () {
        var bar = callEl('glc-call-bar');
        if (!bar || !bar.classList || callState.phase === 'idle') return;
        analyser.getByteTimeDomainData(data);
        var sum = 0;
        for (var i = 0; i < data.length; i += 1) {
          var v = (data[i] - 128) / 128;
          sum += v * v;
        }
        var level = Math.sqrt(sum / data.length);
        bar.classList.toggle('is-speaking', level > 0.035);
        if (bar.style && bar.style.setProperty) {
          bar.style.setProperty('--glc-level',
            String(Math.min(1, level * 4)));
        }
      }, 140);
    } catch (e) { /* CSS pulse fallback */ }
  }
  function setConnected() {
    if (callState.phase === 'connected') {
      // Reconnected after weak/resume: clear the warning state.
      if (callState.weak || callState.failedUi) {
        callState.weak = false;
        callState.failedUi = false;
        showCallBar(CS.connected, 'active');
      }
      return;
    }
    callState.phase = 'connected';
    callState.connectedAt = Date.now();
    callState.restartAttempts = 0;
    callState.weak = false;
    callState.failedUi = false;
    if (callState.disconnectTimer) {
      clearTimeout(callState.disconnectTimer);
      callState.disconnectTimer = null;
    }
    showCallBar(CS.connected, 'active');
  }
  function onConnState(state) {
    if (!callState.call) return;
    if (state === 'connected') { setConnected(); return; }
    if (state === 'connecting' || state === 'checking') {
      if (callState.phase !== 'connected') {
        callState.phase = 'connecting';
        showCallBar(CS.connecting, 'active');
      } else if (!callState.failedUi) {
        callState.weak = true;
        showCallBar(CS.weak, 'active');
      }
      return;
    }
    if (state === 'disconnected') {
      callState.weak = true;
      showCallBar(CS.weak, 'active');
      if (callState.disconnectTimer) clearTimeout(callState.disconnectTimer);
      callState.disconnectTimer = setTimeout(function () {
        restartIce();
      }, 5000);
      return;
    }
    if (state === 'failed') {
      if (callState.restartAttempts < 2) restartIce();
      else { callState.failedUi = true; showCallBar(CS.failed, 'failed'); }
      return;
    }
    if (state === 'closed') endWithMessage(CS.ended);
  }
  function isStarter() {
    return !!(callState.call && callState.call.startedBy === callCfg.self);
  }
  function sendOffer(options) {
    var pc = ensurePeer();
    if (callState.makingOffer) return Promise.resolve();
    callState.makingOffer = true;
    return pc.createOffer(options || {})
      .then(function (offer) { return pc.setLocalDescription(offer); })
      .then(function () {
        return signal('offer', {
          type: pc.localDescription.type, sdp: pc.localDescription.sdp,
        });
      })
      .catch(function () { /* state UI / retry covers it */ })
      .then(function () { callState.makingOffer = false; });
  }
  function restartIce() {
    if (!callState.call || callState.phase === 'idle') return;
    callState.restartAttempts += 1;
    callState.weak = true;
    callState.failedUi = false;
    showCallBar(CS.weak, 'active');
    // Only the starter re-offers (one offerer = no glare); the
    // other side asks it to via an ice-restart signal.
    if (isStarter()) sendOffer({ iceRestart: true });
    else signal('ice-restart');
  }
  function flushPendingIce() {
    if (!callState.pc || !callState.remoteDescSet) return;
    var queued = callState.pendingIce;
    callState.pendingIce = [];
    queued.forEach(function (cand) {
      callState.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(function () {});
    });
  }
  function handleOffer(payload) {
    var pc = ensurePeer();
    var collision = callState.makingOffer
      || (pc.signalingState && pc.signalingState !== 'stable');
    var polite = !isStarter();
    var chain = Promise.resolve();
    if (collision) {
      if (!polite) return; // impolite side keeps its own offer
      chain = pc.setLocalDescription({ type: 'rollback' }).catch(function () {});
    }
    chain.then(function () {
      return pc.setRemoteDescription(new RTCSessionDescription(payload));
    }).then(function () {
      callState.remoteDescSet = true;
      flushPendingIce();
      return pc.createAnswer();
    }).then(function (answer) {
      return pc.setLocalDescription(answer);
    }).then(function () {
      signal('answer', {
        type: pc.localDescription.type, sdp: pc.localDescription.sdp,
      });
      if (callState.phase !== 'connected') {
        callState.phase = 'connecting';
        showCallBar(CS.connecting, 'active');
      }
    }).catch(function () { /* a fresh offer / retry recovers */ });
  }
  function startCall(kind) {
    if (callState.phase !== 'idle') return;
    if (!callState.callsEnabled) { showCallBar(CS.callsOff, 'info'); hideCallBarSoon(); return; }
    callState.kind = kind;
    showCallBar(CS.connecting, 'info');
    // Media FIRST: a denied permission must not ring the other
    // side for a call that can never carry audio.
    acquireMedia(kind).then(function () {
      return callApi('/start', { kind: callState.kind, _csrf: callCfg.csrf || '' });
    }).then(function (data) {
      if (!data || !data.ok) {
        stopCallMedia();
        if (data && data.busy) { showCallBar(CS.busy, 'info'); hideCallBarSoon(6000); pollCallNow(); return; }
        var msg = CS.couldNotStart;
        if (data && data._status === 403 && /turned off/i.test(data.error || '')) msg = CS.callsOff;
        else if (data && data._status === 403) msg = CS.joinFirst;
        else if (data && /closed/i.test(data.error || '')) msg = CS.chatClosed;
        showCallBar(msg, 'info'); hideCallBarSoon(6000);
        return;
      }
      callState.call = data.call;
      callState.phase = 'ringing-out';
      callState.ringStartedAt = Date.now();
      callState.minimized = false;
      showCallBar(currentStatusText(), 'active');
      if (callCfg.onOutgoing) callCfg.onOutgoing(data.call);
      var startedCallId = data.call && data.call.id;
      return fetchIceServers().then(function () {
        // The other side may have rejected while we fetched.
        if (callState.call && callState.call.id === startedCallId
          && callState.phase === 'ringing-out') ensurePeer();
        pollCallNow();
      });
    }).catch(function (err) {
      stopCallMedia();
      showCallBar(err && err.name === 'UnsupportedError' ? CS.unsupported : mediaErrorText(err), 'info');
      hideCallBarSoon(8000);
    });
  }
  function acceptCall() {
    if (callState.phase !== 'ringing-in' || !callState.call) return;
    var kind = callState.call.kind;
    showCallBar(CS.connecting, 'info');
    // Media before the accept signal: if permission is denied the
    // call keeps ringing here (retry or reject) and the caller is
    // never told "connected" to silence.
    acquireMedia(kind).then(function () {
      return fetchIceServers();
    }).then(function () {
      ensurePeer();
      return signal('accept');
    }).then(function (data) {
      if (!data || !data.ok) {
        stopCallMedia();
        showCallBar(data && /already joined/i.test(data.error || '')
          ? CS.alreadyJoined : CS.ended, 'info');
        hideCallBarSoon(6000);
        return;
      }
      if (data.call) callState.call = data.call;
      callState.phase = 'connecting';
      if (callCfg.onRingStop) callCfg.onRingStop();
      showCallBar(CS.connecting, 'active');
      if (callState.pendingOffer) {
        var offer = callState.pendingOffer;
        callState.pendingOffer = null;
        handleOffer(offer);
      }
      pollCallNow();
    }).catch(function (err) {
      // Stay ringing-in so Accept can be retried after fixing the
      // permission; nothing was sent to the caller.
      callState.phase = 'ringing-in';
      showCallBar(err && err.name === 'UnsupportedError' ? CS.unsupported : mediaErrorText(err), 'incoming');
    });
  }
  function endCall(type) {
    if (!callState.call) { stopCallMedia(); return; }
    var wasRingingOut = callState.phase === 'ringing-out';
    signal(type || 'end');
    endWithMessage(type === 'reject' ? CS.rejected
      : wasRingingOut ? CS.cancelled : CS.ended);
  }
  function handleSignal(sig) {
    if (!sig || !callState.call) return;
    if (sig.type === 'accept') {
      if (callState.phase === 'ringing-out') {
        callState.phase = 'connecting';
        if (callCfg.onRingStop) callCfg.onRingStop();
        showCallBar(CS.connecting, 'active');
        sendOffer();
      }
    } else if (sig.type === 'offer') {
      if (callState.phase === 'connecting' || callState.phase === 'connected') {
        handleOffer(sig.payload);
      } else {
        // Should not happen (server gates offer on accept), but an
        // early offer is held, never auto-answered before Accept.
        callState.pendingOffer = sig.payload;
      }
    } else if (sig.type === 'answer') {
      var pc = callState.pc;
      if (pc && pc.signalingState === 'have-local-offer') {
        pc.setRemoteDescription(new RTCSessionDescription(sig.payload))
          .then(function () {
            callState.remoteDescSet = true;
            flushPendingIce();
          }).catch(function () {});
      }
    } else if (sig.type === 'ice') {
      if (callState.pc && callState.remoteDescSet) {
        callState.pc.addIceCandidate(new RTCIceCandidate(sig.payload))
          .catch(function () {});
      } else {
        callState.pendingIce.push(sig.payload);
      }
    } else if (sig.type === 'resume') {
      // The other side navigated/refreshed and is rejoining the
      // same call: fresh peer, starter re-offers, we answer.
      callState.weak = true;
      callState.failedUi = false;
      showCallBar(CS.reconnecting, 'active');
      resetPeer();
      ensurePeer();
      if (isStarter()) sendOffer({ iceRestart: true });
    } else if (sig.type === 'ice-restart') {
      if (isStarter()) sendOffer({ iceRestart: true });
    } else if (sig.type === 'reject') {
      endWithMessage(CS.rejected);
    } else if (sig.type === 'end') {
      // Caller hung up before we answered = cancelled, not ended.
      endWithMessage(callState.phase === 'ringing-in'
        ? CS.cancelled : CS.ended);
    }
  }
  function adoptIncoming(call) {
    callState.call = call;
    callState.kind = call.kind;
    callState.phase = 'ringing-in';
    callState.minimized = false;
    callState.ringStartedAt = call.startedAt
      && !isNaN(new Date(call.startedAt).getTime())
      ? new Date(call.startedAt).getTime() : Date.now();
    showCallBar(CS.incoming
      .replace('{kind}', kindLabel(call.kind))
      .replace('{name}', call.startedByName || CS.otherSide), 'incoming');
    if (callCfg.onIncoming) callCfg.onIncoming(call);
    if (callState.autoAcceptCallId
      && callState.autoAcceptCallId === call.id) {
      callState.autoAcceptCallId = 0;
      acceptCall();
    }
  }
  function pollCallNow() {
    if (callState.pollTimer) { clearTimeout(callState.pollTimer); callState.pollTimer = null; }
    pollCall();
  }
  function schedulePoll() {
    if (callState.pollTimer) clearTimeout(callState.pollTimer);
    // Fast while a call is live (signaling latency), slow when
    // idle (every visitor tab polls this — 2s forever was waste).
    var delay = callState.phase === 'idle' ? 5000 : 1000;
    callState.pollTimer = setTimeout(pollCall, delay);
  }
  function pollCall() {
    if (callState.pollInFlight) { schedulePoll(); return; }
    callState.pollInFlight = true;
    callApi('/poll?since=' + callState.since).then(function (data) {
      callState.pollInFlight = false;
      if (!data || !data.ok) { schedulePoll(); return; }
      if (typeof data.callsEnabled === 'boolean') {
        callState.callsEnabled = data.callsEnabled;
        ['glc-call-voice', 'glc-call-video'].forEach(function (id) {
          var el = callEl(id);
          if (el) el.hidden = !data.callsEnabled;
        });
      }
      if (typeof data.screenShareEnabled === 'boolean') {
        callState.screenShareEnabled = data.screenShareEnabled;
      }
      var latest = data.call || data.lastCall || null;
      var signals = data.signals || [];
      // Persistence: an accepted call with a stored session and
      // no live host elsewhere is ours to resume (navigation /
      // refresh / popup crash). A live popup/other-page host
      // means pill-only here. A popup closed on purpose
      // (hostGoneAt) ends the call after a short refresh grace.
      if (latest && callState.phase === 'idle'
        && latest.status === 'accepted') {
        var session = readSession();
        if (session && session.callId === latest.id
          && session.hostId !== myHostId()) {
          var goneFor = session.hostGoneAt
            ? Date.now() - session.hostGoneAt : 0;
          var staleFor = Date.now() - (session.ts || 0);
          if (session.mode === 'popup' && !isPopupPage()
            && session.hostGoneAt && goneFor > 4000) {
            clearSession(latest.id);
            callState.lastEndedId = latest.id;
            signal('end');
            updatePill();
            schedulePoll();
            return;
          }
          var resumable = session.hostGoneAt
            ? !(session.mode === 'popup' && !isPopupPage())
            : staleFor > (session.mode === 'popup' ? 15000 : 3500);
          if (resumable) {
            signals.forEach(function (s) {
              callState.since = Math.max(callState.since, s.id || 0);
            });
            callState.call = latest;
            callState.kind = latest.kind;
            callState.phase = 'connecting';
            callState.minimized = false;
            callState.resumePending = true;
            callState.ringStartedAt = latest.answeredAt
              && !isNaN(new Date(latest.answeredAt).getTime())
              ? new Date(latest.answeredAt).getTime() : Date.now();
            showCallBar(CS.reconnecting, 'active');
            resumeCall();
            schedulePoll();
            return;
          }
          updatePill();
          startUiTimer();
        }
      }
      if (latest && callState.phase === 'idle'
        && latest.status === 'ringing' && latest.startedBy === callCfg.self) {
        // Our own outgoing call survived a refresh: rejoin the
        // ringing state with fresh media, ready for the accept.
        var outSession = readSession();
        if (outSession && outSession.callId === latest.id
          && outSession.hostId !== myHostId()
          && (outSession.hostGoneAt
            || Date.now() - (outSession.ts || 0) > 3500)) {
          signals.forEach(function (s) {
            callState.since = Math.max(callState.since, s.id || 0);
          });
          callState.call = latest;
          callState.kind = latest.kind;
          callState.phase = 'ringing-out';
          callState.ringStartedAt = latest.startedAt
            && !isNaN(new Date(latest.startedAt).getTime())
            ? new Date(latest.startedAt).getTime() : Date.now();
          showCallBar(currentStatusText(), 'active');
          acquireMedia(latest.kind).then(function () {
            return fetchIceServers();
          }).then(function () {
            if (callState.phase === 'ringing-out') ensurePeer();
            saveSession();
          }).catch(function (err) {
            showCallBar(mediaErrorText(err), 'info');
          });
          schedulePoll();
          return;
        }
      }
      if (latest && callState.phase === 'idle'
        && latest.status === 'ringing' && latest.startedBy !== callCfg.self
        && latest.id !== callState.lastEndedId
        && (!hostElsewhere() || (isPopupPage()
          && callState.autoAcceptCallId === latest.id))
        && !remoteHostFresh()) {
        adoptIncoming(latest);
      } else if (latest && callState.call && latest.id === callState.call.id) {
        callState.call = latest;
        if (['rejected', 'ended', 'missed', 'cancelled'].includes(latest.status)) {
          callState.lastEndedId = latest.id;
          clearSession(latest.id);
          signals.forEach(function (s) {
            callState.since = Math.max(callState.since, s.id || 0);
          });
          endWithMessage(latest.status === 'rejected' ? CS.rejected
            : latest.status === 'missed' ? CS.missed
            : latest.status === 'cancelled' ? CS.cancelled : CS.ended);
          schedulePoll();
          return;
        }
        if (latest.status === 'accepted' && callState.phase === 'ringing-out') {
          // Accept signal may have been missed between polls; the
          // call status is the backstop that starts the offer.
          callState.phase = 'connecting';
          if (callCfg.onRingStop) callCfg.onRingStop();
          showCallBar(CS.connecting, 'active');
          sendOffer();
        }
      } else if (!latest && callState.call) {
        endWithMessage(CS.ended);
      }
      // Signals only ever apply to the call we are in; anything
      // else just advances the cursor so it is never replayed.
      signals.forEach(function (s) {
        callState.since = Math.max(callState.since, s.id || 0);
        if (callState.call && latest && latest.id === callState.call.id) {
          handleSignal(s);
        }
      });
      // Heartbeat while live so the server can tell a real call
      // from an abandoned accepted row (90s idle expiry).
      if (callState.call && callState.phase !== 'idle'
        && Date.now() - callState.lastPingAt > 20000) {
        callState.lastPingAt = Date.now();
        signal('ping');
      }
      schedulePoll();
    }).catch(function () {
      callState.pollInFlight = false;
      schedulePoll();
    });
  }
  function toggleShare() {
    if (callState.sharing) { stopShare(); return; }
    if (!callState.screenShareEnabled) {
      showCallBar(CS.shareOff, 'active'); return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      showCallBar(CS.shareUnsupported, 'active'); return;
    }
    navigator.mediaDevices.getDisplayMedia({ video: true }).then(function (screen) {
      var track = screen.getVideoTracks()[0];
      if (!track || !callState.pc) {
        screen.getTracks().forEach(function (t) { t.stop(); });
        return;
      }
      callState.screenStream = screen;
      callState.sharing = true;
      track.onended = function () { stopShare(); };
      var sender = callState.pc.getSenders().find(function (s) {
        return s.track && s.track.kind === 'video';
      });
      if (sender) {
        callState.shareAddedTrack = false;
        sender.replaceTrack(track).catch(function () {});
      } else {
        // Voice call: a brand-new video track needs renegotiation
        // or the other side never sees the screen.
        callState.shareAddedTrack = true;
        callState.pc.addTrack(track, screen);
        sendOffer();
      }
      showCallBar(currentStatusText(), 'active');
    }).catch(function () { showCallBar(CS.shareDenied, 'active'); });
  }
  function stopShare() {
    if (!callState.sharing) return;
    callState.sharing = false;
    var screen = callState.screenStream;
    callState.screenStream = null;
    if (screen) screen.getTracks().forEach(function (t) { t.stop(); });
    if (callState.pc) {
      var sender = callState.pc.getSenders().find(function (s) {
        return s.track && s.track.kind === 'video';
      });
      var camTrack = callState.stream
        ? callState.stream.getVideoTracks()[0] : null;
      if (sender) {
        sender.replaceTrack(camTrack || null).catch(function () {});
        if (callState.shareAddedTrack) sendOffer();
      }
    }
    callState.shareAddedTrack = false;
    if (callState.phase === 'connected') {
      showCallBar(currentStatusText(), 'active');
    }
  }
  function wireCallButtons() {
    var voice = callEl('glc-call-voice');
    var video = callEl('glc-call-video');
    if (voice) { voice.title = CS.voice + ' ' + CS.call; voice.setAttribute('aria-label', voice.title); }
    if (video) { video.title = CS.video + ' ' + CS.call; video.setAttribute('aria-label', video.title); }
    if (voice) voice.addEventListener('click', function () {
      if (!tryOpenCallPopup({ action: 'start', kind: 'voice' })) {
        startCall('voice');
      }
    });
    if (video) video.addEventListener('click', function () {
      if (!tryOpenCallPopup({ action: 'start', kind: 'video' })) {
        startCall('video');
      }
    });
    var accept = callEl('glc-call-accept');
    if (accept) accept.addEventListener('click', function () {
      var callId = callState.call && callState.call.id;
      if (tryOpenCallPopup({ action: 'accept', callId: callId })) {
        // The popup host answers; this page becomes pill-only
        // and must not re-adopt the ringing call.
        callState.lastEndedId = callId;
        callState.call = null;
        callState.phase = 'idle';
        var barEl = callEl('glc-call-bar');
        if (barEl) {
          barEl.hidden = true;
          if (barEl.style) barEl.style.display = 'none';
        }
        updatePill();
        startUiTimer();
        return;
      }
      acceptCall();
    });
    var reject = callEl('glc-call-reject');
    if (reject) reject.addEventListener('click', function () { endCall('reject'); });
    var end = callEl('glc-call-end');
    if (end) end.addEventListener('click', function () { endCall('end'); });
    var retry = callEl('glc-call-retry');
    if (retry) retry.addEventListener('click', function () {
      callState.failedUi = false;
      if (callState.resumePending) {
        showCallBar(CS.reconnecting, 'active');
        resumeCall();
        return;
      }
      callState.restartAttempts = 0;
      restartIce();
    });
    var pip = callEl('glc-call-pip');
    if (pip) pip.addEventListener('click', function () {
      var remote = callEl('glc-call-remote');
      try {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture();
        } else if (remote && remote.requestPictureInPicture) {
          remote.requestPictureInPicture();
        }
      } catch (e) { /* PiP refused: inline video stays */ }
    });
    var speaker = callEl('glc-call-speaker');
    if (speaker) speaker.addEventListener('click', function () {
      callState.speakerOn = !callState.speakerOn;
      var remote = callEl('glc-call-remote');
      if (remote) remote.muted = !callState.speakerOn;
      setBtn('glc-call-speaker', true,
        callState.speakerOn ? CS.speakerOff : CS.speakerOn,
        callState.speakerOn);
    });
    var minimize = callEl('glc-call-minimize');
    if (minimize) minimize.addEventListener('click', function () {
      setMinimized(true);
    });
    var pillMain = callEl('glc-call-pill-main');
    if (pillMain) pillMain.addEventListener('click', function () {
      if (callState.phase !== 'idle') { setMinimized(false); return; }
      broadcastCall({ type: 'cmd', cmd: 'restore' });
      if (callCfg.onPillTap) callCfg.onPillTap();
    });
    var pillMute = callEl('glc-call-pill-mute');
    if (pillMute) pillMute.addEventListener('click', function () {
      if (callState.phase !== 'idle') { toggleMute(); return; }
      broadcastCall({ type: 'cmd', cmd: 'mute' });
    });
    var pillEnd = callEl('glc-call-pill-end');
    if (pillEnd) pillEnd.addEventListener('click', function () {
      if (callState.phase !== 'idle') { endCall('end'); return; }
      if (remoteHostFresh() || hostElsewhere()) {
        broadcastCall({ type: 'cmd', cmd: 'end' });
        return;
      }
      // Host is gone: end directly so the other side is freed.
      var session = readSession();
      clearSession(session && session.callId);
      signal('end');
      updatePill();
    });
    // Escape shrinks the call to the pill — it never ends it.
    document.addEventListener('keydown', function (ev) {
      if (ev && ev.key === 'Escape' && callState.phase !== 'idle'
        && callState.phase !== 'ringing-in' && !callState.minimized) {
        setMinimized(true);
      }
    });
    var mute = callEl('glc-call-mute');
    if (mute) mute.addEventListener('click', toggleMute);
    var cam = callEl('glc-call-cam');
    if (cam) cam.addEventListener('click', function () {
      if (callState.sharing) return;
      callState.camOff = !callState.camOff;
      if (callState.stream) callState.stream.getVideoTracks()
        .forEach(function (t) { t.enabled = !callState.camOff; });
      setBtn('glc-call-cam', true,
        callState.camOff ? CS.camOn : CS.camOff, callState.camOff);
    });
    var share = callEl('glc-call-share');
    if (share) share.addEventListener('click', toggleShare);
    var bar = callEl('glc-call-bar');
    if (bar) bar.addEventListener('click', function () {
      if (callState.audioCtx && callState.audioCtx.resume) {
        callState.audioCtx.resume().catch(function () {});
      }
      playEl(callEl('glc-call-remote'));
    });
    // Leaving the page no longer ends the call: the session
    // heartbeat stops, the next page (or another tab) resumes
    // the same call, and a popup host is untouched by main-page
    // navigation. Closing the POPUP asks first; if it really
    // closes (no resume within the grace), the main page ends
    // the call. A call abandoned everywhere is ended by the
    // server's heartbeat expiry.
    window.addEventListener('beforeunload', function (ev) {
      if (isPopupPage() && callState.call
        && callState.phase !== 'idle') {
        ev.preventDefault();
        ev.returnValue = '';
      }
    });
    window.addEventListener('pagehide', function () {
      if (callState.call && callState.phase !== 'idle') {
        var session = readSession();
        if (session && session.hostId === myHostId()) {
          session.hostGoneAt = Date.now();
          storageSet(CALL_SESSION_KEY, session);
        }
        broadcastCall({ type: 'host-gone' });
      }
    });
    window.addEventListener('storage', function (ev) {
      if (ev && ev.key === CALL_SESSION_KEY
        && callState.phase === 'idle') {
        updatePill();
        pollCallNow();
      }
    });
    setupCallChannel();
    if (isPopupPage()) {
      if (document.body && document.body.classList) {
        document.body.classList.add('glc-call-popup-page');
      }
      if (callCfg.onPopupPage) callCfg.onPopupPage();
      var intent = storageGet(CALL_INTENT_KEY);
      if (intent && Date.now() - (intent.ts || 0) < 60000) {
        storageRemove(CALL_INTENT_KEY);
        if (intent.action === 'start') {
          startCall(intent.kind === 'video' ? 'video' : 'voice');
        } else if (intent.action === 'accept' && intent.callId) {
          callState.autoAcceptCallId = intent.callId;
        }
      }
    }
    updatePill();
    startUiTimer();
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') pollCallNow();
    });
    pollCall();
  }
  // The console copy of this script sits BEFORE the call-bar
  // markup in the page, so wiring immediately found no buttons
  // and every console call button was dead (the headline bug).
  // Wire now if the DOM is ready, else on DOMContentLoaded.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireCallButtons);
  } else {
    wireCallButtons();
  }
  // ==== GLC CALL CLIENT END ====

  loadConfig();
  refresh();
  reportVisitor();
  fireApiEvent('onLoad');

  window.GoinceLiveChat = { refresh: refresh, send: send, checkPresence: checkPresence, loadConfig: loadConfig, loadContext: loadContext, maybePushContext: maybePushContext, applyAccountIdentity: applyAccountIdentity, endChat: endChat, startNewChat: startNewChat, reportCurrentPage: reportCurrentPage, playWidgetSound: playWidgetSound, reportVisitor: reportVisitor, applyWidgetAppearance: applyWidgetAppearance };
})();
