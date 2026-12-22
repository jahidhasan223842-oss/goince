// Read-only pool to the SHOP database, for the admin login only.
//
// The chat service verifies its admin login against the shop's own
// admin accounts (chat-service/lib/shop-auth.js): it SELECTs the
// admins + roles tables and nothing else, and never writes to the
// shop DB. The MySQL user in SHOP_DB_USER must therefore have SELECT
// only on those two tables (see ../.env.example for the GRANTs).
// Credentials come only from this service's environment (SHOP_DB_*);
// the same vars also serve the one-off migration script
// (scripts/migrate-from-shop.js), so there is one set, not two.
'use strict';

const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.SHOP_DB_HOST || 'localhost',
  user: process.env.SHOP_DB_USER || '',
  password: process.env.SHOP_DB_PASSWORD || '',
  database: process.env.SHOP_DB_NAME || '',
  port: process.env.SHOP_DB_PORT ? Number(process.env.SHOP_DB_PORT) : 3306,
  waitForConnections: true,
  connectionLimit: 2,
  // fix/process-cause: bounded queue (was 0 = unbounded) +
  // idle connection released after 30s; this pool only serves
  // admin-login checks.
  queueLimit: 10,
  maxIdle: 1,
  idleTimeout: 30000,
  charset: 'utf8mb4',
});

module.exports = pool;
