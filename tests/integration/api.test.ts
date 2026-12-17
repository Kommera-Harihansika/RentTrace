/** Authentication, authorization, booking rules, uploads and dispute resolution through the HTTP API. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHarness, dayOffset, testJpeg, type Harness } from '../support/harness.js';

describe('RentTrace API', () => {
  let h: Harness;
  let eq: { id: string };
  const as = (u: string) => h.token(u);

  beforeAll(async () => {
    h = await createHarness();
    eq = (await request(h.app).post('/api/equipment').set('Authorization', as(h.users.admin)).send({ asset_code: 'DRN001', name: 'DJI Mini Drone', daily_rate: 2000, deposit: 5000, accessories: ['controller'] }).expect(201)).body.equipment;
  });
  afterAll(async () => h?.close());

  describe('authentication', () => {
    it('rejects missing and invalid tokens', async () => {
      await request(h.app).get('/api/me').expect(401);
      await request(h.app).get('/api/me').set('Authorization', 'Bearer forged').expect(401);
    });
    it('returns the profile with role from the database', async () => {
      const r = await request(h.app).get('/api/me').set('Authorization', as(h.users.alice)).expect(200);
      expect(r.body.user.role).toBe('customer');
    });
    it('health endpoint is public and reports dependencies honestly', async () => {
      const r = await request(h.app).get('/api/health').expect(200);
      expect(r.body.database).toBe(true);
      expect(r.body.hindsight.configured).toBe(false);
      expect(r.body.ai.configured).toBe(false);
    });
  });

  describe('authorization', () => {
    it('customers cannot manage equipment or approve bookings', async () => {
      await request(h.app).post('/api/equipment').set('Authorization', as(h.users.alice)).send({ asset_code: 'X001', name: 'Nope', daily_rate: 1 }).expect(403);
      const b = (await request(h.app).post('/api/bookings').set('Authorization', as(h.users.alice)).send({ equipment_id: eq.id, start_date: dayOffset(30), end_date: dayOffset(31) }).expect(201)).body.booking;
      await request(h.app).post(`/api/bookings/${b.id}/approve`).set('Authorization', as(h.users.alice)).expect(403);
      await request(h.app).get(`/api/bookings/${b.id}`).set('Authorization', as(h.users.bob)).expect(403);
      await request(h.app).get(`/api/equipment/${eq.id}/memory/timeline`).set('Authorization', as(h.users.alice)).expect(403);
      await request(h.app).get(`/api/equipment/${eq.id}/history`).set('Authorization', as(h.users.alice)).expect(403);
    });
    it('customers cannot book on behalf of others', async () => {
      await request(h.app).post('/api/bookings').set('Authorization', as(h.users.alice)).send({ equipment_id: eq.id, start_date: dayOffset(40), end_date: dayOffset(41), customer_id: h.users.bob }).expect(403);
    });
    it('only admins create staff accounts or delete equipment', async () => {
      await request(h.app).post('/api/users').set('Authorization', as(h.users.staff)).send({ email: 's2@test.local', full_name: 'Staff Two', role: 'staff', password: 'abcdefghijk' }).expect(403);
      const r = await request(h.app).post('/api/users').set('Authorization', as(h.users.admin)).send({ email: 's2@test.local', full_name: 'Staff Two', role: 'staff', password: 'abcdefghijk' }).expect(201);
      expect(r.body.user.role).toBe('staff');
      await request(h.app).delete(`/api/equipment/${eq.id}`).set('Authorization', as(h.users.staff)).expect(403);
    });
    it('memory sync needs the cron secret or an admin', async () => {
      await request(h.app).post('/api/memory/sync').expect(401);
      await request(h.app).post('/api/memory/sync').set('Authorization', 'Bearer wrong').expect(401);
      await request(h.app).post('/api/memory/sync').set('Authorization', 'Bearer test-cron-secret').expect(200);
      await request(h.app).post('/api/memory/sync').set('Authorization', as(h.users.staff)).expect(403);
    });
    it('validates input server-side', async () => {
      const r = await request(h.app).post('/api/equipment').set('Authorization', as(h.users.admin)).send({ asset_code: 'bad code!', name: 'x', daily_rate: -5 }).expect(400);
      expect(r.body.error.code).toBe('validation_error');
      await request(h.app).get('/api/bookings/not-a-uuid').set('Authorization', as(h.users.admin)).expect(400);
    });
  });

  describe('bookings', () => {
    it('calculates charges, prevents overlaps and tracks payments', async () => {
      const b1 = (await request(h.app).post('/api/bookings').set('Authorization', as(h.users.alice)).send({ equipment_id: eq.id, start_date: dayOffset(3), end_date: dayOffset(5) }).expect(201)).body.booking;
      expect(b1.rental_days).toBe(3);
      expect(b1.total_amount).toBe(2000 * 3 + 5000);
      const b2 = (await request(h.app).post('/api/bookings').set('Authorization', as(h.users.bob)).send({ equipment_id: eq.id, start_date: dayOffset(5), end_date: dayOffset(6) }).expect(201)).body.booking;
      await request(h.app).post(`/api/bookings/${b1.id}/approve`).set('Authorization', as(h.users.staff)).expect(200);
      // Overlapping approval is refused by the database constraint.
      const clash = await request(h.app).post(`/api/bookings/${b2.id}/approve`).set('Authorization', as(h.users.staff)).expect(409);
      expect(clash.body.error.code).toBe('booking_overlap');
      // And new requests for the booked range are refused up front.
      await request(h.app).post('/api/bookings').set('Authorization', as(h.users.bob)).send({ equipment_id: eq.id, start_date: dayOffset(4), end_date: dayOffset(4) }).expect(409);
      // Availability is reported per range.
      const list = await request(h.app).get(`/api/equipment?from=${dayOffset(4)}&to=${dayOffset(4)}`).set('Authorization', as(h.users.bob)).expect(200);
      expect(list.body.equipment.find((e: { id: string }) => e.id === eq.id).available_for_range).toBe(false);

      await request(h.app).post(`/api/bookings/${b1.id}/payments`).set('Authorization', as(h.users.staff)).send({ kind: 'deposit', amount: 5000, method: 'upi' }).expect(201);
      const paid = await request(h.app).post(`/api/bookings/${b1.id}/payments`).set('Authorization', as(h.users.staff)).send({ kind: 'rental', amount: 6000, method: 'cash' }).expect(201);
      expect(paid.body.booking.payment_status).toBe('paid');
    });
    it('rejects past dates and inverted ranges', async () => {
      await request(h.app).post('/api/bookings').set('Authorization', as(h.users.alice)).send({ equipment_id: eq.id, start_date: dayOffset(-2), end_date: dayOffset(1) }).expect(400);
      await request(h.app).post('/api/bookings').set('Authorization', as(h.users.alice)).send({ equipment_id: eq.id, start_date: dayOffset(9), end_date: dayOffset(8) }).expect(400);
    });
  });

  describe('uploads and inspections', () => {
    it('accepts real images and rejects disguised files', async () => {
      const ins = (await request(h.app).post('/api/inspections').set('Authorization', as(h.users.staff)).send({ equipment_id: eq.id, type: 'intake' }).expect(201)).body.inspection;
      await request(h.app).post(`/api/inspections/${ins.id}/images`).set('Authorization', as(h.users.staff)).attach('images', Buffer.from('<script>alert(1)</script>'), { filename: 'evil.jpg', contentType: 'image/jpeg' }).expect(400);
      await request(h.app).post(`/api/inspections/${ins.id}/submit`).set('Authorization', as(h.users.staff)).send({ condition: 'good' }).expect(400); // photo required
      const up = await request(h.app).post(`/api/inspections/${ins.id}/images`).set('Authorization', as(h.users.staff)).attach('images', await testJpeg('drone top'), 'top.jpg').expect(201);
      expect(up.body.images[0].url).toMatch(/signed/);
      expect(up.body.images[0].storage_path.startsWith(h.shopId)).toBe(true);
      await request(h.app).post(`/api/inspections/${ins.id}/images`).set('Authorization', as(h.users.alice)).attach('images', await testJpeg('x'), 'x.jpg').expect(403);
      const sub = await request(h.app).post(`/api/inspections/${ins.id}/submit`).set('Authorization', as(h.users.staff)).send({ condition: 'excellent', damages: [{ location: 'propeller guard', description: 'scuff', severity: 'minor' }] }).expect(200);
      expect(sub.body.inspection.status).toBe('verified');
      expect(sub.body.damages[0].status).toBe('pre_existing');
      // Hindsight not configured here: the memory is safely queued in the outbox.
      const ev = await h.db.query(`select status from public.memory_events where source_id = $1`, [ins.id]);
      expect(ev.rows[0].status).toBe('pending');
    });
  });

  describe('disputes', () => {
    it('customer submits, staff reviews, only an admin resolves', async () => {
      const b = (await request(h.app).post('/api/bookings').set('Authorization', as(h.users.bob)).send({ equipment_id: eq.id, start_date: dayOffset(20), end_date: dayOffset(21) }).expect(201)).body.booking;
      await h.db.query(`update public.bookings set status = 'completed' where id = $1`, [b.id]);
      await request(h.app).post('/api/disputes').set('Authorization', as(h.users.alice)).send({ booking_id: b.id, reason: 'Charged unfairly', customer_statement: 'Not my booking but trying anyway' }).expect(403);
      const d = (await request(h.app).post('/api/disputes').set('Authorization', as(h.users.bob)).send({ booking_id: b.id, reason: 'Damage was already there', customer_statement: 'The scuff on the guard existed when I picked it up.' }).expect(201)).body.dispute;
      await request(h.app).post('/api/disputes').set('Authorization', as(h.users.bob)).send({ booking_id: b.id, reason: 'Again', customer_statement: 'Duplicate dispute attempt' }).expect(409);
      await request(h.app).post(`/api/disputes/${d.id}/review`).set('Authorization', as(h.users.staff)).expect(200);
      await request(h.app).post(`/api/disputes/${d.id}/resolve`).set('Authorization', as(h.users.staff)).send({ status: 'resolved_customer_favor', admin_decision: 'Damage pre-dates rental per intake inspection.' }).expect(403);
      const detail = await request(h.app).get(`/api/disputes/${d.id}`).set('Authorization', as(h.users.admin)).expect(200);
      expect(detail.body.memory.status).toBe('disabled'); // honest: no Hindsight configured in this suite
      const res = await request(h.app).post(`/api/disputes/${d.id}/resolve`).set('Authorization', as(h.users.admin)).send({ status: 'resolved_customer_favor', admin_decision: 'Damage pre-dates rental per intake inspection.' }).expect(200);
      expect(res.body.dispute.amount_charged).toBe(0);
      expect(res.body.dispute.decided_by).toBe(h.users.admin);
      const mem = await h.db.query(`select content from public.memory_events where source_id = $1`, [d.id]);
      expect(mem.rows[0].content).toMatch(/resolved by an administrator/);
      const cust = await request(h.app).get(`/api/disputes/${d.id}`).set('Authorization', as(h.users.bob)).expect(200);
      expect(cust.body.memory).toBeNull(); // customers never receive internal memory
    });
  });

  describe('repairs', () => {
    it('tracks a repair through completion and updates availability', async () => {
      const r = (await request(h.app).post('/api/repairs').set('Authorization', as(h.users.staff)).send({ equipment_id: eq.id, fault: 'Gimbal drift', cost: 0 }).expect(201)).body.repair;
      expect((await h.db.query('select status from public.equipment where id = $1', [eq.id])).rows[0].status).toBe('under_repair');
      await request(h.app).post(`/api/repairs/${r.id}/images`).set('Authorization', as(h.users.staff)).attach('images', await testJpeg('gimbal'), 'g.jpg').expect(201);
      const done = await request(h.app).post(`/api/repairs/${r.id}/complete`).set('Authorization', as(h.users.staff)).send({ work_performed: 'Recalibrated gimbal IMU', cost: 800, outcome: 'fixed', condition_after: 'good' }).expect(200);
      expect(done.body.repair.status).toBe('completed');
      expect((await h.db.query('select status, condition from public.equipment where id = $1', [eq.id])).rows[0]).toEqual({ status: 'available', condition: 'good' });
      await request(h.app).post(`/api/repairs/${r.id}/complete`).set('Authorization', as(h.users.staff)).send({ work_performed: 'again', cost: 1, outcome: 'fixed', condition_after: 'good' }).expect(409);
    });
  });

  describe('dashboards', () => {
    it('serve role-appropriate data', async () => {
      const admin = await request(h.app).get('/api/dashboard/admin').set('Authorization', as(h.users.admin)).expect(200);
      expect(admin.body.counts.total_equipment).toBe(1);
      expect(admin.body.bookings_by_day).toHaveLength(14);
      await request(h.app).get('/api/dashboard/admin').set('Authorization', as(h.users.alice)).expect(403);
      await request(h.app).get('/api/dashboard/staff').set('Authorization', as(h.users.staff)).expect(200);
      const cust = await request(h.app).get('/api/dashboard/customer').set('Authorization', as(h.users.alice)).expect(200);
      expect(cust.body.booking_history.every((b: { customer_id: string }) => b.customer_id === h.users.alice)).toBe(true);
    });
  });
});
