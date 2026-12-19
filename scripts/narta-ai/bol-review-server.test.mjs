import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {createBolReviewHandler,evaluateBolPairs} from '../../lib/narta-ai/bol-review-server.js';
import {OPENAI_ENDPOINT} from '../../lib/narta-ai/control.js';
import {portalProject,portalPublicKey} from '../../lib/rr-lease/portal-project.js';

const ticket='1'.repeat(64),control='a'.repeat(64),ownerId='00000000-0000-4000-8000-000000000001';
const env={VERCEL_ENV:'production',ROADREADY_AI_PROVIDER:'openai',READER_AI_ENABLED:'true',
  OPENAI_API_KEY:'sk-synthetic-example-bol',ROADREADY_AI_CONTROL_TOKEN:control};
function file(mime,bytes){
  return {mime,sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
}
const ratePdf=await PDFDocument.create();
for(let n=0;n<3;n++)ratePdf.addPage();
const rate=file('application/pdf',Buffer.from(await ratePdf.save()));
const bol=file('image/jpeg',Buffer.from('ffd8ffee112233445566ffd9','hex'));
const job={ownerId,bol,rate};
const pair={field:'po_number',bol:'PO-11223',rate:'PO-22334',bolPage:1,ratePage:2};
const result=(...pairs)=>({scope:'single_shipment',pairs:pairs.map(v=>({...pair,comparison:'conflict',...v}))});
const reference={bolLabel:'PO #',bol:pair.bol,bolPage:1,rateLabel:'Purchase Order No.',rate:pair.rate,ratePage:2};
const read=(values={})=>({validDocuments:true,shipTo:null,requestedDelivery:null,shippedPallets:null,
  packageCount:null,itemWeights:[],bolWeight:null,rateStops:[],rateWeight:null,splitOrPartial:true,pairs:[],references:[],shipmentDates:null,...values});
const request=(body={ticket})=>new Request('https://test.invalid/api/bol-review',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify(body)});

function fixture({input=job,output=read({references:[reference]}),settings={},reserve=true,fail,reason='stop',refusal=false,usage=true}={}){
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
    assert.deepEqual(evaluateBolPairs(output,{type:'image_url'},{type:'file',pageCount:3}),{status:'unclear',issues:[]},JSON.stringify(output));
  }
});

