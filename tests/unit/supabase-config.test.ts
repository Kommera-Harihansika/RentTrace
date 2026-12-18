import { describe, expect, it } from 'vitest';
import { databaseUrlProblems, explainDatabaseError, refFromDatabaseUrl, refFromKey, refFromProjectUrl, supabaseConfigWarnings } from '../../shared/supabase-ref.js';

const A = 'vpijjwdknhelsnphukjm';
const B = 'qmgqurigrjsxtorpzmcc';
const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.y`;

describe('Supabase project matching', () => {
  it('reads the project ref from URLs and connection strings', () => {
    expect(refFromProjectUrl(`https://${A}.supabase.co`)).toBe(A);
    expect(refFromProjectUrl(` https://${A}.supabase.co/ `)).toBe(A);
    expect(refFromProjectUrl(`https://${A}.supabase.co/rest/v1`)).toBeNull();
    expect(refFromProjectUrl(`"https://${A}.supabase.co"`)).toBeNull();
    expect(refFromDatabaseUrl(`postgresql://postgres.${B}:pw@aws-1-eu-west-2.pooler.supabase.com:6543/postgres`)).toBe(B);
    expect(refFromDatabaseUrl(`postgresql://postgres:pw@db.${A}.supabase.co:5432/postgres`)).toBe(A);
  });

  it('flags a DATABASE_URL from a different project (the Google sign-in loop)', () => {
    const w = supabaseConfigWarnings({
      SUPABASE_URL: `https://${A}.supabase.co`,
      VITE_SUPABASE_URL: `https://${A}.supabase.co`,
      DATABASE_URL: `postgresql://postgres.${B}:pw@aws-1-eu-west-2.pooler.supabase.com:6543/postgres`,
    });
    expect(w.join(' ')).toMatch(new RegExp(`DATABASE_URL belongs to project ${B}`));
  });

  it('flags frontend/backend URL mismatch and keys from another project', () => {
    const w = supabaseConfigWarnings({
      SUPABASE_URL: `https://${A}.supabase.co`,
      VITE_SUPABASE_URL: `https://${B}.supabase.co`,
      SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: B, role: 'service_role' }),
    });
    expect(w.some((x) => x.includes('DIFFERENT Supabase projects'))).toBe(true);
    expect(w.some((x) => x.includes(`issued for project ${B}`))).toBe(true);
  });

  it('flags swapped public/secret keys without revealing them', () => {
    const secret = 'sb_secret_abcdef123456';
    const w = supabaseConfigWarnings({ SUPABASE_URL: `https://${A}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: 'sb_publishable_xyz', VITE_SUPABASE_ANON_KEY: secret });
    expect(w).toHaveLength(2);
    expect(w.join(' ')).not.toContain(secret);
    expect(refFromKey(jwt({ ref: A, role: 'anon' }))).toEqual({ kind: 'legacy-jwt', ref: A, role: 'anon' });
  });

  it('is silent when everything matches', () => {
    expect(
      supabaseConfigWarnings({
        SUPABASE_URL: `https://${A}.supabase.co`,
        VITE_SUPABASE_URL: `https://${A}.supabase.co`,
        DATABASE_URL: `postgresql://postgres.${A}:pw@aws-1-eu-west-2.pooler.supabase.com:6543/postgres`,
        SUPABASE_ANON_KEY: 'sb_publishable_x',
        SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_y',
      }),
    ).toEqual([]);
  });
});

describe('database url problems', () => {
  it('flags the IPv6-only direct host and a leftover placeholder', () => {
    expect(databaseUrlProblems('postgresql://postgres:x@db.vpijjwdknhelsnphukjm.supabase.co:5432/postgres')[0]).toMatch(/Session pooler/);
    expect(databaseUrlProblems('postgresql://postgres.vpijjwdknhelsnphukjm:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres')[0]).toMatch(/placeholder/);
    expect(databaseUrlProblems('postgresql://postgres.vpijjwdknhelsnphukjm:abc@aws-0-ap-south-1.pooler.supabase.com:5432/postgres')).toEqual([]);
  });
  it('explains connection errors and ignores other errors', () => {
    expect(explainDatabaseError({ code: 'ENOTFOUND' })).toMatch(/could not be found/);
    expect(explainDatabaseError({ message: 'Tenant or user not found' })).toMatch(/postgres.<project-ref>/);
    expect(explainDatabaseError(new Error('boom'))).toBeNull();
  });
});
