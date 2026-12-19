// Removed features (owner slim-down): Departments, Pipeline/
// Deals, Organizations, Segments, Knowledge Base, Feedback/
// Roadmap, agent-to-agent + agent group chat, Booking,
// Triggers/Automations, Custom tabs, JS API settings,
// Webhooks/API keys, voice-chat room, scheduled calls.
// Menus/settings are gone from the views; this guard makes the
// old routes answer 404 (APIs) or redirect to the inbox
// (console pages) so no stale link or bookmark breaks the
// console. Database tables are kept untouched (no drops) —
// old data stays, it is simply unreachable.
'use strict';

const REMOVED_PREFIXES = [
  '/help', '/api/help',
  '/feedback', '/admin/feedback',
  '/admin/pipeline', '/admin/bookings', '/api/booking',
  '/admin/agent-chat', '/admin/agent-groups',
  '/admin/organizations', '/admin/segments',
  '/admin/settings/departments', '/admin/settings/triggers',
  '/admin/settings/kb', '/admin/settings/automations',
  '/admin/settings/webhooks', '/admin/settings/api-keys',
  '/admin/settings/tabs',
  '/api/v1',
  '/admin/calls/voice-chat',
];

function isRemovedPath(pathname) {
  const p = String(pathname || '');
  if (REMOVED_PREFIXES.some(
    (prefix) => p === prefix || p.startsWith(prefix + '/')
      || p.startsWith(prefix + '.'))) {
    return true;
  }
  // Contact organization assignment (contacts themselves stay).
  if (/^\/admin\/contacts\/[^/]+\/organization$/.test(p)) return true;
  // Scheduled-call calendar file.
  if (/^\/call\/[^/]+\.ics$/.test(p)) return true;
  // Assigning a conversation to a department.
  if (/^\/admin\/conversations\/\d+\/department$/.test(p)) return true;
  return false;
}

// Express middleware: console page GETs redirect to the inbox,
// everything else is a plain 404 (JSON for API paths).
function removedFeatureGuard(req, res, next) {
  if (!isRemovedPath(req.path)) return next();
  if (req.method === 'GET' && req.path.startsWith('/admin/')) {
    return res.redirect('/admin');
  }
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: 'Not found.' });
  }
  return res.status(404).send('Not found.');
}

module.exports = { REMOVED_PREFIXES, isRemovedPath, removedFeatureGuard };
