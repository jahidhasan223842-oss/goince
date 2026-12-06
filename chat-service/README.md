# Goince live-chat service (chat.goince.com)

A small, separate live-chat service for goince.com. It is **NOT**
part of the shop app: chat conversations and messages live in its
**own database**. The one exception is the admin login — it verifies
the admin against the shop's own admin accounts (read-only SELECT
on the shop DB's `admins` + `roles` tables), so the admin signs in
with the **existing shop admin email + password** and no second
password exists. The service never writes to the shop DB.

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
- **Admin UI** (shop admin login, session cookie on chat.goince.com):
  - `/admin/login` — the admin signs in with their **existing shop
    admin email + password** (verified against the shop DB's `admins`
    table, bcrypt hash stored there). Sign-in is allowed only when
    that admin's effective shop permissions include **Live chat**
    (`chats.manage`); the Owner always has it, a staff account
    without it is refused with the same generic error as a wrong
    password. There is no separate chat password and no hash to
    generate.
  - `/admin` — conversation list (auto-refreshes every 10s, paused while hidden)
  - `/admin/conversations/:id` — reply view (auto-refreshes every 10s, paused while hidden)
  - 5 wrong passwords in 5 minutes locks the login out for 5 minutes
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
   There is NO separate chat admin password: the login uses the
   existing shop admin email + password, and only a shop admin whose
   effective permissions include Live chat (`chats.manage`) can sign
   in. If an admin's role has no Live chat permission, the login is
   refused — grant it in the shop's Admin > Staff & Roles.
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
