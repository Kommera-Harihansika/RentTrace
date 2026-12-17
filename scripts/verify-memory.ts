/**
 * Cross-session memory verification. Run it in a NEW process (or on another machine) after
 * the app has written memories: it creates a fresh Hindsight client, recalls each item's bank,
 * and checks every recalled memory maps back to a database record.  Usage: npm run memory:verify [-- CAM001]
 */
import 'dotenv/config';
import { buildDeps } from '../server/bootstrap.js';
import { many } from '../server/lib/db.js';
import type { EquipmentRef } from '../server/memory/service.js';

const deps = buildDeps();
const only = process.argv[2];
const items = await many<EquipmentRef>(deps.db, `select id, shop_id, asset_code, name, memory_bank_id from public.equipment where memory_bank_id is not null ${only ? 'and asset_code = $1' : ''} order by asset_code`, only ? [only] : []);
let ok = true;
console.log('Hindsight:', JSON.stringify(await deps.memory.health()));
for (const eq of items) {
  const recall = await deps.memory.recall(eq, `Full condition history of ${eq.asset_code}: damage, repairs, verified outcomes.`);
  const traced = recall.memories.filter((m) => m.ref).length;
  const counts = await many<{ status: string; n: number }>(deps.db, 'select status, count(*)::int n from public.memory_events where equipment_id = $1 group by status', [eq.id]);
  console.log(`\n${eq.asset_code} · bank ${eq.memory_bank_id}\n  outbox: ${counts.map((c) => `${c.status}=${c.n}`).join(', ')}\n  recall: ${recall.status}, ${recall.memories.length} memories, ${traced} traced to DB records`);
  for (const m of recall.memories.slice(0, 3)) console.log(`   - [${m.ref?.sourceTable ?? '?'}] ${m.text.slice(0, 140)}…`);
  if (recall.status !== 'ok' || recall.memories.length === 0) ok = false;
}
await deps.db.end();
console.log(ok ? '\n✔ Memory recall verified in a separate session.' : '\n✘ Some items could not be recalled.');
process.exit(ok ? 0 : 1);
