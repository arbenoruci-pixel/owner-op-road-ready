import test from 'node:test';
import assert from 'node:assert/strict';
import {documentStatus} from '../../app/operator/documentStatus.js';

const updatedAt='2026-12-13T03:00:00Z', checkedAt='2026-12-13T03:05:00Z';
const pickup={number:1,kind:'pickup',linked:7,filedAt:updatedAt,doneAt:updatedAt};
const first={number:2,kind:'delivery',sameSite:2,linked:1,filedAt:updatedAt,doneAt:updatedAt};
const second={number:3,kind:'delivery',sameSite:2,linked:0,doneAt:updatedAt};
const last={number:4,kind:'delivery',sameSite:4,linked:0};
const email={kind:'pod',source:'app',status:'accepted',stop:2,recipient:'main@example.com',updatedAt};
const base={loadId:'shipment',checkedAt,stops:[pickup,first],history:[]};
const read=(payload={})=>documentStatus({...base,...payload},base.loadId);

test('coverage counts current stops, not BOL pages, shared addresses or future stops',()=>{
  const result=read({stops:[pickup,first,second,last]});
  assert.equal(result.coverage,'BOL 1/1 · POD 1/3');
  assert.ok(result.review);
  assert.match(result.stops[2].action,/same address as stop 2/i);
  assert.equal(result.stops[3].action,'');
  assert.equal(result.stops[2].linked,0);
  const other=read({stops:[pickup,first,{...second,sameSite:null}]});
  assert.doesNotMatch(other.stops[2].action,/same address/i);
});

test('saved recipient lists are historical and provider acceptance never confirms broker receipt',()=>{
  const result=read({history:[email,{...email,kind:'bol',stop:1,teamTo:['Main@example.com','team@example.com'],teamCc:['team@example.com','cc@example.com']}]});
  assert.deepEqual(result.history[0].to,['main@example.com']);
  assert.deepEqual(result.history[1].to,['main@example.com','team@example.com']);
  assert.deepEqual(result.history[1].cc,['cc@example.com']);
  assert.match(result.history[0].state,/broker receipt unconfirmed/i);
  assert.equal(result.review,false);
});

test('manual, reported returned, documented receipt and uncertain submission are separate states',()=>{
  const {history}=read({history:[
    {...email,source:'manual',status:'manual'},
    {...email,source:'outlook'},
    {...email,status:'review',returnedAt:updatedAt},
    {...email,returnedAt:updatedAt,receiptAt:checkedAt},
    {...email,source:'followup',status:'unknown'}
  ]});
  assert.match(history[0].state,/manually/);
  assert.match(history[1].state,/manually/);
  assert.match(history[2].state,/returned/);
  assert.ok(history[2].action);
  assert.match(history[3].state,/recorded by office/);
  assert.equal(history[3].action,'');
  assert.match(history[4].action,/do not resend/i);
});

test('held followups hide recipients and pending acknowledgment triggers a review after five minutes',()=>{
  const followup={...email,source:'followup'};
  const {history,review}=read({history:[
    {...followup,status:'held',teamTo:['old@example.com'],reason:'unverified_team'},
    {...followup,status:'claimed'},
    {...followup,status:'claimed',updatedAt:'2026-12-13T03:01:00Z'},
    {...followup,status:'accepted',teamCc:['cc@example.com']},
    {...followup,status:'held',reason:'already_attempted'}
  ]});
  assert.ok(review);
  assert.deepEqual(history[0].to,[]);
  assert.match(history[0].action,/broker team/i);
  assert.match(history[1].action,/5 minutes/);
  assert.equal(history[2].action,'');
  assert.match(history[3].state,/unconfirmed/);
  assert.deepEqual(history[3].cc,['cc@example.com']);
  assert.match(history[4].action,/previous attempt/);
});

test('office notification queue is independent of broker email and server filing',()=>{
  const view=read({stops:[pickup,{...first,officePending:true}]});
  assert.equal(view.review,true);
  assert.equal(view.coverage,'BOL 1/1 · POD 1/1');
  assert.match(view.stops[1].action,/Office notice/);
  assert.deepEqual(view.history,[]);
});

test('missing data, malformed stops or the wrong shipment cannot appear as a clean result',()=>{
  for(const patch of [{loadId:'old'},{checkedAt:null},{stops:[]},{stops:[{...pickup,filedAt:null}]},
    {stops:[{...pickup,linked:-1}]},{history:[{...email,kind:'invoice'}]}])assert.throws(()=>read(patch));
});
