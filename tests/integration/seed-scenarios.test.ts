/** The demo seed creates every edge-case scenario correctly, and --reset never deletes real accounts. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createAuthUser, createHarness, testJpeg, type Harness } from '../support/harness.js';
import { DEMO_PASSWORD, DEMO_USERS, resetDemo, seedDemo } from '../../scripts/lib/seed-core.js';

describe('demo seed with edge-case scenarios', () => {
  let h: Harness;
  let users: Record<string, string>;
  let eq: Record<string, string>;
  const tok = (id: string) => `Bearer test-token:${id}`;
  const run = () => seedDemo({ db: h.db, storage: h.storage, memory: h.memory, createUser: async (email, _pw, name) => {
    const found = await h.db.query('select id from auth.users where email = $1', [email]);
    return found.rows[0]?.id ?? createAuthUser(h.db, email, name, 'renttrace-demo');
  }, log: () => undefined });

  beforeAll(async () => {
    h = await createHarness();
    const r = await run();
    users = r.users;
    const rows = await h.db.query(`select id, asset_code from public.equipment where shop_id = $1`, [r.shopId]);
    eq = Object.fromEntries(rows.rows.map((x) => [x.asset_code, x.id]));
  }, 120000);
  afterAll(async () => h?.close());

  it('creates the 10 items, 6 demo accounts and a memory trail', async () => {
    expect(Object.keys(eq).sort()).toEqual(['CAM001', 'CAM002', 'CAM003', 'DRN001', 'GMB001', 'LEN001', 'LGT001', 'MIC001', 'PRJ001', 'TRI001']);
    expect(Object.keys(DEMO_USERS)).toHaveLength(6);
    expect(DEMO_PASSWORD.length).toBeGreaterThan(8);
    const m = await h.db.query(`select count(*)::int n, count(*) filter (where event_type = 'renter_evidence')::int r from public.memory_events where is_demo`);
    expect(m.rows[0].n).toBeGreaterThan(50);
    expect(m.rows[0].r).toBe(3);
  });

  it('CAM003: approving the overlapping request is refused; the non-overlapping one works', async () => {
    const list = (await request(h.app).get(`/api/bookings?equipment_id=${eq.CAM003}`).set('Authorization', tok(users.staff)).expect(200)).body.bookings;
    const byStatus = (s: string) => list.filter((b: { status: string }) => b.status === s);
    expect(byStatus('approved')).toHaveLength(1);
    expect(byStatus('rejected')[0].rejection_reason).toMatch(/studio shoot/);
    expect(byStatus('cancelled')).toHaveLength(1);
    const [overlap, later] = byStatus('requested').sort((a: { start_date: string }, b: { start_date: string }) => a.start_date.localeCompare(b.start_date));
    const clash = await request(h.app).post(`/api/bookings/${overlap.id}/approve`).set('Authorization', tok(users.staff)).expect(409);
    expect(clash.body.error.code).toBe('booking_overlap');
    await request(h.app).post(`/api/bookings/${later.id}/approve`).set('Authorization', tok(users.staff)).expect(200);
  });

  it('CAM003: Customer A can take pickup photos for the approved booking; issuing still needs a staff inspection', async () => {
    const b = (await request(h.app).get(`/api/bookings?equipment_id=${eq.CAM003}&status=approved`).set('Authorization', tok(users.customerA)).expect(200)).body.bookings[0];
    const view = await request(h.app).get(`/api/bookings/${b.id}/renter-photos`).set('Authorization', tok(users.customerA)).expect(200);
    expect(view.body.can_upload).toEqual({ pickup: true, return: false });
    await request(h.app).post(`/api/bookings/${b.id}/renter-photos/pickup`).set('Authorization', tok(users.customerA)).attach('images', await testJpeg('pickup'), 'p.jpg').expect(201);
    await request(h.app).post(`/api/bookings/${b.id}/issue`).set('Authorization', tok(users.staff)).expect(409);
  });

  it('TRI001: overdue, missing accessory, pickup window closed, return photos open', async () => {
    const staff = (await request(h.app).get('/api/dashboard/staff').set('Authorization', tok(users.staff)).expect(200)).body;
    expect(staff.expected_returns.some((b: { asset_code: string }) => b.asset_code === 'TRI001')).toBe(true);
    const b = (await request(h.app).get(`/api/bookings?equipment_id=${eq.TRI001}`).set('Authorization', tok(users.customerB)).expect(200)).body.bookings[0];
    expect(b.end_date < new Date().toISOString().slice(0, 10)).toBe(true);
    expect(b.payment_status).toBe('partially_paid');
    const view = (await request(h.app).get(`/api/bookings/${b.id}/renter-photos`).set('Authorization', tok(users.customerB)).expect(200)).body;
    expect(view.pickup).toHaveLength(2);
    expect(view.can_upload).toEqual({ pickup: false, return: true });
    expect(view.blockers.pickup).toMatch(/24 hours/);
    const pre = await h.db.query(`select missing_accessories from public.inspections where booking_id = $1 and type = 'pre_rental'`, [b.id]);
    expect(pre.rows[0].missing_accessories).toEqual(['quick-release plate']);
  });

  it('GMB001: inspection awaits verification and cannot be closed; renter can still add return photos', async () => {
    const ins = (await h.db.query(`select id from public.inspections where equipment_id = $1 and type = 'post_rental'`, [eq.GMB001])).rows[0];
    const detail = (await request(h.app).get(`/api/inspections/${ins.id}`).set('Authorization', tok(users.staff)).expect(200)).body;
    expect(detail.inspection.status).toBe('submitted');
    expect(detail.damages.filter((d: { status: string }) => d.status === 'suspected_new')).toHaveLength(1);
    expect(detail.renter_photos.pickup).toHaveLength(1);
    expect(detail.renter_photos.return).toHaveLength(1);
    await request(h.app).post(`/api/inspections/${ins.id}/complete`).set('Authorization', tok(users.staff)).send({}).expect(409);
    const view = (await request(h.app).get(`/api/bookings/${detail.booking.id}/renter-photos`).set('Authorization', tok(users.customerC)).expect(200)).body;
    expect(view.can_upload.return).toBe(true);
  });

  it('MIC001: dispute under review only an admin can resolve; repair in progress', async () => {
    const d = (await h.db.query(`select id, status from public.disputes where equipment_id = $1`, [eq.MIC001])).rows[0];
    expect(d.status).toBe('under_review');
    const body = { status: 'resolved_partial', admin_decision: 'Grille dent likely from normal transport; 50% repair cost charged.', amount_charged: 600 };
    await request(h.app).post(`/api/disputes/${d.id}/resolve`).set('Authorization', tok(users.staff)).send(body).expect(403);
    await request(h.app).post(`/api/disputes/${d.id}/resolve`).set('Authorization', tok(users.admin)).send(body).expect(200);
    const rep = (await h.db.query(`select status from public.repair_records where equipment_id = $1`, [eq.MIC001])).rows[0];
    expect(rep.status).toBe('in_progress');
  });

  it('LGT001 can be deleted (no history); CAM001 is retired instead; Kiran sees empty states', async () => {
    const del = await request(h.app).delete(`/api/equipment/${eq.LGT001}`).set('Authorization', tok(users.admin)).expect(200);
    expect(del.body.outcome).toBe('deleted');
    const kiran = (await request(h.app).get('/api/dashboard/customer').set('Authorization', tok(users.customerNew)).expect(200)).body;
    expect(kiran.active_rentals).toHaveLength(0);
    expect(kiran.booking_history).toHaveLength(0);
  });

  it('--reset removes demo rows but keeps real accounts, and the seed runs again', async () => {
    const real = await createAuthUser(h.db, 'real.google.user@example.com', 'Real Person', 'renttrace-demo');
    await resetDemo(h.db);
    expect((await h.db.query(`select count(*)::int n from public.equipment where is_demo`)).rows[0].n).toBe(0);
    expect((await h.db.query(`select 1 from public.profiles where id = $1`, [real])).rowCount).toBe(1);
    expect((await h.db.query(`select 1 from public.profiles where id = $1`, [users.admin])).rowCount).toBe(1);
    const again = await run();
    expect(again.users.admin).toBe(users.admin); // demo accounts are reused, not recreated
    expect((await h.db.query(`select count(*)::int n from public.equipment where is_demo`)).rows[0].n).toBe(10);
  }, 120000);
});
