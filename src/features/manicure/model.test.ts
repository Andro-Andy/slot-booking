import {describe,expect,it} from 'vitest';
import {
  addDemoSlot,cancelDemoBooking,createDemoBooking,createDemoState,demoAvailable,
  isDemoState,parseMoscowDateTime,rescheduleDemoBooking,upsertDemoService,setDemoSlotOpen,slotEnd,visibleDemoBookings,
  type ChangeResult,type DemoState,
} from './model';
const now=new Date('2026-12-23T12:00:00Z');
const fresh=()=>createDemoState(now);
function changed(result:ChangeResult):DemoState {
  expect(result.ok).toBe(true);
  if(!result.ok)throw new Error(result.message);
  return result.state;
}
describe('изолированное демо маникюра',()=>{
  it('показывает только записи выбранного клиента, администратору — обе',()=>{
    const s=fresh();
    expect(visibleDemoBookings(s,'client-a').map(x=>x.user_id)).toEqual(['demo-client-a']);
    expect(visibleDemoBookings(s,'client-b').map(x=>x.user_id)).toEqual(['demo-client-b']);
    expect(visibleDemoBookings(s,'admin')).toHaveLength(2);
  });
  it('не показывает занятое время в расписании',()=>{
    const s=fresh();
    const available=demoAvailable(s,now);
    expect(available).toHaveLength(s.slots.length-2);
    expect(available.some(x=>x.id===s.bookings[0]!.slot_id)).toBe(false);
  });
  it('двум клиентам нельзя забронировать один интервал',()=>{
    const s=fresh(),slot=demoAvailable(s,now)[0]!;
    const next=changed(createDemoBooking(s,'client-a',s.services[0]!.id,slot.id,'new-a',now));
    expect(createDemoBooking(next,'client-b',s.services[1]!.id,slot.id,'new-b',now).ok).toBe(false);
    expect(demoAvailable(next,now).some(x=>x.id===slot.id)).toBe(false);
    expect(visibleDemoBookings(next,'client-b')).toHaveLength(1);
  });
  it('отмена своей записи освобождает интервал для другого клиента',()=>{
    const s=fresh(),booking=s.bookings[0]!;
    const next=changed(cancelDemoBooking(s,'client-a',booking.id,now));
    expect(demoAvailable(next,now).some(x=>x.id===booking.slot_id)).toBe(true);
    expect(createDemoBooking(next,'client-b',s.services[1]!.id,booking.slot_id,'new-b',now).ok).toBe(true);
    expect(next.bookings[0]!.cancelled_at).toBe(now.toISOString());
  });
  it('не даёт клиенту отменять чужую запись или управлять расписанием',()=>{
    const s=fresh();
    expect(cancelDemoBooking(s,'client-b',s.bookings[0]!.id,now).ok).toBe(false);
    expect(addDemoSlot(s,'client-a','2027-01-03T08:00:00Z','new-slot',now).ok).toBe(false);
    expect(setDemoSlotOpen(s,'client-a',s.slots[0]!.id,false).ok).toBe(false);
  });
  it('не закрывает занятый слот, но админ может отменить запись и закрыть слот',()=>{
    const s=fresh(),booking=s.bookings[0]!;
    expect(setDemoSlotOpen(s,'admin',booking.slot_id,false).ok).toBe(false);
    const cancelled=changed(cancelDemoBooking(s,'admin',booking.id,now));
    const closed=changed(setDemoSlotOpen(cancelled,'admin',booking.slot_id,false));
    expect(demoAvailable(closed,now).some(x=>x.id===booking.slot_id)).toBe(false);
  });
  it('не допускает пересекающиеся интервалы и время в прошлом',()=>{
    const s=fresh(),slot=s.slots[0]!;
    expect(addDemoSlot(s,'admin',slot.starts_at,'overlap',now).ok).toBe(false);
    expect(addDemoSlot(s,'admin',now.toISOString(),'past',now).ok).toBe(false);
    expect(addDemoSlot(s,'admin','2027-01-03T08:00:00Z','new-slot',now).ok).toBe(true);
  });
  it('не открывает прошедший закрытый слот',()=>{
    const s=fresh(),slot=s.slots[0]!;
    const closed=changed(setDemoSlotOpen(s,'admin',slot.id,false,now));
    const later=new Date(Date.parse(slot.ends_at)+1);
    expect(setDemoSlotOpen(closed,'admin',slot.id,true,later).ok).toBe(false);
    expect(setDemoSlotOpen(closed,'admin',slot.id,true,now).ok).toBe(true);
  });
  it('проверяет даты в МСК и фиксированную длину интервала',()=>{
    expect(parseMoscowDateTime('2026-12-24T10:00')).toBe('2026-12-24T07:00:00.000Z');
    expect(parseMoscowDateTime('2026-02-31T10:00')).toBeNull();
    expect(parseMoscowDateTime('2026-12-24T25:00')).toBeNull();
    expect(slotEnd('2026-12-24T07:00:00.000Z')).toBe('2026-12-24T08:30:00.000Z');
  });
  it('принимает только ожидаемые демоданные, а не произвольное содержимое storage',()=>{
    const s=fresh();
    expect(isDemoState(s)).toBe(true);
    expect(isDemoState({...s,bookings:[{...s.bookings[0]!,customer_email:'real@example.com'}]})).toBe(false);
    expect(isDemoState({services:[],slots:[],bookings:[{id:'bad'}]})).toBe(false);
  });
  it('отвергает закрытое время или отключённую услугу',()=>{
    const s=fresh(),slot=demoAvailable(s,now)[0]!;
    const closed=changed(setDemoSlotOpen(s,'admin',slot.id,false));
    expect(createDemoBooking(closed,'client-a',s.services[0]!.id,slot.id,'new',now).ok).toBe(false);
    const inactive={...s,services:s.services.map(x=>({...x,is_active:false}))};
    expect(createDemoBooking(inactive,'client-a',s.services[0]!.id,slot.id,'new',now).ok).toBe(false);
  });
});

