// Exercise the real PostgreSQL transition and permissions without sending mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');

test('an NDR stays attached to one accepted POD attempt and only dispatch can resolve it',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const [owner,driver,other,op,load,doc,attempt,sibling]=Array.from({length:8},()=>randomUUID());
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema rr_lease_private;
    create table auth.users(id uuid,email_confirmed_at timestamptz,is_anonymous boolean);
    create function auth.uid() returns uuid language sql stable as $$select current_setting('app.actor')::uuid$$;
    create function rr_lease_private.company_access(uuid,uuid) returns boolean language sql as $$select $1=$2$$;
    create table public.rr_lease_operators(id uuid,workspace_kind text,carrier_user_id uuid,driver_user_id uuid);
    create table public.rr_lease_loads(id uuid,operator_id uuid,load_type text,status text);
    create table rr_lease_private.ratecon_test_loads(load_id uuid);
    create table public.rr_lease_documents(id uuid,load_id uuid,kind text,is_ready boolean,operator_visible boolean);
    create table rr_lease_private.arrival_pod_mail(id uuid,load_id uuid,stop_key text,purpose text,status text,recipient text,changed_at timestamptz,document_ids uuid[]);
    insert into auth.users values ('${owner}',now(),false),('${driver}',now(),false),('${other}',now(),false);
    insert into public.rr_lease_operators values ('${op}','leased','${owner}','${driver}');
    insert into public.rr_lease_loads values ('${load}','${op}','FREIGHT','closed');
    insert into public.rr_lease_documents values ('${doc}','${load}','pod',true,true);
    insert into rr_lease_private.arrival_pod_mail values
      ('${attempt}','${load}','stop1','delivery_review','accepted','broker@example.org',now(),array['${doc}']::uuid[]),
      ('${sibling}','${load}','stop2','delivery_review','accepted','broker@example.org',now(),array['${doc}']::uuid[]);
  `);
  await db.exec(await readFile(new URL('../../supabase/migrations/20261210015000_pod_delivery_outcomes.sql',import.meta.url),'utf8'));
  const as=async who=>db.exec(`reset role;set role authenticated;set app.actor='${who}'`);
  const read=async(id=null,action=null)=> (await db.query('select public.rr_pod_delivery_outcomes($1,$2,$3,$4) as records',[load,'stop1',id,action])).rows[0].records;
  await as(other);await assert.rejects(()=>read());
  await as(driver);assert.equal((await read())[0].canReport,false);await assert.rejects(()=>read(attempt,'returned'));
  await as(owner);await assert.rejects(()=>read(sibling,'returned'));await assert.rejects(()=>read(attempt,'received'));
  const result=(await read(attempt,'returned'))[0];assert.ok(result.returnedAt);assert.equal(result.brokerReceivedAt,null);
  assert.deepEqual((await read(attempt,'returned'))[0],result);
  await db.exec('reset role');
  assert.equal((await db.query('select status from rr_lease_private.arrival_pod_mail where id=$1',[attempt])).rows[0].status,'review');
  assert.equal((await db.query('select status from rr_lease_private.arrival_pod_mail where id=$1',[sibling])).rows[0].status,'accepted');
  await as(driver);assert.equal((await read())[0].returnedAt,result.returnedAt);
  await as(owner);const resolved=(await read(attempt,'received'))[0];assert.ok(resolved.brokerReceivedAt);
  assert.equal(resolved.submittedAt,result.submittedAt);assert.equal(resolved.returnedAt,result.returnedAt);
  await assert.rejects(()=>read(attempt,'returned'));
});
