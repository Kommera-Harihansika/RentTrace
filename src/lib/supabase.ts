import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { refFromProjectUrl } from '@shared/supabase-ref';

// Vite reads .env only when `npm run dev` starts — restart it after editing .env.
const url = (import.meta.env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
const anon = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

/** Public project ref (part of the URL, not a secret) — shown in error messages to help spot project mix-ups. */
export const supabaseProjectRef = refFromProjectUrl(url);

/** Explains a misconfigured URL instead of failing later with a vague "Failed to fetch". */
export const supabaseConfigError: string | null =
  url && !supabaseProjectRef
    ? `VITE_SUPABASE_URL is not a valid Supabase project URL. It must look like https://<project-ref>.supabase.co with no quotes, spaces or path.`
    : null;

/**
 * When Google sign-in or an email link fails, Supabase redirects back with ?error=… or #error=…
 * The Supabase library only logs that in debug mode, so we capture it here — before the client
 * initialises — and show it on the sign-in / reset pages.
 */
function readAuthErrorFromUrl(): { code: string; message: string } | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const get = (k: string) => params.get(k) ?? hash.get(k);
  const error = get('error');
  const description = get('error_description');
  const code = get('error_code') ?? error ?? '';
  if (!error && !description) return null;
  // Remove the error from the address bar so a refresh doesn't show it again.
  try {
    window.history.replaceState(null, '', window.location.pathname);
  } catch {
    /* ignore */
  }
  return { code, message: friendlyAuthError(code, description ?? error ?? 'Unknown error') };
}

export function friendlyAuthError(code: string, raw: string): string {
  const text = raw.replace(/\+/g, ' ');
  if (code === 'otp_expired' || /link is invalid or has expired|expired/i.test(text))
    return 'This link has expired or was already used. Request a new one, and open the newest email.';
  if (/database error saving new user/i.test(text))
    return 'Supabase could not create your RentTrace profile. Make sure both migration SQL files were run on THIS Supabase project and that a shop exists (run `npm run seed:demo` or insert a shop).';
  if (/provider is not enabled|unsupported provider/i.test(text))
    return 'Google sign-in is not enabled for this Supabase project (Authentication → Sign In / Providers → Google).';
  if (code === 'access_denied') return `Sign-in was cancelled or denied: ${text}`;
  return `Sign-in failed: ${text}`;
}

let capturedAuthUrlError = readAuthErrorFromUrl();
/** The error Supabase put in the URL on this page load, until a sign-in succeeds. */
export const getInitialAuthUrlError = () => capturedAuthUrlError;
export const clearInitialAuthUrlError = () => {
  capturedAuthUrlError = null;
};

/** Browser client: public anon key + the user's session. Used for Auth and Realtime reads only. */
export const supabase: SupabaseClient | null =
  url && anon && !supabaseConfigError
    ? createClient(url, anon, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } })
    : null;
/** Dev-only offline preview (scripts/local-preview.ts). Always false in production builds. */
export const previewMode = import.meta.env.DEV && import.meta.env.VITE_LOCAL_PREVIEW === 'true';
export const supabaseConfigured = !!supabase || previewMode;
