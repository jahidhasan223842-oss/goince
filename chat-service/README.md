# Goince live-chat service (chat.goince.com)

A small, separate live-chat service for goince.com. It is **NOT**
part of the shop app: chat conversations and messages live in its
**own database**. The one exception is the admin login — it verifies
the admin against the shop's own admin accounts (read-only SELECT
on the shop DB's `admins` + `roles` tables), so the admin signs in
with the **existing shop admin email + password**. On top of that the
owner may set ONE separate chat login (email + password) from the
shop admin panel (Settings > Messages > Chat Login) — the shop pushes
only the bcrypt hash here, stored in this service's own DB
(`chat_admin_users`, one row); either sign-in works. The service
never writes to the shop DB.

Donal decided (2026-12-06) the chat system lives separate on
**chat.goince.com with its own database**, and replies are given
**from chat.goince.com itself** (its own login) — NOT from
goince.com/admin. The shop's old in-app chat (`routes/chat.js`,
`chat_conversations` / `chat_messages` in the shop DB) is left intact
for now and simply goes unused once the widget points at this service;
retiring it is a follow-up after the subdomain is live and verified.

## What it is

- **Customer JSON API** — the shop's chat widget talks to this
  (CORS restricted to `https://goince.com` and
  `https://chat.goince.com` exactly):
  - `POST /api/conversations` — create/get a conversation by chat identifier
  - `GET /api/conversations/:identifier/messages` — poll messages
  - `POST /api/conversations/:identifier/messages` — send a message
- **Admin JSON API** (shared secret, `X-Chat-Service-Secret` header,
  server-to-server only — never in the browser):
  - `GET /api/admin/conversations`, `GET /api/admin/conversations/:id/messages`
  - `POST /api/admin/conversations/:id/reply`, `POST /api/admin/conversations/:id/read`
  - `GET /api/admin/unread-count` — feeds the shop admin's bell badge
  - `POST /api/admin/chat-login` — set (`{ email, passwordHash }`) or
    clear (`{ email: null }`) the separate chat login; the shop admin
    panel is the only caller
- **Admin UI** (shop admin login, session cookie on chat.goince.com):
  - `/admin/login` — the admin signs in with their **existing shop
    admin email + password** (verified against the shop DB's `admins`
    table, bcrypt hash stored there). Sign-in is allowed only when
    that admin's effective shop permissions include **Live chat**
    (`chats.manage`); the Owner always has it, a staff account
    without it is refused with the same generic error as a wrong
    password. The separate chat login set from the shop admin panel
    (Settings > Messages > Chat Login) also signs in here — same
    generic error, same lockout counting failures from both paths.
  - `/admin` — conversation list (auto-refreshes every 10s, paused while hidden). Search + All / Open / Unread / Closed filters (server-side, so they work without JavaScript); the poll re-renders the whole list, so a brand-new conversation appears without a manual reload. A sound + desktop-notification toggle in the top bar alerts on new messages (off by default, remembered per browser).
  - `/admin/conversations/:id` — three-pane console: conversation list on the left, message thread in the centre (date separators, sender labels, relative times), customer context on the right. Replies send by AJAX without a reload (plain form post still works with JavaScript off); the poll appends only new messages and never yanks the scroll away from history. A canned-replies picker drops a ready reply into the composer. Open / Closed is a real status (`chat_conversations.status`, default `open`). Either side can close the chat (widget End chat, or the joined agent / owner in the console). Closed chats live under the console's History tab (Active = open chats; unjoined open chats are amber 'Waiting — no agent yet' until an agent joins) and stay readable; an agent can explicitly Reopen one from History (the reopening agent becomes joined; blocked visitors and older threads superseded by a newer chat are refused), otherwise the customer explicitly starts a new chat (a fresh unjoined thread linked to the same visitor by `visitor_key`, with remembered name/phone/email from `chat_visitor_profiles`, asked at most once per visitor, skip included). Customer attachments are sent by the widget as base64 JSON to `POST /api/conversations/:identifier/attach-json` (cross-origin multipart never reaches the app on this host); the multipart `/upload` endpoint remains for console/API clients with identical validation. Legacy `resolved` rows count as closed. While the admin types, the widget shows a real typing indicator. The context panel shows only data the service really stores (name, status, started, message counts, last shop page, device/browser, country/city and visitor language/timezone when known, recent orders for signed-in customers); the customer's chat identifier is never shown or sent to the console (audit leak fix).
  - 5 wrong passwords in 5 minutes locks the login out for 5 minutes (with a live ticking countdown on the login page)
