import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deliveryDraft,rememberDelivery} from '../../app/operator/deliveryWizard.js';
import {filePickupAttachment,filePickupBol} from '../../app/operator/pickupBol.js';

test('A delivery reload keeps the exact reviewed IDs and excluded page, without persisting file bytes',()=>{
  const previous=globalThis.localStorage;
  const values=new Map();
  globalThis.localStorage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  try{
    const included='00000000-0000-4000-8000-000000000001',excluded='00000000-0000-4000-8000-000000000002';
    assert.equal(rememberDelivery('fixture',new Set([excluded]),[included]),true);
    assert.deepEqual(deliveryDraft('fixture'),{version:1,excluded:[excluded],reviewed:[included],packetVersion:3});
    assert.equal(rememberDelivery('legacy',new Set([excluded]),[included],'',2),true);
    assert.deepEqual(deliveryDraft('legacy'),{version:1,excluded:[excluded],reviewed:[included],packetVersion:2});
    assert.deepEqual(Object.keys(JSON.parse(values.get('fixture'))).sort(),['excluded','packetVersion','reviewed','version']);
    values.set('fixture',JSON.stringify({version:1,excluded:[],reviewed:['not-a-document']}));
    assert.equal(deliveryDraft('fixture').reviewed,null);
    globalThis.localStorage.setItem=()=>{throw Error('Storage unavailable');};
    assert.equal(rememberDelivery('fixture',new Set(),[included]),false,'Email submission must see that its retry selection was not retained.');
  }finally{if(previous===undefined)delete globalThis.localStorage;else globalThis.localStorage=previous;}
});

test('Retrying acknowledged pickup bytes accepts an authorized corrected type while keeping the original upload type',async()=>{
  const file=new File([new Uint8Array([137,80,78,71])],'original.png',{type:'image/png'});
  const hash=createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex');
  const doc={id:'original',load_id:'load',kind:'bol',attachment_kind:'bol',submitted_attachment_kind:'seal',sha256:hash};
  const calls=[];
  const client={rpc:async(name,args)=>{calls.push({name,args});return {data:doc};}};
  assert.equal(await filePickupAttachment(client,'load','stop',file,'retry','seal'),doc);
  assert.equal(calls[0].args.p_kind,'seal');assert.equal(calls[0].args.p_request_id,'retry');
  doc.submitted_attachment_kind='cargo';
  await assert.rejects(filePickupAttachment(client,'load','stop',file,'retry','seal'),/Could not confirm/);
});

test('Legacy BOL request replay accepts the current corrected cargo type only with its original request acknowledgement',async()=>{
  const file=new File([new Uint8Array([137,80,78,71])],'original.png',{type:'image/png'});
  const hash=createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex');
  const doc={id:'original',load_id:'load',kind:'supporting',attachment_kind:'cargo',submitted_attachment_kind:'bol',sha256:hash};
  const client={rpc:async(name)=>{assert.equal(name,'rr_pickup_bol_file');return {data:doc};}};
  assert.equal(await filePickupBol(client,'load','stop',file,'retry'),doc);
  delete doc.submitted_attachment_kind;
  await assert.rejects(filePickupBol(client,'load','stop',file,'retry'),/Could not confirm/);
});
