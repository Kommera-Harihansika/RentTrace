/**
 * LOCAL PREVIEW ONLY — never deployed.
 * Runs the real API + real PostgreSQL + real Hindsight without a Supabase project, so the UI can be
 * explored offline. Supabase Auth and Storage are replaced by a demo-password login and a local
 * folder. Start with:  LOCAL_DATABASE_URL=... HINDSIGHT_API_URL=... npx tsx scripts/local-preview.ts
 * and the frontend with VITE_LOCAL_PREVIEW=true npm run dev:web
 */
import 'dotenv/config';
import express from 'express';
import { mkdirSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createPool, one } from '../server/lib/db.js';
import type { EvidenceStorage } from '../server/lib/storage.js';
import { HindsightMemoryStore } from '../server/memory/store.js';
import { MemoryService } from '../server/memory/service.js';
import { GroqAi } from '../server/ai/groq.js';
import { DEMO_PASSWORD, seedDemo } from './lib/seed-core.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DB_URL = process.env.LOCAL_DATABASE_URL ?? 'postgresql://postgres@localhost:54329/renttrace_preview';
const FILES = path.join(ROOT, '.preview-files');

class DiskStorage implements EvidenceStorage {
  async upload(p: string, data: Buffer) {
    const full = path.join(FILES, p);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data);
  }
  async signedUrl(p: string) {
    return `/preview-files/${p}`;
  }
  async download(p: string) {
    return readFile(path.join(FILES, p)).catch(() => null);
  }
  async remove(paths: string[]) {
    for (const p of paths) await rm(path.join(FILES, p), { force: true });
  }
}

async function ensureDatabase(fresh: boolean) {
  const admin = new pg.Client({ connectionString: DB_URL.replace(/\/[^/]*$/, '/postgres') });
  await admin.connect();
  const name = DB_URL.split('/').pop()!;
  if (fresh) await admin.query(`drop database if exists ${name} with (force)`);
  const exists = (await admin.query('select 1 from pg_database where datname = $1', [name])).rowCount;
  if (!exists) await admin.query(`create database ${name}`);
  await admin.end();
  const c = new pg.Client({ connectionString: DB_URL });
  await c.connect();
  await c.query(readFileSync(path.join(ROOT, 'tests/support/supabase-stub.sql'), 'utf8'));
  for (const f of readdirSync(path.join(ROOT, 'supabase/migrations')).sort()) await c.query(readFileSync(path.join(ROOT, 'supabase/migrations', f), 'utf8'));
  await c.end();
}

async function main() {
  const fresh = process.argv.includes('--fresh');
  await ensureDatabase(fresh);
  if (fresh) await rm(FILES, { recursive: true, force: true });
  mkdirSync(FILES, { recursive: true });
  const db = createPool(DB_URL);
  const storage = new DiskStorage();
  const store = process.env.HINDSIGHT_API_URL ? new HindsightMemoryStore(process.env.HINDSIGHT_API_URL, process.env.HINDSIGHT_API_KEY) : null;
  const prefix = process.env.HINDSIGHT_BANK_PREFIX ?? `preview${Date.now().toString(36).slice(-4)}`;
  const memory = new MemoryService(db, store, { bankPrefix: prefix, flushTimeoutMs: 15000 });
  const ai = process.env.GROQ_API_KEY ? new GroqAi(process.env.GROQ_API_KEY, process.env.GROQ_TEXT_MODEL ?? 'openai/gpt-oss-120b', process.env.GROQ_VISION_MODEL ?? 'qwen/qwen3.8-27b') : null;

  if (!(await one(db, `select 1 from public.shops where slug = 'renttrace-demo'`))) {
    await seedDemo({
      db, storage, memory,
      createUser: async (email, _pw, name) => (await one<{ id: string }>(db, `insert into auth.users (email, raw_user_meta_data) values ($1,$2) on conflict (email) do update set email = excluded.email returning id`, [email, JSON.stringify({ full_name: name, shop_slug: 'renttrace-demo' })]))!.id,
    });
  }

  const tokenAuth = {
    verify: async (t: string) => (/^preview:[0-9a-f-]{36}$/.test(t) ? { id: t.slice(8), email: null } : null),
    createUser: async (input: { email: string; fullName: string }) => (await one<{ id: string }>(db, `insert into auth.users (email, raw_user_meta_data) values ($1,$2) returning id`, [input.email, JSON.stringify({ full_name: input.fullName, shop_slug: 'renttrace-demo' })]))!.id,
    deleteUser: async () => undefined,
  };
  const config = loadConfig({ ...process.env, NODE_ENV: 'development', HINDSIGHT_BANK_PREFIX: prefix } as NodeJS.ProcessEnv);
  const outer = express();
  outer.use(express.json());
  // Preview-only credential store (hashed). Hosted deployments use Supabase Auth instead.
  await db.query(`create table if not exists public._preview_credentials (email text primary key, salt text not null, hash text not null)`);
  await db.query(`revoke all on public._preview_credentials from anon, authenticated`);
  const hash = (pw: string, salt: string) => scryptSync(pw, salt, 32).toString('hex');
  const checkPassword = async (email: string, pw: string) => {
    const c = await one<{ salt: string; hash: string }>(db, 'select salt, hash from public._preview_credentials where email = lower($1)', [email]);
    if (c) return timingSafeEqual(Buffer.from(hash(pw, c.salt), 'hex'), Buffer.from(c.hash, 'hex'));
    return pw === DEMO_PASSWORD; // seeded demo accounts
  };

  outer.post('/api/preview/login', async (req, res) => {
    const email = String(req.body?.email ?? '').trim();
    const password = String(req.body?.password ?? '');
    const p = await one<{ id: string }>(db, 'select id from public.profiles where lower(email) = lower($1)', [email]);
    if (!p || !(await checkPassword(email, password))) return res.status(401).json({ error: { message: 'Invalid email or password' } });
    res.json({ token: `preview:${p.id}` });
  });

  outer.post('/api/preview/register', async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const fullName = String(req.body?.full_name ?? '').trim().slice(0, 120);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: { message: 'Enter a valid email address.' } });
    if (password.length < 8) return res.status(400).json({ error: { message: 'Use at least 8 characters for your password.' } });
    if (!fullName) return res.status(400).json({ error: { message: 'Enter your name.' } });
    if (await one(db, 'select 1 from auth.users where lower(email) = $1', [email])) return res.status(409).json({ error: { message: 'An account with this email already exists. Sign in instead.' } });
    // The same database trigger as production creates a CUSTOMER profile.
    const u = (await one<{ id: string }>(db, `insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, JSON.stringify({ full_name: fullName, shop_slug: 'renttrace-demo' })]))!;
    const salt = randomBytes(16).toString('hex');
    await db.query('insert into public._preview_credentials (email, salt, hash) values ($1,$2,$3)', [email, salt, hash(password, salt)]);
    res.status(201).json({ token: `preview:${u.id}` });
  });
  outer.use('/preview-files', express.static(FILES));
  outer.use(createApp({ config, db, auth: tokenAuth, authAdmin: tokenAuth, storage, memory, ai }));
  const port = Number(process.env.PORT ?? 3001);
  outer.listen(port, () => console.log(`Local preview API on http://localhost:${port} · Hindsight ${store ? 'on' : 'off'} · Groq ${ai ? 'on' : 'off'} · bank prefix ${prefix}`));
  if (!existsSync(FILES)) mkdirSync(FILES);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