- **Widget presence + typing** (customer API): `GET /api/presence` returns `{ online }` — true only while an admin has used the console in the last 10 minutes, so the widget's "Online" line is honest; `GET /api/conversations/:identifier/typing` returns `{ typing }` while the admin is typing in that thread. The widget also sends the shop page it is on (`page` in the send body) so the console can show it.
- **Schema upgrades on boot**: `lib/schema.js` (`ensureChatSchema`) adds `chat_conversations.status` and `chat_conversations.last_page` with guarded `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, and creates `chat_admin_users` (the separate chat login) `IF NOT EXISTS`, before the service listens; a failure is logged and the service still starts. `sql/schema.sql` carries the same for fresh installs.
- **Polling only** — no socket.io, so it stays reliable on cPanel / Passenger.
- **Health**: `GET /health` returns `{ "ok": true }`.

## Run locally

```sh
cd chat-service
npm install
cp .env.example .env   # fill in real values — .env is never committed
node server.js         # listens on $PORT (default 3001)
```

## DEPLOY — cPanel steps (parent runs these; the service is NOT live until they are done)

The service is **NOT yet live**. It goes live only after ALL of
these steps are done on the server:

1. **Subdomain** — cPanel > Subdomains: create `chat.goince.com`,
   document root e.g. `public_html/chat` (any empty folder; the Node
   app root below is what matters, not the document root).
2. **Second Node.js app** — cPanel > Setup Node.js App > Create
   Application:
   - Node.js version: 18 or newer (20 LTS recommended)
   - Application mode: Production
   - Application root: the folder holding this `chat-service/` code
     (e.g. `goince-chat-service` — deploy the repo's `chat-service/`
     folder there, or set the app root to the repo and the startup
     file to `chat-service/server.js`)
   - Startup file: `server.js`
   - Run `npm install` in that folder (dependencies: express,
     mysql2, express-session, bcryptjs, ejs)
3. **MySQL database + user** — cPanel > MySQL Databases: create a
   NEW database (e.g. `amarnosh_goince_chat`) and a NEW user, grant
   the user ALL PRIVILEGES on that database only. Then in
   cPanel > phpMyAdmin, open the new database and import
   `chat-service/sql/schema.sql` (creates `chat_conversations` +
   `chat_messages`, with `unread_admin` included).
   Also create a SECOND, read-only MySQL user for the SHOP database
   (the admin login reads it): grant that user SELECT only on the
   shop DB's `admins` and `roles` tables — nothing else, no writes:
   ```sql
   GRANT SELECT ON <shop_db>.admins TO 'goince_chat_ro'@'localhost';
   GRANT SELECT ON <shop_db>.roles TO 'goince_chat_ro'@'localhost';
   ```
   (Replace `<shop_db>` with the real shop database name. The
   one-off migration in step 6 additionally reads
   `chat_conversations` + `chat_messages` in the shop DB — grant
   SELECT on those two as well only if you run it.)
4. **Environment variables** — in the Node.js app's env (or a `.env`
   file in the app root — never in git), set every name below (values
   are secrets; see `.env.example` for placeholders and how to make them):
   - `CHAT_DB_HOST` (usually `localhost`)
   - `CHAT_DB_USER`
   - `CHAT_DB_PASSWORD`
   - `CHAT_DB_NAME`
   - `CHAT_DB_PORT` (usually `3306`)
   - `SHOP_DB_HOST` (usually `localhost`)
   - `SHOP_DB_USER` — the read-only user from step 3 (SELECT only
     on the shop DB's `admins` + `roles` tables)
   - `SHOP_DB_PASSWORD`
   - `SHOP_DB_NAME` — the shop database name
   - `SHOP_DB_PORT` (usually `3306`)
     The same `SHOP_DB_*` vars also serve the one-off migration
     script (step 6) — one set, not two. The service never writes
     to the shop DB and never logs the shop DB password.
   - `CHAT_SERVICE_SECRET` — long random string; the SAME value must
     be set as `CHAT_SERVICE_SECRET` in the SHOP app's environment
   - `CHAT_SESSION_SECRET` — long random string
   - `PORT` — set by cPanel itself
   - Phase 2 (optional): `CHAT_SHOP_API_URL` — the shop's HTTPS base
     for the order-status webhook (default `https://goince.com`);
     `CHAT_UPLOAD_DIR` — where chat photos/PDFs are stored (default:
     a `chat-uploads` folder BESIDE the app folder, e.g.
     `public_html/chat-uploads`, so copying a new `chat-service/`
     over the app never wipes uploads; the app creates it on boot
     and it must be writable by the Node app user).
   - Phase 3 (optional): `CHAT_CONSOLE_URL` — this console's public
     base for the conversation link in away-alert emails (default
     `https://expert.goince.com`). Away alerts + email transcripts
     are sent by the SHOP mailer via a secret-guarded webhook to
     `CHAT_SHOP_API_URL`; they start working once `EMAIL_USER` /
     `EMAIL_PASS` (Gmail App Password) are set in the SHOP .env and
     the alert address is set in console Settings — until then the
     Settings page shows a not-configured notice and nothing sends.
   The login uses the existing shop admin email + password, and only
   a shop admin whose effective permissions include Live chat
   (`chats.manage`) can sign in that way. If an admin's role has no
   Live chat permission, that login is refused — grant it in the
   shop's Admin > Staff & Roles. Separately, the owner can set a
   chat-only email + password in the shop admin panel (Settings >
   Messages > Chat Login); it is stored here as a bcrypt hash in
   `chat_admin_users` (created by the boot migration) and can be
   changed or removed from the same card.
