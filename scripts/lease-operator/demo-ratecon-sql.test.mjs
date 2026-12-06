// In-memory PostgreSQL with synthetic rows and PDF bytes. No live connections.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');

test('demo ratecon is read-only and private to the confirmed Narta carrier owner',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const [owner,driver,other]=Array.from({length:3},()=>randomUUID());
  const details={load_number:'TEST-001',stops:Array.from({length:6},(_,i)=>({
    kind:i?'delivery':'pickup',number:i||1,place:'Sample facility '+i,
  }))};
  const bytes=Buffer.from('%PDF-1.7\n'+'Only for training. '.repeat(20)+'\n%%EOF');
  const value=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const as=(actor,role='authenticated')=>db.exec(`reset role;set role ${role};set request.actor='${actor}';`);
  const read=(withPdf=true)=>value('select public.rr_my_demo_ratecon($1)',[withPdf]);
  const denied={code:'42501'};
  await db.exec(`
    create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;create schema rr_lease_private;
    grant usage on schema rr_lease_private to anon,authenticated,service_role;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.actor',true),'')::uuid
    $$;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create table public.rr_lease_operators(carrier_user_id uuid,workspace_kind text,company_archived_at timestamptz);
    insert into auth.users values ('${owner}','NartaExpress@Hotmail.com',now()),
      ('${driver}','driver@example.test',now()),('${other}','other@example.test',now());
    insert into public.rr_lease_operators values ('${owner}','carrier',null),('${other}','carrier',null);

    -- Fail immediately on attempted operational writes, including empty updates
    -- and writes performed by a security definer during setup or retrieval.
    create function public.reject_business_write() returns trigger language plpgsql as $$
      begin raise exception 'Unexpected write to %',tg_table_name;end
    $$;
    do $$ declare name text;begin
      foreach name in array array['rr_lease_loads','rr_lease_documents','rr_lease_mail_events','rr_lease_settlements'] loop
        execute format('create table public.%I (id uuid primary key)',name);
        execute format('create trigger no_demo_write before insert or update or delete or truncate on public.%I
          for each statement execute function public.reject_business_write()',name);
      end loop;
    end $$;
  `);
  await db.exec(await readFile(new URL('../../supabase/migrations/20261206235955_myload_demo_ratecon.sql',import.meta.url),'utf8'));
  assert.equal(await value("select relrowsecurity from pg_class where oid='rr_lease_private.demo_ratecons'::regclass"),true);
  for(const role of ['anon','authenticated','service_role']){
    assert.equal(await value(`select has_table_privilege($1,'rr_lease_private.demo_ratecons',
      'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`,[role]),false);
    assert.equal(await value("select has_function_privilege($1,'public.rr_my_demo_ratecon(boolean)','EXECUTE')",[role]),role==='authenticated');
  }
  // Seed an unrelated carrier too. Owning a row alone must not authorize viewing it.
  for(const id of [owner,other]){
    await db.query('insert into rr_lease_private.demo_ratecons(owner_id,details,training_pdf) values ($1,$2,$3)',
      [id,JSON.stringify(details),bytes]);
  }
  await as(owner);
  assert.deepEqual(await read(false),details);
  const expected={...details,pdf:bytes.toString('base64')};
  assert.deepEqual(await read(),expected);
  assert.deepEqual(await value('select public.rr_my_demo_ratecon()'),expected);
  await assert.rejects(db.query('select * from rr_lease_private.demo_ratecons'),denied);
  await assert.rejects(db.query('delete from rr_lease_private.demo_ratecons'),denied);
  for(const actor of [driver,other,'']){
    await as(actor);
    assert.equal(await read(),null);
    assert.equal(await read(false),null);
  }
  for(const role of ['anon','service_role']){
    await as(owner,role);
    await assert.rejects(read(),denied);
    await assert.rejects(db.query('select * from rr_lease_private.demo_ratecons'),denied);
  }
  for(const change of [
    "update auth.users set email_confirmed_at=null",
    "update public.rr_lease_operators set company_archived_at=now()",
    "update public.rr_lease_operators set workspace_kind='leased'",
    "delete from rr_lease_private.demo_ratecons",
  ]){
    await db.exec('reset role;begin;'+change);
    await as(owner);
    assert.equal(await read(),null,change);
    await db.exec('rollback');
  }
  await as(owner);
  assert.deepEqual(await read(false),details);
});
