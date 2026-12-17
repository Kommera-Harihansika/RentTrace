import { describe, expect, it } from 'vitest';
import { calculateCharges, paymentStatusFor, rangesOverlap, rentalDays } from '../../shared/pricing.js';

describe('pricing', () => {
  it('counts rental days inclusively', () => {
    expect(rentalDays('2026-12-01', '2026-12-01')).toBe(1);
    expect(rentalDays('2026-12-01', '2026-12-03')).toBe(3);
    expect(rentalDays('2026-12-30', '2027-01-02')).toBe(4);
  });
  it('rejects inverted periods', () => {
    expect(() => rentalDays('2026-12-05', '2026-12-01')).toThrow();
  });
  it('calculates charges with deposit', () => {
    expect(calculateCharges(1500, 10000, '2026-12-01', '2026-12-03')).toEqual({ days: 3, rental: 4500, deposit: 10000, total: 14500 });
    expect(calculateCharges(99.99, 0, '2026-12-01', '2026-12-02').rental).toBe(199.98);
  });
  it('derives payment status', () => {
    expect(paymentStatusFor(100, 0)).toBe('unpaid');
    expect(paymentStatusFor(100, 40)).toBe('partially_paid');
    expect(paymentStatusFor(100, 100)).toBe('paid');
    expect(paymentStatusFor(100, 0, true)).toBe('refunded');
  });
  it('detects overlapping ranges (inclusive)', () => {
    expect(rangesOverlap('2026-12-01', '2026-12-03', '2026-12-03', '2026-12-05')).toBe(true);
    expect(rangesOverlap('2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05')).toBe(false);
  });
});
