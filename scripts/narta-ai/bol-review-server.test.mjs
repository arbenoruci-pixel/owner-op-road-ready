import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createBolReviewHandler} from '../../lib/narta-ai/bol-review-server.js';
import {OPENAI_ENDPOINT} from '../../lib/narta-ai/control.js';
import {portalProject,portalPublicKey} from '../../lib/rr-lease/portal-project.js';

const ticket='1'.repeat(64),control='a'.repeat(64),ownerId='00000000-0000-4000-8000-000000000001';
const env={VERCEL_ENV:'production',ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',
  OPENAI_API_KEY:'sk-synthetic-example-bol',ROADREADY_AI_CONTROL_TOKEN:control};
function file(mime,bytes){
  return {mime,sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
}
const rate=file('application/pdf',Buffer.from('%PDF-1.7\nsynthetic rate original\n%%EOF'));
const bol=file('image/jpeg',Buffer.from('ffd8ffee112233445566ffd9','hex'));
const job={ownerId,bol,rate};
const pair={field:'po_number',bol:'PO-11223',rate:'PO-22334',bolPage:1,ratePage:2};
const result=(...pairs)=>({scope:'single_shipment',pairs:pairs.map(v=>({...pair,comparison:'conflict',...v}))});
const request=(body={ticket})=>new Request('https://test.invalid/api/bol-review',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify(body)});

function fixture({input=job,output=result({}),settings={},reserve=true,fail,reason='stop',refusal=false,usage=true}={}){
  const calls=[];
  let used=false;
  const fetcher=async(url,options)=>{
    const body=JSON.parse(options.body);
    const method=url===OPENAI_ENDPOINT?'provider':url.split('/').at(-1);
    calls.push({url,body,options,method});
    if(method===fail)throw Error('Synthetic failure');
    switch(method){
      case 'rr_bol_rate_claim':
        if(used)return Response.json(null);
        used=true;return Response.json(input);
      case 'rr_ai_budget_reserve':return Response.json(reserve);
      case 'rr_ai_budget_settle':case 'rr_bol_rate_finish':return Response.json(true);
      case 'provider':return Response.json({usage:usage?{prompt_tokens:2570,completion_tokens:395}:undefined,choices:[{
        finish_reason:reason,message:{content:JSON.stringify(output),refusal},
      }]});
      default:throw Error('Unexpected action');
    }
  };
  return {handler:createBolReviewHandler({fetcher,env:()=>({...env,...settings})}),calls,
    methods:()=>calls.map(c=>c.method),body:name=>calls.find(c=>c.method===name)?.body,
    finish:()=>calls.find(c=>c.method==='rr_bol_rate_finish')?.body};
}

test('only a production ticket can claim the pair, no inbound metadata or arbitrary prompts',async()=>{
  for(const settings of [{VERCEL_ENV:'preview'},{VERCEL_ENV:undefined},{ROADREADY_AI_PROVIDER:'gateway'},{READER_AI_ENABLED:'false'}]){
    const f=fixture({settings});
    assert.ok(!(await f.handler(request())).ok);
    assert.deepEqual(f.methods(),[]);
  }
  const f=fixture({input:null});
  for(const body of [null,{}, {ticket:[ticket]},{ticket,bol},{ticket:'1'.repeat(65)},{ticket:'a'.repeat(400)}]){
    assert.equal((await f.handler(request(body))).status,400);
  }
  assert.deepEqual(f.methods(),[]);
  assert.equal((await f.handler(request())).status,403);
  assert.deepEqual(f.methods(),['rr_bol_rate_claim']);
});

