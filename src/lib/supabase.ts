import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;

/** Browser client: public anon key + the user's session. Used for Auth and Realtime reads only. */
export const supabase: SupabaseClient | null = url && anon ? createClient(url, anon, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
/** Dev-only offline preview (scripts/local-preview.ts). Always false in production builds. */
export const previewMode = import.meta.env.DEV && import.meta.env.VITE_LOCAL_PREVIEW === 'true';
export const supabaseConfigured = !!supabase || previewMode;
