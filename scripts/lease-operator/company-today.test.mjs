import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readCompanyToday,companyToday,readBolRateAlerts} from '../../app/operator/companyToday.js';
import {companyDecisions} from '../../app/operator/companyDecisions.js';
import {reminderKey} from '../../app/operator/companyReminderState.js';

const now=Date.parse('2026-12-04T15:00:00Z'),doneAt='2026-12-04T13:00:00Z';
const operators=[{id:'one',driver_name:'A Driver'},{id:'two',driver_name:'B Driver'}];
const load={id:'one-load',load_number:'L-10',operator_id:'one',broker_name:'Example',status:'picked_up',
  load_type:'FREIGHT',billing_channel:'FIRSTLINE_FACTORED',gross_cents:66000,pickup_timezone:'America/Chicago',
  pickup_at:doneAt,delivery_at:'2026-12-04T22:30:00Z',updated_at:doneAt};
const pickup={key:'a',kind:'pickup',number:1,address:'100 Example Road',doneAt,bolFiles:[{id:'bol'}]};
const drop=n=>({key:'d'+n,kind:'delivery',number:n,address:'Receiver '+n,pods:[],zone:'America/New_York'});
const delivered=n=>({...drop(n),doneAt,pods:[{id:'pod'+n}]});
const covered=delivery=>({delivery,document_id:'pod'+delivery});
const draft={load_id:load.id,status:'pending_review',deliveries:{total:3,covered:[covered(1),covered(2)]}};
function view(stops,changes={}){
  const data={operators,loads:[load],routes:{[load.id]:stops},...changes};
  const before=structuredClone(data);
  const out=companyToday(data,now);
  assert.deepEqual(data,before);
  return out;
}

