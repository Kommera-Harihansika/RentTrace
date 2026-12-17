import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, label, money } from '../lib/format';
import { Badge, Button, Card, DemoTag, ErrorState, Field, Input, Modal, Notice, PageHeader, Select, Spinner, Table, Td, Textarea, useAction } from '../components/ui';

interface Repair { id: string; equipment_id: string; asset_code: string; equipment_name: string; fault: string; vendor: string | null; cost: number; status: string; outcome: string | null; started_at: string; completed_at: string | null; is_demo: boolean }

export default function Repairs() {
  const { shop } = useAuth();
  const [status, setStatus] = useState('');
  const { data, error, loading, reload } = useAsync(() => api.get<{ repairs: Repair[] }>(`/repairs${status ? `?status=${status}` : ''}`), [status]);
  useRealtime(['repair_records'], reload, 'repairs');
  const [done, setDone] = useState<Repair | null>(null);
  const [f, setF] = useState({ work_performed: '', cost: '', outcome: 'fixed', condition_after: 'good', make_available: true });
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const act = useAction();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Repairs" subtitle="Start a repair from an item's page. Completing one stores the verified outcome in the item's memory." actions={
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-44"><option value="">All</option>{['in_progress', 'completed', 'cancelled'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</Select>
      } />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      {msg && <Notice tone="success" className="mb-4">{msg}</Notice>}
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        const rid = uploadFor;
        if (files.length && rid) void act.run(`up-${rid}`, async () => { await api.upload(`/repairs/${rid}/images`, files); setMsg(`${files.length} evidence photo(s) uploaded.`); });
        e.target.value = '';
      }} />
      <Card>
        {loading && !data ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : (
          <Table head={['Item', 'Fault', 'Started', 'Cost', 'Outcome', 'Status', '']} empty={!data?.repairs.length}>
            {data?.repairs.map((r) => (
              <tr key={r.id}>
                <Td><Link to={`/app/equipment/${r.equipment_id}`} className="font-medium hover:underline">{r.asset_code}</Link> <DemoTag show={r.is_demo} /><div className="text-xs text-slate-500">{r.equipment_name}</div></Td>
                <Td>{r.fault}{r.vendor && <div className="text-xs text-slate-500">{r.vendor}</div>}</Td>
                <Td>{date(r.started_at)}{r.completed_at && <div className="text-xs text-slate-500">done {date(r.completed_at)}</div>}</Td>
                <Td>{money(r.cost, shop?.currency)}</Td>
                <Td>{label(r.outcome)}</Td>
                <Td><Badge value={r.status} /></Td>
                <Td>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <Button size="sm" variant="ghost" loading={act.busy === `up-${r.id}`} onClick={() => { setUploadFor(r.id); fileRef.current?.click(); }}><Camera className="h-3.5 w-3.5" /> Evidence</Button>
                    {['open', 'in_progress'].includes(r.status) && <>
                      <Button size="sm" onClick={() => { setDone(r); setF({ work_performed: '', cost: String(r.cost || ''), outcome: 'fixed', condition_after: 'good', make_available: true }); }}>Complete</Button>
                      <Button size="sm" variant="ghost" loading={act.busy === `c-${r.id}`} onClick={() => confirm('Cancel this repair?') && act.run(`c-${r.id}`, async () => { await api.post(`/repairs/${r.id}/cancel`); await reload(); })}>Cancel</Button>
                    </>}
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {done && (
        <Modal open onClose={() => setDone(null)} title={`Complete repair · ${done.asset_code}`}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">{done.fault}</p>
            <Field label="Work performed"><Textarea value={f.work_performed} onChange={(e) => setF({ ...f, work_performed: e.target.value })} /></Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Final cost"><Input type="number" min="0" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></Field>
              <Field label="Outcome"><Select value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}><option value="fixed">Fixed</option><option value="partially_fixed">Partially fixed</option><option value="not_fixed">Not fixed</option></Select></Field>
              <Field label="Condition after"><Select value={f.condition_after} onChange={(e) => setF({ ...f, condition_after: e.target.value })}>{['excellent', 'good', 'fair', 'poor', 'damaged'].map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select></Field>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.make_available} onChange={(e) => setF({ ...f, make_available: e.target.checked })} /> Make the item available for rental</label>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDone(null)}>Cancel</Button>
            <Button disabled={f.work_performed.trim().length < 3 || f.cost === ''} loading={act.busy === 'done'} onClick={() => act.run('done', async () => { await api.post(`/repairs/${done.id}/complete`, { ...f, cost: Number(f.cost) }); setDone(null); setMsg('Repair completed and remembered.'); await reload(); })}>Complete repair</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
