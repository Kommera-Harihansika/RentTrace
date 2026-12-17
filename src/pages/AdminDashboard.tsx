import { Link } from 'react-router-dom';
import { AlertTriangle, Boxes, Brain, CheckCircle2, ClipboardCheck, PackageCheck, Scale, Wrench } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { dateTime, label, money, timeAgo } from '../lib/format';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Spinner, StatCard } from '../components/ui';
import { ConnectionDot } from '../components/Layout';

interface AdminData {
  counts: Record<string, number>;
  status_breakdown: { status: string; n: number }[];
  bookings_by_day: { day: string; requests: number; issued: number; returned: number }[];
  alerts: { id: string; location: string; description: string; severity: string; source: string; ai_confidence: number | null; inspection_id: string; created_at: string; asset_code: string }[];
  pending_inspections: { id: string; type: string; status: string; created_at: string; asset_code: string }[];
  repairs: { id: string; fault: string; status: string; asset_code: string; started_at: string }[];
  disputes: { id: string; reason: string; status: string; asset_code: string; customer_name: string }[];
  activity: { id: number; action: string; entity_table: string; created_at: string; actor_name: string | null }[];
  memory: Record<string, number>;
}

const PIE = ['#0d9488', '#1b3461', '#f59e0b', '#ef4444', '#64748b', '#7b9cd0', '#94a3b8'];

export default function AdminDashboard() {
  const { shop } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.get<AdminData>('/dashboard/admin'));
  // Staff completing an inspection updates this dashboard without a page refresh.
  const rt = useRealtime(['bookings', 'inspections', 'damage_records', 'repair_records', 'disputes', 'equipment', 'memory_events'], reload, 'admin');
  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const c = data.counts;
  const mem = data.memory;
  return (
    <>
      <PageHeader title="Admin overview" subtitle={<span className="flex items-center gap-3">{shop?.name} <ConnectionDot state={rt} /></span>} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total equipment" value={c.total_equipment} icon={<Boxes className="h-4 w-4" />} />
        <StatCard label="Available" value={c.available} icon={<CheckCircle2 className="h-4 w-4" />} tone="teal" />
        <StatCard label="Currently rented" value={c.rented} icon={<PackageCheck className="h-4 w-4" />} />
        <StatCard label="Damage alerts" value={c.damage_alerts} icon={<AlertTriangle className="h-4 w-4" />} tone={c.damage_alerts ? 'red' : 'navy'} hint="possible new damage awaiting verification" />
        <StatCard label="Pending inspections" value={c.pending_inspections} icon={<ClipboardCheck className="h-4 w-4" />} tone="amber" />
        <StatCard label="Open repairs" value={c.open_repairs} icon={<Wrench className="h-4 w-4" />} />
        <StatCard label="Open disputes" value={c.open_disputes} icon={<Scale className="h-4 w-4" />} tone={c.open_disputes ? 'amber' : 'navy'} />
        <StatCard label="Memories retained" value={mem.retained ?? 0} icon={<Brain className="h-4 w-4" />} tone="teal" hint={`${mem.pending ?? 0} pending · ${mem.failed ?? 0} failed`} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card title="Rental activity (14 days)" className="lg:col-span-2" subtitle={`Revenue collected (30 days): ${money(c.revenue_30d, shop?.currency)}`}>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.bookings_by_day.map((d) => ({ ...d, day: d.day.slice(5) }))}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={28} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="requests" fill="#7b9cd0" radius={[3, 3, 0, 0]} />
                <Bar dataKey="issued" fill="#1b3461" radius={[3, 3, 0, 0]} />
                <Bar dataKey="returned" fill="#0d9488" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="Fleet status">
          {data.status_breakdown.length ? (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={data.status_breakdown.map((s) => ({ name: label(s.status), value: s.n }))} dataKey="value" innerRadius={50} outerRadius={85} paddingAngle={2}>
                    {data.status_breakdown.map((_, i) => <Cell key={i} fill={PIE[i % PIE.length]} />)}
                  </Pie>
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState title="No equipment yet" />
          )}
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Potential damage alerts" subtitle="AI and staff findings that a person must verify" action={<Link to="/app/inspections" className="text-sm text-teal-700">All inspections</Link>}>
          {data.alerts.length ? (
            <ul className="divide-y divide-slate-100">
              {data.alerts.map((a) => (
                <li key={a.id} className="flex items-start justify-between gap-3 py-2.5">
                  <div>
                    <Link to={`/app/inspections/${a.inspection_id}`} className="font-medium text-navy-900 hover:underline">{a.asset_code} · {a.location}</Link>
                    <p className="text-sm text-slate-500">{a.description}</p>
                  </div>
                  <div className="text-right">
                    <Badge value="suspected_new">{a.source === 'ai_suggestion' ? `AI ${Math.round((a.ai_confidence ?? 0) * 100)}%` : 'Staff'}</Badge>
                    <div className="mt-1 text-xs text-slate-400">{timeAgo(a.created_at)}</div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No open damage alerts" icon={<CheckCircle2 className="h-8 w-8 text-teal-500" />} />
          )}
        </Card>
        <Card title="Pending inspections">
          {data.pending_inspections.length ? (
            <ul className="divide-y divide-slate-100">
              {data.pending_inspections.map((i) => (
                <li key={i.id} className="flex items-center justify-between py-2.5">
                  <Link to={`/app/inspections/${i.id}`} className="font-medium text-navy-900 hover:underline">{i.asset_code} · {label(i.type)}</Link>
                  <div className="flex items-center gap-2"><Badge value={i.status} /><span className="text-xs text-slate-400">{timeAgo(i.created_at)}</span></div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="Nothing waiting" />
          )}
        </Card>
        <Card title="Repairs in progress" action={<Link to="/app/repairs" className="text-sm text-teal-700">Repairs</Link>}>
          {data.repairs.length ? (
            <ul className="divide-y divide-slate-100">
              {data.repairs.map((r) => (
                <li key={r.id} className="flex justify-between py-2.5 text-sm"><span><span className="font-medium">{r.asset_code}</span> · {r.fault}</span><Badge value={r.status} /></li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No open repairs" />
          )}
        </Card>
        <Card title="Open disputes" action={<Link to="/app/disputes" className="text-sm text-teal-700">Disputes</Link>}>
          {data.disputes.length ? (
            <ul className="divide-y divide-slate-100">
              {data.disputes.map((d) => (
                <li key={d.id} className="flex justify-between py-2.5 text-sm">
                  <Link to={`/app/disputes/${d.id}`} className="hover:underline"><span className="font-medium">{d.asset_code}</span> · {d.reason} <span className="text-slate-400">({d.customer_name})</span></Link>
                  <Badge value={d.status} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No open disputes" />
          )}
        </Card>
      </div>

      <Card title="Recent activity" className="mt-6">
        {data.activity.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {data.activity.map((a) => (
              <li key={a.id} className="flex justify-between py-2"><span><span className="font-medium">{a.actor_name ?? 'System'}</span> · {a.action.replace('.', ' → ')}</span><span className="text-xs text-slate-400">{dateTime(a.created_at)}</span></li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No activity yet" />
        )}
      </Card>
    </>
  );
}
