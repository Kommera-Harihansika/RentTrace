import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
import { createApp } from '../../server/app.js';
import { createPool, type Db } from '../../server/lib/db.js';
import { loadConfig } from '../../server/config.js';
import { MemoryService } from '../../server/memory/service.js';
import { HindsightMemoryStore, type MemoryStore } from '../../server/memory/store.js';
import type { AiProvider } from '../../server/ai/provider.js';
import { MemoryStorage, TokenAuth } from './doubles.js';

const ROOT = path.resolve(__dirname, '../..');
export const PG_ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres@localhost:54329/postgres';
export const HINDSIGHT_TEST_URL = process.env.HINDSIGHT_TEST_URL ?? 'http://localhost:8888';

export async function hindsightReachable() {
  try {
    const r = await fetch(`${HINDSIGHT_TEST_URL}/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `rt_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new pg.Client({ connectionString: PG_ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = PG_ADMIN_URL.replace(/\/[^/]*$/, `/${name}`);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query(readFileSync(path.join(ROOT, 'tests/support/supabase-stub.sql'), 'utf8'));
  for (const f of readdirSync(path.join(ROOT, 'supabase/migrations')).sort()) {
    await c.query(readFileSync(path.join(ROOT, 'supabase/migrations', f), 'utf8'));
  }
  await c.end();
  return {
    url,
    drop: async () => {
      const a = new pg.Client({ connectionString: PG_ADMIN_URL });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}

export async function createAuthUser(db: Db, email: string, fullName: string, shopSlug?: string) {
  const r = await db.query(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, JSON.stringify({ full_name: fullName, shop_slug: shopSlug })]);
  return r.rows[0].id as string;
}

export interface Harness {
  app: ReturnType<typeof createApp>;
  db: Db;
  storage: MemoryStorage;
  memory: MemoryService;
  shopId: string;
  users: { admin: string; staff: string; alice: string; bob: string };
  token: (userId: string) => string;
  bankPrefix: string;
  close: () => Promise<void>;
}

export async function createHarness(opts: { store?: MemoryStore | null; ai?: AiProvider | null; useRealHindsight?: boolean } = {}): Promise<Harness> {
  const { url, drop } = await createTestDatabase();
  const db = createPool(url, { max: 5 });
  const shop = await db.query(`insert into public.shops (name, slug) values ('Test Rentals', 'test-rentals') returning id`);
  const shopId = shop.rows[0].id as string;
  const admin = await createAuthUser(db, 'admin@test.local', 'Asha Admin');
  const staff = await createAuthUser(db, 'staff@test.local', 'Sam Staff');
  const alice = await createAuthUser(db, 'alice@test.local', 'Alice Customer');
  const bob = await createAuthUser(db, 'bob@test.local', 'Bob Customer');
  await db.query(`update public.profiles set role = 'admin' where id = $1`, [admin]);
  await db.query(`update public.profiles set role = 'staff' where id = $1`, [staff]);

  const bankPrefix = `rtt${randomUUID().slice(0, 6)}`;
  let store: MemoryStore | null = opts.store ?? null;
  if (opts.useRealHindsight) store = new HindsightMemoryStore(HINDSIGHT_TEST_URL);
  const memory = new MemoryService(db, store, { bankPrefix, flushTimeoutMs: 15000 });
  const storage = new MemoryStorage();
  const config = loadConfig({ NODE_ENV: 'test', CRON_SECRET: 'test-cron-secret', HINDSIGHT_BANK_PREFIX: bankPrefix } as NodeJS.ProcessEnv);
  const app = createApp({
    config,
    db,
    auth: new TokenAuth((email, name, slug) => createAuthUser(db, email, name, slug)),
    authAdmin: new TokenAuth((email, name, slug) => createAuthUser(db, email, name, slug)),
    storage,
    memory,
    ai: opts.ai ?? null,
  });
  return {
    app,
    db,
    storage,
    memory,
    shopId,
    users: { admin, staff, alice, bob },
    token: (id) => `Bearer test-token:${id}`,
    bankPrefix,
    close: async () => {
      await db.end();
      await drop();
    },
  };
}

/** Small labelled JPEG for upload tests. */
export async function testJpeg(label = 'TEST', color = '#7a8ca3') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="100%" height="100%" fill="${color}"/><text x="20" y="100" font-size="24" fill="#fff">${label}</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

export const dayOffset = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