describe('Slot: перенос записи и каталог',()=>{
  it('переносит существующую запись без смены id или стоимости и освобождает прежнее время',()=>{
    const s=fresh(),booking=s.bookings[0]!,target=demoAvailable(s,now)[0]!;
    const moved=changed(rescheduleDemoBooking(s,'client-a',booking.id,target.id,now));
    expect(moved.bookings).toHaveLength(2);
    expect(moved.bookings[0]).toEqual({...booking,slot_id:target.id});
    expect(demoAvailable(moved,now).map(x=>x.id)).toContain(booking.slot_id);
    expect(demoAvailable(moved,now).map(x=>x.id)).not.toContain(target.id);
  });
  it('не переносит чужую запись, прошедшую запись, закрытое и занятое время; не изменяет начальное состояние',()=>{
    const s=fresh(),copy=JSON.stringify(s),a=s.bookings[0]!,b=s.bookings[1]!,target=demoAvailable(s,now)[0]!;
    expect(rescheduleDemoBooking(s,'client-b',a.id,target.id,now).ok).toBe(false);
    expect(rescheduleDemoBooking(s,'client-a',a.id,b.slot_id,now).ok).toBe(false);
    expect(rescheduleDemoBooking(s,'client-a',a.id,a.slot_id,now).ok).toBe(false);
    expect(rescheduleDemoBooking(s,'client-a',a.id,target.id,new Date('2099-01-01')).ok).toBe(false);
    const closed=changed(setDemoSlotOpen(s,'admin',target.id,false,now));
    expect(rescheduleDemoBooking(closed,'client-a',a.id,target.id,now).ok).toBe(false);
    expect(JSON.stringify(s)).toBe(copy);
  });
  it('администратор переносит любую активную запись, но не отменённую',()=>{
    const s=fresh(),b=s.bookings[1]!,target=demoAvailable(s,now)[0]!;
    expect(rescheduleDemoBooking(s,'admin',b.id,target.id,now).ok).toBe(true);
    const cancelled=changed(cancelDemoBooking(s,'admin',b.id,now));
    expect(rescheduleDemoBooking(cancelled,'admin',b.id,target.id,now).ok).toBe(false);
  });
  it('сохраняет историю, запрещая отмену прошедшей записи даже администратору',()=>{
    const s=fresh(),b=s.bookings[0]!,later=new Date('2099-01-01');
    expect(cancelDemoBooking(s,'admin',b.id,later).ok).toBe(false);
    expect(cancelDemoBooking(s,'client-a',b.id,later).ok).toBe(false);
    expect(s.bookings[0]!.cancelled_at).toBe(null);
  });
  it('управляет услугами только от имени администратора, с валидацией и уникальным названием',()=>{
    const s=fresh(),service={id:'new-service',name:'  Укладка  ',price_kopecks:50000,duration_minutes:30,is_active:true};
    expect(upsertDemoService(s,'client-a',service).ok).toBe(false);
    expect(upsertDemoService(s,'admin',{...service,name:'  '}).ok).toBe(false);
    expect(upsertDemoService(s,'admin',{...service,duration_minutes:91}).ok).toBe(false);
    expect(upsertDemoService(s,'admin',{...service,price_kopecks:-1}).ok).toBe(false);
    expect(upsertDemoService(s,'admin',{...service,name:s.services[0]!.name}).ok).toBe(false);
    const next=changed(upsertDemoService(s,'admin',service));
    expect(next.services.at(-1)).toEqual({...service,name:'Укладка'});
    expect(next.bookings).toEqual(s.bookings);
  });
  it('сохраняет историческую стоимость даже при отключении услуги и позволяет перенос старой записи',()=>{
    const s=fresh(),booking=s.bookings[0]!,target=demoAvailable(s,now)[0]!;
    const legacy={...s,bookings:s.bookings.map(b=>({...b,service_name:undefined,service_price_kopecks:undefined,service_duration_minutes:undefined}))};
    expect(isDemoState(legacy)).toBe(true);
    const old=s.services[0]!;
    const changedCatalog=changed(upsertDemoService(legacy,'admin',{...old,name:'Новая услуга',price_kopecks:500000,duration_minutes:90,is_active:false}));
    expect(changedCatalog.bookings[0]!.service_price_kopecks).toBe(old.price_kopecks);
    expect(changedCatalog.bookings[0]!.service_name).toBe(old.name);
    expect(changedCatalog.bookings[0]!.service_duration_minutes).toBe(old.duration_minutes);
    expect(createDemoBooking(changedCatalog,'client-a',old.id,target.id,'new',now).ok).toBe(false);
    const moved=changed(rescheduleDemoBooking(changedCatalog,'client-a',booking.id,target.id,now));
    expect(moved.bookings[0]!.service_price_kopecks).toBe(old.price_kopecks);
  });
});
