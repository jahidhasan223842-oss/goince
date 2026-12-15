// tawk.to-parity helpers (PR 1 feat/chat-tawk-parity1: Departments,
// Triggers, Shortcuts, Ticketing; PR 2 feat/chat-tawk-parity2:
// Knowledge Base, Contacts, agent chat, visitors, widget settings)
// — pure validation /
// decision logic shared by the server and the tests. The widget
// (public/js/live-chat.js) mirrors the trigger rules in plain JS
// because it cannot require() this file; keep the two in step.
//
// Everything here is side-effect free: the server owns all DB
// access, permissions and rendering.
'use strict';

// ---------- Departments ----------
function cleanDepartmentName(value) {
  return String(value == null ? '' : value).trim().replace(/\s+/g, ' ').slice(0, 80);
}
// Agent ids from a checkbox list / JSON array: positive ints only,
// de-duplicated, capped so a forged form cannot bloat the join table.
function cleanAgentIds(value) {
  const list = Array.isArray(value) ? value : (value == null || value === '' ? [] : [value]);
  const out = [];
  for (const raw of list) {
    const id = parseInt(raw, 10);
    if (Number.isFinite(id) && id > 0 && !out.includes(id)) out.push(id);
    if (out.length >= 100) break;
  }
  return out;
}
// Ring routing: a chat with no department rings every agent (the
// old rule). A department WITH assigned agents rings only those
// agents — plus the owner, always. A department with NO agents
// assigned rings everyone again, so an empty department can never
// silence the inbox. identity: { agentId, isOwner }.
function ringForAgent(departmentAgentIds, identity) {
  if (!identity) return true;
  if (identity.isOwner) return true;
  const ids = cleanAgentIds(departmentAgentIds);
  if (!ids.length) return true;
  return !!(identity.agentId && ids.includes(Number(identity.agentId)));
}

// ---------- Triggers ----------
const TRIGGER_CONDITIONS = ['time_on_page', 'url_contains', 'returning_visitor', 'widget_opened',
  'country', 'city', 'previous_visits', 'previous_chats', 'visitor_name',
  'referrer_contains', 'search_engine', 'browser', 'os', 'platform', 'mobile',
  'time_on_site', 'online_status', 'chat_rescuer'];
