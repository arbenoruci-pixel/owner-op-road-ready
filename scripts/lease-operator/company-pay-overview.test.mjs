import test from 'node:test';
import assert from 'node:assert/strict';
import {companyPayOverview,deliveredGrossCents,readPayTotals} from '../../app/operator/companyPayOverview.js';

const now=Date.parse('2026-12-14T06:00:00Z'); // Monday midnight, Chicago
const week='2026-12-07',current='2026-12-14';
const receipt={operator_id:'a',week_start:week,paid_at:'2026-12-13T18:00:00Z',payment_amount_cents:597463};
const statement={...receipt,id:'one',status:'paid',payment_reference:'REFERENCE'};
const ledger={operator_id:'a',settlement_id:'one',week_start:week,status:'paid',load_count:3,
  invoice_gross_cents:730000,fee_eligible_gross_cents:720000,lumper_reimbursement_cents:10000,
  credit_cents:10000,estimated_net_cents:597463,verified_net_cents:597463,net_cents:597463,negative_balance_cents:0};
const project=(receipts=[],payStatements=[],totals=[])=>companyPayOverview(['a','b'],{receipts,payStatements},totals,now);

test('a paid freight week wins over a working draft and stays scoped to the driver',()=>{
  const prior={...receipt,week_start:'2026-11-30',paid_at:'2026-12-13T17:00:00Z',payment_amount_cents:670328};
  const draft={id:'one',operator_id:'a',week_start:week,status:'draft'};
  const view=project([prior,receipt,{...receipt,operator_id:'foreign'}],[draft,{...draft,operator_id:'b'}]);
  assert.equal(view.byDriver.size,2);
  const own=view.byDriver.get('a');
  assert.equal(own.current.weekStart,current);
  assert.equal(own.previous.status,'paid');
  assert.deepEqual(own.history.map(r=>r.amountCents),[597463,670328]);
  assert.equal(own.latest.weekStart,week);
  assert.equal(view.byDriver.get('b').previous.status,'draft');
  assert.equal(view.byDriver.get('b').latest,null);
});

test('an issued ledger and receipt match once or require verification',()=>{
  for(const receipts of [[],[receipt]]){
    const view=project(receipts,[statement],[ledger]);
    assert.equal(view.byDriver.get('a').history.length,1);
    assert.equal(view.byDriver.get('a').latest.amountCents,597463);
    assert.doesNotMatch(JSON.stringify(view.byDriver.get('a')),/REFERENCE/);
  }
  for(const totals of [[],[{...ledger,operator_id:'b'}],[{...ledger,settlement_id:'foreign'}],
     [{...ledger,net_cents:33}],[{...ledger,net_cents:null}]]){
    const state=project([],[statement],totals);
    assert.equal(state.byDriver.get('a').previous.status,'check');
    assert.equal(state.byDriver.get('a').latest,null);
  }
  assert.equal(project([{...receipt,payment_amount_cents:11}],[statement],[ledger]).check,true);
  assert.equal(project([],[{...statement,payment_reference:''}],[ledger]).check,true);
});

test('incomplete, invalid or conflicting payment evidence never implies an unpaid balance',()=>{
  const draft={...statement,status:'draft'};
  assert.equal(project(null,[draft]).byDriver.get('a').previous.status,'unknown');
  assert.equal(project(null,[draft]).incomplete,true);
  assert.equal(project([receipt],null,null).byDriver.get('a').previous.status,'paid');
  for(const receipts of [[receipt,receipt],[{...receipt,paid_at:'2027-01-01'}],[{...receipt,payment_amount_cents:0}]]){
    assert.equal(project(receipts,[draft]).byDriver.get('a').previous.status,'check');
  }
  const many=Array.from({length:100},(_,i)=>({...receipt,operator_id:'foreign'+i}));
  assert.equal(project(many,[draft]).limited,true);
  assert.equal(project(many,[draft]).byDriver.get('a').previous.status,'unknown');
  const older=many.map(r=>({...r,week_start:'2026-11-30'}));
  assert.equal(project(older,[draft]).byDriver.get('a').previous.status,'draft');
});

test('statement gross excludes reimbursement and payment amounts remain separate',()=>{
  const issued={...statement,week_start:current,status:'issued',paid_at:null,payment_reference:null,payment_amount_cents:null};
  const view=project([],[issued],[{...ledger,week_start:current,status:'issued'}]).byDriver.get('a');
  assert.equal(view.grossCents,720000);
  assert.equal(view.current.amountCents,597463);
  assert.equal(view.current.status,'issued');
  assert.equal(view.latest,null);
});

test('gross on delivered loads follows Chicago Monday and fails closed for partial sources',()=>{
  const trip={id:'l',operator_id:'a',load_type:'FREIGHT',gross_cents:170000,actual_delivery_date:current};
  const previous={...trip,id:'p',gross_cents:113000,actual_delivery_date:'2026-12-13'};
  const driver={operatorId:'a',tripStates:{l:{completed:true},p:{completed:true},f:{completed:false}},
    loads:[trip,previous,{...trip,id:'f'},{...trip,load_number:'TEST-10'},{...trip,operator_id:'b'}]};
  assert.equal(deliveredGrossCents(driver,{},now),170000);
  assert.equal(deliveredGrossCents({...driver,loads:[previous]},{},now-1),113000);
  for(const key of ['activeLimited','activeUnavailable','recentLimited','recentUnavailable']){
    assert.equal(deliveredGrossCents(driver,{[key]:true},now),null);
  }
  for(const patch of [{gross_cents:null},{actual_delivery_date:null},{actual_delivery_date:'2026-02-29'}]){
    assert.equal(deliveredGrossCents({...driver,loads:[{...trip,...patch}]},{},now),null);
  }
});

test('at most one bounded read, no extra lookups for prior drafts alone',async()=>{
  let calls=0;
  const client={from(table){
    calls++;
    assert.equal(table,'rr_lease_settlement_totals');
    return {select(fields){assert.doesNotMatch(fields,/reference|pdf|sha256|base64/);return this;},
      in(field,ids){assert.equal(field,'operator_id');assert.deepEqual(ids,['a','b']);return this;},
      order(){return this;},limit(limit){assert.equal(limit,100);return {data:[ledger]};}};
  }};
  assert.deepEqual(await readPayTotals(client,['a','b'],[{...statement,status:'draft'}],current),[]);
  assert.equal(calls,0);
  assert.deepEqual(await readPayTotals(client,['a','b'],[statement,{...statement,operator_id:'b'}],current),[ledger]);
  assert.equal(calls,1);
});