const ownerData={operators:[{...operators[0],carrier_user_id:'owner'}],loads:[load],routes:{[load.id]:[pickup,drop(1)]}};
const mismatch={id:'check-1',loadId:load.id,stopKey:pickup.key,status:'review',createdAt:doneAt,issues:[
  {field:'po_number',bol:'00044',rate:'00045',bolPage:1,ratePage:2},
  {field:'pallets',bol:'20 pallets',rate:'21 pallets',bolPage:3,ratePage:2}
]};
test('only the owner reads BOL alerts, sees each result once, and sees a resolved result disappear on refresh',async()=>{
  const calls=[];
  let rows=[mismatch,mismatch];
  const client={rpc:async(...args)=>{calls.push(args);return {data:rows};}};
  assert.equal(await readBolRateAlerts(client,'owner','manager'),null);
  assert.equal(await readBolRateAlerts(client,null,null),null);
  assert.equal(calls.length,0);
  const refresh=async()=>companyToday(ownerData,now,await readBolRateAlerts(client,'owner','owner'));
  const today=await refresh();
  const tasks=companyDecisions(today,[],now);
  assert.equal(tasks.length,1);
  const [item]=tasks;
  assert.equal(item.kind,'bol-rate');
  assert.equal(item.target,'documents');
  assert.equal(item.stopKey,pickup.key);
  assert.equal(item.loadNumber,load.load_number);
  assert.equal(item.driverName,'A Driver');
  assert.equal(item.tone,'urgent');
  assert.match(item.summary,/PO number.*BOL p. 1.*00044.*rate con p. 2.*00045.*1 more/);
  assert.match(item.detail,/Pallet count.*20 pallets.*21 pallets/);
  rows=[{...mismatch,id:'check-2'}];
  assert.notEqual(reminderKey(item,today.drivers[0]),reminderKey((await refresh()).issues[0],today.drivers[0]));
  rows=[];
  assert.deepEqual((await refresh()).issues,[]);
  assert.deepEqual(calls,Array(3).fill(['rr_bol_rate_alerts',{}]));
  await assert.rejects(readBolRateAlerts({rpc:async()=>({data:[],error:true})},'owner','owner'),/could not be refreshed/);
});
test('delivery dates and uncertain BOL readings retain their labels and original page references',()=>{
  const review=issues=>companyDecisions(companyToday(ownerData,now,{ownerId:'owner',rows:[{...mismatch,issues}]}),[],now)[0];
  const date={field:'delivery_date',bol:'12/14/26',rate:'12/15/26',bolPage:1,ratePage:2};
  const pallets={field:'pallets_handwritten',bol:'27?',rate:'21.00',bolPage:1,ratePage:2};
  const weight={field:'weight_check',bol:'38,790.60',rate:'33000 lb',bolPage:1,ratePage:1};
  const item=review([date,pallets,weight]);
  assert.match(item.summary,/Delivery date.*BOL p\. 1 requested “12\/14\/26”.*rate con p\. 2 scheduled “12\/15\/26”.*2 more/);
  assert.match(item.detail,/Verify handwritten pallet count.*BOL p\. 1 “27\?”.*rate con p\. 2 “21\.00”/);
  assert.match(item.detail,/Verify weight units.*BOL p\. 1 “38,790\.60”.*rate con p\. 1 “33000 lb”/);
  assert.doesNotMatch(item.detail,/overage|late delivery|38,790\.60 lb/i);
  const manual=review([{...pallets,bol:'?'}]);
  assert.equal(manual.title,'Verify BOL details');
  assert.match(manual.detail,/BOL p\. 1 unclear.*rate con p\. 2 “21\.00”/);
  assert.match(review([{...pallets,bol:'21',rate:'21'}]).detail,/Verify handwritten pallet count/);
});
test('BOL checks respect the current company, freight load and pickup stop, including after a scope change',()=>{
  const alerts=(row,ownerId='owner',changes={})=>companyToday({...ownerData,...changes},now,{ownerId,rows:[row]}).issues.filter(i=>i.kind==='bol-rate');
  assert.deepEqual(alerts(mismatch,'other'),[]);
  for(const changes of [{loadId:'other'},{stopKey:'d1'},{stopKey:'old'},{status:'clear'},{status:'pending'}])
    assert.deepEqual(alerts({...mismatch,...changes}),[]);
  for(const changes of [{cancelled_at:doneAt},{load_number:'TEST-1'},{status:'staging'}])
    assert.deepEqual(alerts(mismatch,'owner',{loads:[{...load,...changes}]}),[]);
  for(const status of ['unavailable','missing_rate','budget','unclear']){
    const [item]=alerts({...mismatch,status,issues:[]});
    assert.equal(item.title,'BOL check incomplete');
    assert.equal(item.tone,'warning');
    assert.ok(item.detail&&item.action);
    assert.doesNotMatch(item.detail,/mismatch|00044/i);
  }
});

test('three originals covering only two drops point at the exact missing stop even with a pending draft',()=>{
  const first=delivered(1);
  first.pods.push({id:'extra-pod'});
  const {issues}=view([pickup,first,delivered(2),{...drop(3),doneAt}],{drafts:[draft]});
  assert.equal(issues.length,1);
  const [issue]=issues;
  assert.equal(issue.kind,'missing-pod');
  assert.equal(issue.tone,'urgent');
  assert.equal(issue.target,'load');
  assert.equal(issue.stopKey,'d3');
  assert.equal(issue.operatorId,'one');
  assert.match(issue.detail,/Delivery 3 .*3 files .*2\/3 deliveries verified/);
});

test('one stop can hold multiple signed files, and a confirmed packet can cover multiple stops',()=>{
  const coveredPacket=[{delivery:1,document_id:'packet'},{delivery:2,document_id:'packet'}];
  const {drivers,issues}=view([pickup,{...drop(1),doneAt,pods:[{id:'packet'}]},{...drop(2),doneAt},drop(3)],
    {drafts:[{...draft,deliveries:{total:3,covered:coveredPacket}}]});
  assert.equal(drivers[0].coverage.files,1);
  assert.equal(drivers[0].coverage.verified,2);
  assert.equal(drivers[0].nextStop.number,3);
  assert.equal(issues.length,0);
  const single=view([pickup,{...drop(1),doneAt,pods:[{id:'a'},{id:'b'},{id:'c'}]}],
    {drafts:[{...draft,deliveries:{total:1,covered:[]}}]});
  assert.deepEqual(single.issues.map(i=>i.kind),['review-pod']);
});

