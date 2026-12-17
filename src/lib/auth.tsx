import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { previewMode, supabase } from './supabase';
import { api } from './api';

export type Role = 'admin' | 'staff' | 'customer';
export interface Me {
  id: string;
  email: string | null;
  role: Role;
  shopId: string;
  fullName: string;
}
interface Shop {
  id: string;
  name: string;
  currency: string;
}

interface AuthState {
  session: Session | null;
  me: Me | null;
  shop: Shop | null;
  loading: boolean;
  error: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, fullName: string) => Promise<{ needsConfirmation: boolean }>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  sendReset: (email: string) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setMe(null);
      setShop(null);
      return;
    }
    try {
      const r = await api.get<{ user: Me; shop: Shop }>('/me');
      setMe(r.user);
      setShop(r.shop);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setMe(null);
    }
  }, []);

  useEffect(() => {
    if (previewMode) {
      const t = localStorage.getItem('rt_preview_token');
      const s = t ? ({ access_token: t } as Session) : null;
      setSession(s);
      void loadProfile(s).finally(() => setLoading(false));
      return;
    }
    if (!supabase) {
      setLoading(false);
      return;
    }
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session);
      await loadProfile(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') void loadProfile(s);
    });
    return () => sub.subscription.unsubscribe();
  }, [loadProfile]);

  const value: AuthState = {
    session,
    me,
    shop,
    loading,
    error,
    async signIn(email, password) {
      if (previewMode) {
        const r = await fetch('/api/preview/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
        const j = await r.json();
        if (!r.ok) throw new Error(j?.error?.message ?? 'Sign-in failed');
        localStorage.setItem('rt_preview_token', j.token);
        const s = { access_token: j.token } as Session;
        setSession(s);
        await loadProfile(s);
        return;
      }
      if (!supabase) throw new Error('Supabase is not configured');
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
      setSession(data.session);
      await loadProfile(data.session);
    },
    async signUp(email, password, fullName) {
      if (previewMode) {
        const r = await fetch('/api/preview/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, full_name: fullName }) });
        const j = await r.json();
        if (!r.ok) throw new Error(j?.error?.message ?? 'Sign-up failed');
        localStorage.setItem('rt_preview_token', j.token);
        const s = { access_token: j.token } as Session;
        setSession(s);
        await loadProfile(s);
        return { needsConfirmation: false };
      }
      if (!supabase) throw new Error('Supabase is not configured');
      const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { full_name: fullName }, emailRedirectTo: `${window.location.origin}/login` } });
      if (error) throw new Error(error.message);
      if (data.session) await loadProfile(data.session);
      return { needsConfirmation: !data.session };
    },
    async signInWithGoogle() {
      if (previewMode || !supabase) throw new Error('Google sign-in needs a real Supabase project with the Google provider enabled (see DEPLOYMENT.md). In offline preview, use email sign-up or a demo account.');
      // Supabase redirects to Google and back; the session is picked up automatically on return.
      const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${window.location.origin}/login` } });
      if (error) throw new Error(error.message);
    },
    async signOut() {
      if (previewMode) localStorage.removeItem('rt_preview_token');
      await supabase?.auth.signOut();
      setMe(null);
      setSession(null);
    },
    async sendReset(email) {
      if (!supabase) throw new Error('Supabase is not configured');
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` });
      if (error) throw new Error(error.message);
    },
    async updatePassword(password) {
      if (!supabase) throw new Error('Supabase is not configured');
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw new Error(error.message);
    },
    refresh: () => loadProfile(session),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
