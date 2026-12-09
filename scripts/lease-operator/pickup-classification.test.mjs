// Local PGlite only. Exercise the actual pickup, receipt and terminal functions
// with synthetic addresses and files. Nothing reaches a mail provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const migration=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
async function section(name,start,end){
  const sql=await migration(name),a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0 && b>a);
  return sql.slice(a,b);
}
test('pickup classification preserves original evidence and safely feeds existing mail and terminal contracts',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const [owner,driver,admin,op,load]=Array.from({length:5},()=>randomUUID());
  const to='broker@example.com',cc='driver@example.com';
  const query=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const as=user=>db.exec(`reset role;set role authenticated;set request.actor='${user}';`);
  const service=()=>db.exec('reset role;set role service_role');
  const setup=sql=>db.exec('reset role;'+sql);
  const denied={code:'42501'},invalid={code:'22023'};
  const terminal='20261205010000_driver_terminal_steps';
  await db.exec(`
    create role anon;create role authenticated;create role service_role;
    create schema auth;create schema rr_lease_private;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now(),
      deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.actor',true),'')::uuid$$;
    create table public.rr_lease_operators(id uuid primary key,workspace_kind text,carrier_user_id uuid,driver_user_id uuid,
      company_archived_at timestamptz,arrival_driver_changed_at timestamptz);
    create table rr_lease_private.operator_invites(operator_id uuid,email text);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text,status text,steps jsonb,
      pickup_address text,delivery_address text,pickup_number text,delivery_number text,pickup_at timestamptz,
      delivery_at timestamptz,pickup_timezone text,delivery_timezone text,broker_rules jsonb,final_pod_id uuid,
      load_number text,billing_channel text);
    create table public.rr_lease_mail_events(document_id uuid,rejected_at timestamptz);
    create table rr_lease_private.pod_addenda(load_id uuid,document_id uuid,file_name text);
    create table rr_lease_private.ratecon_test_loads(load_id uuid);
    create table rr_lease_private.driver_stop_arrivals(load_id uuid,stop_key text,kind text,arrived_at timestamptz,
      actor uuid,carrier_user_id uuid);
    create table rr_lease_private.arrival_pod_mail(load_id uuid,recipient text,document_ids uuid[],status text,changed_at timestamptz);
    create function rr_lease_private.pod_office_mail_carrier() returns uuid language sql as $$select '${owner}'::uuid$$;
    create function rr_lease_private.add_arrival_state(uuid,jsonb) returns jsonb language sql as $$
      select jsonb_agg(s||jsonb_build_object('arrivedAt',a.arrived_at)) from jsonb_array_elements($2) s
        left join rr_lease_private.driver_stop_arrivals a on a.load_id=$1 and a.stop_key=s->>'key'
    $$;
    ${await section('20261126073000_leased_operator_workspace','create table public.rr_lease_documents','-- Carrier credentials')}
    ${await section('20261126184000_rr_phase1_step2b_atomic_intake','create function rr_lease_private.step2b_magic','create function public.rr_lease_step2b_commit_upload')}
    ${await section('20261128192000_driver_route_stops','create table rr_lease_private.driver_stop_completions','create function public.rr_lease_driver_route')}
    insert into auth.users(id,email) values ('${owner}','owner@example.com'),('${driver}','${cc}'),('${admin}','other@example.com');
    insert into public.rr_lease_operators values ('${op}','leased','${owner}','${driver}',null,null);
    insert into rr_lease_private.operator_invites values ('${op}','${cc}');
    insert into public.rr_lease_loads(id,operator_id,load_type,status,steps,broker_rules,load_number) values
      ('${load}','${op}','FREIGHT','assigned','[{"kind":"pickup","id":"one","detail":"Send BOL. Wait for broker clearance."},{"kind":"pickup","id":"two"}]','{"brokerEmail":"${to}"}','SYN');
  `);
  for(const name of ['20261202192711_driver_pickup_bol','20261202192732_broker_pickup_bol_mail','20261206235800_pickup_attachments'])await db.exec(await migration(name));
  await db.exec(`
    ${await section(terminal,'create table rr_lease_private.terminal_stop_progress','create function rr_lease_private.start_terminal_stop')}
    ${await section(terminal,'create function rr_lease_private.terminal_stop_rules','-- Keep a driver')}
    ${await section(terminal,'create function public.rr_driver_terminal_step','create or replace function public.rr_lease_driver_stop_done')}
    ${await section('20261205002000_stop_document_review_mail','create function public.rr_driver_stop_mail_receipts','revoke all on function')}
  `);
  await db.exec(await migration('20261206235900_pickup_loading'));
  await db.exec(await migration('20261206235930_pickup_wizard'));
  await db.exec(await migration('20261206235945_pickup_mail_parts'));
  const guardBefore=await query("select pg_get_functiondef('rr_lease_private.document_guard()'::regprocedure)");
  await db.exec(await migration('20261209191710_pickup_attachment_classification'));
  assert.equal(await query("select pg_get_functiondef('rr_lease_private.document_guard()'::regprocedure)"),guardBefore);

  await as(driver);
  const route=()=>query('select public.rr_lease_driver_route($1)',[load]);
  const [first,second,drop]=(await route()).map(s=>s.key);
  const files=()=>query('select public.rr_pickup_attachments($1,$2)',[load,first]);
  const bols=()=>query('select public.rr_pickup_bol_list($1,$2)',[load,first]);
  const reclassify=(id,next,expected,stop=first,idLoad=load)=>query('select public.rr_pickup_attachment_reclassify($1,$2,$3,$4,$5)',[idLoad,stop,id,next,expected]);
  const originals=new Map();
  async function file(kind,body,{legacy=false,stop=first,request=randomUUID(),name=kind+'.pdf'}={}){
    const bytes=Buffer.from('%PDF-1.7 '+body),hash=createHash('sha256').update(bytes).digest('hex');
    const args=[load,stop,request,name,'application/pdf',bytes.toString('base64'),hash];
    const result=await query(legacy?'select public.rr_pickup_bol_file($1,$2,$3,$4,$5,$6,$7)':
      'select public.rr_pickup_attachment_file($1,$2,$3,$4,$5,$6,$7,$8)',legacy?args:[...args,kind]);
    assert.ok(result?.id,'a newly inserted original is visible to the receipt wrapper');
    originals.set(result.id,{bytes,args,kind,legacy});
    return result;
  }
  const replay=(id,kind=originals.get(id).kind)=>{
    const o=originals.get(id);
    return query(o.legacy?'select public.rr_pickup_bol_file($1,$2,$3,$4,$5,$6,$7)':
      'select public.rr_pickup_attachment_file($1,$2,$3,$4,$5,$6,$7,$8)',o.legacy?o.args:[...o.args,kind]);
  };
  const claim=ids=>query('select public.rr_claim_pickup_mail($1,$2,$3,$4,$5,$6)',[driver,load,first,ids,to,cc]);
  const mark=(job,status)=>query('select public.rr_advance_pickup_mail($1,$2,$3)',[job.jobId,job.claim,status]);
  const step=action=>query('select public.rr_driver_terminal_step($1,$2,$3)',[load,first,action]);
  const physical=()=>query(`select jsonb_build_object(
    'documents',(select jsonb_agg(to_jsonb(d) order by d.id) from public.rr_lease_documents d),
    'filings',(select jsonb_agg(to_jsonb(f) order by f.actor,f.request_id) from rr_lease_private.pickup_bol_filings f),
    'chunks',(select jsonb_agg(jsonb_build_object('id',document_id,'index',chunk_index,'hash',encode(sha256(bytes),'hex')) order by document_id,chunk_index) from rr_lease_private.document_chunks))`);
  const auditCount=()=>query('select count(*)::int from rr_lease_private.pickup_attachment_classification_audit');

  // Reproduce a four-file pickup whose paper BOL was selected as a seal photo.
  const cargo1=await file('cargo','first cargo'),cargo2=await file('cargo','second cargo');
  const mislabeled=await file('seal','this page is the BOL'),seal=await file('seal','seal photo');
  const otherStop=await file('bol','legacy second-pickup original',{legacy:true,stop:second});
  const ids=[mislabeled.id,cargo1.id,cargo2.id,seal.id];
  assert.deepEqual((await files()).map(d=>d.kind),['supporting','supporting','supporting','supporting']);
  assert.deepEqual(await bols(),[]);
  await setup(`insert into rr_lease_private.driver_stop_arrivals values ('${load}','${first}','pickup',now()-interval '1 hour','${driver}','${owner}');
    insert into rr_lease_private.terminal_stop_progress(load_id,stop_key,checked_in_at,handled_at)
      values ('${load}','${first}',now()-interval '30 minutes',now()-interval '10 minutes');`);
  const unchanged=await physical();
  await as(driver);
  await assert.rejects(step('complete'),invalid);
  await service();
  await assert.rejects(claim(ids),denied);

  // The correction can repair completed paperwork without rewriting completion.
  await setup(`insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor)
    values ('${load}','${first}','${driver}');`);
  const completionBefore=await query('select to_jsonb(c) from rr_lease_private.driver_stop_completions c');
  for(const role of ['anon','service_role']){
    await db.exec('set role '+role);
    await assert.rejects(reclassify(mislabeled.id,'bol','seal'),denied);
    await assert.rejects(db.query('select * from rr_lease_private.pickup_effective_documents'),denied);
    await db.exec('reset role');
  }
  await as(admin);
  await assert.rejects(reclassify(mislabeled.id,'bol','seal'),denied);
  await as(driver);
  await assert.rejects(reclassify(mislabeled.id,'bol','seal',drop),invalid);
  await assert.rejects(reclassify(mislabeled.id,'bol','seal',second),denied);
  await assert.rejects(reclassify(mislabeled.id,'bol','seal',first,randomUUID()),denied);
  await assert.rejects(reclassify(mislabeled.id,'pod','seal'),invalid);
  await assert.rejects(reclassify(mislabeled.id,'bol','cargo'),invalid);
  await assert.rejects(db.query('select * from rr_lease_private.pickup_attachment_classifications'),denied);
  await assert.rejects(db.query('select rr_lease_private.pickup_attachment_file_original($1,$2,$3,$4,$5,$6,$7,$8)',
    [...originals.get(mislabeled.id).args,'seal']),denied);

  await as(owner);
  const corrected=await reclassify(mislabeled.id,'bol','seal');
  assert.equal(corrected.id,mislabeled.id);
  assert.equal(corrected.kind,'bol');
  assert.equal(corrected.attachment_kind,'bol');
  assert.equal(corrected.submitted_attachment_kind,'seal');
  assert.equal(corrected.sha256,mislabeled.sha256);
  assert.equal(corrected.created_at,mislabeled.created_at);
  assert.deepEqual(await reclassify(mislabeled.id,'bol','seal'),corrected,'same desired type is idempotent');
  await setup('');
  assert.deepEqual(await physical(),unchanged,'every original, original filing, chunk, hash and timestamp remains unchanged');
  assert.deepEqual(await query('select to_jsonb(c) from rr_lease_private.driver_stop_completions c'),completionBefore);
  assert.equal(await auditCount(),1);
  const audit=await query('select to_jsonb(a) from rr_lease_private.pickup_attachment_classification_audit a');
  assert.deepEqual([audit.actor,audit.previous_kind,audit.attachment_kind,audit.stop_key],[owner,'seal','bol',first]);
  await assert.rejects(db.query("update public.rr_lease_documents set kind='bol' where id=$1",[mislabeled.id]),/Original data is immutable/);
  await as(driver);
  const retry=await replay(mislabeled.id);
  assert.deepEqual([retry.id,retry.kind,retry.attachment_kind,retry.submitted_attachment_kind],[mislabeled.id,'bol','bol','seal']);
  await assert.rejects(replay(mislabeled.id,'bol'),{code:'23505'});
  assert.deepEqual((await bols()).map(d=>d.id),[mislabeled.id]);
  assert.deepEqual((await route())[0].bolFiles.map(d=>d.id),[mislabeled.id]);
  assert.equal((await files()).find(d=>d.id===mislabeled.id).attachment_kind,'bol');

  // Legacy BOL retries retain their upload identity even after a correction away
  // from BOL; the current effective BOL list correctly excludes that document.
  const priorLegacy=await reclassify(otherStop.id,'cargo','bol',second);
  assert.equal(priorLegacy.kind,'supporting');
  const legacyRetry=await replay(otherStop.id);
  assert.deepEqual([legacyRetry.id,legacyRetry.kind,legacyRetry.attachment_kind],[otherStop.id,'supporting','cargo']);
  await assert.rejects(reclassify(otherStop.id,'seal','bol',second),invalid);

  // The real claim reads the effective view with FOR SHARE and returns all
  // original IDs and exact original bytes. Corrections freeze before handoff.
  await service();
  const job=await claim(ids);
  assert.equal(job.status,'preparing');
  assert.deepEqual(job.documentIds,ids);
  assert.deepEqual(job.files.map(d=>d.kind),['bol','cargo','cargo','seal']);
  assert.deepEqual(job.files.map(d=>d.id),ids);
  for(const doc of job.files)assert.deepEqual(Buffer.from(doc.bytes,'base64'),originals.get(doc.id).bytes);
  await as(driver);
  await assert.rejects(reclassify(cargo1.id,'seal','cargo'),invalid);
  await service();
  assert.equal(await mark(job,'sending'),true);
  await as(owner);
  await assert.rejects(reclassify(mislabeled.id,'seal','bol'),invalid);
  await service();
  assert.equal(await mark(job,'retry'),true);
  await as(owner);
  await reclassify(cargo1.id,'seal','cargo');
  await reclassify(cargo1.id,'cargo','seal');
  await service();
  const final=await claim(ids);
  assert.equal(await mark(final,'sending'),true);
  assert.equal(await mark(final,'accepted'),true);
  await as(driver);
  await assert.rejects(reclassify(mislabeled.id,'seal','bol'),invalid);
  assert.deepEqual((await query('select public.rr_driver_stop_mail_receipts($1)',[load])).map(r=>r.documentId),[mislabeled.id]);
  // An uncertain handoff and a resumable partial packet must stay frozen too.
  // These transactions isolate synthetic receipt variants from the real path above.
  for(const fixture of [
    "update rr_lease_private.pickup_mail_packets set status='review',sent_parts=0",
    "update rr_lease_private.pickup_mail_packets set status='retry',sent_parts=1,part_ends=array[1,4]",
    `delete from rr_lease_private.pickup_mail_packets;
      insert into rr_lease_private.pickup_bol_mail(document_id,stop_key,recipient,actor,status)
      values ('${mislabeled.id}','${first}','${to}','${driver}','accepted')`,
    `delete from rr_lease_private.pickup_mail_packets;
      update rr_lease_private.terminal_stop_progress set manually_sent_at=now(),
        manually_sent_document_id='${mislabeled.id}',manually_sent_recipient='${to}'`,
  ]){
    await db.exec('reset role;begin;'+fixture);
    await as(owner);
    await assert.rejects(reclassify(cargo1.id,'seal','cargo'),invalid);
    await db.exec('rollback;reset role');
  }
  await setup('');
  const docsAfter=await physical();
  assert.deepEqual(docsAfter,unchanged,'mail and classification never change the immutable upload evidence');
  await db.exec(`update public.rr_lease_loads set status='closed' where id='${load}'`);
  await as(driver);
  assert.deepEqual((await bols()).map(d=>d.id),[mislabeled.id],'completed history can safely resolve the effective BOL');
  assert.equal((await files()).find(d=>d.id===mislabeled.id).attachment_kind,'bol');
  await assert.rejects(reclassify(mislabeled.id,'seal','bol'),denied);
  await setup(`update public.rr_lease_loads set status='assigned';update public.rr_lease_operators set driver_user_id='${admin}'`);
  await as(driver);
  assert.deepEqual(await files(),[]);
  await assert.rejects(reclassify(mislabeled.id,'seal','bol'),denied);
  await setup('update public.rr_lease_operators set company_archived_at=now()');
  await as(owner);
  assert.deepEqual(await files(),[]);
  await assert.rejects(reclassify(mislabeled.id,'seal','bol'),denied);
});