test('a review is never called a missing POD if proof is unassigned, stop count conflicts, or data is incomplete',()=>{
  const route=[pickup,delivered(1),delivered(2),{...drop(3),doneAt}];
  for(const extra of [
    {drafts:[draft],documents:[{id:'unplaced',kind:'pod',load_id:load.id}]},
    {drafts:[{...draft,deliveries:{total:4,covered:[covered(1)]}}]},
    {drafts:[draft],filesUnavailable:true},
    {drafts:[draft],loads:[{...load,final_pod_id:'legacy-pod'}]},
  ]){
    const {issues}=view(route,extra);
    assert.ok(issues.every(i=>i.kind!=='missing-pod'));
    assert.equal(issues[0].target,'invoice');
  }
});

test('upcoming, arrived, in-progress terminal, cancelled and non-factored stops do not create missing-proof alerts',()=>{
  for(const next of [drop(3),{...drop(3),arrivedAt:doneAt},{...drop(3),terminalWorkflow:true,arrivedAt:doneAt}]){
    const {issues}=view([pickup,delivered(1),delivered(2),next],{drafts:[draft]});
    assert.deepEqual(issues,[]);
  }
  for(const change of [{load_type:'TONU'},{status:'cancelled'},{status:'staging'},{billing_channel:'AMAZON_DIRECT'}]){
    assert.deepEqual(view([pickup,{...drop(1),doneAt}],{loads:[{...load,...change}]}).issues,[]);
  }
});

test('terminal workflow, rejected and replacement PODs keep independent status',()=>{
  const bad={...drop(1),doneAt,pods:[{id:'bad',rejected:true}]};
  assert.equal(view([pickup,bad]).issues[0].title,'POD correction needed');
  assert.equal(view([pickup,{...bad,pods:[...bad.pods,{id:'good'}]}]).issues.length,0);
  const {drivers}=view([pickup,{...drop(1),terminalWorkflow:true,arrivedAt:doneAt,pods:[{id:'first'}]}],
    {loads:[{...load,status:'delivered'}]});
  assert.equal(drivers[0].status,'At delivery');
  assert.equal(drivers[0].nextStop.key,'d1');
});

test('approved coverage and invoice readiness come from the scoped draft without inventing billing actions',()=>{
  const ready={...draft,status:'ready',deliveries:{total:1,covered:[covered(1)]}};
  const confirmed={...load,status:'delivered',actual_delivery_date:'2026-12-04'};
  const {issues}=view([pickup,delivered(1)],{loads:[confirmed],drafts:[ready]});
  assert.deepEqual(issues.map(i=>[i.kind,i.target]),[['invoice','invoice']]);
  assert.deepEqual(view([pickup,delivered(1)],{loads:[confirmed],drafts:[{...ready,status:'factoring_recorded'}]}).issues,[]);
  const correction=view([pickup,delivered(1)],{loads:[confirmed],drafts:[{...ready,status:'correction_review'}]});
  assert.equal(correction.issues[0].title,'Review POD correction');
});

test('BOLs checked on completed pickups only, unassigned originals and incomplete reads avoid false alerts',()=>{
  const first={...pickup,bolFiles:[]};
  const route=[first,drop(1)];
  assert.equal(view(route).issues[0].kind,'missing-bol');
  assert.equal(view(route).issues[0].stopKey,'a');
  assert.equal(view(route,{documents:[{kind:'bol',load_id:load.id,id:'existing'}]}).issues.length,0);
  assert.equal(view(route,{filesUnavailable:true}).issues.length,0);
  assert.equal(view([{...first,doneAt:null},drop(1)],{loads:[{...load,status:'assigned'}]}).issues.length,0);
});

