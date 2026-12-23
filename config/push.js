// Admin push notifications (new order etc. on the admin's phone).
// VAPID keys are set in Admin > Settings > Messages > Push
// Notifications (saved DB pair wins); VAPID_PUBLIC_KEY /
// VAPID_PRIVATE_KEY in .env are only the fallback. No Firebase or
// other external account is needed — pure Web Push standard.
// The same saved pair also powers customer push (lib/retention.js).

const webpush = require('web-push');
const { resolveVapidConfig } = require('../lib/messaging-keys');

let dbSettings = {};
function setPushDbSettings(settings) { dbSettings = settings || {}; }
function pushConfig() { return resolveVapidConfig(dbSettings, process.env); }
function isConfigured() { return pushConfig().configured; }
function publicKey() {
  const cfg = pushConfig();
  return cfg.configured ? cfg.publicKey : null;
}

// Send one notification to every subscribed admin device. Expired
// subscriptions (410/404) are deleted so they are never retried.
async function notifyAdmins(db, payload) {
  const cfg = pushConfig();
  if (!cfg.configured) return; // no VAPID pair saved yet — skip quietly
  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:admin@goince.com',
      cfg.publicKey, cfg.privateKey);
  } catch (err) {
    console.error('Push setup failed:', err.message);
    return;
  }
  let subs;
  try {
    [subs] = await db.query('SELECT * FROM push_subscriptions');
  } catch (err) {
    console.error('Push subscriptions load error:', err.message);
    return;
  }
  const data = JSON.stringify(payload);
  for (const sub of subs) {
    const subscription = {
      endpoint: sub.endpoint,
      keys: { p256dh: sub.p256dh, auth: sub.auth },
    };
    try {
      await webpush.sendNotification(subscription, data);
    } catch (err) {
      if (err.statusCode === 410 || err.statusCode === 404) {
        await db.query('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]).catch(() => {});
      } else {
        console.error('Push notification send error:', err.message);
      }
    }
  }
}

module.exports = { notifyAdmins, isConfigured, publicKey, setPushDbSettings, pushConfig };
