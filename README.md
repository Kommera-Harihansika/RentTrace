# RentTrace — every rental item remembers

RentTrace is an AI-powered rental equipment management system. **Each physical item (CAM001, CAM002, …) has its own
persistent Hindsight memory.** That memory holds the item's inspections, damage, rentals, repairs and verified outcomes,
and RentTrace recalls it whenever staff inspect, issue or settle a dispute.

> CAM001 already had a scratch. Customer A returns it unchanged. Customer B returns it with a crack.
> RentTrace recalls the scratch and does not charge for it again. It flags the crack only as *possible* new damage
> and asks a person to verify it. It then remembers the verified outcome, so the next rental starts with a better briefing.

## Architecture

```
React + TS + Tailwind (Vite) ── Supabase Auth (sessions) / Realtime (live dashboards, RLS-filtered)
        │  REST + Bearer JWT
        ▼
Express API (Node, TS) — one Vercel function
  ├─ PostgreSQL (Supabase)  ← source of truth: bookings, inspections, damage, repairs, disputes, payments
  │     memory_events = transactional OUTBOX (one row per experience, linked to its source record)
  ├─ Hindsight              ← persistent memory: one bank per physical item  (retain / recall / reflect)
  ├─ Groq                   ← vision comparison, grounded answers, pre-rental alerts (structured JSON, validated)
  └─ Supabase Storage       ← private evidence bucket, signed URLs
```

### How Hindsight is used (not chat history, not a DB copy)

