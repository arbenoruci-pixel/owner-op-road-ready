import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryPacket,deliveryPacketStatus,submitDeliveryPacket,deliveryMailMaxBytes,deliveryReviewKey} from '../../app/operator/deliveryWizard.js';
import {sendReservedPod,confirmedAssignedPod} from '../../app/operator/podUpload.js';

const file=(id,byte_size=10)=>({id,file_name:id+'.pdf',byte_size});

test('review evidence follows exact document membership and recipient rather than screen position',()=>{
  const first=deliveryReviewKey('Broker@example.test',[file('a'),file('b')]);
  assert.equal(first,deliveryReviewKey(' broker@example.test ',[file('b'),file('a')]));
  assert.notEqual(first,deliveryReviewKey('changed@example.test',[file('a'),file('b')]));
  assert.notEqual(first,deliveryReviewKey('broker@example.test',[file('a'),file('c')]));
});

test('legacy v2 delivery keeps immutable review groups',()=>{
  const files=Array.from({length:34},(_,i)=>file('page-'+i));
  const copy=structuredClone(files),packet=deliveryPacket(files,2);
  assert.equal(deliveryPacket(files).groups.length,0);
  assert.match(deliveryPacket(files).issue,/One email/);
  assert.deepEqual(packet.groups.map(group=>group.length),[16,16,2]);
  assert.deepEqual(packet.groups.flat(),files);assert.deepEqual(files,copy);
  assert.equal(new Set(packet.groups.flat().map(row=>row.id)).size,34);
  const sized=deliveryPacket([file('a',deliveryMailMaxBytes-10),file('b',20),file('c',30)],2);
  assert.deepEqual(sized.groups.map(group=>group.map(row=>row.id)),[['a'],['b','c']]);
  assert.match(deliveryPacket([file('huge',deliveryMailMaxBytes+1)]).issue,/too large/);
  assert.match(deliveryPacket([file('a'),file('a')]).issue,/selection changed/);
});

test('status inspection never sends and reports the remaining part after acceptance',async()=>{
  const files=[file('a',10*1024*1024),file('b',10*1024*1024)];
  const calls=[];
  const result=await deliveryPacketStatus(files,async(group,statusOnly)=>{
    calls.push([group.map(row=>row.id),statusOnly]);return group[0].id==='a'?'accepted':'ready';
  },2);
  assert.deepEqual(result,{status:'retry',sentParts:1,parts:2});
  assert.deepEqual(calls,[[['a'],true],[['b'],true]]);
});

test('resuming a delivery checks each exact group and submits only confirmed unsent groups',async()=>{
  const files=[file('a',10*1024*1024),file('b',10*1024*1024)];
  const calls=[],progress=[];
  const result=await submitDeliveryPacket(files,async(group,statusOnly)=>{
    calls.push([group.map(row=>row.id),statusOnly]);
    return group[0].id==='a'?'accepted':statusOnly?'retry':'accepted';
  },(part,parts)=>progress.push([part,parts]),2);
  assert.deepEqual(result,{status:'accepted',sentParts:2,parts:2});
  assert.deepEqual(calls,[[['a'],true],[['b'],true],[['b'],false]]);
  assert.deepEqual(progress,[[2,2]]);
});

test('a lost send response reconciles acceptance without a duplicate submission',async()=>{
  let checks=0,sends=0;
  const result=await submitDeliveryPacket([file('a')],async(_group,statusOnly)=>{
    if(statusOnly)return ++checks===1?'ready':'accepted';
    sends++;throw Error('Connection lost after provider acceptance');
  });
  assert.equal(result.status,'accepted');assert.equal(sends,1);assert.equal(checks,2);
});

test('unknown or overlapping email results stop the packet without sending another group',async()=>{
  const files=[file('a',10*1024*1024),file('b',10*1024*1024)];
  for(const status of ['unknown','review','sending','stale']){
    const calls=[];
    const result=await submitDeliveryPacket(files,async(group,statusOnly)=>{
      calls.push([group[0].id,statusOnly]);return status;
    },undefined,2);
    assert.equal(result.status,status);assert.deepEqual(calls,[['a',true]]);
  }
});

test('partial packet rejection retains acknowledged parts and does not silently complete',async()=>{
  const files=[file('a',10*1024*1024),file('b',10*1024*1024)];
  const result=await submitDeliveryPacket(files,async(group,statusOnly)=>{
    if(group[0].id==='a')return 'accepted';
    return statusOnly?'ready':'retry';
  },undefined,2);
  assert.deepEqual(result,{status:'retry',sentParts:1,parts:2});
});

test('expired POD reservation persists its replacement ID before sending new bytes',async()=>{
  const events=[],row={id:'old',onRequestIdChanged:async(next,previous)=>events.push(['persist',previous,next])};
  let calls=0;
  const result=await sendReservedPod(row,async id=>{
    events.push(['send',id]);if(++calls===1)throw Error('pod_upload_expired');return 'saved';
  });
  assert.equal(result,'saved');assert.equal(events[0][1],'old');
  assert.equal(events[1][0],'persist');assert.equal(events[1][1],'old');
  assert.equal(events[2][1],events[1][2]);assert.equal(row.id,events[1][2]);
});

test('a failed replacement-ID persistence prevents the new POD submission',async()=>{
  let calls=0;
  const row={id:'old',onRequestIdChanged:async()=>{throw Error('Phone storage full');}};
  await assert.rejects(sendReservedPod(row,async()=>{calls++;throw Error('pod_upload_expired');}),/storage full/);
  assert.equal(calls,1);assert.equal(row.id,'old');
});

test('new POD packets group large multi-page attachments, old packet version stays frozen',()=>{
  const files=Array.from({length:6},(_,i)=>file('part'+i,2_900_000));
  assert.equal(deliveryPacket(files).groups.length,1);
  assert.equal(deliveryPacket(files,1).groups.length,6);
  assert.equal(deliveryPacket([...files,file('extra',2_900_000)],2).groups.length,2);
  assert.match(deliveryPacket([...files,file('extra',2_900_000)]).issue,/One email/);
});
test('the stop-scoped POD receipt remains operationally valid while its billing rate awaits review',()=>{
  const receipt={documentId:'pod',loadId:'load',stopKey:'delivery',review_status:'PENDING',orphan:true,verified_for_billing:false};
  assert.equal(confirmedAssignedPod(receipt,'load','delivery'),'POD received');
  assert.equal(receipt.verified_for_billing,false);
  assert.throws(()=>confirmedAssignedPod(receipt,'other','delivery'));
  assert.throws(()=>confirmedAssignedPod(receipt,'load','other'));
  assert.throws(()=>confirmedAssignedPod({...receipt,stopKey:undefined},'load','delivery'));
  assert.throws(()=>confirmedAssignedPod({...receipt,review_status:'REJECTED'},'load','delivery'));
});
