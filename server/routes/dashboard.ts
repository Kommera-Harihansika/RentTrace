import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { currentUser, requireRole } from '../lib/auth.js';
import { many, one } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit } from '../domain/common.js';

export function dashboardRoutes(deps: AppDeps) {
  const r = Router();
  const { db } = deps;

  r.get('/admin', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const s = user.shopId;
    const [counts, statusBreakdown, bookingsByDay, alerts, pendingInspections, repairs, disputes, activity, memoryStats] = await Promise.all([
      one(
        db,
        `select
           (select count(*)::int from public.equipment where shop_id = $1 and deleted_at is null) as total_equipment,
           (select count(*)::int from public.equipment where shop_id = $1 and deleted_at is null and status = 'available') as available,
           (select count(*)::int from public.equipment where shop_id = $1 and deleted_at is null and status = 'rented') as rented,
           (select count(*)::int from public.damage_records where shop_id = $1 and status = 'suspected_new') as damage_alerts,
           (select count(*)::int from public.bookings b where b.shop_id = $1 and b.status = 'returned') +
           (select count(*)::int from public.inspections where shop_id = $1 and status = 'submitted') as pending_inspections,
           (select count(*)::int from public.repair_records where shop_id = $1 and status in ('open','in_progress')) as open_repairs,
           (select count(*)::int from public.disputes where shop_id = $1 and status in ('open','under_review')) as open_disputes,
           (select count(*)::int from public.bookings where shop_id = $1 and status = 'requested') as booking_requests,
           (select coalesce(sum(amount_paid),0)::numeric from public.bookings where shop_id = $1 and created_at > now() - interval '30 days') as revenue_30d`,
        [s],
      ),
      many(db, `select status, count(*)::int as n from public.equipment where shop_id = $1 and deleted_at is null group by status order by status`, [s]),
      many(
        db,
        `select to_char(d, 'YYYY-MM-DD') as day,
           (select count(*)::int from public.bookings b where b.shop_id = $1 and b.created_at::date = d) as requests,
           (select count(*)::int from public.bookings b where b.shop_id = $1 and b.issued_at::date = d) as issued,
           (select count(*)::int from public.bookings b where b.shop_id = $1 and b.returned_at::date = d) as returned
         from generate_series(current_date - 13, current_date, interval '1 day') as d order by d`,
        [s],
      ),
      many(db, `select d.id, d.location, d.description, d.severity, d.source, d.ai_confidence, d.inspection_id, d.created_at, e.asset_code, e.name as equipment_name
                from public.damage_records d join public.equipment e on e.id = d.equipment_id where d.shop_id = $1 and d.status = 'suspected_new' order by d.created_at desc limit 10`, [s]),
      many(db, `select i.id, i.type, i.status, i.created_at, e.asset_code, e.name as equipment_name from public.inspections i join public.equipment e on e.id = i.equipment_id
                where i.shop_id = $1 and i.status in ('draft','submitted') order by i.created_at desc limit 10`, [s]),
      many(db, `select r.id, r.fault, r.status, r.started_at, e.asset_code from public.repair_records r join public.equipment e on e.id = r.equipment_id where r.shop_id = $1 and r.status in ('open','in_progress') order by r.started_at desc limit 10`, [s]),
      many(db, `select d.id, d.reason, d.status, d.created_at, e.asset_code, p.full_name as customer_name from public.disputes d join public.equipment e on e.id = d.equipment_id join public.profiles p on p.id = d.customer_id where d.shop_id = $1 and d.status in ('open','under_review') order by d.created_at desc limit 10`, [s]),
      many(db, `select a.id, a.action, a.entity_table, a.entity_id, a.created_at, p.full_name as actor_name from public.audit_logs a left join public.profiles p on p.id = a.actor_id where a.shop_id = $1 order by a.created_at desc limit 15`, [s]),
      many<{ status: string; n: number }>(db, `select status, count(*)::int as n from public.memory_events where shop_id = $1 group by status`, [s]),
    ]);
    res.json({
      counts,
      status_breakdown: statusBreakdown,
      bookings_by_day: bookingsByDay,
      alerts,
      pending_inspections: pendingInspections,
      repairs,
      disputes,
      activity,
      memory: Object.fromEntries(memoryStats.map((m) => [m.status, m.n])),
    });
  });

  r.get('/staff', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const s = user.shopId;
    const base = `select b.id, b.start_date, b.end_date, b.status, b.payment_status, e.id as equipment_id, e.asset_code, e.name as equipment_name, e.status as equipment_status, p.full_name as customer_name,
      (select i.id from public.inspections i where i.booking_id = b.id and i.type = 'pre_rental' and i.status in ('submitted','verified') limit 1) as pre_inspection_id
      from public.bookings b join public.equipment e on e.id = b.equipment_id join public.profiles p on p.id = b.customer_id where b.shop_id = $1`;
    const [todaysRentals, expectedReturns, pendingInspections, underRepair, requests] = await Promise.all([
      many(db, `${base} and b.status = 'approved' and b.start_date <= current_date + 1 order by b.start_date`, [s]),
      many(db, `${base} and b.status = 'issued' and b.end_date <= current_date + 1 order by b.end_date`, [s]),
      many(db, `select b.id as booking_id, b.returned_at, e.id as equipment_id, e.asset_code, e.name as equipment_name, p.full_name as customer_name,
                  (select i.id from public.inspections i where i.booking_id = b.id and i.type = 'post_rental' order by i.created_at desc limit 1) as inspection_id,
                  (select i.status from public.inspections i where i.booking_id = b.id and i.type = 'post_rental' order by i.created_at desc limit 1) as inspection_status
                from public.bookings b join public.equipment e on e.id = b.equipment_id join public.profiles p on p.id = b.customer_id
                where b.shop_id = $1 and b.status = 'returned' order by b.returned_at`, [s]),
      many(db, `select e.id, e.asset_code, e.name, r.id as repair_id, r.fault, r.started_at from public.equipment e left join lateral (
                  select * from public.repair_records rr where rr.equipment_id = e.id and rr.status in ('open','in_progress') order by started_at desc limit 1) r on true
                where e.shop_id = $1 and e.status = 'under_repair' and e.deleted_at is null`, [s]),
      many(db, `${base} and b.status = 'requested' order by b.created_at`, [s]),
    ]);
    res.json({ todays_rentals: todaysRentals, expected_returns: expectedReturns, pending_inspections: pendingInspections, under_repair: underRepair, booking_requests: requests });
  });

  r.get('/customer', async (req, res) => {
    const user = currentUser(req);
    const [active, history, reports, disputes] = await Promise.all([
      many(db, `select b.*, e.asset_code, e.name as equipment_name,
                  (select count(*)::int from public.equipment_images i where i.booking_id = b.id and i.kind = 'renter' and i.phase = 'pickup') as pickup_photo_count,
                  (select count(*)::int from public.equipment_images i where i.booking_id = b.id and i.kind = 'renter' and i.phase = 'return') as return_photo_count
                from public.bookings b join public.equipment e on e.id = b.equipment_id where b.customer_id = $1 and b.status in ('requested','approved','issued','returned') order by b.start_date`, [user.id]),
      many(db, `select b.*, e.asset_code, e.name as equipment_name from public.bookings b join public.equipment e on e.id = b.equipment_id where b.customer_id = $1 order by b.created_at desc limit 50`, [user.id]),
      many(db, `select i.id, i.type, i.status, i.condition, i.created_at, i.booking_id, e.asset_code, e.name as equipment_name,
                  (select count(*)::int from public.damage_records d where d.inspection_id = i.id and d.status = 'verified_new') as verified_new_damage
                from public.inspections i join public.bookings b on b.id = i.booking_id join public.equipment e on e.id = i.equipment_id
                where b.customer_id = $1 and i.status in ('submitted','verified') order by i.created_at desc`, [user.id]),
      many(db, `select d.*, e.asset_code, e.name as equipment_name from public.disputes d join public.equipment e on e.id = d.equipment_id where d.customer_id = $1 order by d.created_at desc`, [user.id]),
    ]);
    res.json({ active_rentals: active, booking_history: history, inspection_reports: reports, disputes });
  });

  return r;
}

