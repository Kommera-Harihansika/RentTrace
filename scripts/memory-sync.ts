/** Retries every pending/failed memory event (same logic as the Vercel cron). Usage: npm run memory:sync */
import 'dotenv/config';
import { buildDeps } from '../server/bootstrap.js';

const deps = buildDeps();
const r = await deps.memory.syncPending(500);
console.log(`attempted ${r.attempted}, retained ${r.retained}, failed ${r.failed}`);
await deps.db.end();
