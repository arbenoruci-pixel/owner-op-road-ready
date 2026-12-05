import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTruckAuditInventory,emptyTruckAuditArchive,auditScopeKey} from './truckAuditInventory.js';
import {readTruckAuditArchive,saveTruckAuditProfile,assignTruckAuditLoad,saveTruckAuditEvidence,saveTruckAuditReview,openTruckAuditEvidence} from './truckAuditData.js';

const scope={accountId:'owner',driverId:'driver',truck:'228',quarter:'2026-Q4'};
function fixture() {
  function table(pk) {
    const records=new Map();
    return {records,get:async id=>records.get(id),delete:async id=>records.delete(id),add:async r=>{if(records.has(r[pk]))throw Error('Duplicate key'); records.set(r[pk],r);},
      where:key=>({anyOf:values=>({primaryKeys:async()=>[...records].filter(([,r])=>values.includes(r[key])).map(([id])=>id)}),startsWith:prefix=>({toArray:async()=>[...records.values()].filter(r=>r[key].startsWith(prefix))}),equals:value=>({first:async()=>[...records.values()].find(r=>r[key]===value)})})};
  }
  const db={documents_local:table('local_id'),document_blobs:table('local_blob_id'),document_links_local:table('local_id'),transaction:async(...args)=>args.at(-1)()};
  return {db,account:()=>scope.accountId,notify(){}};
}
test('separate current-account business and MyLoad identities; link originals conservatively; keep undated and undecided assignments',()=>{
  const src={
    ...scope,business:{loads:[
      {id:'same-ref',loadNo:'101',truck:'228',pickupDate:'2026-09-30',deliveryDate:'2026-10-01'},
      {id:'a',loadNo:'DUP',truck:'228',pickupDate:'2026-10-04'},
      {id:'b',loadNo:'DUP',truck:'529',pickupDate:'2026-10-06'},
      {id:'undated',loadNo:'OLD'},{id:'qa',loadNo:'RR-POD-LIVE-QA-1126'},
      {id:'other',loadNo:'SECRET',workspaceId:'other',truck:'228',date:'2026-10-01'},
    ],documents:[{id:'d',client_document_id:'c',loadId:'a',loadNo:'DUP'}]},
    documents:[{local_id:'local',client_document_id:'c',loadId:'a'}, {local_id:'ambiguous',load_no:'DUP'}, {id:'new',load_no:'101'}],
    myLoad:{status:'loaded',loads:[{id:'101',loadNo:'101',truck:'228',ownershipVerified:false,pickup:'2026-10-10'}]}
  };
  const first=buildTruckAuditInventory(src);
  assert.deepEqual(first.loads.map(x=>x.id),['roadready:same-ref','roadready:a']);
  assert.equal(first.loads[1].documents.length,1);
  assert.equal(first.loads[0].documents[0].id,'new');
  assert.deepEqual(first.unassigned.map(x=>x.id),['myload:101']);
  assert.deepEqual(first.undated.map(x=>x.id),['roadready:undated']);
  assert.equal(first.allLoads.length,5);
  const archive={...emptyTruckAuditArchive(),accountId:'owner',assignments:{'myload:101':{truck:'228',driverId:'driver'}}};
  assert.equal(buildTruckAuditInventory({...src,archive}).loads.length,3);
  assert.equal(buildTruckAuditInventory({...src,archive,driverId:'someone-else'}).allLoads.some(r=>r.id==='myload:101'),false);
  assert.equal(buildTruckAuditInventory({...src,accountId:''}).allLoads.length,0);
  assert.equal(buildTruckAuditInventory({...src,myLoad:{status:'unavailable',loads:[{id:'unexpected'}]}}).allLoads.some(r=>r.id==='myload:unexpected'),false);
});
test('only matching dated log records attribute a truck; profile guesses and ambiguous units do not',()=>{
  const state={activeDriverId:'driver',driver:{truck:'NEW'},formByDay:{'2026-10-01':{truck:'228',loadNo:'A'},'2026-10-03':{truck:'228',loadNo:'B'},'2026-10-04':{truck:'529',loadNo:'B'}},eventsByDay:{'2026-10-01':[{status:'D'}]}};
  const loads=['A','B','C'].map(id=>({id,loadNo:id,pickupDate:'2026-10-01',deliveryDate:'2026-10-10'}));
  const snap=JSON.stringify(state);
  const inventory=buildTruckAuditInventory({...scope,state,business:{loads}});
  assert.deepEqual(inventory.loads.map(r=>r.id),['roadready:A']);
  assert.equal(inventory.loads[0].assignmentSource,'Dated log and load reference');
  assert.deepEqual(inventory.unassigned.map(r=>r.id),['roadready:B','roadready:C']);
  assert.ok(inventory.ruleEvidence.some(r=>r.ruleId==='dot-rods' && r.status==='partial'));
  assert.equal(JSON.stringify(state),snap);
});
test('originals idempotently stored, byte checked on read and review, and scoped to exact account, rule, quarter, driver and unit',async()=>{
  const deps=fixture(), input={...scope,ruleId:'ifta-fuel',file:new File(['source bytes'],'source.csv',{type:'text/csv'}),periodStart:'2026-10-01',periodEnd:'2026-10-31'};
  const doc=await saveTruckAuditEvidence(input,deps), again=await saveTruckAuditEvidence({...input,file:new File(['source bytes'],'renamed.csv',{type:'text/csv'})},deps);
  assert.equal(again.id,doc.id);assert.equal(again.name,'source.csv');
  const second=await saveTruckAuditEvidence({...input,ruleId:'dot-support'},deps);
  assert.notEqual(second.id,doc.id);assert.equal(deps.db.document_blobs.records.size,1);
  const saved=await openTruckAuditEvidence({accountId:'owner',id:doc.id},deps);
  assert.equal(await saved.text(),'source bytes');
  const review={status:'verified',sourceRef:doc.id,periodStart:'2026-10-01',periodEnd:'2026-10-31',note:'Checked'};
  await saveTruckAuditReview({...input,review},deps);
  await assert.rejects(saveTruckAuditReview({...input,review:{...review,periodEnd:'2026-12-31'}},deps),/verified dates/);
  await assert.rejects(saveTruckAuditReview({...input,driverId:'other driver',review},deps),/another review/);
  await assert.rejects(saveTruckAuditReview({...input,ruleId:'dot-support',review},deps),/another review/);
  await assert.rejects(readTruckAuditArchive({accountId:'other'},deps),/account/);
  const archive=await readTruckAuditArchive({accountId:scope.accountId},deps);
  assert.equal(buildTruckAuditInventory({...scope,archive}).evidence.length,2);
  assert.equal(buildTruckAuditInventory({...scope,archive,truck:'999'}).evidence.length,0);
  const row=[...deps.db.document_blobs.records.values()][0];
  row.blob=new Blob(['changed data']);
  await assert.rejects(saveTruckAuditReview({...input,review},deps),/fingerprint/);
  assert.equal(buildTruckAuditInventory({...scope,archive:await readTruckAuditArchive({accountId:'owner'},deps)}).reviews['ifta-fuel'].status,'partial');
});
test('review state preserves other intervals, updated profiles respect exact scope, and assignments survive reload',async()=>{
  const deps=fixture(), input={...scope,ruleId:'dot-rods'};
  for (const [start,end,status] of [['2026-10-01','2026-10-08','missing'],['2026-11-01','2026-11-08','partial'],['2026-10-01','2026-10-08','partial']]) {
    await saveTruckAuditReview({...input,review:{status,periodStart:start,periodEnd:end,note:'Reviewed source'}},deps);
    await new Promise(resolve=>setTimeout(resolve,2));
  }
  await saveTruckAuditProfile({...scope,profile:{eldExempt:true}},deps);
  await assignTruckAuditLoad({...scope,loadId:'roadready:A'},deps);
  const archive=await readTruckAuditArchive({accountId:'owner'},deps);
  const inventory=buildTruckAuditInventory({...scope,archive,business:{loads:[{id:'A',loadNo:'X',date:'2026-12-01'}]}});
  assert.equal(inventory.loads[0].truck,'228');
  assert.equal(inventory.profile.eldExempt,true);
  assert.equal(inventory.ruleEvidence.length,2);assert.ok(inventory.ruleEvidence.every(r=>r.status==='partial'));
  assert.equal(Object.keys(archive.factsByPeriod[auditScopeKey('228',scope.quarter,scope.driverId)]).length,1);
  assert.deepEqual(buildTruckAuditInventory({...scope,archive,quarter:'2026-Q1'}).profile,{});
});

test('lost local original reopens evidence review until an exact account copy is retrieved',async()=>{
  const deps=fixture(), input={...scope,ruleId:'ifta-fuel',file:new File(['original bytes'],'fuel.csv',{type:'text/csv'})};
  const doc=await saveTruckAuditEvidence(input,deps), review={status:'verified',sourceRef:doc.id,periodStart:'2026-10-01',periodEnd:'2026-12-31'};
  await saveTruckAuditReview({...input,review},deps);
  deps.db.document_blobs.records.clear();
  const read=async()=>buildTruckAuditInventory({...scope,archive:await readTruckAuditArchive(scope,deps)}).reviews['ifta-fuel'].status;
  assert.equal(await read(),'partial');
  await assert.rejects(openTruckAuditEvidence({accountId:'owner',id:doc.id},{...deps,cloudOriginal:async()=>({blob:new Blob(['wrong bytes'])})}),/fingerprint/);
  assert.equal((await openTruckAuditEvidence({accountId:'owner',id:doc.id},{...deps,cloudOriginal:async()=>({blob:input.file})})).size,input.file.size);
  assert.equal(await read(),'verified');
});
