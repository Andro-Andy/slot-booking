import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {type Session} from '@supabase/supabase-js';
import {writeStorage} from '../lib/storage';
import {rubles,isCalendarDate} from '../lib/format';
import {
  type Booking,type BookingData,type DemoRole,type DemoState,type ChangeResult,type Slot,type Service,
  DEMO_USERS,DEMO_STORAGE_KEY,SLOT_MINUTES,addDemoSlot,cancelDemoBooking,
  createDemoBooking,createDemoState,demoAvailable,fitsService,intervalLabel,
  isActiveBooking,isDemoState,isFutureSlot,localMoscowInput,moscowDate,parseMoscowDateTime,
  setDemoSlotOpen,slotEnd,timeLabel,visibleDemoBookings,rescheduleDemoBooking,upsertDemoService,
} from '../features/manicure/model';
import {type ManicureClient,emailRedirectUrl,fetchBookingData,getLiveClient,getLiveConfig,userMessage} from '../features/manicure/supabase';
import '../slot.css';

type Actions={
  book:(serviceId:string,slotId:string)=>Promise<void>;
  cancel:(id:string)=>Promise<void>;
  reschedule:(bookingId:string,slotId:string)=>Promise<void>;
  upsertService:(service:Service,create:boolean)=>Promise<void>;
  addSlot:(start:string)=>Promise<void>;
  setOpen:(slotId:string,open:boolean)=>Promise<void>;
  refresh:()=>Promise<void>;
};
type DashboardProps={data:BookingData;isAdmin:boolean;userId:string;userLabel:string;actions:Actions;demo:boolean};
type AdminView='calendar'|'records'|'services'|'schedule';
const dateOf=(slot:Slot)=>localMoscowInput(slot.starts_at).slice(0,10);
const dateObj=(value:string)=>new Date(value+'T12:00:00Z');
const prettyDate=(value:string)=>new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',timeZone:'UTC'}).format(dateObj(value));
const dayName=(value:string)=>new Intl.DateTimeFormat('ru-RU',{weekday:'short',timeZone:'UTC'}).format(dateObj(value));
function offsetDay(value:string,offset:number){const d=dateObj(value);d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);}
function weekOf(value:string){const d=dateObj(value);return offsetDay(value,-((d.getUTCDay()+6)%7));}
function weekDays(value:string){const start=weekOf(value);return Array.from({length:7},(_,i)=>offsetDay(start,i));}
function monthLabel(value:string){return new Intl.DateTimeFormat('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'}).format(dateObj(value));}
function bookName(booking:Booking,services:Service[]){return booking.service_name??services.find(s=>s.id===booking.service_id)?.name??'Услуга';}
function bookPrice(booking:Booking,services:Service[]){return booking.service_price_kopecks??services.find(s=>s.id===booking.service_id)?.price_kopecks;}
function bookDuration(booking:Booking,services:Service[]){return booking.service_duration_minutes??services.find(s=>s.id===booking.service_id)?.duration_minutes;}
function selectFirstDate(slots:Slot[]){return slots.find(s=>isFutureSlot(s))?dateOf(slots.find(s=>isFutureSlot(s))!):moscowDate();}
function Button({children,onClick,disabled=false,variant='secondary',type='button',...rest}:{
  children:ReactNode;onClick?:()=>void;disabled?:boolean;variant?:'primary'|'secondary'|'danger'|'ghost';type?:'button'|'submit';'aria-pressed'?:boolean;'aria-label'?:string
}){return <button className={'slot-button '+variant} onClick={onClick} disabled={disabled} type={type} {...rest}>{children}</button>;}
function Empty({children}:{children:ReactNode}){return <p className="slot-empty">{children}</p>;}
function DayPicker({date,setDate,choices,disabled=false}:{date:string;setDate:(date:string)=>void;choices?:Set<string>;disabled?:boolean}){
  // Keep the entire week visible. Date input provides an efficient way to reach later weeks.
  const days=weekDays(date);
  return <div className="slot-dates">
    <div className="slot-datehead"><strong>{monthLabel(date)}</strong><div><Button aria-label="Предыдущая неделя" disabled={disabled} onClick={()=>setDate(offsetDay(date,-7))}>‹</Button><Button aria-label="Следующая неделя" disabled={disabled} onClick={()=>setDate(offsetDay(date,7))}>›</Button></div></div>
    <div className="slot-days" aria-label="Дни недели">{days.map(x=><button type="button" className={'slot-day '+(x===date?'selected':'')} key={x} disabled={disabled} aria-pressed={x===date} aria-label={prettyDate(x)+(choices&&!choices.has(x)?', нет свободных окон':'')} onClick={()=>setDate(x)}><small>{dayName(x)}</small><b>{x.slice(-2)}</b><span className={choices?.has(x)?'dot':'dot blank'} aria-hidden="true"/></button>)}</div>
    <label className="slot-date-input">Перейти к дате<input type="date" value={date} disabled={disabled} onChange={e=>{if(isCalendarDate(e.target.value))setDate(e.target.value);}}/></label>
  </div>;
}
function TimePicker({slots,date,value,setValue,disabled=false}:{slots:Slot[];date:string;value:string;setValue:(id:string)=>void;disabled?:boolean}){
  const shown=slots.filter(s=>dateOf(s)===date).sort((a,b)=>a.starts_at.localeCompare(b.starts_at));
  if(!shown.length)return <Empty>На эту дату нет свободных окон. Выберите другой день или обновите расписание.</Empty>;
  return <div className="slot-times" aria-label="Свободное время (МСК)">{shown.map(s=><button key={s.id} type="button" disabled={disabled} className={'slot-time '+(s.id===value?'selected':'')} aria-pressed={s.id===value} aria-label={intervalLabel(s)} onClick={()=>setValue(s.id)}>{timeLabel(s.starts_at)}</button>)}</div>;
}

