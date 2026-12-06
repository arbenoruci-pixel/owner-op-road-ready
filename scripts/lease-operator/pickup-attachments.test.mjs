// Disposable PGlite. Reuse the production route keys, document guards, byte
// validation, pickup filing receipts and the original and new RPCs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const migration=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const section=async(name,start,end)=>{
  const sql=await migration(name),a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0 && b>a);
  return sql.slice(a,b);
};

test('pickup originals remain available after loading, including owner additions and safe retries',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const [owner,driver,other,op,load,single]=Array.from({length:6},()=>randomUUID());
  const query=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const as=async user=>db.exec(`reset role;set role authenticated;set request.actor='${user}';`);
  await db.exec(`
    create role anon;create role authenticated;create role service_role;
    create schema auth;create schema rr_lease_private;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.actor',true),'')::uuid$$;
    create table public.rr_lease_operators(id uuid primary key,workspace_kind text,carrier_user_id uuid,driver_user_id uuid,company_archived_at timestamptz);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text,status text,steps jsonb,
      pickup_address text,delivery_address text,pickup_number text,delivery_number text,pickup_at timestamptz,
      delivery_at timestamptz,pickup_timezone text,delivery_timezone text);
    ${await section('20261126073000_leased_operator_workspace','create table public.rr_lease_documents','-- Carrier credentials')}
    ${await section('20261126184000_rr_phase1_step2b_atomic_intake','create function rr_lease_private.step2b_magic','create function public.rr_lease_step2b_commit_upload')}
    ${await section('20261128192000_driver_route_stops','create table rr_lease_private.driver_stop_completions','create function public.rr_lease_driver_route')}
    insert into auth.users values ('${owner}'),('${driver}'),('${other}');
    insert into public.rr_lease_operators values ('${op}','leased','${owner}','${driver}',null);
    insert into public.rr_lease_loads(id,operator_id,load_type,status,steps) values
      ('${load}','${op}','FREIGHT','assigned','[{"kind":"pickup","id":"first"},{"kind":"pickup","id":"second"}]'),
      ('${single}','${op}','FREIGHT','picked_up','[]');
  `);
  await db.exec(await migration('20261202192711_driver_pickup_bol'));
  const route=id=>query(`select jsonb_agg(stop->>'key') from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) stop where l.id=$1`,[id]);
  const [first,second,drop]=await route(load),[solo]=await route(single);
  const list=(stop=first,id=load)=>query('select public.rr_pickup_attachments($1,$2)',[id,stop]);
  const pdf=s=>Buffer.from('%PDF-1.7 '+s),jpeg=s=>Buffer.concat([Buffer.from('ffd8ff','hex'),Buffer.from(s)]);
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  const file=(data,{id=load,stop=first,request=randomUUID(),kind='bol',name='page.pdf',mime='application/pdf',hash=sha(data),legacy=false}={})=>{
    const args=[id,stop,request,name,mime,data.toString('base64'),hash];
    if(legacy)return query('select public.rr_pickup_bol_file($1,$2,$3,$4,$5,$6,$7)',args);
    return query('select public.rr_pickup_attachment_file($1,$2,$3,$4,$5,$6,$7,$8)',[...args,kind]);
  };
  const code=expected=>err=>err.code===expected;
  await as(driver);
  const page1=await file(pdf('existing'),{legacy:true});
  // Existing pickup completion and original must survive the migration and uploads.
  await db.exec(`reset role;insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor) values ('${load}','${first}','${driver}');`);
  await db.exec(await migration('20261206235800_pickup_attachments'));
  for(const role of ['anon','service_role']){
    await db.exec('set role '+role);
    await assert.rejects(list(),code('42501'));
    await assert.rejects(file(pdf('denied')),code('42501'));
    await db.exec('reset role');
  }
  await as(owner);
  assert.deepEqual(await list(),[{...page1,attachment_kind:'bol'}]);
  const sealPhoto=jpeg('sealed'),sealOpts={kind:'seal',mime:'image/jpeg',name:'seal.jpg',request:randomUUID()};
  const seal=await file(sealPhoto,sealOpts);
  assert.equal(seal.kind,'supporting');
  assert.deepEqual(await file(sealPhoto,sealOpts),seal);
  assert.deepEqual(await file(sealPhoto,{...sealOpts,name:'dup.jpg',request:randomUUID()}),seal);
  await assert.rejects(file(sealPhoto,{...sealOpts,kind:'cargo'}),code('23505'));
  await assert.rejects(file(sealPhoto,{...sealOpts,kind:'bol',request:randomUUID()}),code('23505'));
  await assert.rejects(file(sealPhoto,{...sealOpts,kind:'cargo',request:randomUUID()}),code('23505'));
  await assert.rejects(file(sealPhoto,{...sealOpts,request:randomUUID(),stop:second}),code('23505'));
  await assert.rejects(file(pdf('existing'),{id:single,stop:solo}),code('23505'));
  await assert.rejects(file(pdf('bad'),{stop:drop}),code('22023'));
  await assert.rejects(file(pdf('bad'),{stop:'stale'}),code('22023'));
  await assert.rejects(file(pdf('bad'),{kind:'pod'}),code('22023'));
  await assert.rejects(file(pdf('bad'),{mime:'image/jpeg'}),code('22023'));
  await assert.rejects(file(pdf('bad'),{hash:'0'.repeat(64)}),code('22023'));
  await assert.rejects(file(pdf('x'.repeat(2900000))),code('22023'));
  const bytes=pdf('2'.repeat(100000)),page2=await file(bytes);
  assert.equal(page2.chunk_count,3);
  await as(driver);
  assert.deepEqual((await list()).map(d=>d.id),[page1.id,seal.id,page2.id]);
  assert.equal((await query('select public.rr_pickup_bol_list($1,$2)',[load,first])).length,2);
  assert.deepEqual(await list(second),[]);
  await file(jpeg('trailer'),{mime:'image/jpeg',kind:'cargo',stop:second,name:'trailer.jpg'});
  assert.deepEqual((await list(second)).map(d=>d.attachment_kind),['cargo']);
  assert.deepEqual(await query('select public.rr_pickup_bol_list($1,$2)',[load,second]),[]);
  for(let n=0;n<20;n++)await file(pdf('more '+n));
  assert.equal((await list()).length,23);
  await file(pdf('after departure'),{id:single,stop:solo});
  assert.equal((await list(solo,single)).length,1);
  await as(other);
  assert.deepEqual(await list(),[]);
  await assert.rejects(file(pdf('denied')),code('42501'));
  await db.exec('reset role');
  assert.equal(await query("select encode(sha256(string_agg(bytes,''::bytea order by chunk_index)),'hex') from rr_lease_private.document_chunks where document_id=$1",[page2.id]),sha(bytes));
  assert.equal(await query('select status from public.rr_lease_loads where id=$1',[load]),'assigned');
  assert.equal(await query('select count(*)::int from rr_lease_private.driver_stop_completions'),1);
  await db.exec(`update public.rr_lease_operators set driver_user_id='${other}'`);
  await as(driver);
  assert.deepEqual(await list(),[]);
  await assert.rejects(file(pdf('driver changed')),code('42501'));
  await db.exec('reset role;update public.rr_lease_operators set company_archived_at=now()');
  await as(owner);
  assert.deepEqual(await list(),[]);
  await assert.rejects(file(sealPhoto,sealOpts),code('42501'));
  await db.exec("reset role;update public.rr_lease_operators set company_archived_at=null;update public.rr_lease_loads set status='cancelled'");
  await as(owner);
  await assert.rejects(file(sealPhoto,sealOpts),code('42501'));
});
