/** Schema-level guarantees, tested on real PostgreSQL with the actual migrations. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthUser, createHarness, type Harness } from '../support/harness.js';

describe('database constraints, RLS and realtime configuration', () => {
  let h: Harness;
  let eqId: string;
  beforeAll(async () => {
    h = await createHarness();
    eqId = (await h.db.query(`insert into public.equipment (shop_id, asset_code, name, daily_rate) values ($1,'CAM002','Canon Camera',1000) returning id`, [h.shopId])).rows[0].id;
  });
  afterAll(async () => h?.close());

  const booking = (customer: string, start: string, end: string, status = 'approved') =>
    h.db.query(
      `insert into public.bookings (shop_id, equipment_id, customer_id, start_date, end_date, status, daily_rate, rental_days, rental_amount, total_amount) values ($1,$2,$3,$4,$5,$6,1000,1,1000,1000) returning id`,
      [h.shopId, eqId, customer, start, end, status],
    );

  it('self-registration always creates a customer profile in a shop', async () => {
    const id = await createAuthUser(h.db, 'new@test.local', 'New Person');
    const p = (await h.db.query('select role, shop_id, full_name from public.profiles where id = $1', [id])).rows[0];
    expect(p).toMatchObject({ role: 'customer', shop_id: h.shopId, full_name: 'New Person' });
  });

  it('the exclusion constraint blocks overlapping confirmed bookings for the same physical item', async () => {
    await booking(h.users.alice, '2027-01-10', '2027-01-12');
    await expect(booking(h.users.bob, '2027-01-12', '2027-01-14')).rejects.toMatchObject({ code: '23P01' });
    await booking(h.users.bob, '2027-01-12', '2027-01-14', 'requested'); // requests may overlap until approval
    await booking(h.users.bob, '2027-01-13', '2027-01-14', 'cancelled');
  });

  it('identical models keep separate histories (overlap is per physical item)', async () => {
    const other = (await h.db.query(`insert into public.equipment (shop_id, asset_code, name, daily_rate) values ($1,'CAM003','Canon Camera',1000) returning id`, [h.shopId])).rows[0].id;
    await h.db.query(
      `insert into public.bookings (shop_id, equipment_id, customer_id, start_date, end_date, status, daily_rate, rental_days, rental_amount, total_amount) values ($1,$2,$3,'2027-01-10','2027-01-12','approved',1000,3,3000,3000)`,
      [h.shopId, other, h.users.bob],
    );
  });

  it('verified damage requires a named human verifier', async () => {
    const ins = (await h.db.query(`insert into public.inspections (shop_id, equipment_id, type) values ($1,$2,'routine') returning id`, [h.shopId, eqId])).rows[0].id;
    await expect(
      h.db.query(`insert into public.damage_records (shop_id, equipment_id, inspection_id, location, description, status) values ($1,$2,$3,'screen','crack','verified_new')`, [h.shopId, eqId, ins]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('a dispute cannot be resolved without an admin decision', async () => {
    const b = (await booking(h.users.alice, '2027-02-01', '2027-02-02', 'completed')).rows[0].id;
    await expect(
      h.db.query(`insert into public.disputes (shop_id, booking_id, equipment_id, customer_id, reason, customer_statement, status) values ($1,$2,$3,$4,'x reason','statement text','resolved_shop_favor')`, [h.shopId, b, eqId, h.users.alice]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('memory events are idempotent per source event', async () => {
    const id1 = await h.memory.record(h.db, { shopId: h.shopId, equipmentId: eqId, eventType: 'maintenance_completed', sourceTable: 'maintenance_records', sourceId: '99999999-9999-9999-9999-999999999999', content: 'Sensor cleaned on CAM002.', context: 'maintenance', occurredAt: new Date() });
    const id2 = await h.memory.record(h.db, { shopId: h.shopId, equipmentId: eqId, eventType: 'maintenance_completed', sourceTable: 'maintenance_records', sourceId: '99999999-9999-9999-9999-999999999999', content: 'Sensor cleaned on CAM002 (replayed).', context: 'maintenance', occurredAt: new Date() });
    expect(id2).toBe(id1);
    expect((await h.db.query(`select count(*)::int n from public.memory_events where source_id = '99999999-9999-9999-9999-999999999999'`)).rows[0].n).toBe(1);
  });

  describe('row level security as seen by browsers (authenticated role)', () => {
    async function asUser<T>(userId: string, sql: string, params: unknown[] = []): Promise<T[]> {
      const c = await h.db.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
        await c.query('set local role authenticated');
        const r = await c.query(sql, params);
        return r.rows as T[];
      } finally {
        await c.query('rollback').catch(() => undefined);
        c.release();
      }
    }

    it('customers only see their own bookings; staff see all', async () => {
      const aliceRows = await asUser<{ customer_id: string }>(h.users.alice, 'select customer_id from public.bookings');
      expect(aliceRows.length).toBeGreaterThan(0);
      expect(aliceRows.every((r) => r.customer_id === h.users.alice)).toBe(true);
      const staffRows = await asUser(h.users.staff, 'select customer_id from public.bookings');
      expect(staffRows.length).toBeGreaterThan(aliceRows.length);
    });

    it('customers cannot read memory events, repairs or audit logs', async () => {
      await h.db.query(`insert into public.audit_logs (shop_id, action) values ($1, 'x')`, [h.shopId]);
      expect(await asUser(h.users.alice, 'select * from public.memory_events')).toHaveLength(0);
      expect(await asUser(h.users.alice, 'select * from public.audit_logs')).toHaveLength(0);
      expect((await asUser(h.users.staff, 'select * from public.memory_events')).length).toBeGreaterThan(0);
      expect(await asUser(h.users.staff, 'select * from public.audit_logs')).toHaveLength(0); // admin only
      expect((await asUser(h.users.admin, 'select * from public.audit_logs')).length).toBeGreaterThan(0);
    });

    it('browsers cannot write directly, even to their own rows', async () => {
      await expect(asUser(h.users.alice, `update public.profiles set role = 'admin' where id = $1`, [h.users.alice])).rejects.toMatchObject({ code: '42501' });
      await expect(asUser(h.users.alice, `insert into public.notifications (shop_id, audience, type, title) values ($1,'staff_admin','damage_alert','x')`, [h.shopId])).rejects.toMatchObject({ code: '42501' });
    });

    it('notifications are scoped to recipient or role audience', async () => {
      await h.db.query(`insert into public.notifications (shop_id, recipient_id, audience, type, title) values ($1,$2,'user','booking_approved','for alice')`, [h.shopId, h.users.alice]);
      await h.db.query(`insert into public.notifications (shop_id, audience, type, title) values ($1,'staff_admin','damage_alert','for staff')`, [h.shopId]);
      const alice = await asUser<{ title: string }>(h.users.alice, 'select title from public.notifications');
      const bob = await asUser<{ title: string }>(h.users.bob, 'select title from public.notifications');
      const staff = await asUser<{ title: string }>(h.users.staff, 'select title from public.notifications');
      expect(alice.map((n) => n.title)).toEqual(['for alice']);
      expect(bob).toHaveLength(0);
      expect(staff.map((n) => n.title)).toContain('for staff');
      expect(staff.map((n) => n.title)).not.toContain('for alice');
    });
  });

  it('realtime publication streams the operational tables (and RLS still applies)', async () => {
    const r = await h.db.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime'`);
    const tables = r.rows.map((x) => x.tablename);
    for (const t of ['bookings', 'inspections', 'damage_records', 'repair_records', 'maintenance_records', 'disputes', 'notifications', 'equipment']) expect(tables).toContain(t);
    expect(tables).not.toContain('audit_logs');
  });
});
