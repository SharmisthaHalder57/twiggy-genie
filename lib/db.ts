import { Pool } from 'pg';
import { dataset } from './dataset';
import { loadCatalogue } from './load';

export type Query = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisines TEXT[] NOT NULL,
  rating REAL NOT NULL, lat DOUBLE PRECISION NOT NULL, lon DOUBLE PRECISION NOT NULL,
  is_open BOOLEAN NOT NULL DEFAULT TRUE, opens TEXT, closes TEXT, description TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  cuisine TEXT NOT NULL DEFAULT '', food_type TEXT NOT NULL, jain BOOLEAN NOT NULL,
  spice INT NOT NULL, allergens TEXT[] NOT NULL, price INT NOT NULL, prep_min INT NOT NULL, rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants(city);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '', city TEXT NOT NULL, lat DOUBLE PRECISION, lon DOUBLE PRECISION,
  diet TEXT NOT NULL, allergens TEXT[] NOT NULL DEFAULT '{}', budget INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  snapshot JSONB NOT NULL, high_value_ack BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  snapshot JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'PLACED',
  placed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);
CREATE TABLE IF NOT EXISTS chats (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data JSONB NOT NULL
);
`;

/** Creates tables and seeds an empty database. The lock stops two cold starts from doing it at once. */
async function prepare(pool: Pool) {
  const client = await pool.connect();
  const query: Query = async <T>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[];
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(727274)');
    await client.query(SCHEMA);
    const [row] = await query('SELECT count(*)::int AS n FROM restaurants');
    if (row.n === 0) await loadCatalogue(query, dataset());
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function connect(): Promise<Query> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = new Pool({ connectionString: url, max: 3 });
    await prepare(pool);
    return async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[];
  }
  if (process.env.VERCEL) throw new Error('DATABASE_URL is required on Vercel');
  // Local development and tests: in-memory Postgres.
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  await db.exec(SCHEMA);
  const query: Query = async <T>(sql: string, params: unknown[] = []) =>
    (await db.query(sql, params as any[])).rows as T[];
  await loadCatalogue(query, dataset());
  return query;
}

const globals = globalThis as { __twiggyDb?: Promise<Query> };

export const q: Query = async (sql, params) => {
  globals.__twiggyDb ??= connect();
  return (await globals.__twiggyDb)(sql, params);
};