function BookingDashboard({data,isAdmin,userId,userLabel,actions,demo}:DashboardProps) {
  const [serviceId,setServiceId]=useState('');
  const [slotId,setSlotId]=useState('');
  const [date,setDate]=useState(()=>selectFirstDate(data.available));
  const [remove,setRemove]=useState<string|null>(null);
  const [move,setMove]=useState<string|null>(null);
  const [moveDate,setMoveDate]=useState(date);
  const [moveSlot,setMoveSlot]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [view,setView]=useState<AdminView>('calendar');
  const [clientView,setClientView]=useState<'new'|'records'>('new');
  const [startValue,setStartValue]=useState('');
  const [slotDate,setSlotDate]=useState(()=>selectFirstDate(data.slots));
  const [recordFilter,setRecordFilter]=useState<'all'|'upcoming'|'past'|'cancelled'>('all');
  const [search,setSearch]=useState('');
  const [serviceDraft,setServiceDraft]=useState<{id:string;name:string;price:string;duration:string;active:boolean}>({id:'',name:'',price:'',duration:'60',active:true});
  const selectedService=data.services.find(service=>service.id===serviceId&&service.is_active);
  const available=data.available.filter(slot=>selectedService&&isFutureSlot(slot)&&fitsService(slot,selectedService));
  const selectedSlot=available.find(slot=>slot.id===slotId&&dateOf(slot)===date);
  const visibleBookings=data.bookings.filter(b=>isAdmin||b.user_id===userId);
  const activeBySlot=new Map(visibleBookings.filter(isActiveBooking).map(b=>[b.slot_id,b]));
  const slotMap=new Map(data.slots.map(slot=>[slot.id,slot]));
  const today=moscowDate();
  const daySlots=data.slots.filter(s=>dateOf(s)===slotDate).sort((a,b)=>a.starts_at.localeCompare(b.starts_at));
  const scheduledToday=daySlots.filter(s=>activeBySlot.has(s.id));
  const freeToday=daySlots.filter(s=>s.is_open&&!activeBySlot.has(s.id)&&isFutureSlot(s));
  const totalToday=scheduledToday.reduce((sum,s)=>sum+(bookPrice(activeBySlot.get(s.id)!,data.services)??0),0);
  const matchingBookings=visibleBookings.filter(b=>{
    const slot=slotMap.get(b.slot_id);
    const active=isActiveBooking(b);
    const future=!!slot&&isFutureSlot(slot);
    const matches=recordFilter==='all'||(recordFilter==='cancelled'&&!active)||(recordFilter==='upcoming'&&active&&future)||(recordFilter==='past'&&active&&!future);
    return matches&&(!search.trim()||[bookName(b,data.services),isAdmin?b.customer_email:''].some(value=>value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())));
  }).sort((a,b)=>(slotMap.get(b.slot_id)?.starts_at??'').localeCompare(slotMap.get(a.slot_id)?.starts_at??''));
  const movingBooking=visibleBookings.find(b=>b.id===move&&isActiveBooking(b));
  const moveAvailable=movingBooking?data.available.filter(s=>isFutureSlot(s)&&s.id!==movingBooking.slot_id&&(bookDuration(movingBooking,data.services)??Infinity)<=SLOT_MINUTES):[];
  const validMove=moveAvailable.find(s=>s.id===moveSlot&&dateOf(s)===moveDate);
  async function run(action:()=>Promise<void>,success:string,refreshAfter=true){
    if(running.current)return;
    running.current=true;setBusy(true);setError('');setNotice('');
    try {await action();setNotice(success);}
    catch(err){setError(demo&&err instanceof Error?err.message:userMessage(err));}
    finally{if(refreshAfter){try{await actions.refresh();}catch(err){setError(old=>old||userMessage(err));}}setBusy(false);running.current=false;}
  }
  function submitBook(e:FormEvent){
    e.preventDefault();
    if(!selectedService||!selectedSlot){setError('Выберите услугу и свободное время.');return;}
    void run(async()=>{await actions.book(selectedService.id,selectedSlot.id);setSlotId('');setClientView('records');},'Запись успешно создана.');
  }
  function submitSlot(e:FormEvent){
    e.preventDefault();const start=parseMoscowDateTime(startValue);
    if(!start||Date.parse(start)<=Date.now()){setError('Введите дату и время в будущем (МСК).');return;}
    void run(async()=>{await actions.addSlot(start);setSlotDate(startValue.slice(0,10));setStartValue('');},'Время добавлено.');
  }
  function editService(service:Service){setServiceDraft({id:service.id,name:service.name,price:String(service.price_kopecks/100),duration:String(service.duration_minutes),active:service.is_active});}
  function resetService(){setServiceDraft({id:'',name:'',price:'',duration:'60',active:true});}
  function submitService(e:FormEvent){
    e.preventDefault();const priceText=serviceDraft.price.trim().replace(',','.');
    if(!/^\d{1,7}(\.\d{1,2})?$/.test(priceText)){setError('Введите корректную цену в рублях.');return;}
    const duration=Number(serviceDraft.duration);const price=Math.round(Number(priceText)*100);
    if(!serviceDraft.name.trim()||serviceDraft.name.trim().length>100||!Number.isSafeInteger(price)||price<0||price>100_000_000||!Number.isInteger(duration)||duration<1||duration>SLOT_MINUTES){setError('Укажите название до 100 символов, цену до 1 000 000 ₽ и длительность 1–90 минут.');return;}
    const create=!serviceDraft.id;
    void run(async()=>{await actions.upsertService({id:serviceDraft.id||crypto.randomUUID(),name:serviceDraft.name.trim(),price_kopecks:price,duration_minutes:duration,is_active:serviceDraft.active},create);resetService();},create?'Услуга добавлена.':'Услуга обновлена.');
  }
  function openMove(booking:Booking){setRemove(null);setMove(booking.id);setMoveSlot('');setMoveDate(selectFirstDate(data.available));}
  function changeView(next:AdminView){setView(next);setMove(null);setRemove(null);setNotice('');setError('');}
  function changeClientView(next:'new'|'records'){setClientView(next);setMove(null);setRemove(null);setNotice('');setError('');}
  function renderRecords(){
    return <section className="slot-panel">
      <div className="slot-sectionhead"><div><h2>{isAdmin?'Записи клиентов':'Мои записи'}</h2><p>{isAdmin?'Управляйте приёмами и их статусом':'Здесь только ваши записи'}</p></div><span className="slot-tag">{visibleBookings.length} записей</span></div>
      <div className="slot-filter"><label>Статус<select value={recordFilter} onChange={e=>setRecordFilter(e.target.value as typeof recordFilter)}><option value="all">Все записи</option><option value="upcoming">Предстоящие</option><option value="past">Прошедшие</option><option value="cancelled">Отменённые</option></select></label><label>Поиск<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder={isAdmin?'Услуга или email':'Название услуги'}/></label></div>
      {!matchingBookings.length?<Empty>Записей по выбранным условиям нет.</Empty>:<ul className="slot-list">{matchingBookings.map(b=>{
        const slot=slotMap.get(b.slot_id);const price=bookPrice(b,data.services);const active=isActiveBooking(b);const future=!!slot&&isFutureSlot(slot);
        return <li className="slot-record" key={b.id}>
          <div className="slot-record-top"><div><span className={'slot-status '+(!active?'cancelled':future?'active':'past')}>{!active?'Отменена':future?'Предстоящая':'Прошедшая'}</span><h3>{bookName(b,data.services)}</h3><p>{slot?intervalLabel(slot)+' (МСК)':'Время недоступно'}{price!==undefined?' · '+rubles(price/100):''}</p>{isAdmin&&<p className="slot-email">{b.customer_email}</p>}</div>
          {active&&future&&<div className="slot-actions"><Button disabled={busy} onClick={()=>openMove(b)}>Перенести</Button><Button disabled={busy} variant="danger" onClick={()=>{setMove(null);setRemove(b.id);}}>Отменить</Button></div>}</div>
          {remove===b.id&&<div className="slot-confirm" role="group" aria-label="Подтверждение отмены"><strong>Отменить эту запись?</strong><p>Освободится время для других клиентов.</p><div className="slot-actions"><Button variant="danger" disabled={busy} onClick={()=>void run(async()=>{await actions.cancel(b.id);setRemove(null);},'Запись отменена.')}>Да, отменить</Button><Button disabled={busy} onClick={()=>setRemove(null)}>Назад</Button></div></div>}
          {move===b.id&&<div className="slot-confirm"><h3>Перенос записи</h3><p>Старая запись останется, если новое время окажется занято.</p><DayPicker date={moveDate} setDate={d=>{setMoveDate(d);setMoveSlot('');}} choices={new Set(moveAvailable.map(dateOf))} disabled={busy}/><TimePicker slots={moveAvailable} date={moveDate} value={moveSlot} setValue={setMoveSlot} disabled={busy}/><div className="slot-actions"><Button variant="primary" disabled={busy||!validMove} onClick={()=>{if(validMove)void run(async()=>{await actions.reschedule(b.id,validMove.id);setMove(null);},'Запись перенесена.');}}>Подтвердить перенос</Button><Button disabled={busy} onClick={()=>setMove(null)}>Назад</Button></div></div>}
        </li>;
      })}</ul>}
    </section>;
  }
  function renderCalendar(){
    const days=weekDays(slotDate);
    const weekSlots=data.slots.filter(s=>days.includes(dateOf(s)));
    const times=[...new Set(weekSlots.map(s=>timeLabel(s.starts_at)))].sort();
    return <><div className="slot-stats"><div><small>Записи на день</small><strong>{scheduledToday.length}</strong><span>{prettyDate(slotDate)}</span></div><div><small>Свободные окна</small><strong>{freeToday.length}</strong><span>Доступны для записи</span></div><div><small>Сумма по записям</small><strong>{rubles(totalToday/100)}</strong><span>Плановая, не оплата</span></div></div>
      <section className="slot-panel"><div className="slot-sectionhead"><div><h2>Календарь</h2><p>{prettyDate(days[0]!)} — {prettyDate(days[6]!)} · МСК</p></div><div className="slot-actions"><Button variant="primary" onClick={()=>changeView('schedule')}>+ Добавить время</Button><Button aria-label="Предыдущая неделя" onClick={()=>setSlotDate(offsetDay(slotDate,-7))}>‹</Button><Button onClick={()=>setSlotDate(today)}>Сегодня</Button><Button aria-label="Следующая неделя" onClick={()=>setSlotDate(offsetDay(slotDate,7))}>›</Button></div></div>
        <div className="slot-week"><table className="slot-calendar"><caption className="slot-sr">Календарь приёмов на неделю (МСК)</caption><thead><tr><th scope="col">МСК</th>{days.map(d=><th key={d} scope="col" className={d===slotDate?'selected':''}><button type="button" aria-pressed={d===slotDate} aria-label={prettyDate(d)} onClick={()=>setSlotDate(d)}><small>{dayName(d)}</small><b>{d.slice(-2)}</b></button></th>)}</tr></thead><tbody>{times.map(t=><tr key={t}><th scope="row">{t}</th>{days.map(d=>{
          const slot=weekSlots.find(s=>dateOf(s)===d&&timeLabel(s.starts_at)===t);
          const booking=slot?activeBySlot.get(slot.id):undefined;
          return <td key={d}>{slot&&<div className={'slot-event '+(booking?'booked':slot.is_open&&isFutureSlot(slot)?'free':'closed')}><b>{booking?bookName(booking,data.services):slot.is_open&&isFutureSlot(slot)?'Свободно':'Недоступно'}</b>{booking&&<small>{booking.customer_email}</small>}</div>}</td>;
        })}</tr>)}</tbody></table>
        {!times.length&&<Empty>На эту неделю расписание не задано. Добавьте окна в разделе «Расписание».</Empty>}</div>
        <div className="slot-mobile-agenda"><DayPicker date={slotDate} setDate={setSlotDate}/><DayAgenda daySlots={daySlots} activeBySlot={activeBySlot} services={data.services}/></div>
        <div className="slot-legend"><span><i className="booked"/> Запись</span><span><i className="free"/> Свободное окно</span><span><i className="closed"/> Недоступно</span></div>
      </section></>;
  }
  const parsedStart=parseMoscowDateTime(startValue);
  return <>
    <div className="slot-content">
      {isAdmin?<aside className="slot-sidebar"><div><small>РАБОЧЕЕ ПРОСТРАНСТВО</small><nav aria-label="Кабинет мастера">{([['calendar','▦','Календарь'],['records','◷','Записи'],['services','◇','Услуги'],['schedule','☰','Расписание']] as const).map(([v,i,l])=><button type="button" className={view===v?'active':''} key={v} onClick={()=>changeView(v)} aria-current={view===v?'page':undefined}><span aria-hidden="true">{i}</span>{l}</button>)}</nav></div><div className="slot-profile"><span className="slot-avatar">М</span><div><b>Мастер</b><small>{userLabel}</small></div></div></aside>:null}
      <div className="slot-main">
        <div className="slot-topline"><div><div className="slot-kicker">{isAdmin?'КАБИНЕТ МАСТЕРА':'ОНЛАЙН-ЗАПИСЬ'}</div><h1>{isAdmin?({calendar:'Календарь',records:'Записи',services:'Каталог услуг',schedule:'Расписание'}[view]):'Время для себя.'}</h1><p>{isAdmin?'Управление записью и свободным временем':'Выберите услугу, день и удобное время.'}</p></div><Button disabled={busy} onClick={()=>void run(actions.refresh,'Данные обновлены.',false)}>↻ Обновить</Button></div>
        {!isAdmin&&<div className="slot-tabs"><Button variant={clientView==='new'?'primary':'secondary'} aria-pressed={clientView==='new'} onClick={()=>changeClientView('new')}>Новая запись</Button><Button variant={clientView==='records'?'primary':'secondary'} aria-pressed={clientView==='records'} onClick={()=>changeClientView('records')}>Мои записи ({visibleBookings.filter(isActiveBooking).length})</Button><span className="slot-user">{userLabel}</span></div>}
        <div aria-live="polite" className="slot-feedback">{notice&&<p className="slot-notice">{notice}</p>}{error&&<p className="slot-error" role="alert">{error}</p>}{busy&&<p className="slot-progress" role="status">Выполняется запрос…</p>}</div>
        {!isAdmin&&clientView==='new'&&<section className="slot-panel slot-booking"><form onSubmit={submitBook} noValidate>
          <div className="slot-step"><span>01</span><h2>Выберите услугу</h2></div>
          {data.services.some(s=>s.is_active)?<div className="slot-services" role="group" aria-label="Услуги">{data.services.filter(s=>s.is_active).map(s=><label key={s.id} className={'slot-service '+(serviceId===s.id?'selected':'')}><input type="radio" name="service" checked={serviceId===s.id} disabled={busy} onChange={()=>{setServiceId(s.id);setSlotId('');const next=data.available.filter(x=>fitsService(x,s)&&isFutureSlot(x));if(next.length&&!next.some(x=>dateOf(x)===date))setDate(selectFirstDate(next));}}/><div><strong>{s.name}</strong><small>{s.duration_minutes} мин</small></div><b>{rubles(s.price_kopecks/100)}</b></label>)}</div>:<Empty>Пока нет доступных услуг.</Empty>}
          <div className="slot-step"><span>02</span><h2>Дата и время (МСК)</h2></div>
          <DayPicker date={date} setDate={d=>{setDate(d);setSlotId('');}} choices={new Set(available.map(dateOf))} disabled={busy||!selectedService}/>
          {!selectedService?<Empty>Сначала выберите услугу.</Empty>:<TimePicker slots={available} date={date} value={slotId} setValue={setSlotId} disabled={busy}/>}
          <div className="slot-book-total"><div><small>Итого</small><strong>{selectedService?rubles(selectedService.price_kopecks/100):'—'}</strong>{selectedSlot&&<small>{intervalLabel(selectedSlot)}</small>}</div><Button type="submit" variant="primary" disabled={busy||!selectedSlot||!selectedService}>Записаться →</Button></div>
          <p className="slot-hint">Окна по {SLOT_MINUTES} минут. Свободное время проверяется при подтверждении.</p>
        </form></section>}
        {(!isAdmin&&clientView==='records'||isAdmin&&view==='records')&&renderRecords()}
        {isAdmin&&view==='calendar'&&renderCalendar()}
        {isAdmin&&view==='services'&&<section className="slot-panel"><div className="slot-sectionhead"><div><h2>Услуги</h2><p>Управление ценами, длительностью и доступностью.</p></div><span className="slot-tag">{data.services.length} услуг</span></div>
          <form onSubmit={submitService} className="slot-service-form" noValidate><h3>{serviceDraft.id?'Редактировать услугу':'Новая услуга'}</h3><label>Название<input value={serviceDraft.name} maxLength={100} onChange={e=>setServiceDraft({...serviceDraft,name:e.target.value})} required/></label><div className="slot-fields"><label>Цена (₽)<input inputMode="decimal" value={serviceDraft.price} onChange={e=>setServiceDraft({...serviceDraft,price:e.target.value})} required/></label><label>Длительность (мин)<input type="number" min={1} max={SLOT_MINUTES} value={serviceDraft.duration} onChange={e=>setServiceDraft({...serviceDraft,duration:e.target.value})} required/></label></div><label className="slot-check"><input type="checkbox" checked={serviceDraft.active} onChange={e=>setServiceDraft({...serviceDraft,active:e.target.checked})}/> Доступна для записи</label><div className="slot-actions"><Button variant="primary" type="submit" disabled={busy}>{serviceDraft.id?'Сохранить изменения':'Добавить услугу'}</Button>{serviceDraft.id&&<Button disabled={busy} onClick={resetService}>Отмена</Button>}</div></form>
          {!data.services.length?<Empty>Добавьте первую услугу.</Empty>:<ul className="slot-list">{data.services.map(s=><li className="slot-row" key={s.id}><div><strong>{s.name}</strong><p>{rubles(s.price_kopecks/100)} · {s.duration_minutes} мин</p><span className={'slot-status '+(s.is_active?'active':'cancelled')}>{s.is_active?'Доступна':'Скрыта'}</span></div><Button disabled={busy} onClick={()=>editService(s)} aria-label={'Редактировать '+s.name}>Редактировать</Button></li>)}</ul>}
        </section>}
        {isAdmin&&view==='schedule'&&<section className="slot-panel"><div className="slot-sectionhead"><div><h2>Расписание мастера</h2><p>Окна по {SLOT_MINUTES} минут. Занятое время можно закрыть после отмены записи.</p></div></div>
          <form className="slot-inline-form" onSubmit={submitSlot}><label>Начало нового интервала (МСК)<input type="datetime-local" value={startValue} onChange={e=>setStartValue(e.target.value)} required/></label>{parsedStart&&<p>Окончание: {timeLabel(slotEnd(parsedStart))} МСК</p>}<Button type="submit" variant="primary" disabled={busy||!parsedStart}>+ Добавить время</Button></form>
          <DayPicker date={slotDate} setDate={setSlotDate} disabled={busy}/>
          {!daySlots.length?<Empty>На выбранную дату нет окон.</Empty>:<ul className="slot-list">{daySlots.map(s=><li key={s.id} className="slot-row"><div><strong>{timeLabel(s.starts_at)}–{timeLabel(s.ends_at)}</strong><p>{activeBySlot.has(s.id)?'Занято':s.is_open&&isFutureSlot(s)?'Открыто':'Недоступно'}</p></div><Button disabled={busy||activeBySlot.has(s.id)||(!s.is_open&&!isFutureSlot(s))} onClick={()=>void run(()=>actions.setOpen(s.id,!s.is_open),s.is_open?'Время закрыто.':'Время открыто.')}>{s.is_open?'Закрыть':'Открыть'}</Button></li>)}</ul>}
        </section>}
      </div>
    </div>
    {demo&&<p className="slot-footnote">Демо-данные хранятся только в вашем браузере.</p>}
  </>;
}
function DayAgenda({daySlots,activeBySlot,services}:{daySlots:Slot[];activeBySlot:Map<string,Booking>;services:Service[]}){
 return daySlots.length?<ul className="slot-list">{daySlots.map(s=>{const b=activeBySlot.get(s.id);return <li key={s.id} className="slot-row"><div><strong>{timeLabel(s.starts_at)} · {b?bookName(b,services):s.is_open&&isFutureSlot(s)?'Свободно':'Недоступно'}</strong>{b&&<p className="slot-email">{b.customer_email}</p>}</div><span className={'slot-status '+(b?'active':s.is_open&&isFutureSlot(s)?'past':'cancelled')}>{b?'Запись':s.is_open&&isFutureSlot(s)?'Свободно':'Закрыто'}</span></li>;})}</ul>:<Empty>На этот день расписание не задано.</Empty>;
}

