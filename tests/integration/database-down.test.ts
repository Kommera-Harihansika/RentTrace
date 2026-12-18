/** When the database can't be reached, sign-in must explain why (503) instead of a generic 500. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type pg from 'pg';
import { createApp } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';
import { MemoryService } from '../../server/memory/service.js';
import { MemoryStorage, TokenAuth } from '../support/doubles.js';
import { createHarness, type Harness } from '../support/harness.js';

const failing = (code: string, message: string) => {
  const fail = () => Promise.reject(Object.assign(new Error(message), { code }));
  return { query: fail, connect: fail, end: async () => undefined, on: () => undefined } as unknown as pg.Pool;
};
const appWith = (db: pg.Pool) =>
  createApp({
    config: loadConfig({ NODE_ENV: 'test', CRON_SECRET: 'x' } as NodeJS.ProcessEnv),
    db, auth: new TokenAuth(), authAdmin: new TokenAuth(), storage: new MemoryStorage(),
    memory: new MemoryService(db, null, { bankPrefix: 'down', flushTimeoutMs: 100 }), ai: null,
  });

describe('database unavailable', () => {
  let h: Harness;
  let userId: string;
  beforeAll(async () => {
    h = await createHarness();
    userId = (await h.db.query(`select id from public.profiles where role = 'customer' limit 1`)).rows[0]?.id
      ?? (await h.db.query(`select id from public.profiles limit 1`)).rows[0].id;
  });
  afterAll(async () => h?.close());

  it('direct Supabase host not found → 503 that names the fix, never the URL', async () => {
    const res = await request(appWith(failing('ENOTFOUND', 'getaddrinfo ENOTFOUND db.vpijjwdknhelsnphukjm.supabase.co')))
      .get('/api/me').set('Authorization', `Bearer test-token:${userId}`).expect(503);
    expect(res.body.error.code).toBe('database_unavailable');
    expect(res.body.error.message).toMatch(/Session pooler/);
    expect(res.body.error.message).not.toMatch(/postgres(ql)?:\/\//);
  });

  it('wrong password → 503 explaining the password', async () => {
    const res = await request(appWith(failing('28P01', 'password authentication failed for user "postgres"')))
      .get('/api/me').set('Authorization', `Bearer test-token:${userId}`).expect(503);
    expect(res.body.error.message).toMatch(/password/);
  });

  it('a healthy database still signs in normally', async () => {
    const res = await request(h.app).get('/api/me').set('Authorization', `Bearer test-token:${userId}`).expect(200);
    expect(res.body.user.id).toBe(userId);
  });

  it('a real non-database bug still returns the generic 500', async () => {
    const res = await request(appWith(failing('', 'something unrelated'))).get('/api/me').set('Authorization', `Bearer test-token:${userId}`).expect(500);
    expect(res.body.error.code).toBe('internal');
  });
});

import { createPool } from '../../server/lib/db.js';
describe('dropped database connections', () => {
  it('an idle connection killed by the database does not crash the server, and the next query works', async () => {
    const url = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:54329/postgres';
    const pool = createPool(url, { max: 2 });
    const pid = (await pool.query('select pg_backend_pid() as pid')).rows[0].pid; // now idle in the pool
    const killer = createPool(url, { max: 1 });
    await killer.query('select pg_terminate_backend($1)', [pid]);
    await new Promise((r) => setTimeout(r, 300)); // the pool emits 'error' here; unhandled it would exit the process
    const again = await pool.query('select 1 as ok');
    expect(again.rows[0].ok).toBe(1);
    await killer.end();
    await pool.end();
  });
});
