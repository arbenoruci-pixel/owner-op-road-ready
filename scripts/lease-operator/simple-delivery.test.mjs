import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deliveryProgress} from '../../app/operator/operatorWorkflowArrivals.js';
import {overlayOperatorWorkflowRoute} from '../../app/operator/operatorWorkflowQueue.js';

const scope={userId:'driver',operatorId:'operator'};
const stop={key:'receiver',workflowRouteVersion:'r',workflowDriverVersion:'d',arrivedAt:'2026-12-17T10:00:00Z'};
const command={...scope,loadId:'L',stopKey:stop.key,kind:'workflow',action:'check_in',requestId:'check',
  state:'pending',occurredAt:'2026-12-17T10:05:00Z',payload:{routeVersion:'r',driverVersion:'d'},epoch:'current'};
const projected=overlayOperatorWorkflowRoute([stop],[command],'L')[0];
const queue=(...entries)=>({scope,forStop:()=>entries.filter(r=>r.stopKey===stop.key),snapshot:()=>({entries})});
test('delivery can advance on a matching durable check-in without waiting for the network',()=>{
  for(const state of ['pending','sending','confirmed']){
    const view=deliveryProgress(queue({...command,state}),'L',projected);
    assert.equal(view.held,false);assert.equal(view.progress.checkedInAt,command.occurredAt);
  }
  assert.equal(deliveryProgress(null,'L',stop).progress.checkedInAt,undefined);
  const live={...projected,terminalProgress:{checkedInAt:'2026-12-17T10:03:00Z'}};
  assert.equal(deliveryProgress(queue({...command,state:'blocked'}),'L',live).held,false);
});
test('a suspended check-in or broken chain never unlocks unloading',()=>{
  for(const overrides of [{state:'review'},{state:'blocked'},{reviewRequired:true},{userId:'other'},
    {operatorId:'other'},{stopKey:'other'},{payload:{routeVersion:'r',driverVersion:'old'}},{dependencies:['missing']}]){
    assert.equal(deliveryProgress(queue({...command,...overrides}),'L',projected).held,true);
  }
  const prior={...command,requestId:'first',stopKey:'prev',state:'review'};
  const current={...command,dependencies:['first']};
  assert.equal(deliveryProgress(queue(prior,current),'L',projected).held,true);
  assert.equal(deliveryProgress(queue({...prior,state:'confirmed'},current),'L',projected).held,false);
});
test('an immediate check-in never carries to a different assignment or stop',()=>{
  const q=queue(command);
  const receipt={scopeKey:deliveryProgress(q,'L',stop).scopeKey,data:projected};
  assert.equal(deliveryProgress(q,'L',stop,receipt).progress.checkedInAt,command.occurredAt);
  for(const change of [{workflowRouteVersion:'new'},{workflowDriverVersion:'new'},{key:'new'}]){
    assert.equal(deliveryProgress(q,'L',{...stop,...change},receipt).progress.checkedInAt,undefined);
  }
  assert.equal(deliveryProgress(q,'L2',stop,receipt).progress.checkedInAt,undefined);
});
const read=file=>readFileSync(new URL('../../app/operator/'+file,import.meta.url),'utf8');
test('only explicit unloading records handling and finishes with saved files, lumper and broker safeguards',()=>{
  const wizard=read('DeliveryWizard.jsx');
  assert.match(wizard,/confirmUnloaded=localDriver&&!done&&!visitHeld&&!!progress.checkedInAt&&!progress.handledAt/);
  assert.match(wizard,/Unloaded & finish/);
  const send=wizard.slice(wizard.indexOf('async function sendAndFinish'),wizard.indexOf('async function approveAndFinish'));
  const steps=['await verifyRecoveryComplete()', "unload?await record('handled')", 'await lumper.persist()', 'await queueStopMail('];
  let prev=-1;
  for(const s of steps){const i=send.indexOf(s);assert.ok(i>prev,s);prev=i;}
  assert.match(send,/finishBasis:!done&&!needsClearance\?\{\.\.\.stop,terminalProgress:finishProgress\}:null/);
  const capture=wizard.slice(wizard.indexOf('async function save(row)'),wizard.indexOf('async function openPreview'));
  assert.doesNotMatch(capture,/record\(|queueStopMail\(|sendAndFinish\(/);
  assert.doesNotMatch(wizard,/onBusy=\{setCheckingDocument\}/);
});
test('one decision for the fee and only carrier payments need an amount and receipt',()=>{
  const lumper=read('DeliveryLumper.jsx');
  const group=lumper.slice(lumper.indexOf('aria-label="Lumper payment"'),lumper.indexOf('Opening saved answer'));
  assert.equal(group.match(/<button/g).length,3);
  assert.match(group,/>No fee</);assert.match(group,/>Broker paid</);assert.match(group,/>We paid</);
  assert.match(lumper,/form.payer==='carrier'&&<>\s*<label>Receipt amount/);
  assert.doesNotMatch(lumper,/Any lumper fee\?|Who paid\?/);
});
