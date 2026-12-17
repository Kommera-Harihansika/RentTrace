import { useState } from 'react';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, label } from '../lib/format';
import { Badge, Button, Card, DemoTag, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, useAction } from '../components/ui';

interface U { id: string; full_name: string; email: string; phone: string | null; role: string; is_demo: boolean; created_at: string }

export default function Users() {
  const { me } = useAuth();
  const { data, error, loading, reload } = useAsync(() => api.get<{ users: U[] }>('/users'));
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ full_name: '', email: '', role: 'staff', password: '' });
  const act = useAction();
  return (
    <>
      <PageHeader title="Team & customers" subtitle="Customers register themselves. Staff and admin accounts are created here." actions={<Button onClick={() => setOpen(true)}>Add staff member</Button>} />
      {act.error && <div className="mb-4"><ErrorState message={act.error} /></div>}
      <Card>
        {loading && !data ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : (
          <Table head={['Name', 'Email', 'Role', 'Joined', '']} empty={!data?.users.length}>
            {data?.users.map((u) => (
              <tr key={u.id}>
                <Td className="font-medium">{u.full_name || '—'} <DemoTag show={u.is_demo} /></Td>
                <Td>{u.email}</Td>
                <Td><Badge value={u.role === 'admin' ? 'issued' : u.role === 'staff' ? 'approved' : 'pre_existing'}>{label(u.role)}</Badge></Td>
                <Td>{date(u.created_at)}</Td>
                <Td className="text-right">
                  {u.id !== me?.id && (
                    <Select className="w-36" value={u.role} disabled={act.busy === u.id} onChange={(e) => act.run(u.id, async () => { await api.patch(`/users/${u.id}/role`, { role: e.target.value }); await reload(); })}>
                      <option value="customer">Customer</option><option value="staff">Staff</option><option value="admin">Admin</option>
                    </Select>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Add staff member">
          <div className="space-y-3">
            <Field label="Full name"><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
            <Field label="Email"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
            <Field label="Role"><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="staff">Staff</option><option value="admin">Admin</option></Select></Field>
            <Field label="Temporary password" hint="At least 10 characters. Ask them to change it via 'Forgot password'."><Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!f.full_name || !f.email || f.password.length < 10} loading={act.busy === 'add'} onClick={() => act.run('add', async () => { await api.post('/users', f); setOpen(false); setF({ full_name: '', email: '', role: 'staff', password: '' }); await reload(); })}>Create account</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
