// Chat service database pool — its OWN MySQL database, separate from
// the shop's. Credentials come only from this service's environment
// (see .env.example); nothing here is shared with the shop app.
'use strict';

const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.CHAT_DB_HOST || 'localhost',
  user: process.env.CHAT_DB_USER || '',
  password: process.env.CHAT_DB_PASSWORD || '',
  database: process.env.CHAT_DB_NAME || '',
  port: process.env.CHAT_DB_PORT ? Number(process.env.CHAT_DB_PORT) : 3306,
  waitForConnections: true,
  connectionLimit: 5,
  queueLimit: 0,
  charset: 'utf8mb4',
});

module.exports = pool;