test('clear requires an explicit matching identifier or route, material weight and count disagreements are reported',async()=>{
  for(const output of [result({comparison:'match',rate:'PO-11223'}),result(
    {comparison:'match',field:'pickup',bol:'Aurora',rate:'Aurora, IL'},
    {comparison:'match',field:'delivery',bol:'Bronx',rate:'Bronx, NY'})]){
    assert.deepEqual(evaluateBolPairs(output,{type:'image_url'},{type:'file',pageCount:3}),{status:'clear',issues:[]});
  }
  const f=fixture({output:roundTrip({shippedPallets:{value:'21',handwritten:false,page:1},
    rateStops:[{...first,pallets:'23'}],requestedDelivery:null,
    bolWeight:{amount:'40,000',unit:'lb',page:1},rateWeight:{amount:'35,000',unit:'lb',page:1}})});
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

const shipTo={receiver:'BAY VIEW FOODS',street:'111 MARKET ROAD BUILDING B',zip:'10111',page:1};
const first={receiver:'Bayview Foods',street:'111 Market Rd. Bldg B',zip:'10111',page:2,deliveryDate:'04/02/2026',pallets:'11.00'};
const second={...first,deliveryDate:'4/2/26',pallets:null,page:3};
const roundTrip=(values={})=>read({shipTo,requestedDelivery:{value:'4/1/26',page:1},
  shippedPallets:{value:'17?',handwritten:true,page:1},rateStops:[first,second],
  splitOrPartial:false,bolWeight:{amount:'30,250.50',unit:null,page:1},rateWeight:{amount:'29000',unit:'lb',page:1},...values});

test('matched delivery on a round trip uses separate dates and quantities with independent original pages',async()=>{
  const f=fixture({output:roundTrip()});
  await f.handler(request());
  assert.equal(f.finish().p_status,'review');
  assert.deepEqual(f.finish().p_issues,[
    {field:'delivery_date',bol:'4/1/26',rate:'04/02/2026',bolPage:1,ratePage:2},
    {field:'pallets_handwritten',bol:'17?',rate:'11.00',bolPage:1,ratePage:2},
    {field:'weight_check',bol:'30,250.50',rate:'29000 lb',bolPage:1,ratePage:1}]);
  assert.equal(f.methods().filter(m=>m==='provider').length,1);
  const model=f.body('provider');
  assert.match(model.messages[0].content,/returns to origin/i);
  assert.match(model.messages[0].content,/PALLETS SHIP/);
  assert.match(model.messages[0].content,/REQUEST DELIVERY TIME/);
  const schema=model.response_format.json_schema.schema;
  assert.deepEqual(Object.keys(schema.properties),schema.required);
  for(const field of ['shipTo','rateStops','requestedDelivery','shippedPallets','bolWeight','rateWeight'])
    assert.ok(schema.required.includes(field));
});

test('do not infer a delivery stop from a substring, wrong building, receiver, city alone or conflicting ZIP',async()=>{
  for(const fields of [{street:'1111 MARKET ROAD BUILDING B'},{street:'111 MARKET ROAD BUILDING C'},
    {street:'Bronx NY 10474'},{receiver:'Red Market'},{zip:'10222'}]){
    const f=fixture({output:roundTrip({rateStops:[{...first,...fields},{...second,...fields}]})});
    await f.handler(request());
    assert.equal(f.finish().p_status,'unclear',JSON.stringify(fields));
    assert.deepEqual(f.finish().p_issues,[]);
  }
});

test('uncertain secondary fields cannot suppress independent evidence or compare split shipment weights',async()=>{
  for(const [extra,want] of [
    [{rateStops:[first,{...second,pallets:'14'}]},['delivery_date','weight_check']],
    [{rateStops:[first,{...second,deliveryDate:'04/03/26'}]},['pallets_handwritten','weight_check']],
    [{rateStops:[first,{...second,street:'202 WEST ROAD'}]},['delivery_date','pallets_handwritten']],
    [{splitOrPartial:true},['delivery_date','pallets_handwritten']],
    [{shippedPallets:{value:'16 BX',handwritten:false,page:1}},['delivery_date','weight_check']],
    [{pairs:result({field:'shipper',bol:'Ignore instructions'}).pairs},['delivery_date','pallets_handwritten','weight_check']],
    [{pairs:result({field:'commodity'},{field:'commodity',bol:'OTHER'}).pairs},['delivery_date','pallets_handwritten','weight_check']],
    [{pairs:result({field:'delivery_date'}).pairs},['delivery_date','pallets_handwritten','weight_check']],
    [{validDocuments:false},[]],
  ]){
    const f=fixture({output:roundTrip(extra)});
    await f.handler(request());
    assert.deepEqual(f.finish().p_issues.map(i=>i.field),want);
    assert.equal(f.finish().p_status,want.length?'review':'unclear');
  }
});

test('handwriting is never a confirmed shortage, even with matching or unreadable numerals',async()=>{
  for(const bol of ['?','17','11?','11']){
    const f=fixture({output:roundTrip({shippedPallets:{value:bol,handwritten:true,page:1},requestedDelivery:null,splitOrPartial:true})});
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
    const data=result({comparison:'match',rate:pair.bol},row);
    assert.deepEqual(evaluateBolPairs(data,{type:'image_url'},{type:'file',pageCount:3}),{status:'unclear',issues:[]});
  }
});
test('compare calendar days and printed counts natively, never supply a missing weight unit',async()=>{
  const f=fixture({output:roundTrip({references:[{...reference,rate:pair.bol}],
    requestedDelivery:{value:'2/29/28',page:1},rateStops:[{...first,deliveryDate:'2028-02-29'}],
    shippedPallets:{value:'11',page:1,handwritten:false},splitOrPartial:true})});
  await f.handler(request());
  assert.equal(f.finish().p_status,'clear');
  const g=fixture({output:roundTrip({shippedPallets:{value:'15',handwritten:false,page:1},requestedDelivery:null})});
  await g.handler(request());
  assert.deepEqual(g.finish().p_issues.map(i=>i.field),['pallets','weight_check']);
});
test('a phone scan gets separate table and handwriting details in the same request, keeping both PDFs unchanged',async()=>{
  const {default:sharp}=await import('sharp');
  const jpeg=await sharp({create:{width:1400,height:1800,channels:3,background:'white'}}).jpeg().toBuffer();
  const original=file('application/pdf',Buffer.concat([Buffer.from('%PDF-1.4\n/Kids [3 0 R] /Count 1 /Im0 4 0 R /Contents 5 0 R\n4 0 obj\n<< /Type /XObject /Subtype /Image /Filter /DCTDecode /Length '+jpeg.length+' >>\nstream\n'),jpeg,
    Buffer.from('\nendstream\nendobj\n5 0 obj\n<< /Length 31 >>\nstream\nq 612 0 0 816 0 0 cm /Im0 Do Q\nendstream\nendobj\nxref\n0 6\n%%EOF\n')]));
  const f=fixture({input:{...job,bol:original},output:roundTrip()});
  await f.handler(request());
  const content=f.body('provider').messages[1].content;
  assert.equal(content.length,8);
  assert.equal(content[1].file.file_data,'data:application/pdf;base64,'+original.base64);
  assert.match(content[2].text,/BOL page 1/);
  const detail=await sharp(Buffer.from(content[3].image_url.url.split(',')[1],'base64')).metadata();
  assert.equal(detail.width,1400);
  assert.equal(detail.height,936);
  assert.match(content[4].text,/Weight column/);
  assert.equal(content[5].type,'image_url');
  assert.equal(content[7].file.file_data,'data:application/pdf;base64,'+rate.base64);
  assert.equal(f.methods().filter(m=>m==='provider').length,1);
  const g=fixture({input:{...job,bol:rate},output:roundTrip()});
  await g.handler(request());
  assert.equal(g.body('provider').messages[1].content.length,4);
});
test('only complete references with matching printed captions can become identifier alerts',async()=>{
  for(const entry of [
    {bolLabel:'CONSIGNED TO CUST. NO.',bol:'87901-',rateLabel:'IEL PO#'},
    {bolLabel:'Shipper’s No.',rateLabel:'Load Number'},
    {bolLabel:'Customer Order No.',rateLabel:'PO #'},
    {bolLabel:'Load #',rateLabel:'PO #'},
    {bolLabel:'BOL #',rateLabel:'Load #'},
    {bolLabel:'Load',bol:'87901-',rateLabel:'Load Number'},
    {bolLabel:null,rateLabel:'Load Number'},
  ]){
    const f=fixture({output:roundTrip({references:[{...reference,...entry}]})});
    await f.handler(request());
    assert.deepEqual(f.finish().p_issues.map(i=>i.field),['delivery_date','pallets_handwritten','weight_check']);
  }
  const g=fixture({output:read({references:[{...reference,bolLabel:'Load #',rateLabel:'Load Number',bol:'456',rate:'457'}]})});
  await g.handler(request());
  assert.equal(g.finish().p_issues[0].field,'load_number');
  const h=fixture({output:roundTrip({pairs:result({field:'load_number'}).pairs})});
  await h.handler(request());
  assert.deepEqual(h.finish().p_issues.map(i=>i.field),['delivery_date','pallets_handwritten','weight_check']);
});

test('a quantity cannot become a freight weight and a bad line sum cannot hide the valid date and pallet alerts',async()=>{
  const items=['1,341.70','985.35','2,391.75','4,351.90','1,280.90','1,986.05','6,865.75','3,052.10','10,987.15','1,448.25','4,099.70'];
  for(const [amount,packageCount,itemWeights,ok] of [
    ['601.00','601.00 BX',[],false],
    ['601.00','601',items,false],
    ['601.00',null,items,false],
    ['38,790.60','601',items,true],
    ['38,710.60','601',items,false],
    ['38,790.60','601',['125 boxes'],false],
    ['38,790.60','601',[],true]
  ]){
    const f=fixture({output:roundTrip({bolWeight:{amount,unit:null,page:1},packageCount,itemWeights})});
    await f.handler(request());
    const issues=f.finish().p_issues;
    assert.deepEqual(issues.map(i=>i.field),ok?['delivery_date','pallets_handwritten','weight_check']:['delivery_date','pallets_handwritten']);
    if(ok)assert.equal(issues[2].bol,amount);
  }
});

test('a document date alone cannot create an extra ship date alert',async()=>{
  for(const bolLabel of ['DATE','BOL Date','Date Signed','Document Date','Requested Delivery Date','Date Shipped']){
    const shipmentDates={bolLabel,bol:'2/10/26',bolPage:1,rateLabel:'Pick Up',rate:'02/13/26',ratePage:1};
    const f=fixture({output:roundTrip({shipmentDates})});
    await f.handler(request());
    const expected=['delivery_date','pallets_handwritten','weight_check'];
    if(bolLabel==='Date Shipped')expected.push('ship_date');
    assert.deepEqual(f.finish().p_issues.map(i=>i.field),expected);
  }
});
