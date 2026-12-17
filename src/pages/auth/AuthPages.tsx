import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { getInitialAuthUrlError, previewMode, supabase } from '../../lib/supabase';
import { Button, ErrorState, Field, Input, Notice } from '../../components/ui';
import { Logo } from '../../components/Layout';
import { homeFor } from '../../App';

function Shell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-navy-900 p-10 text-white lg:flex">
        <Logo dark />
        <div>
          <p className="text-3xl font-semibold leading-snug">“CAM001 had a scratch on the left side before this rental. The crack on the screen is new.”</p>
          <p className="mt-4 text-navy-200">RentTrace remembers every physical item's condition, repairs and verified outcomes — so the next decision is a better one.</p>
        </div>
        <p className="text-xs text-navy-300">Memory by Hindsight · Reasoning by Groq · Data on Supabase</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden"><Logo /></div>
          <h1 className="text-2xl font-semibold text-navy-900">{title}</h1>
          <p className="mb-6 mt-1 text-sm text-slate-500">{subtitle}</p>
          {children}
          {footer && <div className="mt-6 text-sm text-slate-600">{footer}</div>}
        </div>
      </div>
    </div>
  );
}


function GoogleButton({ onError }: { onError: (m: string) => void }) {
  const { signInWithGoogle } = useAuth();
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <div className="my-5 flex items-center gap-3 text-xs text-slate-400"><span className="h-px flex-1 bg-slate-200" />or<span className="h-px flex-1 bg-slate-200" /></div>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await signInWithGoogle();
          } catch (e) {
            onError((e as Error).message);
            setBusy(false);
          }
        }}
        className="flex w-full items-center justify-center gap-3 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
      >
        <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
        {busy ? 'Redirecting to Google…' : 'Continue with Google'}
      </button>
      {previewMode && <p className="mt-2 text-center text-xs text-slate-500">Google sign-in works once Supabase is connected (offline preview uses email sign-up).</p>}
    </div>
  );
}

export function Login() {
  const { signIn, me, session, error: profileError, refresh, signOut } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { pathname: string; state?: { from?: string } };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Errors Supabase sent back in the address bar (e.g. after Google sign-in) are shown here.
  const [err, setErr] = useState<string | null>(loc.pathname === '/login' ? getInitialAuthUrlError()?.message ?? null : null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (me) nav(loc.state?.from ?? homeFor(me.role), { replace: true });
  }, [me, nav, loc.state]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await signIn(email.trim(), password);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title="Sign in" subtitle="Admins, staff and customers all sign in here." footer={<>New customer? <Link className="font-medium text-teal-700" to="/register">Create an account</Link></>}>
      {session && !me && profileError && (
        <div className="mb-4 space-y-2">
          <ErrorState message={profileError} />
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => void refresh()}>Try again</Button>
            <Button size="sm" variant="ghost" onClick={() => void signOut()}>Sign out</Button>
          </div>
        </div>
      )}
      <form onSubmit={submit} className="space-y-4">
        {err && <ErrorState message={err} />}
        <Field label="Email"><Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <div className="flex justify-end"><Link to="/forgot-password" className="text-sm text-teal-700">Forgot password?</Link></div>
        <Button type="submit" loading={busy} className="w-full">Sign in</Button>
      </form>
      <GoogleButton onError={setErr} />
      <Notice className="mt-6">Demo accounts are listed in the project README (created by <code>npm run seed:demo</code>).</Notice>
    </Shell>
  );
}

export function Register() {
  const { signUp, me } = useAuth();
  const nav = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (me) nav(homeFor(me.role), { replace: true });
  }, [me, nav]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (form.password.length < 8) return setErr('Use at least 8 characters for your password.');
    setBusy(true);
    setErr(null);
    try {
      const r = await signUp(form.email.trim(), form.password, form.name.trim());
      if (r.needsConfirmation) setDone(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title="Create a customer account" subtitle="Browse equipment, request bookings and see your inspection reports." footer={<>Already registered? <Link className="font-medium text-teal-700" to="/login">Sign in</Link></>}>
      {done ? (
        <Notice tone="success">Check your inbox to confirm your email, then sign in.</Notice>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {err && <ErrorState message={err} />}
          <Field label="Full name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Password" hint="At least 8 characters"><Input type="password" autoComplete="new-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Button type="submit" loading={busy} className="w-full">Create account</Button>
          <p className="text-xs text-slate-500">Staff and admin accounts are created by your shop administrator.</p>
        </form>
      )}
      {!done && <GoogleButton onError={setErr} />}
    </Shell>
  );
}

export function ForgotPassword() {
  const { sendReset } = useAuth();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Shell title="Reset your password" subtitle="We'll email you a secure link." footer={<Link className="font-medium text-teal-700" to="/login">Back to sign in</Link>}>
      {sent ? (
        <Notice tone="success">
          If an account exists for {email}, a reset link is on its way. Open the <b>newest</b> email on <b>this computer, in this browser</b>, while RentTrace is running — the link brings you back to {window.location.origin}.
        </Notice>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              await sendReset(email.trim());
              setSent(true);
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {err && <ErrorState message={err} />}
          <Field label="Email"><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Button type="submit" loading={busy} className="w-full">Send reset link</Button>
        </form>
      )}
    </Shell>
  );
}

export function ResetPassword() {
  const { updatePassword } = useAuth();
  const nav = useNavigate();
  const [ready, setReady] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linkError = getInitialAuthUrlError()?.message ?? null;
  useEffect(() => {
    if (!supabase || linkError) return;
    // Supabase signs the user in from the recovery link and emits PASSWORD_RECOVERY.
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') setReady(true);
    });
    supabase.auth.getSession().then(({ data: d }) => d.session && setReady(true));
    const t = setTimeout(() => setTimedOut(true), 8000);
    return () => {
      clearTimeout(t);
      data.subscription.unsubscribe();
    };
  }, [linkError]);
  return (
    <Shell title="Choose a new password" subtitle="Opened from your reset email." footer={<Link className="font-medium text-teal-700" to="/forgot-password">Request a new reset link</Link>}>
      {linkError ? (
        <ErrorState message={linkError} />
      ) : !supabase ? (
        <ErrorState message="Supabase is not configured (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)." />
      ) : !ready ? (
        <Notice tone={timedOut ? 'warn' : 'info'}>
          {timedOut
            ? 'No valid reset link was detected. Open this page only from the newest reset email, on the same computer and browser where you requested it. If the link opened a different address (or "This site can\'t be reached"), add ' + window.location.origin + '/** to Redirect URLs in Supabase → Authentication → URL Configuration and request a new link.'
            : 'Verifying your reset link…'}
        </Notice>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (pw.length < 8) return setErr('Use at least 8 characters.');
            setBusy(true);
            try {
              await updatePassword(pw);
              nav('/app', { replace: true });
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {err && <ErrorState message={err} />}
          <Field label="New password"><Input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          <Button type="submit" loading={busy} className="w-full">Update password</Button>
        </form>
      )}
    </Shell>
  );
}
