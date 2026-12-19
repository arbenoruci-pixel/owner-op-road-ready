// Run against an in-memory PostgreSQL instance using @electric-sql/pglite 0.3.16.
// With PGlite installed locally or supplied via NODE_PATH, run
// node --test scripts/lease-operator/pickup-po-confirm.integration.mjs
// This fixture never connects to Supabase or a mail provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

const migration = name => readFileSync(new URL('../../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8');
const original = migration('20261219013557_pickup_po_submission_check');
const manual = migration('20261219060029_pickup_po_manual_confirmation');
function section(start, end) {
  const a = original.indexOf(start), b = end ? original.indexOf(end, a + 1) : original.length;
  assert.ok(a >= 0 && b > a, 'Missing base migration section ' + start);
  return original.slice(a, b);
}

const uuid = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const [driver, owner, outsider, operator, load, other, bol, retake, rate] = Array.from({length:9}, (_,i) => uuid(i+1));
const fixture = `
create role authenticated;
create role anon;
create role service_role;
create schema auth;
create schema extensions;
create extension pgcrypto with schema extensions;
create schema rr_ai_private;
create schema rr_dispatch_private;
create schema rr_lease_private;
create function auth.uid() returns uuid stable language sql as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create table public.rr_lease_operators(id uuid primary key, carrier_user_id uuid, driver_user_id uuid,
  driver_name text, company_archived_at timestamptz, workspace_kind text);
create table public.rr_lease_loads(id uuid primary key, operator_id uuid, status text, cancelled_at timestamptz,
  load_type text, load_number text);
create table public.rr_lease_documents(id uuid primary key, load_id uuid, kind text, sha256 text,
  is_ready boolean default true, is_current boolean default true, operator_visible boolean default true);
create table public.rr_lease_mail_events(load_id uuid, document_id uuid, rejected_at timestamptz);
create table rr_lease_private.ratecon_test_loads(load_id uuid);
create table rr_dispatch_private.po_check_drivers(owner_id uuid, driver_id uuid);
create table rr_ai_private.bol_rate_checks(id uuid primary key);
create table rr_ai_private.active_bol_rate(id uuid, load_id uuid, stop_key text, bol_id uuid, driver_user_id uuid,
  owner_id uuid, rate_id uuid, status text, created_at timestamptz default now());
create table rr_ai_private.current_dispatch_checks(id uuid,load_id uuid,stop_key text,display_status text,
  issues jsonb,created_at timestamptz,owner_id uuid);
create function rr_lease_private.route_stops(public.rr_lease_loads) returns setof jsonb language sql as $$
  select '{"kind":"pickup","key":"p1"}'::jsonb
$$;
create function rr_lease_private.pickup_bol_documents(uuid,uuid,text) returns table(id uuid) language sql as $$
  select id from public.rr_lease_documents where load_id=$2 and kind='bol'
$$;
-- Use production tables and comparisons. Never load the network sender or cron schedules.
${section('create table rr_ai_private.po_rate_lists','create function public.rr_bol_po_evidence')}
${section('create function rr_ai_private.po_compare','create function rr_ai_private.po_dispatch')}
create function rr_ai_private.po_dispatch(p_id uuid) returns void language sql as $$ select $$;
${section('create function rr_ai_private.po_refresh','create function rr_ai_private.po_event')}
${section('create function public.rr_pickup_po_status','create function rr_ai_private.po_reconcile')}
${section('CREATE OR REPLACE FUNCTION rr_ai_private.bol_rate_alerts()')}

grant usage on schema rr_ai_private to authenticated;
grant execute on function rr_ai_private.bol_rate_alerts() to authenticated;
insert into rr_lease_operators values ('${operator}','${owner}','${driver}','Demo Driver',null,'leased');
insert into rr_dispatch_private.po_check_drivers values ('${owner}','${driver}');
insert into rr_lease_loads values ('${load}','${operator}','picked_up',null,'FREIGHT','Demo-101'),
  ('${other}','${operator}','picked_up',null,'FREIGHT','Demo-102');
insert into rr_lease_documents(id,load_id,kind,sha256) values
  ('${rate}','${load}','ratecon',repeat('1',64)), ('${bol}','${load}','bol',repeat('2',64)),
  ('${retake}','${load}','bol',repeat('3',64)), ('${uuid(10)}','${other}','ratecon',repeat('4',64)),
  ('${uuid(11)}','${other}','bol',repeat('5',64));
insert into rr_ai_private.po_rate_lists
  select id,sha256,array['001','002'] from rr_lease_documents where kind='ratecon';
insert into rr_ai_private.bol_rate_checks select id from rr_lease_documents where kind='bol';
insert into rr_ai_private.active_bol_rate(id,load_id,stop_key,bol_id,driver_user_id,owner_id,rate_id,status)
  select b.id,b.load_id,'p1',b.id,'${driver}','${owner}',r.id,'review' from rr_lease_documents b
  join rr_lease_documents r on r.load_id=b.load_id and r.kind='ratecon' where b.kind='bol';
insert into rr_ai_private.po_transcripts
  select id,array['001'],array['001','002'],true,true from rr_ai_private.bol_rate_checks;
select rr_ai_private.po_submit('${load}','p1',array['${bol}']::uuid[]);
select rr_ai_private.po_submit('${other}','p1',array['${uuid(11)}']::uuid[]);
-- Existing, office-dismissed notice for a different shipment.
update rr_ai_private.po_notices set status='accepted',resolved_at=clock_timestamp() where load_id='${other}';
`;

test('manual pickup confirmation in an isolated database', async t => {
  const db = new PGlite({extensions:{pgcrypto}});
  t.after(() => db.close());
  await db.exec(fixture);
  await db.exec(manual);
  const first = async (sql, args=[]) => Object.values((await db.query(sql,args)).rows[0])[0];
  const as = async (user, sql, args=[]) => {
    await db.query("select set_config('request.jwt.claim.sub',$1,true)",[user]);
    await db.exec('set local role authenticated');
    const result = await first(sql,args);
    await db.exec('reset role');
    return result;
  };
  const read = async (user=driver,id=load) => (await as(user,'select public.rr_pickup_po_status($1)',[id]))?.[0];
  const confirm = (revision,user=driver,id=load,stop='p1') =>
    as(user,'select public.rr_confirm_pickup_pos($1,$2,$3)',[id,stop,revision]);
  const alerts = () => as(owner,'select rr_ai_private.bol_rate_alerts()');
  const originalResult = () => first('select result from rr_ai_private.po_submissions where load_id=$1',[load]);
  const check = (name,body) => t.test(name, async () => {
    await db.exec('begin');
    try { await body(); } finally { await db.exec('rollback'); }
  });

  await check('only the assigned driver can confirm an eligible, visible revision',async () => {
    assert.equal(await first("select has_function_privilege('anon','public.rr_confirm_pickup_pos(uuid,text,text)','execute')"),false);
    const row = await read();
    assert.equal(row.status,'missing');
    assert.equal(row.canConfirm,true);
    assert.ok(row.revision);
    assert.equal((await read(owner)).canConfirm,false);
    assert.equal(await read(outsider),undefined);
    for(const args of [[row.revision,owner],[row.revision,outsider],[row.revision,driver,other],
      [row.revision,driver,load,'p2'],['stale'],[null]]){
      assert.equal(await confirm(...args),null);
    }
    assert.equal((await read()).status,'missing');
    assert.equal((await alerts()).length,1);
  });

  await check('one confirmation records the driver once, closes the queue and leaves PO evidence intact',async () => {
    const {revision} = await read(), raw = await originalResult();
    const saved = await confirm(revision);
    assert.equal(saved.status,'manual');
    assert.equal(saved.confirmedBy,'Demo Driver');
    assert.ok(Number.isFinite(Date.parse(saved.confirmedAt)));
    assert.equal(saved.canConfirm,false);
    assert.equal((await confirm(revision)).confirmedAt,saved.confirmedAt);
    assert.equal((await read(owner)).confirmedBy,'Demo Driver');
    assert.equal((await read()).status,'manual');
    assert.deepEqual(await originalResult(),raw);
    assert.deepEqual(raw.missing,['002']);
    assert.equal(await first(`select count(*)::int from rr_ai_private.po_notices
      where load_id=$1 and confirmed_by=$2 and resolved_at is not null and status='obsolete' and ticket_hash is null`,[load,driver]),1);
    assert.deepEqual(await alerts(),[]);
    assert.equal((await read(driver,other)).status,'dismissed');
  });

  await check('office dismissal is distinct from driver confirmation and preserves accepted mail',async () => {
    const row = await read(driver,other);
    assert.equal(row.status,'dismissed');
    assert.equal(row.canConfirm,true);
    assert.ok(!row.confirmedBy);
    assert.equal((await confirm(row.revision,driver,other)).status,'manual');
    assert.equal(await first('select status from rr_ai_private.po_notices where load_id=$1',[other]),'accepted');
    assert.equal((await read()).status,'missing');
  });

  await check('a replacement BOL with the same missing PO must be confirmed separately',async () => {
    const before = await read();
    await confirm(before.revision);
    await db.query("select rr_ai_private.po_submit($1,'p1',array[$2]::uuid[])",[load,retake]);
    const after = await read();
    assert.notEqual(after.revision,before.revision);
    assert.equal(after.status,'missing');
    assert.equal(after.canConfirm,true);
    assert.equal(await confirm(before.revision),null);
    assert.equal((await alerts()).length,1);
    assert.equal((await confirm(after.revision)).status,'manual');
  });

  await check('a failed delivery cannot retry after a manual check, and separate BOL reviews stay open', async () => {
    await db.query("update rr_ai_private.po_notices set status='failed', attempts=1 where load_id=$1",[load]);
    await db.query(`insert into rr_ai_private.current_dispatch_checks values
      (gen_random_uuid(),$1,'p1','review','[]',now(),$2)`,[load,owner]);
    const {revision} = await read();
    assert.equal((await confirm(revision)).status,'manual');
    assert.equal(await first("select status from rr_ai_private.po_notices where load_id=$1",[load]),'obsolete');
    const remaining = await alerts();
    assert.equal(remaining.length,1);
    assert.equal(remaining[0].poCheck,undefined);
  });

  await check('an uncertain scan can be confirmed without changing the automated result',async () => {
    await db.query("update rr_ai_private.po_transcripts set bol_complete=false where check_id=$1",[bol]);
    await db.query("select rr_ai_private.po_refresh($1,'p1')",[load]);
    const row = await read();
    assert.equal(row.status,'unclear');
    assert.equal(row.canConfirm,true);
    assert.equal((await confirm(row.revision)).status,'manual');
    assert.equal((await originalResult()).status,'unclear');
  });

  await check('rate confirmation changes invalidate a prior receipt, even when missing IDs are identical',async () => {
    const firstRead = await read();
    await confirm(firstRead.revision);
    await db.query("update rr_lease_documents set sha256=repeat('a',64) where id=$1",[rate]);
    assert.equal(await confirm(firstRead.revision),null);
    const beforeRefresh = await read();
    assert.equal(beforeRefresh.status,'missing');
    assert.notEqual(beforeRefresh.revision,firstRead.revision);
    await db.query("select rr_ai_private.po_refresh($1,'p1')",[load]);
    const refreshed = await read();
    assert.equal(refreshed.status,'missing');
    assert.equal((await confirm(refreshed.revision)).status,'manual');
    await db.query("select rr_ai_private.po_refresh($1,'p1')",[load]);
    assert.equal((await read()).status,'manual');
    assert.equal(await first("select count(*)::int from rr_ai_private.po_notices where load_id=$1",[load]),2);
  });

  await check('provider failure after confirmation cannot requeue the closed notice', async () => {
    const notice = await first("update rr_ai_private.po_notices set status='submitting' where load_id=$1 returning id",[load]);
    const row = await read();
    await confirm(row.revision);
    assert.equal(await first("select status from rr_ai_private.po_notices where id=$1",[notice]),'submitting');
    await db.query("select public.rr_pickup_po_alert_finish($1,'failed',null)",[notice]);
    assert.equal(await first("select status from rr_ai_private.po_notices where id=$1",[notice]),'obsolete');
    assert.equal((await read()).status,'manual');
  });

  await check('pending and clear readings cannot be marked as manual',async () => {
    const {revision} = await read();
    for (const status of ['checking','clear','no_po']) {
      await db.query("update rr_ai_private.po_submissions set result=jsonb_build_object('status',$2::text) where load_id=$1",[load,status]);
      const row = await read();
      assert.ok(!row.canConfirm);
      assert.equal(await confirm(revision),null);
      if(row.revision)assert.equal(await confirm(row.revision),null);
    }
  });

  await check('assignment removal and cancellation invalidate a cached action',async () => {
    const {revision} = await read();
    await db.query('update rr_lease_operators set driver_user_id=$1',[outsider]);
    assert.equal(await confirm(revision),null);
    assert.equal(await read(),undefined);
    await db.query('update rr_lease_operators set driver_user_id=$1',[driver]);
    await db.query('update rr_lease_loads set cancelled_at=now() where id=$1',[load]);
    assert.equal(await confirm(revision),null);
    assert.equal(await read(),undefined);
  });
});
