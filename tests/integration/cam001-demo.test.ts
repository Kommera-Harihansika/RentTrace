/**
 * Full CAM001 demonstration, end to end through the HTTP API:
 *   register → baseline scratch → rent to A → return (no new damage) → rent to B → return with crack
 *   → recall → old vs new → human verification → memory update → next rental benefits.
 *
 * Memory is the REAL Hindsight client talking to a real Hindsight server (HINDSIGHT_TEST_URL).
 * The local test server runs without an LLM, so reflect() is expected to report "unavailable";
 * the test asserts the app degrades gracefully in that case and uses it when it works.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHarness, dayOffset, hindsightReachable, testJpeg, type Harness, HINDSIGHT_TEST_URL } from '../support/harness.js';
import { ScriptedAi } from '../support/doubles.js';
import { MemoryService } from '../../server/memory/service.js';
import { HindsightMemoryStore } from '../../server/memory/store.js';

const live = await hindsightReachable();

describe.skipIf(!live)('CAM001 demo scenario with real Hindsight memory', () => {
  let h: Harness;
  const ai = new ScriptedAi();
  let cam: { id: string; memory_bank_id: string | null };
  let scratchId: string;
  let crackFindingId: string;
  const S = () => h.token(h.users.staff);

  beforeAll(async () => {
    h = await createHarness({ useRealHindsight: true, ai });
  });
  afterAll(async () => h?.close());

  const startInspection = async (body: object) => (await request(h.app).post('/api/inspections').set('Authorization', S()).send(body).expect((r) => expect([200, 201]).toContain(r.status))).body;
  const upload = async (inspectionId: string, caption: string) =>
    request(h.app).post(`/api/inspections/${inspectionId}/images`).set('Authorization', S()).field('caption', caption).attach('images', await testJpeg(caption), 'photo.jpg').expect(201);

  it('1. registers CAM001 and retains the registration memory', async () => {
    const res = await request(h.app)
      .post('/api/equipment')
      .set('Authorization', S())
      .send({ asset_code: 'CAM001', name: 'Canon EOS R6 Camera', category: 'camera', brand: 'Canon', model: 'EOS R6', daily_rate: 1500, deposit: 10000, accessories: ['battery', 'charger', 'strap', 'lens cap'] })
      .expect(201);
    expect(res.body.memory.retained).toBe(1);
    cam = res.body.equipment;
    const row = await h.db.query('select memory_bank_id from public.equipment where id = $1', [cam.id]);
    expect(row.rows[0].memory_bank_id).toBe(`${h.bankPrefix}-eq-${cam.id}`);
    cam.memory_bank_id = row.rows[0].memory_bank_id;
  });

  it('2. records the existing scratch in an intake inspection', async () => {
    const { inspection } = await startInspection({ equipment_id: cam.id, type: 'intake' });
    await upload(inspection.id, 'left side body with small scratch');
    const res = await request(h.app)
      .post(`/api/inspections/${inspection.id}/submit`)
      .set('Authorization', S())
      .send({ condition: 'good', notes: 'Light scratch on the left side of the body.', accessories_present: ['battery', 'charger', 'strap', 'lens cap'], damages: [{ location: 'left side of body', description: 'small scratch, about 1 cm', severity: 'minor' }] })
      .expect(200);
    expect(res.body.damages[0].status).toBe('pre_existing');
    scratchId = res.body.damages[0].id;
    expect(res.body.memory.retained).toBe(1);
  });

  async function rentAndReturn(customer: string, crack: boolean) {
    const b = (await request(h.app).post('/api/bookings').set('Authorization', h.token(customer)).send({ equipment_id: cam.id, start_date: dayOffset(0), end_date: dayOffset(2) }).expect(201)).body.booking;
    await request(h.app).post(`/api/bookings/${b.id}/approve`).set('Authorization', S()).expect(200);
    // Issuing without a pre-rental inspection is refused.
    await request(h.app).post(`/api/bookings/${b.id}/issue`).set('Authorization', S()).expect(409);
    const pre = (await startInspection({ equipment_id: cam.id, booking_id: b.id, type: 'pre_rental' })).inspection;
    await upload(pre.id, 'pre-rental left side scratch');
    await request(h.app).post(`/api/inspections/${pre.id}/submit`).set('Authorization', S()).send({ condition: 'good', accessories_present: ['battery', 'charger', 'strap', 'lens cap'], damages: [{ location: 'left side of body', description: 'small scratch', matches_damage_id: scratchId }] }).expect(200);
    const issued = await request(h.app).post(`/api/bookings/${b.id}/issue`).set('Authorization', S()).expect(200);
    expect(issued.body.memory.retained).toBe(1);
    await request(h.app).post(`/api/bookings/${b.id}/return`).set('Authorization', S()).expect(200);
    const started = await startInspection({ equipment_id: cam.id, booking_id: b.id, type: 'post_rental' });
    await upload(started.inspection.id, crack ? 'return photo: screen crack lower-left' : 'return photo: left side scratch unchanged');
    return { booking: b, inspection: started.inspection, recall: started.memory };
  }

  it('3-5. rents to Customer A, returns with no new damage, and remembers the condition', async () => {
    const { inspection, recall } = await rentAndReturn(h.users.alice, false);
    // RECALL before the return inspection already surfaces the scratch from Hindsight.
    expect(recall.status).toBe('ok');
    expect(recall.memories.map((m: { text: string }) => m.text).join(' ')).toMatch(/scratch/i);
    await request(h.app).post(`/api/inspections/${inspection.id}/submit`).set('Authorization', S()).send({ condition: 'good', accessories_present: ['battery', 'charger', 'strap', 'lens cap'], damages: [{ location: 'left side of body', description: 'small scratch', matches_damage_id: scratchId }] }).expect(200);
    const analysis = await request(h.app).post(`/api/inspections/${inspection.id}/analyze`).set('Authorization', S()).expect(200);
    expect(analysis.body.status).toBe('completed');
    expect(analysis.body.suggestions).toHaveLength(0);
    await request(h.app).post(`/api/inspections/${inspection.id}/complete`).set('Authorization', S()).send({ next_status: 'available' }).expect(200);
  });

  it('6-9. rents to Customer B; on return recalls memory and separates old scratch from possible new crack', async () => {
    const { inspection, recall } = await rentAndReturn(h.users.bob, true);
    expect(recall.memories.length).toBeGreaterThan(0);
    // Every recalled memory traces back to a database record.
    const traced = recall.memories.filter((m: { ref: unknown }) => m.ref);
    expect(traced.length).toBeGreaterThan(0);
    for (const m of traced) expect(['equipment', 'inspections', 'bookings', 'damage_records']).toContain(m.ref.sourceTable);

    await request(h.app).post(`/api/inspections/${inspection.id}/submit`).set('Authorization', S()).send({ condition: 'fair', accessories_present: ['battery', 'charger', 'strap', 'lens cap'], damages: [{ location: 'left side of body', description: 'small scratch', matches_damage_id: scratchId }] }).expect(200);
    const analysis = await request(h.app).post(`/api/inspections/${inspection.id}/analyze`).set('Authorization', S()).expect(200);
    expect(analysis.body.status).toBe('completed');
    const r = analysis.body.result;
    const old = r.findings.find((f: { classification: string }) => f.classification === 'previously_recorded');
    expect(r.damage_keys[old.matched_known_damage]).toBe(scratchId); // the scratch is recognised as OLD
    expect(analysis.body.suggestions).toHaveLength(1); // only the crack is flagged
    expect(analysis.body.suggestions[0].status).toBe('suspected_new'); // never auto-confirmed
    expect(analysis.body.suggestions[0].source).toBe('ai_suggestion');
    crackFindingId = analysis.body.suggestions[0].id;
    // The AI received the Hindsight memories as context.
    expect(ai.calls.at(-1)!.memories.length).toBeGreaterThan(0);

    // Cannot close the inspection while a possible new damage is unverified.
    await request(h.app).post(`/api/inspections/${inspection.id}/complete`).set('Authorization', S()).send({}).expect(409);

    // Display data: historical + current photos side by side.
    const detail = await request(h.app).get(`/api/inspections/${inspection.id}`).set('Authorization', S()).expect(200);
    expect(detail.body.previous.images.length).toBeGreaterThan(0);
    expect(detail.body.images.length).toBeGreaterThan(0);
  });

  it('10-11. staff verifies the crack and the verified outcome is stored in memory', async () => {
    const res = await request(h.app)
      .post(`/api/damage/${crackFindingId}/verify`)
      .set('Authorization', S())
      .send({ decision: 'verified_new', notes: 'Confirmed in hand: hairline crack on screen, not in pre-rental photos.', estimated_cost: 4500 })
      .expect(200);
    expect(res.body.memory.retained).toBe(1);
    const ev = await h.db.query(`select status, content, hindsight_bank_id from public.memory_events where source_id = $1`, [crackFindingId]);
    expect(ev.rows[0].status).toBe('retained');
    expect(ev.rows[0].content).toMatch(/CONFIRMED as NEW damage/);
    // Verifying twice is refused (one human decision per finding).
    await request(h.app).post(`/api/damage/${crackFindingId}/verify`).set('Authorization', S()).send({ decision: 'rejected', notes: 'second try' }).expect(409);
    const inspId = (await h.db.query('select inspection_id from public.damage_records where id = $1', [crackFindingId])).rows[0].inspection_id;
    await request(h.app).post(`/api/inspections/${inspId}/complete`).set('Authorization', S()).send({ next_status: 'under_repair' }).expect(200);
  });

  it('12. a separate application session recalls the updated history and the next rental benefits', async () => {
    // Brand-new client + service objects: nothing is shared in-process with the session that wrote the memories.
    const freshStore = new HindsightMemoryStore(HINDSIGHT_TEST_URL);
    const freshService = new MemoryService(h.db, freshStore, { bankPrefix: h.bankPrefix, flushTimeoutMs: 5000 });
    const eq = (await h.db.query('select id, shop_id, asset_code, name, memory_bank_id from public.equipment where id = $1', [cam.id])).rows[0];
    const recall = await freshService.recall(eq, 'Has CAM001 had a screen crack verified by staff?');
    expect(recall.status).toBe('ok');
    const texts = recall.memories.map((m) => m.text).join('\n');
    expect(texts).toMatch(/crack/i);
    expect(recall.memories.some((m) => m.ref?.sourceTable === 'damage_records' && m.ref.sourceId === crackFindingId)).toBe(true);

    // Ask Equipment Memory answers from retrieved history with traceable references.
    const ask = await request(h.app).post(`/api/equipment/${cam.id}/memory/ask`).set('Authorization', S()).send({ question: 'What damage existed before the previous rental?' }).expect(200);
    expect(ask.body.mode).toBe('groq_grounded');
    expect(ask.body.citations.length).toBeGreaterThan(0);
    const cited = ask.body.sources.filter((s: { key: string }) => ask.body.citations.includes(s.key));
    expect(cited.some((s: { ref: unknown }) => s.ref)).toBe(true);

    // Timeline exposes every memory with its retention status.
    const tl = await request(h.app).get(`/api/equipment/${cam.id}/memory/timeline`).set('Authorization', S()).expect(200);
    expect(tl.body.events.length).toBeGreaterThanOrEqual(9);
    expect(tl.body.events.every((e: { status: string }) => e.status === 'retained')).toBe(true);
    expect(tl.body.bank.memories).toBeGreaterThan(0);

    // Next booking: the pre-rental brief applies the remembered, verified crack.
    await h.db.query(`update public.equipment set status = 'available' where id = $1`, [cam.id]);
    const next = (await request(h.app).post('/api/bookings').set('Authorization', h.token(h.users.alice)).send({ equipment_id: cam.id, start_date: dayOffset(5), end_date: dayOffset(6) }).expect(201)).body.booking;
    const brief = await request(h.app).get(`/api/bookings/${next.id}/pre-rental-brief`).set('Authorization', S()).expect(200);
    expect(brief.body.memory.status).toBe('ok');
    expect(brief.body.memory.memories.map((m: { text: string }) => m.text).join(' ')).toMatch(/crack/i);
    expect(brief.body.briefing.alerts.length).toBeGreaterThan(0);
    // Reflection: works when the Hindsight server has an LLM; the local test server has none, which must be reported honestly.
    expect(['ok', 'unavailable']).toContain(brief.body.reflection.status);
    if (brief.body.reflection.status === 'unavailable') expect(brief.body.reflection.error).toMatch(/LLM|400/);
  });

  it('retried / duplicated memory events never create duplicate memories', async () => {
    const before = await h.memory.bankSize(cam as never);
    const ev = (await h.db.query(`select id from public.memory_events where equipment_id = $1 and event_type = 'damage_verified'`, [cam.id])).rows[0];
    await h.db.query(`update public.memory_events set status = 'failed' where id = $1`, [ev.id]); // simulate a lost acknowledgement
    expect(await h.memory.processOne(ev.id)).toBe(true);
    expect(await h.memory.processOne(ev.id)).toBe(true); // no-op, already retained
    const after = await h.memory.bankSize(cam as never);
    expect(after).toBe(before);
  });
});