5. **Shop app env** (same deploy) — in the SHOP app's environment add:
   - `CHAT_SERVICE_URL=https://chat.goince.com`
   - `CHAT_SERVICE_SECRET` — the same value as step 4
   Without these the shop keeps its pre-deploy behaviour (no widget
   change is visible and /admin/chats shows the old local list).
6. **Migrate old chats (if any)** — if the live shop DB holds any
   `chat_conversations` / `chat_messages` rows, copy them once:
   ```sh
   cd chat-service
   SHOP_DB_HOST=... SHOP_DB_USER=... SHOP_DB_PASSWORD=... SHOP_DB_NAME=... \
   CHAT_DB_HOST=... CHAT_DB_USER=... CHAT_DB_PASSWORD=... CHAT_DB_NAME=... \
   node scripts/migrate-from-shop.js
   ```
   It matches conversations by chat identifier and messages by
   (sender, message, created_at), preserves timestamps, and a second
   run copies nothing. Empty shop tables are a safe no-op. It never
   deletes anything from the shop DB. It uses the same `SHOP_DB_*` /
   `CHAT_DB_*` vars as the running service (step 4) — no second set
   of credentials.
7. **Restart both Node apps** (shop + chat) and check:
   - `https://chat.goince.com/health` returns `{"ok":true}`
   - `https://chat.goince.com/admin/login` signs in with the shop
     admin email + password (the same password as goince.com/admin);
     an admin without the Live chat permission is refused
   - The widget on https://goince.com opens, sends a message, and the
     reply from chat.goince.com appears in the widget.

## Verify (tests)

```sh
node scripts/test-chat-subdomain-service.js   # boots the service on a stubbed DB, real HTTP
node scripts/test-chat-widget.js              # widget jsdom sim + shop wiring
```

## Agents, join, sounds, video (feat/chat-agents-join-sounds-video)

