import { describe, expect, it } from 'vitest';
import { extractJson } from '../../server/ai/groq.js';
import { alertsSchema, comparisonSchema } from '../../server/ai/provider.js';
import * as compose from '../../server/memory/composer.js';
import { sniffImage } from '../../server/lib/storage.js';

describe('AI response handling', () => {
  it('extracts JSON from replies with reasoning blocks or fences', () => {
    expect(extractJson('<think>hmm</think>\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => extractJson('no json here')).toThrow();
  });
  it('validates and clamps comparison output', () => {
    const parsed = comparisonSchema.parse({
      summary: 'x',
      image_quality: 'weird',
      findings: [{ location: 'screen', description: 'crack', classification: 'possible_new', confidence: '0.7', severity: 'unknown' }],
    });
    expect(parsed.image_quality).toBe('limited');
    expect(parsed.findings[0].confidence).toBe(0.7);
    expect(parsed.findings[0].severity).toBe('minor');
    expect(parsed.findings[0].matched_known_damage).toBeNull();
  });
  it('rejects a finding classification outside the allowed set (no silent "confirmed")', () => {
    expect(() => comparisonSchema.parse({ summary: 'x', findings: [{ location: 'a', description: 'b', classification: 'confirmed_new', confidence: 1 }] })).toThrow();
  });
  it('rejects confidence outside 0..1', () => {
    expect(() => comparisonSchema.parse({ summary: 'x', findings: [{ location: 'a', description: 'b', classification: 'uncertain', confidence: 4 }] })).toThrow();
  });
  it('defaults alert lists', () => {
    expect(alertsSchema.parse({ risk_level: 'low' }).alerts).toEqual([]);
  });
});

describe('memory composition', () => {
  const eq = { asset_code: 'CAM001', name: 'Canon EOS R6' };
  it('labels unverified AI suggestions and verified outcomes explicitly', () => {
    const suggestion = compose.describeDamage({ id: '11111111-1111-1111-1111-111111111111', location: 'screen', description: 'crack', severity: 'moderate', status: 'suspected_new', source: 'ai_suggestion', ai_confidence: 0.72 });
    expect(suggestion).toMatch(/UNVERIFIED/);
    expect(suggestion).toMatch(/72%/);
    const verified = compose.damageDecision(eq, { id: '11111111-1111-1111-1111-111111111111', location: 'screen', description: 'crack', severity: 'moderate', status: 'suspected_new', inspection_id: '22222222-2222-2222-2222-222222222222', booking_id: null, verification_notes: null, estimated_cost: null }, 'verified_new', '2026-12-01');
    expect(verified).toMatch(/Human-verified outcome/);
    expect(verified).toMatch(/CONFIRMED as NEW/);
  });
  it('never puts customer names into memory, only a reference', () => {
    const text = compose.rentalIssued(eq, { id: '33333333-3333-3333-3333-333333333333', customer_id: '44444444-4444-4444-4444-444444444444', start_date: '2026-12-01', end_date: '2026-12-03' }, '2026-12-01', null);
    expect(text).toMatch(/customer ref C-44444444/);
  });
  it('flags repeat repairs', () => {
    const t = compose.repairCompleted(eq, { id: '55555555-5555-5555-5555-555555555555', fault: 'shutter sticks', work_performed: 'replaced', vendor: null, cost: 100, outcome: 'fixed', condition_after: 'good', started_at: '2026-12-01', completed_at: '2026-12-02', damage_record_id: null }, 2);
    expect(t).toMatch(/2 earlier repair/);
  });
});

describe('upload validation', () => {
  it('sniffs real image bytes and rejects disguised files', () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))?.mime).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('<?php echo 1; ?>'))).toBeNull();
    expect(sniffImage(Buffer.from('%PDF-1.7 fake'))).toBeNull();
  });
});
