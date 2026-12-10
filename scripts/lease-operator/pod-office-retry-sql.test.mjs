// Disposable PostgreSQL only. Load the real queue functions and migration;
// synthetic records never invoke a mail transport or connect to Supabase.
// RR_MAIL_FUNCTION_SNAPSHOT may load a read-only pg_get_functiondef export into
// this disposable instance to verify the migration against deployed functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
function definition(sql,name){
  const prefix='create function '+name+'(';
  const replacement='create or replace function '+name+'(';
  const start=Math.max(sql.indexOf(prefix),sql.indexOf(replacement));
  const end=sql.indexOf('$$;',start);
  assert.ok(start>=0&&end>start,'Missing production function '+name);
  return sql.slice(start,end+3);
}
function table(sql,name){
  const start=sql.indexOf('create table '+name+' (');
  const end=sql.indexOf('\n);',start);
  assert.ok(start>=0&&end>start,'Missing production table '+name);
  return sql.slice(start,end+3);
}

test('office POD retries are bounded, respect provider cooldown and preserve explicit recovery',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const [owner,other,admin,outsider,op,otherOp,load,otherLoad]=Array.from({length:8},()=>randomUUID());
  const [pod,office,sender,membership,access,copy,arrival,reported,broker,facility]=await Promise.all([
    '20261127012000_pod_invoice_workflow','20261127100000_rr_office_pod_mail',
    '20261126220700_operator_mail_sender','20261206021000_company_admin_membership',
    '20261206022000_company_admin_access','20261203211013_rr_office_pod_original_attachment',
    '20261202120000_driver_stop_arrivals','20261202120200_driver_reported_arrival_time',
    '20261205001000_auto_broker_stop_arrivals','20261207071519_requested_stop_arrival_mail',
  ].map(read));
  await db.exec(`
    create role anon;create role authenticated;create role service_role;
    create schema auth;create schema rr_lease_private;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.actor',true),'')::uuid
    $$;
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_name text);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_number text,broker_name text);
    create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text,is_ready boolean,byte_size integer);
    create table rr_lease_private.pod_addenda(document_id uuid,load_id uuid,original bytea);
    create table rr_lease_private.company_admin_memberships(owner_id uuid,member_id uuid,status text);
    ${table(pod,'rr_lease_private.pod_workflow_carriers')}
    ${table(pod,'rr_lease_private.pod_mail_outbox')}
    ${table(office,'rr_lease_private.pod_office_mail_transport')}
    ${table(sender,'rr_lease_private.operator_mail_sender')}
    ${table(arrival,'rr_lease_private.driver_stop_arrivals')}
    alter table rr_lease_private.driver_stop_arrivals add column reported_at timestamptz not null default clock_timestamp();
    ${broker.slice(broker.indexOf('alter table rr_lease_private.driver_stop_arrivals'),broker.indexOf('create index driver_stop_broker_due'))}
    ${facility.slice(facility.indexOf('alter table rr_lease_private.driver_stop_arrivals'),facility.indexOf('create index driver_stop_facility_due'))}
    ${definition(membership,'rr_lease_private.company_access')}
    ${definition(office,'rr_lease_private.pod_office_mail_carrier')}
    ${definition(pod,'public.rr_pod_mail_advance')}
    ${definition(pod,'public.rr_lease_pod_mail_reconcile')}
    ${definition(office,'public.rr_office_pod_mail_claim')}
    ${definition(office,'public.rr_office_pod_mail_advance')}
    ${definition(copy,'public.rr_request_pod_office_copy')}
    ${definition(arrival,'public.rr_office_arrival_mail_advance')}
    ${definition(reported,'public.rr_office_notice_claim')}
    ${definition(broker,'public.rr_broker_arrival_mail_advance')}
    ${definition(broker,'rr_lease_private.bound_office_arrival_retries')}
    ${broker.slice(broker.indexOf('create trigger bound_office_arrival_retries'),broker.indexOf('-- The previous worker'))}
    ${definition(facility,'public.rr_facility_arrival_mail_advance')}
    ${definition(facility,'rr_lease_private.claim_facility_arrival')}
    ${definition(facility,'public.rr_stop_notice_claim')}
    revoke all on function public.rr_pod_mail_advance(uuid,uuid,text,text),
      public.rr_lease_pod_mail_reconcile(uuid,boolean,text),
      public.rr_request_pod_office_copy(uuid,uuid) from public,anon,authenticated,service_role;
    grant execute on function public.rr_lease_pod_mail_reconcile(uuid,boolean,text) to authenticated;
    grant execute on function public.rr_request_pod_office_copy(uuid,uuid) to service_role;
    revoke all on function public.rr_office_arrival_mail_advance(uuid,uuid,text,text),
      public.rr_broker_arrival_mail_advance(uuid,uuid,text,text),public.rr_facility_arrival_mail_advance(uuid,uuid,text,text),
      public.rr_office_notice_claim(),public.rr_stop_notice_claim(boolean),rr_lease_private.claim_facility_arrival(uuid)
      from public,anon,authenticated,service_role;
    grant execute on function public.rr_office_arrival_mail_advance(uuid,uuid,text,text),
      public.rr_broker_arrival_mail_advance(uuid,uuid,text,text),public.rr_facility_arrival_mail_advance(uuid,uuid,text,text),
      public.rr_office_notice_claim(),public.rr_stop_notice_claim(boolean) to service_role;
    insert into auth.users values ('${owner}','nartaexpress@hotmail.com',now()),
      ('${other}','other@example.invalid',now()),('${admin}','admin@example.invalid',now()),
      ('${outsider}','outsider@example.invalid',now());
    insert into public.rr_lease_operators values ('${op}','${owner}','Fixture driver'),('${otherOp}','${other}','Other driver');
    insert into public.rr_lease_loads values ('${load}','${op}','POD-FIXTURE','Fixture broker'),
      ('${otherLoad}','${otherOp}','POD-OTHER','Other broker');
    insert into rr_lease_private.pod_workflow_carriers(carrier_user_id) values('${owner}'),('${other}');
    insert into rr_lease_private.pod_office_mail_transport(project_ref,carrier_user_id)
      values('ghwkcgczuwctzxsxmqzx','${owner}');
    insert into rr_lease_private.operator_mail_sender(sender_email,pilot_email,subject_id,grant_id)
      values('nartaexpress@hotmail.com','fixture@example.invalid','fixture-subject',gen_random_uuid());
    insert into rr_lease_private.company_admin_memberships values('${owner}','${admin}','active');
  `);
  // Apply the actual later owner/admin predicates before the new migration.
  const authorization=access.indexOf("select pg_temp.company_predicate(\n  'public.rr_lease_pod_mail_reconcile(uuid,boolean,text)'");
  const authorizationEnd=access.indexOf('-- Preserve the authenticated person',authorization);
  assert.ok(authorization>=0&&authorizationEnd>authorization);
  await db.exec(definition(access,'pg_temp.company_predicate')+access.slice(authorization,authorizationEnd));
  if(process.env.RR_MAIL_FUNCTION_SNAPSHOT){
    const snapshot=await readFile(process.env.RR_MAIL_FUNCTION_SNAPSHOT,'utf8');
    const functions=[...snapshot.matchAll(/CREATE OR REPLACE FUNCTION public\.(rr_[a-z_]+)\([\s\S]*?AS \$function\$[\s\S]*?\$function\$/g)];
    assert.deepEqual(functions.map(x=>x[1]).sort(),['rr_broker_arrival_mail_advance','rr_facility_arrival_mail_advance',
      'rr_lease_pod_mail_reconcile','rr_office_arrival_mail_advance','rr_office_pod_mail_advance','rr_office_pod_mail_claim']);
    for(const [sql] of functions)await db.exec(sql+';');
  }
  const value=async(sql,args=[])=>Object.values((await db.query('select '+sql,args)).rows[0])[0];
  const genericBefore=await value("pg_get_functiondef('public.rr_pod_mail_advance(uuid,uuid,text,text)'::regprocedure)");
  const arrivalDefinitions=[];
  for(const kind of ['office','broker','facility'])arrivalDefinitions.push(await value(
    `pg_get_functiondef('public.rr_${kind}_arrival_mail_advance(uuid,uuid,text,text)'::regprocedure)`));
  await db.exec(await read('20261210050355_office_pod_retry_limits'));
  assert.equal(await value("pg_get_functiondef('public.rr_pod_mail_advance(uuid,uuid,text,text)'::regprocedure)"),genericBefore,
    'the generic queue and its backoff are unchanged');
  assert.match(await value("pg_get_functiondef('public.rr_lease_pod_mail_reconcile(uuid,boolean,text)'::regprocedure)"),
    /company_access\(pod_mail_outbox.carrier_user_id,auth.uid\(\)\)/);
  for(const [index,kind] of ['office','broker','facility'].entries())assert.equal(await value(
    `pg_get_functiondef('public.rr_${kind}_arrival_mail_advance(uuid,uuid,text,text)'::regprocedure)`),arrivalDefinitions[index],
  'existing '+kind+' arrival transitions stay intact');

  const root=()=>db.exec('reset role');
  const service=async(sql,args=[])=>{await db.exec('reset role;set role service_role');return value(sql,args);};
  const actor=async id=>db.exec(`reset role;set role authenticated;set request.actor='${id}'`);
  const claim=()=>service('public.rr_office_pod_mail_claim()');
  const advance=(job,status,reason=null,delay)=>service(
    'public.rr_office_pod_mail_advance($1,$2,$3,$4'+(delay===undefined?'':',$5')+')',
    [job.id,job.claim,status,reason,...(delay===undefined?[]:[delay])]);
  const row=async id=>{await root();return (await db.query('select *,extract(epoch from available_at-changed_at) delay from rr_lease_private.pod_mail_outbox where document_id=$1',[id])).rows[0];};
  const seed=async({status='pending',attempts=0,available=-60,lease=180,carrier=owner,trip=load}={})=>{
    await root();
    const id=randomUUID(),token=['processing','sending'].includes(status)?randomUUID():null;
    await db.query(`insert into rr_lease_private.pod_mail_outbox(document_id,carrier_user_id,load_id,received_at,
      addendum,assigned_upload,status,attempts,available_at,claim_id,lease_until)
      values($1,$2,$3,clock_timestamp(),false,true,$4,$5,clock_timestamp()+make_interval(secs=>$6),$7,
        case when $7::uuid is not null then clock_timestamp()+make_interval(secs=>$8) end)`,
    [id,carrier,trip,status,attempts,available,token,lease]);
    return {id,claim:token};
  };
  const check=async(name,run)=>t.test(name,async()=>{
    await root();await db.exec('truncate rr_lease_private.pod_mail_outbox,rr_lease_private.driver_stop_arrivals');
    await db.query('update rr_lease_private.pod_office_mail_transport set carrier_user_id=$1',[owner]);
    await run();
  });

  await check('old calls retain their backoff and stale claims cannot advance',async()=>{
    for(let attempts=1;attempts<5;attempts++){
      const job=await seed({status:'processing',attempts});
      assert.equal(await advance(job,'retry','fixture refusal'),true);
      const saved=await row(job.id);
      assert.equal(saved.status,'retry');assert.equal(saved.attempts,attempts);assert.equal(saved.claim_id,null);
      assert.ok(Number(saved.delay)>=30*(2**attempts)&&Number(saved.delay)<30*(2**attempts)+2);
      assert.equal(await advance(job,'sending'),false);
    }
    assert.equal(await claim(),null,'backoff prevents an early retry');
    await root();await db.exec("update rr_lease_private.pod_mail_outbox set available_at=clock_timestamp()-interval '1 second'");
    const next=await claim();assert.ok(next);
    const nextJob={id:next.document_id,claim:next.claim_id};
    assert.equal(await service('public.rr_office_pod_mail_advance($1,$2,$3)',[nextJob.id,nextJob.claim,'sending']),true,
      'the existing omitted reason still resolves');
    assert.equal(await advance(nextJob,'accepted'),true);
    assert.equal(await advance(nextJob,'retry'),false,'accepted messages remain terminal');
  });

  await check('the fifth failed attempt is held for review immediately',async()=>{
    for(const status of ['processing','sending']){
      const job=await seed({status,attempts:5});
      assert.equal(await advance(job,'retry','graph_rejected_429',3600),true);
      const saved=await row(job.id);
      assert.equal(saved.status,'review');assert.equal(saved.attempts,5);
      assert.equal(saved.claim_id,null);assert.equal(saved.lease_until,null);
      assert.match(saved.reason,/attempt limit.*graph_rejected_429/);
    }
    assert.equal(await claim(),null);
  });

  await check('exhausted retries and expired preparation cannot create a sixth automatic claim',async()=>{
    const jobs=[await seed({status:'retry',attempts:5}),await seed({status:'retry',attempts:12,available:3600}),
      await seed({status:'processing',attempts:5,lease:-1})];
    const active=await seed({status:'processing',attempts:5});
    const recoverable=await seed({status:'processing',attempts:4,lease:-1});
    const result=await claim();assert.equal(result.document_id,recoverable.id);
    assert.notEqual(result.claim_id,recoverable.claim);assert.equal((await row(recoverable.id)).attempts,5);
    assert.equal(await advance(recoverable,'sending'),false,'an expired claim cannot send after replacement');
    for(const job of jobs){
      const saved=await row(job.id);assert.equal(saved.status,'review');assert.equal(saved.claim_id,null);
    }
    assert.equal((await row(active.id)).status,'processing','the active final attempt may finish');
    assert.equal(await claim(),null);
    assert.equal(await advance({id:recoverable.id,claim:result.claim_id},'sending'),true);
    assert.equal(await advance({id:recoverable.id,claim:result.claim_id},'accepted'),true);
  });

  await check('expired sends are never replayed and current sends may still acknowledge',async()=>{
    for(const attempts of [1,5]){
      const job=await seed({status:'sending',attempts,lease:-1});
      assert.equal(await claim(),null);
      const saved=await row(job.id);assert.equal(saved.status,'review');assert.match(saved.reason,/Sending timed out/);
      assert.equal(saved.claim_id,null);assert.equal(await advance(job,'accepted'),false);
    }
    const active=await seed({status:'sending',attempts:5});
    assert.equal(await claim(),null);
    await root();await db.exec("update rr_lease_private.operator_mail_sender set grant_id=null");
    assert.equal(await advance(active,'accepted'),true,'disabling transport preserves an in-flight acknowledgement');
    await root();await db.exec('update rr_lease_private.operator_mail_sender set grant_id=gen_random_uuid()');
  });

  await check('provider cooldown is validated and never shortens existing backoff',async()=>{
    const job=await seed({status:'sending',attempts:1});
    for(const delay of [null,0,-1,86401]){
      await assert.rejects(()=>advance(job,'retry','throttled',delay),{code:'22023'});
      assert.equal((await row(job.id)).status,'sending','invalid cooldown cannot change the claim');
    }
    assert.equal(await advance({...job,claim:randomUUID()},'retry','throttled',7200),false);
    assert.equal(await advance(job,'accepted',null,7200),false);
    assert.equal(await advance(job,'retry','throttled',7200),true);
    const saved=await row(job.id);
    assert.ok(Number(saved.delay)>=7200&&Number(saved.delay)<7202);
    assert.equal(await claim(),null,'provider cooldown blocks the next claim');
    const short=await seed({status:'sending',attempts:4});
    assert.equal(await advance(short,'retry','throttled',1),true);
    assert.ok(Number((await row(short.id)).delay)>=480,'native backoff remains the minimum');
    const max=await seed({status:'processing',attempts:1});
    assert.equal(await advance(max,'retry','throttled',86400),true);
    assert.ok(Number((await row(max.id)).delay)>=86400);
    await root();await db.query("update rr_lease_private.pod_mail_outbox set available_at=clock_timestamp()-interval '1 second' where document_id=$1",[job.id]);
    const next=await claim();assert.equal(next.document_id,job.id);assert.notEqual(next.claim_id,job.claim);
  });

  await check('only service role can claim or advance either RPC signature',async()=>{
    const job=await seed({status:'processing',attempts:1});
    for(const role of ['anon','authenticated']){
      await db.exec('reset role;set role '+role);
      await assert.rejects(()=>value('public.rr_office_pod_mail_claim()'),{code:'42501'});
      await assert.rejects(()=>value('public.rr_office_pod_mail_advance($1,$2,$3,$4)',[job.id,job.claim,'retry',null]),{code:'42501'});
      await assert.rejects(()=>value('public.rr_office_pod_mail_advance($1,$2,$3,$4,$5)',[job.id,job.claim,'retry',null,120]),{code:'42501'});
    }
    await root();
    assert.equal(await value("(select pronargdefaults from pg_proc where oid='public.rr_office_pod_mail_advance(uuid,uuid,text,text)'::regprocedure)"),1);
    assert.equal(await value("(select pronargdefaults from pg_proc where oid='public.rr_office_pod_mail_advance(uuid,uuid,text,text,integer)'::regprocedure)"),0);
    await assert.rejects(()=>service('public.rr_lease_pod_mail_reconcile($1,false,$2)',[job.id,'Provider confirmed non-delivery']),{code:'42501'});
  });

  await check('verified office recovery resets the budget and preserves authorization and history',async()=>{
    for(const reviewer of [owner,admin]){
      const job=await seed({status:'review',attempts:5});
      await actor(outsider);
      assert.equal(await value('public.rr_lease_pod_mail_reconcile($1,false,$2)',[job.id,'Provider confirmed non-delivery']),false);
      await actor(reviewer);
      await assert.rejects(()=>value('public.rr_lease_pod_mail_reconcile($1,false,$2)',[job.id,'no']),{code:'22023'});
      assert.equal(await value('public.rr_lease_pod_mail_reconcile($1,false,$2)',[job.id,'Provider confirmed non-delivery']),true);
      const saved=await row(job.id);assert.equal(saved.status,'retry');assert.equal(saved.attempts,0);
      assert.equal(saved.reconciliation_history[0].reviewed_by,reviewer);
      assert.equal(saved.reconciliation_history[0].prior_attempts,5);
      const resumed=await claim();assert.equal(resumed.document_id,job.id);assert.equal((await row(job.id)).attempts,1);
      assert.equal(await advance({id:job.id,claim:resumed.claim_id},'review'),true);
    }
    const received=await seed({status:'review',attempts:5});
    await actor(owner);assert.equal(await value('public.rr_lease_pod_mail_reconcile($1,true,$2)',[received.id,'Verified mailbox receipt']),true);
    assert.equal((await row(received.id)).attempts,5);assert.equal((await row(received.id)).status,'accepted');
    const foreign=await seed({status:'review',attempts:8,carrier:other,trip:otherLoad});
    await actor(other);assert.equal(await value('public.rr_lease_pod_mail_reconcile($1,false,$2)',[foreign.id,'Provider confirmed non-delivery']),true);
    assert.equal((await row(foreign.id)).attempts,8,'the office cap does not change other carriers');
    assert.equal(await claim(),null);
  });

  await check('an explicitly requested original copy still gets its first attempt',async()=>{
    const job=await seed({status:'accepted',attempts:8});
    await root();await db.query('insert into public.rr_lease_documents values($1,$2,$3,true,100)',[job.id,load,'pod']);
    assert.equal(await service('public.rr_request_pod_office_copy($1,$2)',[job.id,load]),'queued');
    assert.equal((await row(job.id)).status,'pending');
    const next=await claim();assert.equal(next.document_id,job.id);assert.equal((await row(job.id)).attempts,9);
    assert.equal(await advance({id:job.id,claim:next.claim_id},'sending'),true);
    assert.equal(await advance({id:job.id,claim:next.claim_id},'accepted'),true);
    assert.equal(await claim(),null);
  });

  for(const kind of ['office','broker','facility'])await check(kind+' arrival cooldown preserves existing caps and claim isolation',async()=>{
    const prefix=kind==='office'?'':kind+'_';
    const claimColumn=kind==='office'?'claim_id':prefix+'claim';
    const rpc='public.rr_'+kind+'_arrival_mail_advance';
    const arrivalRow=async id=>{
      await root();return (await db.query(`select *,extract(epoch from ${prefix}available_at-clock_timestamp()) delay
        from rr_lease_private.driver_stop_arrivals where id=$1`,[id])).rows[0];
    };
    const seedArrival=async(attempts,lease=180)=>{
      const id=randomUUID(),claim=randomUUID();await root();
      await db.query(`insert into rr_lease_private.driver_stop_arrivals(id,load_id,carrier_user_id,stop_key,kind,sole_legacy,
        kind_keys,stop_snapshot,driver_name,actor,status) values($1,$2,$3,$4,'delivery',false,array[$4],
          '{"number":1,"place":"Fixture"}','Fixture driver',$3,'accepted')`,[id,load,owner,id]);
      await db.query(`update rr_lease_private.driver_stop_arrivals set ${prefix}status='sending',${prefix}attempts=$2,
        ${claimColumn}=$3,${prefix}lease_until=clock_timestamp()+make_interval(secs=>$4),
        ${prefix}available_at=clock_timestamp()-interval '1 minute' where id=$1`,[id,attempts,claim,lease]);
      return {id,claim};
    };
    const mark=(job,status,delay)=>service(rpc+'($1,$2,$3,$4,$5)',[job.id,job.claim,status,'graph_rejected_429',delay]);
    const next=()=>service('public.rr_stop_notice_claim(true)');
    const job=await seedArrival(1);
    for(const role of ['anon','authenticated']){
      await db.exec('reset role;set role '+role);
      await assert.rejects(()=>value(rpc+'($1,$2,$3,$4,$5)',[job.id,job.claim,'retry',null,7200]),{code:'42501'});
    }
    await root();
    assert.equal(await value(`(select pronargdefaults from pg_proc where oid='${rpc}(uuid,uuid,text,text)'::regprocedure)`),1);
    assert.equal(await value(`(select pronargdefaults from pg_proc where oid='${rpc}(uuid,uuid,text,text,integer)'::regprocedure)`),0);
    for(const delay of [null,0,86401]){
      await assert.rejects(()=>mark(job,'retry',delay),{code:'22023'});
      assert.equal((await arrivalRow(job.id))[prefix+'status'],'sending');
    }
    assert.equal(await mark({...job,claim:randomUUID()},'retry',7200),false);
    assert.equal(await mark(job,'accepted',7200),false);
    const before=await arrivalRow(job.id);
    assert.equal(await mark(job,'retry',7200),true);
    const saved=await arrivalRow(job.id);
    assert.equal(saved[prefix+'status'],'retry');assert.equal(saved[claimColumn],null);
    assert.ok(Number(saved.delay)>7198&&Number(saved.delay)<=7200);
    for(const sibling of ['office','broker','facility'].filter(x=>x!==kind)){
      const p=sibling==='office'?'':sibling+'_';
      assert.equal(saved[p+'status'],before[p+'status']);assert.deepEqual(saved[p+'available_at'],before[p+'available_at']);
    }
    assert.equal(await next(),null,'provider cooldown blocks the automatic arrival claim');
    const short=await seedArrival(4);assert.equal(await mark(short,'retry',1),true);
    assert.ok(Number((await arrivalRow(short.id)).delay)>478,'the existing exponential delay remains the minimum');
    const exhausted=await seedArrival(5);assert.equal(await mark(exhausted,'retry',7200),true);
    assert.equal((await arrivalRow(exhausted.id))[prefix+'status'],'review');
    const expired=await seedArrival(1,-1);assert.equal(await next(),null);
    assert.equal((await arrivalRow(expired.id))[prefix+'status'],'review','an expired send stays held');
    assert.equal(await mark(expired,'retry',7200),false,'the expired claim cannot requeue the message');
    await root();await db.query(`update rr_lease_private.driver_stop_arrivals set ${prefix}available_at=clock_timestamp()-interval '1 second' where id=$1`,[job.id]);
    const resumed=await next();assert.equal(resumed.arrival_id,job.id);assert.notEqual(resumed.claim_id,job.claim);
  });
});