const TRIGGER_CONDITION_LABELS = {
  time_on_page: 'Time on page (seconds)',
  url_contains: 'Page URL contains',
  returning_visitor: 'Returning visitor',
  widget_opened: 'Widget opened',
  country: 'Country is (code, e.g. BD)',
  city: 'City is',
  previous_visits: 'Previous visits at least',
  previous_chats: 'Previous chats at least',
  visitor_name: 'Visitor name contains',
  referrer_contains: 'Referrer contains',
  search_engine: 'Came from search engine (google/bing/…)',
  browser: 'Browser is',
  os: 'Operating system is',
  platform: 'Platform is',
  mobile: 'Mobile device (yes/no)',
  time_on_site: 'Time on site (seconds)',
  online_status: 'Online status (online/offline)',
  chat_rescuer: 'Chat Rescuer — no agent reply in X minutes, ask contact details',
};
// Validate one owner-written rule. Returns { ok, rule } or
// { ok: false, error } with a plain English message for Settings.
function cleanTrigger(input) {
  const src = input || {};
  const name = String(src.name == null ? '' : src.name).trim().slice(0, 80);
  const conditionType = String(src.conditionType || src.condition_type || '').trim();
  const message = String(src.message == null ? '' : src.message).trim().slice(0, 500);
  if (!name) return { ok: false, error: 'Give the trigger a name.' };
  if (!TRIGGER_CONDITIONS.includes(conditionType)) {
    return { ok: false, error: 'Choose a trigger condition.' };
  }
  if (!message) return { ok: false, error: 'Write the message this trigger shows.' };
  let conditionValue = '';
  if (['time_on_page', 'time_on_site', 'previous_visits', 'previous_chats', 'chat_rescuer'].includes(conditionType)) {
    const seconds = parseInt(src.conditionValue != null ? src.conditionValue : src.condition_value, 10);
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600) {
      return { ok: false, error: 'That condition needs a number between 1 and 3600.' };
    }
    conditionValue = String(seconds);
  } else if (conditionType === 'url_contains') {
    conditionValue = String(
      src.conditionValue != null ? src.conditionValue : (src.condition_value || ''))
      .trim().slice(0, 200);
    if (!conditionValue) {
      return { ok: false, error: 'Write the text the page URL must contain (for example /product/).' };
    }
  }
  return {
    ok: true,
    rule: {
      name,
      conditionType,
      conditionValue,
      message,
      enabled: !(src.enabled === false || src.enabled === 0 || src.enabled === '0'),
    },
  };
}
// Does a rule fire for this visitor right now? context:
// { secondsOnPage, pagePath, visitCount, widgetOpened }.
// time_on_page fires once the visitor has been on the page at
// least that long; url_contains matches the path (never a query
// string); returning_visitor needs a second visit; widget_opened
// fires when the customer opens the chat box.
function triggerMatches(rule, context) {
  if (!rule || rule.enabled === false) return false;
  const ctx = context || {};
  const value = String(rule.conditionValue != null ? rule.conditionValue
    : (rule.condition_value || '')).trim();
  const lower = value.toLowerCase();
  const num = parseInt(value, 10);
  switch (rule.conditionType || rule.condition_type) {
    case 'time_on_page':
      return Number.isFinite(num) && Number(ctx.secondsOnPage || 0) >= num;
    case 'time_on_site':
      return Number.isFinite(num) && Number(ctx.secondsOnSite || ctx.secondsOnPage || 0) >= num;
    case 'url_contains':
      return !!value && String(ctx.pagePath || '').includes(value);
    case 'returning_visitor':
      return Number(ctx.visitCount || 0) > 1;
    case 'widget_opened':
      return !!ctx.widgetOpened;
    case 'country':
      return !!value && String(ctx.countryCode || '').toUpperCase() === value.toUpperCase();
    case 'city':
      return !!value && String(ctx.city || '').toLowerCase() === lower;
    case 'previous_visits':
      return Number.isFinite(num) && Number(ctx.visitCount || 0) >= num;
    case 'previous_chats':
      return Number.isFinite(num) && Number(ctx.previousChats || 0) >= num;
    case 'visitor_name':
      return !!value && String(ctx.visitorName || '').toLowerCase().includes(lower);
    case 'referrer_contains':
      return !!value && String(ctx.referrer || '').toLowerCase().includes(lower);
    case 'search_engine': {
      const ref = String(ctx.referrer || '').toLowerCase();
      return !!value && ref.includes(lower);
    }
    case 'browser':
      return !!value && String(ctx.browser || '').toLowerCase().includes(lower);
    case 'os':
      return !!value && String(ctx.os || '').toLowerCase().includes(lower);
    case 'platform':
      return !!value && String(ctx.platform || '').toLowerCase().includes(lower);
    case 'mobile':
      return (lower === 'yes' || lower === 'true') === !!ctx.isMobile;
    case 'online_status':
      return lower === (ctx.online ? 'online' : 'offline');
    case 'chat_rescuer':
      return false; // server-side only (no agent reply timer)
    default:
      return false;
  }
}

