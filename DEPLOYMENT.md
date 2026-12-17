# Deploying RentTrace

RentTrace deploys as one Vercel project: the React app is served as static files and every
`/api/*` request goes to a single Express function (`api/index.ts`). Data lives in Supabase,
memory in Hindsight, and reasoning in Groq.

You need four accounts: **Supabase**, **Hindsight (Vectorize)**, **Groq** and **Vercel**.
Nothing below can be done for you without your credentials.

---

## 1. Supabase

1. Create a project at <https://supabase.com/dashboard>.
2. **Run the migrations** (either option):
   - SQL editor: paste and run `supabase/migrations/20261217000001_core_schema.sql`, then `…000002_auth_rls_storage_realtime.sql`.
   - Or locally: `DATABASE_URL=<session pooler URL> npm run db:migrate`.
   The migrations are idempotent, so they can be re-run safely. They create the 14 tables, RLS policies, the private
   `equipment-evidence` storage bucket and the `supabase_realtime` publication entries.
3. **Create at least one shop.** `npm run seed:demo` does this for you. Otherwise, in the SQL editor run:
   `insert into public.shops (name, slug) values ('My Rental Shop', 'my-shop');`
   New sign-ups are attached to the first shop.
4. **Auth settings** → URL configuration: set *Site URL* to your Vercel URL and add
   `https://<your-app>/reset-password` and `https://<your-app>/login` to the redirect URLs (password recovery).
5. **Google sign-in (optional):**
   - In Google Cloud Console → APIs & Services → Credentials, create an **OAuth client ID** (type *Web application*).
     Add this Authorized redirect URI: `https://<your-project-ref>.supabase.co/auth/v1/callback`.
   - In Supabase → Authentication → Sign In / Providers → **Google**: enable it, then paste the Client ID and Client Secret.
   - Make sure your app URL (and `http://localhost:5173` for local dev) is listed under Authentication → URL Configuration → Redirect URLs.
   Google users become **customers**, like email sign-ups; the database trigger never grants staff or admin.
6. **First admin:** register through the app, then in the SQL editor run
   `update public.profiles set role = 'admin' where email = 'you@example.com';`
   After that, admins create staff from *Team & customers*.
7. Collect:
   - Project URL and **anon** key → `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`
   - **service_role** key → `SUPABASE_SERVICE_ROLE_KEY` (server only; never put it in a `VITE_` variable)
   - Database → Connect → **Transaction pooler** URI (port 6543) → `DATABASE_URL`

## 2. Hindsight

Use Hindsight Cloud, or self-host the open-source server (Docker image `ghcr.io/vectorize-io/hindsight`).
Configure the server with a real LLM provider. Without one, `retain` and `recall` still work, but `reflect`
returns HTTP 400. RentTrace reports that honestly in the UI and falls back to the database.

Set `HINDSIGHT_API_URL` (e.g. `https://api.hindsight.vectorize.io` or your server) and `HINDSIGHT_API_KEY` if your deployment needs one.
RentTrace creates one bank per physical item, named `${HINDSIGHT_BANK_PREFIX}-eq-<equipment uuid>`, on first use.

## 3. Groq

Create an API key at <https://console.groq.com/keys> → `GROQ_API_KEY`.
Defaults: `GROQ_TEXT_MODEL=openai/gpt-oss-120b`, `GROQ_VISION_MODEL=qwen/qwen3.8-27b`.
If either model is retired, change only the environment variable.

## 4. Vercel

1. Push this repository to GitHub, then **Import** it at <https://vercel.com/new>. The framework is detected as Vite, and `vercel.json` sets the rest.
2. Add **all** variables from `.env.example` under Settings → Environment Variables. Also set:
   - `APP_URL` = your production URL (used for CORS)
   - `CRON_SECRET` = a long random string. Vercel sends it to `/api/memory/sync`.
   - `NODE_ENV` = `production`
3. Deploy. Then check `https://<your-app>/api/health`: it should report `database: true`, `hindsight.ok: true` and `ai.configured: true`.

**Cron:** the Hobby plan allows only daily cron jobs, so `vercel.json` retries undelivered memories once a day.
Every API request also delivers its own memories inline, so the cron is only a safety net. On Pro you can change
the schedule to e.g. `*/10 * * * *`.

## 5. Demo data (optional)

With the same env vars in a local `.env`:

```bash
npm run seed:demo            # creates the demo shop, 5 demo users, 5 items, histories → retained in Hindsight
npm run memory:verify        # separate process: recalls every item's bank and traces memories to DB rows
APP_URL=https://<your-app> npm run demo:cam001   # scripted CAM001 walkthrough against the live API
npm run seed:demo -- --reset # wipe and recreate the demo shop
```

All demo rows are flagged `is_demo` and show a purple "Demo data" tag in the UI. Demo images carry a "DEMONSTRATION IMAGE · synthetic" banner.

## 6. Error monitoring

The server logs structured JSON to Vercel's logs. Set `ERROR_WEBHOOK_URL` to forward every server error
(for example to a Slack or Discord incoming webhook). The browser logs uncaught errors to the console, and
an error boundary keeps a crashed page from taking down the app.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `403 No RentTrace profile exists` | No shop existed when the user signed up. Create a shop, then insert the profile, or delete the user and sign up again. |
| Realtime dot shows "Reconnecting" | Check the migration added the tables to `supabase_realtime` (Database → Replication). |
| Memories stuck "Queued" | Check `/api/health`. Then use *Memory engine → Retry pending now* or run `npm run memory:sync`. |
| Google sign-in returns to the sign-in page | Run `npm run check:config`. Usually `DATABASE_URL` is from a different Supabase project than `SUPABASE_URL`, or no shop exists yet. The sign-in page now shows the exact reason. |
| "Failed to fetch" on sign-in | `VITE_SUPABASE_URL` is wrong, or `.env` was edited without restarting `npm run dev` (Vite reads `.env` only at start-up). |
| Reset link: "This site can't be reached" | Add `http://localhost:5173/**` (and your Vercel URL + `/**`) to Supabase → Authentication → URL Configuration → Redirect URLs, keep `npm run dev` running, and open the newest email on the same computer. |
| Reflection "unavailable" | Your Hindsight server has no LLM provider configured. |
