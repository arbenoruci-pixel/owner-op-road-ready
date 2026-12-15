import test from 'node:test';
import assert from 'node:assert/strict';
import {pickupReceiptCoverage,pickupReceiptSelection,preferPickupReceipt,reconcilePickupMail,recordManualPickup,selectedPacket,
  submitPickup} from '../../app/operator/pickupWizard.js';

const ready={status:'ready',recipient:'broker@example.test',cc:'driver@example.test',loadNumber:'123',awaitBrokerOk:false};
const pages=Array.from({length:17},(_,n)=>({id:'page-'+n,kind:'bol',load_id:'load',file_name:'BOL.pdf',byte_size:12000}));
const accepted=files=>({...ready,status:'accepted',documentIds:files.map(doc=>doc.id),parts:1,sentParts:1});
const submit=(client,files=pages,review=ready,stop='pickup')=>submitPickup(client,'load',stop,review,files,undefined,{refresh:true});
function fixture(status=ready) {
  const calls=[];
  const client={
    rpc:async()=>({data:status}),
    functions:{invoke:async(name,{body})=>{
      calls.push(body);
      return {data:{...accepted([]),documentIds:body.documentIds}};
    }},
  };
  return {client,calls};
}

test('A prior 12-page receipt leaves five new pages visible and never resends the old packet',async()=>{
  const previous=accepted(pages.slice(0,12));
  const {client,calls}=fixture(previous);
  assert.deepEqual(pickupReceiptCoverage(pages,previous),{complete:false,uncovered:pages.slice(12)});
  assert.equal((await submit(client)).status,'review');
  assert.equal((await submit(client,pages.slice(0,12))).status,'accepted');
  assert.equal(calls.length,0);
});

test('Match phone and server IDs, never a file name, count or incomplete multipart receipt',()=>{
  const local={...pages[0],id:'phone',serverId:pages[0].id};
  assert.equal(pickupReceiptCoverage([local],accepted([pages[0]])).complete,true);
  assert.equal(pickupReceiptCoverage([pages[0]],{...accepted([local]),serverDocumentIds:[local.serverId]}).complete,true);
  assert.equal(pickupReceiptCoverage([local],{status:'queued',documentIds:['phone']}).complete,true);
  assert.equal(pickupReceiptCoverage([local],{status:'accepted',source:'manual',documentIds:['phone']}).complete,true);
  for(const mail of [
    {status:'accepted',source:'outlook',count:1},
    {...accepted([pages[0]]),parts:2}, accepted([pages[1]]), accepted([]),
    {...accepted([local]),serverDocumentIds:[]},
  ])assert.deepEqual(pickupReceiptCoverage([local],mail),{complete:false,uncovered:[local]});
});

test('Concurrent taps on the same stop share a guard from the first status read, other stops can send',async()=>{
  const {client,calls}=fixture();
  let resolve;
  const current=new Promise(done=>{resolve=done;});
  client.rpc=async(name,args)=>args.p_stop_key==='pickup'?current:{data:ready};
  const sending=submit(client);
  assert.equal((await submit(client)).status,'sending');
  assert.equal((await submit(client,pages.slice(0,12))).status,'sending');
  assert.equal((await submit(client,pages,ready,'other')).status,'accepted');
  resolve({data:ready});
  assert.equal((await sending).status,'accepted');
  assert.deepEqual(calls.map(call=>call.stopKey),['other','pickup']);
});

test('Ambiguous attempts and changed route or multipart state hold the reviewed packet',async()=>{
  for(const status of [
    ...['review','sending','preparing','unknown','unavailable'].map(status=>({status})),
    {...ready,recipient:'changed@example.test'},{...ready,cc:'other@example.test'},
    {...ready,loadNumber:'124'},{...ready,awaitBrokerOk:true},
    {...ready,status:'retry',parts:2,sentParts:1,documentIds:pages.map(page=>page.id)},
    {...accepted(pages),documentIds:undefined},
  ]) {
    const {client,calls}=fixture(status);
    assert.notEqual((await submit(client)).status,'accepted');
    assert.equal(calls.length,0);
  }
});

