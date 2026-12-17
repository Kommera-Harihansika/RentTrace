-- RentTrace core schema
-- PostgreSQL is the authoritative source of truth for every transaction.
-- Hindsight is the persistent memory layer; memory_events is the outbox that links
-- each Hindsight memory back to the exact database record that produced it.

create extension if not exists pgcrypto;
create extension if not exists btree_gist;

-- ---------------------------------------------------------------- enums
do $$ begin
  create type public.app_role as enum ('admin', 'staff', 'customer');
  create type public.equipment_status as enum ('available', 'reserved', 'rented', 'inspection_pending', 'under_repair', 'maintenance', 'retired');
  create type public.condition_grade as enum ('excellent', 'good', 'fair', 'poor', 'damaged');
  create type public.booking_status as enum ('requested', 'approved', 'rejected', 'issued', 'returned', 'completed', 'cancelled');
  create type public.payment_status as enum ('unpaid', 'partially_paid', 'paid', 'refunded');
  create type public.inspection_type as enum ('intake', 'pre_rental', 'post_rental', 'post_repair', 'routine');
  create type public.inspection_status as enum ('draft', 'submitted', 'verified');
  create type public.ai_status as enum ('not_run', 'completed', 'unavailable', 'failed');
  create type public.damage_status as enum ('pre_existing', 'suspected_new', 'verified_new', 'rejected', 'repaired');
  create type public.damage_severity as enum ('minor', 'moderate', 'major', 'critical');
  create type public.repair_status as enum ('open', 'in_progress', 'completed', 'cancelled');
  create type public.repair_outcome as enum ('fixed', 'partially_fixed', 'not_fixed');
  create type public.dispute_status as enum ('open', 'under_review', 'resolved_customer_favor', 'resolved_shop_favor', 'resolved_partial', 'withdrawn');
  create type public.memory_event_status as enum ('pending', 'retained', 'failed');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- helpers
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------- shops
create table if not exists public.shops (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9-]{3,60}$'),
  address text,
  phone text,
  currency text not null default 'INR' check (length(currency) = 3),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  shop_id uuid not null references public.shops (id) on delete restrict,
  role public.app_role not null default 'customer',
  full_name text not null default '' check (length(full_name) <= 120),
  email text,
  phone text check (phone is null or length(phone) <= 30),
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists profiles_shop_role_idx on public.profiles (shop_id, role);
drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at before update on public.profiles for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- equipment
-- One row per PHYSICAL item. CAM001 and CAM002 may be the same model, but they never
-- share history: every history table references equipment.id, and every item has its
-- own Hindsight memory bank (memory_bank_id).
create table if not exists public.equipment (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  asset_code text not null check (asset_code ~ '^[A-Z0-9-]{3,20}$'),
  name text not null check (length(name) between 2 and 120),
  category text not null default 'general' check (length(category) <= 60),
  brand text check (brand is null or length(brand) <= 60),
  model text check (model is null or length(model) <= 80),
  serial_number text check (serial_number is null or length(serial_number) <= 80),
  description text check (description is null or length(description) <= 2000),
  daily_rate numeric(10, 2) not null check (daily_rate >= 0),
  deposit numeric(10, 2) not null default 0 check (deposit >= 0),
  status public.equipment_status not null default 'available',
  condition public.condition_grade not null default 'good',
  accessories text[] not null default '{}',
  memory_bank_id text unique,
  is_demo boolean not null default false,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (shop_id, asset_code)
);
create index if not exists equipment_shop_status_idx on public.equipment (shop_id, status) where deleted_at is null;
drop trigger if exists equipment_updated_at on public.equipment;
create trigger equipment_updated_at before update on public.equipment for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- bookings
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete restrict,
  customer_id uuid not null references public.profiles (id) on delete restrict,
  start_date date not null,
  end_date date not null,
  status public.booking_status not null default 'requested',
  daily_rate numeric(10, 2) not null check (daily_rate >= 0),
  deposit numeric(10, 2) not null default 0 check (deposit >= 0),
  rental_days integer not null check (rental_days between 1 and 365),
  rental_amount numeric(12, 2) not null check (rental_amount >= 0),
  total_amount numeric(12, 2) not null check (total_amount >= 0),
  payment_status public.payment_status not null default 'unpaid',
  amount_paid numeric(12, 2) not null default 0 check (amount_paid >= 0),
  notes text check (notes is null or length(notes) <= 1000),
  rejection_reason text,
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  issued_by uuid references public.profiles (id) on delete set null,
  issued_at timestamptz,
  returned_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bookings_dates_valid check (end_date >= start_date),
  -- The database itself refuses overlapping confirmed bookings for the same physical item,
  -- even under concurrent approvals.
  constraint bookings_no_overlap exclude using gist (
    equipment_id with =,
    daterange(start_date, end_date, '[]') with &&
  ) where (status in ('approved', 'issued'))
);
create index if not exists bookings_equipment_idx on public.bookings (equipment_id, start_date);
create index if not exists bookings_customer_idx on public.bookings (customer_id, created_at desc);
create index if not exists bookings_shop_status_idx on public.bookings (shop_id, status);
drop trigger if exists bookings_updated_at on public.bookings;
create trigger bookings_updated_at before update on public.bookings for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- inspections
create table if not exists public.inspections (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete restrict,
  booking_id uuid references public.bookings (id) on delete restrict,
  type public.inspection_type not null,
  status public.inspection_status not null default 'draft',
  condition public.condition_grade,
  notes text check (notes is null or length(notes) <= 4000),
  accessories_present text[] not null default '{}',
  missing_accessories text[] not null default '{}',
  compared_to_inspection_id uuid references public.inspections (id) on delete set null,
  ai_status public.ai_status not null default 'not_run',
  ai_model text,
  ai_result jsonb,
  ai_error text,
  memory_context jsonb,
  inspected_by uuid references public.profiles (id) on delete set null,
  verified_by uuid references public.profiles (id) on delete set null,
  verified_at timestamptz,
  submitted_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists inspections_equipment_idx on public.inspections (equipment_id, created_at desc);
create index if not exists inspections_booking_idx on public.inspections (booking_id);
create index if not exists inspections_shop_status_idx on public.inspections (shop_id, status);
drop trigger if exists inspections_updated_at on public.inspections;
create trigger inspections_updated_at before update on public.inspections for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- repairs (declared before damage for FK)
create table if not exists public.repair_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete restrict,
  damage_record_id uuid,
  fault text not null check (length(fault) between 3 and 1000),
  work_performed text check (work_performed is null or length(work_performed) <= 2000),
  vendor text check (vendor is null or length(vendor) <= 120),
  cost numeric(10, 2) not null default 0 check (cost >= 0),
  status public.repair_status not null default 'open',
  outcome public.repair_outcome,
  condition_after public.condition_grade,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint repair_completion_consistent check (
    (status = 'completed' and completed_at is not null and outcome is not null) or status <> 'completed'
  )
);
create index if not exists repairs_equipment_idx on public.repair_records (equipment_id, started_at desc);
create index if not exists repairs_shop_status_idx on public.repair_records (shop_id, status);
drop trigger if exists repairs_updated_at on public.repair_records;
create trigger repairs_updated_at before update on public.repair_records for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- damage records
create table if not exists public.damage_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete restrict,
  inspection_id uuid not null references public.inspections (id) on delete restrict,
  booking_id uuid references public.bookings (id) on delete set null,
  location text not null check (length(location) between 2 and 200),
  description text not null check (length(description) between 2 and 2000),
  severity public.damage_severity not null default 'minor',
  status public.damage_status not null,
  source text not null default 'staff' check (source in ('staff', 'ai_suggestion')),
  ai_confidence numeric(3, 2) check (ai_confidence is null or (ai_confidence >= 0 and ai_confidence <= 1)),
  matched_damage_id uuid references public.damage_records (id) on delete set null,
  estimated_cost numeric(10, 2) check (estimated_cost is null or estimated_cost >= 0),
  verified_by uuid references public.profiles (id) on delete set null,
  verified_at timestamptz,
  verification_notes text,
  repaired_by_repair_id uuid references public.repair_records (id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Possible new damage can never be "confirmed" without a named human verifier.
  constraint damage_verified_requires_human check (
    status not in ('verified_new', 'rejected') or (verified_by is not null and verified_at is not null)
  )
);
create index if not exists damage_equipment_idx on public.damage_records (equipment_id, created_at desc);
create index if not exists damage_inspection_idx on public.damage_records (inspection_id);
create index if not exists damage_shop_status_idx on public.damage_records (shop_id, status);
drop trigger if exists damage_updated_at on public.damage_records;
create trigger damage_updated_at before update on public.damage_records for each row execute function public.set_updated_at();

