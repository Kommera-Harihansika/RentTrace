import pg from 'pg';
import { logger } from './logger.js';
import { explainDatabaseError } from '../../shared/supabase-ref.js';

// Return DATE columns as 'YYYY-MM-DD' strings and NUMERIC as numbers.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export type Db = pg.Pool;
export type DbClient = pg.PoolClient;
export type Queryable = Pick<pg.Pool, 'query'>;

export function createPool(connectionString: string, opts: { max?: number } = {}): Db {
  const isLocal = /localhost|127\.0\.0\.1|host=\/tmp|@\/|%2Ftmp/.test(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max: opts.max ?? (process.env.VERCEL ? 3 : 10),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });
  // An idle connection dropped by the database (restart, pooler recycle, network blip) emits 'error' on the pool.
  // Without this listener Node treats it as unhandled and the whole API process exits. The pool discards the
  // broken client and opens a fresh one on the next query, so logging is all that is needed.
  pool.on('error', (err) => {
    logger.warn('Idle database connection was closed; it will be replaced on the next request', {
      code: (err as { code?: string }).code,
      reason: explainDatabaseError(err) ?? err.message,
    });
  });
  return pool;
}

export async function tx<T>(db: Db, fn: (c: DbClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function one<T = Record<string, unknown>>(q: Queryable, sql: string, params: unknown[] = []): Promise<T | null> {
  const r = await q.query(sql, params);
  return (r.rows[0] as T) ?? null;
}

export async function many<T = Record<string, unknown>>(q: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await q.query(sql, params);
  return r.rows as T[];
}
