import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, isStaff, requireRole } from '../lib/auth.js';
import { many, one, tx } from '../lib/db.js';
import { badRequest, conflict, forbidden } from '../lib/errors.js';
import { imageUpload, storeImages } from '../lib/upload.js';
import { audit, getEquipment, imagesFor, notify, withSignedUrls } from '../domain/common.js';
import * as compose from '../memory/composer.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const equipmentInput = z.object({
  asset_code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,20}$/, 'Use 3-20 letters, digits or dashes (e.g. CAM001)'),
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(60).default('general'),
  brand: z.string().trim().max(60).nullish(),
  model: z.string().trim().max(80).nullish(),
  serial_number: z.string().trim().max(80).nullish(),
  description: z.string().trim().max(2000).nullish(),
  daily_rate: z.coerce.number().min(0).max(1_000_000),
  deposit: z.coerce.number().min(0).max(10_000_000).default(0),
  condition: z.enum(['excellent', 'good', 'fair', 'poor', 'damaged']).default('good'),
  accessories: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
});

export function equipmentRoutes(deps: AppDeps) {
  const r = Router();
  const { db, memory, storage } = deps;

  // Browse. Customers see rentable items; staff see everything (optionally including retired).
  r.get('/', async (req, res) => {
    const user = currentUser(req);
    const q = z
      .object({ status: z.string().optional(), search: z.string().max(80).optional(), from: isoDate.optional(), to: isoDate.optional() })
      .parse(req.query);
    const rows = await many(
      db,
      `select e.*,
         (select count(*)::int from public.damage_records d where d.equipment_id = e.id and d.status = 'suspected_new') as open_alerts,
         (select count(*)::int from public.repair_records rr where rr.equipment_id = e.id and rr.status = 'completed') as repair_count,
         (select count(*)::int from public.bookings b where b.equipment_id = e.id and b.status in ('issued','returned','completed')) as rental_count,
         (select storage_path from public.equipment_images i where i.equipment_id = e.id and i.kind = 'catalog' order by created_at limit 1) as cover_path,
         ${q.from && q.to
           ? `not exists (select 1 from public.bookings b where b.equipment_id = e.id and b.status in ('approved','issued')
                and daterange(b.start_date, b.end_date, '[]') && daterange($3::date, $4::date, '[]'))`
           : 'true'} as available_for_range
       from public.equipment e
       where e.shop_id = $1 and e.deleted_at is null
         and ($2::text is null or e.asset_code ilike '%' || $2 || '%' or e.name ilike '%' || $2 || '%' or e.category ilike '%' || $2 || '%')
         ${isStaff(user) ? (q.status ? `and e.status = '${z.enum(['available', 'reserved', 'rented', 'inspection_pending', 'under_repair', 'maintenance', 'retired']).parse(q.status)}'` : '') : `and e.status <> 'retired'`}
       order by e.asset_code`,
      q.from && q.to ? [user.shopId, q.search ?? null, q.from, q.to] : [user.shopId, q.search ?? null],
    );
    const withCovers = await Promise.all(
      rows.map(async (e) => ({
        ...e,
        cover_url: e.cover_path ? await storage.signedUrl(String(e.cover_path), 3600).catch(() => null) : null,
        // Customers don't need internal memory identifiers.
        memory_bank_id: isStaff(user) ? e.memory_bank_id : undefined,
      })),
    );
    res.json({ equipment: withCovers });
  });

  r.get('/:id', async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const eq = await getEquipment(db, id, user.shopId);
    if (!isStaff(user) && eq.status === 'retired') throw forbidden();
    const [images, upcoming, openDamage] = await Promise.all([
      imagesFor(db, { equipmentCatalog: id }),
      many(db, `select id, start_date, end_date, status from public.bookings where equipment_id = $1 and status in ('approved','issued') and end_date >= current_date order by start_date`, [id]),
      many(
        db,
        `select id, location, description, severity, status, created_at from public.damage_records
         where equipment_id = $1 and status in ('pre_existing','verified_new','suspected_new') order by created_at`,
        [id],
      ),
    ]);
    res.json({
      equipment: { ...eq, memory_bank_id: isStaff(user) ? eq.memory_bank_id : undefined },
      images: await withSignedUrls(storage, images),
      booked_ranges: upcoming,
      known_damage: openDamage,
    });
  });

  r.get('/:id/history', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    await getEquipment(db, id, user.shopId, { includeDeleted: true });
    const [bookings, inspections, damage, repairs, maintenance, disputes] = await Promise.all([
      many(db, `select b.*, p.full_name as customer_name from public.bookings b join public.profiles p on p.id = b.customer_id where b.equipment_id = $1 order by b.start_date desc`, [id]),
      many(db, `select i.*, p.full_name as inspector_name, (select count(*)::int from public.equipment_images x where x.inspection_id = i.id) as photo_count
                from public.inspections i left join public.profiles p on p.id = i.inspected_by where i.equipment_id = $1 order by i.created_at desc`, [id]),
      many(db, `select * from public.damage_records where equipment_id = $1 order by created_at desc`, [id]),
      many(db, `select * from public.repair_records where equipment_id = $1 order by started_at desc`, [id]),
      many(db, `select * from public.maintenance_records where equipment_id = $1 order by performed_at desc`, [id]),
      many(db, `select * from public.disputes where equipment_id = $1 order by created_at desc`, [id]),
    ]);
    res.json({ bookings, inspections, damage, repairs, maintenance, disputes });
  });

  r.post('/', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const input = equipmentInput.parse(req.body);
    const isDemo = req.body?.is_demo === true;
    const result = await tx(db, async (c) => {
      const dup = await one(c, 'select 1 from public.equipment where shop_id = $1 and asset_code = $2', [user.shopId, input.asset_code]);
      if (dup) throw conflict(`Asset code ${input.asset_code} is already used by another item.`);
      const eq = await one<{ id: string; created_at: string }>(
        c,
        `insert into public.equipment (shop_id, asset_code, name, category, brand, model, serial_number, description, daily_rate, deposit, condition, accessories, created_by, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`,
        [user.shopId, input.asset_code, input.name, input.category, input.brand ?? null, input.model ?? null, input.serial_number ?? null, input.description ?? null, input.daily_rate, input.deposit, input.condition, input.accessories, user.id, isDemo],
      );
      const memId = await memory.record(c, {
        shopId: user.shopId,
        equipmentId: eq!.id,
        eventType: 'equipment_registered',
        sourceTable: 'equipment',
        sourceId: eq!.id,
        content: compose.equipmentRegistered({ ...input, id: eq!.id, brand: input.brand ?? null, model: input.model ?? null, serial_number: input.serial_number ?? null }, eq!.created_at),
        context: 'equipment registration',
        tags: ['lifecycle'],
        occurredAt: eq!.created_at,
        isDemo,
      });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'equipment.create', entityTable: 'equipment', entityId: eq!.id, details: { asset_code: input.asset_code } });
      return { eq, memId };
    });
    const memoryResult = await memory.flush([result.memId]);
    res.status(201).json({ equipment: result.eq, memory: memoryResult });
  });

  r.patch('/:id', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const input = equipmentInput.partial().extend({
      status: z.enum(['available', 'maintenance', 'retired']).optional(),
    }).parse(req.body);
    const eq = await tx(db, async (c) => {
      const current = await getEquipment(c, id, user.shopId, { forUpdate: true });
      if (input.status && ['rented', 'inspection_pending'].includes(current.status)) {
        throw conflict(`Cannot change status while the item is ${current.status.replace('_', ' ')}.`);
      }
      if (input.asset_code && input.asset_code !== current.asset_code) {
        const dup = await one(c, 'select 1 from public.equipment where shop_id = $1 and asset_code = $2 and id <> $3', [user.shopId, input.asset_code, id]);
        if (dup) throw conflict(`Asset code ${input.asset_code} is already used.`);
      }
      const fields = Object.entries(input).filter(([, v]) => v !== undefined);
      if (!fields.length) throw badRequest('Nothing to update');
      const sets = fields.map(([k], i) => `${k} = $${i + 3}`).join(', ');
      const updated = await one(c, `update public.equipment set ${sets} where id = $1 and shop_id = $2 returning *`, [id, user.shopId, ...fields.map(([, v]) => v)]);
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'equipment.update', entityTable: 'equipment', entityId: id, details: Object.fromEntries(fields) });
      return updated;
    });
    res.json({ equipment: eq });
  });

  // Delete where permitted: items with any history are retired (soft-deleted) to preserve the audit trail.
  r.delete('/:id', requireRole('admin'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const outcome = await tx(db, async (c) => {
      const eq = await getEquipment(c, id, user.shopId, { forUpdate: true });
      const active = await one(c, `select 1 from public.bookings where equipment_id = $1 and status in ('approved','issued','returned')`, [id]);
      if (active) throw conflict('This item has an active booking and cannot be deleted.');
      const history = await one<{ n: number }>(
        c,
        `select (select count(*) from public.bookings where equipment_id = $1) + (select count(*) from public.inspections where equipment_id = $1) as n`,
        [id],
      );
      if ((history?.n ?? 0) > 0) {
        await c.query(`update public.equipment set deleted_at = now(), status = 'retired' where id = $1`, [id]);
        await audit(c, { shopId: user.shopId, actorId: user.id, action: 'equipment.retire', entityTable: 'equipment', entityId: id, details: { asset_code: eq.asset_code } });
        return 'retired';
      }
      await c.query('delete from public.memory_events where equipment_id = $1', [id]);
      await c.query('delete from public.equipment where id = $1', [id]);
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'equipment.delete', entityTable: 'equipment', entityId: id, details: { asset_code: eq.asset_code } });
      return 'deleted';
    });
    res.json({ outcome, message: outcome === 'retired' ? 'Item has history, so it was retired instead of deleted.' : 'Item deleted.' });
  });

  r.post('/:id/images', requireRole('admin', 'staff'), imageUpload, async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const eq = await getEquipment(db, id, user.shopId);
    const saved = await storeImages(db, storage, req, { shopId: user.shopId, equipmentId: id, kind: 'catalog', uploadedBy: user.id, isDemo: eq.is_demo });
    res.status(201).json({ images: await withSignedUrls(storage, saved as { storage_path: string }[]) });
  });

  r.post('/:id/maintenance', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const id = uuid.parse(req.params.id);
    const input = z
      .object({
        kind: z.string().trim().min(2).max(80),
        notes: z.string().trim().max(2000).nullish(),
        cost: z.coerce.number().min(0).default(0),
        status: z.enum(['scheduled', 'in_progress', 'completed']).default('completed'),
        next_due_at: isoDate.nullish(),
      })
      .parse(req.body);
    const result = await tx(db, async (c) => {
      const eq = await getEquipment(c, id, user.shopId, { forUpdate: true });
      const m = await one<{ id: string; performed_at: string; next_due_at: string | null; kind: string; notes: string | null }>(
        c,
        `insert into public.maintenance_records (shop_id, equipment_id, kind, notes, cost, status, performed_by, next_due_at, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
        [user.shopId, id, input.kind, input.notes ?? null, input.cost, input.status, user.id, input.next_due_at ?? null, eq.is_demo],
      );
      if (input.status === 'in_progress' && eq.status === 'available') {
        await c.query(`update public.equipment set status = 'maintenance' where id = $1`, [id]);
      } else if (input.status === 'completed' && eq.status === 'maintenance') {
        await c.query(`update public.equipment set status = 'available' where id = $1`, [id]);
      }
      let memId: string | null = null;
      if (input.status === 'completed') {
        memId = await memory.record(c, {
          shopId: user.shopId,
          equipmentId: id,
          eventType: 'maintenance_completed',
          sourceTable: 'maintenance_records',
          sourceId: m!.id,
          content: compose.maintenanceCompleted(eq, m!),
          context: 'maintenance',
          tags: ['maintenance', 'verified'],
          occurredAt: m!.performed_at,
          isDemo: eq.is_demo,
        });
      }
      await notify(c, { shopId: user.shopId, type: 'maintenance_update', title: `${eq.asset_code}: ${input.kind} (${input.status.replace('_', ' ')})`, entityTable: 'maintenance_records', entityId: m!.id });
      await audit(c, { shopId: user.shopId, actorId: user.id, action: 'maintenance.create', entityTable: 'maintenance_records', entityId: m!.id });
      return { m, memId };
    });
    const memoryResult = await memory.flush(result.memId ? [result.memId] : []);
    res.status(201).json({ maintenance: result.m, memory: memoryResult });
  });

  return r;
}
