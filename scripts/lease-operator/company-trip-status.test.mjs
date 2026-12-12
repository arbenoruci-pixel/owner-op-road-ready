import {test} from 'node:test';
import assert from 'node:assert/strict';
import {companyToday} from '../../app/operator/companyToday.js';
import {companyTripStatus,companyTripStops} from '../../app/operator/companyTripStatus.js';

const now=Date.parse('2026-12-06T12:00:00Z');
const when='2026-12-04T13:00:00Z';
const base={id:'done',operator_id:'driver',status:'assigned',load_type:'FREIGHT',
  billing_channel:'FIRSTLINE_FACTORED',pickup_at:when,updated_at:when};
const pickup={kind:'pickup',number:1,key:'p'};
const drop=number=>({kind:'delivery',number,key:'d'+number,pods:[]});
const route=[pickup,drop(1)];
const covered=(...ordinals)=>ordinals.map(delivery=>({delivery,document_id:'pod'}));
const draft={load_id:base.id,status:'pending_review',deliveries:{total:1,covered:covered(1)}};
const doc={id:'pod',load_id:base.id,kind:'pod',is_current:true,is_ready:true};

test('one current trip, the next assigned trip, and a stale assignment with confirmed POD',()=>{
  const active={...base,id:'current',status:'picked_up',pickup_at:'2026-12-05T20:00:00Z'};
  const after={...base,id:'next',pickup_at:'2026-12-07T11:00:00Z'};
  const queued={...after,id:'queue',pickup_at:'2026-12-08T11:00:00Z'};
  const planned={...after,id:'plan',status:'staging'};
  const data={operators:[{id:'driver'}],loads:[queued,after,planned,active,base],drafts:[draft],documents:[doc],
    routes:{done:route,current:[{...pickup,doneAt:when},drop(1)],next:route,queue:route,plan:route}};
  const saved=structuredClone(data);
  const [driver]=companyToday(data,now).drivers;
  assert.deepEqual(data,saved);
  assert.equal(driver.active.id,active.id);
  assert.equal(driver.next.id,after.id);
  assert.equal(driver.last.id,base.id);
  const states=driver.tripStates;
  assert.equal(states.done.label,'Completed');
  assert.equal(states.done.completed,true);
  assert.equal(states.current.label,'Active');
  assert.equal(states.current.stage,'In transit');
  assert.equal(states.next.label,'Up next');
  assert.equal(states.queue.key,'assigned');
  assert.equal(states.plan.key,'planned');
  assert.equal(Object.values(states).filter(s=>s.key==='active').length,1);
  assert.equal(driver.invoiced,false);
  assert.deepEqual(companyTripStatus(base,route,{driver,docs:[doc],draft}),states.done);
});

test('a three-drop assignment with four filed receipts can request office review before billing approval',()=>{
  const active={...base,id:'working',status:'picked_up',pickup_at:'2026-12-05T20:00:00Z'};
  const next={...base,id:'next',pickup_at:'2026-12-08T13:00:00Z'};
  const finished={...base,pod_received_at:when,final_pod_id:null};
  const documents=['a','b','c','d'].map(id=>({...doc,id,verified_for_billing:false}));
  const filed=(...ids)=>ids.map(id=>({id,rejected:false,attachedAt:when}));
  const done=[{...pickup,doneAt:when},{...drop(1),doneAt:when,pods:filed('a')},
    {...drop(2),doneAt:when,pods:filed('b')},{...drop(3),pods:filed('c','d')}];
  const data={operators:[{id:'driver'}],loads:[finished,next,active],documents,drafts:[],
    routes:{done,working:[{...pickup,doneAt:when},drop(1)],next:route}};
  const [driver]=companyToday(data,now).drivers;
  assert.equal(driver.tripStates.done.key,'completed');
  assert.equal(driver.tripStates.done.canRequestInvoice,true);
  assert.equal(driver.tripStates.working.key,'active');
  assert.equal(driver.tripStates.next.key,'up-next');
  assert.equal(driver.invoicedCount,0);
  const partial=[...done.slice(0,-1),drop(3)];
  assert.equal(companyTripStatus(finished,partial,{docs:documents}).completed,false);
});

