// Live-chat improvements (feat/chat-improvements).
//
// Pure, dependency-free helpers for the additions that sit on top of
// the existing tawk.to-parity system — no external AI, no API key:
//   - canned/shortcut variables: {{customer_name}}, {{agent_name}},
//     {{order_id}}, {{customer_phone}}, {{customer_email}},
//     {{shop_name}}, {{delivery_inside}}, {{delivery_outside}}
//     (the old single-brace {name} forms keep working in
//     lib/chat-config.js, which delegates the double-brace forms
//     here so every surface expands them the same way);
//   - smart reply suggestions for the agent: the bot's own answer
//     (live shop knowledge / FAQ) plus scored canned replies and
//     Knowledge Base articles, de-duplicated, one-click insert —
//     the agent always reviews before sending, nothing auto-sends;
//   - queue position + honest estimated wait for a customer who is
//     waiting for a human (position from real waiting chats; the
//     estimate is a plain range, never a promise);
//   - callback request validation (offline/busy -> ticket + task);
//   - CSAT reason chips (fixed keys, Bangla labels for the widget,
//     English labels for Reports) + reason/comment counts;
//   - rule-based chat summary (topic, outcome, duration, counts)
//     for the thread / History — derived only from stored rows.
// Server.js owns DB, auth, rate limits and rendering.
'use strict';

function cleanText(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max || 500);
}

// ---------- variables ----------
const VARIABLE_NAMES = [
  'customer_name', 'agent_name', 'order_id', 'customer_phone',
  'customer_email', 'shop_name', 'delivery_inside', 'delivery_outside',
];

// vars: { customerName, agentName, orderId, customerPhone,
// customerEmail, shopName, deliveryInside, deliveryOutside }
// Unknown values never invent data: a missing customer name reads
// "there" (same as {name} today), a missing order id / phone /
// email becomes a plain bracketed prompt the agent can see and fix
// before sending, and an unknown delivery charge becomes the same
// honest phrase the single-brace form uses. Unknown {{...}} names
// are left exactly as typed so a typo is visible, not silent.
function expandVariables(text, vars) {
  const v = vars || {};
  const money = (n) => (n === null || n === undefined || n === ''
    ? 'the delivery charge shown at checkout'
    : '৳' + String(n));
  const values = {
    customer_name: v.customerName && v.customerName !== 'Guest'
      ? String(v.customerName) : 'there',
    agent_name: cleanText(v.agentName, 120) || '[agent name]',
    order_id: v.orderId ? String(v.orderId).replace(/^#/, '') : '[order number]',
    customer_phone: cleanText(v.customerPhone, 32) || '[customer phone]',
    customer_email: cleanText(v.customerEmail, 254) || '[customer email]',
    shop_name: cleanText(v.shopName, 80) || 'Goince',
    delivery_inside: money(v.deliveryInside),
    delivery_outside: money(v.deliveryOutside),
  };
  return String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, name) => {
    const key = String(name).toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole;
  });
}