export function userRoutes(deps: AppDeps) {
  const r = Router();
  const { db, authAdmin } = deps;

  r.get('/me', async (req, res) => {
    const user = currentUser(req);
    const shop = await one(db, 'select id, name, slug, currency from public.shops where id = $1', [user.shopId]);
    res.json({ user, shop });
  });

  r.patch('/me', async (req, res) => {
    const user = currentUser(req);
    const input = z.object({ full_name: z.string().trim().min(1).max(120).optional(), phone: z.string().trim().max(30).nullish() }).parse(req.body);
    const p = await one(db, 'update public.profiles set full_name = coalesce($2, full_name), phone = coalesce($3, phone) where id = $1 returning id, full_name, phone', [user.id, input.full_name ?? null, input.phone ?? null]);
    res.json({ profile: p });
  });

  r.get('/users', requireRole('admin', 'staff'), async (req, res) => {
    const user = currentUser(req);
    const role = z.enum(['admin', 'staff', 'customer']).optional().parse(req.query.role);
    const rows = await many(db, `select id, full_name, email, phone, role, is_demo, created_at from public.profiles where shop_id = $1 and ($2::text is null or role::text = $2) order by role, full_name`, [user.shopId, role ?? null]);
    res.json({ users: rows });
  });

  /** Admins create staff/admin accounts. Public sign-up can only ever create customers. */
  r.post('/users', requireRole('admin'), async (req, res) => {
    const user = currentUser(req);
    if (!authAdmin) throw badRequest('User administration requires SUPABASE_SERVICE_ROLE_KEY.');
    const input = z
      .object({
        email: z.string().trim().toLowerCase().email(),
        full_name: z.string().trim().min(2).max(120),
        role: z.enum(['admin', 'staff']),
        password: z.string().min(10, 'Temporary password must be at least 10 characters').max(72),
      })
      .parse(req.body);
    const shop = await one<{ slug: string }>(db, 'select slug from public.shops where id = $1', [user.shopId]);
    const id = await authAdmin.createUser({ email: input.email, password: input.password, fullName: input.full_name, shopSlug: shop?.slug });
    const p = await one(db, `update public.profiles set role = $2, shop_id = $3, full_name = $4, email = $5 where id = $1 returning id, full_name, email, role`, [id, input.role, user.shopId, input.full_name, input.email]);
    if (!p) throw conflict('Account created but profile setup failed; check the handle_new_user trigger.');
    await audit(db, { shopId: user.shopId, actorId: user.id, action: 'user.create', entityTable: 'profiles', entityId: id, details: { role: input.role } });
    res.status(201).json({ user: p });
  });

  r.patch('/users/:id/role', requireRole('admin'), async (req, res) => {
    const user = currentUser(req);
    const id = z.string().uuid().parse(req.params.id);
    const { role } = z.object({ role: z.enum(['admin', 'staff', 'customer']) }).parse(req.body);
    if (id === user.id) throw badRequest('You cannot change your own role.');
    const p = await one(db, 'update public.profiles set role = $3 where id = $1 and shop_id = $2 returning id, full_name, role', [id, user.shopId, role]);
    if (!p) throw notFound('User');
    await audit(db, { shopId: user.shopId, actorId: user.id, action: 'user.role', entityTable: 'profiles', entityId: id, details: { role } });
    res.json({ user: p });
  });

  r.get('/notifications', async (req, res) => {
    const user = currentUser(req);
    const rows = await many(
      db,
      `select * from public.notifications where shop_id = $1 and (recipient_id = $2 or ($3 and audience = 'staff_admin') or ($4 and audience = 'admin'))
       order by created_at desc limit 40`,
      [user.shopId, user.id, user.role !== 'customer', user.role === 'admin'],
    );
    res.json({ notifications: rows });
  });

  r.post('/notifications/read', async (req, res) => {
    const user = currentUser(req);
    const { ids } = z.object({ ids: z.array(z.string().uuid()).max(100).optional() }).parse(req.body ?? {});
    await db.query(
      `update public.notifications set read_at = now() where shop_id = $1 and read_at is null and ($4::uuid[] is null or id = any($4))
         and (recipient_id = $2 or ($3 and audience <> 'user'))`,
      [user.shopId, user.id, user.role !== 'customer', ids ?? null],
    );
    res.json({ ok: true });
  });

  return r;
}
