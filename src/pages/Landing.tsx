import { Link } from 'react-router-dom';
import { ArrowRight, Brain, Camera, CheckCircle2, History, Repeat, ShieldCheck, Sparkles } from 'lucide-react';
import { Logo } from '../components/Layout';
import { useAuth } from '../lib/auth';
import { homeFor } from '../App';

const features = [
  { icon: History, title: 'Equipment Memory Timeline', text: 'Every physical unit — CAM001, CAM002 — keeps its own history of inspections, damage, repairs and outcomes.' },
  { icon: Camera, title: 'Old damage vs new damage', text: 'Return photos are compared with the last recorded condition and the item’s memory. Known scratches are never charged twice.' },
  { icon: Repeat, title: 'Repeat damage intelligence', text: 'Hindsight reflection spots faults that keep coming back and repairs that didn’t hold.' },
  { icon: Sparkles, title: 'Smart pre-rental alerts', text: 'Before handover, staff get a checklist built from that unit’s verified history.' },
  { icon: Brain, title: 'Ask Equipment Memory', text: '“How many times has this camera been repaired?” — answered from retrieved records, with references.' },
  { icon: ShieldCheck, title: 'Humans decide', text: 'AI findings are suggestions with confidence levels. Staff verify; admins resolve disputes. Verified outcomes teach the memory.' },
];

export default function Landing() {
  const { me } = useAuth();
  return (
    <div className="min-h-screen bg-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Logo />
        <nav className="flex items-center gap-3 text-sm">
          {me ? (
            <Link to={homeFor(me.role)} className="rounded-lg bg-navy-900 px-4 py-2 font-medium text-white">Open dashboard</Link>
          ) : (
            <>
              <Link to="/login" className="font-medium text-slate-700 hover:text-navy-900">Sign in</Link>
              <Link to="/register" className="rounded-lg bg-navy-900 px-4 py-2 font-medium text-white hover:bg-navy-800">Get started</Link>
            </>
          )}
        </nav>
      </header>

      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 pb-20 pt-10 lg:grid-cols-2">
        <div>
          <span className="inline-flex items-center gap-2 rounded-full bg-teal-50 px-3 py-1 text-xs font-medium text-teal-700 ring-1 ring-teal-200">
            <Brain className="h-3.5 w-3.5" /> Persistent memory for every rental item
          </span>
          <h1 className="mt-5 text-4xl font-semibold leading-tight text-navy-900 sm:text-5xl">Stop arguing about who scratched the camera.</h1>
          <p className="mt-5 text-lg text-slate-600">
            RentTrace gives each physical rental item its own AI memory. It remembers prior damage, rentals, repairs and verified outcomes — and recalls them at the exact moment staff inspect, issue or settle a dispute.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to={me ? homeFor(me.role) : '/register'} className="inline-flex items-center gap-2 rounded-lg bg-teal-600 px-5 py-3 font-medium text-white hover:bg-teal-700">
              {me ? 'Go to dashboard' : 'Create an account'} <ArrowRight className="h-4 w-4" />
            </Link>
            <Link to="/login" className="rounded-lg border border-slate-300 px-5 py-3 font-medium text-slate-700 hover:bg-slate-50">Staff sign in</Link>
          </div>
        </div>
        <div className="rounded-2xl bg-navy-900 p-6 text-white shadow-xl">
          <div className="flex items-center justify-between text-xs text-navy-200">
            <span className="font-mono">CAM001 · Canon EOS R6</span>
            <span className="rounded-full bg-teal-500/20 px-2 py-0.5 text-teal-300">memory recalled</span>
          </div>
          <ol className="mt-5 space-y-4 text-sm">
            {[
              ['Intake', 'Small scratch, left side — recorded as pre-existing'],
              ['Rental · Customer A', 'Returned. Scratch unchanged. No new damage.'],
              ['Rental · Customer B', 'Scratch: previously recorded ✓ · Possible new crack near screen (72% — unverified)'],
              ['Staff verification', 'Crack confirmed as new. Outcome stored in memory.'],
              ['Next rental', 'Pre-rental alert: photograph screen corner before handover.'],
            ].map(([t, d], i) => (
              <li key={t} className="flex gap-3">
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-white/10 text-xs">{i + 1}</span>
                <div>
                  <div className="font-medium">{t}</div>
                  <div className="text-navy-200">{d}</div>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="bg-slate-50 py-20">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-3xl font-semibold text-navy-900">Built around memory, not just bookings</h2>
          <p className="mt-2 max-w-2xl text-slate-600">PostgreSQL stays the source of truth for transactions. Hindsight is the memory layer that retains experiences, recalls them, and reflects on patterns.</p>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {features.map(({ icon: Icon, title, text }) => (
              <div key={title} className="rounded-xl border border-slate-200 bg-white p-5">
                <Icon className="h-6 w-6 text-teal-600" />
                <h3 className="mt-3 font-semibold text-navy-900">{title}</h3>
                <p className="mt-1 text-sm text-slate-600">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-6 sm:grid-cols-4">
          {['Retain verified experiences', 'Recall before every inspection', 'Reflect on recurring patterns', 'Apply to the next rental'].map((s) => (
            <div key={s} className="flex items-center gap-2 text-sm font-medium text-navy-900">
              <CheckCircle2 className="h-5 w-5 text-teal-600" /> {s}
            </div>
          ))}
        </div>
      </section>
      <footer className="border-t border-slate-200 py-6 text-center text-xs text-slate-500">RentTrace · Hackathon build · AI findings are advisory and always verified by people.</footer>
    </div>
  );
}
