-- Slot stage 1. Apply only after the current manicure schema.sql.
-- Additive, transactional and safely repeatable; retains all users, existing bookings,
-- grants and RPC signatures, including those used by the old portfolio.
begin;

alter table public.manicure_bookings
  add column if not exists service_name text,
  add column if not exists service_price_kopecks integer,
  add column if not exists service_duration_minutes integer;

-- Earlier bookings had only a service FK. If snapshots are missing, backfill from
-- the currently stored service (not a claim about prices before this migration).
update public.manicure_bookings as b
set service_name=coalesce(b.service_name,s.name),
    service_price_kopecks=coalesce(b.service_price_kopecks,s.price_kopecks),
    service_duration_minutes=coalesce(b.service_duration_minutes,s.duration_minutes)
from public.manicure_services as s
where b.service_id=s.id and (b.service_name is null or b.service_price_kopecks is null or b.service_duration_minutes is null);

alter table public.manicure_bookings
  alter column service_name set not null,
  alter column service_price_kopecks set not null,
  alter column service_duration_minutes set not null;

do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='public.manicure_bookings'::regclass and conname='manicure_booking_snapshot_valid') then
    alter table public.manicure_bookings add constraint manicure_booking_snapshot_valid
      check(length(service_name) between 1 and 120 and service_price_kopecks>=0 and service_duration_minutes between 1 and 90);
  end if;
end $$;

-- Existing clients still call manicure_book as before. A BEFORE INSERT trigger
-- captures the catalog while holding a row share lock, even for the old RPC.
create or replace function public.manicure_capture_service_snapshot()
returns trigger language plpgsql security definer set search_path=''
as $$
declare service public.manicure_services%rowtype;
begin
  select * into service from public.manicure_services where id=new.service_id for share;
  if not found then raise exception using errcode='23503',message='Service not found'; end if;
  new.service_name := service.name;
  new.service_price_kopecks := service.price_kopecks;
  new.service_duration_minutes := service.duration_minutes;
  return new;
end $$;
revoke all on function public.manicure_capture_service_snapshot() from public, anon, authenticated;
drop trigger if exists manicure_capture_service_snapshot on public.manicure_bookings;
create trigger manicure_capture_service_snapshot before insert on public.manicure_bookings
  for each row execute function public.manicure_capture_service_snapshot();

-- Cancellation is only meaningful for a future appointment. Keep the old
-- signature and identical false response for inaccessible/missing/cancelled/past.
create or replace function public.manicure_cancel(p_booking_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare v_user_id uuid:=auth.uid(); v_admin boolean:=public.manicure_is_admin(); v_count integer;
begin
  if v_user_id is null then raise exception using errcode='42501',message='Authentication required'; end if;
  update public.manicure_bookings b set cancelled_at=now()
    where b.id=p_booking_id and b.cancelled_at is null and (b.user_id=v_user_id or v_admin)
      and exists(select 1 from public.manicure_slots s where s.id=b.slot_id and s.starts_at>now());
  get diagnostics v_count=row_count;
  return v_count=1;
end $$;

-- Move a single booking in one transaction. No cancellation/recreation gap:
-- the original row/id/quote are preserved even when destination is rejected.
-- The target slot lock coordinates with new bookings and admin slot closing.
-- The partial unique index remains the final arbiter of concurrent occupancy.
create or replace function public.manicure_reschedule(p_booking_id uuid,p_slot_id uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare
  v_user_id uuid:=auth.uid();
  v_admin boolean:=public.manicure_is_admin();
  v_booking public.manicure_bookings%rowtype;
  v_target public.manicure_slots%rowtype;
  v_old_start timestamptz;
begin
  if v_user_id is null then raise exception using errcode='42501',message='Authentication required'; end if;
  -- Authorize before inspecting any target booking state; unknown/foreign/inactive
  -- rows all return false so IDs cannot be used to leak another user's data.
  select * into v_booking from public.manicure_bookings b where b.id=p_booking_id and b.cancelled_at is null and (b.user_id=v_user_id or v_admin) for update;
  if not found then return false; end if;
  select s.starts_at into v_old_start from public.manicure_slots s where s.id=v_booking.slot_id;
  if v_old_start <= now() or p_slot_id=v_booking.slot_id then
    raise exception using errcode='22023',message='Only future bookings can move to another slot';
  end if;
  select * into v_target from public.manicure_slots s where s.id=p_slot_id for update;
  if not found or not v_target.is_open or v_target.starts_at<=now() then
    raise exception using errcode='22023',message='Target slot closed, expired or missing';
  end if;
  -- A discontinued service can still be rescheduled at its original quote,
  -- provided the new slot fits the original duration.
  if v_booking.service_duration_minutes * interval '1 minute' > v_target.ends_at-v_target.starts_at then
    raise exception using errcode='22023',message='Booking duration does not fit target slot';
  end if;
  update public.manicure_bookings set slot_id=p_slot_id where id=v_booking.id;
  return true;
exception when unique_violation then
  raise exception using errcode='23505',message='Slot already booked';
end $$;

-- Only the explicitly assigned administrator can create/update services;
-- deactivation preserves past bookings. No DELETE or blanket row update allowed.
create or replace function public.manicure_admin_upsert_service(
  p_service_id uuid,p_name text,p_price_kopecks integer,p_duration_minutes integer,p_is_active boolean
)
returns uuid language plpgsql security definer set search_path=''
as $$
declare v_id uuid;
begin
  if not public.manicure_is_admin() then raise exception using errcode='42501',message='Admin required'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 120 or p_price_kopecks is null or p_price_kopecks<0
    or p_duration_minutes is null or p_duration_minutes not between 1 and 90 or p_is_active is null then
    raise exception using errcode='22023',message='Invalid service fields';
  end if;
  if p_service_id is null then
    insert into public.manicure_services(name,price_kopecks,duration_minutes,is_active)
      values(btrim(p_name),p_price_kopecks,p_duration_minutes,p_is_active) returning id into v_id;
  else
    update public.manicure_services set name=btrim(p_name),price_kopecks=p_price_kopecks,
      duration_minutes=p_duration_minutes,is_active=p_is_active where id=p_service_id returning id into v_id;
    if not found then raise exception using errcode='22023',message='Unknown service id'; end if;
  end if;
  return v_id;
exception when unique_violation then
  raise exception using errcode='23505',message='Duplicate service name';
end $$;

revoke all on function public.manicure_cancel(uuid),public.manicure_reschedule(uuid,uuid),public.manicure_admin_upsert_service(uuid,text,integer,integer,boolean) from public,anon,authenticated;
grant execute on function public.manicure_cancel(uuid),public.manicure_reschedule(uuid,uuid),public.manicure_admin_upsert_service(uuid,text,integer,integer,boolean) to authenticated;
commit;