- **Multiple agents**: `chat_admin_users` is the agent table. The old
  single Chat Login row becomes the owner agent (`shop_managed`);
  setting/clearing it from shop Settings > Messages touches only
  that identity and never deletes other agents (an email already
  used by another agent is refused 409). The owner adds / renames /
  resets / disables / deletes agents in console Settings > Agents;
  only owner-level sessions (the migrated Chat Login or the shop
  Owner) can manage agents or the global sound library. A shop
  Manager with `chats.manage` signs in as a non-owner agent.
- **Join / claim**: a chat is unjoined until an agent joins it
  (Join chat button, or replying — text or attachment; internal
  notes do not join). Opening/replying to a chat joined by someone
  else shows “X has already joined this chat” with Join anyway
  (explicit takeover) / View only; the server refuses a reply
  without takeover with 409, and the claim update is conditional so
  simultaneous joins have one winner. Leave returns a chat to
  unjoined (owner may unassign another agent). A closed chat cannot
  be joined and never rings; the customer's new chat starts
  unjoined. Join/leave/close
  takeover events are internal system rows (`event_type` set) —
  never sent to the widget or email transcripts.
- **Sounds**: the new-chat ring repeats (Settings > Sounds interval)
  while any open chat is unjoined and stops when someone joins;
  later customer messages in joined chats play the message sound
  once. Built-in sounds are WebAudio patterns (Classic ring, Soft
  chime, Bell, Pop, Gentle ding, Urgent triple); the owner can
  upload MP3/WAV/OGG (max 2 MB, magic-byte checked) — files live in
  `chat-uploads/sounds/` beside the app so deploy copy-over cannot
  wipe them, metadata in `chat_sounds`, served only to signed-in
  agents. Each browser enables sound with the top-bar Sound toggle;
  if the browser blocks audio the toggle says “Sound: Tap to
  enable” instead of pretending to ring.
- **Video**: customers and agents can send MP4/WebM video (own
  owner cap, default 20 MB, Settings) alongside photos/PDF (own
  cap, default 5 MB). Type is sniffed from magic bytes (MP4 `ftyp`
  brands / WebM EBML+DocType); MOV and MKV get an honest refusal
  because browsers cannot play them inline. Videos play inline in
  the widget and console; `/uploads/:name` serves byte ranges via
  Express `sendFile`. The multipart parser buffers up to the
  largest enabled cap in memory (default 20 MB) and stops storing
  beyond it.


## Audit + completion build (feat/chat-audit-completion)

Fixes: empty-inbox poll, identifier/ip_hash/shop-context leak strip
from list payloads, honest Seen, blocked composer, profile
validation, internal-note typing leak, mobile Details drawer,
non-owner settings read-only (owner-only saves; agents set only
their own Online/Away), rolling sessions, security headers,
overnight operating-hours tail, order-status quota, upload orphan
cleanup, session-fixation regeneration, conversation-creation
rate limit.

Built features (all owner-controlled in console Settings where
applicable): customer typing indicator, paste/drag-drop upload
(widget + console), per-agent online/away status, resolution +
unanswered + first-response-target stats, auto-close inactive
chats (hours, 0 = off), console keyboard shortcuts (/ search,
j/k move, Enter open), bulk close/tag respecting join rules,
customer transcript download, CSAT comment, holiday away dates,
per-page greetings (product/cart/checkout), visitor
language/timezone context.

Not built (need credentials/cost/decisions): AI replies,
WhatsApp/Messenger omnichannel, auto-translate, cobrowsing,
voice/video calls, mobile SDK/apps, SMS alerts, departments/
routing/round-robin (join model fits the current team size).
Away email alerts already exist and wait on the shop Gmail App
Password (EMAIL_USER/EMAIL_PASS).

## Live typing preview (feat/chat-typing-preview)

