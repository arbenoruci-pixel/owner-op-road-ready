import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkRateFile,dispatchDraft,dispatchDrivers,sendRate,stopFromReading,verifyRate} from '../../app/operator/companyRateDispatch.js';

const operator={id:'10000000-0000-0000-0000-000000000001',driver_user_id:'active',driver_name:'Example Driver',
  workspace_kind:'leased',carrier_user_id:'owner'};
const roster=[operator,{...operator,id:'other',carrier_user_id:'other'},{...operator,id:'archived',company_archived_at:'2026-01-01'},
  {...operator,id:'pending',driver_user_id:null},{...operator,id:'self',workspace_kind:'carrier',driver_user_id:null}];
function draft(changes={},extras=[]){
  const form=new FormData();
  for(const [k,v] of Object.entries({operatorId:operator.id,broker:'Example Broker',loadNumber:'000271',gross:'$2,150.51',
    pickup:'1 Example Way, Chicago, IL 60601',delivery:'2 Example Way, Milwaukee, WI 53202',pu:'007',...changes}))form.set(k,v);
  return dispatchDraft(form,roster,'owner',extras);
}
test('dispatch requires an explicit eligible driver, exact pay and both addresses',()=>{
  assert.deepEqual(dispatchDrivers(roster,'owner').map(d=>d.id),[operator.id,'self']);
  for(const id of ['','archived','pending','other'])assert.throws(()=>draft({operatorId:id}),/driver/);
  for(const gross of ['','-1','2.145','1,52','150 plus fuel'])assert.throws(()=>draft({gross}),/rate/);
  for(const key of ['pickup','delivery'])assert.throws(()=>draft({[key]:''}),/address/);
  assert.equal(draft().fields.gross_cents,215051);
  assert.equal(draft().fields.pickup_number,'007');
  assert.equal(draft().fields.pickup_at,null);
});
test('stops stay ordered and timezone-aware, windows are preserved, billing stays separate',()=>{
  const route={pickupAt:'2026-12-07T12:00',pickupTz:'America/Chicago',deliveryAt:'2026-12-07T19:00',deliveryTz:'America/New_York',
    extra0:'3 Example Way, Madison, WI 53703',extra0At:'2026-12-07T14:00',extra0Tz:'America/Chicago',extra0Window:'2–3 PM',
    extra0Ref:'00331',detention:'Contact dispatch first',lumperClause:'on',steps:'Show reference at gate',brokerPhone:'312-555-0100'};
  const extras=[{kind:'delivery',key:'extra0'}],d=draft(route,extras);
  assert.deepEqual(d.fields.steps.map(s=>s.title),['Pickup 1','Delivery 1','Delivery 2','Dispatch instructions','Broker contact']);
  assert.equal(d.fields.steps[1].at,'2026-12-07T20:00:00.000Z');
  assert.equal(d.fields.steps[1].reference,'00331');assert.equal(d.fields.steps[1].schedule,'2–3 PM');
  assert.equal(Object.hasOwn(d.fields.steps.at(-1),'brokerEmail'),false);
  assert.deepEqual(d.fields.accessorials,{detention:false,layover:false,lumper:true});
  assert.equal(d.fields.broker_rules.detention,route.detention);
  assert.throws(()=>draft({...route,extra0At:'2026-12-07T20:00'},extras),/order/);
  assert.throws(()=>draft({...route,pickupTz:''}),/time zone/);
  assert.throws(()=>draft({...route,pickupAt:'2026-11-01T01:30'}),/clock change/);
  assert.equal(stopFromReading({pickupAt:'2026-12-07T18:00:00Z',pickupTz:'America/Chicago'},'pickup').wall,'2026-12-07T12:00');
});
test('reject incomplete files, retain original bytes and verify the load and original independently',async()=>{
  await assert.rejects(checkRateFile(new File(['%PDF-1.4'],'partial.pdf')),/incomplete/);
  const file=await checkRateFile(new File(['%PDF-1.4\nfixture data\n%%EOF\n'],'example.pdf'));
  assert.equal(file.type,'application/pdf');
  const signal=new AbortController().signal,d=draft();
  const loadId='10000000-0000-0000-0000-000000000002',documentId='10000000-0000-0000-0000-000000000003';
  let calls=0;
  const client={rpc(name,p){
    calls++;
    assert.equal(name,'rr_company_assign_ratecon');
    assert.equal(atob(p.p_base64),'%PDF-1.4\nfixture data\n%%EOF\n');
    return {abortSignal:()=>({data:{loadId,documentId,operatorId:d.operatorId,loadNumber:d.loadNumber,sha256:p.p_sha256,status:'assigned'}})};
  }};
  const receipt=await sendRate(client,d,file,signal);
  const rows={rr_lease_loads:{id:loadId,operator_id:d.operatorId,load_number:d.loadNumber,broker_name:d.broker,gross_cents:d.fields.gross_cents,status:'assigned'},
    rr_lease_documents:{id:documentId,load_id:loadId,kind:'ratecon',is_ready:true,is_current:true,operator_visible:true,sha256:receipt.sha256,byte_size:file.size}};
  client.from=table=>({select(){return this;},eq(){return this;},abortSignal(){return this;},single(){return {data:rows[table]};}});
  assert.equal(await verifyRate(client,receipt,signal),true);
  rows.rr_lease_documents.sha256='different';
  assert.equal(await verifyRate(client,receipt,signal),false);
  assert.equal(calls,1);
});
