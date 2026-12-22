// Bangladeshi mobile number — shared by the shop checkout (routes/shop.js)
// and the admin profile (routes/admin.js). One rule everywhere:
// 01XXXXXXXXX or +8801XXXXXXXXX, starting with 013–019.
// Moved here (fix/admin-profile-photo) so both routes validate the same way.
'use strict';

function normalizeBdPhone(raw) {
  let p = String(raw || '').replace(/[^0-9+]/g, '');
  if (p.startsWith('+880')) p = '0' + p.slice(4);
  else if (p.startsWith('880')) p = '0' + p.slice(3);
  return p;
}

function isValidBdPhone(raw) {
  return /^01[3-9][0-9]{8}$/.test(normalizeBdPhone(raw));
}

// Canonical international display/storage form (fix/admin-fix2):
// 01814697896, 8801814697896 and +880 1814-697896 all become
// +8801814697896, so the shop phone is stored and shown ONE way
// everywhere (Settings, footer tel: link, WhatsApp button).
// Anything that is not a valid BD mobile is returned trimmed as-is
// — never silently mangled.
function formatBdPhoneIntl(raw) {
  const local = normalizeBdPhone(raw);
  if (/^01[3-9][0-9]{8}$/.test(local)) return '+880' + local.slice(1);
  return String(raw || '').trim();
}

module.exports = { normalizeBdPhone, isValidBdPhone, formatBdPhoneIntl };