Owner ask: what the customer is typing should be visible in real
time. While Settings > Live typing preview is ON (default), the
widget sends the customer's unsent draft text (debounced 500ms,
max ~900ms during continuous typing, capped at 500 chars, erased
draft syncs at once) to `POST /api/conversations/:identifier/typing`
as `{ draft }`. Drafts are held **in memory only** in the chat
service (10s idle expiry; cleared on send, erase, close, block,
delete, or the owner turning the feature off) — never in the
database, transcripts, exports, search, stats or emails, and
never sent back to the widget. The console thread shows
"Customer is typing: …" above the composer (textContent only),
kept current by a lightweight `GET
/admin/conversations/:id/typing-preview` poll (~1s with a live
draft, ~1.5s idle, paused while the tab is hidden); the inbox
keeps only the `typing…` pill. Turning the toggle off stops the
widget sending, purges held drafts, and hides the preview.

## Console redesign + screenshot features (feat/chat-console-redesign)

Dark teal professional console (dark by default, Light toggle kept),
inbox sidebar with All / Active / My chats / Unjoined / Unread /
Closed views + welcome counts, Agents online panel (avatar, "(you)",
Online/Away), country-flag avatars (ISO code from the shop GeoIP
token; legacy country names mapped; initials fallback), thread
header with "In" badge + CSAT badge, "Visited before the chat" trail
(widget records last 10 shop page titles+paths, query strings never
stored), centered join/leave system events, agent avatar photos
(Settings → Agents, or My photo for agents; files in
`chat-uploads/avatars/`), read ticks (✓ / ✓✓), dashed-amber typing
preview with cursor, composer tabs Message / Whisper (internal
note) / Guide (owner notes in Settings), "/" saved-reply shortcuts
with search + arrow keys, and voice notes both ways (MediaRecorder;
WebM/OGG/M4A/MP3/WAV sniffed by magic bytes, played inline).
AI Suggest is deliberately not built (needs credentials/cost).
Guarded boot migration adds `country_code`, `visited_pages_json`
and `avatar_name`; no new dependencies.

Emoji/voice/preview/live-time sweep: on boot the service probes
INFORMATION_SCHEMA and CONVERTs any chat table that is not utf8mb4
yet (emoji used to store as "?" on utf8mb3/latin1 tables; old "?"
rows cannot be recovered). Attachments and voice notes stage in a
preview bar (play/view + caption + explicit Send/Cancel) on both
console and widget; voice recording shows a level meter and warns
on a silent microphone. Sidebar/bubble/Seen times tick live every
second ("36s ago", then minutes).

## Live page, auto-open, sounds, direct send, settings (feat/chat-batch2)

- **Live current page**: the widget reports the shop page the
  customer is on right now (path + title only, query strings never
  stored) on navigation and a 30s heartbeat to
  `POST /api/conversations/:identifier/page` (existing conversations
  only — browsing never creates a chat). The console thread bar,
  context panel and list rows show "Now viewing: <page>" with a
  ticking freshness label ("Last viewing" once the report is over
  90s old), updated on the fast typing poll. Guarded migration adds
  `current_page`, `current_page_title`, `current_page_at`.
- **Auto-open**: a new agent message (including after reopening a
  chat from History) auto-opens the minimized widget with a sound.
  Owner toggle in Settings → Sounds & alerts, default ON; the flag
  rides `/api/config` and every widget poll. History on first load
  never auto-opens.
- **Sounds everywhere**: 18 built-in WebAudio tones (chimes, bells,
  marimba, music box, pops, arpeggios — no audio files/CDN) plus
  owner uploads, selectable per event in Settings → Sounds &
  alerts with Preview: new-chat ring (until join), each new
  customer message in the console, each new agent message in the
  widget, and a message-sent pop on both sides. Volume control
  included; "No sound" is available per event except the ring. An
  uploaded widget/sent sound is served to the shop page from
  `/sounds/file/<unguessable name>`; the console copy stays
  signed-in only.
- **Direct send, no caption bar**: selecting/pasting/dropping a
  photo, video or PDF — or stopping a voice recording — sends it
  immediately on both widget and console (reverses the preview
  bar). Text already typed in the composer rides along as the
  caption; error notices still show. Copy-paste a photo works in
  the composer and anywhere on the open widget / thread page.
