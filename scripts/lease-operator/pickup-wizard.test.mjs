import test from 'node:test';
import assert from 'node:assert/strict';
import {pickupFiles,selectedPacket,submitPickup,pickupMailStatus} from '../../app/operator/pickupWizard.js';

const bol={id:'1',load_id:'load',kind:'bol',file_name:'BOL.pdf',sha256:'a',byte_size:550000};
const photo={id:'2',load_id:'load',kind:'supporting',attachment_kind:'seal',sha256:'b',byte_size:510000};
const review={status:'ready',recipient:'broker@example.test',cc:'driver@example.test',loadNumber:'0012',awaitBrokerOk:false};

test('Only pickup materials from this load appear. One copy of each selected file goes out.',()=>{
  const rows=pickupFiles('load',[bol,photo,{...bol,id:'3'}, {...photo,id:'4',attachment_kind:'cargo',sha256:'c'},
    {...bol,id:'5',kind:'ratecon'},{...photo,id:'6',load_id:'other'},{...photo,id:'7',attachment_kind:'lumper'},
    {...bol,id:'8',is_ready:false},{...bol,id:'9',kind:'pod'},bol]);
  assert.equal(rows.length,4);
  const packet=selectedPacket(rows,new Set(['2']));
  assert.deepEqual(packet.files.map(d=>d.id),['1','4']);
  assert.equal(packet.duplicates,1);
  assert.equal(packet.bytes,1060000);
  assert.equal(packet.issue,'');
  assert.match(selectedPacket([photo],new Set()).issue,/BOL/);
  assert.match(selectedPacket([bol,{...photo,byte_size:2500000}],new Set()).issue,/2.9 MB/);
  assert.match(selectedPacket(Array.from({length:26},(_,i)=>({...bol,sha256:String(i)})),new Set()).issue,/25 files/);
});
test('No preview, stale, recipient-less or photo-only state can trigger an email',async()=>{
  let calls=0;
  const client={functions:{invoke:async()=>{calls++;}}};
  for (const status of ['checking','accepted','preparing','sending','review','unknown','unavailable'])
    await submitPickup(client,'load','key',{...review,status},[bol]);
  await submitPickup(client,'load','key',{...review,cc:null},[bol]);
  await submitPickup(client,'load','key',review,[photo]);
  assert.equal(calls,0);
});
test('Uncertain send only reconciles against the server and never replays',async()=>{
  let invoked=0,reads=0;
  const client={functions:{invoke:async(name,{body})=>{
    invoked++;
    assert.equal(name,'rr-pickup-packet');
    assert.deepEqual(body,{loadId:'load',stopKey:'key',recipient:review.recipient,cc:review.cc,documentIds:['1','2'],loadNumber:'0012',awaitBrokerOk:false});
    throw Error('lost connection');
  }},rpc:async(name,args)=>{
    assert.equal(name,'rr_pickup_mail_status');
    assert.deepEqual(args,{p_load_id:'load',p_stop_key:'key'});reads++;
    return {data:{...review,status:'accepted'}};
  }};
  assert.equal((await submitPickup(client,'load','key',review,[bol,photo])).status,'accepted');
  assert.equal(invoked,1);assert.equal(reads,1);
  client.rpc=async()=>({data:review});
  assert.equal((await submitPickup(client,'load','key',review,[bol,photo])).status,'unknown');
  assert.equal(invoked,2);
  assert.equal((await pickupMailStatus({},'load','key')).status,'unknown');
});
