import test from 'node:test';
import assert from 'node:assert/strict';
import {oneTapDeliverySelection,submitDeliveryPacket,deliveryMailForRecipient} from '../../app/operator/deliveryWizard.js';

const pod=(id,extra={})=>({id,kind:'pod',is_ready:true,operator_visible:true,byte_size:100,file_name:id+'.pdf',...extra});
test('a different broker cannot inherit a queued or accepted POD email, including a synced page',()=>{
  const doc=pod('phone',{serverId:'server'});
  for(const status of ['queued','accepted']){
    const saved=Object.freeze({status,recipient:'broker@example.test',documentIds:['phone'],serverDocumentIds:['server']});
    assert.equal(deliveryMailForRecipient(saved,' BROKER@example.test '),saved);
    for(const recipient of ['other@example.test',undefined,'']){
      const held=deliveryMailForRecipient(saved,recipient);
      assert.equal(held.status,'review');
      assert.deepEqual(oneTapDeliverySelection([doc],[],held.serverDocumentIds).pending,[doc]);
      assert.deepEqual(oneTapDeliverySelection([doc],[],held.documentIds).pending,[doc]);
    }
    assert.equal(deliveryMailForRecipient({...saved,recipient:null},'broker@example.test').status,'review');
  }
  assert.equal(deliveryMailForRecipient(null,'broker@example.test'),null);
});
test('a missing server ID and missing manual receipt never count as proof of sending',()=>{
  for(const serverId of [null,undefined,'']){
    const file=pod('local-pod',{serverId,pendingSync:true});
    for(const manual of [null,undefined,'',' ']){
      const result=oneTapDeliverySelection([file],new Set(),new Set([null,undefined,'']),manual);
      assert.deepEqual(result.pending,[file]);
      assert.equal(result.status,'ready');
    }
  }
});
test('every selected unsent page stays in the packet, regardless of upload order',()=>{
  const saved=pod('saved',{serverId:'server-saved'}),local=pod('local',{serverId:null,pendingSync:true});
  for(const docs of [[saved,local],[local,saved]]){
    assert.deepEqual(oneTapDeliverySelection(docs).pending,docs);
    assert.deepEqual(oneTapDeliverySelection(docs,[],['server-saved']).pending,[local]);
    assert.deepEqual(oneTapDeliverySelection(docs,[],[],'server-saved').pending,[local]);
    assert.equal(oneTapDeliverySelection(docs,[],['server-saved','local']).status,'accepted');
    assert.equal(oneTapDeliverySelection(docs,[],['local'],'server-saved').status,'manual');
  }
  assert.equal(oneTapDeliverySelection([local],['local']).status,'missing');
});
test('the direct email path cannot transmit a partial packet while an upload is pending',async()=>{
  let calls=0;
  const files=[...Array.from({length:16},(_,i)=>pod('saved-'+i)),pod('local',{serverId:null,pendingSync:true})];
  const result=await submitDeliveryPacket(files,async()=>{calls++;return 'accepted';});
  assert.equal(result.status,'review');
  assert.equal(calls,0);
});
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
