import test from 'node:test';
import assert from 'node:assert/strict';
import {expectedArrivalStop,workflowArrivalQueue} from '../../app/operator/operatorWorkflowArrivals.js';

const scope={userId:'driver',operatorId:'operator'};
const load={id:'load',operator_id:scope.operatorId,load_type:'FREIGHT',status:'picked_up'};
const stop={key:'drop-2',kind:'delivery',terminalWorkflow:true,arrivalEnabled:true,arrivalTimeEnabled:true,arrivedAt:null,
  workflowRouteVersion:'r',workflowDriverVersion:'v',pods:[]};
const arrival={...scope,epoch:'grant',loadId:load.id,stopKey:stop.key,kind:'workflow',action:'arrive',
  requestId:'arrival',occurredAt:'2026-12-17T14:00:00Z',state:'pending',payload:{routeVersion:'r',driverVersion:'v'},dependencies:[]};
function fixture(t,rows=[]){
  const state={ready:true,entries:rows};
  let notify;
  const workflow={scope,snapshot:()=>state,subscribe(fn){notify=fn;return()=>{notify=null;};},
    async arrive(loadId,stopKey,{basis}){
      assert.equal(loadId,load.id);assert.equal(stopKey,basis.key);
      state.entries.push({...arrival,stopKey});notify();
    }};
  const adapter=workflowArrivalQueue(workflow,{storage:()=>({length:0})});
  adapter.start();t.after(()=>adapter.stop());
  return {adapter,state,replace(...entries){state.entries=entries;notify();}};
}

test('a durable arrival unlocks just the matching wizard before route refresh and leaves direct actions untouched',async t=>{
  for(const kind of ['pickup','delivery']){
    const {adapter,replace}=fixture(t);
    const base=Object.freeze({...stop,kind});
    assert.equal(adapter.wizardStop(load,base),base);
    await adapter.capture(load.id,base.key,false,base);
    const local=adapter.wizardStop(load,base);
    assert.equal(local.arrivedAt,arrival.occurredAt);
    assert.equal(local.localOnly,true);assert.equal(local.pendingSync,true);
    assert.deepEqual(local.localRequestIds,[arrival.requestId]);
    assert.equal(local.officeNotice,undefined);assert.equal(local.doneAt,undefined);
    assert.equal(base.arrivedAt,null);
    replace({...arrival,state:'sending'});
    assert.equal(adapter.wizardStop(load,base).arrivedAt,arrival.occurredAt);
    const at='2026-12-17T14:01:00Z';
    replace({...arrival,state:'confirmed',result:{key:base.key,arrivedAt:at}});
    assert.equal(adapter.wizardStop(load,base).arrivedAt,at);
    assert.equal(adapter.wizardStop(load,base).localOnly,undefined);
    const live={...base,arrivedAt:at};
    assert.equal(adapter.wizardStop(load,live),live);
    adapter.stop();
    assert.equal(adapter.wizardStop(load,base),base);
  }
});

test('stale, held, unverified or mismatched arrival evidence cannot unlock paperwork',t=>{
  const {adapter,state,replace}=fixture(t,[arrival]);
  for(const patch of [{operator_id:'other'},{id:'other'},{load_type:'TONU'},{status:'staging'},{status:'delivered'},{cancelled_at:'now'}]){
    assert.equal(adapter.wizardStop({...load,...patch},stop),stop);
  }
  for(const patch of [{key:'other'},{arrivalNeedsReview:true},{arrivalEnabled:false},{arrivalTimeEnabled:false},
    {doneAt:'closed'},{finishPending:true},{workflowRouteVersion:'other'},{workflowDriverVersion:'other'},{pods:[{rejected:true}]}]){
    const base={...stop,...patch};assert.equal(adapter.wizardStop(load,base),base);
  }
  state.ready=false;assert.equal(adapter.wizardStop(load,stop),stop);state.ready=true;
  for(const patch of [{userId:'other'},{operatorId:'other'},{epoch:null},{reviewRequired:true},{state:'blocked'},
    {state:'review'},{dependencies:['missing']},{state:'confirmed',result:{key:'other',arrivedAt:arrival.occurredAt}}]){
    replace({...arrival,...patch});assert.equal(adapter.wizardStop(load,stop),stop);
  }
  const mail={...arrival,kind:'send',stopKey:'previous',requestId:'mail',state:'review',alertDismissed:true};
  const finish={...arrival,action:'complete',stopKey:'previous',requestId:'finish',dependencies:['mail']};
  const current={...arrival,dependencies:['finish']};
  replace(mail,finish,current);assert.equal(adapter.wizardStop(load,stop),stop);
  replace({...mail,state:'sending'},finish,current);
  assert.equal(adapter.wizardStop(load,stop).arrivedAt,arrival.occurredAt);
});

test('an earlier visit with unfinished paperwork yields to a later confirmed delivery, never to an unconfirmed visit',()=>{
  const earlier={...stop,key:'drop-1',arrivedAt:'2026-12-17T10:00:00Z'};
  const intervening={...stop,arrivedAt:arrival.occurredAt,doneAt:'2026-12-17T14:30:00Z'};
  const next={...stop,key:'drop-3'};
  const expected=(first=earlier,second=intervening,options={})=>expectedArrivalStop([first,second,next],load.status,{activeDriver:true,...options});
  assert.equal(expected(),next);
  assert.equal(earlier.doneAt,undefined);assert.equal(next.arrivedAt,null);
  assert.equal(expected(earlier,{...intervening,doneAt:null}),earlier);
  assert.equal(expected(earlier,{...intervening,doneAt:null,finishPending:true,finishHeld:false}),earlier);
  assert.equal(expected(earlier,intervening,{activeDriver:false}),earlier);
  assert.equal(expected(earlier,intervening,{pendingAt:s=>s===earlier?{state:'review'}:null}),earlier);
  for(const change of [{arrivalNeedsReview:true},{finishPending:true,finishHeld:true},{arrivedAt:null},{kind:'pickup'},
    {arrivedAt:'2026-12-17T16:00:00Z'}]){
    const first={...earlier,...change};assert.equal(expected(first),first);
  }
  assert.equal(expectedArrivalStop([{...earlier,finishPending:true,finishHeld:false},next],load.status,{activeDriver:true}),next);
});
