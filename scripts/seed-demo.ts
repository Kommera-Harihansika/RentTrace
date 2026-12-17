/**
 * Seeds clearly-labelled synthetic demo data into your Supabase project and retains the
 * histories in Hindsight.  Usage:  npm run seed:demo  [-- --reset]
 * Requires: DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, (HINDSIGHT_API_URL for memory).
 */
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import { buildDeps } from '../server/bootstrap.js';
import { DEMO_PASSWORD, DEMO_USERS, resetDemo, seedDemo } from './lib/seed-core.js';

const deps = buildDeps();
const admin = createClient(deps.config.SUPABASE_URL!, deps.config.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

async function findUserId(email: string) {
  for (let page = 1; page < 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const hit = data.users.find((u) => u.email === email);
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function main() {
  if (process.argv.includes('--reset')) {
    const ids = await resetDemo(deps.db);
    for (const id of ids) await admin.auth.admin.deleteUser(id).catch(() => undefined);
    console.log(`Reset: removed demo shop and ${ids.length} demo users.`);
  }
  // Ensure the demo shop exists before users are created, so the signup trigger can attach them.
  const result = await seedDemo({
    db: deps.db,
    storage: deps.storage,
    memory: deps.memory,
    createUser: async (email, password, fullName) => {
      const existing = await findUserId(email);
      if (existing) return existing;
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: fullName, shop_slug: 'renttrace-demo' } });
      if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
      return data.user.id;
    },
  });
  console.log('\nDemo ready. Sign in with any of these (password: ' + DEMO_PASSWORD + '):');
  for (const u of Object.values(DEMO_USERS)) console.log(`  ${u.role.padEnd(8)} ${u.email}`);
  console.log(`\nCAM001 is currently rented to Customer B (booking ${result.cam1BookingB}). Continue the live demo from "Mark returned".`);
  await deps.db.end();
}

main().catch(async (e) => {
  console.error(e);
  await deps.db.end();
  process.exit(1);
});
