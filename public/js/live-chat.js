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
      start: 'Start chat', placeholder: 'Type your message…', seen: 'Seen ',
      profile: 'So we can help faster, may we have your name and mobile number? (Optional)',
      name: 'Your name', phone: 'Mobile number (01…)', email: 'Email (optional)',
      save: 'Save', skip: 'Skip',
      couldNotSend: 'Could not send. Please check your connection and try again.',
      unavailable: 'Chat is unavailable right now. Please try again later or message us on WhatsApp.',
      blocked: 'Messaging is unavailable for this visitor.',
      talkToUs: 'Talk to us',
      csat: 'Was this chat helpful?',
      csatThanks: 'Thank you for your feedback!',
      orderChecking: 'Checking your order…',
      orderGeneric: 'We could not find an order with that number and phone. Please check both and try again.',
      fileTooLarge: 'That file is too large.',
      fileType: 'Only photos (JPG, PNG, GIF, WebP), videos (MP4, WebM) and PDF files can be sent.',
      movType: 'MOV videos cannot be played in chat. Please send the video as MP4 or WebM instead.',
      videoTooLarge: 'That video is too large.',
      sendingFile: 'Sending file…',
      sendingVideo: 'Sending video…',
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
      sendingVoice: 'Sending voice note…',
      stopRecording: 'Stop recording',
      agoSeconds: 's ago', agoMinutes: 'm ago',
      noSound: 'No sound detected — please check your microphone, then record again.',
      autoReply: 'অটো রিপ্লাই',
      humanSupport: 'মানব সাপোর্ট',
      connectingHuman: 'মানব সাপোর্টে যুক্ত করা হচ্ছে…',
      humanRequested: 'মানব সাপোর্ট চাওয়া হয়েছে — একজন এজেন্ট শীঘ্রই এই চ্যাটে যোগ দেবেন।',
      humanFailed: 'মানব সাপোর্ট চাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      bookAppointment: '📅 Book an appointment',
      book: 'Book',
      booked: '✅ Booked! We will confirm soon.',
      bookFailed: 'Could not book. Please try again.',
      bookNeedDetails: 'Please choose a date and give your name and a valid mobile number (01…).',
      bookingSending: 'Booking…',
      queuePosition: 'আপনি সারিতে {position} নম্বরে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      queueNext: 'আপনি সারির সামনে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      callbackDone: 'ধন্যবাদ! আপনার কলব্যাক অনুরোধ পেয়েছি — আমরা ফোন করব।',
      callbackAlready: 'আপনার কলব্যাক অনুরোধ আগেই পেয়েছি — আমরা ফোন করব।',
      callbackFailed: 'কলব্যাক অনুরোধ পাঠানো যায়নি। অনুগ্রহ করে সঠিক মোবাইল নম্বর (01…) দিয়ে আবার চেষ্টা করুন।',
      callbackSending: 'পাঠানো হচ্ছে…',
      newMessage: 'নতুন বার্তা',
      notifyEnable: 'নোটিফিকেশন চালু করুন',
      notifyOn: 'নোটিফিকেশন চালু আছে',
      notifyBlocked: 'ব্রাউজারে নোটিফিকেশন বন্ধ আছে',
      buyNow: '🛒 অর্ডার করুন', viewProduct: 'পণ্য দেখুন',
      buyOutOfStock: 'স্টকে নেই', buyFreeDelivery: 'ফ্রি ডেলিভারি',
      buyConfirm: '✅ অর্ডার নিশ্চিত করুন', buySending: 'অর্ডার পাঠানো হচ্ছে…',
      buyFailed: 'অর্ডার করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      buyNeedDetails: 'নাম, সঠিক মোবাইল নম্বর (01…) ও সম্পূর্ণ ঠিকানা দিন।',
      buyIntro: 'Cash on Delivery — pay when you receive the product.',
      buyName: 'Your name', buyPhone: 'Mobile number (01…)',
      buyAddress: 'Full address (house/road, area, district)',
      buyZone: 'Delivery area', buyInside: 'Inside Dhaka',
      buyOutside: 'Outside Dhaka', buyQty: 'Quantity',
      callbackBtn: '📞 Request a callback',
      callbackIntro: 'Give your mobile number — we will call you.',
      callbackName: 'Your name', callbackPhone: 'Mobile number (01…)',
      callbackWhen: 'When should we call?',
      callbackAsap: 'As soon as possible',
      callbackMorning: 'Morning (9am–12pm)',
      callbackAfternoon: 'Afternoon (12pm–5pm)',
      callbackEvening: 'Evening (5pm–10pm)',
      callbackNote: 'What is it about? (optional)',
      callbackSend: 'Send callback request',
      csatReasonsLabel: 'Choose a reason',
    },
    // Bangla (Phase 3): every built-in chrome string, behind the
    // owner toggle in console Settings (default English).
    bn: {
      online: 'অনলাইন — ', away: 'এখন আমরা নেই — বার্তা রেখে যান, আমরা যত তাড়াতাড়ি সম্ভব উত্তর দেব',
      start: 'চ্যাট শুরু করুন', placeholder: 'আপনার বার্তা লিখুন…', seen: 'দেখা হয়েছে ',
      profile: 'দ্রুত সাহায্য করতে আপনার নাম ও মোবাইল নম্বর দেবেন কি? (ঐচ্ছিক)',
      name: 'আপনার নাম', phone: 'মোবাইল নম্বর (01…)', email: 'ইমেইল (ঐচ্ছিক)',
      save: 'সেভ করুন', skip: 'বাদ দিন',
      couldNotSend: 'পাঠানো যায়নি। অনুগ্রহ করে ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।',
      unavailable: 'এখন চ্যাট পাওয়া যাচ্ছে না। অনুগ্রহ করে পরে আবার চেষ্টা করুন অথবা WhatsApp-এ বার্তা পাঠান।',
      blocked: 'এই ভিজিটরের জন্য বার্তা পাঠানো যাচ্ছে না।',
      talkToUs: 'আমাদের সাথে কথা বলুন',
      csat: 'এই চ্যাটটি কি সহায়ক ছিল?',
      csatThanks: 'আপনার মতামতের জন্য ধন্যবাদ!',
      orderChecking: 'আপনার অর্ডার পরীক্ষা করা হচ্ছে…',
      orderGeneric: 'ওই নম্বর ও মোবাইল নম্বরে কোনো অর্ডার পাওয়া যায়নি। অনুগ্রহ করে দুটোই পরীক্ষা করে আবার চেষ্টা করুন।',
      fileTooLarge: 'ফাইলটি অনেক বড়।',
      fileType: 'শুধু ছবি (JPG, PNG, GIF, WebP), ভিডিও (MP4, WebM) ও PDF ফাইল পাঠানো যাবে।',
      movType: 'MOV ভিডিও চ্যাটে চালানো যায় না। অনুগ্রহ করে ভিডিওটি MP4 বা WebM হিসেবে পাঠান।',
      videoTooLarge: 'ভিডিওটি অনেক বড়।',
      sendingFile: 'ফাইল পাঠানো হচ্ছে…',
      sendingVideo: 'ভিডিও পাঠানো হচ্ছে…',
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
      maximum: 'সর্বোচ্চ', typingLabel: 'টাইপ করছেন…',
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
      sendingVoice: 'ভয়েস নোট পাঠানো হচ্ছে…',
      stopRecording: 'রেকর্ড বন্ধ করুন',
      agoSeconds: ' সেকেন্ড আগে', agoMinutes: ' মিনিট আগে',
      noSound: 'কোনো শব্দ পাওয়া যায়নি — অনুগ্রহ করে মাইক্রোফোন পরীক্ষা করে আবার রেকর্ড করুন।',
      autoReply: 'অটো রিপ্লাই',
      humanSupport: 'মানব সাপোর্ট',
      connectingHuman: 'মানব সাপোর্টে যুক্ত করা হচ্ছে…',
      humanRequested: 'মানব সাপোর্ট চাওয়া হয়েছে — একজন এজেন্ট শীঘ্রই এই চ্যাটে যোগ দেবেন।',
      humanFailed: 'মানব সাপোর্ট চাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      bookAppointment: '📅 অ্যাপয়েন্টমেন্ট বুক করুন',
      book: 'বুক করুন',
      booked: '✅ বুক করা হয়েছে! আমরা শীঘ্রই নিশ্চিত করব।',
      bookFailed: 'বুক করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      bookNeedDetails: 'অনুগ্রহ করে তারিখ, আপনার নাম ও সঠিক মোবাইল নম্বর (01…) দিন।',
      bookingSending: 'বুক করা হচ্ছে…',
      queuePosition: 'আপনি সারিতে {position} নম্বরে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      queueNext: 'আপনি সারির সামনে আছেন। আনুমানিক অপেক্ষা প্রায় {minutes} মিনিট।',
      callbackDone: 'ধন্যবাদ! আপনার কলব্যাক অনুরোধ পেয়েছি — আমরা ফোন করব।',
      callbackAlready: 'আপনার কলব্যাক অনুরোধ আগেই পেয়েছি — আমরা ফোন করব।',
      callbackFailed: 'কলব্যাক অনুরোধ পাঠানো যায়নি। অনুগ্রহ করে সঠিক মোবাইল নম্বর (01…) দিয়ে আবার চেষ্টা করুন।',
      callbackSending: 'পাঠানো হচ্ছে…',
      newMessage: 'নতুন বার্তা',
      notifyEnable: 'নোটিফিকেশন চালু করুন',
      notifyOn: 'নোটিফিকেশন চালু আছে',
      notifyBlocked: 'ব্রাউজারে নোটিফিকেশন বন্ধ আছে',
      buyNow: '🛒 অর্ডার করুন', viewProduct: 'পণ্য দেখুন',
      buyOutOfStock: 'স্টকে নেই', buyFreeDelivery: 'ফ্রি ডেলিভারি',
      buyConfirm: '✅ অর্ডার নিশ্চিত করুন', buySending: 'অর্ডার পাঠানো হচ্ছে…',
      buyFailed: 'অর্ডার করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      buyNeedDetails: 'নাম, সঠিক মোবাইল নম্বর (01…) ও সম্পূর্ণ ঠিকানা দিন।',
      buyIntro: 'ক্যাশ অন ডেলিভারি — পণ্য হাতে পেয়ে টাকা দেবেন।',
      buyName: 'আপনার নাম', buyPhone: 'মোবাইল নম্বর (01…)',
      buyAddress: 'সম্পূর্ণ ঠিকানা (বাসা/রোড, এলাকা, জেলা)',
      buyZone: 'ডেলিভারি এলাকা', buyInside: 'ঢাকার ভিতরে',
      buyOutside: 'ঢাকার বাইরে', buyQty: 'পরিমাণ',
      callbackBtn: '📞 কলব্যাক অনুরোধ করুন',
      callbackIntro: 'আপনার মোবাইল নম্বর দিন — আমরা আপনাকে ফোন করব।',
      callbackName: 'আপনার নাম', callbackPhone: 'মোবাইল নম্বর (01…)',
      callbackWhen: 'কখন ফোন করব',
      callbackAsap: 'যত তাড়াতাড়ি সম্ভব',
      callbackMorning: 'সকাল (৯টা–১২টা)',
      callbackAfternoon: 'দুপুর (১২টা–৫টা)',
      callbackEvening: 'সন্ধ্যা (৫টা–১০টা)',
      callbackNote: 'কী বিষয়ে? (ঐচ্ছিক)',
      callbackSend: 'কলব্যাক পাঠান',
      csatReasonsLabel: 'কারণ বেছে নিন',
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
  // Mobile keyboard (fix/chat-mobile-audit): 100dvh does not
  // shrink for the on-screen keyboard on iOS Safari, so the
  // full-screen panel's composer sat hidden behind it. Pin
  // the open panel to the visual viewport (height + offset)
  // at phone widths; clear the pin on close / wider screens
  // so the desktop card layout is untouched.
  function isPhoneWidth() {
    return !!(window.matchMedia
      && window.matchMedia('(max-width: 640px)').matches);
  }
  function syncPanelViewport() {
    if (!panel || !panel.style) return;
    var vv = window.visualViewport;
    if (!open || !isPhoneWidth() || !vv || !vv.height) {
      panel.style.height = '';
      panel.style.top = '';
      panel.style.bottom = '';
      if (panel.style.removeProperty) {
        panel.style.removeProperty('--glc-vvh');
      }
      return;
    }
    var h = Math.round(vv.height) + 'px';
    if (panel.style.setProperty) panel.style.setProperty('--glc-vvh', h);
    panel.style.height = h;
    panel.style.top = Math.round(vv.offsetTop || 0) + 'px';
    panel.style.bottom = 'auto';
    if (inThread && box) box.scrollTop = box.scrollHeight;
  }
  if (window.visualViewport && window.visualViewport.addEventListener) {
    window.visualViewport.addEventListener('resize', syncPanelViewport);
    window.visualViewport.addEventListener('scroll', syncPanelViewport);
  }
  if (window.addEventListener) {
    window.addEventListener('resize', syncPanelViewport);
    window.addEventListener('orientationchange', syncPanelViewport);
  }
  // Opening the widget / tapping Start must not throw the
  // keyboard over the greeting, profile ask and messages on
  // a phone; the customer taps the composer when ready.
  // Desktop keeps autofocus.
  function focusComposer() {
    if (isPhoneWidth()) return;
    if (input.focus) input.focus();
  }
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
  var liveChatOffHidden = false; // owner turned Live Chat fully off
  var allowedDomainsCfg = null; // PR 6 domain restriction
  var contentCfg = null; // PR 3 widget content
  var isOnlineNow = false;
  var originalTitle = document.title;
  var titleTimer = null;
  var visitorCountryCode = null;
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
  // Order-from-chat + follow-up (feat/chat-advanced).
  var chatOrderCfg = { enabled: true };
  var followUpCfg = null;
  var followUpTimer = null;
  var followUpProductId = null;
  var buyCard = null;
  var buyIdempotencyKey = null;
  var buySubmitting = false;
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
      // Remember the unlock (fix/chat-sync-notify): a later page
      // may then resume the context on load where the browser's
      // autoplay policy allows (engaged sites), and the first
      // tap anywhere re-unlocks everywhere else.
      try { localStorage.setItem('glc-audio-unlocked', '1'); } catch (e) { /* ignore */ }
    } catch (e) { /* audio unavailable — chat still works */ }
  }
  try {
    if (localStorage.getItem('glc-audio-unlocked') === '1') unlockAudio();
  } catch (e) { /* ignore */ }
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
  // Stale visitor session recovery: after a server/secret change an
  // old stored identity/token can make send/end fail forever.
  // Clear it and start fresh automatically (profile is kept).
  // Blocked/off 403s are NOT reset — that would evade a block.
  function isStaleSessionError(status, data) {
    if (status === 401) return true;
    if (status !== 403) return false;
    if (data && (data.blocked || data.liveChatOff)) return false;
    var err = String((data && data.error) || '');
    if (/blocked|unavailable for this visitor|turned off/i.test(err)) return false;
    return true;
  }
  function resetVisitorSession() {
    try { localStorage.removeItem('glc-chat-id'); } catch (e) {}
    contextToken = null; contextFetchedAt = 0; contextAttemptedAt = 0;
    contextPushedToken = null; conversationId = null;
    identifier = chatId();
    return identifier;
  }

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

  function addBubble(sender, text, createdAt, attachment, senderName, meta) {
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
    if (meta && Array.isArray(meta.cards) && meta.cards.length) {
      bubble.appendChild(renderProductCards(meta.cards));
    }
    bubble.appendChild(time);
    box.appendChild(bubble);
    if (seenEl && seenEl.parentNode === box.parentNode) { /* seen stays below */ }
    box.scrollTop = box.scrollHeight;
    lastSender = sender; lastTs = ts;
    return bubble;
  }

  // Product cards (feat/chat-advanced): image, name, live price,
  // stock + Order (COD) button opening the buy form. Built with
  // text nodes only; image/link URLs were cleaned server-side to
  // shop paths. Out-of-stock / COD-off cards show why, no button.
  function moneyText(n) {
    var v = Number(n);
    if (!isFinite(v)) return '';
    return '৳' + v.toLocaleString('en-IN');
  }
  function renderProductCards(cards) {
    var wrap = document.createElement('span');
    wrap.className = 'glc-cards';
    cards.slice(0, 3).forEach(function (card) {
      var el = document.createElement('span');
      el.className = 'glc-card';
      if (card.imageUrl) {
        var img = document.createElement('img');
        img.className = 'glc-card-img';
        img.src = card.imageUrl;
        img.alt = card.name || '';
        img.loading = 'lazy';
        el.appendChild(img);
      }
      var main = document.createElement('span');
      main.className = 'glc-card-main';
      var name = document.createElement('strong');
      name.className = 'glc-card-name';
      name.textContent = card.name || '';
      main.appendChild(name);
      var price = document.createElement('span');
      price.className = 'glc-card-price';
      price.textContent = moneyText(card.price)
        + (card.compareAtPrice && card.compareAtPrice > card.price
          ? '  ' + moneyText(card.compareAtPrice) : '')
        + (card.freeDelivery ? ' · ' + t('buyFreeDelivery') : '');
      main.appendChild(price);
      var out = card.stock !== null && card.stock !== undefined && Number(card.stock) <= 0;
      if (out) {
        var stock = document.createElement('span');
        stock.className = 'glc-card-stock';
        stock.textContent = t('buyOutOfStock');
        main.appendChild(stock);
      }
      var actions = document.createElement('span');
      actions.className = 'glc-card-actions';
      if (!out && card.codAllowed !== false && chatOrderCfg.enabled && !chatClosed) {
        var buy = document.createElement('button');
        buy.type = 'button';
        buy.className = 'glc-card-buy';
        buy.textContent = t('buyNow');
        buy.addEventListener('click', function () { openBuyForm(card); });
        actions.appendChild(buy);
      }
      if (card.url && /^(https?:\/\/|\/)/i.test(String(card.url))) {
        var view = document.createElement('a');
        view.className = 'glc-card-view';
        view.href = card.url;
        view.target = '_blank';
        view.rel = 'noopener';
        view.textContent = t('viewProduct');
        actions.appendChild(view);
      }
      main.appendChild(actions);
      el.appendChild(main);
      wrap.appendChild(el);
    });
    return wrap;
  }
  function buyTotalText() {
    if (!buyCard) return '';
    var qtyEl = document.getElementById('glc-buy-qty');
    var zoneEl = document.getElementById('glc-buy-zone');
    var qty = Math.min(5, Math.max(1, parseInt(qtyEl && qtyEl.value, 10) || 1));
    var subtotal = Number(buyCard.price) * qty;
    var delivery = buyCard.freeDelivery ? 0
      : (zoneEl && zoneEl.value === 'outside_dhaka'
        ? buyCard.deliveryOutside : buyCard.deliveryInside);
    if (delivery === null || delivery === undefined) {
      return 'পণ্য: ' + moneyText(subtotal) + ' + ডেলিভারি চার্জ (অর্ডারের সময় নিশ্চিত হবে)';
    }
    return 'পণ্য ' + moneyText(subtotal) + ' + ডেলিভারি '
      + (Number(delivery) > 0 ? moneyText(delivery) : 'ফ্রি')
      + ' = সর্বমোট ' + moneyText(subtotal + Number(delivery))
      + ' (ক্যাশ অন ডেলিভারি)';
  }
  function refreshBuyTotal() {
    var el = document.getElementById('glc-buy-total');
    if (el) el.textContent = buyTotalText();
  }
  function openBuyForm(card) {
    if (!card || chatClosed) return;
    buyCard = card;
    // One idempotency key per form attempt: retries reuse it, so a
    // double-tap can never create two orders.
    buyIdempotencyKey = 'chat-' + Date.now().toString(36) + '-'
      + Math.random().toString(36).slice(2, 10);
    showThread();
    hideOtherWidgetForms('glc-buy-form');
    var formEl = document.getElementById('glc-buy-form');
    if (!formEl) return;
    var img = document.getElementById('glc-buy-img');
    if (img) {
      if (card.imageUrl) { img.src = card.imageUrl; img.alt = card.name || ''; img.hidden = false; }
      else { img.hidden = true; img.removeAttribute('src'); }
    }
    var nameEl = document.getElementById('glc-buy-name');
    if (nameEl) nameEl.textContent = card.name || '';
    var priceEl = document.getElementById('glc-buy-price');
    if (priceEl) {
      priceEl.textContent = moneyText(card.price)
        + (card.freeDelivery ? ' · ' + t('buyFreeDelivery') : '');
    }
    var custEl = document.getElementById('glc-buy-customer');
    var phoneEl = document.getElementById('glc-buy-phone');
    if (custEl && !custEl.value) {
      custEl.value = (accountIdentity && accountIdentity.name)
        || (profile && profile.name) || '';
    }
    if (phoneEl && !phoneEl.value && profile && profile.phone) phoneEl.value = profile.phone;
    var errEl = document.getElementById('glc-buy-error');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    formEl.hidden = false;
    refreshBuyTotal();
    formEl.scrollIntoView({ block: 'nearest' });
    if (custEl && !custEl.value && custEl.focus) custEl.focus();
    else if (phoneEl && phoneEl.focus) phoneEl.focus();
  }
  // One form at a time (widget audit): opening order-status,
  // callback or the buy form closes the other two, so panels
  // never stack and a tap never opens the wrong extra panel.
  function hideOtherWidgetForms(exceptId) {
    ['glc-order-form', 'glc-callback', 'glc-buy-form'].forEach(function (id) {
      if (id === exceptId) return;
      var el = document.getElementById(id);
      if (el) el.hidden = true;
    });
    var em = document.getElementById('glc-emoji-menu');
    if (em) em.hidden = true;
    var eb = document.getElementById('glc-emoji-btn');
    if (eb) eb.setAttribute('aria-expanded', 'false');
  }
  function hideBuyForm() {
    var formEl = document.getElementById('glc-buy-form');
    if (formEl) formEl.hidden = true;
  }
  function buyError(text) {
    var errEl = document.getElementById('glc-buy-error');
    if (errEl) { errEl.textContent = text; errEl.hidden = false; }
    else showNotice(text);
  }
  function submitBuyForm() {
    if (buySubmitting || !buyCard) return;
    if (!serviceUrl || typeof fetch !== 'function') { buyError(t('unavailable')); return; }
    var custEl = document.getElementById('glc-buy-customer');
    var phoneEl = document.getElementById('glc-buy-phone');
    var addrEl = document.getElementById('glc-buy-address');
    var zoneEl = document.getElementById('glc-buy-zone');
    var qtyEl = document.getElementById('glc-buy-qty');
    var customerName = custEl ? custEl.value.trim() : '';
    var phone = phoneEl ? phoneEl.value.trim() : '';
    var address = addrEl ? addrEl.value.trim() : '';
    var phoneDigits = phone.replace(/[^0-9+]/g, '')
      .replace(/^\+880/, '0').replace(/^880/, '0');
    if (customerName.length < 2 || !/^01[3-9][0-9]{8}$/.test(phoneDigits)
      || address.length < 8) {
      buyError(t('buyNeedDetails'));
      return;
    }
    var btn = document.getElementById('glc-buy-submit');
    buySubmitting = true;
    if (btn) { btn.disabled = true; btn.textContent = t('buySending'); }
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        productId: buyCard.id,
        quantity: parseInt(qtyEl && qtyEl.value, 10) || 1,
        customerName: customerName,
        phone: phoneDigits,
        address: address,
        deliveryZone: zoneEl ? zoneEl.value : 'inside_dhaka',
        idempotencyKey: buyIdempotencyKey,
      }),
    }, 20000).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        buySubmitting = false;
        if (btn) { btn.disabled = false; btn.textContent = t('buyConfirm'); }
        if (!res.ok || !data.ok) {
          buyError((data && data.error) || t('buyFailed'));
          return;
        }
        hideBuyForm();
        // Remember name/phone for next time (never the address).
        profile = { name: customerName, phone: phoneDigits, email: (profile && profile.email) || null };
        try { localStorage.setItem('glc-profile', JSON.stringify(profile)); } catch (e) { /* ignore */ }
        var m = data.message;
        if (m && m.id && !renderedIds[m.id]) {
          renderedIds[m.id] = true;
          if (m.id > lastSeenId) lastSeenId = m.id;
          addBubble(m.sender || 'bot', m.message, m.created_at, m.attachment, m.senderName, m.meta);
        }
        setTimeout(refresh, 800);
      });
    }).catch(function () {
      buySubmitting = false;
      if (btn) { btn.disabled = false; btn.textContent = t('buyConfirm'); }
      buyError(t('buyFailed'));
    });
  }
  // Follow-up bubble (feat/chat-advanced): lingering on a product
  // or cart page without ordering earns ONE gentle invitation per
  // day (owner toggle + delay in Settings). Clicking opens the
  // chat and, on a product page, that product's order form.
  function scheduleFollowUp() {
    if (!followUpCfg || !followUpCfg.enabled || !chatOrderCfg.enabled) return;
    var path = window.location.pathname;
    var productMatch = path.match(/^\/product\/(\d+)/);
    var isCart = path === '/cart';
    if (!productMatch && !isCart) return;
    followUpProductId = productMatch ? Number(productMatch[1]) : null;
    var today = new Date().toISOString().slice(0, 10);
    try {
      if (localStorage.getItem('glc-followup-day') === today) return;
    } catch (e) { /* ignore */ }
    if (followUpTimer !== null) return;
    var delay = Math.max(10, Number(followUpCfg.browseDelaySeconds) || 45) * 1000;
    followUpTimer = setTimeout(function () {
      followUpTimer = null;
      if (open || hasOpened || Object.keys(renderedIds).length > 0) return;
      var bubble = document.getElementById('glc-proactive');
      var text = document.getElementById('glc-proactive-text');
      if (!bubble || !text || !bubble.hidden) return;
      if (!followUpCfg.browseMessage) return;
      text.textContent = followUpCfg.browseMessage;
      bubble.hidden = false;
      try { localStorage.setItem('glc-followup-day', today); } catch (e) { /* ignore */ }
    }, delay);
  }
  function openFollowUpOrder() {
    if (!followUpProductId || !serviceUrl || typeof fetch !== 'function') return;
    fetchWithTimeout(serviceUrl + '/api/conversations/' + encodeURIComponent(identifier) + '/order-product', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ productId: followUpProductId }),
    }).then(function (res) { return res.json().catch(function () { return {}; }); })
      .then(function (data) {
        if (data && data.ok && data.card) openBuyForm(data.card);
      }).catch(function () { /* chat is open; customer can ask */ });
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
  var humanRequesting = false;
  function requestHumanSupport() {
    if (humanRequesting || humanRequested) return;
    if (!serviceUrl || typeof fetch !== 'function') { showNotice(t('unavailable')); return; }
    humanRequesting = true;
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
          humanRequesting = false;
          if (data && data.closed) setClosed(true);
          showNotice((data && data.error) || t('humanFailed'));
          if (humanButtonEl) {
            humanButtonEl.disabled = false;
            humanButtonEl.textContent = '🧑 ' + (autoReplyCfg.humanLabel || t('humanSupport'));
          }
          return;
        }
        humanRequesting = false;
        humanRequested = true;
        hideHumanButton();
        var ack = data && data.message;
        if (ack && ack.id && !renderedIds[ack.id]) {
          renderedIds[ack.id] = true;
          if (ack.id > lastSeenId) lastSeenId = ack.id;
          addBubble(ack.sender || 'bot', ack.message, ack.created_at, ack.attachment, ack.senderName, ack.meta);
        }
        if (data && data.autoReply) applyAutoReplyState(data.autoReply);
        if (data && data.queue) applyQueue(data.queue);
        showNotice(t('humanRequested'));
        setTimeout(refresh, 800);
      });
    }).catch(function () {
      humanRequesting = false;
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
      addBubble(m.sender || 'bot', m.message, m.created_at, m.attachment, m.senderName, m.meta);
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
    hideOtherWidgetForms('glc-callback');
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
    var phoneDigits = (phoneEl ? phoneEl.value : '').replace(/[^0-9+]/g, '')
      .replace(/^\+880/, '0').replace(/^880/, '0');
    if (!/^01[3-9][0-9]{8}$/.test(phoneDigits)) {
      showNotice(t('invalidPhone'));
      if (phoneEl && phoneEl.focus) phoneEl.focus();
      return;
    }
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
      presenceEl.title = presenceEl.textContent;
      if (presenceDot) presenceDot.classList.remove('glc-dot-away');
    } else {
      presenceEl.textContent = awayMessage
        || (contentCfg && (contentCfg.awayText || contentCfg.offlineText)) || t('away');
      presenceEl.title = presenceEl.textContent;
      if (presenceDot) presenceDot.classList.add('glc-dot-away');
    }
  }
  // ---- Site-wide new-message alerts (fix/chat-sync-notify) ----
  // The widget is on every shop page (footer) and now polls in
  // background tabs too, so an agent reply reaches the customer
  // on ANY tab/page: sound (once across tabs), unread badge,
  // tab-title flash, and a browser/service-worker notification
  // when the chat is minimized or the tab is hidden. Clicking
  // the notification focuses a shop tab and opens the chat.
  var notifyTabId = 't' + Date.now().toString(36)
    + Math.random().toString(36).slice(2, 9);
  var notifyChannel = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      notifyChannel = new BroadcastChannel('glc-chat-notify');
      notifyChannel.onmessage = function (ev) {
        var msg = ev && ev.data;
        if (!msg || msg.tabId === notifyTabId) return;
        if (msg.type === 'seen') {
          unseenAdmin = 0;
          setBadge();
          stopTitleFlash();
        }
      };
    }
  } catch (e) { notifyChannel = null; }
  function broadcastNotify(msg) {
    if (!notifyChannel) return;
    try { msg.tabId = notifyTabId; notifyChannel.postMessage(msg); }
    catch (e) { /* channel closed */ }
  }
  // Sound-once claim across tabs: every tab writes its claim for
  // this message id, then re-reads after a beat — only the tab
  // whose claim survived plays. (The OS notification needs no
  // claim: the same tag replaces itself.)
  function claimSoundOnce(messageId, play) {
    var key = 'glc-notify-claim';
    try {
      var prev = JSON.parse(localStorage.getItem(key) || 'null');
      if (prev && Number(prev.id) >= Number(messageId)
        && Date.now() - (prev.ts || 0) < 60000) return;
      localStorage.setItem(key, JSON.stringify(
        { id: Number(messageId), tabId: notifyTabId, ts: Date.now() }));
    } catch (e) { play(); return; }
    setTimeout(function () {
      try {
        var winner = JSON.parse(localStorage.getItem(key) || 'null');
        if (winner && winner.tabId === notifyTabId
          && Number(winner.id) === Number(messageId)) play();
      } catch (e) { play(); }
    }, 180);
  }
  function showChatNotification(previewText) {
    if (open && document.visibilityState !== 'hidden') return;
    if (typeof Notification === 'undefined'
      || Notification.permission !== 'granted') return;
    var title = t('newMessage') + ' — Goince';
    var body = String(previewText || '').slice(0, 140);
    var data = { url: window.location.pathname + '#glc-chat', glcChat: true };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) {
          if (reg && reg.showNotification) {
            return reg.showNotification(title, {
              body: body, tag: 'glc-chat-message', renotify: true,
              icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
              data: data,
            });
          }
          throw new Error('no sw registration');
        }).catch(function () { plainNotification(title, body); });
        return;
      }
    } catch (e) { /* fall through to plain */ }
    plainNotification(title, body);
  }
  function plainNotification(title, body) {
    try {
      var n = new Notification(title,
        { body: body, tag: 'glc-chat-message', icon: '/icons/icon-192.png' });
      n.onclick = function () {
        try { window.focus(); } catch (e) { /* ignore */ }
        setOpen(true);
        showThread();
        n.close();
      };
    } catch (e) { /* blocked: badge + sound still cover it */ }
  }
  function renderNotifyButton() {
    var btn = document.getElementById('glc-notify-btn');
    if (!btn) return;
    if (typeof Notification === 'undefined') { btn.hidden = true; return; }
    btn.hidden = false;
    var perm = Notification.permission;
    btn.textContent = perm === 'granted' ? '🔔' : '🔕';
    btn.title = perm === 'granted' ? t('notifyOn')
      : perm === 'denied' ? t('notifyBlocked') : t('notifyEnable');
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', perm === 'granted' ? 'true' : 'false');
  }
  function stopTitleFlash() {
    if (titleTimer) { clearInterval(titleTimer); titleTimer = null; }
    if (document.title !== originalTitle) document.title = originalTitle;
  }
  function flashTabTitle() {
    if (behaviorCfg && behaviorCfg.tabTitleNotification === false) return;
    if (!document.hidden && open) return;
    if (titleTimer) return;
    var flip = false;
    titleTimer = setInterval(function () {
      flip = !flip;
      var count = Math.max(1, unseenAdmin);
      document.title = flip
        ? '(' + count + ') ' + t('newMessage') + ' — ' + originalTitle
        : originalTitle;
      if (!document.hidden && open) stopTitleFlash();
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
    // Order-from-chat + callback forms: these used to stay in
    // Bangla even when the owner set the widget language to
    // English (mixed-language panel). Every label follows t() now;
    // Bangla mode keeps the exact previous wording.
    setText('glc-buy-intro', 'buyIntro');
    setAttr('glc-buy-customer', 'placeholder', 'buyName');
    setAttr('glc-buy-customer', 'aria-label', 'buyName');
    setAttr('glc-buy-phone', 'placeholder', 'buyPhone');
    setAttr('glc-buy-phone', 'aria-label', 'buyPhone');
    setAttr('glc-buy-address', 'placeholder', 'buyAddress');
    setAttr('glc-buy-address', 'aria-label', 'buyAddress');
    setText('glc-buy-zone-label', 'buyZone');
    setText('glc-buy-qty-label', 'buyQty');
    setAttr('glc-buy-close', 'aria-label', 'cancel');
    setText('glc-buy-cancel', 'cancel');
    var zoneEl = document.getElementById('glc-buy-zone');
    if (zoneEl && zoneEl.options && zoneEl.options.length >= 2) {
      zoneEl.options[0].textContent = t('buyInside');
      zoneEl.options[1].textContent = t('buyOutside');
    }
    setText('glc-callback-btn', 'callbackBtn');
    setText('glc-queue-callback', 'callbackBtn');
    setText('glc-callback-intro', 'callbackIntro');
    setAttr('glc-callback-name', 'placeholder', 'callbackName');
    setAttr('glc-callback-name', 'aria-label', 'callbackName');
    setAttr('glc-callback-phone', 'placeholder', 'callbackPhone');
    setAttr('glc-callback-phone', 'aria-label', 'callbackPhone');
    setAttr('glc-callback-time', 'aria-label', 'callbackWhen');
    setAttr('glc-callback-note', 'placeholder', 'callbackNote');
    setAttr('glc-callback-note', 'aria-label', 'callbackNote');
    setText('glc-callback-send', 'callbackSend');
    setText('glc-callback-cancel', 'cancel');
    var timeEl = document.getElementById('glc-callback-time');
    if (timeEl && timeEl.options && timeEl.options.length >= 4) {
      timeEl.options[0].textContent = t('callbackAsap');
      timeEl.options[1].textContent = t('callbackMorning');
      timeEl.options[2].textContent = t('callbackAfternoon');
      timeEl.options[3].textContent = t('callbackEvening');
    }
    setAttr('glc-csat-reasons', 'aria-label', 'csatReasonsLabel');
    setAttr('glc-csat-comment', 'placeholder', 'csatComment');
    setAttr('glc-csat-comment', 'aria-label', 'csatComment');
    setText('glc-csat-send', 'csatSend');
    setText('glc-attach-cancel', 'removeAttachment');
    setText('glc-attach-send', 'sendAttachment');
    setAttr('glc-profile-name', 'aria-label', 'name');
    setAttr('glc-profile-phone', 'aria-label', 'phone');
    setAttr('glc-profile-email', 'aria-label', 'email');
    setAttr('glc-order-number', 'aria-label', 'orderNumber');
    setAttr('glc-order-phone', 'aria-label', 'phone');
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
  // Home blocks (previous chats, booking) belong ABOVE the
  // Start chat button; appending them after it buried them
  // below the fold on phones (fix/chat-mobile-audit).
  function insertHomeBlock(homeEl, wrap) {
    var start = document.getElementById('glc-start');
    if (start && start.parentNode === homeEl && homeEl.insertBefore) {
      homeEl.insertBefore(wrap, start);
    } else {
      homeEl.appendChild(wrap);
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
          item.addEventListener('click', function () {
            showThread();
            if (c.status === 'closed') {
              showNotice(t('closedTitle') + '. ' + t('closedText'));
            }
          });
          wrap.appendChild(item);
        });
        insertHomeBlock(home, wrap);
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
    insertHomeBlock(home, wrap);
  }
  // Quick chip: one tap = one message. A double-tap of the same
  // chip inside 1.5s is ignored instead of sending twice.
  var lastChipAt = 0;
  var lastChipText = '';
  function sendChip(chipText) {
    var now = Date.now();
    if (chipText === lastChipText && now - lastChipAt < 1500) return;
    lastChipText = chipText;
    lastChipAt = now;
    showThread();
    send(chipText);
  }
  // Live Chat full OFF: hide button + box (and the proactive
  // bubble) wherever the state arrives from — /api/config on
  // load, the presence check, or the message poll — so turning
  // it off reaches visitors already on the page. Turning it
  // back on shows the button again (only if WE hid it).
  function applyLiveChatOnOff(active) {
    if (active === false) {
      liveChatOffHidden = true;
      if (open) setOpen(false);
      hideProactive(false);
      if (typeof widgetApi !== 'undefined') widgetApi.hideWidget();
      if (root) root.style.display = 'none';
    } else if (active === true && liveChatOffHidden) {
      liveChatOffHidden = false;
      if (root) root.style.display = '';
      if (typeof widgetApi !== 'undefined') widgetApi.showWidget();
    }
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
          b.addEventListener('click', function () { sendChip(chipText); });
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
    if (typeof cfg.propertyActive === 'boolean') applyLiveChatOnOff(cfg.propertyActive);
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
    if (cfg.chatOrder) chatOrderCfg.enabled = cfg.chatOrder.enabled !== false;
    if (cfg.followUp) { followUpCfg = cfg.followUp; scheduleFollowUp(); }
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
        Array.prototype.forEach.call(
          box.querySelectorAll('.glc-talk-btn'), function (old) { old.remove(); });
        addBubble('customer', faq.question, null);
        addBubble('system', faq.answer, null);
        var talk = document.createElement('button');
        talk.type = 'button';
        talk.className = 'glc-talk-btn';
        talk.textContent = t('talkToUs');
        talk.addEventListener('click', function () {
          talk.remove();
          focusComposer();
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
  // One invitation bubble (Proactive; the old Attention grabber
  // merged into it, animation included).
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
      if (proactiveCfg.animation !== false) root.classList.add('glc-attention');
    }, delay);
  }
  function hideProactive(remember) {
    var bubble = document.getElementById('glc-proactive');
    if (bubble) bubble.hidden = true;
    root.classList.remove('glc-attention');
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
        if (data && typeof data.propertyActive === 'boolean') applyLiveChatOnOff(data.propertyActive);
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
    // Background tabs poll too (fix/chat-sync-notify): this was
    // the root cause of "no sound/notification on another tab" —
    // a hidden tab returned early and never saw the agent reply
    // until the customer came back to it. Browser timer
    // throttling paces hidden polls; typing/presence below stay
    // foreground-only.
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
        var lastAdminMessageId = 0;
        // First poll after load (or after a conversation switch)
        // renders history — old agent messages must not auto-open
        // the widget or play a sound. Only later polls count.
        var isBaselinePoll = !pollBaselineDone;
        messages.forEach(function (m) {
          if (renderedIds[m.id]) return;
          renderedIds[m.id] = true;
          if (m.id > lastSeenId) lastSeenId = m.id;
          addBubble(m.sender, m.message, m.created_at, m.attachment, m.senderName, m.meta);
          if (m.sender === 'customer' && m.created_at) {
            lastCustomerTs = Math.max(lastCustomerTs, Date.parse(m.created_at) || 0);
          }
          if (m.sender === 'admin' || m.sender === 'bot') {
            sawAdmin = true;
            newAdminCount += 1;
            if (Number(m.id) > lastAdminMessageId) lastAdminMessageId = Number(m.id);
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
        if (data && typeof data.propertyActive === 'boolean') applyLiveChatOnOff(data.propertyActive);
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
          claimSoundOnce(lastAdminMessageId || Date.now(), function () {
            playWidgetSound('widget');
          });
          flashTabTitle();
          showChatNotification(lastAdminPreviewText);
          if (!open) showMessagePreview(lastAdminPreviewText);
          // Auto-open only a VISIBLE minimized widget: opening in
          // a hidden tab would clear the unread badge before the
          // customer ever saw it.
          if (!open && autoOpenEnabled
            && document.visibilityState !== 'hidden') {
            setOpen(true);
            showThread();
          }
        }
        if (!switchedConversation) pollBaselineDone = true;
        reportCurrentPage(false);
        setBadge();
        if (open && document.visibilityState !== 'hidden') {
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
  function sendNow(text, retriedFresh) {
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
            if (!retriedFresh && isStaleSessionError(res.status, data)) {
              resetVisitorSession();
              return loadContext().then(function () { return sendNow(text, true); });
            }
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
        if (!res.ok) {
          // End must never be a no-op: stale session -> clear it and
          // start a fresh chat automatically.
          resetVisitorSession();
          chatClosed = false;
          resetThreadForNewChat();
          setClosed(false);
          showThread();
          refresh();
          return;
        }
        if (data.conversationId) conversationId = data.conversationId;
        if (data.csatRating) csatRating = data.csatRating;
        if (data.profile) applyServerProfile(data.profile);
        setClosed(true);
        box.scrollTop = box.scrollHeight;
      });
    }).catch(function () {
      if (endBtn) endBtn.disabled = false;
      resetVisitorSession();
      chatClosed = false;
      resetThreadForNewChat();
      setClosed(false);
      showThread();
      refresh();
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
        focusComposer();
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
      stopTitleFlash();
      broadcastNotify({ type: 'seen' });
      renderNotifyButton();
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
      if (inThread) focusComposer();
    }
    syncPanelViewport();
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
    focusComposer();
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
    var wasFollowUp = !!(followUpProductId && followUpCfg && followUpCfg.enabled
      && proactiveText.textContent === followUpCfg.browseMessage);
    hideProactive(false);
    setOpen(true);
    showThread();
    if (wasFollowUp) openFollowUpOrder();
    else focusComposer();
  });
  // Buy form buttons (feat/chat-advanced).
  var buySubmitEl = document.getElementById('glc-buy-submit');
  if (buySubmitEl) buySubmitEl.addEventListener('click', submitBuyForm);
  var buyCancelEl = document.getElementById('glc-buy-cancel');
  if (buyCancelEl) buyCancelEl.addEventListener('click', hideBuyForm);
  var buyCloseEl = document.getElementById('glc-buy-close');
  if (buyCloseEl) buyCloseEl.addEventListener('click', hideBuyForm);
  ['glc-buy-zone', 'glc-buy-qty'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', refreshBuyTotal);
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
      hideOtherWidgetForms('glc-order-form');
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
        emojiBtn.setAttribute('aria-expanded', 'false');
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
      sendChip(this.textContent);
    });
  }

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    var lb = document.getElementById('glc-lightbox');
    if (lb && !lb.hidden) { lb.hidden = true; return; }
    var em = document.getElementById('glc-emoji-menu');
    if (em && !em.hidden) {
      em.hidden = true;
      var eb = document.getElementById('glc-emoji-btn');
      if (eb) eb.setAttribute('aria-expanded', 'false');
      return;
    }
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
  // Resource fix: adaptive poll. Every shop visitor used to poll
  // the chat service every 5 s forever — even with the widget
  // closed and no conversation (nothing can arrive then except a
  // config/presence change) and in hidden tabs. Now: open widget
  // or an existing conversation keeps the fast poll (agent reply
  // sound/auto-open unchanged); no conversation yet polls every
  // 20 s; a hidden tab polls every 60 s (visibilitychange above
  // refreshes immediately on return, and a conversation reply in
  // a hidden tab still sounds within a minute).
  function nextPollDelay() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 60000;
    if (!open && !conversationId) return Math.max(pollMs, 20000);
    return pollMs;
  }
  function schedulePoll() {
    pollTimer = setTimeout(function () {
      Promise.resolve(refresh()).catch(function () {}).then(schedulePoll, schedulePoll);
    }, nextPollDelay());
  }
  if (pollTimer === null && typeof setTimeout === 'function') {
    schedulePoll();
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        if (open) stopTitleFlash();
        refresh();
      }
    });
    // Notification click (service worker relays): open the chat
    // in this tab. A fresh tab opened by the click carries
    // #glc-chat and opens below at boot.
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
        navigator.serviceWorker.addEventListener('message', function (ev) {
          var data = ev && ev.data;
          if (data && data.type === 'glc-open-chat') {
            setOpen(true);
            showThread();
          }
        });
      }
    } catch (e) { /* SW messaging is best-effort */ }
    var notifyBtn = document.getElementById('glc-notify-btn');
    if (notifyBtn) {
      notifyBtn.addEventListener('click', function () {
        unlockAudio();
        if (typeof Notification === 'undefined'
          || !Notification.requestPermission) { renderNotifyButton(); return; }
        if (Notification.permission === 'default') {
          Notification.requestPermission().then(function (perm) {
            try { localStorage.setItem('glc-notify-permission', perm); }
            catch (e) { /* ignore */ }
            renderNotifyButton();
          }).catch(function () { renderNotifyButton(); });
        } else {
          renderNotifyButton();
        }
      });
      renderNotifyButton();
    }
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
    // The call client plays the chosen ringtone itself
    // (feat/chat-whatsapp-call); the widget sound would double it.
    ringtoneClient: true,
    onIncoming: function () {
      // Incoming call opens the minimized widget (sound needs a
      // prior tap on the page — the open panel + Accept button
      // show either way).
      setOpen(true);
      showThread();
      stopCallRing();
    },
    // Missed call, one tap: voice note recorder / message box.
    onVoiceNote: function () {
      setOpen(true);
      showThread();
      var mic = document.getElementById('glc-mic-btn');
      if (mic && !mic.hidden) mic.click();
      else {
        var input = document.getElementById('glc-input');
        if (input) input.focus();
      }
    },
    onMessage: function () {
      setOpen(true);
      showThread();
      var input = document.getElementById('glc-input');
      if (input) input.focus();
    },
    // Add participant mid-call: creates a group room, the link
    // lands in this chat for the other side, we open as host.
    roomBase: serviceUrl,
    onAddParticipant: function () {
      fetch(serviceUrl + '/api/conversations/'
        + encodeURIComponent(identifier) + '/call/add-participant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).then(function (r) { return r.json(); })
        .then(function (data) {
          if (data && data.ok && data.url) window.open(data.url, '_blank', 'noopener');
        }).catch(function () {});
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
    // Minimize while browsing: panel closes so the shop is
    // fully usable under the floating tile/pill; restoring
    // reopens the panel with the full call sheet.
    onMinimize: function () { setOpen(false); },
    onRestore: function () { setOpen(true); showThread(); },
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
      speakerOn: 'Speaker', speakerOff: 'Speaker',
      minimize: 'Minimize', restore: 'Back to call',
      minimizeHint: 'Minimize — browse while the call continues',
      minimizedLabel: 'Minimized', expand: 'Expand',
      you: 'You', mutedLabel: 'Muted', duration: 'Duration',
      reconnecting: 'Reconnecting…', endShort: 'End',
      reconnectingFor: 'Reconnecting… {time}',
      reconnectingHint: 'The call stays open until you end it.',
      honestNote: 'If your phone closes the browser, sound pauses — reopen this page and the same call resumes automatically.',
      returnToCall: 'Return to call', floatingWindow: 'Floating window',
      pip: 'Mini player',
      speakerHint: 'Tip: Speaker off is quieter, like an earpiece — or use headphones.',
      incoming: 'Incoming {kind} call from {name}',
      connecting: 'Connecting…', connected: 'Connected',
      weak: 'Connection weak — reconnecting…',
      failed: 'Connection failed. Check the internet and tap Retry.',
      retry: 'Retry', accept: 'Accept', reject: 'Reject',
      end: 'End', mute: 'Mute', unmute: 'Unmute',
      camOff: 'Video', camOn: 'Video', share: 'Share',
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
      encrypted: 'Encrypted connection (DTLS-SRTP)',
      switchVideo: 'Video', switchVoice: 'Voice',
      flipCamera: 'Flip camera', noSecondCamera: 'No second camera found on this device.',
      effects: 'Effects', react: 'React', raiseHand: 'Raise hand',
      lowerHand: 'Lower hand', inCallChat: 'Chat', send: 'Send',
      hold: 'Hold', resume: 'Resume', participants: 'People',
      addParticipant: 'Add person', more: 'More',
      muteBeforeAccept: 'Mute', camOffBeforeAccept: 'Camera',
      preview: 'Preview', hidePreview: 'Hide preview',
      callBack: 'Call back', voiceMessage: 'Voice message',
      message: 'Message', callHistory: 'Call history',
      noCallHistory: 'No calls yet.', missedShort: 'Missed',
      quality_excellent: 'Excellent connection',
      quality_good: 'Good connection', quality_poor: 'Poor connection',
      poorConnection: 'Poor connection — switch to audio only?',
      audioOnly: 'Audio only', keepVideo: 'Keep video',
      youOnHold: 'Call on hold', peerOnHold: 'The other side put the call on hold',
      peerRaisedHand: 'raised a hand', sharingScreen: 'sharing screen',
      videoRequestFrom: 'The other side wants to switch to video',
      videoRequestSent: 'Video request sent…',
      videoDeclined: 'Video request declined — staying on voice',
      decline: 'Decline',
      callWaiting: 'Call waiting: {name} is calling',
      holdAndAnswer: 'Hold & answer', endAndAnswer: 'End & answer',
      waitingMessageText: 'I am on another call — I will call you back shortly.',
      speakerOutput: 'Speaker / output', defaultOutput: 'Default output',
      outputUnsupported: 'Output choice is not supported in this browser',
      bluetoothHint: 'Bluetooth headset: connect it in your device Bluetooth settings first, then pick it above (where the browser allows choosing). A browser cannot switch a phone earpiece/speaker route directly.',
      volume: 'Volume', videoQuality: 'Video quality',
      qualityAuto: 'Auto', qualityDataSaver: 'Data saver',
      ringtone: 'Ringtone', ringtone_premium: 'Premium (recommended)',
      ringtone_aurora: 'Aurora', ringtone_classic: 'Classic',
      ringtone_soft: 'Soft', ringtone_chime: 'Chime',
      ringtone_none: 'Silent', ringtone_preview: '▶ Play preview',
      ringtone_stop: '■ Stop',
      audioProcessing: 'Audio processing',
      noiseSuppression: 'Noise suppression',
      echoCancellation: 'Echo cancellation',
      autoGain: 'Automatic volume (auto gain)',
      effectsNote: 'Background blur/replacement is a canvas approximation (centre stays sharp) — true person cut-out needs ML this site does not load.',
      effectsTooSlow: 'Effects turned off — this device is struggling to keep up.',
      effectsUnsupported: 'Effects are not supported in this browser.',
      effect_none: 'None', effect_blur: 'Background blur',
      effect_bg_teal: 'Teal background', effect_bg_sunset: 'Sunset background',
      effect_bg_night: 'Night background', effect_warm: 'Warm filter',
      effect_mono: 'Mono filter', effect_vivid: 'Vivid filter',
      effect_low_light: 'Low-light boost', effect_touch_up: 'Touch-up',
      pinSelf: 'Pin my video', pinPeer: 'Pin their video',
      groupInvite: 'Group call invite', joinGroup: 'Join group call',
      otherSide: 'the other side',
    },
    bn: {
      voice: 'ভয়েস', video: 'ভিডিও', call: 'কল',
      ringingOut: 'রিং হচ্ছে… উত্তরের অপেক্ষায়',
      calling: 'কল করা হচ্ছে…', cancel: 'বাতিল',
      speakerOn: 'স্পিকার', speakerOff: 'স্পিকার',
      minimize: 'ছোট করুন', restore: 'কলে ফিরুন',
      minimizeHint: 'ছোট করুন — কল চলাকালীন ঘুরে দেখুন',
      minimizedLabel: 'ছোট করা হয়েছে', expand: 'বড় করুন',
      you: 'আপনি', mutedLabel: 'মিউট করা', duration: 'সময়কাল',
      reconnecting: 'আবার সংযোগ হচ্ছে…', endShort: 'শেষ করুন',
      reconnectingFor: 'আবার সংযোগ হচ্ছে… {time}',
      reconnectingHint: 'আপনি শেষ না করা পর্যন্ত কলটি খোলা থাকবে।',
      honestNote: 'ফোন ব্রাউজার বন্ধ করে দিলে শব্দ থেমে যাবে — এই পেজ আবার খুললেই একই কল নিজে থেকে আবার শুরু হবে।',
      returnToCall: 'কলে ফিরুন', floatingWindow: 'ভাসমান উইন্ডো',
      pip: 'ছোট প্লেয়ার',
      speakerHint: 'পরামর্শ: স্পিকার বন্ধ করলে শব্দ কম হবে, কানের কাছে ধরার মতো — অথবা হেডফোন ব্যবহার করুন।',
      incoming: '{name} থেকে {kind} কল আসছে',
      connecting: 'সংযোগ হচ্ছে…', connected: 'কল সংযুক্ত হয়েছে',
      weak: 'সংযোগ দুর্বল — আবার সংযোগের চেষ্টা চলছে…',
      failed: 'সংযোগ ব্যর্থ হয়েছে। ইন্টারনেট পরীক্ষা করে আবার চেষ্টা করুন।',
      retry: 'আবার চেষ্টা', accept: 'গ্রহণ', reject: 'বাতিল',
      end: 'শেষ', mute: 'মিউট', unmute: 'আনমিউট',
      camOff: 'ভিডিও', camOn: 'ভিডিও', share: 'শেয়ার',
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
      encrypted: 'এনক্রিপ্টেড সংযোগ (DTLS-SRTP)',
      switchVideo: 'ভিডিও', switchVoice: 'ভয়েস',
      flipCamera: 'ক্যামেরা ঘোরান', noSecondCamera: 'এই ডিভাইসে দ্বিতীয় ক্যামেরা পাওয়া যায়নি।',
      effects: 'ইফেক্ট', react: 'রিঅ্যাকশন', raiseHand: 'হাত তুলুন',
      lowerHand: 'হাত নামান', inCallChat: 'চ্যাট', send: 'পাঠান',
      hold: 'হোল্ড', resume: 'আবার শুরু', participants: 'অংশগ্রহণকারী',
      addParticipant: 'ব্যক্তি যোগ করুন', more: 'আরো',
      muteBeforeAccept: 'মিউট', camOffBeforeAccept: 'ক্যামেরা',
      preview: 'প্রিভিউ', hidePreview: 'প্রিভিউ লুকান',
      callBack: 'আবার কল', voiceMessage: 'ভয়েস মেসেজ',
      message: 'মেসেজ', callHistory: 'কলের ইতিহাস',
      noCallHistory: 'এখনো কোনো কল নেই।', missedShort: 'মিসড',
      quality_excellent: 'চমৎকার সংযোগ',
      quality_good: 'ভালো সংযোগ', quality_poor: 'দুর্বল সংযোগ',
      poorConnection: 'সংযোগ দুর্বল — শুধু অডিওতে যাবেন?',
      audioOnly: 'শুধু অডিও', keepVideo: 'ভিডিও রাখুন',
      youOnHold: 'কল হোল্ডে আছে', peerOnHold: 'অপর পক্ষ কল হোল্ডে রেখেছেন',
      peerRaisedHand: 'হাত তুলেছেন', sharingScreen: 'স্ক্রিন শেয়ার করছেন',
      videoRequestFrom: 'অপর পক্ষ ভিডিও কলে যেতে চান',
      videoRequestSent: 'ভিডিওর অনুরোধ পাঠানো হয়েছে…',
      videoDeclined: 'ভিডিওর অনুরোধ বাতিল — ভয়েস কলেই থাকছে',
      decline: 'বাতিল করুন',
      callWaiting: 'কল ওয়েটিং: {name} কল করছেন',
      holdAndAnswer: 'হোল্ড করে উত্তর দিন', endAndAnswer: 'শেষ করে উত্তর দিন',
      waitingMessageText: 'আমি অন্য কলে আছি — শীঘ্রই আবার কল করব।',
      speakerOutput: 'স্পিকার / আউটপুট', defaultOutput: 'ডিফল্ট আউটপুট',
      outputUnsupported: 'এই ব্রাউজারে আউটপুট বেছে নেওয়া যায় না',
      bluetoothHint: 'ব্লুটুথ হেডসেট: আগে ডিভাইসের ব্লুটুথ সেটিংসে কানেক্ট করুন, তারপর উপরে বেছে নিন (ব্রাউজার অনুমতি দিলে)। ব্রাউজার ফোনের ইয়ারপিস/স্পিকার রুট সরাসরি বদলাতে পারে না।',
      volume: 'শব্দের মাত্রা', videoQuality: 'ভিডিওর মান',
      qualityAuto: 'অটো', qualityDataSaver: 'ডেটা সেভার',
      ringtone: 'রিংটোন', ringtone_premium: 'প্রিমিয়াম (সুপারিশকৃত)',
      ringtone_aurora: 'অরোরা', ringtone_classic: 'ক্লাসিক',
      ringtone_soft: 'নরম', ringtone_chime: 'ঘণ্টা',
      ringtone_none: 'নীরব', ringtone_preview: '▶ প্রিভিউ শুনুন',
      ringtone_stop: '■ বন্ধ করুন',
      audioProcessing: 'অডিও প্রসেসিং',
      noiseSuppression: 'শব্দ দমন (নয়েজ সাপ্রেশন)',
      echoCancellation: 'প্রতিধ্বনি বাতিল (ইকো ক্যানসেলেশন)',
      autoGain: 'স্বয়ংক্রিয় শব্দের মাত্রা (অটো গেইন)',
      effectsNote: 'ব্যাকগ্রাউন্ড ব্লার/বদলি ক্যানভাসের আনুমানিক পদ্ধতি (মাঝখানটা স্পষ্ট থাকে) — আসল ব্যক্তি-কাটআউটের জন্য ML লাগে, যা এই সাইট লোড করে না।',
      effectsTooSlow: 'ইফেক্ট বন্ধ করা হয়েছে — এই ডিভাইসে চলতে কষ্ট হচ্ছে।',
      effectsUnsupported: 'এই ব্রাউজারে ইফেক্ট চলবে না।',
      effect_none: 'কোনোটিই নয়', effect_blur: 'ব্যাকগ্রাউন্ড ব্লার',
      effect_bg_teal: 'টিল ব্যাকগ্রাউন্ড', effect_bg_sunset: 'সূর্যাস্ত ব্যাকগ্রাউন্ড',
      effect_bg_night: 'রাতের ব্যাকগ্রাউন্ড', effect_warm: 'উষ্ণ ফিল্টার',
      effect_mono: 'মনো ফিল্টার', effect_vivid: 'উজ্জ্বল ফিল্টার',
      effect_low_light: 'কম আলো বাড়ানো', effect_touch_up: 'টাচ-আপ',
      pinSelf: 'আমার ভিডিও পিন করুন', pinPeer: 'তাঁর ভিডিও পিন করুন',
      groupInvite: 'গ্রুপ কলের আমন্ত্রণ', joinGroup: 'গ্রুপ কলে যোগ দিন',
      otherSide: 'অপর পক্ষ',
    },
  };
  var CS = CALL_STRINGS[callCfg.lang] || CALL_STRINGS.en;
  var CALL_REACTIONS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];
  var CALL_RINGTONES = ['premium', 'aurora', 'classic', 'soft', 'chime', 'none'];
  var CALL_EFFECTS = ['none', 'blur', 'bg-teal', 'bg-sunset',
    'bg-night', 'warm', 'mono', 'vivid', 'low-light', 'touch-up'];
  // Original line icons (feat/chat-call-design): the call screen
  // never shows emoji glyphs as controls — reactions stay emoji,
  // every button is a clean SVG like WhatsApp's.
  var CALL_ICON_PATHS = {
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
    video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>',
    mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
    chevron: '<polyline points="6 9 12 15 18 9"/>',
    expand: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
    more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
    flip: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    effects: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
    heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
    hand: '<path d="M18 11V6.5a1.5 1.5 0 0 0-3 0V11m0-5.5v-2a1.5 1.5 0 0 0-3 0V11m0-7.5a1.5 1.5 0 0 0-3 0V12m6-1a1.5 1.5 0 0 1 3 0v3c0 4-2.5 7-6.5 7S6 18.5 4.6 15l-1.7-4.2c-.3-.8.8-1.5 1.5-.9L6 11.5V6a1.5 1.5 0 0 1 3 0"/>',
    chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
    hold: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    add: '<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    history: '<path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><polyline points="12 7 12 12 15 15"/>',
  };
  function callIcon(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"'
      + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
      + ' aria-hidden="true">' + (CALL_ICON_PATHS[name] || '') + '</svg>';
  }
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
    settings: {}, peerMuted: false, peerCamOff: false,
    peerHand: false, peerHold: false, peerSharing: false,
    myHand: false, onHold: false, facing: 'user',
    cameraDeviceId: null, flipBusy: false,
    effect: 'none', qualityLevel: '', peerQuality: '',
    reactOpen: false, chatOpen: false, moreOpen: false,
    peopleOpen: false, historyOpen: false, unreadChat: 0,
    preMute: false, preCamOff: false, previewStream: null,
    waitingCalls: [], waitingShownId: 0, videoRequested: false,
    poorDismissed: false, incomingSilent: false, endedInfo: null,
    history: [], outputId: '', volume: 1, audioPrefs: {},
    statsTimer: null, vibrateTimer: null, pinned: 'peer',
    wakeLock: null, autoPip: false, resumeAttempts: 0,
    callNotifShown: false, callNotifAt: 0,
    // Always-connected (feat/chat-call-always-connected):
    // reconnectingSince drives the Reconnecting + elapsed UI;
    // heartbeat/ICE/resume timers retry indefinitely with
    // backoff until the call connects again or someone ends it.
    reconnectingSince: 0, peerAbsentSince: 0,
    heartbeatTimer: null, iceRestartTimer: null, resumeTimer: null,
    lastIceRestartAt: 0, lastReturnAt: 0,
    keepAliveCtx: null, keepAliveOsc: null, keepAliveGain: null,
    docPipWindow: null, docPipVideo: null, docPipStatus: null,
    docPipMuteBtn: null, tileCorner: 'br',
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
      camOff: callState.camOff, speakerOn: callState.speakerOn,
      answeredAt: callState.connectedAt || 0,
      ringStartedAt: callState.ringStartedAt || 0,
      phase: uiPhase(callState.lastMode),
      minimized: !!callState.minimized,
      tileCorner: callState.tileCorner || 'br',
      hidden: typeof document !== 'undefined'
        && document.visibilityState === 'hidden',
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
      reconnecting: !!callState.reconnectingSince,
      minimized: !!callState.minimized,
      muted: callState.muted, ts: Date.now(),
    });
  }
  function toggleMute() {
    callState.muted = !callState.muted;
    if (callState.stream) callState.stream.getAudioTracks()
      .forEach(function (t) { t.enabled = !callState.muted; });
    setBtn('glc-call-mute', true,
      callState.muted ? CS.unmute : CS.mute, callState.muted);
    if (callState.phase === 'connected') {
      sendEvent('mute-state', { muted: callState.muted });
    }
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
        'popup=yes,width=420,height=720,menubar=no,toolbar=no,location=no,status=no');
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
  function detachPeer(pc) {
    // A closed peer still queues connectionstatechange='closed'
    // (fix/chat-sync-notify): without detaching, that stale event
    // fired AFTER resume built the new peer and endWithMessage
    // stopped the fresh media + cleared the session — the call
    // died exactly when it was renegotiating after navigation /
    // backgrounding. Handlers also re-check identity below.
    if (!pc) return;
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.oniceconnectionstatechange = null;
  }
  function resetPeer() {
    if (callState.pc) {
      detachPeer(callState.pc);
      try { callState.pc.close(); } catch (e) { /* already closed */ }
    }
    if (callState.disconnectTimer) {
      clearTimeout(callState.disconnectTimer);
      callState.disconnectTimer = null;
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
  // Owner reconnect grace from Settings (0 = Never expire).
  function reconnectGraceMs() {
    var minutes = callState.settings
      ? Number(callState.settings.reconnectGraceMinutes) : 0;
    return minutes > 0 ? minutes * 60 * 1000 : 0;
  }
  function reconnectingText() {
    if (!callState.reconnectingSince) return CS.reconnecting;
    return CS.reconnectingFor.replace('{time}',
      fmtClock((Date.now() - callState.reconnectingSince) / 1000));
  }
  // One place that puts the call into its waiting state: the
  // call is NOT ended, not failed — it is reconnecting, with
  // how long it has waited, and End stays available manually.
  function markReconnecting(sinceMs) {
    if (callState.phase === 'idle' || !callState.call) return;
    var already = !!callState.reconnectingSince && callState.weak
      && !callState.failedUi;
    callState.weak = true;
    if (!callState.reconnectingSince) {
      callState.reconnectingSince = sinceMs || Date.now();
    } else if (sinceMs && sinceMs < callState.reconnectingSince) {
      callState.reconnectingSince = sinceMs;
    }
    // Presence polls call this every second while the peer is
    // gone: re-rendering the whole call sheet each time would
    // fight the user's taps. The 500ms UI tick already counts
    // the elapsed time up in place.
    if (!already) showCallBar(reconnectingText(), 'active');
    updateDocPip();
    if (typeof document !== 'undefined'
      && document.visibilityState === 'hidden') {
      showCallNotification();
    }
  }
  function clearReconnecting() {
    callState.reconnectingSince = 0;
    callState.peerAbsentSince = 0;
    if (callState.iceRestartTimer) {
      clearTimeout(callState.iceRestartTimer);
      callState.iceRestartTimer = null;
    }
    if (callState.resumeTimer) {
      clearTimeout(callState.resumeTimer);
      callState.resumeTimer = null;
    }
  }
  // Retry backoff: 2s, 4s, 8s, 16s, then every 30s — forever,
  // until connected or ended by a person. No attempt cap.
  function retryBackoffMs(attempts) {
    return Math.min(30000, 2000 * Math.pow(2, Math.min(attempts || 0, 4)));
  }
  function scheduleResumeRetry() {
    if (callState.resumeTimer) clearTimeout(callState.resumeTimer);
    callState.resumeTimer = setTimeout(function () {
      callState.resumeTimer = null;
      if (callState.resumePending && callState.phase !== 'idle'
        && !(typeof document !== 'undefined'
          && document.visibilityState === 'hidden')) {
        resumeCall();
      }
    }, retryBackoffMs(callState.resumeAttempts));
  }
  function scheduleIceRestart(delayMs) {
    if (callState.iceRestartTimer) clearTimeout(callState.iceRestartTimer);
    callState.iceRestartTimer = setTimeout(function () {
      callState.iceRestartTimer = null;
      if (!callState.call || callState.phase === 'idle') return;
      var pcState = callState.pc
        && (callState.pc.connectionState
          || callState.pc.iceConnectionState);
      if (pcState === 'connected' || pcState === 'completed') return;
      restartIce();
      // Keep trying indefinitely while the peer is not back.
      scheduleIceRestart(retryBackoffMs(callState.restartAttempts));
    }, delayMs || retryBackoffMs(callState.restartAttempts));
  }
  // Every "we are back" signal funnels here: online, focus,
  // pageshow, visibility-visible, notification Return. Ping +
  // poll at once, re-take wake lock / audio, and renegotiate
  // immediately if the peer died while away — however long
  // the absence was. Focus fires often, so a healthy connected
  // call only polls; resume is throttled.
  function handleCallReturn(reason) {
    if (!callState.call || callState.phase === 'idle') {
      pollCallNow();
      return;
    }
    callState.lastPingAt = Date.now();
    signal('ping');
    saveSession();
    startCallHeartbeat();
    startAudioKeepAlive();
    if (typeof document !== 'undefined'
      && document.visibilityState === 'visible') {
      acquireWakeLock();
      closeCallNotification();
      exitAutoPip();
      playEl(callEl('glc-call-remote'));
    }
    var pcState = callState.pc
      && (callState.pc.connectionState
        || callState.pc.iceConnectionState);
    var peerDead = pcState === 'closed' || pcState === 'failed'
      || pcState === 'disconnected';
    if ((callState.resumePending || peerDead)
      && Date.now() - callState.lastReturnAt > 3000) {
      callState.lastReturnAt = Date.now();
      callState.resumePending = true;
      if (reason === 'pageshow' || reason === 'visible'
        || reason === 'online') {
        callState.resumeAttempts = 0;
      }
      markReconnecting();
      resumeCall();
    } else if (callState.weak && pcState !== 'connected'
      && pcState !== 'completed') {
      scheduleIceRestart(1000);
    }
    pollCallNow();
  }
  function resumeCall() {
    // A hidden page cannot take the mic/camera (the browser
    // refuses or the prompt never shows): stay pending and let
    // the visibility-return handler resume for real instead of
    // burning retries into a failed screen in a background tab.
    if (typeof document !== 'undefined'
      && document.visibilityState === 'hidden') {
      callState.resumePending = true;
      showCallNotification(true);
      return;
    }
    var kind = callState.kind;
    callState.resumeAttempts += 1;
    acquireMedia(kind).then(function () {
      // Restore the choices from before the page change.
      if (callState.stream) {
        callState.stream.getAudioTracks().forEach(function (t) {
          t.enabled = !callState.muted && !callState.onHold;
        });
        callState.stream.getVideoTracks().forEach(function (t) {
          t.enabled = !callState.camOff && !callState.onHold;
        });
      }
      return fetchIceServers();
    }).then(function () {
      resetPeer();
      ensurePeer();
      return signal('resume');
    }).then(function (data) {
      if (!data || !data.ok) throw new Error('resume refused');
      callState.resumePending = false;
      callState.resumeAttempts = 0;
      callState.failedUi = false;
      saveSession();
      broadcastState();
      acquireWakeLock();
      startCallHeartbeat();
      if (isStarter()) sendOffer({ iceRestart: true });
      else scheduleIceRestart(8000);
      pollCallNow();
    }).catch(function (err) {
      callState.resumePending = true;
      // Permission/device errors will not fix themselves by
      // looping getUserMedia: show Retry (the call stays open
      // on the server, the other side sees Reconnecting) and
      // let the person's tap retry. Everything else — network
      // down, server unreachable, resume refused transiently —
      // retries indefinitely with backoff.
      var mediaBlocked = err && ['NotAllowedError', 'SecurityError',
        'NotFoundError', 'OverconstrainedError', 'NotReadableError',
        'AbortError', 'UnsupportedError'].indexOf(err.name) >= 0;
      if (mediaBlocked) {
        callState.failedUi = true;
        showCallBar(err.name === 'UnsupportedError'
          ? CS.unsupported : mediaErrorText(err), 'failed');
        return;
      }
      markReconnecting();
      scheduleResumeRetry();
    });
  }
  // ---- Staying alive outside the page (honest limits) ----
  // A browser cannot run a call like a native app once it is
  // killed, but while it lives: Wake Lock keeps the screen on,
  // video floats into a separate Picture-in-Picture window
  // when the page hides (audio keeps flowing there), audio
  // calls keep a pill + persistent Return/End notification,
  // and a heartbeat + silent-audio keepalive hold the session.
  // If the OS kills the browser anyway, sound pauses — and
  // returning (minutes or hours later) auto-resumes the same
  // call, because the server grace is Never expire by default.
  function acquireWakeLock() {
    try {
      if (callState.wakeLock || typeof navigator === 'undefined'
        || !navigator.wakeLock || !navigator.wakeLock.request) return;
      navigator.wakeLock.request('screen').then(function (lock) {
        callState.wakeLock = lock;
        if (lock && lock.addEventListener) {
          lock.addEventListener('release', function () {
            if (callState.wakeLock === lock) callState.wakeLock = null;
          });
        }
      }).catch(function () { /* denied: call still works */ });
    } catch (e) { /* unsupported */ }
  }
  function releaseWakeLock() {
    try {
      if (callState.wakeLock && callState.wakeLock.release) {
        callState.wakeLock.release().catch(function () {});
      }
    } catch (e) { /* ignore */ }
    callState.wakeLock = null;
  }
  // Background audio keepalive, where the browser allows it:
  // a near-silent oscillator keeps the audio session alive so
  // the OS is less likely to suspend the page, and the Media
  // Session API registers the call with the system (lock-screen
  // / notification controls where supported, plus the
  // enterpictureinpicture action Chrome uses to auto-float the
  // video on tab/app switch). Honest limit, stated in the UI:
  // if the phone OS kills the browser, sound pauses until the
  // person returns — then the same call auto-resumes.
  function startAudioKeepAlive() {
    try {
      if (typeof navigator !== 'undefined' && navigator.mediaSession) {
        if (typeof MediaMetadata !== 'undefined') {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: peerName(),
            artist: kindLabel(callState.kind) + ' ' + CS.call,
            album: CS.reconnectingHint,
          });
        }
        navigator.mediaSession.playbackState = 'playing';
        var ms = navigator.mediaSession;
        if (ms.setActionHandler) {
          try {
            ms.setActionHandler('hangup', function () { endCall('end'); });
          } catch (e) { /* action unsupported */ }
          try {
            // Chrome auto-PiP: the browser itself invokes this
            // when the user switches tab/app during the call.
            ms.setActionHandler('enterpictureinpicture', function () {
              openFloatingWindow();
            });
          } catch (e) { /* action unsupported */ }
        }
      }
    } catch (e) { /* media session is best-effort */ }
    try {
      if (callState.keepAliveOsc) {
        if (callState.keepAliveCtx && callState.keepAliveCtx.resume) {
          callState.keepAliveCtx.resume().catch(function () {});
        }
        return;
      }
      var AC = typeof window !== 'undefined'
        && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      var ctx = new AC();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 30;
      gain.gain.value = 0.0001; // inaudible; keeps session alive
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      callState.keepAliveCtx = ctx;
      callState.keepAliveOsc = osc;
      callState.keepAliveGain = gain;
      if (ctx.resume) ctx.resume().catch(function () {});
    } catch (e) { /* keepalive is best-effort */ }
  }
  function stopAudioKeepAlive() {
    try {
      if (callState.keepAliveOsc) callState.keepAliveOsc.stop();
    } catch (e) { /* already stopped */ }
    try {
      if (callState.keepAliveCtx && callState.keepAliveCtx.close) {
        callState.keepAliveCtx.close().catch(function () {});
      }
    } catch (e) { /* ignore */ }
    callState.keepAliveOsc = null;
    callState.keepAliveGain = null;
    callState.keepAliveCtx = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.mediaSession) {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.metadata = null;
      }
    } catch (e) { /* ignore */ }
  }
  // Keepalive heartbeat: while a call lives, ping the server,
  // refresh the cross-tab session + pill, re-take the wake lock
  // (it is released whenever the page hides), refresh the tray
  // notification and keep the audio session warm. Hidden-tab
  // timers are throttled by the browser — that is fine, the
  // server grace is Never expire by default, so a throttled or
  // frozen page never loses the call.
  function startCallHeartbeat() {
    if (callState.heartbeatTimer) return;
    callState.heartbeatTimer = setInterval(function () {
      if (!callState.call || callState.phase === 'idle') {
        stopCallHeartbeat();
        return;
      }
      callState.lastPingAt = Date.now();
      signal('ping');
      saveSession();
      broadcastState();
      startAudioKeepAlive();
      if (typeof document !== 'undefined'
        && document.visibilityState === 'visible') {
        acquireWakeLock();
      } else {
        showCallNotification();
      }
      updateDocPip();
    }, 10000);
  }
  function stopCallHeartbeat() {
    if (callState.heartbeatTimer) {
      clearInterval(callState.heartbeatTimer);
      callState.heartbeatTimer = null;
    }
  }
  function primeCallPresence() {
    // Asked from the Call/Accept tap (a real gesture), so the
    // ongoing-call notification can appear later without a
    // surprise permission prompt mid-call.
    try {
      if (typeof Notification !== 'undefined'
        && Notification.permission === 'default'
        && Notification.requestPermission) {
        Notification.requestPermission().catch(function () {});
      }
    } catch (e) { /* notifications are best-effort */ }
    acquireWakeLock();
    startAudioKeepAlive();
    startCallHeartbeat();
  }
  // Persistent ongoing-call notification (audio calls and any
  // call without a floating window): stays in the tray with
  // Return/End, refreshed with the reconnecting elapsed time.
  // requireInteraction keeps it from auto-dismissing where the
  // browser supports it; the same tag replaces, never stacks.
  function showCallNotification(force) {
    try {
      if (callState.phase === 'idle' || !callState.call
        || typeof navigator === 'undefined'
        || !navigator.serviceWorker || !navigator.serviceWorker.ready
        || typeof Notification === 'undefined'
        || Notification.permission !== 'granted') return;
      if (!force && Date.now() - callState.callNotifAt < 45000) return;
      callState.callNotifAt = Date.now();
      callState.callNotifShown = true;
      var status = callState.reconnectingSince
        ? reconnectingText()
        : CS.connected + ' · ' + fmtClock(callElapsedSecs());
      navigator.serviceWorker.ready.then(function (reg) {
        if (!reg || !reg.showNotification) return;
        return reg.showNotification(peerName() + ' · ' + CS.call, {
          body: status,
          tag: 'glc-ongoing-call', renotify: false, silent: true,
          requireInteraction: true,
          icon: callCfg.notifIcon || '/icons/icon-192.png',
          data: { url: location.pathname + location.search,
            glcCall: true },
          actions: [
            { action: 'return', title: CS.returnToCall },
            { action: 'end', title: CS.end },
          ],
        });
      }).catch(function () { callState.callNotifShown = false; });
    } catch (e) { /* best effort */ }
  }
  function closeCallNotification() {
    callState.callNotifShown = false;
    callState.callNotifAt = 0;
    try {
      if (typeof navigator === 'undefined'
        || !navigator.serviceWorker || !navigator.serviceWorker.ready) return;
      navigator.serviceWorker.ready.then(function (reg) {
        if (!reg || !reg.getNotifications) return null;
        return reg.getNotifications({ tag: 'glc-ongoing-call' });
      }).then(function (list) {
        (list || []).forEach(function (n) { n.close(); });
      }).catch(function () {});
    } catch (e) { /* ignore */ }
  }
  // Floating video window, WhatsApp-style: Document
  // Picture-in-Picture where supported (a real separate always-
  // on-top window with the video + Return/Mute/End controls,
  // tap the video to return), falling back to the classic
  // video Picture-in-Picture. Audio calls get the floating
  // pill + persistent notification instead.
  function updateDocPip() {
    var win = callState.docPipWindow;
    if (!win) return;
    try {
      if (callState.docPipStatus) {
        callState.docPipStatus.textContent = callState.reconnectingSince
          ? reconnectingText()
          : peerName() + ' · ' + fmtClock(callElapsedSecs());
      }
      if (callState.docPipMuteBtn) {
        callState.docPipMuteBtn.textContent = callState.muted
          ? CS.unmute : CS.mute;
      }
      var video = callState.docPipVideo;
      if (video) {
        video.muted = !callState.speakerOn;
        video.volume = callState.volume == null ? 1 : callState.volume;
        if (callState.remoteStream
          && video.srcObject !== callState.remoteStream) {
          video.srcObject = callState.remoteStream;
          var vp = video.play(); if (vp && vp.catch) vp.catch(function () {});
        }
      }
    } catch (e) { /* pip window already gone */ }
  }
  function closeDocPip() {
    var win = callState.docPipWindow;
    callState.docPipWindow = null;
    callState.docPipVideo = null;
    callState.docPipStatus = null;
    callState.docPipMuteBtn = null;
    var remote = callEl('glc-call-remote');
    if (remote) remote.muted = !callState.speakerOn;
    if (win) { try { win.close(); } catch (e) { /* already closed */ } }
    if (callState.minimized) updatePill();
  }
  function openDocumentPip() {
    if (callState.docPipWindow) { updateDocPip(); return Promise.resolve(true); }
    if (typeof window === 'undefined'
      || !window.documentPictureInPicture
      || !window.documentPictureInPicture.requestWindow) {
      return Promise.resolve(false);
    }
    return window.documentPictureInPicture.requestWindow({
      width: 320, height: 260,
    }).then(function (pipWindow) {
      callState.docPipWindow = pipWindow;
      callState.autoPip = true;
      var doc = pipWindow.document;
      doc.title = peerName() + ' · ' + CS.call;
      var style = doc.createElement('style');
      style.textContent = 'body{margin:0;font-family:sans-serif;'
        + 'background:#0b141a;color:#e9edef;display:flex;'
        + 'flex-direction:column;height:100vh}'
        + 'video{flex:1;width:100%;object-fit:cover;background:#000;'
        + 'min-height:0;cursor:pointer}'
        + '.bar{display:flex;gap:8px;align-items:center;'
        + 'padding:10px 12px}'
        + '.status{flex:1;font-size:13px;font-weight:600;'
        + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        + 'button{border:none;border-radius:999px;padding:9px 14px;'
        + 'font:inherit;font-size:13px;font-weight:700;cursor:pointer;'
        + 'background:rgba(255,255,255,.14);color:#e9edef}'
        + 'button.end{background:#f02849;color:#fff}';
      doc.head.appendChild(style);
      var video = doc.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.title = CS.returnToCall;
      if (callState.remoteStream) video.srcObject = callState.remoteStream;
      // Tap the floating video = return to the call.
      video.addEventListener('click', function () {
        try { window.focus(); } catch (e) { /* ignore */ }
        closeDocPip();
        setMinimized(false);
      });
      doc.body.appendChild(video);
      callState.docPipVideo = video;
      var bar = doc.createElement('div');
      bar.className = 'bar';
      var status = doc.createElement('span');
      status.className = 'status';
      bar.appendChild(status);
      callState.docPipStatus = status;
      var muteBtn = doc.createElement('button');
      muteBtn.type = 'button';
      muteBtn.addEventListener('click', function () {
        toggleMute();
        updateDocPip();
      });
      bar.appendChild(muteBtn);
      callState.docPipMuteBtn = muteBtn;
      var returnBtn = doc.createElement('button');
      returnBtn.type = 'button';
      returnBtn.textContent = CS.returnToCall;
      returnBtn.addEventListener('click', function () {
        try { window.focus(); } catch (e) { /* ignore */ }
        closeDocPip();
        setMinimized(false);
      });
      bar.appendChild(returnBtn);
      var endBtn = doc.createElement('button');
      endBtn.type = 'button';
      endBtn.className = 'end';
      endBtn.textContent = CS.end;
      endBtn.addEventListener('click', function () {
        endCall('end');
        closeDocPip();
      });
      bar.appendChild(endBtn);
      doc.body.appendChild(bar);
      // Audio plays from the floating window, not twice.
      var remote = callEl('glc-call-remote');
      if (remote) remote.muted = true;
      var vp = video.play(); if (vp && vp.catch) vp.catch(function () {});
      pipWindow.addEventListener('pagehide', function () {
        if (callState.docPipWindow === pipWindow) {
          callState.docPipWindow = null;
          callState.docPipVideo = null;
          callState.docPipStatus = null;
          callState.docPipMuteBtn = null;
          var r = callEl('glc-call-remote');
          if (r) r.muted = !callState.speakerOn;
          // Floating window closed by hand while away: the
          // persistent notification is the way back.
          if (callState.phase !== 'idle'
            && typeof document !== 'undefined'
            && document.visibilityState === 'hidden') {
            showCallNotification(true);
          }
          // Minimized into the floating window and it was
          // closed by hand: the in-page tile/pill takes over,
          // the call itself never ends.
          updatePill();
        }
      });
      updateDocPip();
      return true;
    }).catch(function () { return false; });
  }
  function openVideoPip() {
    try {
      var remote = callEl('glc-call-remote');
      if (!remote || !remote.requestPictureInPicture) {
        return Promise.resolve(false);
      }
      try { remote.autoPictureInPicture = true; } catch (e) { /* unsupported */ }
      if (typeof document !== 'undefined'
        && document.pictureInPictureElement) {
        return Promise.resolve(true);
      }
      var p = remote.requestPictureInPicture();
      if (p && p.then) {
        return p.then(function () {
          callState.autoPip = true;
          return true;
        }).catch(function () { return false; });
      }
      return Promise.resolve(true);
    } catch (e) { return Promise.resolve(false); }
  }
  function openFloatingWindow() {
    if (callState.kind !== 'video' || callState.phase === 'idle'
      || !callState.call) {
      showCallNotification(true);
      return Promise.resolve(false);
    }
    return openDocumentPip().then(function (opened) {
      if (opened) return true;
      return openVideoPip();
    }).then(function (opened) {
      if (!opened) showCallNotification(true);
      return opened;
    });
  }
  function autoPipOnHide() {
    // Leaving the page / switching apps: float the video
    // (document PiP with controls, else video PiP), and keep
    // the persistent notification as the way back either way.
    openFloatingWindow();
    showCallNotification(true);
  }
  function exitAutoPip() {
    closeDocPip();
    try {
      if (callState.autoPip && typeof document !== 'undefined'
        && document.pictureInPictureElement
        && document.exitPictureInPicture) {
        document.exitPictureInPicture().catch(function () {});
      }
    } catch (e) { /* ignore */ }
    callState.autoPip = false;
  }
  function releaseCallPresence() {
    releaseWakeLock();
    closeCallNotification();
    exitAutoPip();
    stopAudioKeepAlive();
    stopCallHeartbeat();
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
  // fix/chat-show-flip-minimize: visibility is FORCED inline,
  // never left to the hidden attribute alone — a stale cached
  // stylesheet / media query on the owner's phone hid Flip +
  // Minimize completely (screenshot: only speaker/video/mute/
  // end). Inline display/visibility/opacity beat any cached
  // CSS rule that is not !important; the one deliberate
  // !important left is bottom-Minimize on mobile (top pill
  // instead), and the JS below agrees with it.
  function isCallMobileWidth() {
    try {
      if (typeof window !== 'undefined' && window.matchMedia) {
        return window.matchMedia('(max-width: 640px)').matches;
      }
    } catch (e) { /* fall through to innerWidth */ }
    return typeof window !== 'undefined' && !!window.innerWidth
      && window.innerWidth <= 640;
  }
  function forceCallBtnVisible(btn, visible, display) {
    if (!btn) return;
    btn.hidden = !visible;
    if (btn.style) {
      if (visible) {
        btn.style.display = display || 'inline-flex';
        btn.style.visibility = 'visible';
        btn.style.opacity = '1';
      } else {
        btn.style.display = 'none';
      }
    }
  }
  function setBtn(id, visible, label, pressed) {
    var btn = callEl(id);
    if (!btn) return;
    forceCallBtnVisible(btn, !!visible);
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
    if (callState.reconnectingSince && !callState.failedUi) {
      var statusEl = callEl('glc-call-status');
      if (statusEl) statusEl.textContent = reconnectingText();
      callState.lastStatusText = reconnectingText();
    }
    updateDocPip();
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
  // ---- Minimize while browsing (feat/chat-call-minimize) ----
  // Minimize never ends or pauses media: the full sheet hides
  // and the call floats — a draggable video tile (remote video,
  // name + timer, Restore / Mute / End) for video, the pill for
  // audio — so the shop/console underneath stays fully usable
  // (scroll, click, checkout). Document PiP (a real always-on-
  // top window) is used where the browser supports it; the
  // in-page tile is the fallback everywhere else. The
  // minimized choice is saved in the call session, so browsing
  // to another page restores the same tile/pill, not the sheet.
  function snapTileCorner(cx, cy, vw, vh) {
    // Nearest corner for a tile centre (cx, cy) in a vw x vh
    // viewport: 'tl' | 'tr' | 'bl' | 'br'.
    return (cy < vh / 2 ? 't' : 'b') + (cx < vw / 2 ? 'l' : 'r');
  }
  function tileCornerPos(corner, tileW, tileH, vw, vh) {
    var m = 12;
    var top = corner.charAt(0) === 't';
    var left = corner.charAt(1) === 'l';
    return {
      x: left ? m : Math.max(m, vw - tileW - m),
      y: top ? m + 56 : Math.max(m, vh - tileH - 96),
    };
  }
  function placeTile(corner) {
    var tile = callEl('glc-call-tile');
    if (!tile || !tile.style) return;
    callState.tileCorner = corner || callState.tileCorner || 'br';
    var vw = typeof window !== 'undefined' && window.innerWidth
      ? window.innerWidth : 360;
    var vh = typeof window !== 'undefined' && window.innerHeight
      ? window.innerHeight : 640;
    var pos = tileCornerPos(callState.tileCorner,
      tile.offsetWidth || 168, tile.offsetHeight || 210, vw, vh);
    tile.style.left = pos.x + 'px';
    tile.style.top = pos.y + 'px';
    tile.setAttribute('data-corner', callState.tileCorner);
  }
  function ensureCallTile() {
    var tile = callEl('glc-call-tile');
    if (tile) return tile;
    if (!document.body || !document.body.appendChild
      || !document.createElement) return null;
    tile = document.createElement('div');
    tile.id = 'glc-call-tile';
    tile.className = 'glc-call-tile';
    tile.hidden = true;
    tile.style.display = 'none';
    tile.setAttribute('role', 'group');
    tile.setAttribute('aria-label', CS.minimizedLabel);
    var video = document.createElement('video');
    video.id = 'glc-call-tile-video';
    video.className = 'glc-call-tile-video';
    video.autoplay = true;
    video.playsInline = true;
    // Sound keeps coming from the call sheet's remote element;
    // the tile is picture-only so audio never doubles.
    video.muted = true;
    video.title = CS.restore;
    tile.appendChild(video);
    var meta = document.createElement('div');
    meta.className = 'glc-call-tile-meta';
    var dot = document.createElement('span');
    dot.className = 'glc-call-pill-dot';
    dot.setAttribute('aria-hidden', 'true');
    meta.appendChild(dot);
    var text = document.createElement('span');
    text.id = 'glc-call-tile-text';
    meta.appendChild(text);
    tile.appendChild(meta);
    var row = document.createElement('div');
    row.className = 'glc-call-tile-row';
    [['glc-call-tile-restore', 'expand', CS.restore],
      ['glc-call-tile-mute', 'mic', CS.mute],
      ['glc-call-tile-end', 'phone', CS.endShort]].forEach(function (spec) {
      var b = document.createElement('button');
      b.type = 'button';
      b.id = spec[0];
      b.className = 'glc-call-tile-btn'
        + (spec[0] === 'glc-call-tile-end' ? ' glc-call-tile-end' : '');
      b.innerHTML = callIcon(spec[1])
        + '<span class="glc-call-btn-label"></span>';
      b.children[1].textContent = spec[2];
      b.setAttribute('aria-label', spec[2]);
      b.title = spec[2];
      row.appendChild(b);
    });
    tile.appendChild(row);
    document.body.appendChild(tile);
    callEl('glc-call-tile-restore').addEventListener('click',
      function () { setMinimized(false); });
    callEl('glc-call-tile-mute').addEventListener('click',
      function () { toggleMute(); });
    callEl('glc-call-tile-end').addEventListener('click',
      function () { endCall('end'); });
    makeTileDraggable(tile);
    placeTile(callState.tileCorner);
    return tile;
  }
  // Drag anywhere on the tile (buttons excluded); a plain tap
  // on the video restores the full call. On release the tile
  // snaps to the nearest corner and remembers it.
  function makeTileDraggable(tile) {
    if (!tile.addEventListener) return;
    var drag = null;
    tile.addEventListener('pointerdown', function (ev) {
      if (ev.target && ev.target.closest
        && ev.target.closest('button')) return;
      drag = { x: ev.clientX, y: ev.clientY,
        left: tile.offsetLeft || 0, top: tile.offsetTop || 0,
        moved: false };
      if (tile.setPointerCapture) {
        try { tile.setPointerCapture(ev.pointerId); } catch (e) {}
      }
    });
    tile.addEventListener('pointermove', function (ev) {
      if (!drag) return;
      var dx = ev.clientX - drag.x;
      var dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
      if (!drag.moved) return;
      var vw = window.innerWidth || 360;
      var vh = window.innerHeight || 640;
      tile.style.left = Math.max(0, Math.min(vw - 60,
        drag.left + dx)) + 'px';
      tile.style.top = Math.max(0, Math.min(vh - 60,
        drag.top + dy)) + 'px';
    });
    ['pointerup', 'pointercancel'].forEach(function (name) {
      tile.addEventListener(name, function (ev) {
        if (!drag) return;
        var wasDrag = drag.moved;
        drag = null;
        if (wasDrag) {
          var corner = snapTileCorner(
            (tile.offsetLeft || 0) + (tile.offsetWidth || 168) / 2,
            (tile.offsetTop || 0) + (tile.offsetHeight || 210) / 2,
            window.innerWidth || 360, window.innerHeight || 640);
          placeTile(corner);
          saveSession();
          broadcastState();
        } else if (ev.target
          && ev.target.id === 'glc-call-tile-video') {
          setMinimized(false);
        }
      });
    });
  }
  function updateTile(show, label, muted) {
    var tile = show ? ensureCallTile() : callEl('glc-call-tile');
    if (!tile) return;
    tile.hidden = !show;
    if (tile.style) tile.style.display = show ? 'flex' : 'none';
    if (!show) return;
    var text = callEl('glc-call-tile-text');
    if (text) text.textContent = label;
    var video = callEl('glc-call-tile-video');
    if (video && callState.remoteStream
      && video.srcObject !== callState.remoteStream) {
      video.srcObject = callState.remoteStream;
      if (video.play) var vp = video.play(); if (vp && vp.catch) vp.catch(function () {});
    }
    setBtn('glc-call-tile-mute', true,
      muted ? CS.unmute : CS.mute, muted);
    setBtn('glc-call-tile-restore', true, CS.restore);
    setBtn('glc-call-tile-end', true, CS.endShort);
    if (!tile.style.left) placeTile(callState.tileCorner);
  }
  function updatePill() {
    var pill = callEl('glc-call-pill');
    var local = callState.minimized && callState.phase !== 'idle';
    var remote = !local && callState.phase === 'idle'
      && (remoteHostFresh() || hostElsewhere());
    // Video minimized floats as the tile (or the Document PiP
    // window when open); audio and remote-host pages get the
    // pill. Never both at once.
    var tileShow = !!(local && callState.kind === 'video'
      && callState.phase !== 'ringing-out'
      && !callState.docPipWindow);
    var show = (local && !tileShow && !callState.docPipWindow)
      || remote;
    if (pill) {
      pill.hidden = !show;
      if (pill.style) pill.style.display = show ? 'flex' : 'none';
    }
    if (!show && !tileShow) { updateTile(false); return; }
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
    var label = name + ' · ' + fmtClock(elapsed)
      + ((local && callState.reconnectingSince)
        || (!local && callState.remoteHost
          && callState.remoteHost.reconnecting)
        ? ' · ' + CS.reconnecting : '');
    updateTile(tileShow, label, muted);
    if (!show) return;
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
    if (minimized && callState.phase === 'ringing-in') return;
    callState.minimized = !!minimized;
    callState.moreOpen = false;
    if (!minimized) closeDocPip();
    // Re-render the last state: minimized hides the sheet and
    // floats the tile/pill; restoring brings the sheet back.
    // Media tracks are untouched either way.
    showCallBar(callState.lastStatusText || CS.connected,
      callState.lastMode || 'active');
    saveSession();
    broadcastState();
    if (!isPopupPage()) {
      if (minimized && callCfg.onMinimize) callCfg.onMinimize();
      if (!minimized && callCfg.onRestore) callCfg.onRestore();
    }
    if (minimized && callState.kind === 'video'
      && callState.phase !== 'ringing-out') {
      // Prefer the real floating window where supported; the
      // in-page tile (already shown) stays if it is not.
      openDocumentPip().then(function (opened) {
        if (opened && callState.minimized) updatePill();
      });
    }
    var focusEl = callEl(minimized
      ? (callState.kind === 'video'
        ? 'glc-call-tile-restore' : 'glc-call-pill-main')
      : 'glc-call-minimize')
      || callEl('glc-call-pill-main');
    if (focusEl && focusEl.focus) focusEl.focus();
  }
  function currentStatusText() {
    if (callState.failedUi) return CS.failed;
    if (callState.reconnectingSince) return reconnectingText();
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
      bar.setAttribute('data-kind', callState.kind || 'voice');
      bar.setAttribute('aria-label', text);
    }
    if (ui === 'incoming' || ui === 'outgoing' || ui === 'ended') {
      // The sheet is CLOSED by default and never greets anyone:
      // incoming/outgoing/ended show only their own controls.
      callState.moreOpen = false;
      callState.reactOpen = false;
      callState.chatOpen = false;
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
    var mediaControls = (inCall || outgoing)
      && callState.phase !== 'ringing-in';
    setBtn('glc-call-mute', mediaControls,
      callState.muted ? CS.unmute : CS.mute, callState.muted);
    setBtn('glc-call-cam', mediaControls && callState.kind === 'video',
      callState.camOff ? CS.camOn : CS.camOff, callState.camOff);
    setBtn('glc-call-share', inCall && callState.screenShareEnabled,
      callState.sharing ? CS.stopShare : CS.share, callState.sharing);
    setBtn('glc-call-speaker', inCall || outgoing,
      callState.speakerOn ? CS.speakerOff : CS.speakerOn,
      callState.speakerOn);
    setBtn('glc-call-retry', ui === 'failed', CS.retry);
    var pipSupported = (typeof window !== 'undefined'
        && window.documentPictureInPicture
        && window.documentPictureInPicture.requestWindow)
      || (typeof document !== 'undefined'
        && document.pictureInPictureEnabled
        && callEl('glc-call-remote')
        && callEl('glc-call-remote').requestPictureInPicture);
    setBtn('glc-call-pip',
      mediaControls && callState.kind === 'video' && !!pipSupported,
      CS.pip);
    var hint = callEl('glc-call-hint');
    if (hint) {
      if (callState.reconnectingSince
        && (callState.phase === 'connected'
          || callState.phase === 'connecting')) {
        hint.textContent = CS.reconnectingHint + ' ' + CS.honestNote;
        hint.hidden = false;
      } else {
        hint.textContent = '';
        hint.hidden = true;
      }
    }
    if (callState.phase !== 'idle' && callState.call) {
      startCallHeartbeat();
    }
    setBtn('glc-call-minimize', live && !incoming, CS.minimize);
    setBtn('glc-call-minimize-top', live && !incoming, CS.minimize);
    // Mobile bottom row is exactly speaker/video/flip/mute/end:
    // Minimize lives in the labelled top-left pill there, so the
    // bottom Minimize is forced OFF on <=640px (inline + the
    // !important media rule agree; inline must never force it
    // back). Desktop keeps the bottom Minimize. The top pill is
    // forced visible on every size while the call is live.
    forceCallBtnVisible(callEl('glc-call-minimize'),
      live && !incoming && !isCallMobileWidth());
    forceCallBtnVisible(callEl('glc-call-minimize-top'),
      live && !incoming);
    ['glc-call-minimize', 'glc-call-minimize-top'].forEach(function (id) {
      var mb = callEl(id);
      if (mb) mb.title = CS.minimizeHint;
    });
    renderExtraCallUi(ui);
    // renderExtraCallUi repairs/recreates missing buttons; a
    // recreated Minimize/top-pill starts hidden, so force the
    // minimize visibility again now that they exist.
    forceCallBtnVisible(callEl('glc-call-minimize'),
      live && !incoming && !isCallMobileWidth());
    forceCallBtnVisible(callEl('glc-call-minimize-top'),
      live && !incoming);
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
    if (callState.pc) {
      detachPeer(callState.pc);
      try { callState.pc.close(); } catch (e) { /* already closed */ }
    }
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
    releaseCallPresence();
    resetExtraCallState();
    callState.minimized = false; callState.weak = false;
    clearReconnecting();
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
    if (wasActive) {
      callState.endedInfo = {
        kind: callState.kind,
        missed: text === CS.missed || text === CS.rejected,
        secs: secs,
      };
    }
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
      audio: audioConstraints(),
      video: kind === 'video' ? videoConstraints() : false,
    }).then(function (stream) {
      callState.stream = stream;
      callState.kind = stream.getVideoTracks().length ? 'video' : 'voice';
      return stream;
    }).catch(function (err) {
      if (kind === 'video' && err.name === 'OverconstrainedError') {
        // A remembered desktop camera may be unplugged: forget it.
        callState.cameraDeviceId = '';
        savePref('cameraDeviceId', '');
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
        syncFacingFromTrack(callState.stream.getVideoTracks()[0]);
        local.srcObject = callState.stream;
        local.muted = true;
        local.hidden = false;
        applyLocalMirror();
        var barLocal = callEl('glc-call-bar');
        if (barLocal && barLocal.classList) {
          barLocal.classList.add('has-local-video');
        }
        renderCallHead();
        playEl(local);
      }
    }
    pc.onicecandidate = function (ev) {
      if (callState.pc !== pc) return; // stale peer after resume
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
      if (callState.pc !== pc) return; // stale peer after resume
      var remote = callEl('glc-call-remote');
      if (!remote) return;
      var stream = ev.streams && ev.streams[0];
      if (!stream) {
        stream = remote.srcObject || new MediaStream();
        stream.addTrack(ev.track);
      }
      if (remote.srcObject !== stream) remote.srcObject = stream;
      // Chrome auto-PiP on tab switch (video): the flag plus the
      // visibility handler's requestPictureInPicture cover the
      // browsers that allow each route.
      try { remote.autoPictureInPicture = true; } catch (e) { /* unsupported */ }
      remote.muted = !callState.speakerOn;
      remote.volume = callState.volume == null ? 1 : callState.volume;
      var savedOutput = callState.outputId || localPref('output', '');
      if (savedOutput && remote.setSinkId) {
        remote.setSinkId(savedOutput).catch(function () {});
      }
      stream.getVideoTracks().forEach(function (track) {
        track.onmute = function () {
          callState.peerCamOff = true;
          remote.hidden = true;
          var b = callEl('glc-call-bar');
          if (b && b.classList) b.classList.remove('has-remote-video');
          renderExtraCallUi(uiPhase(callState.lastMode));
        };
        track.onunmute = function () {
          callState.peerCamOff = false;
          remote.hidden = false;
          var b2 = callEl('glc-call-bar');
          if (b2 && b2.classList) b2.classList.add('has-remote-video');
          renderExtraCallUi(uiPhase(callState.lastMode));
        };
      });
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
    pc.onconnectionstatechange = function () {
      if (callState.pc !== pc) return; // stale 'closed' must not end the resumed call
      onConnState(pc.connectionState);
    };
    pc.oniceconnectionstatechange = function () {
      if (callState.pc !== pc) return;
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
      if (callState.weak || callState.failedUi
        || callState.reconnectingSince) {
        callState.weak = false;
        callState.failedUi = false;
        clearReconnecting();
        callState.restartAttempts = 0;
        callState.resumeAttempts = 0;
        showCallBar(CS.connected, 'active');
        updateDocPip();
      }
      return;
    }
    callState.phase = 'connected';
    if (!callState.connectedAt) callState.connectedAt = Date.now();
    acquireWakeLock();
    stopIncomingAlerts();
    startStatsMonitor();
    applyQualityToSender();
    sendEvent('mute-state', { muted: callState.muted });
    sendEvent('cam-state', { camOff: callState.camOff });
    callState.restartAttempts = 0;
    callState.resumeAttempts = 0;
    callState.weak = false;
    callState.failedUi = false;
    clearReconnecting();
    startAudioKeepAlive();
    startCallHeartbeat();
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
        if (!callState.reconnectingSince) {
          showCallBar(CS.connecting, 'active');
        }
      } else if (!callState.failedUi) {
        markReconnecting();
      }
      return;
    }
    if (state === 'disconnected') {
      // Weak for a moment is normal (network switch): show
      // Reconnecting + elapsed, restart ICE after 5s, then keep
      // restarting with backoff until it connects or a person
      // ends the call. Never a terminal "failed" by itself.
      markReconnecting();
      scheduleIceRestart(5000);
      return;
    }
    if (state === 'failed') {
      markReconnecting();
      restartIce();
      scheduleIceRestart(retryBackoffMs(callState.restartAttempts));
      return;
    }
    if (state === 'closed') {
      // Our own resetPeer detaches handlers, so a live 'closed'
      // means the browser reclaimed the peer (background kill,
      // network teardown) — not that anyone hung up. Rejoin the
      // same call; a real hang-up arrives via the server poll.
      if (callState.phase === 'connected'
        || callState.phase === 'connecting') {
        callState.resumePending = true;
        markReconnecting();
        scheduleResumeRetry();
      }
    }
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
    // 'failed' can fire in bursts; one restart per 4s is plenty,
    // the scheduled backoff loop keeps trying after that.
    if (Date.now() - callState.lastIceRestartAt < 4000) return;
    callState.lastIceRestartAt = Date.now();
    callState.restartAttempts += 1;
    callState.failedUi = false;
    markReconnecting();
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
    primeCallPresence();
    if (!callState.callsEnabled) { showCallBar(CS.callsOff, 'info'); hideCallBarSoon(); return; }
    callState.kind = kind;
    callState.endedInfo = null;
    callState.historyOpen = false;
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
    primeCallPresence();
    var kind = callState.call.kind;
    showCallBar(CS.connecting, 'info');
    // Media before the accept signal: if permission is denied the
    // call keeps ringing here (retry or reject) and the caller is
    // never told "connected" to silence. A preview stream taken
    // before Accept is reused, and mute/camera-off chosen before
    // answering are applied before the accept signal goes out.
    stopIncomingAlerts();
    var mediaPromise = callState.previewStream
      ? Promise.resolve().then(function () {
          callState.stream = callState.previewStream;
          callState.previewStream = null;
          callState.kind = callState.stream.getVideoTracks().length
            ? 'video' : 'voice';
        })
      : acquireMedia(kind);
    mediaPromise.then(function () {
      if (callState.preMute) {
        callState.muted = true;
        if (callState.stream) callState.stream.getAudioTracks()
          .forEach(function (t) { t.enabled = false; });
      }
      if (callState.preCamOff) {
        callState.camOff = true;
        if (callState.stream) callState.stream.getVideoTracks()
          .forEach(function (t) { t.enabled = false; });
      }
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
      // The other side is back (navigated, refreshed, or
      // returned after minutes/hours away) and rejoining the
      // same call: fresh peer, starter re-offers, we answer.
      callState.failedUi = false;
      markReconnecting(callState.peerAbsentSince || undefined);
      resetPeer();
      ensurePeer();
      fetchIceServers().then(function () {
        if (isStarter()) sendOffer({ iceRestart: true });
      });
      scheduleIceRestart(8000);
    } else if (sig.type === 'ice-restart') {
      if (isStarter()) {
        markReconnecting();
        sendOffer({ iceRestart: true });
        scheduleIceRestart(retryBackoffMs(callState.restartAttempts));
      }
    } else if (sig.type === 'event') {
      handleCallEvent(sig.payload);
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
    startIncomingAlerts();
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
      if (data.callSettings) callState.settings = data.callSettings;
      if (Array.isArray(data.waitingCalls)) {
        callState.waitingCalls = data.waitingCalls;
        if (callState.phase === 'connected') {
          renderExtraCallUi(uiPhase(callState.lastMode));
        }
      }
      callState.incomingSilent = data.silentIncoming === true;
      if (data.roomInvite && data.roomInvite.code
        && callState.roomInviteId !== data.roomInvite.id) {
        callState.roomInviteId = data.roomInvite.id;
        try {
          var inviteBanner = callEl('glc-call-x-waiting');
          ensureCallExtraUi();
          inviteBanner = callEl('glc-call-x-waiting');
          if (inviteBanner) {
            inviteBanner.hidden = false;
            bannerButtons(inviteBanner,
              CS.groupInvite + ': '
              + (data.roomInvite.title || ''),
              [{ label: CS.joinGroup, onClick: function () {
                window.open((callCfg.roomBase || '') + '/call/'
                  + data.roomInvite.code, '_blank', 'noopener');
              } }]);
            var inviteBar = callEl('glc-call-bar');
            if (inviteBar) {
              inviteBar.hidden = false;
              if (inviteBar.style) inviteBar.style.display = 'flex';
            }
            if (callCfg.onIncoming) callCfg.onIncoming(null);
            if (typeof navigator !== 'undefined' && navigator.vibrate
              && callSetting('vibrationEnabled', true)) {
              try { navigator.vibrate([300, 150, 300]); } catch (e) {}
            }
          }
        } catch (e) { /* banner is best-effort */ }
      }
      var latest = data.call || data.lastCall || null;
      var signals = data.signals || [];
      // Persistence: an accepted call with a stored session and
      // no live host elsewhere is ours to resume (navigation /
      // refresh / popup crash / returning hours later). A live
      // popup/other-page host means pill-only here. Even the
      // PC popup being closed does not end the call any more:
      // after a short refresh grace the main page takes over
      // inline and resumes the same call (End is manual only).
      if (latest && callState.phase === 'idle'
        && latest.status === 'accepted') {
        var session = readSession();
        if (session && session.callId === latest.id
          && session.hostId !== myHostId()) {
          var goneFor = session.hostGoneAt
            ? Date.now() - session.hostGoneAt : 0;
          var staleFor = Date.now() - (session.ts || 0);
          // Finite owner grace only: past it the server has
          // already ended the call, so this is just session
          // cleanup. Never expire (default) never reaches here,
          // however long the side was away.
          if (reconnectGraceMs() > 0 && session.hostGoneAt
            && goneFor > reconnectGraceMs()) {
            clearSession(latest.id);
            callState.lastEndedId = latest.id;
            updatePill();
            schedulePoll();
            return;
          }
          // Steal guard (fix/chat-sync-notify): a merely
          // BACKGROUNDED host tab has throttled timers, so its
          // session heartbeat goes stale while the call is alive
          // there — another tab used to "resume" (steal) it after
          // 2.5s and break the real host. Quick resume is only
          // for a host that actually left (hostGoneAt, set on
          // pagehide); a silent host is taken over only after a
          // long silence (crash/kill), longer if it was hidden.
          var resumable = session.hostGoneAt
            ? !(session.mode === 'popup' && !isPopupPage()
              && goneFor <= 4000)
            : staleFor > (session.hidden ? 90000 : 20000);
          if (resumable) {
            signals.forEach(function (s) {
              callState.since = Math.max(callState.since, s.id || 0);
            });
            callState.call = latest;
            callState.kind = latest.kind;
            callState.phase = 'connecting';
            // Browsing minimized stays minimized on the new
            // page: tile/pill, not the full sheet.
            callState.minimized = !!session.minimized;
            callState.tileCorner = session.tileCorner || 'br';
            callState.muted = !!session.muted;
            callState.camOff = !!session.camOff;
            if (typeof session.speakerOn === 'boolean') {
              callState.speakerOn = session.speakerOn;
            }
            callState.connectedAt = session.answeredAt
              || (latest.answeredAt
                && !isNaN(new Date(latest.answeredAt).getTime())
                ? new Date(latest.answeredAt).getTime() : 0);
            callState.resumePending = true;
            callState.resumeAttempts = 0;
            callState.ringStartedAt = latest.answeredAt
              && !isNaN(new Date(latest.answeredAt).getTime())
              ? new Date(latest.answeredAt).getTime() : Date.now();
            callState.reconnectingSince = session.hostGoneAt
              || Date.now();
            showCallBar(reconnectingText(), 'active');
            resumeCall();
            schedulePoll();
            return;
          }
          updatePill();
          startUiTimer();
        } else if (!hostElsewhere() && !remoteHostFresh()
          && latest.id !== callState.lastEndedId) {
          // Accepted call, but no stored session here (storage
          // cleared, new browser/device, returning after the
          // browser was killed): the call is still open — show
          // it as Reconnecting with Retry to rejoin and End to
          // finish it. No automatic mic prompt, no stealing a
          // call another tab/device is hosting.
          signals.forEach(function (sig) {
            callState.since = Math.max(callState.since, sig.id || 0);
          });
          callState.call = latest;
          callState.kind = latest.kind;
          callState.phase = 'connecting';
          callState.minimized = false;
          callState.resumePending = true;
          callState.resumeAttempts = 0;
          callState.connectedAt = latest.answeredAt
            && !isNaN(new Date(latest.answeredAt).getTime())
            ? new Date(latest.answeredAt).getTime() : 0;
          callState.ringStartedAt = callState.connectedAt || Date.now();
          callState.reconnectingSince = Date.now();
          callState.failedUi = true;
          showCallBar(reconnectingText(), 'failed');
          schedulePoll();
          return;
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
          callState.minimized = !!outSession.minimized;
          callState.tileCorner = outSession.tileCorner || 'br';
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
      // Presence: the other side vanished (browser killed /
      // offline / app switched away) — show Reconnecting with
      // how long they have been gone; the call itself stays
      // open. Their return (ping + resume signal) clears it.
      if (data.presence && callState.call
        && (callState.phase === 'connected'
          || callState.phase === 'connecting')
        && latest && latest.status === 'accepted') {
        if (!data.presence.peerPresent) {
          callState.peerAbsentSince = data.presence.peerLastSeenAt
            || callState.peerAbsentSince || Date.now();
          if (!callState.failedUi) {
            markReconnecting(callState.peerAbsentSince);
          }
        } else if (callState.peerAbsentSince) {
          callState.peerAbsentSince = 0;
          var pcNow = callState.pc
            && (callState.pc.connectionState
              || callState.pc.iceConnectionState);
          if (pcNow === 'connected' || pcNow === 'completed') {
            setConnected();
          }
        }
      }
      // Heartbeat while live (the dedicated 10s heartbeat does
      // this too; poll is the backstop when timers throttle).
      if (callState.call && callState.phase !== 'idle'
        && Date.now() - callState.lastPingAt > 10000) {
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
    navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).then(function (screen) {
      var track = screen.getVideoTracks()[0];
      if (!track || !callState.pc) {
        screen.getTracks().forEach(function (t) { t.stop(); });
        return;
      }
      callState.screenStream = screen;
      callState.sharing = true;
      sendEvent('share-state', { on: true });
      // Share audio where the browser offers it (tab/system
      // audio): swap it onto the audio sender, mic returns on stop.
      var screenAudio = screen.getAudioTracks
        ? screen.getAudioTracks()[0] : null;
      if (screenAudio && callState.pc) {
        var audioSender = callState.pc.getSenders().find(function (s) {
          return s.track && s.track.kind === 'audio';
        });
        if (audioSender) {
          callState.shareAudioSender = audioSender;
          audioSender.replaceTrack(screenAudio).catch(function () {});
        }
      }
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
    sendEvent('share-state', { on: false });
    if (callState.shareAudioSender) {
      var micTrack = callState.stream
        ? callState.stream.getAudioTracks()[0] : null;
      callState.shareAudioSender.replaceTrack(micTrack || null)
        .catch(function () {});
      callState.shareAudioSender = null;
    }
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
    ensureCallExtraUi();
    // Restore remembered audio-processing choices.
    ['noise', 'echo', 'gain'].forEach(function (key) {
      var v = localPref('audio-' + key, null);
      if (v !== null) callState.audioPrefs[key] = !!v;
    });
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
        callState.resumeAttempts = 0;
        markReconnecting();
        resumeCall();
        return;
      }
      callState.restartAttempts = 0;
      callState.lastIceRestartAt = 0;
      restartIce();
      scheduleIceRestart(retryBackoffMs(0));
    });
    var pip = callEl('glc-call-pip');
    if (pip) pip.addEventListener('click', function () {
      // Floating window: document PiP with controls where
      // supported, classic video PiP as fallback; tapping
      // again returns to the call.
      if (callState.docPipWindow
        || (typeof document !== 'undefined'
          && document.pictureInPictureElement)) {
        exitAutoPip();
        setMinimized(false);
      } else {
        openFloatingWindow();
      }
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
    if (minimize && !minimize._glcMinWired) {
      minimize._glcMinWired = true;
      minimize.addEventListener('click', function () {
        setMinimized(true);
      });
    }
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
      if (callState.phase === 'connected') {
        sendEvent('cam-state', { camOff: callState.camOff });
      }
      renderExtraCallUi(uiPhase(callState.lastMode));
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
    // Leaving the page never ends the call: the session
    // heartbeat stops, the next page (or another tab, or this
    // page hours later) resumes the same call, and a popup
    // host is untouched by main-page navigation. Closing the
    // POPUP asks first; if it really closes, the main page
    // takes over inline after a short refresh grace. Only a
    // person pressing End finishes an accepted call (or the
    // owner's finite grace, if they set one).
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
          session.ts = Date.now();
          session.hidden = false;
          storageSet(CALL_SESSION_KEY, session);
        }
        broadcastCall({ type: 'host-gone' });
        showCallNotification(true);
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
      if (document.visibilityState === 'hidden'
        && callState.phase !== 'idle' && callState.call) {
        // Leaving the website / switching apps: video floats
        // into a separate PiP window, audio keeps the pill +
        // persistent Return/End notification, and a last
        // heartbeat lands before the browser may freeze us.
        autoPipOnHide();
        saveSession();
        callState.lastPingAt = Date.now();
        signal('ping');
        return;
      }
      if (document.visibilityState === 'visible') {
        handleCallReturn('visible');
      }
    });
    // Back/forward cache restore and every other return path:
    // the peer may be dead even though the page looks alive.
    window.addEventListener('pageshow', function () {
      handleCallReturn('pageshow');
    });
    window.addEventListener('online', function () {
      handleCallReturn('online');
    });
    window.addEventListener('offline', function () {
      if (callState.call && callState.phase !== 'idle') {
        markReconnecting();
        scheduleIceRestart(retryBackoffMs(callState.restartAttempts));
        showCallNotification(true);
      }
    });
    window.addEventListener('focus', function () {
      if (callState.call && callState.phase !== 'idle'
        && (callState.resumePending || callState.weak
          || callState.reconnectingSince)) {
        handleCallReturn('focus');
      }
    });
    // Tray notification Return/End (service worker relays it).
    try {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker
        && navigator.serviceWorker.addEventListener) {
        navigator.serviceWorker.addEventListener('message',
          function (ev) {
            var data = ev && ev.data;
            if (!data) return;
            if (data.type === 'glc-call-end'
              && callState.phase !== 'idle') {
              endCall('end');
            } else if (data.type === 'glc-call-return') {
              setMinimized(false);
              handleCallReturn('notification');
            }
          });
      }
    } catch (e) { /* notification actions are best-effort */ }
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
  // Partial-navigation teardown: an active call blocks the swap
  // (foot guard), so here the call is idle — stop ring/vibration,
  // drop the body-level minimized tile (it would otherwise stay
  // behind with this page's dead listeners) and release media.
  if (window.__chatPageOnCleanup) window.__chatPageOnCleanup(function () {
    try { stopIncomingAlerts(); } catch (e) {}
    var tile = document.getElementById('glc-call-tile');
    if (tile && tile.parentNode) tile.parentNode.removeChild(tile);
    [callState.stream, callState.screenStream, callState.remoteStream].forEach(function (st) {
      if (st && st.getTracks) st.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
    });
    if (callState.pc) { try { callState.pc.close(); } catch (e) {} callState.pc = null; }
    if (callState.audioCtx && callState.audioCtx.close) callState.audioCtx.close().catch(function () {});
  });
  // ==== WhatsApp-style call extras (feat/chat-whatsapp-call) ====
  // Switch voice<->video, camera flip, speaker/output choice,
  // audio-processing + HD quality controls, video effects
  // (canvas approximation — no ML segmentation without deps,
  // and the UI says so), reactions, raise hand, in-call chat,
  // hold, call waiting, network quality, ringtone choices,
  // vibration, missed-call actions and call history. The extra
  // UI is built here (not in markup) so the widget and console
  // copies stay identical by construction. Everything is
  // guarded: a partial DOM (tests, old browser) must never break
  // the core call.
  function callSetting(key, fallback) {
    var s = callState.settings || {};
    return s[key] === undefined ? fallback : s[key];
  }
  function sendEvent(name, data) {
    var payload = { name: name };
    if (data) Object.keys(data).forEach(function (k) { payload[k] = data[k]; });
    return signal('event', payload);
  }
  function localPref(key, fallback) {
    var v = storageGet('glc-call-pref-' + key);
    return v === null || v === undefined ? fallback : v;
  }
  function savePref(key, value) {
    storageSet('glc-call-pref-' + key, value);
  }
  // ---- ringtone (WebAudio patterns; choice remembered) ----
  var ringtoneTimer = null;
  var ringtoneCtx = null;
  function ringtoneChoice() {
    var chosen = localPref('ringtone', '');
    if (CALL_RINGTONES.indexOf(chosen) >= 0) return chosen;
    var dflt = callSetting('ringtone', 'premium');
    return CALL_RINGTONES.indexOf(dflt) >= 0 ? dflt : 'premium';
  }
  var ringtonePreviewTimer = null;
  var ringtonePreviewNodes = [];
  function stopRingtonePreview() {
    if (ringtonePreviewTimer) {
      clearInterval(ringtonePreviewTimer); ringtonePreviewTimer = null;
    }
    ringtonePreviewNodes.forEach(function (n) {
      try { n.gain.disconnect(); } catch (e) { /* ignore */ }
      try { n.osc.stop(); } catch (e) { /* ignore */ }
    });
    ringtonePreviewNodes = [];
  }
  function playRingtoneOnce(kind, preview) {
    try {
      var AC = typeof window !== 'undefined'
        && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      if (!ringtoneCtx) ringtoneCtx = new AC();
      var ctx = ringtoneCtx;
      if (ctx.resume) ctx.resume().catch(function () {});
      var notes = kind === 'premium'
        ? [[784, 0, .4], [988, .14, .4], [1175, .28, .45],
           [1568, .44, .65], [1175, .82, .45], [988, .98, .55]]
        : kind === 'aurora'
          ? [[1046, 0, .6], [1318, .14, .6], [1568, .28, .7], [2093, .44, .9]]
          : kind === 'soft' ? [[659, 0, .35], [523, .4, .35]]
            : kind === 'chime' ? [[880, 0, .25], [1175, .28, .25], [1568, .56, .4]]
              : [[440, 0, .4], [440, .5, .4]]; // classic double-ring
      notes.forEach(function (n) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.frequency.value = n[0];
        osc.type = kind === 'classic' ? 'sine' : 'triangle';
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + n[1]);
        gain.gain.exponentialRampToValueAtTime(
          kind === 'soft' ? 0.08 : 0.16, ctx.currentTime + n[1] + 0.03);
        gain.gain.exponentialRampToValueAtTime(
          0.0001, ctx.currentTime + n[1] + n[2]);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(ctx.currentTime + n[1]);
        osc.stop(ctx.currentTime + n[1] + n[2] + 0.05);
        if (preview) ringtonePreviewNodes.push({ osc: osc, gain: gain });
      });
    } catch (e) { /* sound is best-effort; banner still shows */ }
  }
  function startIncomingAlerts() {
    stopIncomingAlerts();
    var bar = callEl('glc-call-bar');
    if (bar && bar.classList) bar.classList.add('glc-call-flash');
    if (callState.incomingSilent) return; // banner only, no ring
    if (callCfg.ringtoneClient) {
      var kind = ringtoneChoice();
      if (kind !== 'none') {
        playRingtoneOnce(kind);
        ringtoneTimer = setInterval(function () {
          playRingtoneOnce(ringtoneChoice());
        }, 3000);
      }
    }
    if (callSetting('vibrationEnabled', true)
      && typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate([400, 200, 400, 200, 400]); } catch (e) {}
      callState.vibrateTimer = setInterval(function () {
        try { navigator.vibrate([400, 200, 400]); } catch (e) {}
      }, 3000);
    }
  }
  function stopIncomingAlerts() {
    if (ringtoneTimer) { clearInterval(ringtoneTimer); ringtoneTimer = null; }
    stopRingtonePreview();
    if (callState.vibrateTimer) {
      clearInterval(callState.vibrateTimer);
      callState.vibrateTimer = null;
    }
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(0); } catch (e) {}
    }
    var bar = callEl('glc-call-bar');
    if (bar && bar.classList) bar.classList.remove('glc-call-flash');
  }
  // ---- extra UI construction ----
  function extraBtn(id, icon, label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.id = id;
    b.className = 'glc-call-xbtn';
    b.innerHTML = '<span class="glc-call-ico" aria-hidden="true"></span><span class="glc-call-btn-label"></span>';
    if (CALL_ICON_PATHS[icon]) b.children[0].innerHTML = callIcon(icon);
    else b.children[0].textContent = icon;
    b.children[1].textContent = label;
    b.setAttribute('aria-label', label);
    b.title = label;
    return b;
  }
  // Injected extra-UI stylesheet, version-marked. A long-open
  // page / stale cache can hold an OLD copy of this style; it
  // is refreshed whenever the text differs (never kept just
  // because the element already exists).
  function callExtraStyleText() {
    return [
          '/* glc-call-extra-style:v2 show-flip-minimize */',
          '.glc-call-extra{position:absolute;inset:0;z-index:6;pointer-events:none;font-family:inherit}',
          '.glc-call-extra>*{pointer-events:auto}',
          '.glc-call-xmeta{position:absolute;top:calc(12px + env(safe-area-inset-top));left:14px;right:64px;display:flex;flex-wrap:nowrap;gap:8px;justify-content:flex-start;align-items:center;font-size:11px;font-weight:500;color:rgba(233,237,239,.75);pointer-events:none;text-align:left;text-shadow:0 1px 6px rgba(0,0,0,.7)}',
          '.glc-call-xmeta span{padding:2px 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
          '.glc-call-xmeta svg{width:14px;height:14px;vertical-align:-2px}',
          '.glc-call-xmeta span[hidden]{display:none!important}',
          '#glc-call-x-quality{letter-spacing:.08em}',
          '.glc-call-xbanner{position:absolute;top:calc(56px + env(safe-area-inset-top));left:14px;right:14px;background:rgba(31,44,52,.97);color:#e9edef;border:1px solid rgba(255,255,255,.1);border-radius:18px;padding:14px 16px;font-size:14.5px;font-weight:600;line-height:1.45;text-align:center;box-shadow:0 18px 44px rgba(0,0,0,.5)}',
          '.glc-call-xbanner[hidden]{display:none!important}',
          '.glc-call-xbanner button{margin:10px 4px 0;border-radius:999px;border:none;background:#00a884;color:#fff;font:inherit;font-size:13.5px;font-weight:700;padding:9px 16px;min-height:42px;cursor:pointer}',
          '.glc-call-xbanner button.ghost{background:rgba(255,255,255,.13);color:#e9edef}',
          '.glc-call-sheet{position:absolute;left:12px;right:12px;bottom:calc(118px + env(safe-area-inset-bottom));max-height:54dvh;overflow-y:auto;background:rgba(31,44,52,.97);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.09);border-radius:26px;padding:18px 14px 14px;box-shadow:0 24px 60px rgba(0,0,0,.55);animation:glcSheetIn .24s ease}',
          '.glc-call-sheet[hidden]{display:none!important}',
          '.glc-call-sheet::before{content:\'\';display:block;width:38px;height:4px;border-radius:99px;background:rgba(255,255,255,.28);margin:-8px auto 14px}',
          '@keyframes glcSheetIn{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}',
          '.glc-call-xrow{display:flex;flex-wrap:wrap;gap:4px;justify-content:center}',
          '#glc-call-x-controls{display:grid;grid-template-columns:repeat(4,1fr);gap:10px 4px}',
          '#glc-call-x-controls[hidden]{display:none!important}',
          '.glc-call-xbtn{display:inline-flex;flex-direction:column;align-items:center;gap:6px;min-width:62px;min-height:80px;padding:2px 4px;border:none;border-radius:18px;background:transparent;color:#e9edef;font:inherit;font-size:11.5px;font-weight:500;line-height:1.25;cursor:pointer;-webkit-tap-highlight-color:transparent}',
          '.glc-call-xbtn[hidden]{display:none!important}',
          '.glc-call-xbtn .glc-call-ico{display:flex;align-items:center;justify-content:center;width:54px;height:54px;border-radius:50%;background:rgba(255,255,255,.13);color:#fff;font-size:25px;transition:background .15s ease,transform .12s ease}',
          '.glc-call-xbtn .glc-call-ico svg{width:24px;height:24px}',
          '.glc-call-xbtn:hover .glc-call-ico{background:rgba(255,255,255,.22)}',
          '.glc-call-xbtn:active .glc-call-ico{transform:scale(.93)}',
          '.glc-call-xbtn:focus-visible{outline:2.5px solid #25d366;outline-offset:2px}',
          '.glc-call-xbtn.is-on .glc-call-ico{background:#fff;color:#111b21}',
          '.glc-call-xbtn .glc-call-btn-label{max-width:80px;text-align:center;overflow-wrap:anywhere}',
          '#glc-call-x-prejoin{position:absolute;left:12px;right:12px;bottom:calc(132px + env(safe-area-inset-bottom));gap:6px;justify-content:center}',
          '#glc-call-x-prejoin[hidden]{display:none!important}',
          '#glc-call-x-prejoin .glc-call-xbtn{min-width:54px;min-height:66px}#glc-call-x-prejoin .glc-call-xbtn .glc-call-ico{width:46px;height:46px}#glc-call-x-prejoin .glc-call-btn-label{font-size:10.5px;max-width:62px;text-align:center;line-height:1.2}',
          '#glc-call-bar .glc-call-controls #glc-call-x-flip{order:3}#glc-call-bar .glc-call-controls #glc-call-mute{order:4}#glc-call-bar .glc-call-controls #glc-call-end{order:5}',
          '#glc-call-bar .glc-call-controls #glc-call-x-flip .glc-call-btn-label{white-space:normal;max-width:64px;line-height:1.2;font-size:10.5px}',
          '.glc-call-pip-flip{position:absolute;top:6px;right:6px;z-index:5;width:38px;height:38px;border-radius:50%;border:1px solid rgba(255,255,255,.35);background:rgba(11,20,26,.62);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;-webkit-tap-highlight-color:transparent}',
          '.glc-call-pip-flip[hidden]{display:none!important}.glc-call-pip-flip svg{width:20px;height:20px}.glc-call-pip-flip.is-on{background:#fff;color:#111b21}.glc-call-pip-flip:focus-visible{outline:2.5px solid #25d366;outline-offset:2px}',
          '#glc-call-bar.glc-call-pin-self .glc-call-pip-flip{display:none!important}',
          '.glc-call-flip-busy .glc-call-ico svg,.glc-call-pip-flip.glc-call-flip-busy svg{animation:glcCallSpin .8s linear infinite}',
          '@media (max-width:430px){#glc-call-bar .glc-call-controls{gap:4px;padding-left:8px;padding-right:8px}#glc-call-bar .glc-call-controls .glc-call-btn{min-width:52px}#glc-call-x-prejoin{left:6px;right:6px;gap:2px}#glc-call-x-prejoin .glc-call-xbtn{min-width:52px}}',
          '.glc-call-min-top{position:absolute;top:calc(8px + env(safe-area-inset-top));left:10px;min-width:48px;min-height:48px;padding:0;flex-direction:row;gap:2px}.glc-call-min-top .glc-call-ico{width:44px;height:44px;background:rgba(11,20,26,.45)}.glc-call-min-top .glc-call-btn-label{font-size:11px;font-weight:600;text-shadow:0 1px 6px rgba(0,0,0,.7)}',
          '#glc-call-bar .glc-call-controls #glc-call-minimize{order:0}',
          '.glc-call-tile{position:fixed;z-index:2147482002;width:168px;display:flex;flex-direction:column;border-radius:18px;overflow:hidden;background:#111b21;border:1px solid rgba(255,255,255,.16);box-shadow:0 18px 44px rgba(0,0,0,.55);color:#e9edef;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Hind Siliguri","Noto Sans Bengali",Arial,sans-serif;touch-action:none;cursor:grab;-webkit-tap-highlight-color:transparent}',
          '.glc-call-tile[hidden]{display:none!important}',
          '.glc-call-tile-video{width:100%;aspect-ratio:3/4;max-height:224px;object-fit:cover;background:#000;display:block;cursor:pointer}',
          '.glc-call-tile-meta{display:flex;align-items:center;gap:7px;padding:7px 10px 2px;font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden}',
          '#glc-call-tile-text{overflow:hidden;text-overflow:ellipsis}',
          '.glc-call-tile-row{display:flex;gap:6px;padding:6px 8px 8px}',
          '.glc-call-tile-btn{flex:1;display:inline-flex;flex-direction:column;align-items:center;gap:2px;min-height:48px;padding:6px 2px;border:none;border-radius:12px;background:rgba(255,255,255,.13);color:#e9edef;font:inherit;font-size:10.5px;font-weight:600;cursor:pointer}',
          '.glc-call-tile-btn svg{width:19px;height:19px}',
          '.glc-call-tile-btn[hidden]{display:none!important}',
          '.glc-call-tile-btn.is-on{background:#fff;color:#111b21}',
          '.glc-call-tile-btn:focus-visible{outline:2.5px solid #25d366;outline-offset:1px}',
          '.glc-call-tile-end{background:#f02849;color:#fff}.glc-call-tile-end svg{transform:rotate(135deg)}',
          '@media (max-width:430px){#glc-call-bar .glc-call-controls{gap:2px}#glc-call-bar .glc-call-controls .glc-call-btn{min-width:50px}.glc-call-tile{width:140px}.glc-call-tile-video{max-height:186px}}',
          '.glc-call-more-top{position:absolute;top:calc(8px + env(safe-area-inset-top));right:10px;min-width:48px;min-height:48px;padding:0}.glc-call-more-top .glc-call-ico{width:44px;height:44px;background:rgba(11,20,26,.45)}.glc-call-more-top .glc-call-btn-label{display:none}',
          '#glc-call-x-reactrow{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(124px + env(safe-area-inset-bottom));flex-wrap:nowrap;background:rgba(31,44,52,.97);border:1px solid rgba(255,255,255,.09);border-radius:999px;padding:8px 12px;box-shadow:0 18px 44px rgba(0,0,0,.5);max-width:calc(100% - 24px);overflow-x:auto}',
          '#glc-call-x-reactrow[hidden]{display:none!important}',
          '#glc-call-x-reactrow .glc-call-xbtn{min-width:52px;min-height:52px}',
          '#glc-call-x-reactrow .glc-call-ico{background:transparent;width:48px;height:48px;font-size:30px}',
          '#glc-call-x-reactrow .glc-call-btn-label{display:none}',
          '.glc-call-xpanel{background:transparent;border:none;padding:4px 6px 6px;color:#e9edef;font-size:14px;text-align:left}',
          '.glc-call-xpanel[hidden]{display:none!important}',
          '.glc-call-xpanel label{display:block;margin:12px 0;font-weight:600;color:#d1d7db}',
          '.glc-call-xpanel select,.glc-call-xpanel input[type=text]{width:100%;margin-top:6px;padding:11px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:#111b21;color:#e9edef;font:inherit;min-height:46px}',
          '.glc-call-xpanel .hint{font-size:12.5px;color:#8696a0;line-height:1.5;margin-top:6px}',
          '.glc-call-xpanel input[type=range]{width:100%;accent-color:#00a884;min-height:36px}',
          '.glc-call-xpanel input[type=checkbox]{width:19px;height:19px;accent-color:#00a884;vertical-align:-4px}',
          '#glc-call-x-chatpanel{position:absolute;left:12px;right:12px;bottom:calc(118px + env(safe-area-inset-bottom));max-height:48dvh;overflow-y:auto;background:rgba(31,44,52,.97);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.09);border-radius:26px;padding:18px 16px 16px;box-shadow:0 24px 60px rgba(0,0,0,.55);animation:glcSheetIn .24s ease}',
          '.glc-call-xchatlog{display:flex;flex-direction:column;gap:6px;margin-bottom:10px}',
          '.glc-call-xchatlog div{background:#202c33;border-radius:14px;border-bottom-left-radius:4px;padding:8px 12px;word-break:break-word;max-width:86%;align-self:flex-start}',
          '.glc-call-xchatlog div.me{background:#005c4b;border-bottom-left-radius:14px;border-bottom-right-radius:4px;align-self:flex-end}',
          '#glc-call-x-chatsend{flex-direction:row;min-height:48px;border-radius:999px;background:#00a884;color:#fff;font-size:14px;font-weight:700;padding:10px 22px;margin-top:8px}',
          '.glc-call-xhist div{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid rgba(255,255,255,.09)}',
          '.glc-call-xhist button{border-radius:999px;border:none;background:rgba(0,168,132,.22);color:#25d366;font:inherit;font-weight:700;padding:7px 14px;min-height:38px;cursor:pointer;flex:none}',
          '#glc-call-x-peoplelist div{padding:8px 0;border-bottom:1px solid rgba(255,255,255,.09)}',
          '#glc-call-x-ended{position:absolute;left:12px;right:12px;bottom:calc(30px + env(safe-area-inset-bottom));gap:2px}',
          '#glc-call-x-ended[hidden]{display:none!important}',
          '.glc-call-reaction-float{position:absolute;inset:auto 0 20% 0;text-align:center;font-size:58px;pointer-events:none;animation:glcReactionFloat 2.2s ease-out forwards;z-index:7}',
          '@keyframes glcReactionFloat{0%{opacity:0;transform:translateY(24px) scale(.6)}18%{opacity:1;transform:none}100%{opacity:0;transform:translateY(-90px) scale(1.15)}}',
          '.glc-call-bar.glc-call-flash .glc-call-card{animation:glcCallFlash 1s ease-in-out infinite}',
          '@keyframes glcCallFlash{0%,100%{box-shadow:0 32px 90px rgba(0,0,0,.62),0 0 0 1px rgba(255,255,255,.07)}50%{box-shadow:0 32px 90px rgba(0,0,0,.62),0 0 0 4px rgba(37,211,102,.8)}}',
          '@media (max-width:640px){.glc-call-sheet,#glc-call-x-chatpanel{bottom:calc(122px + env(safe-area-inset-bottom))}#glc-call-x-prejoin{bottom:calc(140px + env(safe-area-inset-bottom))}#glc-call-x-reactrow{bottom:calc(128px + env(safe-area-inset-bottom))}.glc-call-xbtn{min-height:80px}.glc-call-xbtn .glc-call-ico{width:54px;height:54px}#glc-call-x-prejoin .glc-call-xbtn{min-height:66px}#glc-call-x-prejoin .glc-call-xbtn .glc-call-ico{width:46px;height:46px}.glc-call-more-top{min-height:48px}.glc-call-more-top .glc-call-ico{width:44px;height:44px}}',
          '@media (prefers-reduced-motion:reduce){.glc-call-bar.glc-call-flash .glc-call-card,.glc-call-reaction-float,.glc-call-sheet,#glc-call-x-chatpanel{animation:none!important}}',
          // Mobile (owner request): Flip camera + Minimize big,
          // clear and always in front — never in the sheet, never
          // icon-only. Top Minimize becomes a solid labelled pill,
          // the pre-Accept Flip and the PiP-corner Flip grow to
          // 56px+, and the meta line / sheet / pre-join row move
          // clear of the taller bottom bar (see shared call CSS).
          '@media (max-width:640px){.glc-call-min-top{top:calc(10px + env(safe-area-inset-top));left:10px;min-height:56px;padding:6px 16px 6px 8px;gap:8px;flex-direction:row;align-items:center;border-radius:999px;background:rgba(11,20,26,.85);border:1.5px solid rgba(255,255,255,.55);box-shadow:0 10px 28px rgba(0,0,0,.55)}.glc-call-min-top .glc-call-ico{width:42px;height:42px;background:rgba(255,255,255,.2)}.glc-call-min-top .glc-call-ico svg{width:24px;height:24px}.glc-call-min-top .glc-call-btn-label{font-size:13.5px;font-weight:700;color:#fff}.glc-call-more-top{min-width:52px;min-height:52px}.glc-call-more-top .glc-call-ico{width:48px;height:48px;background:rgba(11,20,26,.7);border:1px solid rgba(255,255,255,.4)}.glc-call-xmeta{top:calc(76px + env(safe-area-inset-top));left:14px;right:70px}.glc-call-pip-flip{top:8px;right:8px;width:56px;height:56px;border:1.5px solid rgba(255,255,255,.6);background:rgba(11,20,26,.85);box-shadow:0 8px 22px rgba(0,0,0,.55)}.glc-call-pip-flip svg{width:26px;height:26px}#glc-call-x-prejoin{bottom:calc(150px + env(safe-area-inset-bottom));left:6px;right:6px;gap:2px}#glc-call-x-prejoin .glc-call-xbtn{min-width:50px;padding:2px 0}#glc-call-x-prejoin #glc-call-x-preflip{min-width:72px;min-height:94px}#glc-call-x-prejoin #glc-call-x-preflip .glc-call-ico{width:62px;height:62px;background:rgba(255,255,255,.24);border:1.5px solid rgba(255,255,255,.6);box-shadow:0 10px 26px rgba(0,0,0,.5)}#glc-call-x-prejoin #glc-call-x-preflip .glc-call-ico svg{width:28px;height:28px}#glc-call-x-prejoin #glc-call-x-preflip .glc-call-btn-label{font-size:12.5px;font-weight:700;max-width:72px;color:#fff}#glc-call-x-prejoin #glc-call-x-preflip.is-on .glc-call-ico{background:#fff;color:#111b21}.glc-call-sheet,#glc-call-x-chatpanel{bottom:calc(136px + env(safe-area-inset-bottom))}#glc-call-x-reactrow{bottom:calc(138px + env(safe-area-inset-bottom))}#glc-call-bar .glc-call-controls .glc-call-btn{min-width:48px}#glc-call-bar .glc-call-controls #glc-call-x-flip .glc-call-btn-label,#glc-call-bar .glc-call-controls #glc-call-minimize .glc-call-btn-label{font-size:12.5px;font-weight:700;max-width:62px}}',
          '@media (min-width:390px) and (max-width:640px){#glc-call-bar .glc-call-controls #glc-call-x-flip .glc-call-btn-label,#glc-call-bar .glc-call-controls #glc-call-minimize .glc-call-btn-label{font-size:13px;max-width:66px}}',
          // Mobile bottom row = speaker/video/flip/mute/end only;
          // Minimize is the top-left pill. !important so no stale
          // rule (or a stray inline style) brings the 6th button
          // back into the 360-430px row.
          '@media (max-width:640px){#glc-call-bar .glc-call-controls #glc-call-minimize{display:none!important}#glc-call-bar .glc-call-controls #glc-call-x-flip{display:inline-flex;visibility:visible;opacity:1}}',
    ].join('\n');
  }
  function refreshCallExtraStyle() {
    try {
      var text = callExtraStyleText();
      var style = callEl('glc-call-extra-style');
      if (!style && document.head && document.head.appendChild
        && document.createElement) {
        style = document.createElement('style');
        style.id = 'glc-call-extra-style';
        document.head.appendChild(style);
      }
      if (style && style.textContent !== text) {
        style.textContent = text;
      }
    } catch (e) { /* shared CSS still carries the layout */ }
  }
  // Repair pass (fix/chat-show-flip-minimize): Flip, bottom
  // Minimize, the top Minimize pill and the PiP-corner Flip are
  // re-homed / recreated EVERY time, even when #glc-call-extra
  // already exists — the old early-return meant one missing or
  // misplaced button stayed missing for the whole page life.
  // The static markup flip is adopted, never duplicated.
  function repairCallShowButtons(wrap) {
    try {
      var bar = callEl('glc-call-bar');
      if (!bar || !document.createElement) return wrap;
      var controls = bar.querySelector
        ? bar.querySelector('.glc-call-controls') : null;
      function dedupe(id, home) {
        if (!document.querySelectorAll) return callEl(id);
        var all = document.querySelectorAll('#' + id);
        var keep = null;
        for (var i = 0; i < all.length; i += 1) {
          if (home && home.contains && home.contains(all[i])) {
            keep = all[i]; break;
          }
        }
        if (!keep && all.length) keep = all[0];
        for (var j = 0; j < all.length; j += 1) {
          if (all[j] !== keep && all[j].parentNode) {
            all[j].parentNode.removeChild(all[j]);
          }
        }
        return keep;
      }
      var flip = dedupe('glc-call-x-flip', controls);
      if (!flip) {
        flip = extraBtn('glc-call-x-flip', 'flip', CS.flipCamera);
        flip.hidden = true;
      }
      if (flip.classList) flip.classList.add('glc-call-btn');
      if (controls && flip.parentNode !== controls) {
        controls.appendChild(flip);
      }
      if (!flip._glcFlipWired && flip.addEventListener) {
        flip._glcFlipWired = true;
        flip.addEventListener('click', function () { flipCamera(); });
      }
      var minimize = dedupe('glc-call-minimize', controls);
      if (!minimize) {
        minimize = extraBtn('glc-call-minimize', 'chevron',
          CS.minimize);
        minimize.hidden = true;
      }
      if (minimize.classList) minimize.classList.add('glc-call-btn');
      if (controls && minimize.parentNode !== controls) {
        controls.appendChild(minimize);
      }
      if (!minimize._glcMinWired && minimize.addEventListener) {
        minimize._glcMinWired = true;
        minimize.addEventListener('click', function () {
          setMinimized(true);
        });
      }
      if (wrap && wrap.appendChild) {
        var minTop = dedupe('glc-call-minimize-top', wrap);
        if (!minTop) {
          minTop = extraBtn('glc-call-minimize-top', 'chevron',
            CS.minimize);
          minTop.className = 'glc-call-xbtn glc-call-min-top';
          minTop.title = CS.minimizeHint;
          minTop.hidden = true;
          minTop.addEventListener('click', function () {
            setMinimized(true);
          });
        }
        if (minTop.classList) {
          minTop.classList.add('glc-call-xbtn');
          minTop.classList.add('glc-call-min-top');
        }
        if (minTop.parentNode !== wrap) wrap.appendChild(minTop);
      }
      var selfWrap = bar.querySelector
        ? bar.querySelector('.glc-call-selfwrap') : null;
      if (selfWrap && selfWrap.appendChild) {
        var pipFlip = dedupe('glc-call-pip-flip', selfWrap);
        if (!pipFlip) {
          pipFlip = document.createElement('button');
          pipFlip.type = 'button';
          pipFlip.id = 'glc-call-pip-flip';
          pipFlip.className = 'glc-call-pip-flip';
          pipFlip.hidden = true;
          pipFlip.innerHTML = callIcon('flip');
          pipFlip.setAttribute('aria-label', CS.flipCamera);
          pipFlip.title = CS.flipCamera;
          pipFlip.addEventListener('pointerdown', function (ev) {
            if (ev && ev.stopPropagation) ev.stopPropagation();
          });
          pipFlip.addEventListener('click', function (ev) {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            flipCamera();
          });
        }
        if (pipFlip.parentNode !== selfWrap) {
          selfWrap.appendChild(pipFlip);
        }
      }
      // Crossing the 640px line mid-call (rotate / resize) must
      // move Minimize between bottom bar and top pill at once.
      if (typeof window !== 'undefined' && window.addEventListener
        && !window._glcShowResizeWired) {
        window._glcShowResizeWired = true;
        window.addEventListener('resize', function () {
          if (callState.phase !== 'idle') {
            showCallBar(callState.lastStatusText || CS.connected,
              callState.lastMode || 'active');
          }
        });
      }
    } catch (e) { /* buttons already in markup still show */ }
    return wrap;
  }
  function ensureCallExtraUi() {
    try {
      var existing = callEl('glc-call-extra');
      if (existing) {
        refreshCallExtraStyle();
        return repairCallShowButtons(existing);
      }
      var bar = callEl('glc-call-bar');
      if (!bar || !bar.appendChild || !document.createElement) return null;
      refreshCallExtraStyle();
      var wrap = document.createElement('div');
      wrap.id = 'glc-call-extra';
      wrap.className = 'glc-call-extra';
      var meta = document.createElement('div');
      meta.className = 'glc-call-xmeta';
      meta.id = 'glc-call-xmeta';
      ['lock', 'quality', 'peerstate', 'handstate'].forEach(function (k) {
        var s = document.createElement('span');
        s.id = 'glc-call-x-' + k;
        s.hidden = true;
        meta.appendChild(s);
      });
      wrap.appendChild(meta);
      ['waiting', 'videoreq', 'holdbanner', 'poor'].forEach(function (k) {
        var banner = document.createElement('div');
        banner.id = 'glc-call-x-' + k;
        banner.className = 'glc-call-xbanner';
        banner.hidden = true;
        wrap.appendChild(banner);
      });
      var minTop = extraBtn('glc-call-minimize-top', 'chevron',
        CS.minimize);
      minTop.className = 'glc-call-xbtn glc-call-min-top';
      minTop.title = CS.minimizeHint;
      minTop.hidden = true;
      minTop.addEventListener('click', function () {
        setMinimized(true);
      });
      wrap.appendChild(minTop);
      var pre = document.createElement('div');
      pre.id = 'glc-call-x-prejoin';
      pre.className = 'glc-call-xrow';
      pre.hidden = true;
      pre.appendChild(extraBtn('glc-call-x-premute', 'mic', CS.muteBeforeAccept));
      pre.appendChild(extraBtn('glc-call-x-precam', 'video', CS.camOffBeforeAccept));
      // Flip is IN FRONT before Accept too (owner request): it
      // swaps the preview camera, or just chooses the camera
      // the call will start with when preview is off.
      pre.appendChild(extraBtn('glc-call-x-preflip', 'flip', CS.flipCamera));
      pre.appendChild(extraBtn('glc-call-x-preview', 'eye', CS.preview));
      pre.appendChild(extraBtn('glc-call-x-inmessage', 'chat', CS.message));
      wrap.appendChild(pre);
      var row = document.createElement('div');
      row.id = 'glc-call-x-controls';
      row.className = 'glc-call-xrow';
      row.hidden = true;
      row.appendChild(extraBtn('glc-call-x-switch', 'video', CS.switchVideo));
      // Adopt the static markup flip when present (it already
      // sits in .glc-call-controls); only JS-create it for old
      // markup that has none. Never a duplicate id.
      if (!callEl('glc-call-x-flip')) {
        row.appendChild(extraBtn('glc-call-x-flip', 'flip', CS.flipCamera));
      }
      row.appendChild(extraBtn('glc-call-x-effects', 'effects', CS.effects));
      row.appendChild(extraBtn('glc-call-x-react', 'heart', CS.react));
      row.appendChild(extraBtn('glc-call-x-hand', 'hand', CS.raiseHand));
      row.appendChild(extraBtn('glc-call-x-chat', 'chat', CS.inCallChat));
      row.appendChild(extraBtn('glc-call-x-hold', 'hold', CS.hold));
      row.appendChild(extraBtn('glc-call-x-people', 'users', CS.participants));
      if (callCfg.onAddParticipant) {
        row.appendChild(extraBtn('glc-call-x-add', 'add', CS.addParticipant));
      }
      row.appendChild(extraBtn('glc-call-x-more', 'more', CS.more));
      var react = document.createElement('div');
      react.id = 'glc-call-x-reactrow';
      react.className = 'glc-call-xrow';
      react.hidden = true;
      CALL_REACTIONS.forEach(function (emoji) {
        var b = extraBtn('', emoji, emoji);
        b.removeAttribute('id');
        b.setAttribute('data-reaction', emoji);
        b.addEventListener('click', function () { sendReaction(emoji); });
        react.appendChild(b);
      });
      wrap.appendChild(react);
      var chat = document.createElement('div');
      chat.id = 'glc-call-x-chatpanel';
      chat.className = 'glc-call-xpanel';
      chat.hidden = true;
      chat.innerHTML = '<div class="glc-call-xchatlog" id="glc-call-x-chatlog"></div>'
        + '<label><span></span><input type="text" id="glc-call-x-chatinput" maxlength="500"></label>'
        + '<button type="button" class="glc-call-xbtn" id="glc-call-x-chatsend"></button>';
      chat.querySelector('label span').textContent = CS.inCallChat;
      chat.querySelector('#glc-call-x-chatsend').textContent = CS.send;
      wrap.appendChild(chat);
      var more = document.createElement('div');
      more.id = 'glc-call-x-morepanel';
      more.className = 'glc-call-xpanel';
      more.hidden = true;
      // Bottom sheet (feat/chat-call-design): secondary actions
      // live here behind the round More button. Flip camera is
      // NOT one of them (owner request): it sits in front, in
      // the bottom bar and on the self PiP corner.
      var sheet = document.createElement('div');
      sheet.id = 'glc-call-sheet';
      sheet.className = 'glc-call-sheet';
      sheet.hidden = true;
      sheet.appendChild(row);
      sheet.appendChild(more);
      wrap.appendChild(sheet);
      // Bottom bar = speaker / video / flip / mute / end on
      // mobile (Minimize = top-left pill), plus bottom Minimize
      // on desktop. The ⋯ button sits
      // top-right (WhatsApp-style) and opens the sheet; Share /
      // PiP live in the sheet grid.
      var controls = bar.querySelector
        ? bar.querySelector('.glc-call-controls') : null;
      var moreBtn = row.querySelector('#glc-call-x-more');
      if (moreBtn) {
        moreBtn.className = 'glc-call-xbtn glc-call-more-top';
        wrap.appendChild(moreBtn);
      }
      if (controls && controls.appendChild) {
        ['glc-call-x-switch', 'glc-call-x-flip'].forEach(function (id) {
          var b = row.querySelector('#' + id);
          if (b) { b.className = 'glc-call-btn'; controls.appendChild(b); }
        });
        ['glc-call-share', 'glc-call-pip']
          .forEach(function (id) {
            var b = callEl(id);
            if (b && row.appendChild) {
              b.className = 'glc-call-xbtn';
              row.appendChild(b);
            }
          });
      }
      // Tap-on-PiP flip: a round button on the self-view corner,
      // always in front during a video call (owner request).
      var selfWrap = bar.querySelector
        ? bar.querySelector('.glc-call-selfwrap') : null;
      if (selfWrap && selfWrap.appendChild
        && !callEl('glc-call-pip-flip')) {
        var pipFlip = document.createElement('button');
        pipFlip.type = 'button';
        pipFlip.id = 'glc-call-pip-flip';
        pipFlip.className = 'glc-call-pip-flip';
        pipFlip.hidden = true;
        pipFlip.innerHTML = callIcon('flip');
        pipFlip.setAttribute('aria-label', CS.flipCamera);
        pipFlip.title = CS.flipCamera;
        // A tap must flip, not start a PiP drag.
        pipFlip.addEventListener('pointerdown', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
        });
        pipFlip.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          flipCamera();
        });
        selfWrap.appendChild(pipFlip);
      }
      var ended = document.createElement('div');
      ended.id = 'glc-call-x-ended';
      ended.className = 'glc-call-xrow';
      ended.hidden = true;
      ended.appendChild(extraBtn('glc-call-x-callback', 'phone', CS.callBack));
      ended.appendChild(extraBtn('glc-call-x-voicenote', 'mic', CS.voiceMessage));
      ended.appendChild(extraBtn('glc-call-x-message', 'chat', CS.message));
      ended.appendChild(extraBtn('glc-call-x-history', 'history', CS.callHistory));
      wrap.appendChild(ended);
      var card = bar.querySelector
        ? bar.querySelector('.glc-call-card') : null;
      (card || bar).appendChild(wrap);
      repairCallShowButtons(wrap);
      wireExtraCallUi();
      makeSelfDraggable();
      return wrap;
    } catch (e) { return null; }
  }
  // Draggable self-view PiP (presentation only): pointer drag
  // inside the card, clamped; double-tap returns it home.
  function makeSelfDraggable() {
    try {
      var wrapEl = document.querySelector
        ? document.querySelector('.glc-call-selfwrap') : null;
      if (!wrapEl || !wrapEl.addEventListener) return;
      var drag = null;
      wrapEl.addEventListener('pointerdown', function (ev) {
        var bar = callEl('glc-call-bar');
        if (bar && bar.classList
          && bar.classList.contains('glc-call-pin-self')) return;
        drag = { x: ev.clientX, y: ev.clientY,
          dx: wrapEl._dragX || 0, dy: wrapEl._dragY || 0 };
        if (wrapEl.setPointerCapture) {
          try { wrapEl.setPointerCapture(ev.pointerId); } catch (e) {}
        }
      });
      wrapEl.addEventListener('pointermove', function (ev) {
        if (!drag) return;
        var card = document.querySelector('.glc-call-card');
        var maxX = card && card.clientWidth
          ? card.clientWidth - wrapEl.clientWidth - 28 : 9999;
        var maxY = card && card.clientHeight
          ? card.clientHeight - wrapEl.clientHeight - 160 : 9999;
        wrapEl._dragX = Math.max(-Math.max(0, maxX),
          Math.min(0, drag.dx + ev.clientX - drag.x));
        wrapEl._dragY = Math.max(-Math.max(0, maxY),
          Math.min(60, drag.dy + ev.clientY - drag.y));
        wrapEl.style.transform = 'translate(' + wrapEl._dragX
          + 'px,' + wrapEl._dragY + 'px)';
      });
      ['pointerup', 'pointercancel'].forEach(function (name) {
        wrapEl.addEventListener(name, function () { drag = null; });
      });
      wrapEl.addEventListener('dblclick', function () {
        wrapEl._dragX = 0; wrapEl._dragY = 0;
        wrapEl.style.transform = '';
      });
    } catch (e) { /* PiP stays in its corner */ }
  }
  function setXBtn(id, visible, label, on) {
    var b = callEl(id);
    if (!b) return;
    forceCallBtnVisible(b, !!visible);
    if (label) { setBtnLabel(b, label); b.title = label; }
    if (b.classList) b.classList.toggle('is-on', !!on);
    if (b.setAttribute) b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function renderExtraCallUi(ui) {
    try {
      var wrap = ensureCallExtraUi();
      if (!wrap) return;
      var phase = callState.phase;
      var live = phase === 'connecting' || phase === 'connected';
      var incoming = ui === 'incoming';
      var lock = callEl('glc-call-x-lock');
      if (lock) {
        lock.hidden = !(live || incoming || phase === 'ringing-out');
        if (!lock.innerHTML) lock.innerHTML = callIcon('lock');
        lock.title = CS.encrypted;
        lock.setAttribute('aria-label', CS.encrypted);
      }
      var quality = callEl('glc-call-x-quality');
      if (quality) {
        quality.hidden = !(live && callState.qualityLevel);
        quality.textContent = callState.qualityLevel === 'excellent'
          ? '▂▄▆█' : callState.qualityLevel === 'good' ? '▂▄▆' : '▂';
        quality.title = CS['quality_' + callState.qualityLevel];
      }
      var peerState = callEl('glc-call-x-peerstate');
      if (peerState) {
        var bits = [];
        if (callState.peerMuted) bits.push(CS.mutedLabel);
        if (callState.peerCamOff) bits.push(CS.camOff);
        if (callState.peerSharing) bits.push(CS.sharingScreen);
        peerState.hidden = !bits.length;
        peerState.textContent = bits.join(' · ');
      }
      var hand = callEl('glc-call-x-handstate');
      if (hand) {
        hand.hidden = !(callState.myHand || callState.peerHand);
        hand.textContent = CS.raiseHand + ': '
          + [callState.myHand ? CS.you : '',
            callState.peerHand ? peerName() : '']
            .filter(Boolean).join(', ');
      }
      var pre = callEl('glc-call-x-prejoin');
      if (pre) pre.hidden = !incoming;
      setXBtn('glc-call-x-premute', incoming,
        callState.preMute ? CS.unmute : CS.muteBeforeAccept,
        callState.preMute);
      setXBtn('glc-call-x-precam', incoming && callState.kind === 'video',
        callState.preCamOff ? CS.camOn : CS.camOffBeforeAccept,
        callState.preCamOff);
      setXBtn('glc-call-x-preview',
        incoming && callState.kind === 'video',
        callState.previewStream ? CS.hidePreview : CS.preview,
        !!callState.previewStream);
      setXBtn('glc-call-x-preflip',
        incoming && callState.kind === 'video' && !callState.sharing,
        CS.flipCamera, callState.facing === 'environment');
      var row = callEl('glc-call-x-controls');
      if (row) row.hidden = !live;
      var sheet = callEl('glc-call-sheet');
      if (sheet) {
        sheet.hidden = !(callState.moreOpen
          && (live || callState.peopleOpen || callState.historyOpen));
      }
      setXBtn('glc-call-x-inmessage', incoming, CS.message, false);
      var reactionsOn = callSetting('reactionsEnabled', true);
      setXBtn('glc-call-x-switch', live || phase === 'ringing-out',
        callState.kind === 'video' ? CS.switchVoice : CS.switchVideo,
        callState.kind === 'video');
      // Flip stays in front for the whole video call — outgoing
      // ringing included — never hidden in the sheet.
      var flipVisible = callState.kind === 'video'
        && !callState.sharing
        && (live || phase === 'ringing-out');
      setXBtn('glc-call-x-flip', flipVisible,
        CS.flipCamera, callState.facing === 'environment');
      var pipFlipBtn = callEl('glc-call-pip-flip');
      if (pipFlipBtn) {
        forceCallBtnVisible(pipFlipBtn, !!(flipVisible
          || (incoming && callState.previewStream
            && callState.previewStream.getVideoTracks
            && callState.previewStream.getVideoTracks().length)),
          'flex');
        pipFlipBtn.setAttribute('aria-label', CS.flipCamera);
        pipFlipBtn.title = CS.flipCamera;
        if (pipFlipBtn.classList) {
          pipFlipBtn.classList.toggle('is-on',
            callState.facing === 'environment');
        }
      }
      ['glc-call-x-flip', 'glc-call-x-preflip', 'glc-call-pip-flip']
        .forEach(function (id) {
          var fb = callEl(id);
          if (!fb) return;
          fb.disabled = !!callState.flipBusy;
          if (fb.classList) {
            fb.classList.toggle('glc-call-flip-busy',
              !!callState.flipBusy);
          }
        });
      setXBtn('glc-call-x-effects',
        live && callState.kind === 'video'
          && callSetting('effectsEnabled', true),
        CS.effects, callState.effect !== 'none');
      setXBtn('glc-call-x-react', live && reactionsOn, CS.react,
        callState.reactOpen);
      setXBtn('glc-call-x-hand', live && reactionsOn,
        callState.myHand ? CS.lowerHand : CS.raiseHand, callState.myHand);
      setXBtn('glc-call-x-chat', live,
        CS.inCallChat + (callState.unreadChat
          ? ' (' + callState.unreadChat + ')' : ''),
        callState.chatOpen);
      setXBtn('glc-call-x-hold', live,
        callState.onHold ? CS.resume : CS.hold, callState.onHold);
      setXBtn('glc-call-x-people', live, CS.participants,
        callState.peopleOpen);
      setXBtn('glc-call-x-add',
        live && !!callCfg.onAddParticipant
          && callSetting('groupEnabled', true),
        CS.addParticipant, false);
      setXBtn('glc-call-x-more', live, CS.more, callState.moreOpen);
      var reactRow = callEl('glc-call-x-reactrow');
      if (reactRow) reactRow.hidden = !(live && callState.reactOpen);
      var chatPanel = callEl('glc-call-x-chatpanel');
      if (chatPanel) chatPanel.hidden = !(live && callState.chatOpen);
      var morePanel = callEl('glc-call-x-morepanel');
      if (morePanel) {
        morePanel.hidden = !(callState.moreOpen
          && (live || callState.peopleOpen || callState.historyOpen));
        if (!morePanel.hidden) renderMorePanel();
      }
      var holdBanner = callEl('glc-call-x-holdbanner');
      if (holdBanner) {
        holdBanner.hidden = !(live && (callState.onHold || callState.peerHold));
        holdBanner.textContent = callState.onHold
          ? CS.youOnHold : CS.peerOnHold;
      }
      renderWaitingBanner(live);
      renderVideoRequestBanner(live);
      var poor = callEl('glc-call-x-poor');
      if (poor) {
        var showPoor = live && callState.qualityLevel === 'poor'
          && callState.kind === 'video' && !callState.poorDismissed;
        poor.hidden = !showPoor;
        if (showPoor && !poor.children.length) {
          poor.textContent = CS.poorConnection;
          var audioBtn = document.createElement('button');
          audioBtn.type = 'button';
          audioBtn.textContent = CS.audioOnly;
          audioBtn.addEventListener('click', function () {
            callState.poorDismissed = true;
            applyVideoSwitch(false);
          });
          var keepBtn = document.createElement('button');
          keepBtn.type = 'button';
          keepBtn.className = 'ghost';
          keepBtn.textContent = CS.keepVideo;
          keepBtn.addEventListener('click', function () {
            callState.poorDismissed = true;
            renderExtraCallUi(uiPhase(callState.lastMode));
          });
          poor.appendChild(document.createElement('br'));
          poor.appendChild(audioBtn);
          poor.appendChild(keepBtn);
        }
        if (!showPoor) poor.innerHTML = '';
      }
      var ended = callEl('glc-call-x-ended');
      var barEl2 = callEl('glc-call-bar');
      if (barEl2 && barEl2.classList) {
        barEl2.classList.toggle('is-missed',
          !!(phase === 'idle' && callState.endedInfo
            && callState.endedInfo.missed));
      }
      if (ended) {
        ended.hidden = !(phase === 'idle' && callState.endedInfo);
        if (!ended.hidden) {
          setXBtn('glc-call-x-callback', true, CS.callBack, false);
          setXBtn('glc-call-x-voicenote',
            !!callState.endedInfo.missed, CS.voiceMessage, false);
          setXBtn('glc-call-x-message', true, CS.message, false);
          setXBtn('glc-call-x-history', true, CS.callHistory,
            callState.historyOpen);
        }
      }
    } catch (e) { /* extra UI never breaks the call */ }
  }
  function bannerButtons(banner, text, buttons) {
    banner.innerHTML = '';
    var span = document.createElement('span');
    span.textContent = text;
    banner.appendChild(span);
    banner.appendChild(document.createElement('br'));
    buttons.forEach(function (cfg) {
      var b = document.createElement('button');
      b.type = 'button';
      if (cfg.ghost) b.className = 'ghost';
      b.textContent = cfg.label;
      b.addEventListener('click', cfg.onClick);
      banner.appendChild(b);
    });
  }
  function renderWaitingBanner(live) {
    var banner = callEl('glc-call-x-waiting');
    if (!banner) return;
    var waiting = live && (callState.waitingCalls || [])[0];
    banner.hidden = !waiting;
    if (!waiting) { banner.innerHTML = ''; callState.waitingShownId = 0; return; }
    if (callState.waitingShownId === waiting.id) return;
    callState.waitingShownId = waiting.id;
    if (!waiting.silent && callSetting('vibrationEnabled', true)
      && typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate([300, 150, 300]); } catch (e) {}
    }
    bannerButtons(banner,
      CS.callWaiting.replace('{name}', waiting.customerName || ''),
      [
        { label: CS.holdAndAnswer, onClick: function () {
          if (!callState.onHold) toggleHold();
          window.open('/admin/conversations/' + waiting.conversationId,
            '_blank', 'noopener');
        } },
        { label: CS.endAndAnswer, onClick: function () {
          endCall('end');
          window.location.href = '/admin/conversations/'
            + waiting.conversationId;
        } },
        { label: CS.reject, ghost: true, onClick: function () {
          waitingSignal(waiting, 'reject');
          callState.waitingCalls = [];
          renderExtraCallUi(uiPhase(callState.lastMode));
        } },
        { label: CS.message, ghost: true, onClick: function () {
          waitingSignal(waiting, 'event',
            { name: 'message', text: CS.waitingMessageText });
          waitingSignal(waiting, 'reject');
          callState.waitingCalls = [];
          renderExtraCallUi(uiPhase(callState.lastMode));
        } },
      ]);
  }
  // Signal another conversation's call (call waiting reject /
  // message) — same endpoint shape, different conversation id.
  function waitingSignal(waiting, type, payload) {
    try {
      var base = callCfg.base.replace(/\/conversations\/\d+\/call$/,
        '/conversations/' + waiting.conversationId + '/call');
      var body = { type: type, _csrf: callCfg.csrf || '' };
      if (payload) body.payload = payload;
      fetch(base + '/signal', {
        method: 'POST',
        credentials: callCfg.credentials || 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).catch(function () {});
    } catch (e) { /* best effort */ }
  }
  function renderVideoRequestBanner(live) {
    var banner = callEl('glc-call-x-videoreq');
    if (!banner) return;
    banner.hidden = !(live && callState.videoRequested);
    if (banner.hidden) { banner.innerHTML = ''; return; }
    if (banner.children.length) return;
    bannerButtons(banner, CS.videoRequestFrom, [
      { label: CS.accept, onClick: function () {
        callState.videoRequested = false;
        sendEvent('video-accept');
        applyVideoSwitch(true);
      } },
      { label: CS.decline, ghost: true, onClick: function () {
        callState.videoRequested = false;
        sendEvent('video-decline');
        renderExtraCallUi(uiPhase(callState.lastMode));
      } },
    ]);
  }
  // ---- reactions / hand / chat / hold ----
  function showReaction(emoji, mine) {
    try {
      var bar = callEl('glc-call-bar');
      if (!bar || !bar.appendChild) return;
      var el = document.createElement('div');
      el.className = 'glc-call-reaction-float';
      el.textContent = emoji;
      el.setAttribute('aria-label',
        (mine ? CS.you : peerName()) + ' ' + emoji);
      bar.appendChild(el);
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 2300);
    } catch (e) { /* ignore */ }
  }
  function sendReaction(emoji) {
    if (CALL_REACTIONS.indexOf(emoji) < 0) return;
    showReaction(emoji, true);
    sendEvent('reaction', { emoji: emoji });
    callState.reactOpen = false;
    renderExtraCallUi(uiPhase(callState.lastMode));
  }
  function appendCallChat(text, mine) {
    try {
      var log = callEl('glc-call-x-chatlog');
      if (!log) return;
      var div = document.createElement('div');
      if (mine) div.className = 'me';
      div.textContent = (mine ? CS.you : peerName()) + ': ' + text;
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    } catch (e) { /* ignore */ }
  }
  function sendCallChat() {
    var input = callEl('glc-call-x-chatinput');
    var text = input ? String(input.value || '').trim().slice(0, 500) : '';
    if (!text) return;
    input.value = '';
    appendCallChat(text, true);
    sendEvent('chat', { text: text });
  }
  function toggleHold() {
    callState.onHold = !callState.onHold;
    if (callState.stream) {
      callState.stream.getAudioTracks().forEach(function (t) {
        t.enabled = !callState.onHold && !callState.muted;
      });
      callState.stream.getVideoTracks().forEach(function (t) {
        t.enabled = !callState.onHold && !callState.camOff;
      });
    }
    sendEvent('hold', { on: callState.onHold });
    showCallBar(callState.onHold ? CS.youOnHold : currentStatusText(),
      'active');
  }
  // ---- voice <-> video switch + camera flip ----
  function videoConstraints() {
    var quality = localPref('quality', '')
      || callSetting('quality', 'auto');
    var size = quality === 'hd' ? { width: { ideal: 1920 }, height: { ideal: 1080 } }
      : quality === 'data-saver' ? { width: { ideal: 640 }, height: { ideal: 360 } }
      : { width: { ideal: 1280 }, height: { ideal: 720 } };
    if (callState.cameraDeviceId === null) {
      callState.cameraDeviceId = localPref('cameraDeviceId', '') || '';
    }
    // A camera picked by cycling on desktop is remembered; on
    // phones the front/back facing choice drives instead (the
    // saved device is cleared whenever flip uses facingMode).
    if (callState.cameraDeviceId) {
      size.deviceId = { exact: callState.cameraDeviceId };
    } else {
      size.facingMode = callState.facing || 'user';
    }
    return size;
  }
  function audioConstraints() {
    var prefs = callState.audioPrefs || {};
    function pick(key, setting) {
      return prefs[key] === undefined
        ? callSetting(setting, true) : !!prefs[key];
    }
    return {
      echoCancellation: pick('echo', 'echoCancellation'),
      noiseSuppression: pick('noise', 'noiseSuppression'),
      autoGainControl: pick('gain', 'autoGain'),
    };
  }
  function videoSender() {
    if (!callState.pc || !callState.pc.getSenders) return null;
    return callState.pc.getSenders().find(function (s) {
      return s.track && s.track.kind === 'video';
    }) || callState.pc.getSenders().find(function (s) {
      return !s.track;
    }) || null;
  }
  function applyVideoSwitch(on) {
    if (on === (callState.kind === 'video') && !on) return;
    if (!on) {
      // Video -> voice: stop the camera, keep the call.
      stopEffects();
      if (callState.stream) {
        callState.stream.getVideoTracks().forEach(function (t) {
          t.stop();
          callState.stream.removeTrack(t);
        });
      }
      var sender = videoSender();
      if (sender && sender.replaceTrack) {
        sender.replaceTrack(null).catch(function () {});
      }
      callState.kind = 'voice';
      callState.camOff = false;
      var local = callEl('glc-call-local');
      if (local) { local.srcObject = null; local.hidden = true; }
      var bar = callEl('glc-call-bar');
      if (bar && bar.classList) bar.classList.remove('has-local-video');
      sendEvent('switch-video', { on: false });
      showCallBar(currentStatusText(), 'active');
      return;
    }
    // Voice -> video (after the peer accepted, or we accepted
    // theirs): take the camera and renegotiate.
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCallBar(CS.unsupported, 'active');
      return;
    }
    navigator.mediaDevices.getUserMedia({
      audio: false, video: videoConstraints(),
    }).then(function (camStream) {
      var track = camStream.getVideoTracks()[0];
      if (!track) throw { name: 'NotFoundError' };
      if (!callState.stream) callState.stream = camStream;
      else callState.stream.addTrack(track);
      callState.kind = 'video';
      callState.camOff = false;
      var sender = videoSender();
      if (sender && sender.replaceTrack && sender.track !== undefined) {
        return sender.replaceTrack(track).then(function () {
          sendOffer();
        });
      }
      if (callState.pc) callState.pc.addTrack(track, callState.stream);
      sendOffer();
      return null;
    }).then(function () {
      var local = callEl('glc-call-local');
      if (local && callState.stream) {
        syncFacingFromTrack(callState.stream.getVideoTracks()[0]);
        local.srcObject = callState.stream;
        local.muted = true;
        local.hidden = false;
        applyLocalMirror();
        playEl(local);
      }
      var bar = callEl('glc-call-bar');
      if (bar && bar.classList) bar.classList.add('has-local-video');
      applyQualityToSender();
      sendEvent('switch-video', { on: true });
      showCallBar(currentStatusText(), 'active');
    }).catch(function (err) {
      showCallBar(mediaErrorText(err), 'active');
    });
  }
  function requestVideoSwitch() {
    if (callState.kind === 'video') { applyVideoSwitch(false); return; }
    // WhatsApp asks first: the peer can decline and stay voice.
    sendEvent('video-request');
    showCallBar(CS.videoRequestSent, 'active');
  }
  // ---- flip camera (front, never in the sheet) ----
  // Phone: toggle facingMode user/environment. Desktop (no
  // facingMode, several webcams): cycle videoinput devices and
  // remember the pick. The sender track is replaced in place
  // (replaceTrack, no renegotiation); an active effect pipeline
  // is rebuilt on the new camera so blur/filters keep working.
  function nextFacing(facing) {
    return facing === 'environment' ? 'user' : 'environment';
  }
  function mirrorTransform(facing) {
    // Only the front camera preview is mirrored; the back
    // camera must read correctly. 'none', not '': clearing the
    // inline style would let the stylesheet mirror it again.
    return facing === 'environment' ? 'none' : 'scaleX(-1)';
  }
  function cycleDeviceId(devices, currentId) {
    var ids = [];
    (devices || []).forEach(function (d) {
      if (d && d.kind === 'videoinput' && d.deviceId
        && ids.indexOf(d.deviceId) < 0) ids.push(d.deviceId);
    });
    if (ids.length < 2) return null;
    var idx = ids.indexOf(currentId);
    return ids[(idx + 1) % ids.length];
  }
  function trackSettings(track) {
    try {
      return (track && track.getSettings && track.getSettings()) || {};
    } catch (e) { return {}; }
  }
  function syncFacingFromTrack(track) {
    var facing = trackSettings(track).facingMode;
    if (facing === 'user' || facing === 'environment') {
      callState.facing = facing;
    }
  }
  function applyLocalMirror() {
    var local = callEl('glc-call-local');
    if (local && local.style) {
      local.style.transform = mirrorTransform(callState.facing);
    }
  }
  function flipNotice(text) {
    var prevText = callState.lastStatusText;
    var prevMode = callState.lastMode;
    var mode = callState.phase === 'ringing-in' ? 'incoming' : 'active';
    showCallBar(text, mode);
    setTimeout(function () {
      if (callState.lastStatusText === text
        && callState.phase !== 'idle') {
        showCallBar(prevText || currentStatusText(), prevMode || mode);
      }
    }, 3500);
  }
  // Try, in order: exact facingMode (phones), next videoinput
  // device (desktop webcams), then a loose facingMode request
  // that is only accepted if it really is a different camera —
  // a single-camera device gets an honest message, never a
  // fake flip that keeps showing the same lens.
  function acquireFlipTrack(next, currentTrack) {
    var md = navigator.mediaDevices;
    var current = trackSettings(currentTrack);
    var attempts = [];
    function facingAttempt(exact) {
      return function () {
        var c = videoConstraints();
        delete c.deviceId;
        c.facingMode = exact ? { exact: next } : next;
        return md.getUserMedia({ audio: false, video: c })
          .then(function (stream) {
            var track = stream.getVideoTracks()[0];
            if (!track) throw { name: 'NotFoundError' };
            var got = trackSettings(track);
            if (!exact && current.deviceId && got.deviceId
              && got.deviceId === current.deviceId
              && got.facingMode !== next) {
              track.stop();
              throw { name: 'OverconstrainedError' };
            }
            return { stream: stream, track: track, via: 'facing' };
          });
      };
    }
    function deviceAttempt() {
      if (!md.enumerateDevices) {
        return Promise.reject({ name: 'NotFoundError' });
      }
      return md.enumerateDevices().then(function (devices) {
        var id = cycleDeviceId(devices,
          current.deviceId || callState.cameraDeviceId || '');
        if (!id) throw { name: 'NotFoundError' };
        var c = videoConstraints();
        delete c.facingMode;
        c.deviceId = { exact: id };
        return md.getUserMedia({ audio: false, video: c })
          .then(function (stream) {
            var track = stream.getVideoTracks()[0];
            if (!track) throw { name: 'NotFoundError' };
            return { stream: stream, track: track, via: 'device' };
          });
      });
    }
    if (current.facingMode || !md.enumerateDevices) {
      attempts.push(facingAttempt(true));
    }
    attempts.push(deviceAttempt);
    if (!current.facingMode && md.enumerateDevices) {
      attempts.push(facingAttempt(true));
    }
    attempts.push(facingAttempt(false));
    var chain = Promise.reject({ name: 'NotFoundError' });
    attempts.forEach(function (attempt) {
      chain = chain.catch(function () { return attempt(); });
    });
    return chain;
  }
  function flipCamera() {
    if (callState.sharing || callState.flipBusy) return;
    if (!navigator.mediaDevices
      || !navigator.mediaDevices.getUserMedia) return;
    var incoming = callState.phase === 'ringing-in';
    var stream = incoming ? callState.previewStream : callState.stream;
    var old = stream ? stream.getVideoTracks()[0] : null;
    if (!old) {
      // No live camera yet (incoming preview off, or outgoing
      // still connecting): flip just chooses which camera the
      // call starts with.
      if (callState.kind !== 'video') return;
      callState.facing = nextFacing(callState.facing);
      callState.cameraDeviceId = '';
      savePref('cameraDeviceId', '');
      applyLocalMirror();
      renderExtraCallUi(uiPhase(callState.lastMode));
      return;
    }
    if (!incoming && callState.kind !== 'video') return;
    var next = nextFacing(callState.facing);
    callState.flipBusy = true;
    renderExtraCallUi(uiPhase(callState.lastMode));
    acquireFlipTrack(next, old).then(function (got) {
      var track = got.track;
      var settings = trackSettings(track);
      track.enabled = old.enabled;
      if (settings.facingMode === 'user'
        || settings.facingMode === 'environment') {
        callState.facing = settings.facingMode;
      } else if (got.via === 'facing') {
        callState.facing = next;
      }
      if (got.via === 'device' && settings.deviceId) {
        callState.cameraDeviceId = settings.deviceId;
        savePref('cameraDeviceId', settings.deviceId);
      } else {
        callState.cameraDeviceId = '';
        savePref('cameraDeviceId', '');
      }
      stream.removeTrack(old);
      stream.addTrack(track);
      old.stop();
      if (!incoming) {
        if (callState.effect !== 'none') {
          // Rebuild the effect pipeline on the NEW camera —
          // the old canvas stream was fed by the stopped track.
          applyEffect(callState.effect);
        } else {
          var sender = videoSender();
          if (sender && sender.replaceTrack) {
            sender.replaceTrack(track).catch(function () {});
          }
        }
      }
      var local = callEl('glc-call-local');
      if (local) {
        local.srcObject = stream;
        applyLocalMirror();
        playEl(local);
      }
    }).catch(function (err) {
      var name = err && err.name;
      flipNotice(name === 'NotAllowedError' || name === 'SecurityError'
        || name === 'NotReadableError' || name === 'AbortError'
        ? mediaErrorText(err) : CS.noSecondCamera);
    }).then(function () {
      callState.flipBusy = false;
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
  }
  // ---- effects (honest canvas approximation) ----
  // No ML person-segmentation without a dependency, so blur /
  // backgrounds keep a feathered centre region sharp over a
  // blurred or gradient frame. Filters / low-light / touch-up
  // are real canvas filters. Guarded: small canvas, frame-time
  // watchdog that turns effects off on a struggling device.
  var effectState = null;
  function effectTrack() {
    return effectState && effectState.stream
      ? effectState.stream.getVideoTracks()[0] : null;
  }
  function stopEffects() {
    if (!effectState) return;
    if (effectState.raf) cancelAnimationFrame(effectState.raf);
    if (effectState.stream) {
      effectState.stream.getTracks().forEach(function (t) { t.stop(); });
    }
    effectState = null;
  }
  function applyEffect(name) {
    callState.effect = CALL_EFFECTS.indexOf(name) >= 0 ? name : 'none';
    savePref('effect', callState.effect);
    var camTrack = callState.stream
      ? callState.stream.getVideoTracks()[0] : null;
    var sender = videoSender();
    if (callState.effect === 'none' || !camTrack) {
      stopEffects();
      if (sender && sender.replaceTrack && camTrack) {
        sender.replaceTrack(camTrack).catch(function () {});
      }
      renderExtraCallUi(uiPhase(callState.lastMode));
      return;
    }
    try {
      var video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = new MediaStream([camTrack]);
      playEl(video);
      var canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      var ctx = canvas.getContext('2d');
      var stream = canvas.captureStream(24);
      stopEffects();
      effectState = {
        video: video, canvas: canvas, ctx: ctx, stream: stream,
        raf: 0, slowFrames: 0, lastAt: 0,
      };
      if (sender && sender.replaceTrack) {
        sender.replaceTrack(stream.getVideoTracks()[0]).catch(function () {});
      }
      var draw = function (now) {
        if (!effectState) return;
        var started = (typeof performance !== 'undefined'
          && performance.now) ? performance.now() : now;
        drawEffectFrame();
        var took = ((typeof performance !== 'undefined'
          && performance.now) ? performance.now() : now) - started;
        // Performance guard: sustained slow frames = effects off,
        // plain camera back, honest note to the user.
        if (took > 45) effectState.slowFrames += 1;
        else effectState.slowFrames = Math.max(0, effectState.slowFrames - 1);
        if (effectState.slowFrames > 90) {
          applyEffect('none');
          showCallBar(CS.effectsTooSlow, 'active');
          return;
        }
        effectState.raf = requestAnimationFrame(draw);
      };
      effectState.raf = requestAnimationFrame(draw);
    } catch (e) {
      callState.effect = 'none';
      showCallBar(CS.effectsUnsupported, 'active');
    }
    renderExtraCallUi(uiPhase(callState.lastMode));
  }
  function drawEffectFrame() {
    var s = effectState;
    if (!s) return;
    var ctx = s.ctx;
    var w = s.canvas.width;
    var h = s.canvas.height;
    var effect = callState.effect;
    ctx.save();
    ctx.filter = 'none';
    if (effect === 'blur' || effect.indexOf('bg-') === 0) {
      if (effect === 'blur') {
        ctx.filter = 'blur(18px) brightness(.92)';
        ctx.drawImage(s.video, -30, -30, w + 60, h + 60);
      } else {
        var grad = ctx.createLinearGradient(0, 0, w, h);
        if (effect === 'bg-teal') { grad.addColorStop(0, '#075e54'); grad.addColorStop(1, '#128c7e'); }
        else if (effect === 'bg-sunset') { grad.addColorStop(0, '#7c2d12'); grad.addColorStop(1, '#f59e0b'); }
        else { grad.addColorStop(0, '#0b1026'); grad.addColorStop(1, '#1e3a5f'); }
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
      }
      // Sharp feathered centre (approximation, not segmentation).
      ctx.filter = 'none';
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, w * 0.30, h * 0.46, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(s.video, 0, 0, w, h);
    } else if (effect === 'warm') {
      ctx.filter = 'sepia(.35) saturate(1.25) brightness(1.05)';
      ctx.drawImage(s.video, 0, 0, w, h);
    } else if (effect === 'mono') {
      ctx.filter = 'grayscale(1) contrast(1.08)';
      ctx.drawImage(s.video, 0, 0, w, h);
    } else if (effect === 'vivid') {
      ctx.filter = 'saturate(1.55) contrast(1.12)';
      ctx.drawImage(s.video, 0, 0, w, h);
    } else if (effect === 'low-light') {
      ctx.filter = 'brightness(1.45) contrast(1.05) saturate(1.1)';
      ctx.drawImage(s.video, 0, 0, w, h);
    } else if (effect === 'touch-up') {
      ctx.drawImage(s.video, 0, 0, w, h);
      ctx.globalAlpha = 0.35;
      ctx.filter = 'blur(6px) brightness(1.06)';
      ctx.drawImage(s.video, 0, 0, w, h);
      ctx.globalAlpha = 1;
    } else {
      ctx.drawImage(s.video, 0, 0, w, h);
    }
    ctx.restore();
  }
  // ---- quality / stats ----
  function classifyCallQuality(stats) {
    var rtt = Number(stats.rttMs) || 0;
    var jitter = Number(stats.jitterMs) || 0;
    var loss = Number(stats.lossPct) || 0;
    if (rtt > 400 || jitter > 60 || loss > 8) return 'poor';
    if (rtt > 180 || jitter > 30 || loss > 3) return 'good';
    return 'excellent';
  }
  function applyQualityToSender() {
    try {
      var sender = videoSender();
      if (!sender || !sender.getParameters || !sender.setParameters) return;
      var quality = localPref('quality', '')
        || callSetting('quality', 'auto');
      var params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = quality === 'hd' ? 2500000
        : quality === 'data-saver' ? 350000 : 1200000;
      params.encodings[0].scaleResolutionDownBy =
        quality === 'data-saver' ? 2 : 1;
      sender.setParameters(params).catch(function () {});
    } catch (e) { /* sender params are best-effort */ }
  }
  function startStatsMonitor() {
    stopStatsMonitor();
    var lastLost = 0;
    var lastReceived = 0;
    callState.statsTimer = setInterval(function () {
      if (!callState.pc || !callState.pc.getStats
        || callState.phase !== 'connected') return;
      callState.pc.getStats().then(function (report) {
        var rttMs = 0;
        var jitterMs = 0;
        var lost = 0;
        var received = 0;
        report.forEach(function (stat) {
          if (stat.type === 'candidate-pair'
            && (stat.nominated || stat.state === 'succeeded')
            && stat.currentRoundTripTime != null) {
            rttMs = stat.currentRoundTripTime * 1000;
          }
          if (stat.type === 'inbound-rtp' && stat.kind === 'audio') {
            if (stat.jitter != null) jitterMs = stat.jitter * 1000;
            lost = stat.packetsLost || 0;
            received = stat.packetsReceived || 0;
          }
        });
        var dLost = Math.max(0, lost - lastLost);
        var dReceived = Math.max(0, received - lastReceived);
        lastLost = lost;
        lastReceived = received;
        var lossPct = (dLost + dReceived) > 0
          ? (dLost / (dLost + dReceived)) * 100 : 0;
        var level = classifyCallQuality({
          rttMs: rttMs, jitterMs: jitterMs, lossPct: lossPct,
        });
        if (level !== callState.qualityLevel) {
          callState.qualityLevel = level;
          if (level !== 'poor') callState.poorDismissed = false;
          sendEvent('quality', { level: level });
          renderExtraCallUi(uiPhase(callState.lastMode));
        }
      }).catch(function () {});
    }, 3000);
  }
  function stopStatsMonitor() {
    if (callState.statsTimer) {
      clearInterval(callState.statsTimer);
      callState.statsTimer = null;
    }
  }
  // ---- more panel: output, volume, quality, ringtone, audio
  // processing, effects, participants, history ----
  function renderMorePanel() {
    var panel = callEl('glc-call-x-morepanel');
    if (!panel) return;
    panel.innerHTML = '';
    function add(html) {
      var div = document.createElement('div');
      div.innerHTML = html;
      panel.appendChild(div);
      return div;
    }
    if (callState.peopleOpen) {
      var people = add('<b></b><div id="glc-call-x-peoplelist"></div>');
      people.querySelector('b').textContent = CS.participants;
      var list = people.querySelector('#glc-call-x-peoplelist');
      [
        { name: CS.you, muted: callState.muted, hand: callState.myHand },
        { name: peerName(), muted: callState.peerMuted, hand: callState.peerHand },
      ].forEach(function (person) {
        var rowEl = document.createElement('div');
        rowEl.textContent = person.name
          + (person.hand ? ' · ' + CS.raiseHand : '')
          + (person.muted ? ' · ' + CS.mutedLabel : '');
        list.appendChild(rowEl);
      });
      var pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'glc-call-xbtn';
      pinBtn.textContent = callState.pinned === 'self'
        ? CS.pinPeer : CS.pinSelf;
      pinBtn.addEventListener('click', function () {
        callState.pinned = callState.pinned === 'self' ? 'peer' : 'self';
        var bar = callEl('glc-call-bar');
        if (bar && bar.classList) {
          bar.classList.toggle('glc-call-pin-self',
            callState.pinned === 'self');
        }
        renderMorePanel();
      });
      panel.appendChild(pinBtn);
    }
    if (callState.historyOpen) {
      var hist = add('<b></b><div class="glc-call-xhist" id="glc-call-x-histlist"></div>');
      hist.querySelector('b').textContent = CS.callHistory;
      renderHistoryList(hist.querySelector('#glc-call-x-histlist'));
    }
    if (callState.phase === 'idle') return;
    var out = add('<label><span></span><select id="glc-call-x-output"></select></label>'
      + '<div class="hint" id="glc-call-x-bthint"></div>');
    out.querySelector('label span').textContent = CS.speakerOutput;
    out.querySelector('#glc-call-x-bthint').textContent = CS.bluetoothHint;
    fillOutputDevices(out.querySelector('#glc-call-x-output'));
    var vol = add('<label><span></span>'
      + '<input type="range" id="glc-call-x-volume" min="0" max="100" step="5"></label>');
    vol.querySelector('label span').textContent = CS.volume;
    var volInput = vol.querySelector('#glc-call-x-volume');
    volInput.value = String(Math.round((callState.volume == null
      ? 1 : callState.volume) * 100));
    volInput.addEventListener('input', function () {
      callState.volume = Number(volInput.value) / 100;
      var remote = callEl('glc-call-remote');
      if (remote) remote.volume = callState.volume;
    });
    var quality = add('<label><span></span><select id="glc-call-x-qualitysel">'
      + '<option value="auto"></option><option value="hd">HD</option>'
      + '<option value="data-saver"></option></select></label>');
    quality.querySelector('label span').textContent = CS.videoQuality;
    var qSel = quality.querySelector('#glc-call-x-qualitysel');
    qSel.children[0].textContent = CS.qualityAuto;
    qSel.children[2].textContent = CS.qualityDataSaver;
    qSel.value = localPref('quality', '') || callSetting('quality', 'auto');
    qSel.addEventListener('change', function () {
      savePref('quality', qSel.value);
      applyQualityToSender();
    });
    var ring = add('<label><span></span><select id="glc-call-x-ringtone">'
      + CALL_RINGTONES.map(function (r) {
        return '<option value="' + r + '"></option>';
      }).join('') + '</select></label>');
    ring.querySelector('label span').textContent = CS.ringtone;
    var rSel = ring.querySelector('#glc-call-x-ringtone');
    Array.prototype.forEach.call(rSel.children, function (opt) {
      opt.textContent = CS['ringtone_' + opt.value];
    });
    rSel.value = ringtoneChoice();
    var ringPreviewBtn = document.createElement('button');
    ringPreviewBtn.type = 'button';
    ringPreviewBtn.id = 'glc-call-x-ringtone-preview';
    ringPreviewBtn.textContent = CS.ringtone_preview;
    ringPreviewBtn.setAttribute('aria-pressed', 'false');
    ring.appendChild(ringPreviewBtn);
    var ringPreviewing = false;
    function setRingPreview(on) {
      ringPreviewing = on;
      ringPreviewBtn.textContent = on ? CS.ringtone_stop : CS.ringtone_preview;
      ringPreviewBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (!on) stopRingtonePreview();
    }
    ringPreviewBtn.addEventListener('click', function () {
      if (ringPreviewing) { setRingPreview(false); return; }
      if (rSel.value === 'none') return;
      setRingPreview(true);
      playRingtoneOnce(rSel.value, true);
      ringtonePreviewTimer = setInterval(function () {
        playRingtoneOnce(rSel.value, true);
      }, 2600);
    });
    rSel.addEventListener('change', function () {
      savePref('ringtone', rSel.value);
      // Changing the ringtone stops any preview (Play hears the new one).
      if (ringPreviewing) setRingPreview(false);
    });
    var audio = add('<b></b>');
    audio.querySelector('b').textContent = CS.audioProcessing;
    [['noise', CS.noiseSuppression, 'noiseSuppression'],
     ['echo', CS.echoCancellation, 'echoCancellation'],
     ['gain', CS.autoGain, 'autoGain']].forEach(function (cfg) {
      var label = document.createElement('label');
      var box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = audioConstraints()[
        cfg[0] === 'noise' ? 'noiseSuppression'
          : cfg[0] === 'echo' ? 'echoCancellation' : 'autoGainControl'];
      box.addEventListener('change', function () {
        callState.audioPrefs = callState.audioPrefs || {};
        callState.audioPrefs[cfg[0]] = box.checked;
        savePref('audio-' + cfg[0], box.checked);
        var track = callState.stream
          ? callState.stream.getAudioTracks()[0] : null;
        if (track && track.applyConstraints) {
          track.applyConstraints(audioConstraints()).catch(function () {});
        }
      });
      label.appendChild(box);
      label.appendChild(document.createTextNode(' ' + cfg[1]));
      panel.appendChild(label);
    });
    if (callState.kind === 'video' && callSetting('effectsEnabled', true)) {
      var fx = add('<label><span></span><select id="glc-call-x-effectsel">'
        + CALL_EFFECTS.map(function (name) {
          return '<option value="' + name + '"></option>';
        }).join('') + '</select></label><div class="hint"></div>');
      fx.querySelector('label span').textContent = CS.effects;
      fx.querySelector('.hint').textContent = CS.effectsNote;
      var fxSel = fx.querySelector('#glc-call-x-effectsel');
      Array.prototype.forEach.call(fxSel.children, function (opt) {
        opt.textContent = CS['effect_' + opt.value.replace(/-/g, '_')];
      });
      fxSel.value = callState.effect || 'none';
      fxSel.addEventListener('change', function () {
        applyEffect(fxSel.value);
      });
    }
  }
  function fillOutputDevices(select) {
    if (!select) return;
    var remote = callEl('glc-call-remote');
    var supported = remote && typeof remote.setSinkId === 'function'
      && navigator.mediaDevices
      && navigator.mediaDevices.enumerateDevices;
    select.innerHTML = '';
    var def = document.createElement('option');
    def.value = '';
    def.textContent = CS.defaultOutput;
    select.appendChild(def);
    if (!supported) {
      select.disabled = true;
      var note = document.createElement('option');
      note.textContent = CS.outputUnsupported;
      select.appendChild(note);
      return;
    }
    navigator.mediaDevices.enumerateDevices().then(function (devices) {
      devices.filter(function (d) { return d.kind === 'audiooutput'; })
        .forEach(function (device, index) {
          var opt = document.createElement('option');
          opt.value = device.deviceId;
          opt.textContent = device.label
            || (CS.speakerOutput + ' ' + (index + 1));
          select.appendChild(opt);
        });
      select.value = callState.outputId || '';
    }).catch(function () {});
    select.addEventListener('change', function () {
      callState.outputId = select.value;
      savePref('output', select.value);
      var el = callEl('glc-call-remote');
      if (el && el.setSinkId) {
        el.setSinkId(select.value).catch(function () {
          showCallBar(CS.outputUnsupported, 'active');
        });
      }
    });
  }
  function renderHistoryList(list) {
    if (!list) return;
    list.innerHTML = '';
    var rows = callState.history || [];
    if (!rows.length) {
      list.textContent = CS.noCallHistory;
      return;
    }
    rows.forEach(function (row) {
      var div = document.createElement('div');
      var label = document.createElement('span');
      var when = row.startedAt
        ? new Date(row.startedAt).toLocaleString() : '';
      label.textContent = kindLabel(row.kind) + ' ' + CS.call + ' · '
        + (row.missed ? CS.missedShort + ' · ' : '')
        + (row.customerName || row.startedByName || peerName())
        + ' · ' + when
        + (row.durationSeconds
          ? ' · ' + fmtClock(row.durationSeconds) : '');
      div.appendChild(label);
      var back = document.createElement('button');
      back.type = 'button';
      back.textContent = CS.callBack;
      back.addEventListener('click', function () {
        callState.historyOpen = false;
        callState.moreOpen = false;
        startCall(row.kind === 'video' ? 'video' : 'voice');
      });
      div.appendChild(back);
      list.appendChild(div);
    });
  }
  function loadCallHistory() {
    return callApi('/history').then(function (data) {
      callState.history = (data && data.history) || [];
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
  }
  // ---- pre-join preview (own camera, before Accept) ----
  function togglePreview() {
    if (callState.previewStream) {
      callState.previewStream.getTracks().forEach(function (t) { t.stop(); });
      callState.previewStream = null;
      var localOff = callEl('glc-call-local');
      if (localOff) { localOff.srcObject = null; localOff.hidden = true; }
      var barOff = callEl('glc-call-bar');
      if (barOff && barOff.classList && callState.phase === 'ringing-in') {
        barOff.classList.remove('has-local-video');
      }
      renderExtraCallUi('incoming');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCallBar(CS.unsupported, 'incoming');
      return;
    }
    navigator.mediaDevices.getUserMedia({
      audio: audioConstraints(),
      video: callState.kind === 'video' ? videoConstraints() : false,
    }).then(function (stream) {
      callState.previewStream = stream;
      var local = callEl('glc-call-local');
      if (local && stream.getVideoTracks().length) {
        syncFacingFromTrack(stream.getVideoTracks()[0]);
        local.srcObject = stream;
        local.muted = true;
        local.hidden = false;
        applyLocalMirror();
        var barOn = callEl('glc-call-bar');
        if (barOn && barOn.classList) {
          barOn.classList.add('has-local-video');
        }
        playEl(local);
      }
      renderExtraCallUi('incoming');
    }).catch(function (err) {
      showCallBar(mediaErrorText(err), 'incoming');
    });
  }
  function wireExtraCallUi() {
    function closeSheet() { callState.moreOpen = false; }
    function on(id, fn) {
      var el = callEl(id);
      if (el && el.addEventListener) el.addEventListener('click', fn);
    }
    on('glc-call-x-premute', function () {
      callState.preMute = !callState.preMute;
      renderExtraCallUi('incoming');
    });
    on('glc-call-x-precam', function () {
      callState.preCamOff = !callState.preCamOff;
      renderExtraCallUi('incoming');
    });
    on('glc-call-x-preview', togglePreview);
    // WhatsApp-style incoming Message: decline, open the thread.
    on('glc-call-x-inmessage', function () {
      endCall('reject');
      if (callCfg.onMessage) callCfg.onMessage();
    });
    on('glc-call-x-switch', requestVideoSwitch);
    var flipBtn = callEl('glc-call-x-flip');
    if (flipBtn && !flipBtn._glcFlipWired) {
      flipBtn._glcFlipWired = true;
      on('glc-call-x-flip', function () { flipCamera(); });
    }
    on('glc-call-x-preflip', function () { flipCamera(); });
    on('glc-call-x-effects', function () {
      callState.moreOpen = true;
      callState.peopleOpen = false;
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
    on('glc-call-x-react', function () {
      closeSheet();
      callState.reactOpen = !callState.reactOpen;
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
    on('glc-call-x-hand', function () {
      closeSheet();
      callState.myHand = !callState.myHand;
      sendEvent('hand', { raised: callState.myHand });
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
    on('glc-call-x-chat', function () {
      closeSheet();
      callState.chatOpen = !callState.chatOpen;
      if (callState.chatOpen) callState.unreadChat = 0;
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
    on('glc-call-x-chatsend', sendCallChat);
    var chatInput = callEl('glc-call-x-chatinput');
    if (chatInput && chatInput.addEventListener) {
      chatInput.addEventListener('keydown', function (ev) {
        if (ev && ev.key === 'Enter') sendCallChat();
      });
    }
    on('glc-call-x-hold', function () {
      closeSheet(); toggleHold();
    });
    on('glc-call-x-people', function () {
      callState.peopleOpen = !callState.peopleOpen;
      callState.moreOpen = callState.peopleOpen;
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
    on('glc-call-x-add', function () {
      closeSheet();
      if (callCfg.onAddParticipant) {
        callCfg.onAddParticipant(callState.call);
      }
    });
    on('glc-call-x-more', function () {
      callState.moreOpen = !callState.moreOpen;
      if (!callState.moreOpen) callState.peopleOpen = false;
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
    on('glc-call-x-callback', function () {
      var kind = callState.endedInfo && callState.endedInfo.kind;
      callState.endedInfo = null;
      startCall(kind === 'video' ? 'video' : 'voice');
    });
    on('glc-call-x-voicenote', function () {
      // One tap to a voice/video note after a missed call: the
      // host (widget/console) opens its recorder/composer.
      if (callCfg.onVoiceNote) callCfg.onVoiceNote();
      else if (callCfg.onMessage) callCfg.onMessage();
    });
    on('glc-call-x-message', function () {
      if (callCfg.onMessage) callCfg.onMessage();
    });
    on('glc-call-x-history', function () {
      callState.historyOpen = !callState.historyOpen;
      callState.moreOpen = callState.historyOpen;
      if (callState.historyOpen) loadCallHistory();
      renderExtraCallUi(uiPhase(callState.lastMode));
    });
  }
  function handleCallEvent(ev) {
    if (!ev || !ev.name) return;
    if (ev.name === 'reaction') {
      showReaction(ev.emoji, false);
    } else if (ev.name === 'hand') {
      callState.peerHand = !!ev.raised;
      if (ev.raised) showCallBar(CS.peerRaisedHand, 'active');
    } else if (ev.name === 'chat') {
      appendCallChat(ev.text || '', false);
      if (!callState.chatOpen) callState.unreadChat += 1;
    } else if (ev.name === 'message') {
      showCallBar(ev.text || '', 'active');
    } else if (ev.name === 'mute-state') {
      callState.peerMuted = !!ev.muted;
    } else if (ev.name === 'cam-state') {
      callState.peerCamOff = !!ev.camOff;
    } else if (ev.name === 'hold') {
      callState.peerHold = !!ev.on;
      showCallBar(ev.on ? CS.peerOnHold : currentStatusText(), 'active');
    } else if (ev.name === 'video-request') {
      callState.videoRequested = true;
    } else if (ev.name === 'video-accept') {
      applyVideoSwitch(true);
    } else if (ev.name === 'video-decline') {
      showCallBar(CS.videoDeclined, 'active');
    } else if (ev.name === 'switch-video') {
      callState.peerCamOff = !ev.on;
      if (ev.on) callState.kind = 'video';
      showCallBar(currentStatusText(), 'active');
    } else if (ev.name === 'share-state') {
      callState.peerSharing = !!ev.sharing;
    } else if (ev.name === 'quality') {
      callState.peerQuality = ev.level;
    }
    renderExtraCallUi(uiPhase(callState.lastMode));
  }
  function resetExtraCallState() {
    stopIncomingAlerts();
    stopStatsMonitor();
    stopEffects();
    if (callState.previewStream) {
      callState.previewStream.getTracks().forEach(function (t) { t.stop(); });
      callState.previewStream = null;
    }
    callState.peerMuted = false;
    callState.peerCamOff = false;
    callState.peerHand = false;
    callState.peerHold = false;
    callState.peerSharing = false;
    callState.myHand = false;
    callState.onHold = false;
    callState.reactOpen = false;
    callState.chatOpen = false;
    callState.moreOpen = false;
    callState.peopleOpen = false;
    callState.unreadChat = 0;
    callState.videoRequested = false;
    callState.qualityLevel = '';
    callState.poorDismissed = false;
    callState.waitingCalls = [];
    callState.waitingShownId = 0;
    callState.preMute = false;
    callState.preCamOff = false;
    callState.incomingSilent = false;
  }
// ==== GLC CALL CLIENT END ====

  loadConfig();
  refresh();
  if (window.location.hash === '#glc-chat') {
    setOpen(true);
    showThread();
  }
  reportVisitor();
  fireApiEvent('onLoad');

  window.GoinceLiveChat = { refresh: refresh, send: send, checkPresence: checkPresence, loadConfig: loadConfig, loadContext: loadContext, maybePushContext: maybePushContext, applyAccountIdentity: applyAccountIdentity, endChat: endChat, startNewChat: startNewChat, reportCurrentPage: reportCurrentPage, playWidgetSound: playWidgetSound, reportVisitor: reportVisitor, applyWidgetAppearance: applyWidgetAppearance, resetVisitorSession: resetVisitorSession, isStaleSessionError: isStaleSessionError, getIdentifier: function () { return identifier; } };
})();
