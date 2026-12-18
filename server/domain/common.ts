import type { Queryable } from '../lib/db.js';
import { many, one } from '../lib/db.js';
import { notFound } from '../lib/errors.js';
import type { EvidenceStorage } from '../lib/storage.js';

export type NotificationType =
  | 'booking_requested' | 'booking_approved' | 'booking_rejected' | 'equipment_issued' | 'equipment_returned'
  | 'inspection_completed' | 'damage_alert' | 'damage_verified' | 'repair_update' | 'maintenance_update'
  | 'dispute_opened' | 'dispute_updated' | 'memory_alert' | 'renter_photos';

export async function notify(
  q: Queryable,
  n: { shopId: string; type: NotificationType; title: string; body?: string; recipientId?: string | null; audience?: 'user' | 'staff_admin' | 'admin'; entityTable?: string; entityId?: string },
) {
  const audience = n.recipientId ? 'user' : n.audience ?? 'staff_admin';
  await q.query(
    `insert into public.notifications (shop_id, recipient_id, audience, type, title, body, entity_table, entity_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [n.shopId, n.recipientId ?? null, audience, n.type, n.title, n.body ?? '', n.entityTable ?? null, n.entityId ?? null],
  );
}

export async function audit(q: Queryable, a: { shopId: string; actorId: string | null; action: string; entityTable?: string; entityId?: string; details?: Record<string, unknown> }) {
  await q.query(
    `insert into public.audit_logs (shop_id, actor_id, action, entity_table, entity_id, details) values ($1,$2,$3,$4,$5,$6)`,
    [a.shopId, a.actorId, a.action, a.entityTable ?? null, a.entityId ?? null, JSON.stringify(a.details ?? {})],
  );
}

export interface EquipmentRow {
  id: string;
  shop_id: string;
  asset_code: string;
  name: string;
  category: string;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  description: string | null;
  daily_rate: number;
  deposit: number;
  status: string;
  condition: string;
  accessories: string[];
  memory_bank_id: string | null;
  is_demo: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export async function getEquipment(q: Queryable, id: string, shopId: string, opts: { forUpdate?: boolean; includeDeleted?: boolean } = {}) {
  const row = await one<EquipmentRow>(
    q,
    `select * from public.equipment where id = $1 and shop_id = $2 ${opts.includeDeleted ? '' : 'and deleted_at is null'} ${opts.forUpdate ? 'for update' : ''}`,
    [id, shopId],
  );
  if (!row) throw notFound('Equipment');
  return row;
}

export interface ImageRow {
  id: string;
  equipment_id: string;
  inspection_id: string | null;
  repair_id: string | null;
  dispute_id: string | null;
  booking_id?: string | null;
  phase?: string | null;
  kind: string;
  storage_path: string;
  caption: string | null;
  mime_type: string;
  is_demo: boolean;
  created_at: string;
}

export async function withSignedUrls<T extends { storage_path: string }>(storage: EvidenceStorage, rows: T[]) {
  return Promise.all(rows.map(async (r) => ({ ...r, url: await storage.signedUrl(r.storage_path, 3600).catch(() => null) })));
}

export async function imagesFor(q: Queryable, where: { inspectionId?: string; repairId?: string; disputeId?: string; equipmentCatalog?: string }) {
  if (where.inspectionId) return many<ImageRow>(q, 'select * from public.equipment_images where inspection_id = $1 order by created_at', [where.inspectionId]);
  if (where.repairId) return many<ImageRow>(q, 'select * from public.equipment_images where repair_id = $1 order by created_at', [where.repairId]);
  if (where.disputeId) return many<ImageRow>(q, 'select * from public.equipment_images where dispute_id = $1 order by created_at', [where.disputeId]);
  return many<ImageRow>(q, `select * from public.equipment_images where equipment_id = $1 and kind = 'catalog' order by created_at`, [where.equipmentCatalog]);
}

export const todayIso = () => new Date().toISOString().slice(0, 10);
