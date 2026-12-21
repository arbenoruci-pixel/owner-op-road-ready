import test from 'node:test';
import assert from 'node:assert/strict';
import {companyLayoutHints} from '../../lib/reader-ai/companyLayout.js';
import {rateLayoutIndex,learnRateRules} from '../../app/operator/rateLayoutMemory.js';
import {readDocument} from '../../packages/smart-reader-core/src/index.js';

function scan(n,broker='Sample Freight'){
  const rows=['Rate confirmation','Freight Broker: '+broker,'Trip Code: TR-000'+n,
    'All-in carrier compensation: $1,12'+n+'.00','Pickup address: '+n+' Sample St, Chicago, IL 60601',
    'Delivery Ref: D-00'+n,'Operations email: dispatch'+n+'@sample.example','Pickup appointment: 12/0'+n+'/2026 1400',
    'Delivery window: 12/1'+n+'/2026 0700–1000'];
  return readDocument({documentId:'doc-'+n,pages:[{id:'p1',number:1,observations:[
    {id:'pdf',source:'pdf-text-layer',sourceImageId:'doc-'+n+':p1:original',lines:rows.map(text=>({text}))}]}]});
}
async function setup(){
  const index=await rateLayoutIndex(scan(1).pages);
  const rules=learnRateRules(index,{broker:'Sample Freight',loadNumber:'TR-0001',gross:'1121.00',
    brokerEmail:'dispatch1@sample.example',deliveryWindow:'12/11/2026 0700–1000'});
  const calls=[],controller=new AbortController();
  let account='company';
  const deps={accountId:account,active:()=>true,signal:controller.signal,client:{
    auth:{getSession:async()=>({data:{session:{user:{id:account}}}})},
    rpc(name,params){
      calls.push([name,params]);
      return {abortSignal:async signal=>({data:!signal.aborted&&params.p_layout_key===index.key?rules:[]})};
    }
  }};
  return {index,deps,calls,controller,switchAccount(){account='other';}};
}
test('a verified MyLoad layout supplies current values on a different load with only the layout key leaving the reader',async()=>{
  const {deps,calls,index}=await setup(),current=scan(2),before=JSON.stringify(current);
  const hints=await companyLayoutHints(current,deps);
  assert.deepEqual(calls,[['rr_company_rate_layout',{p_layout_key:index.key}]]);
  assert.deepEqual(hints,[{key:'loadNumber',value:'TR-0002'},{key:'broker',value:'Sample Freight'},
    {key:'totalRate',value:'1122.00'},{key:'deliveryDate',value:'12/12/2026 0700–1000'}]);
  assert.doesNotMatch(JSON.stringify(hints),/TR-0001|1121|@sample|Sample St/);
  assert.equal(JSON.stringify(current),before);
  assert.deepEqual(await companyLayoutHints(scan(3,'Other Broker'),deps),[]);
});
test('no company lookup for account changes, BOL, POD, conflicts, unreadable or ambiguous pages',async()=>{
  const {deps,calls,controller,switchAccount}=await setup();
  for(const patch of [{kind:'bol'},{kind:'pod'},{boundaryReview:true},{identityStatus:'conflicting'},
    {fields:{loadNumber:{value:'DIFFERENT'}}}]){
    const r=scan(2); Object.assign(r.documents[0],patch);assert.deepEqual(await companyLayoutHints(r,deps),[]);
  }
  const mixed=scan(2);mixed.documents.push(scan(3).documents[0]);
  assert.deepEqual(await companyLayoutHints(mixed,deps),[]);
  const unreadable=scan(2);unreadable.unreadablePageIds=['p1'];
  assert.deepEqual(await companyLayoutHints(unreadable,deps),[]);
  switchAccount();assert.deepEqual(await companyLayoutHints(scan(2),deps),[]);
  controller.abort();assert.deepEqual(await companyLayoutHints(scan(2),deps),[]);
  assert.equal(calls.length,0);
});
test('stale account results and suggestions for an edited field never reach the card',async()=>{
  const {deps,switchAccount}=await setup(),result=scan(2);
  result.documents[0].fields.totalRate={correction:{origin:'human',value:'1200'}};
  assert.ok(!(await companyLayoutHints(result,deps)).some(row=>row.key==='totalRate'));
  const call=deps.client.rpc;
  deps.client.rpc=(...args)=>{switchAccount();return call(...args);};
  assert.deepEqual(await companyLayoutHints(result,deps),[]);
});
