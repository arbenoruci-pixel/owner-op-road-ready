// Disposable PGlite integration; no network, production data, or email actions.
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const read=name=>readFileSync(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const extract=(name,fn)=>{
 const text=read(name),start=text.search(new RegExp('create(?: or replace)? function '+fn.replaceAll('.','\\.')+'\\('));
 assert.ok(start>=0,fn);return text.slice(start,text.indexOf('$$;',start)+3);
};
try{
await db.exec(`
create role anon;create role authenticated;create role service_role;
create schema auth;create schema rr_lease_private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_user_id uuid,workspace_kind text,company_archived_at timestamptz);
create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text,cancelled_at timestamptz,status text,final_pod_id uuid,pod_received_at timestamptz);
create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text,file_name text,mime_type text,byte_size integer,sha256 text,storage_backend text,storage_path text,is_ready bool,is_current bool default false,operator_visible bool,created_at timestamptz default now(),chunk_count integer generated always as ((byte_size+49151)/49152) stored);
create table rr_lease_private.document_chunks(document_id uuid,chunk_index int,bytes bytea,primary key(document_id,chunk_index));
create table rr_lease_private.load_supplements(document_id uuid primary key,actor uuid,category text,created_at timestamptz default now());
create table rr_lease_private.product_returns(id uuid primary key,load_id uuid,owner_id uuid,resolved_at timestamptz,resolved_by uuid,resolution text,state text);
create function rr_lease_private.company_access(owner_id uuid,actor uuid) returns bool language sql as $$select owner_id=actor$$;
${extract('20261126195500_rr_phase1_step2c_mail_and_assignment','rr_lease_private.step2c_lock_carrier')}
create function rr_lease_private.step2b_magic(raw bytea,mime text) returns bool language sql as $$select substring(raw from 1 for 4)=convert_to('%PDF','UTF8')$$;
create function public.rr_lease_driver_route(load_id uuid) returns jsonb language sql as $$select '[]'::jsonb$$;
${extract('20261126073000_leased_operator_workspace','public.rr_lease_original_ready')}
${extract('20261218032724_myload_supplements_product_returns_and_invoice_holds','rr_lease_private.product_return_open')}
insert into public.rr_lease_operators values('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000010',null,'carrier',null);
insert into public.rr_lease_operators values('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000011','leased',null);
insert into public.rr_lease_loads values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','FREIGHT',null,'delivered','00000000-0000-4000-8000-000000000099',now()),('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','FREIGHT',null,'delivered',null,now());
insert into rr_lease_private.product_returns(id,load_id,owner_id,state) values('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000010','review'),('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000010','review');
`);
await db.exec(extract('20261218162742_invoice_supplement_packet','rr_lease_private.invoice_supplement_original_ok'));
await db.exec(read('20261218162754_return_resolution_evidence'));
// Exercise the unchanged return trigger without scheduling or sending an invoice.
await db.exec(`create table rr_lease_private.test_clock(load_id uuid primary key,calls int);
 create function rr_lease_private.reset_invoice_clock(k uuid) returns void language sql as $$
  insert into rr_lease_private.test_clock values(k,1) on conflict(load_id) do update set calls=test_clock.calls+1$$;
 ${extract('20261218074000_firstline_quiet_hour','rr_lease_private.watch_final_pod')}
 create trigger watch_final_return after update of resolved_at on rr_lease_private.product_returns
 for each row execute function rr_lease_private.watch_final_pod();`);
const owner='00000000-0000-4000-8000-000000000010',driver='00000000-0000-4000-8000-000000000011',load='00000000-0000-4000-8000-000000000002',other='00000000-0000-4000-8000-000000000003',ret='00000000-0000-4000-8000-000000000004';
async function who(id){await db.exec('reset role;set role authenticated');await db.query(`select set_config('request.jwt.claim.sub',$1,false)`,[id]);}
async function attach(l,category,txt){const q=await db.query(`select public.rr_add_load_supplement($1,$2,'return.pdf','application/pdf',encode(convert_to($3,'UTF8'),'base64'),encode(sha256(convert_to($3,'UTF8')),'hex')) result`,[l,category,txt]);return q.rows[0].result.id;}
async function resolve(ids,note='Returned goods received'){return (await db.query(`select public.rr_resolve_product_return_with_evidence($1,$2,$3::uuid[]) result`,[ret,note,ids])).rows[0].result;}
await who(owner);
const doc=await attach(load,'pod','%PDF synthetic return proof');
assert.equal(await attach(load,'pod','%PDF synthetic return proof'),doc,'upload retry idempotent');
const wrong=await attach(other,'pod','%PDF other load');
await assert.rejects(db.query(`select public.rr_add_load_supplement($1,'pod','bad.pdf','application/pdf',encode(convert_to('%PDF wrong hash','UTF8'),'base64'),repeat('f',64))`,[load]),/checksum mismatch/);
const unreadied=await attach(load,'pod','%PDF unready');
const receipt=await attach(load,'document','%PDF received return receipt');
const photo=await attach(load,'document','%PDF wrong classification');
const corrupt=await attach(load,'pod','%PDF corrupt retained original');
await db.exec('reset role');
await db.query(`update rr_lease_private.document_chunks set bytes=convert_to('changed','UTF8') where document_id=$1`,[corrupt]);
await db.query(`update public.rr_lease_documents set is_ready=false where id=$1`,[unreadied]);
await db.query(`update rr_lease_private.load_supplements set category='return_photo' where document_id=$1`,[photo]);
await who(owner);
for(const ids of [null,[],[null],[doc,doc],[wrong],[unreadied],[photo],[corrupt],['00000000-0000-4000-8000-000000000088']])await assert.rejects(resolve(ids));
const candidates=(await db.query(`select public.rr_product_return_resolution_documents($1) result`,[ret])).rows[0].result;
assert.deepEqual(candidates.map(x=>x.id).sort(),[doc,receipt].sort());
await who(driver);await assert.rejects(resolve([doc]),/Office resolution required/);
assert.deepEqual((await db.query(`select public.rr_product_return_resolution_documents($1) result`,[ret])).rows[0].result,[]);
await who('00000000-0000-4000-8000-000000000012');await assert.rejects(attach(load,'pod','%PDF outsider'),/Assigned freight unavailable/);
await assert.rejects(resolve([doc]),/Office resolution required/);
// Archived or reassigned operator access cannot release an existing return.
await db.exec('reset role');await db.query(`update public.rr_lease_operators set company_archived_at=now() where workspace_kind='leased'`);
await who(owner);await assert.rejects(resolve([doc]),/Office resolution required/);
await db.exec('reset role');await db.query(`update public.rr_lease_operators set company_archived_at=null,carrier_user_id='00000000-0000-4000-8000-000000000012' where workspace_kind='leased'`);
await who(owner);await assert.rejects(resolve([doc]),/Office resolution required/);
await db.exec('reset role');await db.query(`update public.rr_lease_operators set carrier_user_id=$1 where workspace_kind='leased'`,[owner]);
// Simulate an assignment change while awaiting the carrier lock. The second
// access check must reject it; all of the injected change rolls back with it.
await db.exec(`alter function rr_lease_private.step2c_lock_carrier(uuid) rename to test_original_carrier_lock;
 create function rr_lease_private.step2c_lock_carrier(owner_id uuid) returns void language plpgsql as $$begin
  perform rr_lease_private.test_original_carrier_lock(owner_id);
  update public.rr_lease_operators set company_archived_at=now() where workspace_kind='leased';
 end $$;`);
await who(owner);await assert.rejects(resolve([doc]),/Office resolution required/);
await db.exec(`reset role;drop function rr_lease_private.step2c_lock_carrier(uuid);
 alter function rr_lease_private.test_original_carrier_lock(uuid) rename to step2c_lock_carrier;`);
await who(owner);assert.equal(await resolve([doc,receipt]),true);assert.equal(await resolve([receipt,doc]),true);
assert.equal(await resolve([doc,receipt],'Conflicting replacement'),false);assert.equal(await resolve([doc]),false);
await db.exec('reset role');
const rows=(await db.query(`select id,resolved_at,resolution_documents from rr_lease_private.product_returns order by id`)).rows;
assert.ok(rows[0].resolved_at);assert.deepEqual(rows[0].resolution_documents,[doc,receipt].sort());assert.equal(rows[1].resolved_at,null,'other hold unchanged');
assert.equal((await db.query(`select calls from rr_lease_private.test_clock where load_id=$1`,[load])).rows[0].calls,1,'exact replay does not reset the quiet-hour trigger');
assert.equal((await db.query(`select final_pod_id from public.rr_lease_loads where id=$1`,[load])).rows[0].final_pod_id,'00000000-0000-4000-8000-000000000099');
assert.equal((await db.query(`select is_current,operator_visible from public.rr_lease_documents where id=$1`,[doc])).rows[0].is_current,false,'no promotion of original');
assert.equal((await db.query(`select rr_lease_private.product_return_open($1) open`,[load])).rows[0].open,true,'second hold still blocks');
assert.equal((await db.query(`select has_function_privilege('anon','public.rr_resolve_product_return_with_evidence(uuid,text,uuid[])','execute') allowed`)).rows[0].allowed,false);
assert.equal((await db.query(`select has_function_privilege('service_role','public.rr_resolve_product_return_with_evidence(uuid,text,uuid[])','execute') allowed`)).rows[0].allowed,false);
console.log('Return resolution passed: office upload, exact retry, checksum, missing/wrong-load/unready evidence, access and archive guards, same/conflicting replay, other holds and final POD preserved.');
}finally{await db.close();}