test('Missing BOL clears when the trip completes even if dispatch still says assigned or picked up',()=>{
  const first={...pickup,bolFiles:[],terminalRules:{sendDocument:true}};
  for(const status of ['assigned','picked_up']){
    const loads=[{...load,status}];
    const partial=view([first,delivered(1),drop(2)],{loads});
    assert.equal(partial.drivers[0].tripStates[load.id].completed,false);
    assert.deepEqual(partial.issues.map(i=>i.kind),['missing-bol']);
    const complete=view([first,delivered(1),{...drop(2),pods:[{id:'signed'}]}],{loads});
    assert.equal(complete.drivers[0].tripStates[load.id].completed,true);
    assert.deepEqual(complete.issues,[]);
    const legacy=view([first,drop(1)],{loads,documents:[
      {load_id:load.id,id:'original',kind:'pod',is_ready:true,is_current:true},
    ]});
    assert.equal(legacy.drivers[0].tripStates[load.id].completed,true);
    assert.deepEqual(legacy.issues.map(i=>i.title),['Check POD assignment']);
  }
});

test('retiring the pickup BOL reminder preserves open terminals, POD gaps and invoice review',()=>{
  const first={...pickup,bolFiles:[]};
  const terminal={...drop(1),terminalWorkflow:true,pods:[{id:'receipt'}]};
  assert.deepEqual(view([first,terminal]).issues.map(i=>i.kind),['missing-bol']);
  const completed=[first,{...terminal,doneAt}];
  const pending={load_id:load.id,status:'pending_review',notifications:[{document_id:'receipt',review_status:'PENDING'}]};
  assert.deepEqual(view(completed,{drafts:[pending]}).issues.map(i=>i.kind),['review-pod']);
  assert.deepEqual(view(completed,{drafts:[{load_id:load.id,status:'ready'}]}).issues.map(i=>i.kind),['invoice']);
  assert.deepEqual(view([first,{...drop(1),doneAt}]).issues.map(i=>i.kind),['missing-pod']);
  const bad={...drop(1),doneAt,pods:[{id:'rejected',rejected:true}]};
  assert.deepEqual(view([first,bad]).issues.map(i=>i.title),['POD correction needed']);
});

test('appointment reminders respect stop-local display, absolute offsets and the current stop only',()=>{
  const due={...drop(1),at:'2026-12-04T10:45:00-05:00'};
  const near=view([pickup,due,{...drop(2),at:'2026-12-04T15:05:00Z'}]);
  assert.equal(near.issues.length,1);
  assert.equal(near.issues[0].title,'Delivery in 45 min');
  assert.match(near.issues[0].detail,/10:45 AM EST/);
  assert.equal(near.issues[0].stopKey,'d1');
  for(const change of [{at:'2026-12-04T15:30:00'},{at:null,schedule:'10 AM FCFS'},{at:'2026-12-04T16:00:01Z'},
    {arrivedAt:doneAt},{terminalProgress:{checkedInAt:doneAt}}]){
    assert.equal(view([pickup,{...due,...change}]).issues.length,0);
  }
  assert.match(view([pickup,{...due,zone:'unknown'}]).issues[0].detail,/UTC/);
});

test('driver cards use actual progress, correct trip miles and show next assigned load over staging',()=>{
  const stops=[pickup,drop(1)];
  const current={...load,broker_rules:{tripMileage:{loaded:200,empty:20,stops:stops.map(s=>s.address)}}};
  const next={...load,id:'later',status:'assigned',pickup_at:'2026-12-05T14:00:00Z'};
  const {drivers}=view(stops,{loads:[next,current,{...next,id:'stage',status:'staging'},
    {...load,id:'other',operator_id:'different-company'}]});
  assert.equal(drivers.length,2);
  assert.equal(drivers[0].active.id,load.id);
  assert.equal(drivers[0].next.id,'later');
  assert.equal(drivers[0].status,'In transit');
  assert.equal(drivers[0].mileage.miles,220);
  assert.equal(drivers[0].mileage.rate,'$3.00');
  assert.equal(drivers[0].mileage.basis,'all');
  assert.equal(drivers[1].status,'No active load');
  assert.equal(drivers[1].next,null);
});

