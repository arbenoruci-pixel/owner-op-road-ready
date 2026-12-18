import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveReturnWithEvidence} from '../app/operator/productReturns.js';

const args={id:'return-case',note:'Goods returned to receiver.',documents:['receipt-1'],reviewed:true};
test('resolution sends the explicitly reviewed evidence and never sends a broker email',async()=>{
  const calls=[];
  const client={networkClient:{rpc(name,params){calls.push([name,params]);return {data:true};}}};
  assert.equal(await resolveReturnWithEvidence({client,...args}),true);
  assert.deepEqual(calls,[['rr_resolve_product_return_with_evidence',{
    p_id:'return-case',p_resolution:'Goods returned to receiver.',p_documents:['receipt-1'],
  }]]);
});
test('unreviewed, missing, duplicate and oversized evidence cannot release the hold',async()=>{
  const client={rpc(){assert.fail('No request may be made before explicit review');}};
  for(const override of [{reviewed:false},{documents:[]},{documents:['same','same']},{documents:Array.from({length:9},(_,i)=>String(i))},{note:'  '}]){
    await assert.rejects(resolveReturnWithEvidence({client,...args,...override}),/Review the return receipt/);
  }
});
test('a declined, unknown or failed server result stays unconfirmed for a safe retry',async()=>{
  for(const response of [{data:false},{data:null},{error:{code:'22023'}},{error:{code:'42501'}}]){
    await assert.rejects(resolveReturnWithEvidence({client:{rpc:()=>response},...args}),/unconfirmed|Could not confirm/);
  }
});
