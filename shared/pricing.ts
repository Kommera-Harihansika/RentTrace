/** Shared, deterministic rental pricing used by both the API (authoritative) and the UI (preview). */
export function rentalDays(startDate: string, endDate: string): number {
  const s = Date.parse(`${startDate}T00:00:00Z`);
  const e = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) throw new Error('Invalid rental period');
  return Math.round((e - s) / 86_400_000) + 1; // inclusive of both days
}

export function calculateCharges(dailyRate: number, deposit: number, startDate: string, endDate: string) {
  const days = rentalDays(startDate, endDate);
  const rental = Math.round(dailyRate * days * 100) / 100;
  return { days, rental, deposit, total: Math.round((rental + deposit) * 100) / 100 };
}

export function paymentStatusFor(total: number, paid: number, refunded = false): 'unpaid' | 'partially_paid' | 'paid' | 'refunded' {
  if (refunded) return 'refunded';
  if (paid <= 0) return 'unpaid';
  if (paid + 0.005 < total) return 'partially_paid';
  return 'paid';
}

export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string) {
  return aStart <= bEnd && bStart <= aEnd;
}
