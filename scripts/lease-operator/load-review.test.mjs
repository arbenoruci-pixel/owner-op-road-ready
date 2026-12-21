import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewTrip,loadReport,costInput,cents} from '../../app/operator/loadReview.js';
import {companyTripStatus} from '../../app/operator/companyTripStatus.js';
import {driverLoadProgress} from '../../app/operator/driverLoadProgress.js';
const row={id:'load',operatorId:'operator',trip:'delivered',actualDate:'2026-12-18',partial:false,
  coverage:{pickups:1,bols:1,drops:3,pods:3},docs:{ratecon:1,pending:0},rules:[],
  money:{invoiceCents:290000,driverPay:'paid',payment:'paid',missingCosts:false,profitCents:17000,
    marginCents:23200,version:1,basis:'saved'},dispatch:{actions:[],route:'na',holds:0}};
const state=patch=>reviewTrip({...row,...patch});
const finance=change=>state({money:{...row.money,...change}});
test('a completed review needs both payments, proof and costs',()=>{
  assert.equal(state({}).group,'complete');
  for(const payment of ['submitted','received','processing'])assert.equal(finance({payment}).group,'waiting');
  assert.equal(finance({driverPay:'draft'}).group,'waiting');
  assert.equal(finance({missingCosts:true}).group,'costs');
  assert.equal(finance({payment:'manual_paid',driverPay:'na'}).group,'complete');
  assert.equal(finance({costsStale:true}).group,'review');
  assert.equal(state({returnOpen:true}).group,'review');
  assert.equal(state({correction:true}).group,'review');
  assert.equal(state({partial:true}).group,'review');
  assert.equal(state({docs:{pending:1,ratecon:1}}).group,'waiting');
});
test('older records stay accessible, new missing stop evidence is actionable',()=>{
  const coverage={...row.coverage,pods:2};
  assert.equal(state({coverage}).group,'history');
  assert.equal(state({coverage,rules:['pod_unlinked']}).group,'review');
  assert.equal(state({coverage,money:{...row.money,payment:'received'}}).group,'review');
  const paid=state({coverage:{...row.coverage,bols:0},rules:['bol_unlinked','bol_unlinked']});
  assert.equal(paid.group,'history');
  assert.deepEqual(paid.records,['Paid · pickup BOL not linked']);
  assert.deepEqual(paid.actions,[]);
  assert.equal(state({rules:['bol_unlinked'],correction:true}).group,'review');
  assert.equal(state({rules:['bol_unlinked'],money:{...row.money,payment:'received'}}).group,'review');
});
test('billing under return hold never prompts for a second invoice',()=>{
  const r=state({money:{...row.money,payment:'none',invoiceCents:null},returnOpen:true,rules:['invoice_not_submitted']});
  assert.deepEqual(r.actions,['Resolve the return before invoicing']);
  assert.equal(state({queue:'held'}).group,'complete');
});
test('no dispatch approval is inferred from missing recipients or returned mail',()=>{
  for(const action of ['Confirm the booking email thread','Verify Reply All recipients','Review held broker email before sending']){
    assert.equal(state({dispatch:{actions:[action],holds:1}}).group,'review');
  }
  assert.equal(state({dispatch:{actions:[],holds:1}}).group,'review');
  assert.equal(state({poReview:true}).group,'review');
  assert.equal(state({bolReview:true}).group,'review');
});
test('verified gross variance is signed and a missing deposit does not imply zero',()=>{
  assert.ok(finance({differenceCents:125}).actions.includes('Short by $1.25'));
  assert.ok(finance({differenceCents:-1000}).actions.includes('Over by $10.00'));
  assert.equal(finance({differenceCents:null,payment:'received'}).actions.length,0);
});
test('only explicit amounts with at most two decimals; verified fee cannot be charged twice',()=>{
  for(const x of ['',null,'0.001','3e5','-1','1,234','1000000.01','1.2.3'])assert.throws(()=>cents(x));
  assert.equal(cents('0'),0);
  const f=new Map([['fuel','321.43'],['tolls','19.9'],['fee','14.80'],['other','0']]);
  assert.deepEqual(costInput(row,f),{p_load:'load',p_basis:'saved',p_version:1,p_fuel:32143,p_tolls:1990,p_fee:1480,p_other:0});
  assert.equal(costInput(finance({feeCents:1480}),f).p_fee,0);
});
test('an incomplete read or duplicate load never produces a green dashboard',()=>{
  const at='2026-12-19T01:00:00Z';
  assert.throws(()=>loadReport({at,rows:[row,row]}));
  assert.throws(()=>loadReport({at,rows:[{...row,money:null}]}));
  assert.equal(loadReport({at,rows:[row]}).truncated,true);
});
test('POD with reopened pickup leaves work open for both driver and office',()=>{
  const route=[{kind:'pickup',pickupReopened:true},{kind:'delivery',pods:[{id:'1'}]}];
  for(const status of ['assigned','picked_up','delivered']){
    const load={id:'1',status,load_type:'FREIGHT'};
    assert.equal(driverLoadProgress(load,route).finished,false);
    assert.equal(companyTripStatus(load,route).completed,false);
  }
});

test('only the matched delivery arrival is filed after POD handling, never a new hold or return',()=>{
  const patch={mailReview:true,priorArrivalJob:'a',dispatch:{holds:1,route:'review',
    actions:['Review held broker email before sending','Check the broker thread and team']}};
  const r=state(patch);
  assert.equal(r.group,'history');
  assert.deepEqual(r.actions,[]);
  for(const p of [{priorArrivalJob:null},{returnOpen:true},{correction:true},{partial:true},
      {coverage:{...row.coverage,terminalOpen:true}},{coverage:{...row.coverage,pods:2}},
      {dispatch:{...patch.dispatch,holds:2}},{trip:'assigned'},{docs:{ratecon:1,pending:1}}]){
    const x=state({...patch,...p});
    assert.equal(x.group,'review');
    assert.equal(x.priorArrivalJob,null);
  }
  assert.equal(state({...patch,money:{...row.money,differenceCents:50}}).group,'review');
});
test('final detention decision keeps its history beside independent payment work',()=>{
  const dispatch={...row.dispatch,detention:'denied'};
  const r=state({dispatch,money:{...row.money,payment:'received'}});
  assert.deepEqual(r.actions,[]);
  assert.deepEqual(r.records,['Broker denied detention']);
  assert.equal(r.group,'waiting');
  assert.equal(state({dispatch,money:{...row.money,payment:'review'}}).group,'review');
});
