import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemoPickup} from '../../app/operator/demoPickup.js';
import {filePickupAttachment} from '../../app/operator/pickupBol.js';
import {pickupMailStatus,selectedPacket,submitPickup} from '../../app/operator/pickupWizard.js';

const config={loadId:'demo-load-001',stopKey:'demo-pickup-1',loadNumber:'DEMO-001'};
const {loadId,stopKey,loadNumber}=config;
const scope={p_load_id:loadId,p_stop_key:stopKey};
const step=(c,p_action)=>c.rpc('rr_driver_terminal_step',{...scope,p_action});
const list=async c=>(await c.rpc('rr_pickup_attachments',scope)).data;
const mail=c=>pickupMailStatus(c,loadId,stopKey);
const save=(c,kind,content,request=crypto.randomUUID())=>filePickupAttachment(c,loadId,stopKey,
  new File([content],kind==='bol'?'test.pdf':kind+'.jpg'),request,kind);
const open=(c,id,p_index)=>c.rpc('rr_lease_download_chunk',{p_document_id:id,p_index});

test('Demo pickup uses the real file and send helpers without a network request, and only completes once',async t=>{
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected request');});
  const loaded=[],counts=[],finished=[];
  const c=createDemoPickup({...config,onLoaded:at=>loaded.push(at),onFiles:n=>counts.push(n),onComplete:()=>finished.push(true)});
  assert.equal(c.demoPickup,true);
  assert.equal((await mail(c)).status,'unavailable');
  assert.ok((await step(c,'complete')).error);
  await step(c,'handled');
  assert.equal((await step(c,'handled')).data.terminalProgress.handledAt,loaded[0]);
  assert.equal(loaded.length,1);
  const review=await mail(c);
  assert.equal(review.recipient,'broker@example.test');
  assert.equal(review.cc,'driver@example.test');
  assert.equal(review.status,'ready');
  const bytes=Buffer.alloc(100001,23);
  const first=await save(c,'bol',bytes,'same');
  assert.equal((await save(c,'bol',bytes,'same')).id,first.id);
  assert.equal((await save(c,'bol',bytes)).id,first.id);
  await assert.rejects(save(c,'cargo',bytes),/Already filed/);
  await assert.rejects(save(c,'bol','wrong contents','same'),/Already filed/);
  assert.equal(first.byte_size,bytes.length);
  assert.equal(first.chunk_count,3);
  const chunks=[];
  for(let i=0;i<first.chunk_count;i++) chunks.push(Buffer.from((await open(c,first.id,i)).data,'base64'));
  assert.deepEqual(Buffer.concat(chunks),bytes);
  assert.ok((await open(c,first.id,3)).error);
  await save(c,'seal','seal');
  await save(c,'cargo','freight');
  assert.deepEqual(counts,[1,2,3]);
  const files=selectedPacket(await list(c),new Set()).files;
  assert.deepEqual(files.map(f=>f.attachment_kind),['bol','cargo','seal']);
  assert.ok((await step(c,'complete')).error);
  const result=await submitPickup(c,loadId,stopKey,review,files);
  assert.equal(result.source,'demo');
  assert.equal(result.status,'accepted');
  assert.equal(result.count,3);
  assert.deepEqual(await submitPickup(c,loadId,stopKey,review,files),result);
  result.documentIds.pop();
  assert.equal((await mail(c)).documentIds.length,3);
  assert.ok((await step(c,'complete')).data.doneAt);
  await step(c,'complete');
  assert.equal(finished.length,1);
  assert.equal(network.mock.callCount(),0);
});

test('A fresh run cannot read old files, target other recipients, alter the stop or dispatch unrecognized actions',async()=>{
  const old=createDemoPickup(config), current=createDemoPickup(config);
  await step(old,'handled');
  const prior=await save(old,'bol','previous');
  assert.deepEqual(await list(current),[]);
  assert.ok((await open(current,prior.id,0)).error);
  assert.equal((await mail(current)).status,'unavailable');
  assert.ok((await current.rpc('rr_pickup_attachments',{...scope,p_load_id:'different'})).error);
  assert.ok((await current.rpc('rr_driver_terminal_step',{...scope,p_action:'handled',p_stop_key:'other'})).error);
  assert.ok((await current.rpc('rr_delete_load',scope)).error);
  await step(current,'handled');
  const f=await save(current,'bol','current');
  f.file_name='changed';
  assert.equal((await list(current))[0].file_name,'test.pdf');
  const draft={loadId,stopKey,loadNumber,...await mail(current),documentIds:[f.id]};
  for(const change of [{recipient:'other@example.test'},{cc:'other@example.test'},{documentIds:[prior.id]},
    {documentIds:[f.id,f.id]},{documentIds:[]},{loadId:'other'},{stopKey:'other'},{awaitBrokerOk:true}]) {
    assert.ok((await current.functions.invoke('rr-pickup-packet',{body:{...draft,...change}})).error);
  }
  assert.ok((await current.functions.invoke('other',{body:draft})).error);
  assert.equal((await mail(current)).status,'ready');
});

test('Large demo packets report numbered progress and freeze the reviewed selection until simulated acceptance',async()=>{
  const c=createDemoPickup(config);
  await step(c,'handled');
  for(let i=0;i<52;i++) await save(c,i?'cargo':'bol','demo-file-'+i);
  const files=await list(c);
  const body={...config,...await mail(c),documentIds:files.map(f=>f.id)};
  const first=await c.functions.invoke('rr-pickup-packet',{body});
  assert.equal(first.data.status,'continue');
  assert.equal(first.data.parts,3);
  assert.ok((await step(c,'complete')).error);
  assert.ok((await c.functions.invoke('rr-pickup-packet',{body:{...body,documentIds:body.documentIds.slice(0,-1)}})).error);
  const progress=[];
  const receipt=await submitPickup(c,loadId,stopKey,await mail(c),files,(i,n)=>progress.push([i,n]));
  assert.deepEqual(progress,[[2,3],[3,3]]);
  assert.equal(receipt.status,'accepted');
  assert.equal(receipt.count,52);
  assert.equal(receipt.source,'demo');
  assert.ok((await step(c,'complete')).data.doneAt);
});