test('a future trip and an invoiced past trip never fill an idle driver’s active slot',()=>{
  const next={...load,id:'future',status:'assigned',pickup_at:'2026-12-09T14:00:00Z'};
  const prior={...load,status:'assigned'};
  const {drivers,issues}=view([{...pickup,bolFiles:[]},delivered(1)],{
    loads:[next,prior],billing:[billingRow()],drafts:[{load_id:prior.id,status:'pending_review'}],
  });
  const [driver]=drivers;
  assert.equal(driver.status,'No active load');
  assert.equal(driver.active,null);
  assert.equal(driver.nextStop,null);
  assert.equal(driver.next.id,next.id);
  assert.equal(driver.tripStates[next.id].label,'Up next');
  assert.equal(driver.tripStates[prior.id].label,'Completed');
  assert.equal(driver.invoicedLoads[0].id,prior.id);
  assert.deepEqual(issues,[]);
});

function mock({rows=[load],drafts=[],billing=[],fail=[],docs=[],settlements=[],receipts=[]}={}){
  const calls=[];
  const batches=[];
  return {calls,batches,
    from(table){
      assert.ok(['rr_lease_loads','rr_lease_documents','rr_lease_settlements','rr_lease_freight_payments'].includes(table));
      const filters=[];
      const query={
        select(columns){
          assert.doesNotMatch(columns,/storage_path|sha256|base64/);
          if(table==='rr_lease_settlements')assert.equal(columns,'id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents');
          if(table==='rr_lease_freight_payments')assert.equal(columns,'operator_id,week_start,paid_at,payment_amount_cents');
          return this;
        },
        in(key,values){filters.push([key,values]);return this;},
        eq(key,value){return this.in(key,[value]);},order(){return this;},
        limit(count){
          calls.push(table);
          assert.ok(count<=301);
          if(table==='rr_lease_settlements'||table==='rr_lease_freight_payments'){
            assert.equal(count,100);
            assert.deepEqual(filters,[['operator_id',['one','two']]]);
          }
          const source=table==='rr_lease_loads'?rows:table==='rr_lease_settlements'?settlements:
            table==='rr_lease_freight_payments'?receipts:docs;
          if(fail.includes(table))return {error:{message:'private detail'}};
          const data=source.filter(row=>filters.every(([k,v])=>v.includes(row[k]))).slice(0,count);
          return {data};
        },
      };
      return query;
    },
    rpc(name,args){
      calls.push(name);
      if(fail.includes(name))throw Error('private detail');
      if(name==='rr_lease_pod_invoice_drafts')return {data:drafts};
      if(name==='rr_load_empty_from_zips')return {data:[]};
      if(name==='rr_company_billing_status'){
        batches.push(args.p_load_ids);
        return {data:billing};
      }
      assert.equal(name,'rr_lease_driver_route');
      assert.ok(rows.some(l=>l.id===args.p_load_id&&l.operator_id==='one'));
      return {data:[pickup,drop(1)]};
    },
  };
}

test('scoped, bounded reads with no driver or financial writes and no cross-company leaks',async()=>{
  const rows=Array.from({length:90},(_,i)=>({...load,id:'trip-'+i}));
  rows.push({...load,id:'hidden',operator_id:'other'});
  const client=mock({rows,drafts:[{...draft,load_id:'hidden'}]});
  const data=await readCompanyToday(client,operators);
  assert.equal(data.loads.length,60);
  assert.equal(client.calls.filter(n=>n==='rr_lease_driver_route').length,12);
  assert.equal(client.calls.filter(n=>n==='rr_load_empty_from_zips').length,1);
  assert.deepEqual(client.batches,[rows.slice(0,60).map(l=>l.id)]);
  assert.equal(data.drafts.length,0);
  assert.ok(data.warnings.length>0);
  const empty=mock();
  assert.deepEqual((await readCompanyToday(empty,[])).loads,[]);
  assert.deepEqual(empty.calls,[]);
});

