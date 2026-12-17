import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAsync, useRealtime } from '../lib/hooks';
import { dateTime, label } from '../lib/format';
import { Badge, Card, DemoTag, ErrorState, PageHeader, Select, Spinner, Table, Td } from '../components/ui';
import { ConnectionDot } from '../components/Layout';

interface Row { id: string; type: string; status: string; condition: string | null; created_at: string; asset_code: string; equipment_name: string; equipment_id: string; suspected_count: number; photo_count: number; ai_status: string; is_demo: boolean }

export default function Inspections() {
  const [status, setStatus] = useState('');
  const { data, error, loading, reload } = useAsync(() => api.get<{ inspections: Row[] }>(`/inspections${status ? `?status=${status}` : ''}`), [status]);
  const rt = useRealtime(['inspections', 'damage_records'], reload, 'inspections');
  return (
    <>
      <PageHeader title="Inspections" subtitle={<ConnectionDot state={rt} />} actions={
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-44"><option value="">All</option><option value="draft">Draft</option><option value="submitted">Awaiting verification</option><option value="verified">Verified</option></Select>
      } />
      <Card>
        {loading && !data ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : (
          <Table head={['Item', 'Type', 'Started', 'Photos', 'AI', 'Alerts', 'Status']} empty={!data?.inspections.length}>
            {data?.inspections.map((i) => (
              <tr key={i.id} className="hover:bg-slate-50">
                <Td><Link to={`/app/inspections/${i.id}`} className="font-medium text-navy-900 hover:underline">{i.asset_code}</Link> <DemoTag show={i.is_demo} /><div className="text-xs text-slate-500">{i.equipment_name}</div></Td>
                <Td>{label(i.type)}</Td>
                <Td>{dateTime(i.created_at)}</Td>
                <Td>{i.photo_count}</Td>
                <Td><Badge value={i.ai_status === 'completed' ? 'completed' : 'pre_existing'}>{label(i.ai_status)}</Badge></Td>
                <Td>{i.suspected_count ? <Badge value="suspected_new">{i.suspected_count} to verify</Badge> : '—'}</Td>
                <Td><Badge value={i.status} /></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
