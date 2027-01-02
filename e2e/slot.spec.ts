import {test, expect} from '@playwright/test';

test('client can book, reschedule and cancel without affecting other profiles', async ({page})=>{
  // Freeze only Date; actual Playwright timers remain active. Fresh context uses demo data.
  await page.clock.setFixedTime(new Date('2027-01-02T07:00:00Z'));
  await page.goto('/');
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByText('Безопасное демо')).toBeVisible();
  await page.getByRole('radio',{name:/Классический маникюр/}).check();
  const free=page.locator('.slot-times button');
  await expect(free.first()).toBeVisible();
  const original=await free.first().getAttribute('aria-label');
  await free.first().click();
  await page.getByRole('button',{name:/Записаться/}).click();
  await expect(page.getByText('Запись успешно создана.')).toBeVisible();
  const created=page.locator('.slot-record').filter({hasText:original!});
  await expect(created).toHaveCount(1);
  await created.getByRole('button',{name:'Перенести'}).click();
  await expect(created.getByRole('heading',{name:'Перенос записи'})).toBeVisible();
  const next=created.locator('.slot-times button').first();
  await expect(next).toBeVisible();
  const moved=await next.getAttribute('aria-label');
  await next.click();
  await created.getByRole('button',{name:'Подтвердить перенос'}).click();
  await expect(page.getByText('Запись перенесена.')).toBeVisible();
  const rescheduled=page.locator('.slot-record').filter({hasText:moved!});
  await expect(rescheduled).toHaveCount(1);
  await rescheduled.getByRole('button',{name:'Отменить'}).click();
  await rescheduled.getByRole('button',{name:'Да, отменить'}).click();
  await expect(page.getByText('Запись отменена.')).toBeVisible();
  await expect(rescheduled.getByText('Отменена',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Клиент B',exact:true}).click();
  await page.getByRole('button',{name:/Мои записи/}).click();
  await expect(page.locator('.slot-record').filter({hasText:moved!})).toHaveCount(0);
});

test('administrator can open the calendar and manage services',async ({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Администратор',exact:true}).click();
  await expect(page.getByRole('navigation',{name:'Кабинет мастера'})).toBeVisible();
  await page.getByRole('button',{name:/Услуги/}).click();
  await page.getByRole('textbox',{name:'Название'}).fill('E2E Demo Service');
  await page.getByLabel('Цена (₽)').fill('900');
  await page.getByLabel('Длительность (мин)').fill('45');
  await page.getByRole('button',{name:'Добавить услугу'}).click();
  await expect(page.getByText('E2E Demo Service',{exact:true})).toBeVisible();
});
