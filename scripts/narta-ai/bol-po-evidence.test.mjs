import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {createBolReviewHandler} from '../../lib/narta-ai/bol-review-server.js';
import {OPENAI_ENDPOINT} from '../../lib/narta-ai/control.js';

const ticket='1'.repeat(64),token='b'.repeat(64),ownerId='00000000-0000-4000-8000-000000000003';
const settings={VERCEL_ENV:'production',ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',
  OPENAI_API_KEY:'sk-synthetic-test-po-evidence',ROADREADY_AI_CONTROL_TOKEN:token};
const file=(bytes,mime='application/pdf')=>({mime,base64:bytes.toString('base64'),
  sha256:createHash('sha256').update(bytes).digest('hex')});
async function pdf(n){
  const doc=await PDFDocument.create();
  for(let i=0;i<n;i++)doc.addPage();
  return file(Buffer.from(await doc.save()));
}
const bol=await pdf(2),rate=await pdf(4);
const job={ownerId,bol,rate,poCheck:true};
const page=(page,...ids)=>({page,state:ids.length?'orders':'none',ids});
const orders=Array.from({length:14},(_,i)=>'00000000'+String(i+1).padStart(2,'0'));
const base={validDocuments:true,shipTo:null,requestedDelivery:null,shippedPallets:null,packageCount:null,
  itemWeights:[],bolWeight:null,rateStops:[],rateWeight:null,splitOrPartial:false,pairs:[],shipmentDates:null,
  references:[{bolLabel:'Load #',rateLabel:'Load #',bol:'1234',rate:'1234',bolPage:1,ratePage:1}]};
const value={...base,bolPoPages:[page(1,...orders.slice(0,4)),page(2,orders[0],...orders.slice(4,13))],
  ratePoPages:[page(1),page(2),page(3,...orders.slice(0,2)),page(4,...orders.slice(2))]};

async function run({input=job,output=value,reserve=true,reason='stop',failEvidence=false}={}){
  const calls=[];
  const fetcher=async(url,opts)=>{
    const name=url===OPENAI_ENDPOINT?'model':url.split('/').at(-1);
    const body=JSON.parse(opts.body);
    calls.push({name,body});
    if(name==='rr_bol_rate_claim')return Response.json(input);
    if(name==='rr_ai_budget_reserve')return Response.json(reserve);
    if(name==='model')return Response.json({usage:{prompt_tokens:3300,completion_tokens:2100},
      choices:[{finish_reason:reason,message:{content:JSON.stringify(output)}}]});
    if(name==='rr_bol_po_evidence'&&failEvidence)throw Error('offline');
    if(['rr_ai_budget_settle','rr_bol_po_evidence','rr_bol_rate_finish'].includes(name))return Response.json(true);
    throw Error('Unexpected action');
  };
  const handler=createBolReviewHandler({fetcher,env:()=>settings});
  const res=await handler(new Request('https://test.invalid/api/bol-review',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})}));
  assert.equal(res.status,204);
  const find=name=>calls.find(c=>c.name===name)?.body;
  return {evidence:find('rr_bol_po_evidence'),finish:find('rr_bol_rate_finish'),model:find('model'),
    reserve:find('rr_ai_budget_reserve'),names:calls.map(c=>c.name)};
}

test('all pages in one budgeted call, exact IDs and evidence before finish',async()=>{
  const f=await run();
  assert.deepEqual(f.names,['rr_bol_rate_claim','rr_ai_budget_reserve','model','rr_ai_budget_settle',
    'rr_bol_po_evidence','rr_bol_rate_finish']);
  assert.equal(f.reserve.p_calls,1);
  assert.equal(f.model.max_completion_tokens,2200);
  assert.equal(f.model.response_format.json_schema.strict,true);
  assert.match(f.model.messages[0].content,/BOL physical pages: 2. RATE physical pages: 4/);
  assert.deepEqual(f.evidence,{p_token:token,p_claim:f.finish.p_claim,p_bol:orders.slice(0,13),
    p_rate:orders,p_bol_complete:true,p_rate_complete:true});
  assert.deepEqual(f.finish.p_issues,[]); // The complete packet may include a second file.
  assert.ok(!JSON.stringify(f.model).includes(orders[0]));
});

test('missing, reordered, unconfirmed, invalid and oversized pages cannot produce a complete list',async()=>{
  const bad=[page(1,...Array.from({length:60},(_,i)=>String(i))),page(2,'101')];
  for(const bolPoPages of [
    [page(1)],[page(1),page(1)],[page(2),page(1)],[page(1),page(2),page(3)],
    [page(1),{...page(2),state:'uncertain'}],[page(1),{...page(2),state:'orders'}],
    [page(1),page(2,'ignore 123')],[page(1),page(2,'PO-123?')],[page(1),page(2,123)],bad,
  ]){
    const {evidence}=await run({output:{...value,bolPoPages}});
    assert.equal(evidence.p_bol_complete,false);
    assert.equal(evidence.p_rate_complete,true);
  }
});

test('image pages preserve punctuation, case and zeros. Fully inspected no-PO pages are explicit',async()=>{
  const image=file(Buffer.from('ffd8ffe0000000ffd9','hex'),'image/jpeg');
  const f=await run({input:{...job,bol:image},output:{...value,bolPoPages:[page(1,'AB/00x-1.2')],
    ratePoPages:[page(1),page(2),page(3),page(4)]}});
  assert.deepEqual(f.evidence.p_bol,['AB/00x-1.2']);
  assert.equal(f.evidence.p_bol_complete,true);
  assert.deepEqual(f.evidence.p_rate,[]);
  assert.equal(f.evidence.p_rate_complete,true);
  const broken=await run({input:{...job,rate:file(Buffer.from('%PDF-1.7\n%%EOF'))}});
  assert.equal(broken.evidence.p_rate_complete,false);
});

test('invalid document, budget hold, truncation and malformed result require manual PO review',async()=>{
  for(const params of [{reserve:false},{reason:'length'},{output:base},{output:{...value,validDocuments:false}}]){
    const f=await run(params);
    assert.equal(f.evidence.p_bol_complete,false);
    assert.equal(f.evidence.p_rate_complete,false);
    assert.deepEqual(f.evidence.p_bol,[]);
    assert.deepEqual(f.evidence.p_rate,[]);
  }
  const failed=await run({failEvidence:true});
  assert.equal(failed.names.at(-1),'rr_bol_rate_finish');
});

test('PO comparisons never pair unrelated IDs. The original reader still reports independent issues',async()=>{
  const ref=label=>({bolLabel:label,rateLabel:label,bol:'1234',rate:'1235',bolPage:1,ratePage:1});
  const f=await run({output:{...value,references:[ref('PO #'),ref('BOL #')]}});
  assert.deepEqual(f.finish.p_issues.map(x=>x.field),['bol_number']);
  const legacy=await run({input:{...job,poCheck:false},output:base});
  assert.equal(legacy.model.max_completion_tokens,1900);
  assert.equal(legacy.evidence,undefined);
  assert.equal(legacy.finish.p_status,'clear');
});