- **Settings tidy**: sticky section nav (Messages, Hours, Widget,
  Features, Email, Sounds & alerts, Agents, Saved replies, FAQ)
  with grouped cards, icons and help text, neon design kept; every
  existing setting keeps working.

## Preview, maximum sizes, browser history, auto-clear, inactivity (feat/chat-batch3)

- **Attachment preview before send** (supersedes batch-2 direct
  send): selecting, pasting or dropping a photo/video/PDF — or
  stopping a voice recording — shows a preview first on BOTH the
  widget and the console: photo thumbnail, video player, voice
  player with duration, PDF name/size, plus Send and Cancel
  buttons. There is no caption field; attachments send bare and
  text typed in the composer stays untouched.
- **Maximum sizes, equal both sides** (owner-lowerable per type in
  Settings → Features): photo **25 MB**, video **200 MB**,
  voice/audio **50 MB**, PDF/file **100 MB**. Defaults are the
  maximums; a stored pre-batch3 config's old small caps are raised
  to these once (`capsVersion`). The widget's base64-JSON parser
  limit is 280 MB (200 MB + ~37% base64/JSON inflation); multipart
  (console) buffers up to the largest enabled cap in memory.
  Errors name the exact limit. **Hosting risk:** very large
  uploads are buffered in memory and shared-hosting request
  timeouts may still cut a near-200 MB upload on a slow
  connection — the customer then sees a plain "could not send"
  and should send a smaller file. Upload rate limits are
  unchanged (10/min per visitor, 60/min per IP).
- **History tied to the browser**: the customer chat identifier
  lives only in the browser's localStorage (`glc-chat-id`).
  History is visible only while that storage remains; clearing
  browser/site storage creates a new identity with an empty
  history. The legacy `goince_chat_id` cookie is expired and never
  read, and the server never re-identifies a visitor by IP address
  or device fingerprint to restore an old chat (the IP hash is
  used only for spam blocking/rate limits, never for history).
  A signed-in shop account can still prefill name/orders into a
  new chat via the shop-signed context token, but it never
  restores previous chat history. Note: localStorage is per host,
  so `www.goince.com` and `goince.com` keep separate chat
  identities in the same browser, and existing customers get a
  fresh identity once when this ships (their old chats remain in
  the console; closed ones age out via auto-clear below).
  "Start new chat" after a close still starts a fresh conversation
  for the same browser identity.
- **Auto-clear / retention**: Settings → Chat history &
  auto-clear → "Keep closed chats": 7 / 30 / 90 days / Forever,
  **default 30 days**. Closed conversations older than that are
  deleted with their messages and uploaded files; orphan upload
  files (unreferenced, >1 day old) are deleted too. Open chats are
  never deleted. Blocked visitors stay blocked: their visitor key
  + IP hash are copied to `chat_blocked_visitors` before deletion
  (and written there when blocked). Cleanup runs shortly after
  boot and then daily, logs counts only, and Settings shows the
  last run + next check.
- **Auto-close on inactivity**: Settings → Auto-close inactive
  chats: 15m / 30m / 1h / 3h / 24h / Never, **default 15
  minutes**, scope **All chats** (default) or **Only
  agent-replied**. All chats: every open chat idle for the
  chosen time closes — joined or unjoined, bot-only, customer
  spoke last, human support requested — counted from the last
  activity (message from either side, bot reply, human-support
  request, typing; typing resets the idle clock). The only
  exception is a call in progress (ringing/accepted). A pending
  scheduled message does not block closing: it is cancelled
  with an internal note. A missed human-support request (asked,
  no agent ever replied) closes too, but a deduplicated
  follow-up ticket (source `auto-close`, high priority) + due
  task and an internal note are created first so it is not
  lost; if the ticket cannot be saved the chat stays open for
  the next sweep. Only agent-replied is the previous rule:
  joined + agent replied + customer silent, from the agent's
  last reply. A stored old-default 60 is migrated to 15 once
  (explicit Never/30m/3h/24h kept; re-choosing 1h afterwards
  sticks). The sweep runs on its own minute timer (plus a boot
  run and lazy ticks on widget/console traffic) and compares
  MySQL `UNIX_TIMESTAMP` epochs, so host/DB timezone differences
  cannot skew it; Settings shows the last check, closed count
  and reason counts (idle-all, idle-agent-replied,
  human-requested-followup, skipped-call, typing-active,
  scheduled-cancelled).
  On auto-close the customer sees "Chat closed automatically due
  to inactivity", the widget shows closed + Start new chat, the
  console moves it to History, and reopen still works.