test('read failures are isolated, surface safe warnings and keep driver links available',async()=>{
  for(const failure of ['rr_lease_loads','rr_lease_documents','rr_lease_pod_invoice_drafts','rr_lease_driver_route','rr_lease_settlements','rr_lease_freight_payments','rr_company_billing_status','rr_load_empty_from_zips']){
    const data=await readCompanyToday(mock({fail:[failure]}),operators);
    const {warnings,drivers}=companyToday(data,now);
    assert.ok(warnings.length>0);
    assert.doesNotMatch(warnings.join(' '),/private detail/);
    assert.equal(drivers.length,2);
    assert.equal(drivers[0].status,failure==='rr_lease_loads'?'Check loads':'In transit');
  }
});

const billingRow=(status='invoiced',id=load.id)=>({load_id:id,status,
  invoice_number:status==='none'?null:'NEX-L-10',invoiced_at:status==='none'?null:doneAt,
  paid_at:status==='paid'?doneAt:null,revision:1,can_edit:true,source:'manual'});

test('one scoped invoice lookup covers historical trips even without any open route',async()=>{
  const closed={...load,status:'closed'};
  const client=mock({rows:[closed,{...closed,id:'other',operator_id:'foreign'},
    {...closed,id:'direct',billing_channel:'AMAZON_DIRECT'}],billing:[billingRow('paid')]});
  const data=await readCompanyToday(client,operators);
  assert.deepEqual(client.batches,[[closed.id]]);
  assert.equal(client.calls.includes('rr_lease_driver_route'),false);
  const [driver,other]=companyToday(data,now).drivers;
  assert.equal(driver.loads.find(l=>l.id===closed.id).billing.status,'paid');
  assert.equal(driver.invoicedLoads[0].billing.status,'paid');
  assert.equal(driver.invoicedCount,1);
  assert.equal(other.invoicedCount,0);
});

test('Invoiced and Paid supersede stale invoice prompts without changing trip completion',()=>{
  const route=[{...pickup,bolFiles:[]},delivered(1)];
  for(const state of ['invoiced','paid']){
    for(const status of ['ready','pending_review']){
      const billing=billingRow(state);
      const {drivers,issues}=view(route,{billing:[billing],drafts:[{load_id:load.id,status,
        notifications:[{document_id:'old-scan',review_status:'PENDING'}]}]});
      assert.deepEqual(issues,[]);
      const [driver]=drivers;
      assert.equal(driver.loads[0].billing.status,state);
      assert.equal(driver.invoicedLoads[0].invoice_number,billing.invoice_number);
      assert.equal(driver.tripStates[load.id].label,'Completed');
      assert.equal(driver.tripStates[load.id].canRequestInvoice,false);
    }
  }
});

test('a corrected or unsent record never inherits the old draft billing badge',()=>{
  const {drivers}=view([pickup,delivered(1)],{billing:[billingRow('none'),billingRow('paid','unrelated')],
    drafts:[{load_id:load.id,status:'factoring_recorded',invoice_number:'OLD'}]});
  assert.equal(drivers[0].invoicedCount,0);
  assert.equal(drivers[0].loads[0].billing.status,'none');
});

test('billing never clears a real correction or a missing POD',()=>{
  const billing=[billingRow('paid')];
  const incorrect=view([pickup,delivered(1)],{billing,drafts:[{load_id:load.id,status:'correction_review'}]});
  assert.equal(incorrect.issues[0].title,'Review POD correction');
  const missing=view([pickup,delivered(1),{...drop(2),doneAt}],{billing});
  assert.equal(missing.issues[0].kind,'missing-pod');
  assert.equal(missing.issues[0].stopKey,'d2');
});

