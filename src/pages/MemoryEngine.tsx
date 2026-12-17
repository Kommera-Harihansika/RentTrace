import { Link } from 'react-router-dom';
import { Brain, CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { dateTime, label } from '../lib/format';
import { Badge, Button, Card, ErrorState, Notice, PageHeader, Spinner, StatCard, useAction } from '../components/ui';
import type { EquipmentItem } from './EquipmentList';

interface Status { counts: Record<string, number>; failures: { id: string; event_type: string; attempts: number; last_error: string; updated_at: string; asset_code: string }[]; hindsight: { configured: boolean; ok: boolean; version?: string; error?: string }; ai: { configured: boolean; text_model?: string; vision_model?: string } }

export default function MemoryEngine() {
  const { me } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.get<Status>('/memory/status'));
  const items = useAsync(() => api.get<{ equipment: EquipmentItem[] }>('/equipment'));
  useRealtime(['memory_events'], reload, 'mem');
  const act = useAction();
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  return (
    <>
      <PageHeader title="Memory engine" subtitle="Each physical item has its own Hindsight memory bank. PostgreSQL remains the source of truth; memory_events is the durable outbox."
        actions={me?.role === 'admin' && <Button loading={!!act.busy} onClick={() => act.run('sync', async () => { const r = await api.post<{ attempted: number; retained: number; failed: number }>('/memory/sync'); alert(`Retried ${r.attempted}: ${r.retained} retained, ${r.failed} failed.`); await reload(); })}><RefreshCw className="h-4 w-4" /> Retry pending now</Button>} />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Retained" value={data.counts.retained ?? 0} icon={<CheckCircle2 className="h-4 w-4" />} tone="teal" />
        <StatCard label="Queued" value={data.counts.pending ?? 0} icon={<Clock className="h-4 w-4" />} tone="amber" />
        <StatCard label="Failed (will retry)" value={data.counts.failed ?? 0} icon={<XCircle className="h-4 w-4" />} tone={data.counts.failed ? 'red' : 'navy'} />
        <StatCard label="Hindsight" value={data.hindsight.ok ? 'Online' : data.hindsight.configured ? 'Down' : 'Not set'} icon={<Brain className="h-4 w-4" />} hint={data.hindsight.version ? `API ${data.hindsight.version}` : data.hindsight.error} tone={data.hindsight.ok ? 'teal' : 'red'} />
      </div>
      {!data.ai.configured && <Notice tone="warn" className="mt-4">Groq is not configured — image comparison and grounded answers are disabled; memory recall still works.</Notice>}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="How memory flows">
          <ol className="space-y-3 text-sm text-slate-700">
            <li><b className="text-navy-900">Retain</b> — inspections, rentals, verified damage, repairs, maintenance and dispute outcomes are written to the item's bank, each with a document id that links back to its database record.</li>
            <li><b className="text-navy-900">Recall</b> — when staff start an inspection, review a dispute or ask a question, the item's history is retrieved.</li>
            <li><b className="text-navy-900">Reflect</b> — Hindsight reasons over the bank to find recurring damage and repair effectiveness.</li>
            <li><b className="text-navy-900">Apply</b> — pre-rental alerts and damage comparisons use what was recalled; human verifications become new memories.</li>
          </ol>
          {data.ai.configured && <p className="mt-3 text-xs text-slate-500">Reasoning: {data.ai.text_model} · Vision: {data.ai.vision_model}</p>}
        </Card>
        <Card title="Delivery failures">
          {data.failures.length ? (
            <ul className="divide-y divide-slate-100 text-sm">{data.failures.map((f) => <li key={f.id} className="py-2"><b>{f.asset_code}</b> · {label(f.event_type)} · {f.attempts} attempt(s)<div className="text-xs text-red-600">{f.last_error}</div><div className="text-xs text-slate-400">{dateTime(f.updated_at)}</div></li>)}</ul>
          ) : <p className="text-sm text-slate-500">No failed deliveries.</p>}
        </Card>
      </div>
      <Card title="Item memories" className="mt-6">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {items.data?.equipment.map((e) => (
            <Link key={e.id} to={`/app/equipment/${e.id}`} className="flex items-center justify-between rounded-lg border border-slate-200 p-3 hover:border-teal-300">
              <span><span className="font-mono text-sm font-semibold">{e.asset_code}</span> <span className="text-sm text-slate-600">{e.name}</span></span>
              <Badge value={e.memory_bank_id ? 'retained' : 'pending'}>{e.memory_bank_id ? 'Bank ready' : 'No bank yet'}</Badge>
            </Link>
          ))}
        </div>
      </Card>
    </>
  );
}
