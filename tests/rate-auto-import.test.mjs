import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRateMailIntake} from '../supabase/functions/_shared/rate-mail-intake.js';
import {runAutoRateImport} from '../supabase/functions/_shared/rate-auto-import.js';
import {portal} from '../supabase/functions/_shared/operator-outlook.js';

const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'),Buffer.alloc(81922,0xdf),Buffer.from('\n%%EOF\n')]);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const lease = 'b0000000-0000-4000-8000-000000000005';
const file = {
  id:'c0000000-0000-4000-8000-000000000006',messageId:'msg',attachmentId:'att',name:'RC.pdf',
  size:bytes.length,sha256,ticket:'a'.repeat(64)
};
const parsed = {sha256,loadNumber:'FAKE-123',broker:'Example',fields:{steps:[{kind:'pickup'},{kind:'delivery'}]}};

function fixture({candidate=file,response=()=>Response.json(parsed),graph=()=>new Response(bytes),saved=true}={}) {
  const requests=[],records=[],reads=[];
  const intake = createRateMailIntake({token:'mock-only',request:async url=>{reads.push(url);return graph();}});
  const call = async (name,args)=>{
    if(name==='rr_rate_auto_claim'){
      assert.deepEqual(args,{p_lease:lease});
      return candidate;
    }
    assert.equal(name,'rr_rate_auto_result');
    records.push(args);
    return saved;
  };
  const request = async (url,init)=>{requests.push({url,init});return response();};
  return {requests,records,reads,run:()=>runAutoRateImport({lease,call,intake,request})};
}

test('one authenticated claim posts only verified binary bytes and files one exact original',async()=>{
  const f=fixture();
  await f.run();
  assert.equal(f.reads.length,1);
  assert.equal(f.requests.length,1);
  const [{url,init}]=f.requests;
  assert.equal(url,portal+'/api/rate-mail-ai');
  assert.equal(init.method,'POST');
  assert.equal(init.redirect,'error');
  assert.deepEqual(init.headers,{'Content-Type':'application/pdf','x-rate-ticket':file.ticket,'x-rate-sha256':sha256});
  assert.deepEqual(Buffer.from(init.body),bytes);
  assert.deepEqual(f.records,[{p_lease:lease,p_id:file.id,p_ticket:file.ticket,p_result:parsed,
    p_base64:bytes.toString('base64'),p_error:null}]);
});

test('no work or invalid claim cannot trigger an external request',async()=>{
  for(const candidate of [null,{},[file],{...file,ticket:'bad'}]){
    const f=fixture({candidate});
    if(candidate===null)await f.run();else await assert.rejects(f.run(),/rate_auto_claim/);
    assert.equal(f.reads.length+f.requests.length+f.records.length,0);
  }
});

test('changed or unavailable PDFs never reach AI',async()=>{
  for(const [options,code] of [
    [{candidate:{...file,sha256:'b'.repeat(64)}},'rate_review_original'],
    [{candidate:{...file,size:4194305}},'rate_review_candidate'],
    [{graph:()=>new Response(null,{status:429})},'retry_attachment'],
    [{graph:()=>{throw Error('offline');}},'retry_attachment']
  ]){
    const f=fixture(options);
    await f.run();
    assert.equal(f.requests.length,0);
    assert.deepEqual(f.records,[{p_lease:lease,p_id:file.id,p_ticket:file.ticket,p_result:null,p_base64:null,p_error:code}]);
  }
});

test('provider failures, invalid results and untrusted error text are bounded, never replayed inline',async()=>{
  for(const [response,code] of [
    [()=>Response.json({...parsed,sha256:'c'.repeat(64)}),'rate_review_response'],
    [()=>Response.json({sha256}),'rate_review_response'],
    [()=>new Response('x'.repeat(65537)),'rate_review_response'],
    [()=>Response.json({error:'rate_review_route'},{status:422}),'rate_review_route'],
    [()=>Response.json({error:'untrusted text'},{status:422}),'rate_review_document'],
    [()=>new Response(null,{status:403}),'retry_authorization'],
    [()=>new Response(null,{status:429}),'retry_budget'],
    [()=>new Response(null,{status:502}),'rate_review_provider'],
    [()=>new Response(null,{status:503}),'retry_service'],
    [()=>{throw Error('unknown state');},'retry_transport']
  ]){
    const f=fixture({response});
    await f.run();
    assert.equal(f.requests.length,1);
    assert.deepEqual(f.records,[{p_lease:lease,p_id:file.id,p_ticket:file.ticket,p_result:null,p_base64:null,p_error:code}]);
  }
});

test('unconfirmed filing does not repeat extraction or posting',async()=>{
  const f=fixture({saved:false});
  await assert.rejects(f.run(),/rate_auto_record/);
  assert.equal(f.requests.length,1);
  assert.equal(f.records.length,1);
});
