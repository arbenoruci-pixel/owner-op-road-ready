import test from 'node:test';
import assert from 'node:assert/strict';
import {pickupFiles,selectedPacket,submitPickup,pickupMailStatus,pickupParts,pickupUploadRecipient,submitUploadedBols,pickupCompletionCommand,pickupCompletionWaiting} from '../../app/operator/pickupWizard.js';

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
  const large=selectedPacket([bol,{...photo,byte_size:2500000}],new Set());
  assert.equal(large.issue,'');
  assert.equal(large.parts,1);
  const pages=selectedPacket(Array.from({length:106},(_,i)=>({...bol,id:'page'+i,sha256:String(i),byte_size:115000})),new Set());
  assert.equal(pages.issue,'');
  assert.deepEqual(pickupParts(pages.files).map(f=>f.length),[25,25,25,25,6]);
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

test('One tap sends 123 files without repetition, with the same reviewed IDs and progress on each part',async()=>{
  const rows=Array.from({length:123},(_,i)=>({...bol,id:'pg'+i,sha256:String(i),byte_size:580000}));
  const {files,parts}=selectedPacket(rows,new Set());
  const documentIds=rows.map(f=>f.id);
  assert.equal(parts,5);
  const seen=[],progress=[];
  let part=0;
  const client={functions:{invoke:async(name,{body})=>{
    assert.deepEqual(body.documentIds,documentIds);
    seen.push(...body.documentIds.slice(part*25,part*25+25));
    part++;
    return {data:{...review,documentIds,parts,sentParts:part,status:part===parts?'accepted':'continue'}};
  }}};
  const sent=await submitPickup(client,'load','key',review,files,(i,n)=>progress.push([i,n]));
  assert.equal(sent.status,'accepted');
  assert.equal(progress.length,5);
  assert.deepEqual(progress.at(-1),[5,5]);
  assert.deepEqual(seen,documentIds);
});

test('After a disconnect resume only frozen files, decline replay on ambiguous status or invalid progress',async()=>{
  const cargo={...photo,id:'3',attachment_kind:'cargo',sha256:'c',byte_size:2500000};
  const rows=[photo,bol,cargo];
  const packet=selectedPacket(rows,new Set());
  const documentIds=packet.files.map(f=>f.id);
  assert.deepEqual(documentIds,['1','3','2']);
  assert.equal(packet.parts,1);
  assert.equal(pickupParts(packet.files,2_900_000).length,3,'legacy frozen packet remains resumable');
  const progress={...review,status:'retry',sentParts:1,parts:3,documentIds};
  let calls=0;
  const client={functions:{invoke:async(name,{body})=>{
    calls++;
    assert.deepEqual(body.documentIds,documentIds);
    if(calls===2) throw Error('network down');
    return {data:{...progress,status:calls===4?'accepted':'continue',sentParts:calls===1?1:calls-1}};
  }},rpc:async()=>({data:progress})};
  const partial=await submitPickup(client,'load','key',review,packet.files);
  assert.equal(calls,2);
  assert.deepEqual(partial,progress);
  const resumed=selectedPacket([{...photo,id:'extra',sha256:'extra'},...rows],new Set(['1']),partial.documentIds);
  assert.deepEqual(resumed.files,packet.files);
  assert.ok(selectedPacket([bol,cargo],new Set(),partial.documentIds).issue);
  assert.equal((await submitPickup(client,'load','key',partial,rows)).status,'unavailable');
  assert.equal(calls,2);
  assert.equal((await submitPickup(client,'load','key',partial,resumed.files)).status,'accepted');
  assert.equal(calls,4);
  for(const bad of [{sentParts:0},{sentParts:2},{parts:4},{documentIds:['1']},{cc:'other@example.test'}]){
    let writes=0;
    const c={functions:{invoke:async()=>{writes++;return {data:{...progress,status:'continue',...bad}};}},
      rpc:async()=>({data:{status:'review'}})};
    assert.equal((await submitPickup(c,'load','key',review,packet.files)).status,'review');
    assert.equal(writes,1);
  }
});

