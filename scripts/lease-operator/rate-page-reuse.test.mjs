import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createAiReaderHandlers} from '../../lib/reader-ai/server.js';
import {createCompanyRateAI} from '../../app/operator/companyRateAI.js';
import {createRatePageMemory} from '../../app/operator/ratePageMemory.js';

// Test-local deferred promise works on the legacy Node runtime used by release checks.
function deferred(){let resolve,reject;const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});return {promise,resolve,reject};}
const pdf=(version=1,name='dispatch.pdf')=>new File(['%PDF-1.7\nsynthetic '+version+'\n%%EOF'],name,{type:'application/pdf'});
const text='Rate Confirmation\nLoad # Z-7701\nCarrier pay: $1,850.00\nUse gate 7';
const pay=(amount='$1,850.00')=>({field:'totalRate',rawValue:amount,quote:'Carrier pay: '+amount,location:'middle'});
const gate={field:'specialInstructions',rawValue:'Use gate 7',quote:'Use gate 7',location:'bottom'};

// Tabs share only a simulated browser store. Each has fresh File objects,
// reader state and a separate fake gateway with no external requests.
function fixture(){
  const rows=new Map(),calls=[],gateway=[],renders=[],remote=[];
  const owner=randomUUID(),user=randomUUID();
  function tab({ownerId=owner,id=user,candidates=[pay(),gate],hold,unavailable=false,fail=false}={}){
    const client={
      auth:{getSession:async()=>({data:{session:id?{user:{id},access_token:'synthetic'}:null}})},
      rpc(name){remote.push(name);throw Error('Local page history must not call the database');},
    };
    const store={
      async check(key,claim){
        calls.push({name:'check',key,claim});
        if(unavailable)throw Error('Storage blocked');
        const row=rows.get(key);
        if(row?.result)return {state:'ready',result:structuredClone(row.result)};
        if(row)return {state:'busy'};
        if(!claim)return {state:'miss'};
        const token=randomUUID();
        rows.set(key,{token});
        return {state:'claimed',token};
      },
      async finish(key,token,result){
        calls.push({name:'finish',key,result:structuredClone(result)});
        if(rows.get(key)?.token!==token)return false;
        if(result===null)rows.delete(key);
        else rows.set(key,{result:structuredClone(result)});
        return true;
      },
    };
    const handlers=createAiReaderHandlers({
      env:()=>({READER_AI_ENABLED:'true',READER_AI_GATEWAY_KEY:'synthetic',READER_AI_MODEL:'example/vision'}),
      authorize:async()=>id,
      fetcher:async()=>{
        gateway.push(id);
        if(hold)await hold();
        if(fail)return new Response(null,{status:503});
        const content=JSON.stringify({kind:'rate_confirmation',quality:'readable',candidates});
        return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
      },
    });
    const check=createRatePageMemory(createCompanyRateAI({
      prepare:async page=>{renders.push(page.pageNumber);return 'data:image/jpeg;base64,/9j/2Q==';},
      fetcher:async(url,options)=>options.method==='POST'
        ?handlers.POST(new Request('https://example.test'+url,options)):handlers.GET(),
    }),{device:store,shared:false});
    return (patch={})=>check({client,ownerId,file:pdf(),text,pageNumber:1,signal:new AbortController().signal,...patch});
  }
  return {rows,calls,gateway,renders,remote,tab};
}

test('a new browser tab reopens a renamed original without rendering or paying again',async()=>{
  const {rows,calls,gateway,renders,remote,tab}=fixture();
  const first=tab(),other=tab();
  assert.equal(await first({lookupOnly:true}),null);
  assert.equal(rows.size,0);assert.equal(gateway.length,0);assert.equal(renders.length,0);
  const fresh=await first();
  assert.equal(fresh.completed,true);
  assert.deepEqual(fresh.suggestions.map(s=>s.value),['$1,850.00','Use gate 7']);
  for(const lookupOnly of [true,false]){
    const hit=await other({file:pdf(1,'renamed.pdf'),lookupOnly});
    assert.equal(hit.reused,true);assert.equal(hit.completed,true);
    assert.deepEqual(hit.suggestions,fresh.suggestions);
  }
  assert.equal(gateway.length,1);assert.deepEqual(renders,[1]);
  assert.equal(rows.size,1);
  const saved=[...rows.values()][0].result;
  assert.deepEqual(Object.keys(saved).sort(),['omitted','spans','textHash']);
  assert.match(saved.textHash,/^[a-f0-9]{64}$/);
  assert.equal(saved.spans.length,2);
  assert.deepEqual(remote,[]);
  for(const {key} of calls)assert.match(key,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(calls),/Z-7701|1,850|gate 7|dispatch\.pdf|renamed\.pdf|synthetic|image\/jpeg|Bearer/);
});

