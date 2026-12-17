import test from 'node:test';
import assert from 'node:assert/strict';
import {driverStopFocus,stopStillOpen,syncingFinish} from '../../app/operator/stopGuide.js';
import {driverLoadProgress} from '../../app/operator/driverLoadProgress.js';
import {overlayOperatorWorkflowRoute} from '../../app/operator/operatorWorkflowQueue.js';

const load={id:'load-a',load_type:'FREIGHT',status:'assigned'};
const arrival='2026-12-17T12:00:00Z';
const basis={terminalWorkflow:true,workflowRouteVersion:'a',workflowDriverVersion:'b'};
const pickup={...basis,kind:'pickup',key:'p1',arrivedAt:arrival};
const delivery={...basis,kind:'delivery',key:'d1',arrivedAt:arrival,pods:[{id:'pod'}]};
const next={...basis,kind:'delivery',key:'d2'};
const finish=(stop,state='pending')=>({
  loadId:load.id,stopKey:stop.key,kind:'workflow',action:'complete',state,
  requestId:'finish-'+stop.key,payload:{routeVersion:'a',driverVersion:'b'},dependencies:[],
});
const project=(route,...commands)=>overlayOperatorWorkflowRoute(route,commands,load.id);
const focus=(route,options)=>driverStopFocus(route,load.status,stop=>stop.arrivedAt,options);

test('queued and sending Finish move the driver to the next stop without confirming anything',()=>{
  for(const stop of [pickup,delivery])for(const state of ['pending','sending']){
    const route=project([stop,next],finish(stop,state));
    const before=structuredClone(route);
    const {expected,atStop,syncing}=focus(route);
    assert.equal(expected,route[1]);
    assert.equal(atStop,null);
    assert.deepEqual(syncing,[route[0]]);
    assert.equal(stopStillOpen(route[0],route,load.status),true);
    assert.equal(driverLoadProgress(load,route).finished,false);
    assert.equal(route[0].doneAt,undefined);
    assert.equal(route[1].arrivedAt,undefined);
    assert.deepEqual(route,before);
    assert.equal(focus(route,{queued:true}).atStop,route[0]);
    assert.equal(focus(route,{driverPreview:true}).atStop,route[0]);
  }
});

test('a local Finish stays reachable when the stop or an upstream file needs attention',()=>{
  const command=finish(delivery);
  for(const state of ['review','blocked']){
    for(const entries of [
      [{...command,state}],
      [{...command,dependencies:['mail']},{requestId:'mail',state:'pending',dependencies:['file'],loadId:load.id,kind:'send'},
        {requestId:'file',loadId:load.id,kind:'document',state}],
    ]){
      const route=project([delivery,next],...entries);
      assert.equal(syncingFinish(route[0]),false);
      assert.equal(focus(route).atStop,route[0]);
    }
  }
  const missing=project([delivery,next],{...command,dependencies:['missing']});
  assert.equal(focus(missing).atStop,missing[0]);
  const legacy=project([{...delivery,terminalWorkflow:false},next],{...command,state:'blocked'});
  assert.equal(focus(legacy).atStop,legacy[0]);
});

test('an upload alone, stale projection, changed assignment, correction or reopened pickup cannot advance',()=>{
  const [saved]=project([delivery],finish(delivery));
  for(const stop of [
    delivery,{...delivery,finishPending:true},project([saved])[0],{...saved,arrivalNeedsReview:true},
    {...saved,pods:[{id:'pod',rejected:true}]},
    {...saved,...pickup,pickupReopened:true},
    project([delivery],{...finish(delivery),payload:{routeVersion:'a',driverVersion:'old'}})[0],
    project([delivery],{...finish(delivery),payload:{routeVersion:'old',driverVersion:'b'}})[0],
  ]){
    assert.equal(focus([stop,next]).atStop,stop);
    assert.equal(syncingFinish(stop),false);
  }
});

test('several saved stops advance in sequence and leave the final Finish visible until its receipt',()=>{
  const route=project([pickup,delivery,next],finish(pickup),finish(delivery));
  assert.equal(focus(route).expected,next);
  const final=route.slice(0,2);
  assert.equal(focus(final).expected,final[1]);
  assert.equal(driverLoadProgress(load,final).finished,false);
  const arrived={...next,arrivedAt:'2026-12-17T15:00:00Z'};
  assert.equal(focus([...final,arrived]).atStop,arrived);
});

test('a saved later delivery keeps earlier paperwork open without overlooking a held Finish',()=>{
  const earlier={...delivery,key:'d0',arrivedAt:'2026-12-17T09:00:00Z'};
  const route=project([earlier,delivery,next],finish(delivery));
  assert.equal(focus(route).nextDelivery,next);
  assert.equal(stopStillOpen(earlier,route,load.status),true);
  const held=project([earlier,delivery,next],finish(earlier,'blocked'),finish(delivery));
  assert.equal(focus(held).atStop,held[0]);
});