test('A lost response only reconciles the same files and route, and releases the guard for a later confirmed retry',async()=>{
  for(const [receipt,expected] of [[accepted(pages),'accepted'],[accepted([pages[1]]),'review'],
      [{...accepted(pages),cc:'other@example.test'},'review'],[ready,'unknown']]){
    const {client}=fixture();
    let reads=0,writes=0;
    client.rpc=async()=>({data:++reads===2?receipt:ready});
    client.functions.invoke=async()=>{writes++;throw Error('connection lost');};
    const result=await submit(client);
    assert.equal(result.status,expected);
    assert.equal(writes,1);
    assert.equal(reads,2);
    if(receipt===ready){
      client.rpc=async()=>({data:{...ready,status:'retry',sentParts:0}});
      client.functions.invoke=async()=>{writes++;return {data:accepted(pages)};};
      assert.equal((await submit(client)).status,'accepted');
      assert.equal(writes,2);
    }
  }
});

test('A new single-part send cannot finish from a receipt for different files',async()=>{
  const {client}=fixture();
  client.functions.invoke=async()=>({data:accepted(pages.slice(0,12))});
  assert.equal((await submit(client)).status,'review');
});

test('Manual confirmation waits for an explicit one-BOL selection before recording anything',async()=>{
  const [bol,second]=pages;
  const cargo={...second,kind:'supporting',attachment_kind:'cargo'};
  for(const extra of [second,cargo]) {
    const docs=Object.freeze([bol,extra]);
    const actions=[];
    const record=async action=>{
      actions.push(action);
      return {terminalProgress:{manuallySentAt:'2026-12-14T18:00:00Z',manuallySentDocumentId:bol.id}};
    };
    await assert.rejects(recordManualPickup(docs,bol.id,record),/Select only/);
    await assert.rejects(recordManualPickup([extra],bol.id,record),/Select only/);
    await assert.rejects(recordManualPickup([cargo],cargo.id,record),/Select only/);
    assert.deepEqual(actions,[]);
    const excluded=pickupReceiptSelection(docs,{status:'accepted',source:'manual',documentIds:[bol.id]});
    const selected=selectedPacket(docs,excluded);
    const receipt=await recordManualPickup(selected.files,bol.id,record);
    assert.deepEqual(actions,['sent:'+bol.id]);
    assert.equal(pickupReceiptCoverage(selected.files,receipt).complete,true);
    assert.deepEqual(pickupReceiptCoverage(docs,receipt).uncovered,[extra]);
    assert.deepEqual(docs,[bol,extra]);
  }
});

test('A reopened pickup can use the acknowledged selection while keeping every extra on the load',()=>{
  const docs=Object.freeze([...pages]);
  const receipt=accepted(pages.slice(0,12));
  const excluded=pickupReceiptSelection(docs,receipt);
  assert.deepEqual([...excluded],pages.slice(12).map(doc=>doc.id));
  const selected=selectedPacket(docs,excluded);
  assert.equal(selected.hasBol,true);
  assert.equal(pickupReceiptCoverage(selected.files,receipt).complete,true);
  assert.deepEqual(selectedPacket(docs,new Set()).files,pages);
  assert.deepEqual(pickupReceiptCoverage(docs,receipt).uncovered,pages.slice(12));
  const photo={...pages[1],kind:'supporting',attachment_kind:'cargo'};
  assert.equal(pickupReceiptSelection([pages[0],photo],accepted([photo])),null);
  for(const invalid of [{...receipt,status:'queued'},{...receipt,parts:2},{...receipt,documentIds:[]}]){
    assert.equal(pickupReceiptSelection(docs,invalid),null);
  }
});

test('A broader receipt can extend synced proof without replacing it on a stale or incomplete refresh',()=>{
  const saved={...accepted([{id:'phone'}]),serverDocumentIds:[pages[0].id]};
  const current=accepted(pages);
  assert.equal(preferPickupReceipt(saved,current),current);
  const queued={...saved,status:'queued'};
  assert.equal(preferPickupReceipt(queued,current),queued);
  for(const next of [null,{status:'unknown'},accepted(pages.slice(1)),{...current,parts:2},
      {...current,cc:'other@example.test'},{...current,recipient:'other@example.test'},{...current,loadNumber:'other'}]){
    assert.equal(preferPickupReceipt(saved,next),saved);
  }
  assert.equal(preferPickupReceipt(current,saved),current);
});

