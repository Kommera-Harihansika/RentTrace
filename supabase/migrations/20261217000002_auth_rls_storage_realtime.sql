-- Authentication bootstrap, Row Level Security, Storage and Realtime.
--
-- Security model:
--   * All writes go through the RentTrace API (server-side validation, role checks, audit log).
--     The API connects with a privileged role that bypasses RLS.
--   * Browsers use the anon key + the user's JWT only for READS (Realtime subscriptions and a
--     few lookups). RLS below decides exactly which rows each role can see.
--   * No INSERT/UPDATE/DELETE policies exist for authenticated users, so a stolen anon key
--     cannot modify data directly.
--   * A user's role is NEVER taken from user-editable metadata.

-- ---------------------------------------------------------------- role helpers
create or replace function public.auth_role() returns public.app_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.auth_shop_id() returns uuid
language sql stable security definer set search_path = public as $$
  select shop_id from public.profiles where id = auth.uid()
$$;

create or replace function public.is_shop_staff(target_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and shop_id = target_shop and role in ('admin', 'staff')
  )
$$;

create or replace function public.is_shop_admin(target_shop uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and shop_id = target_shop and role = 'admin'
  )
$$;

revoke all on function public.auth_role() from public;
revoke all on function public.auth_shop_id() from public;
revoke all on function public.is_shop_staff(uuid) from public;
revoke all on function public.is_shop_admin(uuid) from public;
grant execute on function public.auth_role() to authenticated;
grant execute on function public.auth_shop_id() to authenticated;
grant execute on function public.is_shop_staff(uuid) to authenticated;
grant execute on function public.is_shop_admin(uuid) to authenticated;

-- ---------------------------------------------------------------- new user -> customer profile
-- Self-registration always produces a CUSTOMER. Staff/admin accounts are created by an admin
-- through the API (service role), which then promotes the profile.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  target_shop uuid;
begin
  select id into target_shop from public.shops
   where slug = coalesce(new.raw_user_meta_data ->> 'shop_slug', '')
   limit 1;
  if target_shop is null then
    select id into target_shop from public.shops order by created_at asc limit 1;
  end if;
  if target_shop is null then
    raise exception 'No shop configured. Run the seed or create a shop first.';
  end if;

  insert into public.profiles (id, shop_id, role, full_name, email)
  values (
    new.id,
    target_shop,
    'customer',
    left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 120),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Users may not escalate their own role or move shops, even if a write path is ever added.
create or replace function public.protect_profile_privileges() returns trigger
language plpgsql as $$
begin
  if (new.role is distinct from old.role or new.shop_id is distinct from old.shop_id)
     and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) = old.id then
    raise exception 'Users cannot change their own role or shop';
  end if;
  return new;
end $$;
drop trigger if exists profiles_protect_privileges on public.profiles;
create trigger profiles_protect_privileges before update on public.profiles
  for each row execute function public.protect_profile_privileges();

-- ---------------------------------------------------------------- RLS
alter table public.shops enable row level security;
alter table public.profiles enable row level security;
alter table public.equipment enable row level security;
alter table public.equipment_images enable row level security;
alter table public.bookings enable row level security;
alter table public.inspections enable row level security;
alter table public.damage_records enable row level security;
alter table public.repair_records enable row level security;
alter table public.maintenance_records enable row level security;
alter table public.disputes enable row level security;
alter table public.payments enable row level security;
alter table public.memory_events enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;

-- shops
drop policy if exists shops_member_read on public.shops;
create policy shops_member_read on public.shops for select to authenticated
  using (id = public.auth_shop_id());

-- profiles
drop policy if exists profiles_self_read on public.profiles;
create policy profiles_self_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_shop_staff(shop_id));

-- equipment: every member of the shop can browse non-deleted items
drop policy if exists equipment_member_read on public.equipment;
create policy equipment_member_read on public.equipment for select to authenticated
  using (shop_id = public.auth_shop_id() and (deleted_at is null or public.is_shop_staff(shop_id)));

-- bookings
drop policy if exists bookings_read on public.bookings;
create policy bookings_read on public.bookings for select to authenticated
  using (customer_id = auth.uid() or public.is_shop_staff(shop_id));

-- inspections: staff, or the customer whose booking it belongs to
drop policy if exists inspections_read on public.inspections;
create policy inspections_read on public.inspections for select to authenticated
  using (
    public.is_shop_staff(shop_id)
    or exists (select 1 from public.bookings b where b.id = inspections.booking_id and b.customer_id = auth.uid())
  );

drop policy if exists damage_read on public.damage_records;
create policy damage_read on public.damage_records for select to authenticated
  using (
    public.is_shop_staff(shop_id)
    or exists (select 1 from public.bookings b where b.id = damage_records.booking_id and b.customer_id = auth.uid())
  );

drop policy if exists images_read on public.equipment_images;
create policy images_read on public.equipment_images for select to authenticated
  using (
    public.is_shop_staff(shop_id)
    or (kind = 'catalog' and shop_id = public.auth_shop_id())
    or exists (
      select 1 from public.inspections i join public.bookings b on b.id = i.booking_id
      where i.id = equipment_images.inspection_id and b.customer_id = auth.uid()
    )
    or exists (select 1 from public.disputes d where d.id = equipment_images.dispute_id and d.customer_id = auth.uid())
  );

drop policy if exists repairs_staff_read on public.repair_records;
create policy repairs_staff_read on public.repair_records for select to authenticated
  using (public.is_shop_staff(shop_id));

drop policy if exists maintenance_staff_read on public.maintenance_records;
create policy maintenance_staff_read on public.maintenance_records for select to authenticated
  using (public.is_shop_staff(shop_id));

drop policy if exists disputes_read on public.disputes;
create policy disputes_read on public.disputes for select to authenticated
  using (customer_id = auth.uid() or public.is_shop_staff(shop_id));

drop policy if exists payments_read on public.payments;
create policy payments_read on public.payments for select to authenticated
  using (
    public.is_shop_staff(shop_id)
    or exists (select 1 from public.bookings b where b.id = payments.booking_id and b.customer_id = auth.uid())
  );

drop policy if exists memory_events_staff_read on public.memory_events;
create policy memory_events_staff_read on public.memory_events for select to authenticated
  using (public.is_shop_staff(shop_id));

drop policy if exists notifications_read on public.notifications;
create policy notifications_read on public.notifications for select to authenticated
  using (
    recipient_id = auth.uid()
    or (audience = 'staff_admin' and public.is_shop_staff(shop_id))
    or (audience = 'admin' and public.is_shop_admin(shop_id))
  );

drop policy if exists audit_admin_read on public.audit_logs;
create policy audit_admin_read on public.audit_logs for select to authenticated
  using (public.is_shop_admin(shop_id));

-- Read-only grants for browsers; everything else is denied by absence of policies.
grant usage on schema public to anon, authenticated;
grant select on all tables in schema public to authenticated;
revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;
revoke select on all tables in schema public from anon;

-- ---------------------------------------------------------------- Storage
-- Private bucket; files are uploaded by the API after validation and served with short-lived
-- signed URLs. No storage.objects policies are created for anon/authenticated, so direct
-- client access is denied.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('equipment-evidence', 'equipment-evidence', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------- Realtime
-- Application events (bookings, inspections, alerts...) are streamed by Supabase Realtime.
-- Hindsight memory is NOT a live subscription source; it is read on demand by the API.
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['bookings', 'equipment', 'inspections', 'damage_records', 'repair_records',
                             'maintenance_records', 'disputes', 'notifications', 'memory_events'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