// ---------- Shortcuts (canned-reply /keywords) ----------
// A shortcut is one lowercase word agents type after / in the
// composer (for example /delivery). Letters, numbers, - and _.
function cleanShortcut(value) {
  const raw = String(value == null ? '' : value).trim().replace(/^\//, '').toLowerCase();
  if (!raw) return null;
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(raw)) return undefined; // invalid
  return raw;
}
// Picker filter: the text typed after / matches the shortcut
// first, then the title. Empty query lists every shortcut reply.
function filterShortcuts(canned, query) {
  const q = String(query || '').trim().replace(/^\//, '').toLowerCase();
  const withShortcut = (canned || []).filter((c) => c && c.shortcut);
  if (!q) return withShortcut;
  return withShortcut.filter((c) =>
    String(c.shortcut).toLowerCase().includes(q)
    || String(c.title || '').toLowerCase().includes(q));
}

// ---------- Ticketing ----------
const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const TICKET_PRIORITY_LABELS = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' };
const TICKET_STATUSES = ['open', 'pending', 'resolved'];
const TICKET_STATUS_LABELS = { open: 'Open', pending: 'Pending', resolved: 'Resolved' };
function cleanTicketPriority(value) {
  const v = String(value || '').trim().toLowerCase();
  return TICKET_PRIORITIES.includes(v) ? v : 'normal';
}
function cleanTicketStatus(value) {
  const v = String(value || '').trim().toLowerCase();
  return TICKET_STATUSES.includes(v) ? v : 'open';
}
// Sort weight: Urgent first in the Tickets list.
function ticketPriorityRank(priority) {
  return TICKET_PRIORITIES.indexOf(cleanTicketPriority(priority));
}

// ---------- Knowledge Base (PR 2) ----------
// Owner articles (Settings > Knowledge Base): title + category +
// plain-text body + published flag. The body is PLAIN TEXT always —
// rendered escaped everywhere (help page, widget, bot quote), so an
// article can never inject HTML/script into a customer's browser.
function cleanKbArticle(input) {
  const src = input || {};
  const title = String(src.title == null ? '' : src.title).trim().replace(/\s+/g, ' ').slice(0, 160);
  const category = String(src.category == null ? '' : src.category).trim().replace(/\s+/g, ' ').slice(0, 80)
    || 'General';
  const body = String(src.body == null ? '' : src.body).trim().slice(0, 8000);
  if (!title) return { ok: false, error: 'Give the article a title.' };
  if (!body) return { ok: false, error: 'Write the article text.' };
  return {
    ok: true,
    article: {
      title, category, body,
      published: !(src.published === false || src.published === 0
        || src.published === '0' || src.published === 'off'),
    },
  };
}
// Search tokens: lowercase words (Bangla + English + numbers),
// tiny stop-words dropped so "how do I pay" matches on "pay".
const KB_STOP = new Set(['the', 'a', 'an', 'is', 'are', 'how', 'what', 'when', 'where',
  'do', 'does', 'i', 'you', 'my', 'me', 'to', 'of', 'in', 'on', 'for', 'and', 'or',
  'please', 'কী', 'কি', 'কেমন', 'কিভাবে', 'কীভাবে', 'আমি', 'আমার', 'হবে', 'আছে']);
function kbTokens(text) {
  return [...new Set(String(text || '').toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !KB_STOP.has(w)))];
}
// Rank published articles for a query: title hits weigh most, then
// category, then body. Only articles matching at least one real
// token (or the whole phrase) come back — the bot must never quote
// an unrelated article.
function searchKbArticles(articles, query, limit) {
  const q = String(query || '').trim().toLowerCase();
  const tokens = kbTokens(q);
  if (!q || !tokens.length) return [];
  const scored = [];
  for (const a of articles || []) {
    if (!a || a.published === false || a.published === 0) continue;
    const title = String(a.title || '').toLowerCase();
    const category = String(a.category || '').toLowerCase();
    const body = String(a.body || '').toLowerCase();
    let score = 0;
    if (q.length >= 4 && title.includes(q)) score += 10;
    if (q.length >= 4 && body.includes(q)) score += 4;
    for (const tok of tokens) {
      if (title.includes(tok)) score += 5;
      if (category.includes(tok)) score += 3;
      if (body.includes(tok)) score += 1;
    }
    if (score > 0) scored.push({ article: a, score });
  }
  return scored.sort((x, y) => y.score - x.score
    || Number(x.article.id || 0) - Number(y.article.id || 0))
    .slice(0, Math.min(20, Math.max(1, limit || 5)))
    .map((x) => ({ ...x.article, score: x.score }));
}
// Bot quote for a KB hit: Bangla intro (auto replies stay Bangla),
// the article title + a capped plain-text excerpt. The article's
// own words stay exactly as the owner wrote them.
function kbBotText(article) {
  if (!article) return null;
  const body = String(article.body || '').trim().replace(/\s+/g, ' ');
  const excerpt = body.length > 600 ? body.slice(0, 600).trim() + '…' : body;
  return 'আমাদের হেল্প আর্টিকেল থেকে পেয়েছি:\n'
    + String(article.title || '').trim() + '\n' + excerpt;
}