test('a server dispute or new clearance requirement overrides a cached pickup approval',()=>{
  const saved=Object.freeze(accepted(pages));
  const dispute={...saved,status:'review',reason:'Contact changed.',documentIds:[]};
  const latest=preferPickupReceipt(saved,dispute);
  assert.equal(latest.status,'review');
  assert.equal(pickupReceiptCoverage(pages,latest).complete,false);
  assert.equal(preferPickupReceipt(saved,{status:'unknown'}),saved);
  for (const current of [{...saved,awaitBrokerOk:true},{...ready,awaitBrokerOk:true}]) {
    const held=preferPickupReceipt(saved,current);
    assert.equal(held.awaitBrokerOk,true);
    assert.equal(pickupReceiptCoverage(pages,held).complete,true);
    assert.equal(preferPickupReceipt(held,saved).awaitBrokerOk,true);
    assert.equal(preferPickupReceipt(held,{...saved,awaitBrokerOk:undefined}).awaitBrokerOk,true);
  }
  assert.equal(saved.awaitBrokerOk,false);
});

test('a saved pickup cannot clear a different active broker route or start another send',()=>{
  const proof=Object.freeze(accepted(pages));
  for(const [previous,queued] of [[proof,null],[null,proof],[proof,proof]]){
    for(const patch of [{recipient:'new@example.test'},{cc:'new@example.test'},{loadNumber:'456'}]){
      for(const status of ['ready','accepted','retry']){
        const result=reconcilePickupMail(previous,queued,{...ready,...patch,status});
        assert.equal(result.status,'review');
        assert.equal(pickupReceiptCoverage(pages,result).complete,false);
      }
    }
    assert.equal(reconcilePickupMail(previous,queued,{...ready,recipient:'Broker@EXAMPLE.test'}).status,'accepted');
    assert.equal(reconcilePickupMail(previous,queued,{status:'unknown'}).status,'accepted');
  }
  assert.equal(proof.status,'accepted');
});

test('an unsynced queue cannot override a dispute, changed address or new clearance rule',()=>{
  const queued={...ready,status:'queued',documentIds:pages.map(d=>d.id),requestId:'local'};
  for(const patch of [{status:'review'},{recipient:'changed@example.test'},{cc:'changed@example.test'}]){
    assert.equal(reconcilePickupMail(null,queued,{...ready,...patch}).status,'review');
  }
  const held=reconcilePickupMail(null,queued,{...ready,awaitBrokerOk:true});
  assert.equal(held.status,'queued');assert.equal(held.requestId,'local');assert.equal(held.awaitBrokerOk,true);
});

test('resuming a multipart send uses the original server order while keeping phone upload IDs',async()=>{
  const scans=Array.from({length:26},(_,n)=>Object.freeze({...pages[0],id:'phone-'+n,localId:'phone-'+n,
    workflowRequestId:'phone-'+n,serverId:'original-'+n,pendingSync:false,localOnly:false}));
  const documentIds=scans.map(file=>file.serverId);
  const review={...ready,status:'retry',source:'app',documentIds,parts:2,sentParts:1};
  const packet=selectedPacket([pages[0],...scans.toReversed()],new Set(['phone-1']),documentIds);
  assert.equal(packet.issue,'');
  assert.deepEqual(packet.files,scans);
  const calls=[];
  const client={rpc:async()=>({data:review}),functions:{invoke:async(name,{body})=>{
    calls.push(body.documentIds);
    return {data:{...review,status:'accepted',sentParts:2}};
  }}};
  assert.equal((await submit(client,packet.files,review)).status,'accepted');
  assert.deepEqual(calls,[documentIds]);
  const logical=scans.map(file=>file.id);
  assert.deepEqual(selectedPacket(scans,new Set(),logical).files,scans);
  assert.equal(pickupReceiptCoverage(scans,{status:'queued',documentIds:logical}).complete,true);
  const receipt={...review,status:'accepted',sentParts:2,documentIds:logical,serverDocumentIds:documentIds};
  assert.equal(pickupReceiptCoverage(scans,receipt).complete,true);
  assert.equal(pickupReceiptCoverage(documentIds.map(id=>({id})),receipt).complete,true);
});

