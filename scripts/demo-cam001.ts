/**
 * Scripted CAM001 demonstration against a RUNNING RentTrace deployment (local or Vercel).
 * Signs in as the seeded demo staff/customer via Supabase Auth and walks steps 6–12:
 * return → recall → (AI) compare → verify → remember → next rental brief.
 *   APP_URL=https://your-app.vercel.app npm run demo:cam001
 */
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { demoImage } from './lib/demo-images.js';
import { DEMO_PASSWORD, DEMO_USERS } from './lib/seed-core.js';

const BASE = (process.env.APP_URL ?? 'http://localhost:3001').replace(/\/$/, '');
const sb = createClient(process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });

async function tokenFor(email: string) {
  const { data, error } = await sb.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw new Error(`sign-in ${email}: ${error.message}`);
  return data.session!.access_token;
}
async function call<T>(token: string, method: string, path: string, body?: unknown, form?: FormData): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(json.error)}`);
  return json as T;
}
const step = (n: number, s: string) => console.log(`\n[${n}] ${s}`);

const staff = await tokenFor(DEMO_USERS.staff.email);
const customerA = await tokenFor(DEMO_USERS.customerA.email);
const { equipment } = await call<{ equipment: { id: string; asset_code: string; status: string }[] }>(staff, 'GET', '/equipment?search=CAM001');
const cam = equipment.find((e) => e.asset_code === 'CAM001');
if (!cam) throw new Error('CAM001 not found — run npm run seed:demo first');
const { bookings } = await call<{ bookings: { id: string; status: string }[] }>(staff, 'GET', `/bookings?equipment_id=${cam.id}&status=issued`);
if (!bookings.length) throw new Error('CAM001 is not currently issued. Reset with `npm run seed:demo -- --reset`.');
const booking = bookings[0];

step(6, 'Customer B returns CAM001');
await call(staff, 'POST', `/bookings/${booking.id}/return`);
step(8, 'Start return inspection — RECALL CAM001 memory from Hindsight');
const started = await call<{ inspection: { id: string }; memory: { status: string; memories: { text: string }[] } }>(staff, 'POST', '/inspections', { equipment_id: cam.id, booking_id: booking.id, type: 'post_rental' });
console.log(`   recall ${started.memory.status}: ${started.memory.memories.length} memories`);
started.memory.memories.slice(0, 2).forEach((m) => console.log(`   • ${m.text.slice(0, 160)}…`));
const ins = started.inspection.id;
const fd = new FormData();
for (const [view, cap] of [[{ kind: 'camera-back', scratch: false, crack: true } as const, 'rear screen'], [{ kind: 'camera-side', scratch: true } as const, 'left side']] as const) {
  const buf = await sharp(await demoImage(view, `CAM001 · ${cap} at return`)).jpeg().toBuffer();
  fd.append('images', new Blob([new Uint8Array(buf)], { type: 'image/jpeg' }), `${cap}.jpg`);
  fd.append('caption', `${cap} at return — possible crack`);
}
await call(staff, 'POST', `/inspections/${ins}/images`, undefined, fd);
const detail = await call<{ known_damage: { id: string }[] }>(staff, 'GET', `/inspections/${ins}`);
await call(staff, 'POST', `/inspections/${ins}/submit`, { condition: 'fair', damages: detail.known_damage.map((k) => ({ location: 'known', description: 'still present', matches_damage_id: k.id })) });
step(9, 'AI comparison: old damage vs possible new damage');
const analysis = await call<{ status: string; message?: string; result?: { findings: { classification: string; location: string; confidence: number }[] }; suggestions?: { id: string }[] }>(staff, 'POST', `/inspections/${ins}/analyze`);
console.log(`   ${analysis.status}${analysis.message ? ` — ${analysis.message}` : ''}`);
analysis.result?.findings.forEach((f) => console.log(`   • ${f.classification.padEnd(20)} ${f.location} (${Math.round(f.confidence * 100)}%)`));
let suggestions = analysis.suggestions ?? [];
if (!suggestions.length) {
  console.log('   (no AI suggestion — recording the crack as a staff observation instead)');
  const d = await call<{ damage: { id: string; status: string; inspection_id: string }[] }>(staff, 'GET', '/damage?status=suspected_new');
  suggestions = d.damage.filter((x) => x.inspection_id === ins);
}
step(10, 'Staff verifies the finding (human decision)');
for (const s of suggestions) await call(staff, 'POST', `/damage/${s.id}/verify`, { decision: 'verified_new', notes: 'Confirmed in person: hairline crack on rear screen, absent in pre-rental photo.', estimated_cost: 4500 });
step(11, 'Close inspection — verified outcome stored in memory');
await call(staff, 'POST', `/inspections/${ins}/complete`, { next_status: 'available' });
step(12, 'Next rental: Customer A books CAM001; staff get memory-driven pre-rental alerts');
const start = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
const nb = await call<{ booking: { id: string } }>(customerA, 'POST', '/bookings', { equipment_id: cam.id, start_date: start, end_date: start });
const brief = await call<{ mode: string; briefing: { alerts: { message: string }[] } | null; reflection: { status: string; text: string | null }; memory: { memories: { text: string }[] } }>(staff, 'GET', `/bookings/${nb.booking.id}/pre-rental-brief`);
console.log(`   mode ${brief.mode}; reflection ${brief.reflection.status}`);
brief.briefing?.alerts.forEach((a) => console.log(`   ⚠ ${a.message}`));
console.log(`   recalled mentions of the crack: ${brief.memory.memories.filter((m) => /crack/i.test(m.text)).length}`);
console.log('\nDone.');
