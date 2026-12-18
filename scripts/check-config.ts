/**
 * Safe configuration check:  npm run check:config
 * Prints ONLY variable names, public project refs (they are part of your project URL) and yes/no
 * results. It never prints keys, passwords or tokens.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { refFromDatabaseUrl, refFromKey, refFromProjectUrl, supabaseConfigWarnings, explainDatabaseError } from '../shared/supabase-ref.js';

const root = path.resolve(import.meta.dirname, '..');
const envPath = path.join(root, '.env');
let problems = 0;
const ok = (m: string) => console.log(`  ✔ ${m}`);
const bad = (m: string) => {
  problems++;
  console.log(`  ✘ ${m}`);
};
const info = (m: string) => console.log(`  • ${m}`);

console.log('\n1. The .env file');
if (!existsSync(envPath)) {
  bad(`No .env file in ${root}. Run: Copy-Item .env.example .env`);
  process.exit(1);
}
const raw = readFileSync(envPath);
if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) bad('.env starts with an invisible BOM marker, which breaks the first setting. See the fix in the instructions.');
const text = raw.toString('utf8').replace(/^\uFEFF/, '');
const fileVars = dotenv.parse(text);
const seen = new Map<string, number>();
for (const line of text.split(/\r?\n/)) {
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
  if (!m) continue;
  seen.set(m[1], (seen.get(m[1]) ?? 0) + 1);
  if (/^\s|\s=|=\s/.test(line)) bad(`${m[1]}: remove spaces around "=" or at the start of the line.`);
  if (/=\s*["']/.test(line)) info(`${m[1]} is wrapped in quotes (allowed, but make sure there is no space inside them).`);
}
for (const [name, n] of seen) if (n > 1) bad(`${name} appears ${n} times. Keep only one line (the LAST one wins).`);
const required = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'DATABASE_URL', 'HINDSIGHT_API_URL', 'HINDSIGHT_API_KEY', 'GROQ_API_KEY'];
for (const name of required) (fileVars[name]?.trim() ? ok : bad)(`${name} ${fileVars[name]?.trim() ? 'is set' : 'is MISSING or empty'}`);

// Values set in the terminal ($env:...) override .env for the server and for Vite.
for (const name of [...required, 'VITE_LOCAL_PREVIEW', 'LOCAL_DATABASE_URL']) {
  const shell = process.env[name];
  if (shell === undefined) continue;
  if (name === 'VITE_LOCAL_PREVIEW') bad('VITE_LOCAL_PREVIEW is set in this terminal — the website runs in offline preview mode, not Supabase. Close this terminal and open a new one.');
  else if (shell !== fileVars[name]) bad(`${name} is also set in this terminal with a DIFFERENT value, which overrides .env. Close the terminal and open a new one.`);
}

console.log('\n2. Which Supabase project each value belongs to (project refs are public)');
const env = { ...fileVars };
info(`VITE_SUPABASE_URL      → ${refFromProjectUrl(env.VITE_SUPABASE_URL) ?? 'not a valid https://<ref>.supabase.co URL'}`);
info(`SUPABASE_URL           → ${refFromProjectUrl(env.SUPABASE_URL) ?? 'not a valid https://<ref>.supabase.co URL'}`);
info(`DATABASE_URL           → ${refFromDatabaseUrl(env.DATABASE_URL) ?? 'not recognised'}`);
for (const k of ['VITE_SUPABASE_ANON_KEY', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
  const r = refFromKey(env[k]);
  info(`${k.padEnd(22)} → ${r.kind === 'legacy-jwt' ? `legacy ${r.role} key for project ${r.ref}` : r.kind === 'publishable' ? 'publishable (public) key' : r.kind === 'secret' ? 'secret key' : r.kind}`);
}
const warnings = supabaseConfigWarnings(env);
if (warnings.length) warnings.forEach(bad);
else ok('All Supabase values point to the same project.');

const projectUrl = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
const ref = refFromProjectUrl(projectUrl);

console.log('\n3. Supabase Auth settings for this project');
if (ref && env.SUPABASE_ANON_KEY) {
  try {
    const r = await fetch(`${projectUrl}/auth/v1/settings`, { headers: { apikey: env.SUPABASE_ANON_KEY.trim() }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) bad(`Supabase Auth answered HTTP ${r.status}. The anon/publishable key probably belongs to another project.`);
    else {
      const s = (await r.json()) as { external?: Record<string, boolean>; mailer_autoconfirm?: boolean; disable_signup?: boolean };
      ok('Supabase Auth is reachable with your public key.');
      (s.external?.google ? ok : bad)(`Google provider ${s.external?.google ? 'is enabled' : 'is NOT enabled'} on project ${ref}.`);
      if (s.disable_signup) bad('Sign-ups are disabled for this project, so new Google users cannot be created.');
      info(`Email confirmation required for new sign-ups: ${s.mailer_autoconfirm ? 'no' : 'yes'}`);
    }
  } catch (e) {
    bad(`Could not reach ${projectUrl} ("Failed to fetch" in the browser has the same cause): ${(e as Error).message}`);
  }
} else info('Skipped (SUPABASE_URL or SUPABASE_ANON_KEY missing/invalid).');

console.log('\n4. Database behind DATABASE_URL');
if (env.DATABASE_URL) {
  const isLocal = /localhost|127\.0\.0\.1/.test(env.DATABASE_URL);
  const c = new pg.Client({ connectionString: env.DATABASE_URL.trim(), ssl: isLocal ? undefined : { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
  try {
    await c.connect();
    ok('Connected.');
    const t = await c.query(`select to_regclass('public.profiles') is not null as has_profiles, to_regclass('public.shops') is not null as has_shops`);
    if (!t.rows[0].has_profiles) bad('RentTrace tables are missing here: run both migration SQL files on THIS project (npm run db:migrate).');
    else {
      ok('RentTrace tables exist.');
      const shops = (await c.query('select count(*)::int as n from public.shops')).rows[0].n;
      (shops > 0 ? ok : bad)(`${shops} shop(s). ${shops ? '' : 'New users (including Google) cannot get a profile without a shop: run npm run seed:demo.'}`);
      const trig = (await c.query(`select count(*)::int as n from pg_trigger where tgname = 'on_auth_user_created'`)).rows[0].n;
      (trig ? ok : bad)(`Sign-up trigger ${trig ? 'is installed' : 'is MISSING (run the second migration file)'}.`);
      const orphans = (await c.query(`select count(*)::int as n from auth.users u left join public.profiles p on p.id = u.id where p.id is null`)).rows[0].n;
      (orphans === 0 ? ok : bad)(`${orphans} signed-up account(s) without a RentTrace profile.${orphans ? ' Those users will loop back to the sign-in page.' : ''}`);
    }
  } catch (e) {
    bad(`Could not connect: ${(e as Error).message.replace(/postgres(ql)?:\/\/[^@\s]+@/gi, 'postgresql://****@')}`);
    const why = explainDatabaseError(e);
    if (why) info(`Fix: ${why}`);
  } finally {
    await c.end().catch(() => undefined);
  }
} else info('Skipped (DATABASE_URL missing).');

console.log('\n5. RentTrace API on http://localhost:3001');
try {
  const r = await fetch('http://localhost:3001/api/health', { signal: AbortSignal.timeout(4000) });
  const h = (await r.json()) as { database?: boolean; supabase_project?: string | null; config_warnings?: string[] };
  ok(`API is running (database ${h.database ? 'connected' : 'NOT connected'}, project ${h.supabase_project ?? 'unknown'}).`);
  if (ref && h.supabase_project && h.supabase_project !== ref) bad('The RUNNING API uses a different project than .env — restart `npm run dev` so it reloads .env.');
  for (const w of h.config_warnings ?? []) bad(`API: ${w}`);
} catch {
  info('API not running right now (start it with `npm run dev`, then run this check again).');
}

console.log('\n6. Settings only you can check in the dashboards');
if (ref) {
  info(`Google Cloud → OAuth client → Authorized redirect URI must be exactly: https://${ref}.supabase.co/auth/v1/callback`);
  info('Supabase → Authentication → URL Configuration → Site URL: http://localhost:5173 (your Vercel URL after deploying)');
  info('Supabase → Authentication → URL Configuration → Redirect URLs must include: http://localhost:5173/**');
  info(`Make sure you are editing project ${ref} in the Supabase dashboard (it is in the dashboard address bar).`);
}
console.log(problems ? `\n${problems} problem(s) found — fix the ✘ lines above, then restart npm run dev.\n` : '\nNo problems found.\n');
process.exit(problems ? 1 : 0);