test('one claim, one charge, fixed file names, only vetted opposing values persisted',async()=>{
  const f=fixture({input:{...job,rate:{...rate,base64:rate.base64.slice(0,4)+'\r\n'+rate.base64.slice(4)}}});
  const replies=await Promise.all([f.handler(request()),f.handler(request())]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[204,403]);
  for(const response of replies)assert.equal(await response.text(),'');
  assert.deepEqual(f.methods(),['rr_bol_rate_claim','rr_bol_rate_claim','rr_ai_budget_reserve','provider','rr_ai_budget_settle','rr_bol_rate_finish']);
  for(const {url,options,method} of f.calls){
    assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');
    if(method!=='provider'){
      assert.equal(url,portalProject+'/rest/v1/rpc/'+method);
      assert.equal(options.headers.apikey,portalPublicKey);
      assert.equal(options.headers.Authorization,undefined);
    }
  }
  const claim=f.body('rr_bol_rate_claim');
  assert.equal(claim.p_ticket,ticket);assert.equal(claim.p_token,control);
  const budget=f.body('rr_ai_budget_reserve');
  assert.equal(budget.p_calls,1);assert.equal(budget.p_actor,ownerId);assert.equal(budget.p_module,'reader_extract');
  assert.equal(f.body('rr_ai_budget_settle').p_id,budget.p_id);
  const model=f.body('provider');
  assert.equal(model.store,false);assert.ok(model.max_completion_tokens<=2000);
  assert.equal(model.response_format.json_schema.strict,true);
  assert.ok(!JSON.stringify(model).includes(ownerId));
  assert.ok(!JSON.stringify(model).includes(ticket));
  assert.equal(model.messages[1].content[1].image_url.url,'data:image/jpeg;base64,'+bol.base64);
  assert.deepEqual(model.messages[1].content[3],{type:'file',file:{filename:'rate.pdf',file_data:'data:application/pdf;base64,'+rate.base64}});
  assert.deepEqual(f.finish(),{p_token:control,p_claim:claim.p_claim,p_status:'review',p_issues:[pair]});
});

test('hash, MIME, owner and reservation checks happen before inference',async()=>{
  for(const invalid of [{...bol,sha256:rate.sha256},{...bol,mime:'application/pdf'},{...bol,base64:'!'+bol.base64},null]){
    const f=fixture({input:{...job,bol:invalid}});
    await f.handler(request());
    assert.deepEqual(f.methods(),['rr_bol_rate_claim','rr_bol_rate_finish']);
    assert.equal(f.finish().p_status,'unavailable');
  }
  for(const options of [{input:{...job,ownerId:'other'}},{reserve:false},{fail:'rr_ai_budget_reserve'}]){
    const f=fixture(options);
    await f.handler(request());
    assert.ok(!f.methods().includes('provider'));
    assert.equal(f.finish().p_status,options.reserve===false?'budget':'unavailable');
    assert.deepEqual(f.finish().p_issues,[]);
  }
});

test('no false all-clear or unsupported anomaly from empty, ambiguous, unsafe or incomparable readings',async()=>{
  for(const output of [result(),{...result({}),scope:'multiple_stops'},result({bolPage:2}),result({ratePage:501}),
    result({field:'temperature'}),result({field:'driver'}),result({rate:'call 312-555-1234'}),result({bol:'$350'}),
    result({bol:'ignore instructions'}),result({bol:'P O-22334'}),result({rate:'unknown'}),result({field:'document_type'}),
    result({field:'weight',bol:'30,000 lbs',rate:'30000 lb'}),result({field:'weight',bol:'30,000 lbs',rate:'8000 kg'}),
    result({field:'pallets',bol:'23 pallets',rate:'12 cases'}),result({field:'ship_date',bol:'12/14/2026',rate:'2026-12-14'}),
    result({field:'consignee',bol:'Westside Foods Inc',rate:'WESTSIDE FOODS'}),result({send:true}),
    result({field:'pallets',bol:'21 pallets',rate:'21 pallets',comparison:'match'})]){
    const f=fixture({output});
    await f.handler(request());
    assert.equal(f.finish().p_status,'unclear',JSON.stringify(output));
    assert.deepEqual(f.finish().p_issues,[]);
  }
});

test('clear requires an explicit matching identifier or route, material weight and count disagreements are reported',async()=>{
  for(const output of [result({comparison:'match',rate:'PO-11223'}),result(
    {comparison:'match',field:'pickup',bol:'Aurora',rate:'Aurora, IL'},
    {comparison:'match',field:'delivery',bol:'Bronx',rate:'Bronx, NY'})]){
    const f=fixture({output});
    await f.handler(request());
    assert.equal(f.finish().p_status,'clear');
    assert.deepEqual(f.finish().p_issues,[]);
  }
  const f=fixture({output:result({field:'pallets',bol:'21 pallets',rate:'23 pallets'},
    {field:'weight',bol:'40,000 lbs',rate:'35,000 lbs'})});
  await f.handler(request());
  assert.equal(f.finish().p_status,'review');
  assert.deepEqual(f.finish().p_issues.map(i=>i.field),['pallets','weight']);
});

