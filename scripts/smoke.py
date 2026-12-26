from playwright.sync_api import sync_playwright
from pathlib import Path
from os import environ
from datetime import datetime, timedelta, timezone
import sys
URL=environ.get('SLOT_TEST_URL','http://127.0.0.1:8768/').rstrip('/')+'/'
if not URL.startswith(('http://127.0.0.1:', 'http://localhost:')):
 raise RuntimeError('Smoke test is for a local fictional demo, not a deployed service')
output=Path(environ['SLOT_SCREENSHOTS']) if 'SLOT_SCREENSHOTS' in environ else None
if output: output.mkdir(parents=True,exist_ok=True)
K='andro-slot-fictional-demo-v1'
with sync_playwright() as p:
 opts={'executable_path':environ['CHROMIUM_PATH'],'args':['--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-zygote']} if 'CHROMIUM_PATH' in environ else {}
 b=p.chromium.launch(**opts)
 for width in [360,768,1440,1920]:
  context=b.new_context(viewport={'width':width,'height':1000},reduced_motion='reduce')
  page=context.new_page();page.set_default_timeout(10000);errors=[];external=[];page.on('pageerror',lambda e: errors.append(str(e)));page.on('request',lambda r: external.append(r.url) if not r.url.startswith(URL) and not r.url.startswith('data:') else None)
  page.goto(URL)
  assert page.get_by_role('heading',name='Время для себя.').is_visible()
  assert not page.evaluate('document.documentElement.scrollWidth>innerWidth')
  page.locator('.slot-service').nth(1).click(); page.locator('.slot-time').first.click()
  if width==360 and output: page.screenshot(path=str(output/'slot-client-mobile.png'),full_page=True)
  page.get_by_role('button',name='Записаться →').click();page.get_by_text('Запись успешно создана.',exact=True).wait_for()
  state=lambda: page.evaluate('(k)=>JSON.parse(localStorage.getItem(k))',K)
  data=state(); booking=data['bookings'][-1];assert len(data['bookings'])==3;bid=booking['id'];first_slot=booking['slot_id']
  page.get_by_role('button',name='Клиент B',exact=True).click();page.get_by_role('button',name='Мои записи (1)').click();assert page.locator('.slot-record').count()==1
  page.get_by_role('button',name='Новая запись',exact=True).click();page.locator('.slot-service').first.click();occupied=next(s for s in data['slots'] if s['id']==first_slot)['starts_at'];hour=(datetime.fromisoformat(occupied.replace('Z','+00:00'))+timedelta(hours=3)).strftime('%H:%M');assert page.locator('.slot-time').filter(has_text=hour).count()==0
  page.get_by_role('button',name='Клиент A',exact=True).click();page.get_by_role('button',name='Мои записи (2)').click()
  # find newly-created record (list sorted by creation time)
  row=page.locator('.slot-record').filter(has=page.get_by_role('heading',name='Маникюр с покрытием',exact=True))
  row.get_by_role('button',name='Перенести').click();row.locator('.slot-time').first.click();row.get_by_role('button',name='Подтвердить перенос').click();page.get_by_text('Запись перенесена.',exact=True).wait_for()
  moved=next(x for x in state()['bookings'] if x['id']==bid);assert moved['slot_id']!=first_slot
  row=page.locator('.slot-record').filter(has=page.get_by_role('heading',name='Маникюр с покрытием',exact=True));row.get_by_role('button',name='Отменить',exact=True).click();row.get_by_role('button',name='Да, отменить').click();page.get_by_text('Запись отменена.',exact=True).wait_for();assert next(x for x in state()['bookings'] if x['id']==bid)['cancelled_at']
  page.get_by_role('button',name='Администратор',exact=True).click();assert page.get_by_role('heading',name='Календарь',exact=True).first.is_visible();assert not page.evaluate('document.documentElement.scrollWidth>innerWidth')
  if width==1440 and output: page.screenshot(path=str(output/'slot-admin-desktop.png'),full_page=True)
  page.get_by_role('navigation',name='Кабинет мастера').get_by_role('button',name='Услуги').click();page.get_by_label('Название').fill('Новая услуга (тест)');page.get_by_label('Цена (₽)').fill('1234,56');page.get_by_label('Длительность (мин)').fill('45');page.get_by_role('button',name='Добавить услугу').click();page.get_by_text('Услуга добавлена.',exact=True).wait_for();assert any(s['name']=='Новая услуга (тест)' and s['price_kopecks']==123456 for s in state()['services'])
  page.get_by_role('button',name='Редактировать Новая услуга (тест)').click();page.get_by_label('Доступна для записи').uncheck();page.get_by_role('button',name='Сохранить изменения').click();page.get_by_text('Услуга обновлена.',exact=True).wait_for();assert not next(s for s in state()['services'] if s['name']=='Новая услуга (тест)')['is_active']
  page.get_by_role('navigation',name='Кабинет мастера').get_by_role('button',name='Расписание').click();future=(datetime.now(timezone.utc)+timedelta(days=12,hours=3)).date().isoformat()+'T09:00';page.get_by_label('Начало нового интервала (МСК)').fill(future);page.get_by_role('button',name='+ Добавить время').click();page.get_by_text('Время добавлено.',exact=True).wait_for();last=next(x for x in state()['slots'] if x['starts_at'].startswith(future[:10]+'T06:00'))
  page.get_by_role('button',name='Закрыть',exact=True).first.click();page.get_by_text('Время закрыто.',exact=True).wait_for();assert not next(x for x in state()['slots'] if x['id']==last['id'])['is_open']
  page.get_by_role('button',name='Открыть',exact=True).first.click();page.get_by_text('Время открыто.',exact=True).wait_for();assert next(x for x in state()['slots'] if x['id']==last['id'])['is_open']
  page.reload();assert any(s['name']=='Новая услуга (тест)' for s in state()['services']);assert not page.evaluate('document.documentElement.scrollWidth>innerWidth');assert not errors,errors;assert not external,external
  page.get_by_role('button',name='Реальный кабинет',exact=True).click();page.get_by_role('heading',name='Подключение Supabase').wait_for()
  print(f'{width}px PASS booking, role isolation, occupied slot hidden, transfer, cancel, admin services, slot add/close/open, reload, no JS errors, no external requests, missing config notice',flush=True)
  context.close()
 # Corrupted previously saved demo is preserved until user explicitly resets.
 ctx=b.new_context(viewport={'width':360,'height':900});page=ctx.new_page();page.set_default_timeout(10000);page.goto(URL)
 raw='{invalid-slot-data';page.evaluate('(data)=>localStorage.setItem(data.key,data.raw)',{'key':K,'raw':raw});page.reload();page.get_by_text('Формат сохранённых демоданных не распознан.',exact=False).wait_for()
 page.locator('.slot-service').first.click();page.locator('.slot-time').first.click();page.get_by_role('button',name='Записаться →').click();page.get_by_text('Запись успешно создана.',exact=True).wait_for();assert page.evaluate('(k)=>localStorage.getItem(k)',K)==raw
 page.get_by_role('button',name='Сбросить демоданные').click();page.get_by_role('button',name='Да, сбросить').click();assert page.evaluate('(k)=>localStorage.getItem(k)',K)!=raw;page.get_by_role('heading',name='Время для себя.').wait_for();print('Corrupted storage preservation and confirmed reset PASS',flush=True);ctx.close()
 b.close()
