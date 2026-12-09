// Disposable PostgreSQL. Exercise the production reservation and handoff state
// machine against synthetic validation results; no email, Auth or live data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const migration=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const section=(sql,start,end)=>{
  const a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0&&b>a);return sql.slice(a,b);
};

test('delivery review prevents overlapping resubmission across changed selections and sessions',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const [load,actor,otherActor,a,b,c]=Array.from({length:6},()=>randomUUID());
  const stop='11111111111111111111111111111111-1',recipient='broker@example.invalid';
  const query=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const reset=()=>db.exec('reset role;truncate rr_lease_private.arrival_pod_mail;set role service_role');
  const source=await migration('20261205002000_stop_document_review_mail');
  await db.exec(`
    create role anon;create role authenticated;create role service_role;
    create schema rr_lease_private;
    create table public.rr_lease_loads(id uuid primary key);
    insert into public.rr_lease_loads values ('${load}');
    create table rr_lease_private.document_chunks(document_id uuid,chunk_index integer,bytes bytea);
    ${section(await migration('20261204150000_arrival_pod_mail'),'create table rr_lease_private.arrival_pod_mail','create function rr_lease_private.arrival_pod_context')}
    ${section(source,'alter table rr_lease_private.arrival_pod_mail','create function rr_lease_private.arrival_pod_context')}
    create function rr_lease_private.pod_office_mail_carrier() returns uuid language sql as $$select '${actor}'::uuid$$;
    create function rr_lease_private.arrival_pod_context(uuid,uuid,text,uuid[],text,timestamptz,text)
    returns jsonb language plpgsql as $$begin
      if $1 not in ('${actor}','${otherActor}') or $2<>'${load}' or $3<>'${stop}' then
        raise insufficient_privilege using message='Fixture scope denied';
      end if;
      return jsonb_build_object('recipient',$5,'arrivedAt',$6,'purpose',$7,'loadNumber','FIXTURE',
        'documents',(select jsonb_agg(jsonb_build_object('id',id,'backend','storage') order by id) from unnest($4) id));
    end$$;
    ${section(source,'create function public.rr_claim_arrival_pod_mail','-- Only a provider-accepted handoff')}
    revoke all on function public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean,text),
      public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean),
      public.rr_advance_arrival_pod_mail(uuid,uuid,text) from public,anon,authenticated,service_role;
    grant execute on function public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean,text),
      public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean),
      public.rr_advance_arrival_pod_mail(uuid,uuid,text) to service_role;
  `);
  await db.exec(await migration('20261209192509_delivery_review_overlap_guard'));
  const claim=(ids,{who=actor,to=recipient,statusOnly=false,purpose='delivery_review'}={})=>
    query('select public.rr_claim_arrival_pod_mail($1,$2,$3,$4,$5,$6,$7,$8)',
      [who,load,stop,ids,to,purpose==='arrival'?'2026-12-01T12:00:00Z':null,statusOnly,purpose]);
  const mark=(job,status)=>query('select public.rr_advance_arrival_pod_mail($1,$2,$3)',[job.jobId,job.claim,status]);
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(claim([a]),{code:'42501'});
    await db.exec('reset role');
  }
  for(const status of ['preparing','sending','review','accepted']){
    await reset();
    const first=await claim([a]);
    if(status!=='preparing')assert.equal(await mark(first,'sending'),true);
    if(['review','accepted'].includes(status))assert.equal(await mark(first,status),true);
    assert.equal((await claim([a],{who:otherActor})).status,status==='preparing'?'sending':status,
      'the exact set recovers its existing state across sessions');
    for(const statusOnly of [true,false]){
      const overlap=await claim([a,b],{who:otherActor,statusOnly});
      assert.equal(overlap.status,'review');assert.equal(overlap.claim,undefined);
      assert.equal(overlap.jobId,undefined);
    }
    assert.equal((await claim([a],{to:'changed-broker@example.invalid'})).status,'review');
    const disjoint=await claim([b],{who:otherActor});
    assert.equal(disjoint.status,'preparing');
    assert.equal(await mark(disjoint,'sending'),true);
    await db.exec('reset role');
    assert.equal(await query('select count(*)::int from rr_lease_private.arrival_pod_mail'),2,
      'blocked changed selections never create a queue row');
  }
  await reset();
  const both=await claim([b,a]);
  assert.equal(await mark(both,'sending'),true);assert.equal(await mark(both,'accepted'),true);
  assert.equal((await claim([a,b])).status,'accepted','checkbox order is not a new selection');
  assert.equal((await claim([a])).status,'review','a subset cannot resend an accepted original');

  await reset();
  const retry=await claim([a]);
  assert.equal(await mark(retry,'retry'),true);
  const replaced=await claim([a,b]);
  assert.equal(replaced.status,'preparing','an explicitly unsent attempt may change selection');
  assert.equal(await mark(retry,'sending'),false,'an old claim cannot escape after replacement');

  await reset();
  const expired=await claim([a]);
  await db.exec("reset role;update rr_lease_private.arrival_pod_mail set changed_at=now()-interval '3 minutes';set role service_role");
  assert.equal((await claim([a,b])).status,'preparing','expired preparation never reached the provider');
  assert.equal(await mark(expired,'sending'),false,'the expired job cannot later hand off');

  // A second claim reserved before deployment must also fail at the sending
  // boundary once the first packet has reached the provider.
  await reset();
  const earlier=await claim([a]);
  await db.exec('reset role');
  const legacy=await query(`insert into rr_lease_private.arrival_pod_mail(load_id,stop_key,recipient,document_ids,actor,context_digest,status,purpose)
    select load_id,stop_key,recipient,array[$2::uuid,$3::uuid],actor,
      encode(sha256(convert_to(rr_lease_private.arrival_pod_context(actor,load_id,stop_key,array[$2::uuid,$3::uuid],recipient,null,purpose)::text,'UTF8')),'hex'),
      'preparing',purpose
    from rr_lease_private.arrival_pod_mail where id=$1 returning jsonb_build_object('jobId',id,'claim',claim)`,[earlier.jobId,a,c]);
  await db.exec("update rr_lease_private.arrival_pod_mail set status='sending' where id='"+earlier.jobId+"';set role service_role");
  assert.equal(await mark(legacy,'sending'),false);
  assert.equal(await mark(earlier,'accepted'),true,'provider receipts are recorded despite a historical overlap');

  await reset();
  const arrival=await claim([a],{purpose:'arrival'});
  assert.equal(arrival.status,'preparing');
  assert.equal((await claim([a,b],{purpose:'arrival'})).status,'preparing','arrival attachment behavior stays unchanged');
  await assert.rejects(claim([a],{who:randomUUID()}),{code:'42501'});
});
