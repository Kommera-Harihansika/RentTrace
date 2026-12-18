/**
 * What happens when Hindsight, Groq or the database is unavailable.
 * Requirement: rental transactions are never lost because an AI service fails.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHarness, dayOffset, hindsightReachable, testJpeg, HINDSIGHT_TEST_URL, type Harness } from '../support/harness.js';
import { FailingAi, FlakyMemoryStore } from '../support/doubles.js';
import { HindsightMemoryStore } from '../../server/memory/store.js';
import { createApp } from '../../server/app.js';
import { createPool } from '../../server/lib/db.js';
import { loadConfig } from '../../server/config.js';
import { MemoryService } from '../../server/memory/service.js';
import { TokenAuth, MemoryStorage } from '../support/doubles.js';

const live = await hindsightReachable();

describe.skipIf(!live)('Hindsight outage and recovery', () => {
  let h: Harness;
  const flaky = new FlakyMemoryStore(new HindsightMemoryStore(HINDSIGHT_TEST_URL));
  beforeAll(async () => {
    h = await createHarness({ store: flaky, ai: new FailingAi() });
  });
  afterAll(async () => h?.close());

  it('keeps every transaction while Hindsight is down, then delivers the queued memories', async () => {
    flaky.down = true;
    const S = h.token(h.users.staff);
    const eq = (await request(h.app).post('/api/equipment').set('Authorization', S).send({ asset_code: 'LEN001', name: 'Sigma 24-70 Lens', daily_rate: 800 }).expect(201)).body;
    expect(eq.memory.failed).toBe(1);
    const ins = (await request(h.app).post('/api/inspections').set('Authorization', S).send({ equipment_id: eq.equipment.id, type: 'intake' }).expect(201)).body;
    expect(ins.memory.status).toBe('unavailable'); // recall degraded, reported honestly
    await request(h.app).post(`/api/inspections/${ins.inspection.id}/images`).set('Authorization', S).attach('images', await testJpeg('lens front'), 'l.jpg').expect(201);
    await request(h.app).post(`/api/inspections/${ins.inspection.id}/submit`).set('Authorization', S).send({ condition: 'good', damages: [{ location: 'front element', description: 'tiny dust speck', severity: 'minor' }] }).expect(200);
    const b = (await request(h.app).post('/api/bookings').set('Authorization', h.token(h.users.alice)).send({ equipment_id: eq.equipment.id, start_date: dayOffset(0), end_date: dayOffset(1) }).expect(201)).body.booking;
    await request(h.app).post(`/api/bookings/${b.id}/approve`).set('Authorization', S).expect(200);

    const failed = await h.db.query(`select count(*)::int n from public.memory_events where equipment_id = $1 and status = 'failed'`, [eq.equipment.id]);
    expect(failed.rows[0].n).toBe(2);
    expect((await h.db.query(`select status from public.bookings where id = $1`, [b.id])).rows[0].status).toBe('approved');

    // Ask still answers with database facts and says AI is unavailable (Groq failing too).
    const ask = await request(h.app).post(`/api/equipment/${eq.equipment.id}/memory/ask`).set('Authorization', S).send({ question: 'What damage is recorded?' }).expect(200);
    expect(ask.body.mode).toBe('unavailable');
    expect(ask.body.sources.some((s: { kind: string }) => s.kind === 'database')).toBe(true);

    // Recovery: Hindsight comes back, cron sync retains everything exactly once.
    flaky.down = false;
    const sync = await request(h.app).post('/api/memory/sync').set('Authorization', 'Bearer test-cron-secret').expect(200);
    expect(sync.body).toMatchObject({ attempted: 2, retained: 2, failed: 0 });
    const statuses = await h.db.query(`select status from public.memory_events where equipment_id = $1`, [eq.equipment.id]);
    expect(statuses.rows.every((r) => r.status === 'retained')).toBe(true);
    const again = await request(h.app).post('/api/memory/sync').set('Authorization', 'Bearer test-cron-secret').expect(200);
    expect(again.body.attempted).toBe(0);
  });

  it('Groq failure during image analysis preserves the inspection and reports the failure', async () => {
    const S = h.token(h.users.staff);
    const eqId = (await h.db.query(`select id from public.equipment where asset_code = 'LEN001'`)).rows[0].id;
    const ins = (await request(h.app).post('/api/inspections').set('Authorization', S).send({ equipment_id: eqId, type: 'routine' }).expect(201)).body.inspection;
    await request(h.app).post(`/api/inspections/${ins.id}/images`).set('Authorization', S).attach('images', await testJpeg('lens'), 'l.jpg').expect(201);
    const res = await request(h.app).post(`/api/inspections/${ins.id}/analyze`).set('Authorization', S).expect(200);
    expect(res.body.status).toBe('failed');
    expect(res.body.message).toMatch(/safe/);
    const row = (await h.db.query('select ai_status, ai_error from public.inspections where id = $1', [ins.id])).rows[0];
    expect(row.ai_status).toBe('failed');
    expect((await h.db.query('select count(*)::int n from public.equipment_images where inspection_id = $1', [ins.id])).rows[0].n).toBe(1);
  });
});

describe('database (Supabase Postgres) unavailable', () => {
  it('reports degraded health and returns a clean error instead of crashing', async () => {
    const db = createPool('postgresql://postgres@localhost:1/none', { max: 1 });
    const app = createApp({
      config: loadConfig({ NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db,
      auth: new TokenAuth(),
      authAdmin: null,
      storage: new MemoryStorage(),
      memory: new MemoryService(db, null, { bankPrefix: 'x', flushTimeoutMs: 100 }),
      ai: null,
    });
    const health = await request(app).get('/api/health').expect(503);
    expect(health.body.status).toBe('degraded');
    const r = await request(app).get('/api/me').set('Authorization', 'Bearer test-token:00000000-0000-0000-0000-000000000001').expect(503);
    expect(r.body.error.code).toBe('database_unavailable');
    expect(r.body.error.message).toMatch(/cannot reach its database/);
    expect(JSON.stringify(r.body)).not.toMatch(/ECONNREFUSED|localhost/); // no internals leaked
    await db.end();
  });
});
