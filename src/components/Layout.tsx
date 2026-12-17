import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { Bell, Boxes, Brain, CalendarCheck, ClipboardCheck, Gauge, LogOut, Menu, Scale, Users, Wrench, X } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useAsync, useRealtime, type ConnectionState } from '../lib/hooks';
import { label, timeAgo } from '../lib/format';

interface Notification {
  id: string;
  title: string;
  body: string;
  type: string;
  entity_table: string | null;
  entity_id: string | null;
  read_at: string | null;
  created_at: string;
}

const nav = {
  admin: [
    { to: '/app/admin', label: 'Overview', icon: Gauge },
    { to: '/app/staff', label: 'Operations', icon: CalendarCheck },
    { to: '/app/equipment', label: 'Equipment', icon: Boxes },
    { to: '/app/bookings', label: 'Bookings', icon: CalendarCheck },
    { to: '/app/inspections', label: 'Inspections', icon: ClipboardCheck },
    { to: '/app/repairs', label: 'Repairs', icon: Wrench },
    { to: '/app/disputes', label: 'Disputes', icon: Scale },
    { to: '/app/memory', label: 'Memory engine', icon: Brain },
    { to: '/app/users', label: 'Team & customers', icon: Users },
  ],
  staff: [
    { to: '/app/staff', label: 'Today', icon: Gauge },
    { to: '/app/equipment', label: 'Equipment', icon: Boxes },
    { to: '/app/bookings', label: 'Bookings', icon: CalendarCheck },
    { to: '/app/inspections', label: 'Inspections', icon: ClipboardCheck },
    { to: '/app/repairs', label: 'Repairs', icon: Wrench },
    { to: '/app/disputes', label: 'Disputes', icon: Scale },
    { to: '/app/memory', label: 'Memory engine', icon: Brain },
  ],
  customer: [
    { to: '/app/customer', label: 'My rentals', icon: Gauge },
    { to: '/app/equipment', label: 'Browse equipment', icon: Boxes },
    { to: '/app/disputes', label: 'My disputes', icon: Scale },
  ],
};

export function linkFor(n: { entity_table: string | null; entity_id: string | null }) {
  switch (n.entity_table) {
    case 'inspections':
      return `/app/inspections/${n.entity_id}`;
    case 'disputes':
      return `/app/disputes/${n.entity_id}`;
    case 'repair_records':
      return '/app/repairs';
    case 'bookings':
      return '/app/bookings';
    default:
      return null;
  }
}

export function ConnectionDot({ state }: { state: ConnectionState }) {
  const map = { live: ['bg-emerald-500', 'Live'], connecting: ['bg-amber-400', 'Connecting'], reconnecting: ['bg-amber-400 animate-pulse', 'Reconnecting'], offline: ['bg-red-500', 'Offline'], disabled: ['bg-slate-300', 'Realtime off'] } as const;
  const [c, t] = map[state];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500" title="Supabase Realtime connection">
      <span className={clsx('h-2 w-2 rounded-full', c)} /> {t}
    </span>
  );
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const { data, reload } = useAsync(() => api.get<{ notifications: Notification[] }>('/notifications'));
  const state = useRealtime(['notifications'], reload, 'bell');
  const unread = data?.notifications.filter((n) => !n.read_at).length ?? 0;
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100" aria-label={`Notifications (${unread} unread)`}>
        <Bell className="h-5 w-5" />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-teal-600 px-1 text-[10px] font-bold text-white">{unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
            <span className="text-sm font-semibold">Notifications</span>
            <div className="flex items-center gap-3">
              <ConnectionDot state={state} />
              <button
                className="text-xs font-medium text-teal-700 hover:underline disabled:opacity-40"
                disabled={!unread}
                onClick={async () => {
                  await api.post('/notifications/read');
                  await reload();
                }}
              >
                Mark all read
              </button>
            </div>
          </div>
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {!data?.notifications.length && <li className="px-4 py-6 text-center text-sm text-slate-500">You're all caught up.</li>}
            {data?.notifications.map((n) => (
              <li key={n.id}>
                <button
                  className={clsx('w-full px-4 py-3 text-left hover:bg-slate-50', !n.read_at && 'bg-teal-50/40')}
                  onClick={async () => {
                    setOpen(false);
                    if (!n.read_at) void api.post('/notifications/read', { ids: [n.id] }).then(reload);
                    const to = linkFor(n);
                    if (to) nav(to);
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium text-slate-800">{n.title}</span>
                    <span className="shrink-0 text-[11px] text-slate-400">{timeAgo(n.created_at)}</span>
                  </div>
                  {n.body && <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{n.body}</p>}
                  <span className="mt-1 inline-block text-[10px] uppercase tracking-wide text-slate-400">{label(n.type)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function Logo({ dark }: { dark?: boolean }) {
  return (
    <Link to="/" className="flex items-center gap-2">
      <img src="/favicon.svg" alt="" className="h-8 w-8" />
      <span className={clsx('text-lg font-semibold tracking-tight', dark ? 'text-white' : 'text-navy-900')}>
        Rent<span className="text-teal-500">Trace</span>
      </span>
    </Link>
  );
}

export default function Layout() {
  const { me, shop, signOut } = useAuth();
  const [mobile, setMobile] = useState(false);
  const navigate = useNavigate();
  if (!me) return null;
  const items = nav[me.role];
  const Side = (
    <nav className="flex flex-1 flex-col gap-1 px-3">
      {items.map(({ to, label: l, icon: Icon }) => (
        <NavLink key={to} to={to} onClick={() => setMobile(false)} className={({ isActive }) => clsx('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium', isActive ? 'bg-white/10 text-white' : 'text-navy-100 hover:bg-white/5 hover:text-white')}>
          <Icon className="h-4 w-4" /> {l}
        </NavLink>
      ))}
    </nav>
  );
  return (
    <div className="min-h-screen lg:flex">
      <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col bg-navy-900 py-5 lg:flex">
        <div className="mb-6 px-6">
          <Logo dark />
          <p className="mt-1 text-xs text-navy-300">{shop?.name}</p>
        </div>
        {Side}
        <div className="mx-3 rounded-lg bg-white/5 p-3 text-xs text-navy-200">
          Every item keeps its own <span className="font-semibold text-teal-300">Hindsight memory</span>.
        </div>
      </aside>
      {mobile && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="flex w-72 flex-col bg-navy-900 py-5">
            <div className="mb-6 flex items-center justify-between px-6">
              <Logo dark />
              <button onClick={() => setMobile(false)} className="text-white" aria-label="Close menu">
                <X />
              </button>
            </div>
            {Side}
          </div>
          <div className="flex-1 bg-navy-950/50" onClick={() => setMobile(false)} />
        </div>
      )}
      <div className="flex-1 lg:pl-64">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-200 bg-white/90 px-4 backdrop-blur lg:px-8">
          <button className="rounded-lg p-2 text-slate-600 lg:hidden" onClick={() => setMobile(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <div className="hidden lg:block" />
          <div className="flex items-center gap-2">
            <Notifications />
            <div className="hidden text-right sm:block">
              <div className="text-sm font-medium leading-tight">{me.fullName || me.email}</div>
              <div className="text-xs capitalize text-slate-500">{me.role}</div>
            </div>
            <button
              onClick={async () => {
                await signOut();
                navigate('/login');
              }}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-5 w-5" />
            </button>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