test('search and driver badges scope active, prior and recorded invoices to the authorized driver',()=>{
  const billed={...load,id:'prior',load_number:'PREV',status:'closed',updated_at:'2026-12-01T10:00:00Z'};
  const correction={...billed,id:'correction',updated_at:'2026-12-03T10:00:00Z'};
  const ready={...billed,id:'ready',updated_at:'2026-12-02T10:00:00Z'};
  const other={...billed,id:'other',operator_id:'two'};
  const planned={...load,id:'planning',status:'staging'};
  const future={...load,id:'future',status:'assigned',pickup_at:'2026-12-08T08:00:00Z'};
  const {drivers}=view([pickup,drop(1)],{loads:[load,billed,ready,correction,other,planned,future],drafts:[
    {load_id:billed.id,status:'factoring_recorded',invoice_number:'EXAMPLE-1'},
    {load_id:ready.id,status:'ready'},
    {load_id:correction.id,status:'correction_review',invoice_number:'EXAMPLE-2'},
    {load_id:other.id,status:'correction_review'},
  ]});
  const [first,second]=drivers;
  assert.equal(first.activeCount,2);
  assert.equal(first.invoicedCount,2);
  assert.deepEqual(first.invoicedLoads.map(l=>[l.id,l.invoice_number]),[['correction','EXAMPLE-2'],['prior','EXAMPLE-1']]);
  assert.equal(first.last.id,'correction');
  assert.equal(first.loads.length,6);
  assert.equal(second.activeCount,0);
  assert.equal(second.invoiced,false);
  assert.equal(second.last.id,'other');
  assert.equal(second.loads.length,1);
});

test('several files at the same verified delivery never imply missing or unreviewed proof at a future stop',()=>{
  const first=delivered(1);
  first.pods.push({id:'duplicate-page'});
  const {issues}=view([pickup,first,delivered(2),drop(3)],{drafts:[draft]});
  assert.equal(issues.length,0);
});

test('only prior Chicago weeks still in draft appear, exactly once, after invoices with no payment inference',async()=>{
  const prior={id:'prior',operator_id:'two',week_start:'2026-11-23',status:'draft'};
  const rows=[prior,prior,{...prior,id:'running',week_start:'2026-11-30'},{...prior,id:'future',week_start:'2026-12-07'},
    {...prior,id:'issued',status:'issued'},{...prior,id:'paid',status:'paid'},{...prior,id:'malformed',week_start:'invalid'},
    {...prior,id:'foreign',operator_id:'another'},{...prior,id:'sunday',week_start:'2026-11-22'}];
  const client=mock({rows:[],settlements:rows});
  for(const [operator_id,expected] of [['one',1],['two',0]]){
    const paid=mock({rows:[],settlements:rows,receipts:[{operator_id,week_start:'2026-11-23'}]});
    assert.equal(companyToday(await readCompanyToday(paid,operators),now).issues.length,expected);
  }
  const data=await readCompanyToday(client,operators);
  assert.deepEqual(client.calls.filter(x=>x==='rr_lease_settlements'),['rr_lease_settlements']);
  assert.ok(data.settlements.every(s=>s.operator_id==='two'&&s.status==='draft'));
  const {issues}=companyToday(data,now);
  assert.deepEqual(issues,[{id:'settlement:prior',kind:'settlement',target:'settlement',tone:'info',
    operatorId:'two',driverName:'B Driver',settlementId:'prior',weekStart:'2026-11-23',title:'Review settlement',
    detail:'Week of Nov 23, 2026 · Draft'}]);
  const all=view([pickup,delivered(1)],{drafts:[{load_id:load.id,status:'ready'}],settlements:rows});
  assert.deepEqual(all.issues.map(i=>i.kind),['invoice','settlement']);
});

