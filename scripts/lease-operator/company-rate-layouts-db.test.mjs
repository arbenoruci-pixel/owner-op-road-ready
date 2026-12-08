// Disposable PostgreSQL. Use the production office membership and lock functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
function between(sql,start,end){
  const a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0&&b>a);
  return sql.slice(a,b);
}
const digest=s=>createHash('sha256').update(s).digest('hex');
test('office layouts require a verified dispatch, reject ambiguous or raw data and stay bounded',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  const [owner,admin,driver,other,op,load,doc]=Array.from({length:7},()=>randomUUID());
  const as=id=>pg.exec(`reset role;set role authenticated;set app.uid='${id}'`);
  const value=async(expr,args=[])=>Object.values((await pg.query('select '+expr,args)).rows[0])[0];
  const layout=digest('layout'),gross={field:'gross',anchor:digest('label1')},pu={field:'pu',anchor:digest('label2')};
  const learn=(rules,key=layout,l=load,d=doc)=>value('public.rr_company_learn_rate_layout($1,$2,$3,$4)',
    [l,d,key,JSON.stringify(rules)]);
  const get=(key=layout)=>value('public.rr_company_rate_layout($1)',[key]);
  const denied={code:'42501'},invalid={code:'22023'};
  const membership=await read('20261206021000_company_admin_membership');
  const lock=await read('20261126195500_rr_phase1_step2c_mail_and_assignment');
  const dispatch=await read('20261207052952_company_rate_dispatch');
  await pg.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema rr_lease_private;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz default now(),
      banned_until timestamptz,is_anonymous boolean default false,deleted_at timestamptz);
    create table public.rr_lease_operators(id uuid,carrier_user_id uuid,workspace_kind text,driver_user_id uuid,company_archived_at timestamptz);
    create table public.rr_lease_loads(id uuid,operator_id uuid,load_type text,status text,cancelled_at timestamptz);
    create table public.rr_lease_documents(id uuid,load_id uuid,kind text,mime_type text,is_current boolean,is_ready boolean,operator_visible boolean,sha256 text);
    create table public.rr_lease_mail_events(carrier_user_id uuid,load_id uuid,document_id uuid,source_kind text,message_id text,sha256 text,rejected_at timestamptz);
    ${between(membership,'create table rr_lease_private.company_admin_memberships','create function public.rr_company_my_offices')}
    ${between(lock,'create or replace function rr_lease_private.step2c_lock_carrier','-- Source identity')}
    ${between(dispatch,'create schema rr_dispatch_private;','create function rr_dispatch_private.assign_ratecon')}
    insert into auth.users(id) values ('${owner}'),('${driver}'),('${admin}'),('${other}');
    insert into rr_lease_private.company_admin_memberships(owner_id,member_id,email,status,created_by,accepted_at)
      values ('${owner}','${admin}','admin@example.test','active','${owner}',now());
    insert into public.rr_lease_operators values (gen_random_uuid(),'${owner}','carrier',null,null),
      (gen_random_uuid(),'${other}','carrier',null,null),('${op}','${owner}','leased','${driver}',null);
    insert into public.rr_lease_loads values ('${load}','${op}','FREIGHT','assigned',null);
    insert into public.rr_lease_documents values ('${doc}','${load}','ratecon','application/pdf',true,true,true,'${digest('pdf')}');
    insert into public.rr_lease_mail_events values ('${owner}','${load}','${doc}','owner_upload','myload:dispatch:${doc}','${digest('pdf')}',null);
  `);
  await pg.exec(await read('20261208051000_company_rate_layouts'));
  for(const role of ['authenticated','anon','service_role']){
    for(const fn of ['public.rr_company_rate_layout(text)','public.rr_company_learn_rate_layout(uuid,uuid,text,jsonb)',
      'rr_dispatch_private.rate_layout(text)','rr_dispatch_private.learn_rate_layout(uuid,uuid,text,jsonb)']){
      assert.equal(await value("has_function_privilege($1,$2,'execute')",[role,fn]),role==='authenticated');
    }
    assert.equal(await value("has_function_privilege($1,'rr_dispatch_private.layout_owner(boolean)','execute')",[role]),false);
    assert.equal(await value("has_table_privilege($1,'rr_dispatch_private.rate_layouts','select,insert,update,delete')",[role]),false);
  }
  for(const user of ['',driver]){
    await as(user);
    await assert.rejects(get(),denied);
    await assert.rejects(learn([gross]),denied);
  }
  await as(admin);
  await assert.rejects(value('count(*) from rr_dispatch_private.rate_layouts'),denied);
  assert.deepEqual(await get(),[]);
  assert.equal(await learn([]),true);
  assert.equal(await learn([gross,pu,gross]),true);
  await as(owner);
  assert.deepEqual(await get(),[gross,pu]);
  assert.equal(await learn([gross,pu]),true);
  assert.deepEqual(await get(digest('other')),[]);
  await as(other);
  assert.deepEqual(await get(),[]);
  await assert.rejects(learn([pu]),denied);
  await as(owner);
  await assert.rejects(learn([pu],layout,randomUUID()),denied);
  await assert.rejects(learn([pu],layout,load,randomUUID()),denied);
  for(const key of [null,'plain text',layout.toUpperCase(),layout+'a']){
    await assert.rejects(get(key),invalid);
    await assert.rejects(learn([pu],key),invalid);
  }
  for(const bad of [null,{},'test',[null],[1],[{}],[{field:'gross'}],[{...pu,field:'unknown'}],
    [{...pu,value:'private'}],[{...pu,anchor:'raw value'}],[{...pu,anchor:1}],[{...pu,field:null}],Array(25).fill(pu)]){
    await assert.rejects(learn(bad),invalid);
  }
  const conflict={...gross,field:'del'};
  await assert.rejects(learn([conflict,{...pu,value:'raw'}]),invalid);
  assert.deepEqual(await get(),[gross,pu]);
  await learn([conflict]);
  await learn([gross]);
  assert.deepEqual(await get(),[pu]);
  await learn([{...pu,anchor:digest('other position')}]);
  assert.deepEqual(await get(),[]);
  for(const [table,edit] of [
    ['documents','is_ready=false'],['documents','is_current=false'],['documents','operator_visible=false'],
    ['documents',"kind='pod'"],['mail_events',"source_kind='email'"],['mail_events',"sha256='different'"],
    ['mail_events',"message_id='myload:invoice:other'"],['mail_events','rejected_at=now()'],
    ['loads',"status='staging'"],['loads','cancelled_at=now()'],['operators','company_archived_at=now()']
  ]){
    await pg.exec(`reset role;begin;update public.rr_lease_${table} set ${edit};`);
    await as(owner);
    await assert.rejects(learn([gross]),denied);
    await pg.exec('rollback');
  }
  await as(owner);
  for(let idx=0;idx<3;idx++)await learn(Array.from({length:24},(_,i)=>({...gross,anchor:digest('label '+(idx*24+i))})));
  await pg.exec('reset role');
  assert.equal(await value('count(*)::int from rr_dispatch_private.rate_layouts r cross join lateral jsonb_object_keys(r.anchors)'),64);
  await as(owner);
  await pg.query(`select count(public.rr_company_learn_rate_layout($1,$2,encode(sha256(i::text::bytea),'hex'),$3))
    from generate_series(1,129) i`,[load,doc,JSON.stringify([gross])]);
  await pg.exec('reset role');
  assert.equal(await value('count(*)::int from rr_dispatch_private.rate_layouts'),128);
  await pg.exec(`update rr_lease_private.company_admin_memberships set status='revoked',revoked_at=now(),revoked_by='${owner}'`);
  await as(admin);
  await assert.rejects(get(),denied);
  await assert.rejects(learn([pu]),denied);
  await pg.exec(`reset role;update auth.users set banned_until=now()+interval '1 day' where id='${owner}'`);
  await as(owner);
  await assert.rejects(get(),denied);
  await assert.rejects(learn([pu]),denied);
});