test('pending review counts only for the exact linked stop, with original evidence preserved',()=>{
  const notifications=[{document_id:doc.id,status:'accepted',review_status:'PENDING',verified_for_billing:false}];
  const options={draft:{...draft,notifications},docs:[doc]};
  const load={...base,final_pod_id:doc.id,pod_received_at:when};
  const linked=[pickup,{...drop(1),pods:[{id:doc.id},{id:'old',rejected:true}]}];
  const before=structuredClone(linked);
  const projected=companyTripStops(load,linked,options);
  assert.deepEqual(projected[1].pods,[{id:doc.id}]);
  assert.deepEqual(linked,before);
  assert.equal(companyTripStatus(load,linked,options).canRequestInvoice,true);
  assert.equal(companyTripStatus(load,route,options).completed,false);
  assert.deepEqual(companyTripStops(load,route,options)[1].pods,[]);
  assert.deepEqual(companyTripStops(base,route,{draft})[1].pods,[{id:doc.id}]);
  assert.deepEqual(companyTripStops(base,route,{docs:[doc]})[1].pods,[{id:doc.id}]);
  assert.equal(companyTripStatus(load,linked,{draft:{notifications:[{...notifications[0],addendum:true}]}}).completed,false);
});

test('rejected, stale and unrelated proof cannot finish a stale assignment',()=>{
  const load={...base,final_pod_id:doc.id,pod_received_at:when};
  const linked=[pickup,{...drop(1),pods:[{id:doc.id}]}];
  for(const review_status of ['REJECTED','CORRECTION_REVIEW']){
    const state=companyTripStatus(load,linked,{docs:[doc],draft:{
      ...draft,notifications:[{document_id:doc.id,review_status}],
    }});
    assert.equal(state.completed,false);
    assert.equal(state.canRequestInvoice,false);
  }
  for(const change of [{is_ready:false},{is_current:false}]){
    assert.equal(companyTripStatus(load,linked,{docs:[{...doc,...change}]}).completed,false);
  }
  const rejected=[pickup,{...drop(1),pods:[{id:doc.id,rejected:true}]}];
  assert.equal(companyTripStatus(load,rejected,{docs:[doc]}).completed,false);
  assert.equal(companyTripStatus(base,route,{draft:{...draft,load_id:'different'},
    docs:[{...doc,load_id:'different',verified_for_billing:true}]}).completed,false);
  assert.equal(companyTripStatus(base,route,{docs:[{...doc,kind:'bol'}]}).completed,false);
  assert.equal(companyTripStatus({...base,pod_received_at:when},route).completed,false);
});

test('single-stop confirmation, replacement proof and delivery completion are distinct from invoicing',()=>{
  assert.equal(companyTripStatus({...base,final_pod_id:doc.id},route).completed,true);
  assert.equal(companyTripStatus(base,route,{docs:[doc]}).completed,true);
  assert.equal(companyTripStatus(base,route,{docs:[{...doc,verified_for_billing:true}]}).completed,true);
  const replaced=[pickup,{...drop(1),pods:[{id:'rejected',rejected:true},{id:'replacement'}]}];
  assert.equal(companyTripStatus(base,replaced).completed,true);
  const finished=[pickup,{...drop(1),doneAt:when,pods:[{id:'rejected',rejected:true}]}];
  const state=companyTripStatus(base,finished);
  assert.equal(state.completed,true);
  assert.equal(state.canRequestInvoice,false);
  for(const status of ['delivered','closed']){
    assert.equal(companyTripStatus({...base,status},[]).completed,true);
  }
  for(const changes of [{status:'cancelled'},{cancelled_at:when},{status:'staging'},{load_type:'TONU'}]){
    assert.equal(companyTripStatus({...base,...changes},finished,{draft}).completed,false);
  }
});

test('multiple files do not stand in for multiple stops, and the route must contain a delivery',()=>{
  const load={...base,final_pod_id:doc.id,pod_received_at:when};
  const docs=[doc,{...doc,id:'page2'},{...doc,id:'page3'}];
  const multi=[pickup,{...drop(1),pods:docs},drop(2)];
  for(const stops of [[],[pickup],multi,[...route,{...pickup,number:2,key:'tail'}]]){
    assert.equal(companyTripStatus(load,stops,{docs}).completed,false);
  }
  assert.equal(companyTripStatus(load,route,{draft:{...draft,deliveries:{total:2,covered:covered(1)}}}).completed,false);
  const packet={...draft,deliveries:{total:2,covered:covered(1,2)}};
  assert.equal(companyTripStatus(load,multi,{draft:packet}).completed,true);
  assert.equal(companyTripStatus(base,[pickup,{...drop(1),doneAt:when},{...drop(2),doneAt:when}]).completed,true);
  const open=[pickup,{...drop(1),terminalWorkflow:true,arrivedAt:when,pods:[doc]}];
  for(const status of ['delivered','assigned','picked_up']){
    assert.equal(companyTripStatus({...load,status},open,{docs,draft}).completed,false);
  }
});