test('ambiguous server aliases and pending uploads cannot substitute for a frozen original',async()=>{
  const first={...pages[0],id:'phone-1',serverId:'server-1'},second={...pages[1],id:'phone-2',serverId:'server-1'};
  const proof=accepted([{id:'server-1'}]);
  const {client,calls}=fixture();
  for(const docs of [[first,second],[first,{...second,id:'server-1',serverId:'server-2'}],
      [{...first,pendingSync:true}],[{...first,localOnly:true}]]){
    assert.ok(selectedPacket(docs,new Set(),proof.documentIds).issue);
    assert.equal(pickupReceiptCoverage(docs,proof).complete,false);
  }
  for(const docs of [[first,second],[first,{...second,id:'server-1',serverId:'server-2'}],
      [{...first,pendingSync:true}],[{...first,localId:first.id,serverId:null}]]){
    assert.equal((await submit(client,docs)).status,'review');
  }
  assert.equal(calls.length,0);
  assert.ok(selectedPacket([first,second],new Set(),['phone-1']).issue);
  assert.ok(selectedPacket([first],new Set(),['phone-1','server-1']).issue);
  for(const aliases of [['server-1','server-1'],['server-2','server-1'],['server-1',null],['server-1','phone-1']]){
    const docs=[first,{...second,serverId:'server-2'}];
    assert.equal(pickupReceiptCoverage(docs,{...accepted(docs),serverDocumentIds:aliases}).complete,false);
  }
});

test('incomplete pickup progress holds the receipt even after both counters are lost',async()=>{
  const many=Array.from({length:26},(_,n)=>({...pages[0],id:'sheet-'+n}));
  const large=pages.slice(0,2).map(doc=>({...doc,byte_size:10_000_000}));
  for(const files of [many,large]){
    for(const patch of [{parts:undefined,sentParts:undefined},{parts:1,sentParts:1}]){
      const receipt={...accepted(files),source:'app',...patch};
      const {client,calls}=fixture(receipt);
      assert.equal(pickupReceiptCoverage(files,receipt).complete,false);
      assert.equal(pickupReceiptSelection(files,receipt),null);
      assert.equal((await submit(client,files)).status,'review');
      assert.equal(calls.length,0);
    }
    assert.equal(pickupReceiptCoverage(files,{...accepted(files),parts:2,sentParts:2}).complete,true);
  }
  const single={...ready,status:'accepted',documentIds:[pages[0].id]};
  assert.equal(pickupReceiptCoverage([pages[0]],single).complete,false);
  for(const source of ['manual','legacy']){
    assert.equal(pickupReceiptCoverage([pages[0]],{...single,source}).complete,true);
    assert.equal(pickupReceiptCoverage(pages,{...single,source,documentIds:pages.map(doc=>doc.id)}).complete,false);
  }
});

test('a resumed legacy packet cannot shrink to one part after the final response is lost',async()=>{
  const files=pages.slice(0,2).map(doc=>({...doc,byte_size:2_000_000}));
  const receipt=accepted(files);
  const original={...receipt,status:'retry',parts:2,sentParts:1};
  const {client,calls}=fixture(receipt);
  assert.equal((await submit(client,files,original)).status,'review');
  assert.equal(calls.length,0);
  client.functions.invoke=async()=>{calls.push('attempt');throw Error('Connection lost');};
  assert.equal((await submitPickup(client,'load','pickup',original,files)).status,'review');
  assert.equal(calls.length,1);
  client.rpc=async()=>({data:{...receipt,parts:2,sentParts:2}});
  assert.equal((await submit(client,files,original)).status,'accepted');
  assert.equal(calls.length,1);
  assert.equal(pickupReceiptCoverage(files,{...receipt,count:3}).complete,false);
});
