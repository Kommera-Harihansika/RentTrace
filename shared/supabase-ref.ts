/**
 * Helpers to find WHICH Supabase project a URL, connection string or key belongs to.
 * The project "ref" (e.g. "abcdwxyz1234") is public — it is part of your project URL —
 * so it is safe to print. Secrets themselves are never returned.
 */

/** https://<ref>.supabase.co  →  <ref> */
export function refFromProjectUrl(url: string | undefined | null): string | null {
  const m = /^https:\/\/([a-z0-9]{15,30})\.supabase\.co\/?$/i.exec((url ?? '').trim());
  return m ? m[1].toLowerCase() : null;
}

/**
 * Postgres connection string → ref.
 * Pooler: postgresql://postgres.<ref>:pw@aws-0-xx.pooler.supabase.com:6543/postgres
 * Direct: postgresql://postgres:pw@db.<ref>.supabase.co:5432/postgres
 */
export function refFromDatabaseUrl(dbUrl: string | undefined | null): string | null {
  const s = (dbUrl ?? '').trim();
  const pooler = /^postgres(?:ql)?:\/\/postgres\.([a-z0-9]{15,30})[:@]/i.exec(s);
  if (pooler) return pooler[1].toLowerCase();
  const direct = /@db\.([a-z0-9]{15,30})\.supabase\.co/i.exec(s);
  return direct ? direct[1].toLowerCase() : null;
}

/** Legacy anon / service_role keys are JWTs containing the project ref. New sb_publishable_/sb_secret_ keys are not. */
export function refFromKey(key: string | undefined | null): { kind: 'legacy-jwt' | 'publishable' | 'secret' | 'unknown' | 'missing'; ref: string | null; role: string | null } {
  const k = (key ?? '').trim();
  if (!k) return { kind: 'missing', ref: null, role: null };
  if (k.startsWith('sb_publishable_')) return { kind: 'publishable', ref: null, role: 'anon' };
  if (k.startsWith('sb_secret_')) return { kind: 'secret', ref: null, role: 'service_role' };
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = JSON.parse(atob(b64)); // atob exists in browsers and Node 16+
      return { kind: 'legacy-jwt', ref: typeof json.ref === 'string' ? json.ref : null, role: typeof json.role === 'string' ? json.role : null };
    } catch {
      return { kind: 'unknown', ref: null, role: null };
    }
  }
  return { kind: 'unknown', ref: null, role: null };
}

export interface ConfigInput {
  SUPABASE_URL?: string;
  DATABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

/** Human-readable warnings about values that point at DIFFERENT Supabase projects. No secrets in the output. */
export function supabaseConfigWarnings(env: ConfigInput): string[] {
  const out: string[] = [];
  const main = refFromProjectUrl(env.SUPABASE_URL);
  if (env.SUPABASE_URL && !main) out.push('SUPABASE_URL is not in the form https://<project-ref>.supabase.co (check for spaces, quotes or a trailing path).');
  const vite = env.VITE_SUPABASE_URL !== undefined ? refFromProjectUrl(env.VITE_SUPABASE_URL) : undefined;
  if (env.VITE_SUPABASE_URL !== undefined && !vite) out.push('VITE_SUPABASE_URL is not in the form https://<project-ref>.supabase.co.');
  if (main && vite && main !== vite) out.push(`VITE_SUPABASE_URL (project ${vite}) and SUPABASE_URL (project ${main}) point to DIFFERENT Supabase projects.`);
  const db = refFromDatabaseUrl(env.DATABASE_URL);
  if (env.DATABASE_URL && !db) out.push('DATABASE_URL does not look like a Supabase connection string (expected postgres.<project-ref>@...pooler.supabase.com or db.<project-ref>.supabase.co).');
  out.push(...databaseUrlProblems(env.DATABASE_URL));
  if (main && db && main !== db) out.push(`DATABASE_URL belongs to project ${db}, but SUPABASE_URL is project ${main}. The server would read profiles from a different database than the one you sign in to.`);
  for (const [name, val] of [['SUPABASE_SERVICE_ROLE_KEY', env.SUPABASE_SERVICE_ROLE_KEY], ['SUPABASE_ANON_KEY', env.SUPABASE_ANON_KEY], ['VITE_SUPABASE_ANON_KEY', env.VITE_SUPABASE_ANON_KEY]] as const) {
    if (val === undefined) continue;
    const k = refFromKey(val);
    if (k.kind === 'legacy-jwt' && main && k.ref && k.ref !== main) out.push(`${name} was issued for project ${k.ref}, but SUPABASE_URL is project ${main}.`);
    if (name === 'SUPABASE_SERVICE_ROLE_KEY' && (k.kind === 'publishable' || (k.kind === 'legacy-jwt' && k.role === 'anon'))) out.push('SUPABASE_SERVICE_ROLE_KEY contains the PUBLIC (anon/publishable) key. It must be the secret / service_role key.');
    if (name !== 'SUPABASE_SERVICE_ROLE_KEY' && (k.kind === 'secret' || (k.kind === 'legacy-jwt' && k.role === 'service_role'))) out.push(`${name} contains the SECRET key. Use the public anon/publishable key here and rotate the secret key in Supabase.`);
  }
  return out;
}

/** Supabase's direct host (db.<ref>.supabase.co) is IPv6-only; most home/college networks and Vercel need the pooler. */
export function databaseUrlProblems(dbUrl: string | undefined | null): string[] {
  const s = (dbUrl ?? '').trim();
  const out: string[] = [];
  if (!s) return out;
  if (/\[YOUR-PASSWORD\]/i.test(s)) out.push('DATABASE_URL still contains the placeholder [YOUR-PASSWORD]. Replace it (including the brackets) with your database password.');
  if (/@db\.[a-z0-9]{15,30}\.supabase\.co/i.test(s))
    out.push('DATABASE_URL uses the DIRECT connection (db.<project>.supabase.co), which only works over IPv6 and fails on most networks and on Vercel. In Supabase click Connect → Method: Session pooler, and use that string (host ends in pooler.supabase.com).');
  return out;
}

/** Turns a Postgres connection error into a plain explanation (never includes the URL or password). */
export function explainDatabaseError(err: unknown): string | null {
  const e = err as { code?: string; message?: string };
  const code = e?.code ?? '';
  const msg = String(e?.message ?? '');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return 'the database address in DATABASE_URL could not be found. If it is db.<project>.supabase.co, switch to the Session pooler connection string (Supabase → Connect). Otherwise check your internet connection.';
  if (code === '28P01' || /password authentication failed/i.test(msg))
    return 'the database password in DATABASE_URL was rejected. Reset it in Supabase → Project Settings → Database, then update DATABASE_URL (URL-encode special characters).';
  if (/tenant or user not found/i.test(msg))
    return 'the pooler does not recognise the user in DATABASE_URL. The user must be postgres.<project-ref> exactly as shown in Supabase → Connect.';
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH')
    return 'the database refused or could not route the connection. Check DATABASE_URL (host and port) and your network.';
  if (code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === '57P01' || code === '08006' || code === '08001' || code === '08003' || /connection terminated|timeout exceeded when trying to connect|connection timeout/i.test(msg))
    return 'the connection to the database timed out or was dropped. Check your internet connection and try again.';
  if (code === '53300' || /too many (connections|clients)/i.test(msg))
    return 'the database has too many open connections. Stop extra `npm run dev` windows and try again.';
  return null;
}
