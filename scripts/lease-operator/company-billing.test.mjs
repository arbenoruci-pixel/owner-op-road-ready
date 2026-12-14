import test from 'node:test';
import assert from 'node:assert/strict';
import {billingLabel,isBilled,readCompanyBilling} from '../../app/operator/companyBilling.js';
const trip={id:'a',load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',status:'picked_up'};
const item={load_id:trip.id,revision:1,can_edit:true,status:'invoiced'};
test('compact labels describe actual submission and payment only',()=>{
  for(const status of ['sending','accepted','uncertain','requested','none','ready','completed',undefined]){
    assert.equal(billingLabel({status}),'');assert.equal(isBilled({status}),false);
  }
  assert.equal(billingLabel(item),'Invoiced');assert.equal(billingLabel({status:'paid'}),'Paid');
  assert.ok(isBilled(item)&&isBilled({status:'paid'}));
});
test('one bounded, scoped office read for all rows including earlier delivered trips',async()=>{
  const calls=[];
  const client={rpc:async(name,args)=>{calls.push([name,args]);return {data:[item]};}};
  assert.deepEqual(await readCompanyBilling(client,[]),[]);
  assert.deepEqual(await readCompanyBilling(client,[trip,trip,{...trip,id:'b',status:'closed'},
    {...trip,id:'c',billing_channel:'AMAZON_DIRECT'},{...trip,id:'d',status:'cancelled'},{...trip,id:'e',load_type:'TONU'}]),[item]);
  assert.deepEqual(calls,[['rr_company_billing_status',{p_load_ids:['a','b']}]]);
});
test('untrusted, stale or ambiguous responses cannot authorize a billing edit',async()=>{
  for(const data of [null,{},[item,item],[{...item,load_id:'other'}],[{...item,can_edit:'true'}],
      [{...item,status:'accepted'}],[{...item,revision:-1}]]){
    await assert.rejects(readCompanyBilling({rpc:async()=>({data})},[trip]));
  }
  await assert.rejects(readCompanyBilling({rpc:async()=>({data:[],error:{}})},[trip]));
});
test('Outlook acceptance is pending until evidence is recorded, independent of funding',async()=>{
  const row={...item,source:'outlook'};
  assert.equal(billingLabel(row),'Waiting for FirstLine');
  for(const [firstlineDelivery,label] of [['pending','Waiting for FirstLine'],['failed','Invoice email failed'],['received','Received by FirstLine']]){
    assert.equal(billingLabel({...row,firstlineDelivery}),label);
    assert.equal(isBilled({...row,firstlineDelivery}),true);
    assert.equal(billingLabel({...row,firstlineDelivery,status:'paid'}),'Paid');
  }
  for(const extra of [{firstlineDelivery:'unknown'},{canConfirmDelivery:'false'},{status:'none',firstlineDelivery:'received'}]){
    await assert.rejects(readCompanyBilling({rpc:async()=>({data:[{...row,...extra}]})},[trip]));
  }
});
