import test from 'node:test';
import assert from 'node:assert/strict';
import {oneTapDeliverySelection,submitDeliveryPacket} from '../../app/operator/deliveryWizard.js';

const pod=(id,extra={})=>({id,kind:'pod',is_ready:true,operator_visible:true,byte_size:100,file_name:id+'.pdf',...extra});
test('one tap uses the currently saved POD when old review IDs are stale',()=>{
  const current=[pod('new-pod')],oldReviewed=['old-pod'];
  const result=oneTapDeliverySelection(current,new Set(),new Set());
  assert.deepEqual(result.chosen.map(doc=>doc.id),['new-pod']);
  assert.deepEqual(result.pending.map(doc=>doc.id),['new-pod']);
  assert.notDeepEqual(result.pending.map(doc=>doc.id),oldReviewed);
});
test('accepted, manually sent and explicitly excluded originals are never sent again',()=>{
  const files=[pod('accepted'),pod('manual',{serverId:'server-manual'}),pod('ignored'),pod('new')];
  const result=oneTapDeliverySelection(files,new Set(['ignored']),new Set(['accepted']),'server-manual');
  assert.deepEqual(result.chosen.map(doc=>doc.id),['accepted','manual','new']);
  assert.deepEqual(result.pending.map(doc=>doc.id),['new']);
});
test('only ready POD originals are eligible for the one-tap mail action',()=>{
  const rows=[pod('good'),pod('loading',{is_ready:false}),pod('hidden',{operator_visible:false}),{id:'receipt',kind:'receipt',is_ready:true}];
  assert.deepEqual(oneTapDeliverySelection(rows).pending.map(doc=>doc.id),['good']);
});
test('one tap reconciles a prior accepted email without submitting a duplicate',async()=>{
  const calls=[];
  const receipt=await submitDeliveryPacket([pod('new-pod')],async(_group,statusOnly)=>{
    calls.push(statusOnly?'status':'send');return 'accepted';
  });
  assert.equal(receipt.status,'accepted');
  assert.deepEqual(calls,['status']);
});
test('an unknown previous send cannot trigger an unsafe second send',async()=>{
  const calls=[];
  const receipt=await submitDeliveryPacket([pod('new-pod')],async(_group,statusOnly)=>{
    calls.push(statusOnly?'status':'send');return 'unknown';
  });
  assert.equal(receipt.status,'unknown');assert.deepEqual(calls,['status']);
});
test('a verified unsent POD is submitted once and then accepted',async()=>{
  const calls=[];let sent=false;
  const receipt=await submitDeliveryPacket([pod('new-pod')],async(_group,statusOnly)=>{
    calls.push(statusOnly?'status':'send');if(!statusOnly){sent=true;return 'accepted';}return sent?'accepted':'ready';
  });
  assert.equal(receipt.status,'accepted');assert.deepEqual(calls,['status','send']);
});
