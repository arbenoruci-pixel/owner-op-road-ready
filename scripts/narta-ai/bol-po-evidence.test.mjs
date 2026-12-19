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
const labelled=(page,label,labelPage,...ids)=>({page,state:ids.length?'orders':'none',
  orders:ids.map(id=>({label,labelPage,id}))});
const page=(page,...ids)=>labelled(page,'PO Number',page,...ids);
const orders=Array.from({length:14},(_,i)=>'00000000'+String(i+1).padStart(2,'0'));
const base={validDocuments:true,shipTo:null,requestedDelivery:null,shippedPallets:null,packageCount:null,
  itemWeights:[],bolWeight:null,rateStops:[],rateWeight:null,splitOrPartial:false,pairs:[],shipmentDates:null,
  references:[{bolLabel:'Load #',rateLabel:'Load #',bol:'1234',rate:'1234',bolPage:1,ratePage:1}]};
const scan={documentType:'BOL',pages:[page(1,...orders.slice(0,4)),page(2,orders[0],...orders.slice(4,13))]};
const contract={documentType:'RATE',pages:[page(1),page(2),page(3,...orders.slice(0,2)),
  labelled(4,'PO Number',3,...orders.slice(2))]};

async function run({input=job,output=base,bolResult=scan,rateResult=contract,reserve=true,reason='stop',
  failEvidence=false,failModel,refuseModel,denyReservation}={}){
  const calls=[];
  let reservations=0;
  const fetcher=async(url,opts)=>{
    const name=url===OPENAI_ENDPOINT?'model':url.split('/').at(-1);
    const body=JSON.parse(opts.body);
    calls.push({name,body});
    if(name==='rr_bol_rate_claim')return Response.json(input);
    if(name==='rr_ai_budget_reserve')return Response.json(reserve&&++reservations!==denyReservation);
    if(name==='model'){
      const kind=body.response_format.json_schema.name;
      if(failModel===kind)throw Error('offline');
      const value={pickup_document_pairs:output,pickup_bol_orders:bolResult,pickup_rate_orders:rateResult}[kind];
      return Response.json({usage:{prompt_tokens:3300,completion_tokens:1100},
        choices:[{finish_reason:reason,message:{refusal:kind===refuseModel?'declined':null,content:JSON.stringify(value)}}]});
    }
    if(name==='rr_bol_po_evidence'&&failEvidence)throw Error('offline');
    if(['rr_ai_budget_settle','rr_bol_po_evidence','rr_bol_rate_finish'].includes(name))return Response.json(true);
    throw Error('Unexpected action');
  };
  const handler=createBolReviewHandler({fetcher,env:()=>settings});
  const res=await handler(new Request('https://test.invalid/api/bol-review',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})}));
  assert.equal(res.status,204);
  const find=name=>calls.find(c=>c.name===name)?.body;
  const models=calls.filter(c=>c.name==='model').map(c=>c.body);
  return {evidence:find('rr_bol_po_evidence'),finish:find('rr_bol_rate_finish'),
    model:find('model'),calls,models,names:calls.map(c=>c.name)};
}

test('isolated, strictly typed, budgeted readings with all original pages and evidence before finish',async()=>{
  const f=await run();
  const reserves=f.calls.filter(c=>c.name==='rr_ai_budget_reserve').map(c=>c.body);
  assert.equal(reserves.length,3);
  assert.ok(reserves.every(c=>c.p_calls===1&&c.p_module==='reader_extract'));
  const tickets=new Set(reserves.map(c=>c.p_id));
  assert.equal(tickets.size,3);
  assert.deepEqual(new Set(f.calls.filter(c=>c.name==='rr_ai_budget_settle').map(c=>c.body.p_id)),tickets);
  assert.deepEqual(f.names.slice(-2),['rr_bol_po_evidence','rr_bol_rate_finish']);
  assert.equal(f.models.length,3);
  assert.ok(f.models.every(m=>m.response_format.json_schema.strict&&m.store===false));
  for(const [kind,doc,other,count] of [['BOL',bol,rate,2],['RATE',rate,bol,4]]){
    const read=f.models.find(m=>m.response_format.json_schema.name==='pickup_'+kind.toLowerCase()+'_orders');
    assert.equal(read.max_completion_tokens,2200);
    assert.ok(read.messages[0].content.includes(kind+' physical pages: '+count));
    assert.equal(read.messages.length,2);
    assert.deepEqual(read.messages[1].content,[{type:'file',file:{filename:kind.toLowerCase()+'.pdf',
      file_data:'data:application/pdf;base64,'+doc.base64}}]);
    assert.ok(!JSON.stringify(read).includes(other.base64));
    assert.ok(!JSON.stringify(read).includes(orders[0]));
  }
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
    const {evidence}=await run({bolResult:{...scan,pages:bolPoPages}});
    assert.equal(evidence.p_bol_complete,false);
    assert.equal(evidence.p_rate_complete,true);
  }
});

