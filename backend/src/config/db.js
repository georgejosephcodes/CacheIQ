// src/config/db.js
// PostgreSQL connection pool using the `pg` library.

import pg from 'pg';
import 'dotenv/config';

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL ?? '';
const useSsl =
  process.env.DATABASE_SSL === 'true' ||
  /sslmode=require/i.test(connectionString) ||
  /\.amazonaws\.com/i.test(connectionString);

const pool = new Pool({
  connectionString,
  ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  max: 10,              // max pool size
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => {
  console.error('[DB] Unexpected pool error:', err.message);
});

export default pool;

