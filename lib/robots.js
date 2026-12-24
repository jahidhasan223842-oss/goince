'use strict';
// Domain-adaptive robots.txt (fix/domain-adaptive-robots-chat):
// the Sitemap line must point at the domain the site is actually
// running on, so a restore on any other domain advertises its own
// sitemap instead of goince.com's. Served by a route in server.js
// that derives the origin from the request host/protocol.
function buildRobotsTxt(origin) {
  const base = String(origin || '').replace(/\/+$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /cart',
    'Disallow: /checkout',
    'Disallow: /account',
    'Disallow: /login',
    'Disallow: /signup',
    '',
    'Sitemap: ' + base + '/sitemap.xml',
    '',
  ].join('\n');
}
module.exports = { buildRobotsTxt };
