import test from 'node:test';
import assert from 'node:assert/strict';
import {printedLoadCheck,stopDocumentAdvice,createStopDocumentCheck} from '../../app/operator/stopDocumentCheck.js';
import {SMART_READING_VERSION} from '../../lib/reader-ai/smartReading.js';

const line=(text,source='pdf',page=1)=>({text,source,page});
test('only explicit native printed load labels can flag an assigned-load mismatch',()=>{
  for(const text of ['BOL # 999','Bill of lading number 999','PO # 999','Load notes','Load not released','Seal 999'])assert.equal(printedLoadCheck([line(text)],'123'),null,text);
  assert.equal(printedLoadCheck([line('LOAD # 999','ocr')],'123'),null);
  assert.equal(printedLoadCheck([line('LOAD # 999','ai')],'123'),null);
  assert.equal(printedLoadCheck([line('LOAD # 123')],'123').mismatch,false);
  assert.equal(printedLoadCheck([line('BROKER LOAD NO. 999')],'123').mismatch,true);
  assert.equal(printedLoadCheck([line('LOAD NUMBER:'),line('999')],'123').mismatch,true);
  assert.equal(printedLoadCheck([line('LOAD NUMBER:', 'pdf',1),line('999','pdf',2)],'123'),null);
});

const reading={version:SMART_READING_VERSION,kind:'pod',delivery:'receiver_signed',quality:'readable',verified:true,issues:[],fields:[
  {field:'bolNumber',rawValue:'B-999',quotes:['BOL # B-999','BOL # B-999'],locations:['top','top']},
],unresolved:[],origin:'machine',passes:2,method:'two_independent_image_reads',imageHash:'hash',model:'fixture-model'};
test('receiver acknowledgement remains advisory and a BOL number never becomes a load mismatch',()=>{
  const advice=stopDocumentAdvice(reading,{kind:'pod',loadNumber:'123',nativeLines:[line('BOL # B-999')]});
  assert.equal(advice.load,null);assert.deepEqual(advice.warnings,[]);assert.match(advice.acknowledgement,/suggests.*Confirm/);
  const unclear=stopDocumentAdvice({...reading,quality:'partial',delivery:'uncertain',issues:['delivery_acknowledgement_uncertain']},{kind:'pod'});
  assert.ok(unclear.warnings.some(text=>text.includes('Possible missing')));
  assert.ok(unclear.warnings.some(text=>text.includes('blurry')));
});

function fixture({post,enabled=true,actor='driver-1'}={}) {
  const calls=[],state={actor};
  const client={auth:{getSession:async()=>({data:{session:{access_token:'synthetic-token',user:{id:state.actor}}}})}};
  const prepared={image:'data:image/jpeg;base64,fixture',imageHash:'hash',pageNumber:2,text:'native page',nativeLines:[line('LOAD # 123','pdf',2)]};
  const fetcher=async(url,options)=>{
    calls.push({url,...options});
    if(options.method!=='POST')return Response.json({enabled,model:'fixture-model',smartReading:{enabled,version:SMART_READING_VERSION}});
    return post?post(state):Response.json({ok:true,pageNumber:2,result:reading});
  };
  return {calls,state,client,prepared,check:createStopDocumentCheck({fetcher,online:()=>true,now:()=>1000})};
}
test('explicit check sends exactly one selected page through existing read endpoint and binds result to that page',async()=>{
  const f=fixture(),result=await f.check({client:f.client,prepared:f.prepared,kind:'pod',loadNumber:'123'});
  assert.equal(f.calls.length,2);assert.equal(f.calls[0].method,undefined);
  assert.equal(f.calls[1].url,'/api/reader/classify');assert.equal(f.calls[1].headers.Authorization,'Bearer synthetic-token');
  assert.deepEqual(JSON.parse(f.calls[1].body),{operation:'read',image:f.prepared.image,text:'native page',pageNumber:2});
  assert.equal(result.load.mismatch,false);
});
test('disabled service and existing account authorization deny cleanly without a permission bypass',async()=>{
  const off=fixture({enabled:false});await assert.rejects(()=>off.check({client:off.client,prepared:off.prepared}),/unavailable/);assert.equal(off.calls.length,1);
  const denied=fixture({post:()=>Response.json({ok:false,error:'signed_out'},{status:403})});
  await assert.rejects(()=>denied.check({client:denied.client,prepared:denied.prepared}),/unavailable for this account/);
  assert.equal(denied.calls.length,2);
});
test('rate limit honors Retry-After and never automatically retries a paid read',async()=>{
  const f=fixture({post:()=>Response.json({ok:false,diagnostic:{retryAfterMs:12000}},{status:429,headers:{'Retry-After':'30'}})});
  await assert.rejects(()=>f.check({client:f.client,prepared:f.prepared}),error=>error.retryAfterMs===30000);
  assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
});
test('changed page hashes and changed accounts cannot show a stale advisory result',async()=>{
  const mismatch=fixture({post:()=>Response.json({ok:true,pageNumber:2,result:{...reading,imageHash:'other'}})});
  await assert.rejects(()=>mismatch.check({client:mismatch.client,prepared:mismatch.prepared}),/matched to the selected page/);
  const changed=fixture({post:state=>{state.actor='driver-2';return Response.json({ok:true,pageNumber:2,result:reading});}});
  await assert.rejects(()=>changed.check({client:changed.client,prepared:changed.prepared}),/account changed/);
});
