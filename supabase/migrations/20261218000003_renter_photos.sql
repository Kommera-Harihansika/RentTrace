-- Renter-taken photos at pickup and at return.
-- Customers document the item's condition themselves (with a server timestamp), so both sides
-- have evidence before any disagreement. Safe to run more than once.

alter table public.equipment_images add column if not exists booking_id uuid references public.bookings (id) on delete cascade;
alter table public.equipment_images add column if not exists phase text;

alter table public.equipment_images drop constraint if exists equipment_images_kind_check;
alter table public.equipment_images add constraint equipment_images_kind_check
  check (kind in ('catalog', 'inspection', 'repair', 'dispute', 'renter'));

-- Renter photos must always say which booking and which moment they document.
alter table public.equipment_images drop constraint if exists equipment_images_phase_check;
alter table public.equipment_images add constraint equipment_images_phase_check
  check (
    (kind = 'renter' and booking_id is not null and phase in ('pickup', 'return'))
    or (kind <> 'renter' and phase is null)
  );

create index if not exists images_booking_phase_idx on public.equipment_images (booking_id, phase) where kind = 'renter';

-- Memory events may now record that the renter submitted evidence.
alter table public.memory_events drop constraint if exists memory_events_event_type_check;
alter table public.memory_events add constraint memory_events_event_type_check check (event_type in (
  'equipment_registered', 'condition_baseline', 'rental_issued', 'rental_returned',
  'inspection_recorded', 'damage_verified', 'damage_rejected', 'repair_completed',
  'maintenance_completed', 'dispute_resolved', 'renter_evidence'
));

-- Customers can see renter photos of their OWN bookings (staff see everything in their shop).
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
    or (kind = 'renter' and exists (select 1 from public.bookings b where b.id = equipment_images.booking_id and b.customer_id = auth.uid()))
  );

-- Notification type for staff when a renter uploads photos.
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'booking_requested', 'booking_approved', 'booking_rejected', 'equipment_issued', 'equipment_returned',
  'inspection_completed', 'damage_alert', 'damage_verified', 'repair_update', 'maintenance_update',
  'dispute_opened', 'dispute_updated', 'memory_alert', 'renter_photos'
));