test('payment history is scoped to the company and an unreadable receipt list cannot turn a paid week into an unpaid task',async()=>{
  const draft={id:'statement',operator_id:'two',week_start:'2026-11-23',status:'draft'};
  const payment={operator_id:'two',week_start:draft.week_start,paid_at:'2026-12-01T18:00:00Z',payment_amount_cents:143025};
  const older={...payment,id:'earlier',status:'paid',week_start:'2026-11-16'};
  const records={
    rows:[],
    settlements:[draft,older,{...older,id:'outside',operator_id:'foreign'}],
    receipts:[payment,{...payment,operator_id:'foreign'}],
  };
  const client=mock(records);
  const read=await readCompanyToday(client,operators);
  assert.deepEqual(read.payStatements,[draft,older]);
  assert.deepEqual(read.receipts,[payment]);
  assert.deepEqual(companyToday(read,now).issues,[]);
  assert.equal(client.calls.filter(x=>x==='rr_lease_freight_payments').length,1);
  const unknown=await readCompanyToday(mock({...records,fail:['rr_lease_freight_payments']}),operators);
  assert.deepEqual(unknown.payStatements,[draft,older]);
  assert.equal(unknown.receipts,null);
  assert.ok(unknown.warnings.some(text=>/payments/i.test(text)));
  assert.deepEqual(companyToday(unknown,now).issues,[]);
  // The matching payment is just outside the bounded window.
  const receipts=Array.from({length:100},(_,index)=>({...payment,operator_id:'one',
    week_start:new Date(Date.parse('2026-11-30')-index*7*86400000).toISOString().slice(0,10)}));
  const week='2024-12-23';
  const limited=await readCompanyToday(mock({rows:[],settlements:[{...draft,week_start:week}],
    receipts:[...receipts,{...payment,week_start:week}]}),operators);
  assert.equal(limited.receipts.length,100);
  assert.ok(limited.warnings.some(text=>/history is limited/i.test(text)));
  assert.deepEqual(companyToday(limited,now).issues,[]);
  const recent=await readCompanyToday(mock({rows:[],receipts,
    settlements:[draft,{...draft,id:'boundary',week_start:receipts.at(-1).week_start}]}),operators);
  assert.deepEqual(recent.settlements,[draft]);
});

test('the settlement week changes exactly at Chicago midnight on Monday',()=>{
  const data={operators,loads:[],settlements:[{id:'s',operator_id:'one',status:'draft',week_start:'2026-11-30'}]};
  assert.equal(companyToday(data,Date.parse('2026-12-07T05:59:59Z')).issues.length,0);
  assert.equal(companyToday(data,Date.parse('2026-12-07T06:00:00Z')).issues.length,1);
});

test('an invoiced trip with a POD asks for its missing date once, never a new invoice',()=>{
  const original={...load,pod_received_at:doneAt};
  function alerts(row,billing=[billingRow()]){
    return view([pickup,delivered(1)],{loads:[row],billing}).issues;
  }
  for(const status of ['assigned','picked_up']){
    const [issue,...others]=alerts({...original,status});
    assert.equal(issue.kind,'delivery-reconcile');
    assert.equal(issue.title,'Delivery date missing');
    assert.equal(issue.detail,load.broker_name);
    assert.match(issue.action,/final POD and save the date/);
    assert.equal(issue.loadId,load.id);
    assert.equal(issue.operatorId,load.operator_id);
    assert.deepEqual(others,[]);
  }
  for(const rows of [alerts({...original,actual_delivery_date:'2026-12-04'}),alerts({...original,cancelled_at:doneAt}),
    alerts(original,[]),alerts(load)]){
    assert.equal(rows.some(i=>i.kind==='delivery-reconcile'),false);
  }
});

test('office route reads replace a stale mileage override with the same ZIP estimate as the driver',async()=>{
  const route=[{...pickup,address:'Unknown, NJ 07202'}, {...drop(1),address:'CT 06410'},
    {...drop(2),address:'CT 06067'}, {...drop(3),address:'MA 01085'}];
  const rows=[{...load,gross_cents:290000,broker_rules:{tripMileage:{loaded:25,stops:['old','route']}}}];
  const client=mock({rows});
  const rpc=client.rpc;
  client.rpc=(name,args)=>name==='rr_lease_driver_route'?{data:route}:rpc(name,args);
  const snapshot=await readCompanyToday(client,operators);
  const {mileage}=companyToday(snapshot,now).drivers[0];
  assert.equal(mileage.miles,170);
  assert.equal(mileage.rate,'$17.06');
  assert.equal(mileage.basis,'loaded');
  assert.equal(mileage.cityEstimate,true);
});
