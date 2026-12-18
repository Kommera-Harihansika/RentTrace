import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, CalendarDays, FileSearch, PackageCheck, Scale } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, label, money } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorState, Modal, Notice, PageHeader, Spinner, StatCard, Table, Td, useAction } from '../components/ui';
import { RenterPhotos } from '../components/RenterPhotos';

interface B { id: string; asset_code: string; equipment_name: string; start_date: string; end_date: string; status: string; total_amount: number; payment_status: string; rental_days: number; pickup_photo_count?: number; return_photo_count?: number }
interface Data {
  active_rentals: B[];
  booking_history: B[];
  inspection_reports: { id: string; type: string; status: string; condition: string; created_at: string; asset_code: string; equipment_name: string; verified_new_damage: number }[];
  disputes: { id: string; reason: string; status: string; asset_code: string; created_at: string }[];
}

export default function CustomerDashboard() {
  const { shop } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.get<Data>('/dashboard/customer'));
  useRealtime(['bookings', 'inspections', 'disputes', 'damage_records'], reload, 'customer');
  const act = useAction();
  const [photosFor, setPhotosFor] = useState<B | null>(null);
  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const nextReturn = data.active_rentals.filter((b) => b.status === 'issued').sort((a, b) => a.end_date.localeCompare(b.end_date))[0];
  return (
    <>
      <PageHeader title="My rentals" actions={<Link to="/app/equipment"><Button variant="teal">Browse equipment</Button></Link>} />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Active rentals" value={data.active_rentals.filter((b) => b.status === 'issued').length} icon={<PackageCheck className="h-4 w-4" />} tone="teal" />
        <StatCard label="Next return" value={nextReturn ? date(nextReturn.end_date) : '—'} icon={<CalendarDays className="h-4 w-4" />} hint={nextReturn?.equipment_name} />
        <StatCard label="Inspection reports" value={data.inspection_reports.length} icon={<FileSearch className="h-4 w-4" />} />
        <StatCard label="Disputes" value={data.disputes.length} icon={<Scale className="h-4 w-4" />} />
      </div>
      {data.active_rentals.filter((b) => ['approved', 'issued'].includes(b.status) && !b.pickup_photo_count).map((b) => (
        <Notice key={b.id} tone="warn" className="mt-4">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>Protect yourself: take pickup photos of <b>{b.equipment_name}</b> when you collect it.</span>
            <Button size="sm" variant="teal" onClick={() => setPhotosFor(b)}><Camera className="h-4 w-4" /> Take pickup photos</Button>
          </span>
        </Notice>
      ))}
      <Card title="Active & upcoming" className="mt-6">
        {data.active_rentals.length ? (
          <Table head={['Item', 'Dates', 'Status', 'Total', 'Payment', 'My photos', '']}>
            {data.active_rentals.map((b) => (
              <tr key={b.id}>
                <Td><span className="font-medium">{b.equipment_name}</span> <span className="font-mono text-xs text-slate-400">{b.asset_code}</span></Td>
                <Td>{date(b.start_date)} → <span className={b.status === 'issued' ? 'font-semibold text-navy-900' : ''}>{date(b.end_date)}</span></Td>
                <Td><Badge value={b.status} /></Td>
                <Td>{money(b.total_amount, shop?.currency)}</Td>
                <Td><Badge value={b.payment_status} /></Td>
                <Td>
                  {b.status === 'requested' ? (
                    <span className="text-xs text-slate-400">After approval</span>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => setPhotosFor(b)}>
                      <Camera className="h-3.5 w-3.5" /> {b.pickup_photo_count ?? 0} pickup · {b.return_photo_count ?? 0} return
                    </Button>
                  )}
                </Td>
                <Td className="text-right">
                  {['requested', 'approved'].includes(b.status) && (
                    <Button size="sm" variant="ghost" loading={act.busy === b.id} onClick={() => confirm('Cancel this booking?') && act.run(b.id, async () => { await api.post(`/bookings/${b.id}/cancel`); await reload(); })}>Cancel</Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState title="No active rentals" text="Find something to rent in the catalogue." action={<Link to="/app/equipment"><Button size="sm">Browse equipment</Button></Link>} />
        )}
      </Card>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Inspection reports" subtitle="Condition records for your rentals, with photos">
          {data.inspection_reports.length ? (
            <ul className="divide-y divide-slate-100">
              {data.inspection_reports.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2.5 text-sm">
                  <Link to={`/app/inspections/${r.id}`} className="hover:underline"><span className="font-medium">{r.equipment_name}</span> · {label(r.type)} · {date(r.created_at)}</Link>
                  {r.verified_new_damage > 0 ? <Badge value="verified_new">New damage recorded</Badge> : <Badge value={r.status} />}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No reports yet" />
          )}
        </Card>
        <Card title="Dispute history" action={<Link to="/app/disputes" className="text-sm text-teal-700">Open a dispute</Link>}>
          {data.disputes.length ? (
            <ul className="divide-y divide-slate-100">
              {data.disputes.map((d) => (
                <li key={d.id} className="flex items-center justify-between py-2.5 text-sm"><Link to={`/app/disputes/${d.id}`} className="hover:underline">{d.asset_code} · {d.reason}</Link><Badge value={d.status} /></li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No disputes" />
          )}
        </Card>
      </div>
      <Card title="Booking history" className="mt-6">
        <Table head={['Item', 'Dates', 'Days', 'Status', 'Total']} empty={!data.booking_history.length}>
          {data.booking_history.map((b) => (
            <tr key={b.id}><Td>{b.equipment_name}</Td><Td>{date(b.start_date)} → {date(b.end_date)}</Td><Td>{b.rental_days}</Td><Td><Badge value={b.status} /></Td><Td>{money(b.total_amount, shop?.currency)}</Td></tr>
          ))}
        </Table>
      </Card>
          {photosFor && (
        <Modal open onClose={() => setPhotosFor(null)} title={`My photos · ${photosFor.equipment_name}`} wide>
          <RenterPhotos bookingId={photosFor.id} onChanged={reload} />
        </Modal>
      )}
    </>
  );
}
