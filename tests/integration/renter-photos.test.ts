/** Renter (customer) photos at pickup and return: permissions, time windows, limits, evidence trail. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHarness, dayOffset, testJpeg, type Harness } from '../support/harness.js';

describe('renter pickup / return photos', () => {
  let h: Harness;
  let eqId: string;
  const as = (u: string) => h.token(u);
  const S = () => as(h.users.staff);

  const book = async (customer: string, start: number, end: number) =>
    (await request(h.app).post('/api/bookings').set('Authorization', as(customer)).send({ equipment_id: eqId, start_date: dayOffset(start), end_date: dayOffset(end) }).expect(201)).body.booking;
  const upload = async (user: string, bookingId: string, phase: string, n = 1, caption = 'left side') => {
    let r = request(h.app).post(`/api/bookings/${bookingId}/renter-photos/${phase}`).set('Authorization', as(user));
    for (let i = 0; i < n; i++) r = r.field('caption', `${caption} ${i}`).attach('images', await testJpeg(`renter ${phase} ${i}`), `p${i}.jpg`);
    return r;
  };
  /** Upload and assert the HTTP status. */
  const up = async (status: number, user: string, bookingId: string, phase: string, n = 1) => {
    const res = await upload(user, bookingId, phase, n);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res;
  };

  beforeAll(async () => {
    h = await createHarness();
    eqId = (await request(h.app).post('/api/equipment').set('Authorization', S()).send({ asset_code: 'CAM900', name: 'Test Camera', daily_rate: 1000, accessories: ['battery'] }).expect(201)).body.equipment.id;
  });
  afterAll(async () => h?.close());

  it('follows the booking lifecycle: no photos while requested, pickup once approved, return once issued', async () => {
    const b = await book(h.users.alice, 0, 1);
    const r1 = await up(409, h.users.alice, b.id, 'pickup');
    expect(r1.body.error.message).toMatch(/once the shop approves/);

    await request(h.app).post(`/api/bookings/${b.id}/approve`).set('Authorization', S()).expect(200);
    await up(409, h.users.alice, b.id, 'return'); // not collected yet
    const ok = await up(201, h.users.alice, b.id, 'pickup', 2);
    expect(ok.body.total).toBe(2);
    expect(ok.body.images[0].url).toMatch(/signed/);

    // Issue (needs a staff pre-rental inspection), then return photos are allowed.
    const ins = (await request(h.app).post('/api/inspections').set('Authorization', S()).send({ equipment_id: eqId, booking_id: b.id, type: 'pre_rental' }).expect(201)).body.inspection;
    await request(h.app).post(`/api/inspections/${ins.id}/images`).set('Authorization', S()).attach('images', await testJpeg('staff'), 's.jpg').expect(201);
    await request(h.app).post(`/api/inspections/${ins.id}/submit`).set('Authorization', S()).send({ condition: 'good' }).expect(200);
    await request(h.app).post(`/api/bookings/${b.id}/issue`).set('Authorization', S()).expect(200);
    await up(201, h.users.alice, b.id, 'pickup'); // still within 24 h of pickup
    await up(201, h.users.alice, b.id, 'return');

    // The staff inspection page and the customer view both show them, grouped by phase.
    const list = await request(h.app).get(`/api/bookings/${b.id}/renter-photos`).set('Authorization', as(h.users.alice)).expect(200);
    expect(list.body.pickup).toHaveLength(3);
    expect(list.body.return).toHaveLength(1);
    expect(list.body.can_upload).toEqual({ pickup: true, return: true });
    const insView = await request(h.app).get(`/api/inspections/${ins.id}`).set('Authorization', S()).expect(200);
    expect(insView.body.renter_photos.pickup).toHaveLength(3);

    // Each upload batch is an evidence memory for the item, labelled as customer-taken.
    const mem = await h.db.query(`select content from public.memory_events where event_type = 'renter_evidence' and source_id = $1 order by created_at`, [b.id]);
    expect(mem.rows).toHaveLength(3);
    expect(mem.rows[0].content).toMatch(/NOT a staff inspection/);
    expect(mem.rows[0].content).not.toMatch(/Alice/); // no customer names in memory

    // After return: return photos allowed for 24 h, pickup photos no longer.
    await request(h.app).post(`/api/bookings/${b.id}/return`).set('Authorization', S()).expect(200);
    await up(201, h.users.alice, b.id, 'return');
    await up(409, h.users.alice, b.id, 'pickup');
  });

  it('only the renter of that booking can add photos; others cannot even view them', async () => {
    const b = await book(h.users.alice, 10, 11);
    await request(h.app).post(`/api/bookings/${b.id}/approve`).set('Authorization', S()).expect(200);
    await up(403, h.users.bob, b.id, 'pickup');
    const staffTry = await up(403, h.users.staff, b.id, 'pickup');
    expect(staffTry.body.error.message).toMatch(/Only the customer/);
    await request(h.app).get(`/api/bookings/${b.id}/renter-photos`).set('Authorization', as(h.users.bob)).expect(403);
    const staffView = await request(h.app).get(`/api/bookings/${b.id}/renter-photos`).set('Authorization', S()).expect(200);
    expect(staffView.body.blockers).toBeNull(); // staff see photos read-only
    expect(staffView.body.can_upload).toEqual({ pickup: false, return: false });
    await request(h.app).post(`/api/bookings/${b.id}/renter-photos/pickup`).expect(401);
  });

  it('enforces the per-phase limit, file type and valid phase', async () => {
    const b = await book(h.users.bob, 20, 21);
    await request(h.app).post(`/api/bookings/${b.id}/approve`).set('Authorization', S()).expect(200);
    await up(201, h.users.bob, b.id, 'pickup', 6);
    const over = await up(400, h.users.bob, b.id, 'pickup', 5);
    expect(over.body.error.message).toMatch(/at most 10/);
    await up(201, h.users.bob, b.id, 'pickup', 4); // exactly 10 is fine
    await up(400, h.users.bob, b.id, 'pickup', 1);
    await request(h.app).post(`/api/bookings/${b.id}/renter-photos/pickup`).set('Authorization', as(h.users.bob)).attach('images', Buffer.from('<?php system($_GET[1]); ?>'), { filename: 'x.jpg', contentType: 'image/jpeg' }).expect(400); // limit reached is checked first
    const b2 = await book(h.users.bob, 30, 31);
    await request(h.app).post(`/api/bookings/${b2.id}/approve`).set('Authorization', S()).expect(200);
    await request(h.app).post(`/api/bookings/${b2.id}/renter-photos/pickup`).set('Authorization', as(h.users.bob)).attach('images', Buffer.from('<?php system($_GET[1]); ?>'), { filename: 'x.jpg', contentType: 'image/jpeg' }).expect(400);
    await request(h.app).post(`/api/bookings/${b2.id}/renter-photos/pickup`).set('Authorization', as(h.users.bob)).expect(400); // no files
    await up(400, h.users.bob, b2.id, 'during');
  });

  it('cancelled and rejected bookings accept no renter photos', async () => {
    const b = await book(h.users.alice, 40, 41);
    await request(h.app).post(`/api/bookings/${b.id}/cancel`).set('Authorization', as(h.users.alice)).expect(200);
    const r = await up(409, h.users.alice, b.id, 'pickup');
    expect(r.body.error.message).toMatch(/cancelled/);
  });

  it('database rules: renter photos must name booking + phase, and browsers see only their own', async () => {
    const shop = h.shopId;
    await expect(
      h.db.query(`insert into public.equipment_images (shop_id, equipment_id, kind, storage_path, mime_type, size_bytes) values ($1,$2,'renter','x/y.jpg','image/jpeg',10)`, [shop, eqId]),
    ).rejects.toMatchObject({ code: '23514' });
    const asUser = async (userId: string) => {
      const c = await h.db.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
        await c.query('set local role authenticated');
        return (await c.query(`select b.customer_id from public.equipment_images i join public.bookings b on b.id = i.booking_id where i.kind = 'renter'`)).rows;
      } finally {
        await c.query('rollback').catch(() => undefined);
        c.release();
      }
    };
    const alice = await asUser(h.users.alice);
    expect(alice.length).toBeGreaterThan(0);
    expect(alice.every((r) => r.customer_id === h.users.alice)).toBe(true);
    expect((await asUser(h.users.staff)).length).toBeGreaterThan(alice.length);
  });
});
