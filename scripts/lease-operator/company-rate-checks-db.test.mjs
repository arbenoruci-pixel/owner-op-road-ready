// Disposable PostgreSQL with the actual office membership, lock and scope checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const digest=s=>createHash('sha256').update(s).digest('hex');
function between(sql,start,end){
  const a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0&&b>a);
  return sql.slice(a,b);
}
test('company rate checks isolate offices, lease once, retain only bounded positions and survive retries',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const [owner,admin,driver,other]=Array.from({length:4},()=>randomUUID());
  const as=id=>db.exec(`reset role;set role authenticated;set app.uid='${id}'`);
  const value=async(expr,args=[])=>Object.values((await db.query('select '+expr,args)).rows[0])[0];
  const key=digest('pdf:page 1'),next=digest('pdf:page 2');
  const check=(k=key,claim=false)=>value('public.rr_company_rate_check($1,$2)',[k,claim]);
  const finish=(token,result,k=key)=>value('public.rr_company_finish_rate_check($1,$2,$3)',
    [k,token,result===null?null:JSON.stringify(result)]);
  const denied={code:'42501'},invalid={code:'22023'},miss={state:'miss'},busy={state:'busy'};
  const empty={textHash:digest('page text'),spans:[],omitted:false};
  const good={...empty,spans:[[0,0,1,0,1],[10,1000000,240,60,180],[5,99,240,239,1]],omitted:true};
  const membership=await read('20261206021000_company_admin_membership');
  const lock=await read('20261126195500_rr_phase1_step2c_mail_and_assignment');
  const dispatch=await read('20261207052952_company_rate_dispatch');
  const layouts=await read('20261208051000_company_rate_layouts');
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema rr_lease_private;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz default now(),
      banned_until timestamptz,is_anonymous boolean default false,deleted_at timestamptz);
    create table public.rr_lease_operators(id uuid,carrier_user_id uuid,workspace_kind text,driver_user_id uuid,company_archived_at timestamptz);
    ${between(membership,'create table rr_lease_private.company_admin_memberships','create function public.rr_company_my_offices')}
    ${between(lock,'create or replace function rr_lease_private.step2c_lock_carrier','-- Source identity')}
    ${between(dispatch,'create schema rr_dispatch_private;','create function rr_dispatch_private.assign_ratecon')}
    ${between(layouts,'create function rr_dispatch_private.layout_owner','create function rr_dispatch_private.learn_rate_layout')}
    insert into auth.users(id) values ('${owner}'),('${driver}'),('${admin}'),('${other}');
    insert into rr_lease_private.company_admin_memberships(owner_id,member_id,email,status,created_by,accepted_at)
      values ('${owner}','${admin}','admin@example.test','active','${owner}',now());
    insert into public.rr_lease_operators values (gen_random_uuid(),'${owner}','carrier',null,null),
      (gen_random_uuid(),'${other}','carrier',null,null),(gen_random_uuid(),'${owner}','leased','${driver}',null);
  `);
  await db.exec(await read('20261208052118_company_rate_checks'));
  assert.equal(await value("relrowsecurity from pg_class where oid='rr_dispatch_private.rate_checks'::regclass"),true);
  for(const role of ['authenticated','anon','service_role']){
    for(const fn of ['public.rr_company_rate_check(text,boolean)','public.rr_company_finish_rate_check(text,uuid,jsonb)',
      'rr_dispatch_private.rate_check(text,boolean)','rr_dispatch_private.finish_rate_check(text,uuid,jsonb)']){
      assert.equal(await value("has_function_privilege($1,$2,'execute')",[role,fn]),role==='authenticated');
    }
    assert.equal(await value("has_function_privilege($1,'rr_dispatch_private.valid_rate_check(jsonb)','execute')",[role]),false);
    assert.equal(await value("has_table_privilege($1,'rr_dispatch_private.rate_checks','select,insert,update,delete')",[role]),false);
  }
  for(const id of ['',driver]){
    await as(id);
    await assert.rejects(check(),denied);
    await assert.rejects(check(key,true),denied);
    await assert.rejects(finish(randomUUID(),empty),denied);
  }
  await as(admin);
  await assert.rejects(value('count(*) from rr_dispatch_private.rate_checks'),denied);
  for(const bad of [null,'page text',key.toUpperCase(),key+'0']){
    await assert.rejects(check(bad,true),invalid);
    await assert.rejects(finish(randomUUID(),empty,bad),invalid);
  }
  await assert.rejects(check(key,null),invalid);
  await assert.rejects(finish(null,empty),invalid);
  assert.deepEqual(await check(),miss);
  await db.exec('reset role');
  assert.equal(await value('count(*)::int from rr_dispatch_private.rate_checks'),0);
  await as(admin);
  const first=await check(key,true);
  assert.deepEqual(first,{state:'claimed',token:first.token});
  assert.match(first.token,/^[0-9a-f-]{36}$/);
  assert.deepEqual(await check(key,true),busy);
  await as(owner);
  assert.deepEqual(await check(),busy);
  assert.deepEqual(await check(key,true),busy);
  assert.equal(await finish(first.token,good),false);
  assert.equal(await finish(first.token,null),false);
  await as(other);
  assert.deepEqual(await check(),miss);
  const independent=await check(key,true);
  assert.equal(independent.state,'claimed');
  assert.equal(await finish(first.token,good),false);
  assert.equal(await finish(independent.token,empty),true);
  await as(admin);
  assert.equal(await finish(randomUUID(),good),false);
  for(const bad of [false,{},'text',[],{spans:[],omitted:true},{...empty,omitted:1},{...empty,textHash:'secret'},
    {...empty,rawValue:'secret'},{...empty,spans:{}},{...empty,spans:Array(9).fill(good.spans[0])},
    {...empty,spans:['X'.repeat(1500)]},...[null,{},[1,2,3,0],[-1,0,3,0,1],[11,2,3,0,1],[0,1000001,3,0,1],
      [0,0,241,0,1],[0,0,0,0,1],[0,0,3,-1,1],[0,0,3,1,3],[0,0,240,0,181],[0,0,3,1,0],
      [0,0,3,0,1.5],[0,0,3,0,'1'],[0,null,3,0,1],[0,0,3,0,1e100]].map(span=>({...empty,spans:[span]}))]){
    await assert.rejects(finish(first.token,bad),invalid);
  }
  assert.equal(await finish(first.token,good),true);
  assert.equal(await finish(first.token,empty),false);
  assert.equal(await finish(first.token,null),false);
  await as(owner);
  assert.deepEqual(await check(),{state:'ready',result:good});
  assert.deepEqual(await check(key,true),{state:'ready',result:good});
  await as(other);
  assert.deepEqual(await check(),{state:'ready',result:empty});

  // Explicit failure and abandoned leases allow recovery without a stale writer.
  await as(owner);
  const release=await check(next,true);
  assert.equal(await finish(release.token,null,next),true);
  assert.deepEqual(await check(next),miss);
  const stale=await check(next,true);
  await db.exec(`reset role;update rr_dispatch_private.rate_checks set lease_until=now()-interval '1 second' where page_key='${next}'`);
  await as(owner);
  assert.deepEqual(await check(next),miss);
  assert.equal(await finish(stale.token,good,next),false);
  const current=await check(next,true);
  assert.notEqual(current.token,stale.token);
  assert.equal(await finish(stale.token,null,next),false);
  assert.equal(await finish(stale.token,empty,next),false);

  // Fill the two independent budgets and verify the oldest ready entry is evicted.
  await db.exec(`reset role;
    insert into rr_dispatch_private.rate_checks(owner_id,page_key,completed_at,result)
      select '${owner}',encode(sha256(i::text::bytea),'hex'),now()-i*interval '1 minute','${JSON.stringify(empty)}'::jsonb
      from generate_series(1,2047) i;
    insert into rr_dispatch_private.rate_checks(owner_id,page_key,lease_until,claimant,lease_token)
      select '${owner}',encode(sha256(('pending'||i)::bytea),'hex'),now()+interval '90 seconds','${owner}',gen_random_uuid()
      from generate_series(1,31) i;`);
  await as(owner);
  assert.deepEqual(await check(digest('over budget'),true),busy);
  assert.equal(await finish(current.token,empty,next),true);
  assert.deepEqual(await check(next),{state:'ready',result:empty});
  assert.deepEqual(await check(digest('2047')),miss);
  assert.deepEqual(await check(digest('2046')),{state:'ready',result:empty});
  assert.deepEqual(await check(digest('pending1')),busy);
  await as(admin);
  const adminKey=digest('admin lease'),lease=await check(adminKey,true);
  assert.equal(lease.state,'claimed');
  await db.exec('reset role');
  assert.equal(await value('count(*)::int from rr_dispatch_private.rate_checks where owner_id=$1 and result is not null',[owner]),2048);
  assert.equal(await value('count(*)::int from rr_dispatch_private.rate_checks where owner_id=$1 and result is null',[owner]),32);
  await db.exec(`update rr_lease_private.company_admin_memberships set status='revoked',revoked_at=now(),revoked_by='${owner}'`);
  await as(admin);
  await assert.rejects(check(),denied);
  await assert.rejects(finish(lease.token,good,adminKey),denied);
  await db.exec(`reset role;update auth.users set banned_until=now()+interval '1 day' where id='${owner}'`);
  await as(owner);
  await assert.rejects(check(),denied);
  await assert.rejects(check(next,true),denied);
});