// ---------- Contacts CRM (PR 2) ----------
// One contact per customer, grouped from their conversations:
// signed-in account first, then mobile, then email, then the
// visitor/browser key, then the single chat. The key is stable so
// notes/tags saved against it survive new chats.
function contactKeyForConversation(c) {
  if (!c) return null;
  const userId = Number(c.shop_user_id || c.user_id || 0);
  if (userId > 0) return 'user:' + userId;
  const phone = String(c.customer_phone || '').replace(/\D/g, '');
  if (phone.length >= 7) return 'phone:' + phone;
  const email = String(c.customer_email || '').trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'email:' + email;
  const visitor = String(c.visitor_key || c.chat_identifier || '').trim().toLowerCase();
  if (/^[a-f0-9]{32}$/.test(visitor)) return 'visitor:' + visitor;
  return c.id ? 'chat:' + c.id : null;
}
function cleanContactKey(value) {
  const v = String(value || '').trim();
  return /^(user:\d+|phone:\d{7,15}|email:[^\s@]+@[^\s@]+\.[^\s@]+|visitor:[a-f0-9]{32}|chat:\d+)$/.test(v)
    ? v : null;
}
// Group conversation rows into contacts (newest chat wins the
// display name/phone/email; tags union across chats).
function groupContacts(conversations, saved) {
  const byKey = new Map();
  const rows = [...(conversations || [])].sort((a, b) =>
    new Date(b.last_message_at || b.created_at || 0) - new Date(a.last_message_at || a.created_at || 0));
  for (const c of rows) {
    const key = contactKeyForConversation(c);
    if (!key) continue;
    let contact = byKey.get(key);
    if (!contact) {
      contact = {
        key, name: null, phone: null, email: null, chats: 0,
        openChats: 0, lastChatAt: null, lastConversationId: null,
        tags: [], notes: '', organization: '', country: null, countryCode: null,
        photoUrl: null, conversationIds: [],
      };
      byKey.set(key, contact);
    }
    contact.chats += 1;
    contact.conversationIds.push(Number(c.id));
    if (!['closed', 'resolved'].includes(c.status || 'open')) contact.openChats += 1;
    const at = c.last_message_at || c.created_at || null;
    if (at && (!contact.lastChatAt || new Date(at) > new Date(contact.lastChatAt))) {
      contact.lastChatAt = at;
      contact.lastConversationId = Number(c.id);
    }
    const name = String(c.shop_customer_name || c.customer_name || '').trim();
    if (!contact.name && name && name !== 'Guest') contact.name = name;
    if (!contact.phone && c.customer_phone) contact.phone = String(c.customer_phone);
    if (!contact.email && c.customer_email) contact.email = String(c.customer_email);
    if (!contact.country && c.country) contact.country = String(c.country);
    if (!contact.countryCode && c.country_code) contact.countryCode = String(c.country_code);
    if (!contact.photoUrl && c.customerPhotoUrl) contact.photoUrl = c.customerPhotoUrl;
    for (const tag of String(c.tags || '').split(',').map((t) => t.trim()).filter(Boolean)) {
      if (!contact.tags.includes(tag)) contact.tags.push(tag);
    }
  }
  for (const [key, row] of Object.entries(saved || {})) {
    const contact = byKey.get(key);
    if (!contact || !row) continue;
    contact.notes = String(row.notes || '');
    contact.organization = String(row.organization || '');
    const savedTags = String(row.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
    if (savedTags.length) contact.tags = savedTags;
  }
  return [...byKey.values()].map((c) => ({ ...c, name: c.name || 'Guest' }))
    .sort((a, b) => new Date(b.lastChatAt || 0) - new Date(a.lastChatAt || 0));
}
function contactMatches(contact, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [contact.name, contact.phone, contact.email, contact.country,
    (contact.tags || []).join(' '), contact.notes]
    .some((v) => String(v || '').toLowerCase().includes(q));
}

// ---------- Agent-to-agent chat (PR 2) ----------
// Identity keys are the console's existing keys (agent:<id> for
// agent rows, shop:<email> for shop sign-ins). A thread is the
// pair of keys; only the two sides may read it (server-enforced).
function cleanAgentKey(value) {
  const v = String(value || '').trim().slice(0, 190);
  return /^(agent:\d+|shop:[^\s@]+@[^\s@]+\.[^\s@]+|agent-email:[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(v)
    ? v : null;
}
function agentThreadPair(a, b) {
  const ka = cleanAgentKey(a); const kb = cleanAgentKey(b);
  if (!ka || !kb || ka === kb) return null;
  return [ka, kb].sort();
}

// ---------- Widget settings (PR 2) ----------
const WIDGET_THEMES = {
  neon: { label: 'Neon (current design)', color: null },
  blue: { label: 'Blue', color: '#2563eb' },
  teal: { label: 'Teal', color: '#0d9488' },
  green: { label: 'Green', color: '#16a34a' },
  purple: { label: 'Purple', color: '#7c3aed' },
  orange: { label: 'Orange', color: '#ea580c' },
  pink: { label: 'Pink', color: '#db2777' },
  custom: { label: 'Custom colour', color: null },
};
function cleanWidgetTheme(value) {
  const v = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(WIDGET_THEMES, v) ? v : 'neon';
}
function cleanHexColor(value, fallback) {
  const v = String(value || '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(v) ? v : (fallback || '#7c3aed');
}
// The colour the widget paints with: null = keep the neon design.
function widgetThemeColor(theme, customColor) {
  const t = cleanWidgetTheme(theme);
  if (t === 'neon') return null;
  if (t === 'custom') return cleanHexColor(customColor);
  return WIDGET_THEMES[t].color;
}
function cleanWidgetPosition(value) {
  return String(value || '').trim().toLowerCase() === 'left' ? 'left' : 'right';
}
// Show/hide by country: mode all | only | hide + ISO codes list.
// Unknown country (GeoIP has no answer) always SHOWS the widget —
// hiding chat from a real customer on a guess is worse.
function cleanCountryCodes(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/);
  const out = [];
  for (const raw of list) {
    const code = String(raw || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && !out.includes(code)) out.push(code);
    if (out.length >= 60) break;
  }
  return out;
}
function cleanCountryMode(value) {
  const v = String(value || '').trim().toLowerCase();
  return v === 'only' || v === 'hide' ? v : 'all';
}
function widgetVisibleForCountry(mode, codes, countryCode) {
  const m = cleanCountryMode(mode);
  const list = cleanCountryCodes(codes);
  if (m === 'all' || !list.length) return true;
  const code = String(countryCode || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return true; // unknown: show
  return m === 'only' ? list.includes(code) : !list.includes(code);
}


// ---------- PR 3: custom attributes, reporting, leads ----------
function cleanAttributeFields(input) {
  const list = Array.isArray(input) ? input : String(input || '').split('\n')
    .map((line) => { const [key, ...rest] = line.split(':'); return { key, label: rest.join(':') }; });
  const out = [];
  for (const row of list) {
    const key = String((row && row.key) || '').trim().toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    const label = String((row && row.label) || '').trim().slice(0, 80);
    if (!key || !label || out.some((f) => f.key === key)) continue;
    out.push({ key, label });
    if (out.length >= 10) break;
  }
  return out;
}
function cleanAttributeValues(input, fields) {
  const allowed = new Set((fields || []).map((f) => f.key));
  const out = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (!allowed.has(key)) continue;
    const v = String(value == null ? '' : value).trim().slice(0, 500);
    if (v) out[key] = v;
  }
  return out;
}
function csvEscape(value) {
  const v = String(value == null ? '' : value);
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}
function toCsv(headers, rows) {
  return [headers.join(',')].concat(rows.map((r) => r.map(csvEscape).join(','))).join('\n') + '\n';
}
// Report buckets: conversations/messages/tickets already loaded by
// the caller (bounded); pure so it is unit-testable.
function buildReport(input) {
  const convs = input.conversations || [];
  const msgs = input.messages || [];
  const tickets = input.tickets || [];
  const kbEvents = input.kbEvents || [];
  const byDay = {};
  const dayKey = (d) => { const t = new Date(d); return isNaN(t) ? '' : t.toISOString().slice(0, 10); };
  let missed = 0; let offline = 0; let rated = 0; let satisfied = 0;
  const firstResponse = [];
  const msgsByConv = new Map();
  for (const m of msgs) {
    if (!msgsByConv.has(m.conversation_id)) msgsByConv.set(m.conversation_id, []);
    msgsByConv.get(m.conversation_id).push(m);
  }
  for (const c of convs) {
    const day = dayKey(c.created_at);
    if (day) byDay[day] = (byDay[day] || 0) + 1;
    const list = (msgsByConv.get(c.id) || []).slice()
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const firstCustomer = list.find((m) => m.sender === 'customer');
    const firstAgent = list.find((m) => m.sender === 'admin');
    if (firstCustomer && !firstAgent && !list.some((m) => m.sender === 'bot')) missed += 1;
    if (c.source === 'offline' || c.offline) offline += 1;
    if (c.csat_rating) { rated += 1; if (Number(c.csat_rating) > 0) satisfied += 1; }
    if (firstCustomer && firstAgent) {
      const mins = (new Date(firstAgent.created_at) - new Date(firstCustomer.created_at)) / 60000;
      if (mins >= 0 && mins < 10080) firstResponse.push(mins);
    }
  }
  const avg = firstResponse.length
    ? Math.round((firstResponse.reduce((a, b) => a + b, 0) / firstResponse.length) * 10) / 10 : null;
  return {
    chats: convs.length, missed, offlineMessages: offline,
    satisfaction: rated ? Math.round((satisfied / rated) * 100) : null,
    rated, avgFirstResponseMinutes: avg,
    ticketsNew: tickets.length,
    ticketsSolved: tickets.filter((t) => ['solved', 'closed'].includes(t.status)).length,
    kbViews: kbEvents.filter((e) => e.kind === 'view').length,
    kbSearches: kbEvents.filter((e) => e.kind === 'search').length,
    byDay,
  };
}
function leadRows(conversations) {
  return (conversations || [])
    .filter((c) => c.customer_phone || c.customer_email)
    .map((c) => ({
      id: c.id, name: c.customer_name || 'Guest',
      phone: c.customer_phone || '', email: c.customer_email || '',
      source: c.source || 'chat', status: c.status || 'open',
      tags: c.tags || '', createdAt: c.created_at || null,
      lastMessageAt: c.last_message_at || c.created_at || null,
    }));
}


// ---------- PR 4: deals, automations, segments ----------
const AUTOMATION_EVENTS = ['new_chat', 'chat_tagged', 'chat_closed',
  'ticket_created', 'deal_stage_changed', 'no_reply'];
const AUTOMATION_ACTIONS = ['assign_agent', 'assign_department', 'add_tag',
  'create_ticket', 'create_deal', 'create_task', 'send_message', 'webhook'];
const AUTOMATION_TEMPLATES = [
  { name: 'Welcome message', event: 'new_chat', conditionType: 'none', conditionValue: '',
    actionType: 'send_message', actionValue: 'Hello! Thanks for messaging us. How can we help?' },
  { name: 'Tag VIP chats', event: 'chat_tagged', conditionType: 'tag', conditionValue: 'vip',
    actionType: 'create_task', actionValue: 'Follow up with VIP customer' },
  { name: 'No-reply rescue', event: 'no_reply', conditionType: 'none', conditionValue: '10',
    actionType: 'send_message', actionValue: 'Sorry for the wait! Please share your mobile number and we will call you back.' },
  { name: 'Closed chat deal', event: 'chat_closed', conditionType: 'none', conditionValue: '',
    actionType: 'create_deal', actionValue: 'Follow-up sale' },
];
function automationMatches(rule, ctx) {
  if (!rule || rule.enabled === false || Number(rule.enabled) === 0) return false;
  const type = rule.condition_type || rule.conditionType || 'none';
  const value = String(rule.condition_value || rule.conditionValue || '').trim().toLowerCase();
  if (type === 'none' || !value) return true;
  const c = ctx || {};
  if (type === 'tag') return String(c.tags || '').toLowerCase().split(',').map((t) => t.trim()).includes(value);
  if (type === 'department') return String(c.department_name || '').toLowerCase() === value
    || String(c.department_id || '') === value;
  if (type === 'page') return String(c.current_page || c.last_page || '').toLowerCase().includes(value);
  return true;
}
function segmentMatches(segment, contact) {
  if (!segment || !contact) return false;
  if (segment.tag && !(contact.tags || []).some(
    (t) => String(t).toLowerCase() === String(segment.tag).toLowerCase())) return false;
  if (segment.country && String(contact.country || '').toLowerCase()
      !== String(segment.country).toLowerCase()
      && String(contact.countryCode || '').toLowerCase() !== String(segment.country).toLowerCase()) return false;
  if (segment.last_chat_days || segment.lastChatDays) {
    const days = Number(segment.last_chat_days || segment.lastChatDays);
    const last = contact.lastChatAt ? new Date(contact.lastChatAt).getTime() : 0;
    if (!last || Date.now() - last > days * 86400000) return false;
  }
  return true;
}
function dealStageTotals(deals, stages) {
  const out = {};
  for (const stage of stages || []) out[stage] = { count: 0, total: 0 };
  for (const d of deals || []) {
    if (!out[d.stage]) out[d.stage] = { count: 0, total: 0 };
    out[d.stage].count += 1;
    out[d.stage].total += Number(d.value) || 0;
  }
  return out;
}

module.exports = {
  cleanDepartmentName, cleanAgentIds, ringForAgent,
  TRIGGER_CONDITIONS, TRIGGER_CONDITION_LABELS, cleanTrigger, triggerMatches,
  cleanShortcut, filterShortcuts,
  TICKET_PRIORITIES, TICKET_PRIORITY_LABELS,
  TICKET_STATUSES, TICKET_STATUS_LABELS,
  cleanTicketPriority, cleanTicketStatus, ticketPriorityRank,
  cleanKbArticle, kbTokens, searchKbArticles, kbBotText,
  contactKeyForConversation, cleanContactKey, groupContacts, contactMatches,
  cleanAgentKey, agentThreadPair,
  WIDGET_THEMES, cleanWidgetTheme, cleanHexColor, widgetThemeColor,
  cleanWidgetPosition, cleanCountryCodes, cleanCountryMode,
  widgetVisibleForCountry,
  cleanAttributeFields, cleanAttributeValues,
  csvEscape, toCsv, buildReport, leadRows,
  AUTOMATION_EVENTS, AUTOMATION_ACTIONS, AUTOMATION_TEMPLATES,
  automationMatches, segmentMatches, dealStageTotals,
};
