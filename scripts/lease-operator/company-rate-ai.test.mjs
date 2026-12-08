import test from 'node:test';
import assert from 'node:assert/strict';
import {createAiReaderHandlers} from '../../lib/reader-ai/server.js';
import {createCompanyRateAI} from '../../app/operator/companyRateAI.js';
import {rateReviewPage} from '../../app/operator/rateReviewPage.js';

const model='example/vision';
const quote='Special instructions: Use gate 4';
const candidate=(field,rawValue,source=rawValue)=>({field,rawValue,quote:source,location:'middle'});
const text=['Load # Z-400',quote,'Stop 2: 220 Warehouse St, Madison, WI','Late fee $150'].join('\n');
const newFile=()=>new File(['%PDF-1.7\nsynthetic only\n%%EOF'],'private.pdf',{type:'application/pdf'});

function fixture({candidates=[candidate('loadNumber','Z-400','Load # Z-400')],offline=false,signedIn=true,enabled=true,transform,post}={}){
  const calls=[],gateway=[],renders=[];
  const handlers=createAiReaderHandlers({
    env:()=>({READER_AI_ENABLED:'true',READER_AI_GATEWAY_KEY:'synthetic-key',READER_AI_MODEL:model}),
    authorize:async request=>{
      assert.equal(request.headers.get('authorization'),'Bearer test-only');
      return 'test-user';
    },
    fetcher:async(_url,options)=>{
      gateway.push(JSON.parse(options.body));
      const content=JSON.stringify({kind:'rate_confirmation',quality:'readable',candidates});
      return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
    },
  });
  const client={auth:{getSession:async()=>({data:{session:signedIn?{user:{id:'test-user'},access_token:'test-only'}:null}})}};
  const file=newFile();
  const check=createCompanyRateAI({
    prepare:async page=>{renders.push(page);return 'data:image/jpeg;base64,/9j/2Q==';},
    online:()=>!offline,
    fetcher:async(url,options)=>{
      assert.equal(url,'/api/reader/classify');
      assert.equal(options.redirect,'error');
      calls.push(options);
      if(options.method!=='POST'){
        const cfg=await (await handlers.GET()).json();
        return Response.json({...cfg,extraction:{...cfg.extraction,enabled}});
      }
      if(post)return post(options);
      const response=await handlers.POST(new Request('https://example.test'+url,options));
      if(!transform)return response;
      const value=await response.json();
      transform(value);
      return Response.json(value);
    },
  });
  return {calls,gateway,renders,file,run:(options={})=>check({client,file,pageNumber:2,text,...options})};
}

test('AI defaults to the freight sheet without transmitting anything or counting duplicate labels',()=>{
  const h=fixture();
  const terms='Rate Confirmation Agreement for Example Freight\nDelivery must be on time.\n'+('Load # TEST-123\n').repeat(20);
  const route='Rate Confirmation\nPU 1 Name: Warehouse\nSO 2 Name: Retailer\nStop Details\nTotal Carrier Pay:\n$1,800.00\nOrder: 123456';
  assert.equal(rateReviewPage([terms,route]),2);
  assert.equal(rateReviewPage([route,terms]),1);
  assert.equal(rateReviewPage([route,route]),1);
  assert.equal(rateReviewPage(['No details','[Unreadable page. Check the original PDF.]']),1);
  assert.equal(rateReviewPage(['Cover','Terms','Load # A-9\nPickup\nDelivery\nCarrier Rate: $900.00']),3);
  assert.equal(h.calls.length,0);assert.equal(h.renders.length,0);
});

test('explicit check sends only the selected page through the normal authenticated endpoint once',async()=>{
  const h=fixture({candidates:[candidate('specialInstructions',quote),candidate('stopDetail','Stop 2: 220 Warehouse St, Madison, WI'),candidate('feeTerms','Late fee $150')]});
  assert.equal(h.calls.length,0);
  const result=await h.run();
  assert.match(h.gateway[0].messages[0].content,/separate Operations from Billing/);
  assert.match(h.gateway[0].messages[0].content,/penalty, deduction/);
  assert.equal(result.pageNumber,2);assert.equal(result.model,model);
  assert.deepEqual(result.suggestions.map(s=>s.key),['specialInstructions','stopDetail','feeTerms']);
  assert.equal(result.suggestions[0].quote,quote);
  assert.deepEqual(h.renders,[{file:h.file,pageNumber:2}]);
  const payload=JSON.parse(h.calls[1].body);
  assert.equal(payload.operation,'extract');assert.equal(payload.kind,'rate_confirmation');assert.equal(payload.pageNumber,2);
  assert.equal(payload.text,text);assert.equal(payload.image,'data:image/jpeg;base64,/9j/2Q==');
  assert.deepEqual(Object.keys(payload).sort(),['fields','image','kind','operation','pageNumber','text']);
  assert.equal(JSON.stringify(payload).includes('private.pdf'),false);
  assert.deepEqual((await h.run()).suggestions,result.suggestions);
  assert.equal(h.calls.filter(c=>c.method==='POST').length,1);assert.equal(h.gateway.length,1);
});

test('only quotes linked to the selected page survive, including after a cache hit',async()=>{
  const h=fixture({candidates:[candidate('loadNumber','Z-400','Load # Z-400'),candidate('poNumber','PO-888','PO # PO-888')]});
  const result=await h.run();
  assert.deepEqual(result.suggestions,[{key:'loadNumber',label:'Load number',value:'Z-400',quote:'Load # Z-400'}]);
  assert.match(result.message,/omitted/);
  assert.equal((await h.run({text:'Unrelated line'})).suggestions.length,0);
  for(const transform of [v=>v.pageNumber++,v=>v.result.imageHash='f'.repeat(64),v=>v.result.model='another/model',v=>v.result.kind='invoice']){
    const invalid=await fixture({transform}).run();
    assert.deepEqual(invalid.suggestions,[]);assert.match(invalid.message,/verified/);
  }
});

test('disabled extraction, offline clients, missing sessions and bad pages do not send images',async()=>{
  for(const options of [{enabled:false},{signedIn:false},{offline:true}]){
    const h=fixture(options),result=await h.run();
    assert.deepEqual(result.suggestions,[]);assert.ok(result.message);
    assert.equal(h.renders.length,0);assert.equal(h.calls.some(c=>c.method==='POST'),false);
  }
  const h=fixture();
  for(const options of [{pageNumber:0},{pageNumber:201},{pageNumber:1.1},{text:''},{text:'[Unreadable page. Check the original PDF.]'}]){
    assert.deepEqual((await h.run(options)).suggestions,[]);
  }
  assert.equal(h.calls.length,0);
});

test('cancellation, concurrent taps and the shared four-page limit prevent follow-up requests',async()=>{
  let ready;
  const started=new Promise(resolve=>{ready=resolve;});
  const held=fixture({post:()=>{ready();return new Promise(()=>{});}});
  const controller=new AbortController(),waiting=held.run({signal:controller.signal});
  await started;
  assert.match((await held.run()).message,/running/);
  controller.abort();
  await assert.rejects(waiting,{name:'AbortError'});
  assert.equal(held.calls.filter(c=>c.method==='POST').length,1);

  const h=fixture();
  for(let n=1;n<=4;n++)assert.equal((await h.run({pageNumber:n,text:text+'\nPage '+n})).suggestions.length,1);
  assert.match((await h.run({pageNumber:5})).message,/limit/);
  assert.equal(h.calls.filter(c=>c.method==='POST').length,4);
  assert.equal(h.gateway.length,4);
});