function readDemo(fallback:DemoState):{state:DemoState;problem:string}{
  try{const raw=localStorage.getItem(DEMO_STORAGE_KEY);
    if(raw===null)return {state:fallback,problem:''};
    let value:unknown;try{value=JSON.parse(raw);}catch{return {state:fallback,problem:'Формат сохранённых демоданных не распознан. Исходные данные не изменены; для нового демо можно выполнить явный сброс.'};}
    if(!isDemoState(value))return {state:fallback,problem:'Формат сохранённых демоданных не распознан. Исходные данные не изменены; для нового демо можно выполнить явный сброс.'};
    return {state:value,problem:''};
  }catch{return {state:fallback,problem:'Хранилище недоступно: данные сохраняются только до перезагрузки.'};}
}
function DemoMode(){
  const [role,setRole]=useState<DemoRole>('client-a');
  const [initial]=useState(()=>readDemo(createDemoState()));
  const [state,setState]=useState(initial.state);
  const current=useRef(state);
  const blocked=useRef(!!initial.problem);
  const [storageProblem,setStorageProblem]=useState(initial.problem);
  const [reset,setReset]=useState(false);
  const [resetVersion,setResetVersion]=useState(0);
  function refreshDemo(){
    const next=readDemo(current.current);
    blocked.current=!!next.problem;
    setStorageProblem(next.problem);
    current.current=next.state;setState(next.state);
  }
  useEffect(()=>{
    const sync=(e:StorageEvent)=>{if(e.key===DEMO_STORAGE_KEY)refreshDemo();};
    window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync);
  },[]);
  const commit=(next:DemoState,explicitReset=false)=>{
    current.current=next;setState(next);
    if(explicitReset||!blocked.current){
      const ok=writeStorage(DEMO_STORAGE_KEY,next);
      blocked.current=!ok;setStorageProblem(ok?'':'Хранилище недоступно: данные сохраняются только до перезагрузки.');
    }
  };
  function mutate(change:(value:DemoState)=>ChangeResult){
    const read=blocked.current?{state:current.current,problem:storageProblem}:readDemo(current.current);
    if(read.problem){blocked.current=true;setStorageProblem(read.problem);}
    const result=change(read.state);
    if(!result.ok)throw new Error(result.message);
    commit(result.state);
  }
  const user=DEMO_USERS[role];
  const actions:Actions={
    book:async(serviceId,slotId)=>mutate(s=>createDemoBooking(s,role,serviceId,slotId,crypto.randomUUID())),
    cancel:async(id)=>mutate(s=>cancelDemoBooking(s,role,id)),
    reschedule:async(id,slotId)=>mutate(s=>rescheduleDemoBooking(s,role,id,slotId)),
    upsertService:async(service)=>mutate(s=>upsertDemoService(s,role,service)),
    addSlot:async(start)=>mutate(s=>addDemoSlot(s,role,start,crypto.randomUUID())),
    setOpen:async(id,open)=>mutate(s=>setDemoSlotOpen(s,role,id,open)),
    refresh:async()=>{if(!blocked.current)refreshDemo();},
  };
  return <>
    <section className="slot-demo"><div><span className="slot-tag">Безопасное демо</span><p>Вымышленные данные, без запросов к Supabase. Демо-роли не дают прав в реальном кабинете.</p></div><div className="slot-actions" aria-label="Роль демо">{(Object.keys(DEMO_USERS) as DemoRole[]).map(r=><Button variant={r===role?'primary':'secondary'} aria-pressed={r===role} key={r} onClick={()=>{setRole(r);setReset(false);}}>{DEMO_USERS[r].name}</Button>)}</div><div className="slot-actions">{reset?<><span>Сбросить записи и услуги демо?</span><Button variant="danger" onClick={()=>{commit(createDemoState(),true);setRole('client-a');setReset(false);setResetVersion(v=>v+1);}}>Да, сбросить</Button><Button onClick={()=>setReset(false)}>Нет</Button></>:<Button variant="ghost" onClick={()=>setReset(true)}>Сбросить демоданные</Button>}</div>
      {storageProblem&&<p className="slot-error" role="alert">{storageProblem}</p>}
    </section>
    <BookingDashboard key={role+':'+resetVersion} demo isAdmin={user.isAdmin} userId={user.id} userLabel={user.name} data={{...state,bookings:visibleDemoBookings(state,role),available:demoAvailable(state)}} actions={actions}/>
  </>;
}

