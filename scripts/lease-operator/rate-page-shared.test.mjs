import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRatePageMemory} from '../../app/operator/ratePageMemory.js';

// Test-only deferred helper for the existing release runner's Node version.
function deferred(){let resolve,reject;const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});return {promise,resolve,reject};}
const pdf=(revision=1,name='dispatch.pdf')=>new File(['%PDF-1.7\nSynthetic '+revision+'\n%%EOF'],name,{type:'application/pdf'});
const page='Rate confirmation\nLoad # Z-7701\nPay: $1,850.00';
function storage(office=false){
  const rows=new Map();
  return {
    async check(key,claim,id){
      const row=rows.get(key);
      if(row?.result)return {state:'ready',result:structuredClone(row.result)};
      if(row)return {state:'busy'};
      if(!claim)return {state:'miss'};
      const token=randomUUID();
      rows.set(key,{token,id:office?id:null});
      return {state:'claimed',token};
    },
    async finish(key,token,result,id){
      const row=rows.get(key);
      if(!row||row.token!==token||(office&&row.id!==id))return false;
      if(result===null)rows.delete(key);
      else rows.set(key,{result:structuredClone(result)});
      return true;
    },
  };
}

// Each caller gets its own browser storage and user. Only the office RPC
// state survives across devices. Neither the provider nor Supabase is live.
function fixture(){
  const owner=randomUUID(),db=storage(true),calls=[],paid=[];
  function device({ownerId=owner,id=randomUUID(),local=storage(),legacy=false,offline=false,empty=false,hold}={}){
    const client={
      auth:{getSession:async()=>({data:{session:{user:{id},access_token:'token-for-test-only'}}})},
      rpc(name,args){return {async abortSignal(signal){
        signal?.throwIfAborted();
        calls.push({name,args:structuredClone(args)});
        if(offline)return {error:{code:'offline'},data:null};
        const key=ownerId+':'+args.p_key;
        if(name==='rr_company_rate_check')return {data:await db.check(key,args.p_claim,id)};
        assert.equal(name,'rr_company_finish_rate_check');
        return {data:await db.finish(key,args.p_token,args.p_result,id)};
      }};},
    };
    const read=async({text,pageNumber})=>{
      paid.push(id);
      if(hold)await hold();
      const [quote,value]=text.match(/Load # (Z-\d+)/);
      return {completed:true,pageNumber,omitted:false,model:'example/model',
        suggestions:empty?[]:[{key:'loadNumber',label:'Load number',value,quote}]};
    };
    const check=createRatePageMemory(read,{device:local,shared:!legacy});
    return (patch={})=>check({client,ownerId,file:pdf(),pageNumber:1,text:page,signal:new AbortController().signal,...patch});
  }
  return {device,calls,paid};
}

test('two office accounts reuse an exact renamed page and share only hashes and offsets',async()=>{
  const {device,calls,paid}=fixture();
  assert.equal(await device()({lookupOnly:true}),null);
  assert.equal(paid.length,0);assert.ok(calls.every(c=>c.args.p_claim===false));
  const first=await device()();
  assert.equal(first.completed,true);assert.equal(first.suggestions[0].value,'Z-7701');
  for(const lookupOnly of [true,false]){
    const other=await device()({file:pdf(1,'renamed.pdf'),lookupOnly});
    assert.equal(other.reused,true);assert.deepEqual(other.suggestions,first.suggestions);
  }
  assert.equal(paid.length,1);
  for(const {name,args} of calls){
    assert.match(args.p_key,/^[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(args).sort(),name==='rr_company_rate_check'?['p_claim','p_key']:['p_key','p_result','p_token']);
  }
  const result=calls.find(c=>c.name==='rr_company_finish_rate_check').args.p_result;
  assert.deepEqual(Object.keys(result).sort(),['omitted','spans','textHash']);
  assert.match(result.textHash,/^[a-f0-9]{64}$/);assert.equal(result.spans.length,1);
  assert.ok(result.spans[0].length===5&&result.spans[0].every(Number.isSafeInteger));
  assert.doesNotMatch(JSON.stringify(calls),/Z-7701|1,850|dispatch\.pdf|renamed\.pdf|token-for-test|example\/model|Synthetic|Rate confirmation/);
});

test('changed OCR suppresses stale evidence and new charges, while revisions, pages and companies stay separate',async()=>{
  const {device,paid}=fixture();
  await device()();
  const text=page.replace('Z-7701','Z-9907');
  const mismatch=await device()({text});
  assert.equal(mismatch.completed,true);assert.deepEqual(mismatch.suggestions,[]);assert.equal(paid.length,1);
  const revised=await device()({file:pdf(2),text});
  assert.equal(revised.suggestions[0].value,'Z-9907');
  assert.equal(await device()({pageNumber:2,lookupOnly:true}),null);
  await device()({pageNumber:2});
  const other=device({ownerId:randomUUID()});
  assert.equal(await other({lookupOnly:true}),null);
  await other();assert.equal(paid.length,4);
});

test('a concurrent office request waits for the original and a completed empty result is reusable',async()=>{
  const {device,paid}=fixture();
  const started=deferred(),release=deferred();
  const first=device({empty:true,hold:()=>{started.resolve();return release.promise;}})();
  await started.promise;
  try{
    const second=await device()();
    assert.equal(second.busy,true);assert.equal(paid.length,1);
  }finally{release.resolve();}
  assert.equal((await first).completed,true);
  const hit=await device()();
  assert.equal(hit.reused,true);assert.deepEqual(hit.suggestions,[]);assert.equal(paid.length,1);
});

test('an unavailable shared reservation blocks a fresh paid request',async()=>{
  const {device,paid}=fixture();
  const blocked=await device({offline:true})();
  assert.ok(!blocked.completed);assert.equal(paid.length,0);
});

test('a previously local review syncs on reopening for its original account without a new provider call',async()=>{
  const {device,paid,calls}=fixture();
  const local=storage(),id=randomUUID();
  const original=await device({local,id,legacy:true})();
  assert.equal(calls.length,0);assert.equal(paid.length,1);
  assert.equal(await device({local})({lookupOnly:true}),null);
  const reopened=await device({local,id})({lookupOnly:true});
  assert.deepEqual(reopened.suggestions,original.suggestions);
  const other=await device()();
  assert.equal(other.reused,true);assert.deepEqual(other.suggestions,original.suggestions);
  assert.equal(paid.length,1);
});