| Step | Where | What happens |
| --- | --- | --- |
| **Retain** | registration, inspection submit, issue, return, damage verification, repair completion, maintenance, dispute resolution | A self-contained statement is written to the outbox *in the same DB transaction* as the event, then delivered with `client.retain(bank, content, { documentId: memory_event.id, updateMode: 'replace', metadata, tags, timestamp })`. |
| **Recall** | starting an inspection, AI comparison, dispute review, Ask, pre-rental brief | `client.recall(bank, query)`. Each result's `document_id` maps back to `memory_events` → the source table and row, so every memory is traceable. |
| **Reflect** | "Patterns" tab, pre-rental brief, Ask fallback | `client.reflect(bank, query, { responseSchema, includeFacts: true })` returns recurring damage, repair effectiveness and pre-rental checks, plus the memories it used. |
| **Apply** | AI comparison & alerts | Recalled memories (M#) and DB facts (F#) are given to Groq, which must cite them. Answers list their references with links. |
| **Learn** | staff verification, admin dispute decisions, repair outcomes | Human-verified outcomes are retained and tagged `verified`. The "unverified AI suggestion" vs "VERIFIED by staff" distinction is written into the memory text itself. |

**Reliability:**
- Stable bank IDs come from the immutable equipment UUID.
- Duplicate domain events collapse on `memory_events.idempotency_key`.
- Retries replace the same Hindsight document instead of creating a new one.
- `select … for update skip locked` stops two workers from delivering the same event.
- If Hindsight or Groq is down, the rental transaction still commits. The memory waits in the outbox and is delivered by the next request, `npm run memory:sync`, or the cron job.
- Every degraded state is shown in the UI as *unavailable*. Nothing is faked.

### Human-in-the-loop guarantees

- AI findings become `suspected_new` damage records with a confidence score. The database **rejects**
  `verified_new` / `rejected` unless a named verifier and timestamp are set (`damage_verified_requires_human`).
- An inspection cannot be closed while any finding is unverified.
- Only admins can resolve disputes, and the DB enforces that a decision, decider and timestamp exist.
- Known damage is matched explicitly ("matches the record from 7 Nov — do not charge"). Photos that are unclear lower the confidence and are listed as limitations.

## Features

- **Auth:** customer self-registration, admin/staff login, password recovery, role-based routes, and admin-created staff accounts. A role can never come from user metadata.
- **Equipment:** CRUD per physical unit, catalogue photos, availability by date range, condition, and rental/inspection/repair/maintenance history. Items with history are retired rather than deleted.
- **Rentals:** request → approve/reject → pre-rental inspection → issue → return → post-rental inspection → complete.
  - Overlaps are blocked by a Postgres **exclusion constraint**.
  - Charges are calculated server-side.
  - Payments are recorded with status tracking.
- **Inspections (mobile-friendly):** camera capture, accessory checklist, "still present" confirmation of known damage, new-damage entries, previous-vs-current photos side by side, the recalled memory panel, AI comparison and verification.
- **Repairs & maintenance:** these update condition and availability, and retain the verified outcome. Repeat repairs are flagged.
- **Renter photos (camera):** a customer takes their own photos with the phone or laptop camera, or picks files, at **pickup** and at **return**.
  - Server-timestamped, at most 10 per step.
  - Only the renter can upload, and only in the right window: pickup once approved (up to 24 h after collection); return while rented (up to 24 h after return).
  - Shown to staff on the inspection and dispute pages, and retained in the item's memory as *customer evidence*, never as a staff inspection.
- **Disputes:** customer submission with photos, evidence review (before/after inspections plus the item's memory), and an admin decision with optional re-classification of the damage.
- **Dashboards:** admin (KPIs, charts, alerts, activity), staff (today's handovers, returns, pending inspections, repairs), customer (active rentals, return dates, reports, disputes).
- **Realtime:** Supabase Realtime on bookings, equipment, inspections, damage, repairs, maintenance, disputes and notifications.
  - Debounced refresh.
  - Exponential-backoff resubscribe.
  - Catch-up refetch after reconnecting.
  - A live/offline indicator.
- **Hackathon features:** Equipment Memory Timeline · Old vs New Damage · Repeat Damage Intelligence · Repair Effectiveness Memory · Smart Pre-Rental Alerts · Ask Equipment Memory · Learning from Verified Outcomes.

## Run locally

```bash
cp .env.example .env      # fill in Supabase, Hindsight, Groq (see DEPLOYMENT.md)
npm install
npm run db:migrate        # or run the SQL files in the Supabase SQL editor
npm run seed:demo         # optional demo data
npm run dev               # web on :5173, API on :3001 (Vite proxies /api)
```

**Offline preview (no Supabase account).** This dev-only mode uses local Postgres, a Hindsight server, a local folder
for photos, and demo-password login. It is compiled out of production builds.

```bash
LOCAL_DATABASE_URL=postgresql://postgres@localhost:5432/renttrace_preview HINDSIGHT_API_URL=http://localhost:8888 \
  npx tsx scripts/local-preview.ts --fresh
VITE_LOCAL_PREVIEW=true npm run dev:web
```

### Demo accounts (`npm run seed:demo`; password `RentTrace-Demo-2026!`)

| Role | Email |
| --- | --- |
| Admin | admin@renttrace.demo |
| Staff | staff@renttrace.demo |
| Customer A | ananya@renttrace.demo |
| Customer B | rahul@renttrace.demo |
| Customer C | meera@renttrace.demo |
| New customer (empty states) | kiran@renttrace.demo |

`npm run seed:demo -- --reset` deletes only demo data. It keeps the shop and every account, including your own Google sign-ins.

Seeded items:
- **CAM001**: scratch at intake; rented by A and returned clean; currently out with B.
- **CAM002**: same model as CAM001, separate clean history.
- **DRN001**: gimbal fault repaired, recurred, then partially fixed (repeat damage and repair effectiveness).
- **LEN001**: dust and maintenance history.
- **PRJ001**: dent dispute resolved in the customer's favour.
- **CAM003**: approved booking starting tomorrow, plus an overlapping request (approval is refused), a later request, and rejected and cancelled bookings.
- **TRI001**: overdue, partially paid, missing accessory at pickup, renter pickup photos.
- **GMB001**: just returned; the inspection awaits verification of a possible new scuff; renter pickup and return photos.
- **MIC001**: verified new dent, dispute under review, repair in progress.
- **LGT001**: brand-new item with no history (can be deleted).

Step-by-step corner cases with expected results: **[TEST-CASES.md](TEST-CASES.md)**.

## Hackathon demo script (≈4 min)

1. **Staff → Today.** CAM001 is due back from Customer B. Click **Mark returned**, then **Start return inspection**.
2. The right-hand panel shows **CAM001's memory recalled from Hindsight**: the intake scratch, A's clean return, and the record IDs.
3. Take or upload the return photos and confirm "left side scratch: still present". Add *rear screen crack*. Submit, then **Run AI comparison**:
   - the scratch shows as *Previously recorded — do not charge*;
   - the crack shows as *Possible NEW damage* with a confidence score.
4. **Verify** the crack (a human decision with notes), then **Complete inspection**.
5. Open **CAM001 → Memory timeline**: the new memory is tagged *Human-verified · Retained in Hindsight*.
6. **Ask memory:** "What damage existed before the previous rental?" The answer cites M#/F# references, and each links to its record.
7. As **Customer A**, book CAM001 again. As staff, open **Bookings → Memory alerts**: the pre-rental brief tells staff to photograph the screen corner.
8. Show **DRN001 → Patterns** (Hindsight reflect) for repeat-fault and repair-effectiveness intelligence.
9. Show **PRJ001's dispute**: the memory proved the dent pre-dated the rental.
10. Optional proof of persistence: `npm run memory:verify` in a fresh terminal.

`APP_URL=… npm run demo:cam001` runs steps 1–7 automatically against any deployment.

## Testing

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

The test suites run against **real PostgreSQL**, with the actual migrations applied, and against a **real Hindsight server**
(`HINDSIGHT_TEST_URL`, default `http://localhost:8888`; the live-memory suites are skipped if it's unreachable). Supabase Auth/Storage
and the Groq model are replaced by clearly-labelled test doubles in `tests/support/doubles.ts`, so assertions are deterministic.

| Suite | Covers |
| --- | --- |
| `unit/*` | pricing, AI JSON extraction & schema validation (no silent "confirmed"), memory text labelling, image sniffing |
| `integration/database` | exclusion constraint, human-verification constraints, idempotent outbox, RLS per role, no direct browser writes, realtime publication |
| `integration/api` | 401/403 matrix, validation, overlaps, charges, payments, uploads (disguised files rejected), inspections, repairs, dispute flow, dashboards |
| `integration/cam001-demo` | the full 12-step CAM001 scenario with real retain/recall, traceable references, recall from a *fresh client session*, no duplicate memories on retry |
| `integration/resilience` | Hindsight outage → transactions kept, memories queued → recovery sync delivers exactly once; Groq failure keeps the inspection; DB down → 503 health and a clean 500 |

## Honest limitations

- Realtime is verified through configuration and RLS tests plus the client's reconnect logic. A live Supabase Realtime round-trip needs a hosted project.
- Vision accuracy depends on the photos and the Groq model. Results are always advisory.
- Payments are recorded, not processed. There is no card handling.
- Reflection quality depends on the LLM configured in your Hindsight deployment.

See **DEPLOYMENT.md** for production setup.