function AuthForm({client}:{client:ManicureClient}){
  const [signup,setSignup]=useState(false);
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setError('');setNotice('');
    const address=email.trim();
    if(!address||!password){setError('Введите email и пароль.');return;}
    if(signup&&password.length<8){setError('Пароль должен содержать не менее 8 символов.');return;}
    setBusy(true);
    try{
      if(signup){
        const {data,error}=await client.auth.signUp({email:address,password,options:{emailRedirectTo:emailRedirectUrl()}});
        if(error)throw error;
        if(!data.session)setNotice('Проверьте почту и подтвердите email в этом же браузере, затем вернитесь к входу.');
      }else{
        const {error}=await client.auth.signInWithPassword({email:address,password});
        if(error)throw error;
      }
    }catch(err){setError(userMessage(err));}finally{setPassword('');setBusy(false);}
  }
  return <section className="slot-panel slot-auth">
    <div className="slot-step"><span>•</span><h2>{signup?'Регистрация':'Вход'}</h2></div>
    <p>{signup?'Создайте аккаунт и подтвердите электронную почту.':'Войдите, чтобы создать, просмотреть, перенести или отменить свою запись.'}</p>
    <form onSubmit={submit} className="slot-form">
      <label>Email<input type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label>
      <label>Пароль<input type="password" autoComplete={signup?'new-password':'current-password'} required minLength={signup?8:undefined} value={password} onChange={e=>setPassword(e.target.value)}/></label>
      {notice&&<p role="status" className="slot-notice">{notice}</p>}
      {error&&<p role="alert" className="slot-error">{error}</p>}
      <div className="slot-actions"><Button type="submit" variant="primary" disabled={busy}>{busy?'Подождите…':signup?'Зарегистрироваться':'Войти'}</Button><Button disabled={busy} onClick={()=>{setSignup(v=>!v);setPassword('');setError('');setNotice('');}}>{signup?'Уже есть аккаунт':'Создать аккаунт'}</Button></div>
    </form>
  </section>;
}
function LiveDashboard({client,session}:{client:ManicureClient;session:Session}){
  const [data,setData]=useState<(BookingData&{isAdmin:boolean})|null>(null);
  const [initialError,setInitialError]=useState('');
  const [loading,setLoading]=useState(true);
  const requestId=useRef(0);
  async function refresh(){
    const seq=++requestId.current;
    try{
      const next=await fetchBookingData(client);
      if(seq===requestId.current){setData(next);setInitialError('');}
    }catch(err){if(seq===requestId.current){setInitialError(userMessage(err));const code=typeof err==='object'&&err!==null&&'code' in err?String(err.code):'';if(['42501','PGRST301','PGRST302'].includes(code))setData(null);}throw err;}
    finally{if(seq===requestId.current)setLoading(false);}
  }
  useEffect(()=>{
    void refresh().catch(()=>{});
    const sync=()=>{if(!document.hidden)void refresh().catch(()=>{});};
    const interval=window.setInterval(sync,30000);
    window.addEventListener('focus',sync);
    return()=>{requestId.current++;clearInterval(interval);window.removeEventListener('focus',sync);};
  },[client,session.user.id]);
  const actions:Actions={
    book:async(serviceId,slotId)=>{const{error}=await client.rpc('manicure_book',{p_service_id:serviceId,p_slot_id:slotId});if(error)throw error;},
    cancel:async(id)=>{const{data,error}=await client.rpc('manicure_cancel',{p_booking_id:id});if(error)throw error;if(data!==true)throw {code:'P0001'};},
    reschedule:async(id,slotId)=>{const{data,error}=await client.rpc('manicure_reschedule',{p_booking_id:id,p_slot_id:slotId});if(error)throw error;if(data!==true)throw {code:'P0001'};},
    upsertService:async(service,create)=>{const{error}=await client.rpc('manicure_admin_upsert_service',{p_service_id:create?null:service.id,p_name:service.name,p_price_kopecks:service.price_kopecks,p_duration_minutes:service.duration_minutes,p_is_active:service.is_active});if(error)throw error;},
    addSlot:async(start)=>{const{error}=await client.rpc('manicure_admin_add_slot',{p_starts_at:start,p_ends_at:slotEnd(start)});if(error)throw error;},
    setOpen:async(id,open)=>{const{data,error}=await client.rpc('manicure_admin_set_slot_open',{p_slot_id:id,p_is_open:open});if(error)throw error;if(data!==true)throw {code:'P0001'};},
    refresh
  };
  if(loading&&!data)return <section className="slot-panel"><p role="status">Загрузка записей и расписания…</p></section>;
  if(!data)return <section className="slot-panel"><p className="slot-error" role="alert">{initialError||'Данные недоступны.'}</p><Button onClick={()=>{setLoading(true);void refresh().catch(()=>{});}}>Повторить запрос</Button></section>;
  return <>{initialError&&<p className="slot-error" role="alert">Не удалось обновить данные. Показано последнее загруженное расписание. {initialError}</p>}<BookingDashboard data={data} isAdmin={data.isAdmin} userId={session.user.id} userLabel={session.user.email??'Ваш аккаунт'} actions={actions} demo={false}/></>;
}
function LiveMode(){
  const config=getLiveConfig();
  const client=config?getLiveClient(config):null;
  const [session,setSession]=useState<Session|null>(null);
  const [ready,setReady]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    if(!client)return;
    let active=true;let received=false;
    const visibility=()=>{if(document.hidden)void client.auth.stopAutoRefresh();else void client.auth.startAutoRefresh();};
    visibility();document.addEventListener('visibilitychange',visibility);
    const {data:{subscription}}=client.auth.onAuthStateChange((_event,next)=>{if(active){received=true;setSession(next);setReady(true);}});
    void client.auth.getSession().then(({data,error})=>{if(active&&!received){if(error)setError(userMessage(error));setSession(data.session);setReady(true);}}).catch(err=>{if(active&&!received){setError(userMessage(err));setReady(true);}});
    return()=>{active=false;subscription.unsubscribe();document.removeEventListener('visibilitychange',visibility);void client.auth.stopAutoRefresh();};
  },[client]);
  if(!client)return <section className="slot-panel"><h2>Подключение Supabase</h2><p>Реальный кабинет пока не подключён. Для него настройте базу, Auth и публичные переменные окружения по инструкции в README. Демо доступно без подключения.</p></section>;
  async function signOut(){
    if(!client)return;setBusy(true);setError('');
    try{const{error}=await client.auth.signOut({scope:'local'});if(error)throw error;setSession(null);}catch(err){setError(userMessage(err));}finally{setBusy(false);}
  }
  return <>
    <section className="slot-demo"><div><span className="slot-tag">Реальный кабинет · Supabase</span><p>Роль и права проверяет база. Все даты и время — МСК.</p></div>{session&&<Button disabled={busy} onClick={()=>void signOut()}>{busy?'Подождите…':'Выйти'}</Button>}{error&&<p role="alert" className="slot-error">{error}</p>}</section>
    {!ready?<section className="slot-panel"><p role="status">Проверяем сессию…</p></section>:session?<LiveDashboard key={session.user.id} client={client} session={session}/>:<AuthForm client={client}/>}
  </>;
}
export default function Manicure(){
  const [mode,setMode]=useState<'demo'|'live'>(()=>new URLSearchParams(location.search).has('code')?'live':'demo');
  const configured=!!getLiveConfig();
  return <div className="slot-app"><header className="slot-header"><div><span className="slot-brand">Slot<i>.</i></span><small>ОНЛАЙН-ЗАПИСЬ</small></div><div className="slot-header-actions" aria-label="Режим работы"><Button variant={mode==='demo'?'primary':'secondary'} aria-pressed={mode==='demo'} onClick={()=>setMode('demo')}>Демо</Button><Button variant={mode==='live'?'primary':'secondary'} aria-pressed={mode==='live'} onClick={()=>setMode('live')}>Реальный кабинет</Button></div></header>
    <main className="slot-body">
    {!configured&&mode==='demo'&&<p className="slot-hint slot-modehint">Демо работает без аккаунта. Реальный кабинет требует настройки Supabase.</p>}
    {mode==='demo'?<DemoMode/>:<LiveMode/>}
    </main>
    <footer className="slot-footer"><span>Slot · сервис для частного мастера</span><span>Все даты и время — МСК</span></footer>
  </div>;
}