test('image pages preserve punctuation, case and zeros. Fully inspected no-PO pages are explicit',async()=>{
  const image=file(Buffer.from('ffd8ffe0000000ffd9','hex'),'image/jpeg');
  const f=await run({input:{...job,bol:image},bolResult:{...scan,pages:[page(1,'AB/00x-1.2')]},
    rateResult:{...contract,pages:[page(1),page(2),page(3),page(4)]}});
  assert.deepEqual(f.evidence.p_bol,['AB/00x-1.2']);
  assert.equal(f.evidence.p_bol_complete,true);
  assert.deepEqual(f.evidence.p_rate,[]);
  assert.equal(f.evidence.p_rate_complete,true);
  const broken=await run({input:{...job,rate:file(Buffer.from('%PDF-1.7\n%%EOF'))}});
  assert.equal(broken.evidence.p_rate_complete,false);
});

test('invalid document, budget hold, truncation and malformed result require manual PO review',async()=>{
  for(const params of [{reserve:false},{reason:'length'},{output:{}},{output:{...base,validDocuments:false}}]){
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
  const f=await run({output:{...base,references:[ref('PO #'),ref('BOL #')]}});
  assert.deepEqual(f.finish.p_issues.map(x=>x.field),['bol_number']);
  const legacy=await run({input:{...job,poCheck:false},output:base});
  assert.equal(legacy.model.max_completion_tokens,1900);
  assert.equal(legacy.models.length,1);
  assert.equal(legacy.evidence,undefined);
  assert.equal(legacy.finish.p_status,'clear');
});

test('a single consignee PO stays one of fourteen even if joint references echo the rate list',async()=>{
  const label='Consignee PO#';
  const bolResult={...scan,pages:[labelled(1,label,1,orders[3]),page(2)]};
  const references=orders.slice(0,3).map(id=>({bolLabel:label,rateLabel:'PO Number',bol:id,rate:id,bolPage:1,ratePage:3}));
  const f=await run({output:{...base,references},bolResult});
  assert.deepEqual(f.evidence.p_bol,[orders[3]]);
  assert.equal(f.evidence.p_bol_complete,true);
  assert.deepEqual(f.evidence.p_rate,orders);
  assert.equal(f.evidence.p_rate_complete,true);
  const echo=await run({output:{...base,bolPoPages:contract.pages},bolResult});
  assert.equal(echo.evidence.p_bol_complete,false);
  assert.deepEqual(echo.evidence.p_bol,[]);
  const swapped=await run({bolResult:{...scan,documentType:'RATE'},rateResult:{...contract,documentType:'BOL'}});
  assert.deepEqual(swapped.evidence.p_bol,[]);
  assert.deepEqual(swapped.evidence.p_rate,[]);
});

test('require genuine PO labels, reject supplier fields and broken table continuations',async()=>{
  for(const label of ['Pickup Number','Appointment #','Supplier PO','Cust. Ord#','Master Link','Shipper PO#','']){
    const f=await run({bolResult:{...scan,pages:[labelled(1,label,1,'01234'),page(2)]}});
    assert.deepEqual(f.evidence.p_bol,[]);
    assert.equal(f.evidence.p_bol_complete,false);
    assert.equal(f.finish.p_status,'unclear');
  }
  const mixed=labelled(1,'Consignee P.O. #',1,orders[3]);
  mixed.orders.push(...page(1,'A123456').orders);
  const {evidence}=await run({bolResult:{...scan,pages:[mixed,page(2)]}});
  assert.deepEqual(evidence.p_bol,[orders[3]]);
  assert.equal(evidence.p_bol_complete,false);
  for(const row of [labelled(4,'PO Number',1,'123'),labelled(4,'PO Number',5,'123'),
    labelled(4,'Pickup Number',4,'123'),labelled(4,'Customer PO',3,'123')]){
    const f=await run({rateResult:{...contract,pages:[page(1,'456'),page(2),page(3,'789'),row]}});
    assert.deepEqual(f.evidence.p_rate,['456','789']);
    assert.equal(f.evidence.p_rate_complete,false);
  }
});

test('denied, offline or refused isolated calls cannot fall back to the joint result',async()=>{
  for(const [source,n] of [['bol',2],['rate',3]]){
    const name='pickup_'+source+'_orders';
    for(const params of [{denyReservation:n},{failModel:name},{refuseModel:name}]){
      const f=await run(params);
      assert.equal(f.models.length,params.denyReservation?2:3);
      assert.equal(f.evidence['p_'+source+'_complete'],false);
      assert.deepEqual(f.evidence['p_'+source],[]);
      assert.equal(f.finish.p_status,'unclear');
      assert.equal(f.names.filter(x=>x==='rr_ai_budget_settle').length,params.refuseModel?3:2);
    }
  }
});

test('joint evidence must cite a physical page of the right file with or without PO checks',async()=>{
  for(const poCheck of [true,false]){
    const input={...job,poCheck};
    for(const pages of [{bolPage:3},{ratePage:5},{bolPage:300}]){
      const output={...base,references:[{...base.references[0],...pages}]};
      const {finish}=await run({input,output});
      assert.equal(finish.p_status,'unclear');
      assert.deepEqual(finish.p_issues,[]);
    }
    const output={...base,references:[{...base.references[0],bolPage:2,ratePage:4}]};
    assert.equal((await run({input,output})).finish.p_status,'clear');
    const shipTo={street:'10 West Street',receiver:'Acme',zip:'12345',page:2};
    const rateStops=[{...shipTo,page:4,pallets:'11',deliveryDate:'12/24/26'}];
    const delivery={...output,shipTo,rateStops,requestedDelivery:{value:'12/23/26',page:300}};
    const f=await run({input,output:delivery});
    assert.equal(f.finish.p_status,'unclear');
    assert.deepEqual(f.finish.p_issues,[]);
    const g=await run({input,output:{...delivery,shippedPallets:{value:'4',page:2,handwritten:false}}});
    assert.deepEqual(g.finish.p_issues.map(x=>x.field),['pallets']);
  }
});

test('isolated PO reads support Ref: PO and retain legitimate punctuation, never dates or truncated IDs',async()=>{
  const labelledOrders=id=>({...scan,pages:[labelled(1,'Ref: PO',1,id),page(2)]});
  const valid=await run({bolResult:labelledOrders('AB/00x-1.2')});
  assert.deepEqual(valid.evidence.p_bol,['AB/00x-1.2']);
  assert.equal(valid.evidence.p_bol_complete,true);
  for(const id of ['1234-','1234/','1234.','12/20/2026','2026-12-20','12/20/26']){
    const f=await run({bolResult:labelledOrders(id),rateResult:{...contract,pages:[page(1,id),page(2),page(3),page(4)]}});
    assert.deepEqual(f.evidence.p_bol,[]);
    assert.deepEqual(f.evidence.p_rate,[]);
    assert.equal(f.evidence.p_bol_complete,false);
    assert.equal(f.evidence.p_rate_complete,false);
    assert.equal(f.finish.p_status,'unclear');
  }
});

test('pickup house numbers, trailer class, and identifier punctuation are checked independently',async()=>{
  const check=async(field,bol,rate,comparison='match')=>{
    const pairs=[{field,bol,rate,comparison,bolPage:1,ratePage:1}];
    return (await run({output:{...base,pairs}})).finish;
  };
  for(const comparison of ['match','conflict']){
    const f=await check('pickup','10 West Street','110 West Street',comparison);
    assert.equal(f.p_status,'review');
    assert.deepEqual(f.p_issues.map(i=>i.field),['pickup']);
    for(const term of ['-10 DEGREE','-10°F','32 F continuous','35 degrees F','-10','Reefer 36°F']){
      const g=await check('equipment',term,'R53 REEFER 53',comparison);
      assert.equal(g.p_status,'unclear');
      assert.deepEqual(g.p_issues,[]);
    }
  }
  assert.equal((await check('pickup','10 West Street','10 W St')).p_status,'clear');
  assert.equal((await check('pickup','10 West Street','West Street')).p_status,'unclear');
  assert.equal((await check('equipment','R53 REEFER 53',"53' Reefer")).p_status,'clear');
  assert.equal((await check('equipment','Dry van','Reefer')).p_status,'review');
  const f=await run({output:{...base,references:[{...base.references[0],bol:'AB-12-34',rate:'AB-123-4'}]}});
  assert.equal(f.finish.p_status,'unclear');
});

test('Pick up on is an explicit ship date, other unclassified date labels need review',async()=>{
  for(const [label,status] of [['Pick up on','review'],['Shipment Date','review'],['Date','unclear']]){
    const shipmentDates={bolLabel:label,rateLabel:'Pickup Date',bol:'12/20/26',rate:'12/23/26',bolPage:1,ratePage:1};
    const {finish}=await run({output:{...base,shipmentDates}});
    assert.equal(finish.p_status,status);
    assert.deepEqual(finish.p_issues.map(i=>i.field),status==='review'?['ship_date']:[]);
  }
});
