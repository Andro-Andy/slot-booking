-- Slot upgrade tests. Disposable test database only; all records rolled back.
begin;
insert into auth.users(id,email) values
 ('11000000-0000-4000-8000-000000000001','slot-client-a@example.invalid'),
 ('11000000-0000-4000-8000-000000000002','slot-client-b@example.invalid'),
 ('11000000-0000-4000-8000-000000000003','slot-admin@example.invalid');
insert into public.manicure_admin_users(user_id) values ('11000000-0000-4000-8000-000000000003');
insert into public.manicure_services(id,name,price_kopecks,duration_minutes) values
 ('22000000-0000-4000-8000-000000000001','Slot Test Service',100000,60);
insert into public.manicure_slots(id,starts_at,ends_at,is_open) values
 ('33000000-0000-4000-8000-000000000001','2098-01-01T10:00:00Z','2098-01-01T11:30:00Z',true),
 ('33000000-0000-4000-8000-000000000002','2098-01-01T11:30:00Z','2098-01-01T13:00:00Z',true),
 ('33000000-0000-4000-8000-000000000003','2098-01-01T13:00:00Z','2098-01-01T14:30:00Z',true),
 ('33000000-0000-4000-8000-000000000004','2098-01-01T14:30:00Z','2098-01-01T16:00:00Z',false),
 ('33000000-0000-4000-8000-000000000005','2001-01-01T10:00:00Z','2001-01-01T11:30:00Z',true);

insert into public.manicure_bookings(id,user_id,service_id,slot_id,customer_email,created_at) values
 ('44000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001','22000000-0000-4000-8000-000000000001','33000000-0000-4000-8000-000000000005','slot-client-a@example.invalid','2000-12-01T10:00:00Z');

set local role anon;
do $$ begin
  begin perform public.manicure_reschedule(null,null); raise exception 'anonymous reschedule allowed'; exception when insufficient_privilege then null; end;
  begin perform public.manicure_admin_upsert_service(null,'Test',123,90,true); raise exception 'anonymous upsert allowed'; exception when insufficient_privilege then null; end;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000001","email":"slot-client-a@example.invalid","role":"authenticated"}',true);
do $$ declare booking_id uuid;
begin
  if public.manicure_cancel('44000000-0000-4000-8000-000000000001') then raise exception 'past cancellation allowed'; end if;
  begin perform public.manicure_reschedule('44000000-0000-4000-8000-000000000001','33000000-0000-4000-8000-000000000003'); raise exception 'past booking moved'; exception when invalid_parameter_value then null; end;
  booking_id := public.manicure_book('22000000-0000-4000-8000-000000000001','33000000-0000-4000-8000-000000000001');
  perform set_config('slot.test.booking_a',booking_id::text,true);
  if not exists(select 1 from public.manicure_bookings where id=booking_id and service_name='Slot Test Service' and service_price_kopecks=100000 and service_duration_minutes=60) then raise exception 'old RPC did not capture snapshot'; end if;
  begin perform public.manicure_admin_upsert_service(null,'Test',123,90,true); raise exception 'client became catalog admin'; exception when insufficient_privilege then null; end;
  begin update public.manicure_services set price_kopecks=1 where id='22000000-0000-4000-8000-000000000001'; raise exception 'direct catalog write allowed'; exception when insufficient_privilege then null; end;
  begin update public.manicure_bookings set service_price_kopecks=1 where id=booking_id; raise exception 'snapshot direct write allowed'; exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000002","email":"slot-client-b@example.invalid","role":"authenticated"}',true);
do $$ declare booking_id uuid;
begin
  if public.manicure_reschedule(current_setting('slot.test.booking_a')::uuid,'33000000-0000-4000-8000-000000000003') then raise exception 'other client reschedule allowed'; end if;
  if public.manicure_reschedule('00000000-0000-4000-8000-000000000000','33000000-0000-4000-8000-000000000003') then raise exception 'unknown id returned true'; end if;
  booking_id:=public.manicure_book('22000000-0000-4000-8000-000000000001','33000000-0000-4000-8000-000000000002');
  perform set_config('slot.test.booking_b',booking_id::text,true);
end $$;

