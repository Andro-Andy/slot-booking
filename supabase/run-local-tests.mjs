// Run PostgreSQL security tests in a temporary in-memory PGlite instance.
// This models Supabase roles and verified JWT claims; no external service or real user access.
// Install @electric-sql/pglite into an isolated folder and pass the module's dist/index.js.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const moduleSpecifier = process.argv[2] ? pathToFileURL(process.argv[2]).href : '@electric-sql/pglite';
const { PGlite } = await import(moduleSpecifier);
const db = new PGlite();
const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
const tests = await readFile(new URL('./security.test.sql', import.meta.url), 'utf8');
const migration = await readFile(new URL('./migrations/20261225_slot_upgrade.sql', import.meta.url), 'utf8');
const slotTests = await readFile(new URL('./slot-security.test.sql', import.meta.url), 'utf8');
try {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(auth.jwt()->>'sub','')::uuid;
    $$;
    grant usage on schema auth to anon, authenticated;
    grant usage on schema public to anon, authenticated;
  `);
  await db.exec(schema);
  console.log('PASS schema applied, seed inserted');
  const qtyBefore = (await db.query('select count(*)::int as n from public.manicure_slots')).rows[0].n;
  await db.exec(schema);
  const qtyAfter = (await db.query('select count(*)::int as n from public.manicure_slots')).rows[0].n;
  if (qtyBefore !== qtyAfter) throw new Error('Second installation duplicated slots');
  console.log(`PASS rerun did not duplicate ${qtyBefore} slots`);
  await db.exec(`
    insert into auth.users(id,email) values ('99000000-0000-4000-8000-000000000001','legacy@example.invalid');
    insert into public.manicure_services(id,name,price_kopecks,duration_minutes) values ('99000000-0000-4000-8000-000000000002','Legacy Service',150000,60);
    insert into public.manicure_slots(id,starts_at,ends_at) values ('99000000-0000-4000-8000-000000000003','2097-01-01T10:00:00Z','2097-01-01T11:30:00Z');
    insert into public.manicure_bookings(id,user_id,service_id,slot_id,customer_email) values (
      '99000000-0000-4000-8000-000000000004','99000000-0000-4000-8000-000000000001',
      '99000000-0000-4000-8000-000000000002','99000000-0000-4000-8000-000000000003','legacy@example.invalid');
  `);
  await db.exec(migration);
  const old = (await db.query("select service_name,service_price_kopecks,service_duration_minutes from public.manicure_bookings where id='99000000-0000-4000-8000-000000000004'")).rows[0];
  if (!old||old.service_name!=='Legacy Service'||old.service_price_kopecks!==150000||old.service_duration_minutes!==60) throw new Error('Legacy snapshot backfill failed');
  await db.exec("update public.manicure_services set name='Changed Legacy Service',price_kopecks=500000 where id='99000000-0000-4000-8000-000000000002'");
  await db.exec(migration);
  const after = (await db.query("select service_name,service_price_kopecks,service_duration_minutes from public.manicure_bookings where id='99000000-0000-4000-8000-000000000004'")).rows[0];
  if (JSON.stringify(old)!==JSON.stringify(after)) throw new Error('Repeated migration changed historical quote');
  console.log('PASS additive migration backfills legacy booking; repeated migration preserves quote');
  await db.exec(tests);
  console.log('PASS security.test.sql (anon, RLS, RPC permissions, owner/admin cancellation, duplicate booking, exclusion, rebook)');
  await db.exec(slotTests);
  console.log('PASS slot-security.test.sql (reschedule atomic failure, RLS/permissions, owner/admin, snapshots, catalog validation)');
} finally { await db.close(); }
