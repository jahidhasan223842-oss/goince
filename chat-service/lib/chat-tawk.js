// tawk.to-parity PR 1 helpers (feat/chat-tawk-parity1):
// Departments, Triggers, Shortcuts, Ticketing — pure validation /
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
const TRIGGER_CONDITIONS = ['time_on_page', 'url_contains', 'returning_visitor', 'widget_opened'];
const TRIGGER_CONDITION_LABELS = {
  time_on_page: 'Time on page (seconds)',
  url_contains: 'Page URL contains',
  returning_visitor: 'Returning visitor',
  widget_opened: 'Widget opened',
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
  if (conditionType === 'time_on_page') {
    const seconds = parseInt(src.conditionValue != null ? src.conditionValue : src.condition_value, 10);
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600) {
      return { ok: false, error: 'Time on page must be between 1 and 3600 seconds.' };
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
  switch (rule.conditionType || rule.condition_type) {
    case 'time_on_page': {
      const need = parseInt(rule.conditionValue != null ? rule.conditionValue : rule.condition_value, 10);
      return Number.isFinite(need) && Number(ctx.secondsOnPage || 0) >= need;
    }
    case 'url_contains': {
      const needle = String(rule.conditionValue != null ? rule.conditionValue : (rule.condition_value || ''));
      return !!needle && String(ctx.pagePath || '').includes(needle);
    }
    case 'returning_visitor':
      return Number(ctx.visitCount || 0) > 1;
    case 'widget_opened':
      return !!ctx.widgetOpened;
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

module.exports = {
  cleanDepartmentName, cleanAgentIds, ringForAgent,
  TRIGGER_CONDITIONS, TRIGGER_CONDITION_LABELS, cleanTrigger, triggerMatches,
  cleanShortcut, filterShortcuts,
  TICKET_PRIORITIES, TICKET_PRIORITY_LABELS,
  TICKET_STATUSES, TICKET_STATUS_LABELS,
  cleanTicketPriority, cleanTicketStatus, ticketPriorityRank,
};
