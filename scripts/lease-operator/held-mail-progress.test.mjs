import test from 'node:test';
import assert from 'node:assert/strict';
import {heldMailProgress} from '../../app/operator/stopFinish.js';

function fixture(kind='delivery'){
  const scope={userId:'user',operatorId:'operator'};
  const keys={...scope,loadId:'load',stopKey:'stop',epoch:'session'};
  const payload={routeVersion:'route',driverVersion:'initial'};
  const handledAt='2026-12-19T14:00:00Z';
  const stop={key:'stop',kind,workflowRouteVersion:'route',workflowDriverVersion:'initial',
    pendingSync:true,localOnly:true,terminalProgress:{handledAt}};
  const handled={...keys,requestId:'handled',kind:'workflow',action:'handled',state:'confirmed',payload,
    result:{key:stop.key,terminalProgress:{handledAt}}};
  const upload={...keys,requestId:'file',kind:'document',state:'confirmed',
    result:{id:'server',load_id:'load',is_ready:true,operator_visible:true,sha256:'abc'}};
  const mail={...keys,requestId:'mail',kind:'send',state:'review',dependencies:['file'],
    payload:{purpose:kind,files:[{id:'file',load_id:'load',documentRequestId:'file',sha256:'abc'}]}};
  const finish={...keys,requestId:'finish',kind:'workflow',action:'complete',state:'pending',dependencies:['mail'],payload};
  const entries=[handled,upload,mail,finish];
  return {mail,finish,handled,upload,stop,entries,handledAt,read:()=>heldMailProgress(entries,scope,finish,stop)};
}

for(const kind of ['pickup','delivery']){
  test(kind+' mail in review reports the independently saved driver work, leaving Finish on hold',()=>{
    const f=fixture(kind);
    const original=structuredClone(f.entries);
    assert.deepEqual(f.read(),{handledAt:f.handledAt,received:1,total:1,review:true});
    assert.deepEqual(f.entries,original);
    assert.equal(f.finish.state,'pending');
    assert.equal(f.mail.state,'review');
    assert.equal(f.stop.doneAt,undefined);
    assert.equal(f.stop.terminalProgress.brokerOkAt,undefined);
  });
}

test('projected progress, stale assignments and foreign receipts cannot prove work',()=>{
  for(const patch of [{state:'pending'},{epoch:'prior'},{userId:'different'},{operatorId:'other'},{loadId:'other'},
    {stopKey:'other'},{state:'blocked'},{result:{key:'wrong'}},{result:{key:'stop',terminalProgress:{handledAt:'bad'}}}]){
    const f=fixture();
    Object.assign(f.handled,patch);Object.assign(f.upload,patch);
    assert.deepEqual(f.read(),{handledAt:null,received:0,total:1,review:true},JSON.stringify(patch));
  }
  const f=fixture();
  f.handled.payload={...f.handled.payload,routeVersion:'previous'};
  assert.equal(f.read().handledAt,null);
  f.stop.workflowRouteVersion='changed';
  assert.equal(f.read(),null);
});

test('only independently verified documents count, including remote originals and local aliases',()=>{
  const f=fixture();
  f.mail.payload.files.push({id:'remote',load_id:'load'},{id:'third',load_id:'load'},{id:'file',load_id:'load',documentRequestId:'file'});
  f.stop.pods=[{id:'remote',original:true,rejected:false},{id:'third',original:true,pendingSync:true}];
  assert.deepEqual(f.read(),{handledAt:f.handledAt,received:2,total:4,review:true});
  f.stop.pods.push({id:'file',serverId:'server',original:true,rejected:true});
  assert.equal(f.read().received,1);
  f.stop.pods=[];
  f.upload.result.sha256='mismatch';
  f.mail.payload.files.pop();
  assert.equal(f.read().received,0);
});

test('unrelated or resolved alerts retain their existing behavior',()=>{
  for(const patch of [{stopKey:'other'},{epoch:'expired'},{state:'confirmed'},{state:'blocked'},
    {kind:'document'},{recoveryConflict:true}]){
    const f=fixture();
    Object.assign(f.mail,patch);
    assert.equal(f.read(),null);
  }
  const f=fixture();
  f.stop.doneAt=f.handledAt;
  assert.equal(f.read(),null);
});

test('a lost email response reports independent receipts without claiming an office review',()=>{
  const f=fixture();
  f.mail.state='pending';
  assert.equal(f.read(),null);
  f.mail.attempts=1;
  const before=structuredClone(f.entries);
  assert.deepEqual(f.read(),{handledAt:f.handledAt,received:1,total:1,review:false});
  assert.deepEqual(f.entries,before);
  f.upload.state='review';
  assert.equal(f.read(),null);
});