do $$ begin
  alter table public.repair_records
    add constraint repair_damage_fk foreign key (damage_record_id) references public.damage_records (id) on delete set null;
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- images / evidence
create table if not exists public.equipment_images (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete cascade,
  inspection_id uuid references public.inspections (id) on delete cascade,
  repair_id uuid references public.repair_records (id) on delete cascade,
  dispute_id uuid,
  kind text not null default 'catalog' check (kind in ('catalog', 'inspection', 'repair', 'dispute')),
  storage_path text not null unique check (length(storage_path) <= 400),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 8388608),
  caption text check (caption is null or length(caption) <= 300),
  uploaded_by uuid references public.profiles (id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists images_equipment_idx on public.equipment_images (equipment_id, created_at desc);
create index if not exists images_inspection_idx on public.equipment_images (inspection_id);

-- ---------------------------------------------------------------- maintenance
create table if not exists public.maintenance_records (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete restrict,
  kind text not null check (length(kind) between 2 and 80),
  notes text check (notes is null or length(notes) <= 2000),
  cost numeric(10, 2) not null default 0 check (cost >= 0),
  status text not null default 'completed' check (status in ('scheduled', 'in_progress', 'completed')),
  performed_by uuid references public.profiles (id) on delete set null,
  performed_at timestamptz not null default now(),
  next_due_at date,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists maintenance_equipment_idx on public.maintenance_records (equipment_id, performed_at desc);

-- ---------------------------------------------------------------- disputes
create table if not exists public.disputes (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  booking_id uuid not null references public.bookings (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete restrict,
  customer_id uuid not null references public.profiles (id) on delete restrict,
  damage_record_id uuid references public.damage_records (id) on delete set null,
  reason text not null check (length(reason) between 3 and 200),
  customer_statement text not null check (length(customer_statement) between 3 and 4000),
  status public.dispute_status not null default 'open',
  admin_decision text check (admin_decision is null or length(admin_decision) <= 4000),
  amount_charged numeric(10, 2) check (amount_charged is null or amount_charged >= 0),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Final outcome is always a human (admin) decision.
  constraint dispute_resolution_requires_admin check (
    status::text not like 'resolved_%' or (decided_by is not null and decided_at is not null and admin_decision is not null)
  )
);
create index if not exists disputes_shop_status_idx on public.disputes (shop_id, status);
create index if not exists disputes_customer_idx on public.disputes (customer_id);
create index if not exists disputes_equipment_idx on public.disputes (equipment_id);
drop trigger if exists disputes_updated_at on public.disputes;
create trigger disputes_updated_at before update on public.disputes for each row execute function public.set_updated_at();

do $$ begin
  alter table public.equipment_images
    add constraint images_dispute_fk foreign key (dispute_id) references public.disputes (id) on delete cascade;
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- payments
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  booking_id uuid not null references public.bookings (id) on delete restrict,
  kind text not null check (kind in ('rental', 'deposit', 'damage_charge', 'refund')),
  amount numeric(12, 2) not null check (amount > 0),
  method text not null check (method in ('cash', 'card', 'upi', 'bank_transfer', 'other')),
  reference text check (reference is null or length(reference) <= 120),
  recorded_by uuid references public.profiles (id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists payments_booking_idx on public.payments (booking_id);

-- ---------------------------------------------------------------- memory outbox
-- Every row is one meaningful experience of ONE physical item, linked to its source record.
-- idempotency_key makes duplicate domain events collapse to a single memory; the row id is
-- used as the Hindsight document_id so retries replace instead of duplicating.
create table if not exists public.memory_events (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete restrict,
  equipment_id uuid not null references public.equipment (id) on delete cascade,
  event_type text not null check (event_type in (
    'equipment_registered', 'condition_baseline', 'rental_issued', 'rental_returned',
    'inspection_recorded', 'damage_verified', 'damage_rejected', 'repair_completed',
    'maintenance_completed', 'dispute_resolved'
  )),
  source_table text not null check (source_table in (
    'equipment', 'inspections', 'bookings', 'damage_records', 'repair_records', 'maintenance_records', 'disputes'
  )),
  source_id uuid not null,
  idempotency_key text not null unique,
  content text not null check (length(content) between 10 and 8000),
  context text not null,
  tags text[] not null default '{}',
  metadata jsonb not null default '{}',
  occurred_at timestamptz not null,
  status public.memory_event_status not null default 'pending',
  attempts integer not null default 0,
  last_error text,
  hindsight_bank_id text,
  retained_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists memory_events_equipment_idx on public.memory_events (equipment_id, occurred_at desc);
create index if not exists memory_events_pending_idx on public.memory_events (status, updated_at) where status <> 'retained';
create index if not exists memory_events_source_idx on public.memory_events (source_table, source_id);
drop trigger if exists memory_events_updated_at on public.memory_events;
create trigger memory_events_updated_at before update on public.memory_events for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- notifications
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops (id) on delete cascade,
  recipient_id uuid references public.profiles (id) on delete cascade,
  audience text not null default 'staff_admin' check (audience in ('user', 'staff_admin', 'admin')),
  type text not null check (type in (
    'booking_requested', 'booking_approved', 'booking_rejected', 'equipment_issued', 'equipment_returned',
    'inspection_completed', 'damage_alert', 'damage_verified', 'repair_update', 'maintenance_update',
    'dispute_opened', 'dispute_updated', 'memory_alert'
  )),
  title text not null,
  body text not null default '',
  entity_table text,
  entity_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  constraint notification_target check ((audience = 'user') = (recipient_id is not null))
);
create index if not exists notifications_recipient_idx on public.notifications (recipient_id, created_at desc);
create index if not exists notifications_shop_idx on public.notifications (shop_id, created_at desc);

-- ---------------------------------------------------------------- audit log
create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  shop_id uuid references public.shops (id) on delete set null,
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null,
  entity_table text,
  entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_shop_idx on public.audit_logs (shop_id, created_at desc);
