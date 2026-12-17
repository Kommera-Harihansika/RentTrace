import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, label } from '../lib/format';
import { Badge, Button, Card, DemoTag, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Textarea, useAction } from '../components/ui';

interface D { id: string; asset_code: string; equipment_name: string; customer_name: string; reason: string; status: string; created_at: string; damage_location: string | null; is_demo: boolean }
interface B { id: string; asset_code: string; equipment_name: string; status: string; start_date: string; end_date: string }
interface Dmg { id: string; location: string; description: string; booking_id: string | null; status: string }

export default function Disputes() {
  const { me } = useAuth();
  const customer = me?.role === 'customer';
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { data, error, loading, reload } = useAsync(() => api.get<{ disputes: D[] }>('/disputes'));
  useRealtime(['disputes'], reload, 'disputes');
  const [open, setOpen] = useState(!!params.get('booking'));
  const [f, setF] = useState({ booking_id: params.get('booking') ?? '', damage_record_id: '', reason: '', customer_statement: '' });
  const bookings = useAsync(() => (customer ? api.get<{ bookings: B[] }>('/bookings') : Promise.resolve({ bookings: [] as B[] })), [customer]);
  const damage = useAsync(() => (customer ? api.get<{ damage: Dmg[] }>('/damage') : Promise.resolve({ damage: [] as Dmg[] })), [customer]);
  const act = useAction();
  const eligible = bookings.data?.bookings.filter((b) => ['issued', 'returned', 'completed'].includes(b.status)) ?? [];
  const dmgForBooking = damage.data?.damage.filter((d) => d.booking_id === f.booking_id) ?? [];
  return (
    <>
      <PageHeader title={customer ? 'My disputes' : 'Disputes'} subtitle={customer ? 'Disagree with a recorded finding? Tell us — an administrator reviews the full evidence.' : 'Final decisions are made by administrators.'} actions={customer && <Button variant="teal" onClick={() => setOpen(true)}>Raise a dispute</Button>} />
      <Card>
        {loading && !data ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : (
          <Table head={['Item', ...(customer ? [] : ['Customer']), 'Reason', 'Opened', 'Status']} empty={!data?.disputes.length}>
            {data?.disputes.map((d) => (
              <tr key={d.id} className="cursor-pointer hover:bg-slate-50" onClick={() => nav(`/app/disputes/${d.id}`)}>
                <Td><Link to={`/app/disputes/${d.id}`} className="font-medium hover:underline">{d.asset_code}</Link> <DemoTag show={d.is_demo} /><div className="text-xs text-slate-500">{d.equipment_name}</div></Td>
                {!customer && <Td>{d.customer_name}</Td>}
                <Td>{d.reason}{d.damage_location && <div className="text-xs text-slate-500">re: {d.damage_location}</div>}</Td>
                <Td>{date(d.created_at)}</Td>
                <Td><Badge value={d.status} /></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Raise a dispute">
          {act.error && <div className="mb-3"><ErrorState message={act.error} /></div>}
          <div className="space-y-3">
            <Field label="Rental">
              <Select value={f.booking_id} onChange={(e) => setF({ ...f, booking_id: e.target.value, damage_record_id: '' })}>
                <option value="">Select a rental…</option>
                {eligible.map((b) => <option key={b.id} value={b.id}>{b.equipment_name} ({b.asset_code}) · {date(b.start_date)} → {date(b.end_date)}</option>)}
              </Select>
            </Field>
            {dmgForBooking.length > 0 && (
              <Field label="Which finding? (optional)">
                <Select value={f.damage_record_id} onChange={(e) => setF({ ...f, damage_record_id: e.target.value })}>
                  <option value="">General dispute</option>
                  {dmgForBooking.map((d) => <option key={d.id} value={d.id}>{d.location} — {d.description} ({label(d.status)})</option>)}
                </Select>
              </Field>
            )}
            <Field label="Reason"><Input placeholder="e.g. Damage was already there" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
            <Field label="Your statement"><Textarea rows={5} value={f.customer_statement} onChange={(e) => setF({ ...f, customer_statement: e.target.value })} /></Field>
            <p className="text-xs text-slate-500">You can attach photos after submitting.</p>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!f.booking_id || f.reason.trim().length < 3 || f.customer_statement.trim().length < 10} loading={!!act.busy} onClick={() => act.run('s', async () => {
              const r = await api.post<{ dispute: { id: string } }>('/disputes', { ...f, damage_record_id: f.damage_record_id || null });
              nav(`/app/disputes/${r.dispute.id}`);
            })}>Submit dispute</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
