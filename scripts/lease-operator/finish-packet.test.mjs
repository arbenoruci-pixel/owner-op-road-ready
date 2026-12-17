import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryPacket,deliveryPacketVersion,deliveryPacketStatus,deliveryMailForSelection,
  savedDeliveryVersion,submitDeliveryPacket} from '../../app/operator/deliveryWizard.js';

const pages=(n,size=320000)=>Array.from({length:n},(_,i)=>({id:'file-'+i,byte_size:size}));
test('Finish submits the entire delivery selection once, including a nine-file stop',async()=>{
  for(const files of [pages(9),pages(17),pages(29),pages(9,2_000_000)]){
    const attempts=[];
    assert.deepEqual(deliveryPacket(files).groups,[files]);
    const receipt=await submitDeliveryPacket(files,async(group,statusOnly)=>{
      attempts.push({group,statusOnly});return statusOnly?'ready':'accepted';
    });
    assert.deepEqual(receipt,{status:'accepted',parts:1,sentParts:1});
    assert.deepEqual(attempts,[{group:files,statusOnly:true},{group:files,statusOnly:false}]);
    const mail={...receipt,documentIds:files.map(f=>f.id),recipient:'a@example.com',mailPacketVersion:deliveryPacketVersion};
    const selection={chosen:files,pending:files};
    assert.equal(deliveryMailForSelection(mail,mail.recipient,selection).status,'accepted');
    assert.equal(deliveryMailForSelection({...mail,parts:2,sentParts:2},mail.recipient,selection).status,'review');
  }
});
test('An over-limit delivery packet never starts a partial submission',async()=>{
  for(const files of [pages(30),pages(9,2_000_001)]){
    let calls=0;
    const request=async()=>{calls++;return 'ready';};
    assert.match(deliveryPacket(files).issue,/One email/);
    assert.equal((await deliveryPacketStatus(files,request)).status,'attachment_limit');
    assert.equal((await submitDeliveryPacket(files,request)).status,'attachment_limit');
    assert.equal(calls,0);
  }
});
test('A missing upload blocks the entire set. An uncertain send checks the same receipt',async()=>{
  const files=pages(9);
  files[8].pendingSync=true;
  let checks=0,sends=0;
  const request=async(group,statusOnly)=>{
    assert.deepEqual(group,files);
    if(statusOnly)return ++checks===1?'ready':'accepted';
    sends++;throw Error('connection lost');
  };
  assert.equal((await submitDeliveryPacket(files,request)).status,'review');
  assert.equal(checks+sends,0);
  files[8].pendingSync=false;
  assert.equal((await submitDeliveryPacket(files,request)).status,'accepted');
  assert.equal(sends,1);
  assert.equal((await submitDeliveryPacket(files,request)).status,'accepted');
  assert.equal(sends,1);
});
test('Existing v1 and v2 receipts keep their boundaries and skip accepted groups',async()=>{
  for(const [version,files,expected] of [[undefined,pages(4,1_100_000),[2,2]],[2,pages(20),[16,4]]]){
    const saved=savedDeliveryVersion(version);
    const sent=[];
    assert.deepEqual(deliveryPacket(files,saved).groups.map(g=>g.length),expected);
    const result=await submitDeliveryPacket(files,async(group,statusOnly)=>{
      if(statusOnly)return group[0]===files[0]?'accepted':'ready';
      sent.push(group);return 'accepted';
    },undefined,saved);
    assert.deepEqual(sent,[files.slice(expected[0])]);
    assert.deepEqual(result,{status:'accepted',parts:2,sentParts:2});
  }
});