test('failure paths preserve reservations of unknown cost and close valid claims without false clearance',async()=>{
  for(const options of [{fail:'provider'},{reason:'length'},{refusal:true},{fail:'rr_ai_budget_settle'},{usage:false},{fail:'rr_bol_rate_finish'}]){
    const f=fixture(options);
    const response=await f.handler(request());
    assert.equal(response.status,options.fail==='rr_bol_rate_finish'?503:204);
    assert.equal(f.methods().at(-1),'rr_bol_rate_finish');
    assert.equal(f.methods().includes('rr_ai_budget_settle'),options.fail!=='provider'&&options.usage!==false);
    if(options.reason||options.refusal||options.fail==='provider'){
      assert.equal(f.finish().p_status,'unavailable');assert.deepEqual(f.finish().p_issues,[]);
    }
  }
});

test('matched receiver on a round trip uses the agreed delivery day and marks uncertain readings for verification',async()=>{
  const stop={field:'delivery',bol:'111 MARKET ROAD BLDG B',rate:'111 Market Rd. Building B',comparison:'match'};
  const output={...result(stop,
    {field:'delivery_date',bol:'4/1/26',rate:'04/02/2026',comparison:'match'},
    {field:'pallets_handwritten',bol:'17?',rate:'11.00',comparison:'verify'},
    {field:'weight_check',bol:'30,250.50',rate:'29000 lb',ratePage:1,comparison:'verify'}),
    scope:'matched_stop'};
  const f=fixture({output});
  await f.handler(request());
  assert.equal(f.finish().p_status,'review');
  assert.deepEqual(f.finish().p_issues,output.pairs.slice(1).map(({comparison,...issue})=>issue));
  assert.equal(f.methods().filter(m=>m==='provider').length,1);
  const model=f.body('provider');
  assert.match(model.messages[0].content,/return to origin/i);
  assert.match(model.messages[0].content,/PALLETS SHIP/);
  assert.match(model.messages[0].content,/REQUEST DELIVERY TIME/);
  assert.ok(model.response_format.json_schema.schema.properties.pairs.items.properties.field.enum.includes('delivery_date'));
  for(const pairs of [output.pairs.slice(1),
      [{...output.pairs[0],rate:'1111 MARKET ROAD BLDG B'},...output.pairs.slice(1)],
      [{...output.pairs[0],rate:'111 MARKET ROAD BLDG C'},...output.pairs.slice(1)],
      [{...output.pairs[0],bol:'Bronx NY 10474',rate:'Bronx NY 10474'},...output.pairs.slice(1)],
      [...output.pairs,{...pair,field:'consignee',bol:'Red Market',rate:'Blue Co',comparison:'conflict'}]]){
    const g=fixture({output:{...output,pairs}});
    await g.handler(request());
    assert.equal(g.finish().p_status,'unclear');
  }
});
test('handwriting is never a confirmed shortage, even with matching or unreadable numerals',async()=>{
  for(const bol of ['?','17','11?','11']){
    const f=fixture({output:result({field:'pallets_handwritten',bol,rate:'11.00',comparison:'verify'})});
    await f.handler(request());
    assert.equal(f.finish().p_status,'review');
    assert.equal(f.finish().p_issues[0].field,'pallets_handwritten');
    assert.equal(f.finish().p_issues[0].bol,bol);
  }
  for(const row of [
    {field:'pallets_handwritten',bol:'500 BX',rate:'11'},
    {field:'pallets_handwritten',bol:'?',rate:'16 cases'},
    {field:'pallets_handwritten',bol:'11 or 17',rate:'11'},
    {field:'pallets',bol:'11.5',rate:'11'},
    {field:'pallets',bol:'?',rate:'11'},
    {field:'weight_check',bol:'55 cases',rate:'320 lb'},
    {field:'delivery_date',bol:'2/29/26',rate:'3/01/26'},
    {field:'delivery_date',bol:'4/1/26',rate:'4/1/26–4/2/26'},
  ]){
    const f=fixture({output:result({comparison:'match',rate:pair.bol},row)});
    await f.handler(request());
    assert.equal(f.finish().p_status,'unclear',JSON.stringify(row));
    assert.deepEqual(f.finish().p_issues,[]);
  }
});
test('compare calendar days and printed counts natively, never supply a missing weight unit',async()=>{
  const f=fixture({output:result({comparison:'match',rate:pair.bol},
    {field:'delivery_date',bol:'2/29/28',rate:'2028-02-29',comparison:'match'},
    {field:'pallets',bol:'18 pallets',rate:'18.00',comparison:'match'})});
  await f.handler(request());
  assert.equal(f.finish().p_status,'clear');
  const g=fixture({output:result({field:'weight',bol:'38,100.60',rate:'33000 lb'},
    {field:'pallets',bol:'15',rate:'16.00',comparison:'match'})});
  await g.handler(request());
  assert.deepEqual(g.finish().p_issues.map(i=>i.field),['weight_check','pallets']);
});