test('billing stays separate from driving and a recorded invoice cannot be requested again',()=>{
  assert.equal(companyTripStatus(base,route,{draft,docs:[doc]}).canRequestInvoice,true);
  for(const options of [{draft:{...draft,status:'factoring_recorded'}},
    {draft:{...draft,status:'correction_review',invoice_number:'A-100'}},
    {draft,driver:{invoicedLoads:[{id:base.id}]}},{draft,docs:[{...doc,id:'invoice',kind:'invoice'}]}]){
    const result=companyTripStatus(base,route,options);
    assert.equal(result.completed,true);
    assert.equal(result.canRequestInvoice,false);
  }
  const direct=companyTripStatus({...base,billing_channel:'AMAZON_DIRECT'},route,{draft});
  assert.equal(direct.completed,true);
  assert.equal(direct.canRequestInvoice,false);
  assert.equal(companyTripStatus(base,route,{draft:{status:'factoring_recorded'}}).completed,false);
});

test('multiple picked-up loads have one current trip and future-only assignments have none',()=>{
  const duplicate={...base,status:'picked_up',id:'duplicate'};
  const actual={...base,status:'picked_up',id:'working'};
  const future={...base,pickup_at:'2026-12-08T14:00:00Z'};
  const data={operators:[{id:'driver'}],loads:[duplicate,actual,future],routes:{
    duplicate:route,working:[{...pickup,doneAt:when},{...drop(1),arrivedAt:when}]}};
  const [driver]=companyToday(data,now).drivers;
  assert.equal(driver.active.id,actual.id);
  assert.equal(driver.tripStates.working.stage,'At delivery');
  assert.equal(driver.tripStates.duplicate.key,'review');
  assert.equal(driver.next.id,future.id);
  const [later]=companyToday({...data,loads:[future]},now).drivers;
  assert.equal(later.active,null);
  assert.equal(later.tripStates.done.key,'up-next');
});

test('completed pickup on an assigned load shows In transit until arrival, including after refresh',()=>{
  const loaded={...pickup,terminalWorkflow:true,arrivedAt:when,terminalProgress:{checkedInAt:when,handledAt:when},
    bolFiles:[{id:'bol',original:true}]};
  const done={...loaded,doneAt:when};
  const delivery={...drop(1),terminalWorkflow:true};
  function check(stops,stage){
    const data={operators:[{id:'driver'}],loads:[base],routes:{done:stops}};
    const [driver]=companyToday(structuredClone(data),now).drivers;
    assert.equal(driver.active.id,base.id);
    assert.equal(driver.status,stage);
    assert.equal(driver.tripStates.done.label,'Active');
    assert.equal(driver.tripStates.done.stage,stage);
    assert.equal(driver.tripStates.done.canRequestInvoice,false);
    assert.equal(companyTripStatus(base,stops).stage,stage);
    assert.equal(base.status,'assigned');
  }
  check([loaded,delivery],'At pickup');
  check([done,delivery],'In transit');
  check([done,{...loaded,key:'p2',number:2},delivery],'At pickup');
  check([done,{...done,key:'p2',number:2},delivery],'In transit');
  check([done,{...delivery,arrivedAt:when}],'At delivery');
  check([done,{...delivery,terminalProgress:{checkedInAt:when}}],'At delivery');
  check([done,{...delivery,doneAt:when},drop(2)],'In transit');
  assert.equal(companyTripStatus(base,[done,{...delivery,doneAt:when}]).completed,true);
  for(const stops of [[],[done],[{...done,pickupReopened:true},delivery],[pickup,drop(1)]]){
    assert.notEqual(companyTripStatus(base,stops).stage,'In transit');
  }
});

test('a confirmed final signed delivery stays completed when a terminal email step is open',()=>{
  const signed={...base,status:'delivered',final_pod_id:doc.id,actual_delivery_date:'2026-12-10'};
  const incompleteTerminal=[
    {...pickup,terminalWorkflow:true,doneAt:null},
    {...drop(1),terminalWorkflow:true,doneAt:null,pods:[{id:doc.id}]},
  ];
  const confirmed=companyTripStatus(signed,incompleteTerminal,{docs:[doc]});
  assert.equal(confirmed.label,'Completed');
  assert.equal(confirmed.completed,true);
  assert.equal(companyTripStatus({...signed,final_pod_id:null},incompleteTerminal,{docs:[doc]}).completed,false);
  assert.equal(companyTripStatus({...signed,actual_delivery_date:null},incompleteTerminal,{docs:[doc]}).completed,false);
  assert.equal(companyTripStatus({...signed,status:'assigned'},incompleteTerminal,{docs:[doc]}).completed,false);
});
