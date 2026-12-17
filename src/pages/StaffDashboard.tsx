import { Link, useNavigate } from 'react-router-dom';
import { CalendarClock, ClipboardCheck, PackageOpen, Undo2, Wrench } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { date, label } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, Spinner, StatCard, useAction } from '../components/ui';
import { ConnectionDot } from '../components/Layout';
import { PreRentalBrief } from './Bookings';
import { useState } from 'react';

interface Row { id: string; start_date: string; end_date: string; status: string; equipment_id: string; asset_code: string; equipment_name: string; customer_name: string; pre_inspection_id: string | null; equipment_status: string }
interface Data {
  todays_rentals: Row[];
  expected_returns: Row[];
  pending_inspections: { booking_id: string; equipment_id: string; asset_code: string; equipment_name: string; customer_name: string; inspection_id: string | null; inspection_status: string | null; returned_at: string }[];
  under_repair: { id: string; asset_code: string; name: string; repair_id: string | null; fault: string | null }[];
  booking_requests: Row[];
}

export default function StaffDashboard() {
  const { data, error, loading, reload } = useAsync(() => api.get<Data>('/dashboard/staff'));
  const rt = useRealtime(['bookings', 'inspections', 'equipment', 'repair_records'], reload, 'staff');
  const act = useAction();
  const nav = useNavigate();
  const [brief, setBrief] = useState<string | null>(null);
  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;

  const startInspection = (body: object, key: string) =>
    act.run(key, async () => {
      const r = await api.post<{ inspection: { id: string } }>('/inspections', body);
      nav(`/app/inspections/${r.inspection.id}`);
    });

  return (
    <>
      <PageHeader title="Today's operations" subtitle={<ConnectionDot state={rt} />} />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="To hand over" value={data.todays_rentals.length} icon={<PackageOpen className="h-4 w-4" />} tone="teal" />
        <StatCard label="Expected returns" value={data.expected_returns.length} icon={<Undo2 className="h-4 w-4" />} />
        <StatCard label="Pending inspections" value={data.pending_inspections.length} icon={<ClipboardCheck className="h-4 w-4" />} tone="amber" />
        <StatCard label="Under repair" value={data.under_repair.length} icon={<Wrench className="h-4 w-4" />} tone="red" />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Today's rentals" subtitle="Approved bookings starting today or tomorrow">
          {data.todays_rentals.length ? (
            <ul className="divide-y divide-slate-100">
              {data.todays_rentals.map((b) => (
                <li key={b.id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-medium">{b.asset_code} · {b.equipment_name}</div>
                      <div className="text-sm text-slate-500">{b.customer_name} · {date(b.start_date)} → {date(b.end_date)}</div>
                    </div>
                    <Badge value={b.pre_inspection_id ? 'verified' : 'pending'}>{b.pre_inspection_id ? 'Inspected' : 'Needs inspection'}</Badge>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setBrief(b.id)}>Memory alerts</Button>
                    {!b.pre_inspection_id ? (
                      <Button size="sm" loading={act.busy === `pre-${b.id}`} onClick={() => startInspection({ equipment_id: b.equipment_id, booking_id: b.id, type: 'pre_rental' }, `pre-${b.id}`)}>Pre-rental inspection</Button>
                    ) : (
                      <Button size="sm" variant="teal" disabled={b.equipment_status !== 'available'} loading={act.busy === `issue-${b.id}`} onClick={() => act.run(`issue-${b.id}`, async () => { await api.post(`/bookings/${b.id}/issue`); await reload(); })}>Issue item</Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No handovers due" icon={<CalendarClock className="h-8 w-8" />} />
          )}
        </Card>
        <Card title="Expected returns" subtitle="Issued items due today, tomorrow or overdue">
          {data.expected_returns.length ? (
            <ul className="divide-y divide-slate-100">
              {data.expected_returns.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-2 py-3">
                  <div>
                    <div className="font-medium">{b.asset_code} · {b.equipment_name}</div>
                    <div className="text-sm text-slate-500">{b.customer_name} · due {date(b.end_date)}</div>
                  </div>
                  <Button size="sm" loading={act.busy === `ret-${b.id}`} onClick={() => act.run(`ret-${b.id}`, async () => { await api.post(`/bookings/${b.id}/return`); await reload(); })}>Mark returned</Button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No returns due" />
          )}
        </Card>
        <Card title="Pending inspections" subtitle="Returned items must be inspected before the next rental">
          {data.pending_inspections.length ? (
            <ul className="divide-y divide-slate-100">
              {data.pending_inspections.map((p) => (
                <li key={p.booking_id} className="flex items-center justify-between gap-2 py-3">
                  <div>
                    <div className="font-medium">{p.asset_code} · {p.equipment_name}</div>
                    <div className="text-sm text-slate-500">Returned by {p.customer_name}{p.inspection_status ? ` · inspection ${label(p.inspection_status)}` : ''}</div>
                  </div>
                  {p.inspection_id ? (
                    <Link to={`/app/inspections/${p.inspection_id}`}><Button size="sm" variant="secondary">Continue</Button></Link>
                  ) : (
                    <Button size="sm" loading={act.busy === `post-${p.booking_id}`} onClick={() => startInspection({ equipment_id: p.equipment_id, booking_id: p.booking_id, type: 'post_rental' }, `post-${p.booking_id}`)}>Start return inspection</Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="All returns inspected" />
          )}
        </Card>
        <Card title="Equipment under repair" action={<Link to="/app/repairs" className="text-sm text-teal-700">Manage repairs</Link>}>
          {data.under_repair.length ? (
            <ul className="divide-y divide-slate-100">
              {data.under_repair.map((e) => (
                <li key={e.id} className="py-3 text-sm"><Link className="font-medium hover:underline" to={`/app/equipment/${e.id}`}>{e.asset_code} · {e.name}</Link><div className="text-slate-500">{e.fault ?? 'No open repair record'}</div></li>
              ))}
            </ul>
          ) : (
            <EmptyState title="Nothing under repair" />
          )}
        </Card>
      </div>
      {data.booking_requests.length > 0 && (
        <Card title={`${data.booking_requests.length} booking request(s) waiting`} className="mt-6" action={<Link to="/app/bookings" className="text-sm text-teal-700">Review in Bookings</Link>}>
          <ul className="divide-y divide-slate-100 text-sm">
            {data.booking_requests.slice(0, 5).map((b) => <li key={b.id} className="py-2">{b.asset_code} · {b.customer_name} · {date(b.start_date)} → {date(b.end_date)}</li>)}
          </ul>
        </Card>
      )}
      {brief && <PreRentalBrief bookingId={brief} onClose={() => setBrief(null)} />}
    </>
  );
}