select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000001","email":"slot-client-a@example.invalid","role":"authenticated"}',true);
do $$ declare booking_id uuid:=current_setting('slot.test.booking_a')::uuid;
begin
  begin perform public.manicure_reschedule(booking_id,'33000000-0000-4000-8000-000000000002'); raise exception 'moved to occupied slot'; exception when unique_violation then null; end;
  begin perform public.manicure_reschedule(booking_id,'33000000-0000-4000-8000-000000000004'); raise exception 'moved to closed slot'; exception when invalid_parameter_value then null; end;
  begin perform public.manicure_reschedule(booking_id,'33000000-0000-4000-8000-000000000005'); raise exception 'moved to past slot'; exception when invalid_parameter_value then null; end;
  if not exists(select 1 from public.manicure_bookings where id=booking_id and slot_id='33000000-0000-4000-8000-000000000001' and cancelled_at is null) then raise exception 'failed reschedule altered original'; end if;
  if public.manicure_reschedule(booking_id,'33000000-0000-4000-8000-000000000003') is not true then raise exception 'reschedule failed'; end if;
  if not exists(select 1 from public.manicure_bookings where id=booking_id and slot_id='33000000-0000-4000-8000-000000000003' and service_price_kopecks=100000 and cancelled_at is null) then raise exception 'reschedule altered identity/price/status'; end if;
  if not exists(select 1 from public.manicure_available_slots() where id='33000000-0000-4000-8000-000000000001') then raise exception 'old slot not released'; end if;
  if exists(select 1 from public.manicure_available_slots() where id='33000000-0000-4000-8000-000000000003') then raise exception 'new slot still available'; end if;
end $$;

select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000003","email":"slot-admin@example.invalid","role":"authenticated"}',true);
do $$ declare created uuid;
begin
  if public.manicure_cancel('44000000-0000-4000-8000-000000000001') then raise exception 'admin past cancellation allowed'; end if;
  created:=public.manicure_admin_upsert_service(null,'  Slot New Service  ',450000,90,true);
  if not exists(select 1 from public.manicure_services where id=created and name='Slot New Service' and price_kopecks=450000 and duration_minutes=90) then raise exception 'service creation failed'; end if;
  begin perform public.manicure_admin_upsert_service(null,'Slot New Service',450000,90,true); raise exception 'duplicate service allowed'; exception when unique_violation then null; end;
  begin perform public.manicure_admin_upsert_service(created,'Bad',-1,90,true); raise exception 'negative price allowed'; exception when invalid_parameter_value then null; end;
  begin perform public.manicure_admin_upsert_service(created,'Bad',100,91,true); raise exception 'invalid duration allowed'; exception when invalid_parameter_value then null; end;
  perform public.manicure_admin_upsert_service('22000000-0000-4000-8000-000000000001','New Name',200000,90,false);
  if not exists(select 1 from public.manicure_services where id='22000000-0000-4000-8000-000000000001' and name='New Name' and price_kopecks=200000 and not is_active) then raise exception 'update/deactivate failed'; end if;
  if not exists(select 1 from public.manicure_bookings where id=current_setting('slot.test.booking_a')::uuid and service_name='Slot Test Service' and service_price_kopecks=100000 and service_duration_minutes=60) then raise exception 'catalog edit changed quote'; end if;
  if not public.manicure_reschedule(current_setting('slot.test.booking_a')::uuid,'33000000-0000-4000-8000-000000000001') then raise exception 'admin move of discontinued service failed'; end if;
end $$;

select set_config('request.jwt.claims','{"sub":"11000000-0000-4000-8000-000000000001","email":"slot-client-a@example.invalid","role":"authenticated"}',true);
do $$ declare booking_id uuid:=current_setting('slot.test.booking_a')::uuid;
begin
  begin perform public.manicure_book('22000000-0000-4000-8000-000000000001','33000000-0000-4000-8000-000000000003'); raise exception 'inactive service available for new booking'; exception when invalid_parameter_value then null; end;
  if not public.manicure_cancel(booking_id) then raise exception 'cancel of rescheduled booking failed'; end if;
  if public.manicure_reschedule(booking_id,'33000000-0000-4000-8000-000000000003') then raise exception 'cancelled booking resurrected'; end if;
end $$;
reset role;
rollback;