- **Settings, one option per card**: every setting is its own
  clearly labelled card/row with a plain-English label, one-line
  help and its own control (toggle/select/input), grouped under
  section headings (Messages, Hours, Auto-close, Widget, Features,
  History & auto-clear, Email, Sounds & alerts with a separate
  picker per sound event, Agents, Saved replies, FAQ). No combined
  controls; changing one option never changes another.

- **Two-factor authentication (2FA)**: Settings → Security. Each
  chat agent (owner Chat Login included) turns 2FA on for their own
  account: confirm password, add the setup key / otpauth link to
  Google or Microsoft Authenticator (manual entry — `qrcode` is a
  shop-only dependency and none was added here), confirm the
  6-digit code, save the 10 one-time backup codes (shown once,
  copy/download/print; stored bcrypt-hashed). Sign-in then asks
  Step 2 of 2 (six digit boxes, or a backup code); 5 wrong codes
  lock code sign-in for 10 minutes. A shop-password sign-in whose
  email matches a 2FA-enabled agent must pass the same code.
  Disable/regenerate need password + code; the owner can Reset 2FA
  for a locked-out agent in Settings → Agents, and the Security tab
  shows the phpMyAdmin recovery SQL. Columns on `chat_admin_users`
  via the guarded boot migration.
- **Branding (logo + name)**: Settings → Branding (owner only).
  Upload a PNG/JPG/WebP logo (sniffed, max 2 MB; SVG refused for
  safety) and/or a brand name; preview, change, or remove/reset to
  the default 💬 mark. The logo (in `chat-uploads/branding/` under
  an unguessable name, served at `/branding/<name>`) and name show
  in the console menubar/sidebar, the sign-in page, and the website
  widget header/home (via `/api/config` `logoUrl`/`brandName`).
  Blank name = defaults ("Goince Live Chat" console/login, shop
  name in the widget).

## Voice/video calls + Cloudflare TURN relay (feat/chat-cloudflare-turn)

Browser-to-browser WebRTC calls in chat (Settings → Calls: calls
on/off, screen share on/off). Calls first try a direct connection
via public STUN. The optional **Cloudflare TURN relay** carries
calls on strict NAT/office/mobile networks where direct fails:

- Owner/Admin only, in Settings → Calls: enable toggle, TURN
  **Key ID** + **API Token** (the Cloudflare TURN secret; password
  field, stored server-side in `chat_settings`, never shown back
  and never sent to a browser), status (Not configured /
  Configured — not tested yet / Connected / Error) and a
  **Save + test TURN connection** button.
- Owner steps: dash.cloudflare.com → **Realtime → TURN Server →
  Create TURN key** → copy the Key ID (uid) and the secret (shown
  once) → paste both in Settings → Calls → enable → test.
  goince.com does not need to move to Cloudflare. Cloudflare's
  first 1,000 GB/month of TURN egress is free, then $0.05/GB.
- Server-side only, `lib/chat-turn.js` exchanges the secret at
  `POST https://rtc.live.cloudflare.com/v1/turn/keys/{keyId}/credentials/generate-ice-servers`
  for short-lived (1 hour) ICE credentials, cached until near
  expiry and shared by live calls. Credentials are served only to
  authorized participants of an active call
  (`GET .../call/ice-servers`, customer identifier / joined agent
  or owner / agent answering a ringing customer call).
- TURN off, not configured, or Cloudflare error: clients get the
  public STUN list and the call is still attempted exactly as
  before — TURN can only help, never block a call.