// Latest order id mentioned in the thread / shop context, for
// {{order_id}}. Only a real number the customer or the shop
// context already gave us — never guessed.
function latestOrderId(messages, shopContext) {
  const orders = shopContext && Array.isArray(shopContext.orders)
    ? shopContext.orders : [];
  for (const o of orders) {
    const id = o && (o.id || o.orderId || o.order_id);
    if (id && /^\d+$/.test(String(id))) return String(id);
  }
  const rows = Array.isArray(messages) ? [...messages].reverse() : [];
  for (const m of rows) {
    const text = String((m && m.message) || '');
    const hit = text.match(/(?:order|অর্ডার)\s*#?\s*(\d{2,})/i)
      || text.match(/#(\d{2,})/);
    if (hit) return hit[1];
  }
  return null;
}

// ---------- smart reply suggestions ----------
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
function normalize(text) {
  return String(text || '').toLowerCase()
    .replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)))
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
const STOP = new Set([
  'the', 'a', 'an', 'is', 'are', 'what', 'how', 'much', 'many', 'do',
  'does', 'you', 'your', 'i', 'me', 'my', 'we', 'please', 'can',
  'could', 'will', 'want', 'need', 'for', 'of', 'to', 'in', 'on',
  'and', 'or', 'this', 'that', 'it', 'there', 'any', 'have', 'hi',
  'hello', 'thanks', 'thank', 'ok', 'yes', 'no', 'koto', 'ki', 'er',
  'ache', 'ase', 'hobe', 'chai', 'lagbe', 'bolen', 'janaben',
  'কি', 'কী', 'এর', 'আছে', 'হবে', 'কত', 'আমাকে', 'বলুন', 'চাই',
]);
function contentTokens(text) {
  return [...new Set(normalize(text).split(' ')
    .filter((t) => t.length > 1 && !STOP.has(t)))];
}
// Overlap score of a candidate's searchable text against the
// customer's words. Title hits weigh double. Zero = no real match,
// so unrelated canned replies never clutter the suggestions.
function overlapScore(queryTokens, title, body) {
  if (!queryTokens.length) return 0;
  const titleTokens = new Set(contentTokens(title));
  const bodyTokens = new Set(contentTokens(body));
  let score = 0;
  for (const t of queryTokens) {
    if (titleTokens.has(t)) score += 2;
    else if (bodyTokens.has(t)) score += 1;
  }
  return score;
}

// buildSuggestions({ customerText, botAnswer, canned, kbArticles,
// faqs, limit }) -> [{ source, title, text, score }]
// botAnswer: { answered, intent, text } from lib/chat-auto-reply
// (already Bangla, from live data) — ranked first when it answered.
// Canned/KB/FAQ rows must arrive variable-expanded by the caller.
function buildSuggestions(input) {
  const opts = input || {};
  const limit = Math.min(6, Math.max(1, Number(opts.limit) || 4));
  const query = contentTokens(opts.customerText || '');
  const out = [];
  const seen = new Set();
  const push = (source, title, text, score) => {
    const clean = cleanText(text, 2000);
    if (!clean) return;
    const key = normalize(clean).slice(0, 160);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ source, title: cleanText(title, 120) || source, text: clean, score });
  };
  const bot = opts.botAnswer;
  if (bot && bot.answered && bot.text && !bot.escalate) {
    push('auto-reply', 'Auto reply answer', bot.text, 100);
  }
  const scored = [];
  for (const c of opts.canned || []) {
    const score = overlapScore(query, [c.title, c.shortcut, c.category].filter(Boolean).join(' '), c.body);
    if (score > 0) scored.push({ source: 'saved-reply', title: c.title || 'Saved reply', text: c.body, score });
  }
  for (const a of opts.kbArticles || []) {
    const score = overlapScore(query, [a.title, a.category].filter(Boolean).join(' '), a.body);
    if (score > 0) scored.push({ source: 'knowledge-base', title: a.title || 'Help article', text: a.body, score });
  }
  for (const f of opts.faqs || []) {
    const score = overlapScore(query, f.question, f.answer);
    if (score > 0) scored.push({ source: 'faq', title: f.question || 'FAQ', text: f.answer, score });
  }
  scored.sort((a, b) => b.score - a.score);
  for (const s of scored) push(s.source, s.title, s.text, s.score);
  return out.slice(0, limit);
}

// ---------- queue position + estimated wait ----------
// waiting: conversations waiting for a human, oldest first (the
// caller filters to open + unjoined + needs-human). Position is
// 1-based among them; a chat not in the list is not queued.
// The estimate is deliberately a coarse range from position and
// how many agents look available — labelled an estimate in the
// widget, never a promise.
function queueState(waiting, conversationId, agentsAvailable) {
  const rows = Array.isArray(waiting) ? waiting : [];
  const idx = rows.findIndex((c) => Number(c && c.id) === Number(conversationId));
  if (idx === -1) return { queued: false, position: null, ahead: 0, waitingCount: rows.length, estimatedWaitMinutes: null };
  const ahead = idx;
  const agents = Math.max(1, Number(agentsAvailable) || 1);
  // ~3 minutes of agent time per waiting chat ahead, shared across
  // available agents, rounded up to a 2-minute bucket, capped.
  const raw = Math.ceil(((ahead + 1) * 3) / agents);
  const estimate = Math.min(30, Math.max(2, Math.ceil(raw / 2) * 2));
  return {
    queued: true,
    position: idx + 1,
    ahead,
    waitingCount: rows.length,
    estimatedWaitMinutes: estimate,
  };
}