const upload={mail:review,load:{id:'load',load_number:'0012'},stop:{kind:'pickup',key:'stop'},handled:true};
const savedBol={...bol,is_ready:true,attachment_kind:'bol'};

test('Final BOL upload uses exactly its acknowledged scan in order, with one copy of duplicate pages',async()=>{
  const second={...savedBol,id:'4',sha256:'second'};
  const calls=[];
  const client={functions:{invoke:async(name,{body})=>{
    assert.equal(name,'rr-pickup-packet');
    calls.push(body);
    return {data:{...review,status:'accepted',documentIds:body.documentIds}};
  }}};
  assert.equal(pickupUploadRecipient(upload),review.recipient);
  const result=await submitUploadedBols(client,upload,[savedBol,{...savedBol,id:'copy'},second]);
  assert.equal(result.status,'accepted');
  assert.deepEqual(calls,[{loadId:'load',loadNumber:'0012',stopKey:'stop',documentIds:['1','4'],
    recipient:review.recipient,cc:review.cc,awaitBrokerOk:false}]);
});

test('Upload-to-broker stays off for office, demo, old receipts, pending sends, incomplete files and unrelated photos',async()=>{
  let calls=0;
  const client={functions:{invoke:async()=>{calls++;}}};
  for(const patch of [{office:true},{demo:true},{handled:false},{done:true},{stop:{...upload.stop,pickupReopened:true}},
    {stop:{kind:'delivery'}},...[{recipient:null},{cc:null},{loadNumber:'9999'},{status:'accepted'},{status:'sending'},
      {status:'retry',sentParts:1},{status:'review'},{status:'unavailable'},{status:'unknown'}].map(m=>({mail:{...review,...m}}))]){
    const context={...upload,...patch};
    assert.equal(pickupUploadRecipient(context),'');
    assert.equal((await submitUploadedBols(client,context,[savedBol])).status,'unavailable');
  }
  for(const batch of [[],[savedBol,photo],[savedBol,{...savedBol,load_id:'other'}],
      [{...savedBol,is_ready:false}],[{...savedBol,attachment_kind:'seal'}]]){
    assert.equal((await submitUploadedBols(client,upload,batch)).status,'unavailable');
  }
  assert.equal(calls,0);
});

test('An accepted receipt for other pickup files is not proof the newly uploaded scan went out',async()=>{
  let calls=0;
  const client={functions:{invoke:async()=>{calls++;return {data:{...review,status:'accepted',documentIds:['old']}};}}};
  assert.equal((await submitUploadedBols(client,upload,[savedBol])).status,'review');
  assert.equal(calls,1);
});


test('pickup finish accepts only the scoped durable pending completion, never a different stop or version',()=>{
  const stop={key:'pickup',workflowRouteVersion:'r2',workflowDriverVersion:'d2'};
  const row={kind:'workflow',action:'complete',loadId:'load-a',stopKey:'pickup',requestId:'finish-a',state:'pending',payload:{routeVersion:'r2',driverVersion:'d2'}};
  const queue={forStop:()=>[row]};
  assert.equal(pickupCompletionCommand(queue,'load-a',stop,'finish-a'),row);
  assert.equal(pickupCompletionWaiting(row),true);
  assert.equal(pickupCompletionWaiting({...row,state:'sending'}),true);
  for(const state of ['confirmed','review','blocked'])assert.equal(pickupCompletionWaiting({...row,state}),false);
  assert.equal(pickupCompletionCommand(queue,'load-a',stop,'another-request'),null);
  assert.equal(pickupCompletionCommand(queue,'load-b',stop,'finish-a'),null);
  assert.equal(pickupCompletionCommand(queue,'load-a',{...stop,key:'delivery'},'finish-a'),null);
  assert.equal(pickupCompletionCommand(queue,'load-a',{...stop,workflowRouteVersion:'r3'},'finish-a'),null);
  assert.equal(pickupCompletionCommand(queue,'load-a',{...stop,workflowDriverVersion:'d3'},'finish-a'),null);
});
