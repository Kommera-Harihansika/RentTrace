/**
 * Applies supabase/migrations/*.sql to DATABASE_URL in order (each migration is idempotent).
 * Alternative: `supabase db push` with the Supabase CLI. Usage: npm run db:migrate
 */
import 'dotenv/config';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const dir = path.resolve(import.meta.dirname, '../supabase/migrations');
const client = new pg.Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false } });
await client.connect();
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
  process.stdout.write(`applying ${f} … `);
  await client.query(readFileSync(path.join(dir, f), 'utf8'));
  console.log('ok');
}
await client.end();