// ---------- callback request ----------
const CALLBACK_TIMES = ['asap', 'morning', 'afternoon', 'evening'];
const CALLBACK_TIME_LABELS = {
  asap: 'As soon as possible',
  morning: 'Morning (9am-12pm)',
  afternoon: 'Afternoon (12pm-5pm)',
  evening: 'Evening (5pm-10pm)',
};
// Validates a callback form. Phone must be a real BD mobile (the
// whole point is calling back); name/note are capped plain text.
function cleanCallback(input, normalizePhone) {
  const src = input || {};
  const phone = typeof normalizePhone === 'function'
    ? normalizePhone(src.phone) : null;
  if (!phone) {
    return { ok: false, error: 'Please give a valid mobile number (01...) so we can call you back.' };
  }
  const preferredTime = CALLBACK_TIMES.includes(src.preferredTime)
    ? src.preferredTime : 'asap';
  return {
    ok: true,
    name: cleanText(src.name, 80) || null,
    phone,
    preferredTime,
    preferredTimeLabel: CALLBACK_TIME_LABELS[preferredTime],
    note: cleanText(src.note, 500) || null,
  };
}

// ---------- CSAT reasons ----------
// Fixed keys only — the widget sends a key, never free text, so
// Reports counts stay clean. Labels: Bangla for the widget chips,
// English for the console. Positive and negative sets differ.
const CSAT_REASONS = {
  fast_reply: { rating: 1, en: 'Fast reply', bn: 'দ্রুত উত্তর' },
  helpful: { rating: 1, en: 'Helpful answer', bn: 'সহায়ক উত্তর' },
  solved: { rating: 1, en: 'Problem solved', bn: 'সমস্যার সমাধান হয়েছে' },
  polite: { rating: 1, en: 'Polite behaviour', bn: 'ভদ্র ব্যবহার' },
  slow_reply: { rating: -1, en: 'Slow reply', bn: 'দেরিতে উত্তর' },
  not_helpful: { rating: -1, en: 'Not helpful', bn: 'সহায়ক হয়নি' },
  not_solved: { rating: -1, en: 'Problem not solved', bn: 'সমস্যার সমাধান হয়নি' },
  wrong_info: { rating: -1, en: 'Wrong information', bn: 'ভুল তথ্য' },
};
function cleanCsatReason(value, rating) {
  const key = String(value || '').trim().toLowerCase();
  const row = CSAT_REASONS[key];
  if (!row) return null;
  if (rating && row.rating !== Number(rating)) return null;
  return key;
}
function csatReasonLabel(key, lang) {
  const row = CSAT_REASONS[String(key || '').toLowerCase()];
  if (!row) return null;
  return lang === 'bn' ? row.bn : row.en;
}
// Counts for Reports/Stats from conversation rows carrying
// csat_reason / csat_comment. Unknown keys are ignored, never
// rendered raw.
function csatReasonCounts(conversations) {
  const counts = {};
  let withComment = 0;
  let rated = 0;
  for (const c of conversations || []) {
    if (c && c.csat_rating) rated += 1;
    if (c && c.csat_comment) withComment += 1;
    const key = cleanCsatReason(c && c.csat_reason, c && c.csat_rating);
    if (key) counts[key] = (counts[key] || 0) + 1;
  }
  const reasons = Object.entries(counts)
    .map(([key, count]) => ({
      key, count,
      label: CSAT_REASONS[key].en,
      rating: CSAT_REASONS[key].rating,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return { reasons, withComment, rated };
}

// ---------- rule-based chat summary ----------
const TOPIC_RULES = [
  ['Delivery', /delivery|shipping|ডেলিভারি|চার্জ|কুরিয়ার/i],
  ['Order status', /order status|track|অর্ডার.*(অবস্থা|কোথায়)|কবে পাব/i],
  ['Payment', /payment|cash on delivery|cod|bkash|nagad|rocket|পেমেন্ট|বিকাশ|নগদ/i],
  ['Price / product', /price|dam|stock|available|দাম|কত|স্টক|পণ্য/i],
  ['Return / refund', /return|refund|exchange|রিটার্ন|রিফান্ড|বদলি/i],
  ['Callback', /callback|call me|ফোন করুন|কল করুন/i],
];
// summarizeConversation(conversation, messages) -> plain facts for
// the thread panel. Topic from the customer's own words, outcome
// from stored state, duration from real timestamps. No invented
// sentiment, no external service.
function summarizeConversation(conversation, messages) {
  const c = conversation || {};
  const rows = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && !m.event_type && m.sender !== 'note');
  const customer = rows.filter((m) => m.sender === 'customer');
  const agent = rows.filter((m) => m.sender === 'admin');
  const bot = rows.filter((m) => m.sender === 'bot');
  const customerText = customer.map((m) => m.message || '').join('\n');
  const topics = TOPIC_RULES
    .filter(([, re]) => re.test(customerText))
    .map(([name]) => name)
    .slice(0, 3);
  const tags = [...new Set(String(c.tags || '').split(',')
    .map((t) => t.trim()).filter(Boolean))].slice(0, 6);
  const closed = ['closed', 'resolved'].includes(String(c.status || '').toLowerCase());
  let outcome;
  if (closed) outcome = c.closed_by === 'customer' ? 'Closed by customer' : 'Closed';
  else if (c.joined_by_name) outcome = 'With ' + c.joined_by_name;
  else if (Number(c.human_requested || 0)) outcome = 'Waiting for a human';
  else if (bot.length && !agent.length) outcome = 'Answered by auto reply';
  else outcome = 'Waiting for an agent';
  const start = c.created_at ? new Date(c.created_at).getTime() : NaN;
  const endRaw = c.closed_at || c.resolved_at || c.last_message_at;
  const end = endRaw ? new Date(endRaw).getTime() : NaN;
  const durationMinutes = Number.isFinite(start) && Number.isFinite(end) && end >= start
    ? Math.round((end - start) / 60000) : null;
  const firstCustomer = customer[0];
  const firstAgent = agent[0];
  let firstResponseMinutes = null;
  if (firstCustomer && firstAgent && firstCustomer.created_at && firstAgent.created_at) {
    const diff = new Date(firstAgent.created_at) - new Date(firstCustomer.created_at);
    if (diff >= 0) firstResponseMinutes = Math.round(diff / 60000);
  }
  return {
    topics: topics.length ? topics : ['General question'],
    tags,
    outcome,
    durationMinutes,
    firstResponseMinutes,
    customerMessages: customer.length,
    agentMessages: agent.length,
    botMessages: bot.length,
    csatRating: c.csat_rating ? Number(c.csat_rating) : null,
    csatReason: csatReasonLabel(c.csat_reason, 'en'),
  };
}

// ---------- scheduled follow-up ----------
const SCHEDULE_DELAYS = [15, 60, 180, 1440, 4320]; // minutes
// A send time must be in the future and at most 30 days out, so a
// typo can never park a message forever or fire it instantly.
function cleanScheduleTime(value, nowMs) {
  const now = Number(nowMs) || Date.now();
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return { ok: false, error: 'Please choose a valid date and time.' };
  if (t < now + 60 * 1000) return { ok: false, error: 'Please choose a time at least 1 minute from now.' };
  if (t > now + 30 * 24 * 60 * 60 * 1000) return { ok: false, error: 'Please choose a time within the next 30 days.' };
  return { ok: true, sendAt: new Date(t) };
}

// ---------- dashboard overview (real rows only) ----------
// Pure aggregation for the console Dashboard: KPI numbers with an
// honest trend (null when yesterday has no baseline), chat volume
// per Dhaka day, chats started per Dhaka hour today, the waiting
// queue oldest-first with wait minutes, recent chats, and an agent
// leaderboard from real admin messages (last 7 days). Nothing is
// estimated or invented; empty inputs produce empty states.
function dhakaKey(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date instanceof Date ? date : new Date(date));
}
function dhakaHour(date) {
  const h = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka', hour: '2-digit', hourCycle: 'h23',
  }).format(date instanceof Date ? date : new Date(date));
  return Number(h) % 24;
}
function buildDashboard(input) {
  const opts = input || {};
  const now = opts.now instanceof Date ? opts.now : new Date(opts.now || Date.now());
  const days = opts.days === 30 ? 30 : 7;
  const conversations = Array.isArray(opts.conversations) ? opts.conversations : [];
  const messages = Array.isArray(opts.messages) ? opts.messages : [];
  const agents = Array.isArray(opts.agents) ? opts.agents : [];
  const todayKey = dhakaKey(now);
  const yesterdayKey = dhakaKey(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  const isClosed = (c) => ['closed', 'resolved'].includes(c.status || 'open');
  const open = conversations.filter((c) => !isClosed(c));
  const waitingRows = conversations
    .filter((c) => c.needs_human === true && !isClosed(c))
    .sort((a, b) => new Date(a.human_requested_at || a.last_message_at || a.created_at)
      - new Date(b.human_requested_at || b.last_message_at || b.created_at));
  const todayChats = conversations.filter((c) => c.created_at && dhakaKey(c.created_at) === todayKey).length;
  const yesterdayChats = conversations.filter((c) => c.created_at && dhakaKey(c.created_at) === yesterdayKey).length;
  // Volume per Dhaka day, zero-filled, oldest first.
  const dayKeys = [];
  for (let i = days - 1; i >= 0; i--) dayKeys.push(dhakaKey(new Date(now.getTime() - i * 24 * 60 * 60 * 1000)));
  const perDay = new Map(dayKeys.map((k) => [k, 0]));
  for (const c of conversations) {
    if (!c.created_at) continue;
    const k = dhakaKey(c.created_at);
    if (perDay.has(k)) perDay.set(k, perDay.get(k) + 1);
  }
  const volume = dayKeys.map((date) => ({ date, count: perDay.get(date) }));
  // Chats started per Dhaka hour, today only.
  const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  for (const c of conversations) {
    if (!c.created_at || dhakaKey(c.created_at) !== todayKey) continue;
    hourly[dhakaHour(c.created_at)].count += 1;
  }
  // First response (median, chats started in the last 7 days).
  const weekStart = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const recentIds = new Set(conversations
    .filter((c) => c.created_at && new Date(c.created_at).getTime() >= weekStart)
    .map((c) => Number(c.id)));
  const byConv = new Map();
  for (const m of messages) {
    const cid = Number(m && m.conversation_id);
    if (!recentIds.has(cid)) continue;
    if (!byConv.has(cid)) byConv.set(cid, []);
    byConv.get(cid).push(m);
  }
  const responses = [];
  for (const list of byConv.values()) {
    const sorted = [...list].sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
    const firstCustomer = sorted.find((m) => m.sender === 'customer');
    if (!firstCustomer) continue;
    const firstAdmin = sorted.find((m) => m.sender === 'admin'
      && new Date(m.created_at) >= new Date(firstCustomer.created_at));
    if (firstAdmin) responses.push((new Date(firstAdmin.created_at) - new Date(firstCustomer.created_at)) / 1000);
  }
  responses.sort((a, b) => a - b);
  const firstResponseMedianSeconds = responses.length
    ? (responses.length % 2 ? responses[(responses.length - 1) / 2]
      : (responses[responses.length / 2 - 1] + responses[responses.length / 2]) / 2)
    : null;
  // Satisfaction, last 30 days of ratings.
  const monthStart = now.getTime() - 30 * 24 * 60 * 60 * 1000;
  let csatUp = 0; let csatDown = 0;
  for (const c of conversations) {
    if (!c.created_at || new Date(c.created_at).getTime() < monthStart) continue;
    if (Number(c.csat_rating) === 1) csatUp += 1;
    else if (Number(c.csat_rating) === -1) csatDown += 1;
  }
  // Agent leaderboard: real admin replies in the last 7 days.
  const byAgent = new Map();
  for (const m of messages) {
    if (!m || m.sender !== 'admin' || !m.created_at) continue;
    if (new Date(m.created_at).getTime() < weekStart) continue;
    const name = cleanText(m.sender_name, 120) || 'Agent';
    if (!byAgent.has(name)) byAgent.set(name, { name, replies: 0, chats: new Set() });
    const row = byAgent.get(name);
    row.replies += 1;
    row.chats.add(Number(m.conversation_id));
  }
  const statusByName = new Map(agents.map((a) => [String(a.name || ''), a.status || 'offline']));
  const leaderboard = [...byAgent.values()]
    .map((r) => ({ name: r.name, replies: r.replies, chats: r.chats.size, status: statusByName.get(r.name) || 'offline' }))
    .sort((a, b) => b.replies - a.replies || a.name.localeCompare(b.name))
    .slice(0, 8);
  const waitMinutes = (c) => Math.max(0, Math.round(
    (now.getTime() - new Date(c.human_requested_at || c.last_message_at || c.created_at).getTime()) / 60000));
  return {
    days,
    kpis: {
      waiting: waitingRows.length,
      open: open.length,
      todayChats,
      yesterdayChats,
      todayTrendPct: yesterdayChats > 0
        ? Math.round(((todayChats - yesterdayChats) / yesterdayChats) * 100) : null,
      unread: conversations.reduce((n, c) => n + Number(c.unread_admin || 0), 0),
      firstResponseMedianSeconds,
      firstResponseCount: responses.length,
      csatPercent: (csatUp + csatDown) ? Math.round((csatUp / (csatUp + csatDown)) * 100) : null,
      csatUp, csatDown,
      agentsOnline: agents.filter((a) => a.status === 'online').length,
      agentsAway: agents.filter((a) => a.status === 'away').length,
      agentsTotal: agents.length,
      resolvedToday: conversations.filter((c) => isClosed(c)
        && (c.closed_at || c.resolved_at)
        && dhakaKey(c.closed_at || c.resolved_at) === todayKey).length,
    },
    volume,
    volumeMax: Math.max(1, ...volume.map((d) => d.count)),
    volumeTotal: volume.reduce((n, d) => n + d.count, 0),
    hourly,
    hourlyMax: Math.max(1, ...hourly.map((h) => h.count)),
    waiting: waitingRows.slice(0, 8).map((c) => ({
      id: c.id,
      name: c.customer_name || 'Guest',
      preview: cleanText(c.last_message, 120),
      departmentName: c.department_name || null,
      waitMinutes: waitMinutes(c),
      unread: Number(c.unread_admin || 0),
    })),
    recent: [...conversations]
      .sort((a, b) => new Date(b.last_message_at || b.created_at) - new Date(a.last_message_at || a.created_at))
      .slice(0, 8)
      .map((c) => ({
        id: c.id,
        name: c.customer_name || 'Guest',
        preview: cleanText(c.last_message, 120),
        closed: isClosed(c),
        joinedBy: c.joined_by_name || null,
        unread: Number(c.unread_admin || 0),
        lastAt: c.last_message_at || c.created_at || null,
      })),
    leaderboard,
    agents: agents.map((a) => ({
      name: a.name, status: a.status || 'offline', isYou: !!a.isYou, role: a.role || null,
    })),
  };
}


module.exports = {
  VARIABLE_NAMES,
  expandVariables,
  latestOrderId,
  buildSuggestions,
  overlapScore,
  contentTokens,
  queueState,
  CALLBACK_TIMES,
  CALLBACK_TIME_LABELS,
  cleanCallback,
  CSAT_REASONS,
  cleanCsatReason,
  csatReasonLabel,
  csatReasonCounts,
  summarizeConversation,
  SCHEDULE_DELAYS,
  cleanScheduleTime,
  buildDashboard,
};