test('revisions, pages, accounts and companies stay separate, and changed OCR cannot replay old values',async()=>{
  const {gateway,tab}=fixture();
  await tab()();
  const amended=text.replace('$1,850.00','$2,420.00');
  const differentOCR=await tab()({text:amended});
  assert.equal(differentOCR.completed,true);
  assert.deepEqual(differentOCR.suggestions,[]);
  assert.equal(gateway.length,1);
  const revision=await tab({candidates:[pay('$2,420.00')]})({file:pdf(2),text:amended});
  assert.deepEqual(revision.suggestions.map(s=>s.value),['$2,420.00']);
  assert.equal(await tab()({pageNumber:2,lookupOnly:true}),null);
  await tab()({pageNumber:2});
  for(const identity of [{ownerId:randomUUID()},{id:randomUUID()}]){
    assert.equal(await tab(identity)({lookupOnly:true}),null);
    assert.equal((await tab(identity)()).completed,true);
    assert.equal((await tab(identity)()).reused,true);
  }
  assert.equal(gateway.length,5);
});

test('signed-out sessions cannot use previous reviews, reserve a page or send it to AI',async()=>{
  const {calls,gateway,remote,tab}=fixture();
  await tab()();
  const before=calls.length;
  const signedOut=tab({id:null});
  assert.equal(await signedOut({lookupOnly:true}),null);
  const blocked=await signedOut();
  assert.ok(!blocked.completed);assert.deepEqual(blocked.suggestions,[]);
  assert.equal(calls.length,before);assert.equal(gateway.length,1);assert.deepEqual(remote,[]);
});

test('a simultaneous check from another tab cannot create a second provider request',async()=>{
  const {gateway,tab}=fixture();
  const started=deferred(),release=deferred();
  const first=tab({hold:()=>{started.resolve();return release.promise;}})();
  await started.promise;
  try{
    const second=await tab()();
    assert.ok(!second.completed);assert.equal(gateway.length,1);
  }finally{release.resolve();}
  assert.equal((await first).completed,true);
  assert.equal((await tab()()).reused,true);assert.equal(gateway.length,1);
});

test('closing an import during a provider request keeps the browser reservation until expiry',async()=>{
  const {calls,gateway,tab}=fixture(),controller=new AbortController();
  const started=deferred(),release=deferred();
  const run=tab({hold:()=>{started.resolve();return release.promise;}})({signal:controller.signal});
  await started.promise;
  try{
    controller.abort();
    await assert.rejects(run,{name:'AbortError'});
    const next=await tab()({file:pdf(1,'copy.pdf')});
    assert.equal(next.busy,true);assert.equal(gateway.length,1);
    assert.equal(calls.some(c=>c.name==='finish'),false);
  }finally{release.resolve();}
});

test('a completed check with no usable quotes is remembered, and a failed check can be explicitly retried',async()=>{
  for(const candidates of [[],[pay('$9,999.99')]]){
    const {gateway,tab}=fixture();
    const empty=await tab({candidates})();
    assert.equal(empty.completed,true);assert.deepEqual(empty.suggestions,[]);
    const again=await tab()();
    assert.equal(again.reused,true);assert.equal(again.completed,true);
    assert.deepEqual(again.suggestions,[]);assert.equal(gateway.length,1);
  }
  const {gateway,tab}=fixture();
  assert.ok(!(await tab({fail:true})()).completed);
  assert.equal(gateway.length,1);
  assert.equal((await tab()()).completed,true);
  assert.equal(gateway.length,2);
});

test('a broken lookup or tampered span never triggers a paid fallback or displays unverified values',async()=>{
  const {rows,gateway,renders,tab}=fixture();
  const blocked=await tab({unavailable:true})();
  assert.ok(!blocked.completed);assert.equal(gateway.length,0);assert.equal(renders.length,0);
  await tab()();
  const saved=[...rows.values()][0].result;
  const [index,start,length,offset,size]=saved.spans[0];
  for(const invalid of [[99,start,length,offset,size],[index,text.length+5,length,offset,size],
    [index,start,length,-1,size],[index,start,length,offset,length+1]]){
    saved.spans=[invalid];
    const hit=await tab()();
    assert.deepEqual(hit.suggestions,[]);
  }
  assert.equal(gateway.length,1);
});
