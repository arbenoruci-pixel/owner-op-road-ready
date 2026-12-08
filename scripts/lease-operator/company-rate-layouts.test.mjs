import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCompanyRatePages} from '../../app/operator/companyRateReader.js';
import {reviewWithLayout,reviewedLayout,confirmAssignment} from '../../app/operator/companyRateLayouts.js';

function sheet(id,pay,broker='Example Freight'){
  const lines=['Rate Confirmation','Broker: '+broker,'Trip code: '+id,'All-in carrier compensation: '+pay,
    'Pickup: 120 West St, Chicago, IL 60601','Delivery: 456 Test Ave, Madison, WI 53703'];
  return [{number:1,observations:[{source:'pdf-text-layer',sourceImageId:'page-1',lines:lines.map(text=>({text,confidence:1}))}]}];
}
const first=sheet('T-7211','$1,730.00'),second=sheet('T-8922','$2,840.00');
const receipt={loadId:'load',documentId:'doc',operatorId:'op',loadNumber:'T-7211',broker:'Example Freight',
  driverName:'Example Driver',gross:173000,bytes:700,sha256:'a'.repeat(64)};
const signal=new AbortController().signal;
const read=(client,pages=first)=>reviewWithLayout(client,pages,parseCompanyRatePages(pages),signal);
function fixture(){
  const db=new Map(),events=[];
  const rows={rr_lease_loads:{id:'load',operator_id:'op',status:'assigned',load_number:'T-7211',broker_name:'Example Freight',gross_cents:173000},
    rr_lease_documents:{id:'doc',load_id:'load',kind:'ratecon',byte_size:700,is_current:true,is_ready:true,operator_visible:true,sha256:'a'.repeat(64)}};
  function session(){return {
    rpc(name,args){return {abortSignal(){
      events.push({name,args});
      if(name==='rr_company_rate_layout')return {data:db.get(args.p_layout_key)||[]};
      if(name==='rr_company_learn_rate_layout'){db.set(args.p_layout_key,args.p_rules);return {data:true};}
      return {error:true};
    }};},
    from(table){return {select(){return this;},eq(){return this;},abortSignal(){return this;},single(){return {data:rows[table]};}};},
  };}
  return {db,events,rows,session};
}
function reviewed(reading){
  const f=new FormData();
  f.set('loadNumber','T-7211');f.set('gross','1730');f.set('broker','Example Freight');
  f.set('operatorId','private-driver');f.set('steps','private notes');
  return reviewedLayout(reading,f,[]);
}

test('two office sessions share a reviewed template and fill fresh values without AI or a new assignment',async()=>{
  const {session,events,db,rows}=fixture(),client=session();
  const local=await read(client);
  assert.equal(local.gross,'');assert.equal(local.loadNumber,'');
  const saved={...receipt,layout:reviewed(local)};
  assert.equal(db.size,0);
  rows.rr_lease_documents.is_current=false;
  await assert.rejects(confirmAssignment(client,saved,signal),/Verification incomplete/);
  assert.equal(events.length,1);
  rows.rr_lease_documents.is_current=true;
  const result=await confirmAssignment(client,saved,signal);
  assert.equal(result.learned,true);
  assert.equal(db.size,1);
  const fresh=await read(session(),second);
  assert.equal(fresh.gross,'2840.00');assert.equal(fresh.loadNumber,'T-8922');
  assert.deepEqual(fresh.layoutFields.sort(),['gross','loadNumber']);
  assert.deepEqual(events.map(e=>e.name),['rr_company_rate_layout','rr_company_learn_rate_layout','rr_company_rate_layout']);
  assert.deepEqual(Object.keys(events[1].args).sort(),['p_document_id','p_layout_key','p_load_id','p_rules']);
  assert.doesNotMatch(JSON.stringify(events),/T-7211|T-8922|Example Freight|private-driver|private notes|West St|1,730|2,840/);
  const other=await read(session(),sheet('T-8922','$2,840.00','Other Freight'));
  assert.equal(other.gross,'');assert.equal(other.loadNumber,'');
});

test('a failed layout operation leaves the local reading and verified dispatch intact',async()=>{
  const {session}=fixture(),client=session();
  client.rpc=()=>({abortSignal(){throw Error('offline');}});
  const reading=await read(client);
  assert.equal(reading.pickup,'120 West St, Chicago, IL 60601');assert.equal(reading.gross,'');
  const saved={...receipt,layout:reviewed(reading)};
  const result=await confirmAssignment(client,saved,signal);
  assert.equal(result.learned,false);assert.equal(result.loadNumber,receipt.loadNumber);
  assert.equal((await confirmAssignment(client,receipt,signal)).learned,null);
  const cancel=new AbortController();
  client.rpc=()=>({abortSignal(){cancel.abort();return {data:[]};}});
  await assert.rejects(reviewWithLayout(client,first,parseCompanyRatePages(first),cancel.signal),{name:'AbortError'});
});

test('incomplete pages, multiple stops, conflicting totals and wrong documents cannot teach unsafe matches',async()=>{
  const {session,events}=fixture(),client=session(),reading=parseCompanyRatePages(first);
  for(const patch of [{invalidDocument:true},{identifiedRate:false},{extraStops:[{}]},{warnings:['Different load number values found. Check the original.']}]){
    const value={...reading,...patch};
    assert.equal(await reviewWithLayout(client,first,value,signal),value);
  }
  assert.equal(await reviewWithLayout(client,[{...first[0],incomplete:true}],reading,signal),reading);
  assert.equal(events.length,0);
  const local=await read(client);
  assert.equal(reviewedLayout(local,reading,[{kind:'pickup'}]),null);
  const corrected=new FormData();
  corrected.set('broker','Different Freight');corrected.set('loadNumber',receipt.loadNumber);
  assert.equal(reviewedLayout(local,corrected,[]),null);
  assert.ok(!reviewed({...local,uncertainTotal:true}).rules.some(r=>r.field==='gross'));
  await confirmAssignment(client,{...receipt,layout:reviewed(local)},signal);
  const flagged=await reviewWithLayout(client,second,{...parseCompanyRatePages(second),uncertainTotal:true},signal);
  assert.equal(flagged.gross,'');assert.equal(flagged.loadNumber,'T-8922');
});
