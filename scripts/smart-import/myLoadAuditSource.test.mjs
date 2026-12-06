import test from 'node:test';
import assert from 'node:assert/strict';
import {loadOwnerMyLoadAuditSource,readMyLoadAuditOriginal} from './myLoadAuditSource.js';

function fixture() {
  let account='owner',session='owner',device='phone:1';
  const rows={
    rr_lease_operators:[{id:'own',workspace_kind:'carrier',carrier_user_id:'owner'},{id:'leased',workspace_kind:'leased',carrier_user_id:'owner'}],
    rr_lease_loads:[{id:'a',operator_id:'own',load_number:'42',pickup_at:'2026-10-01T03:00:00Z',pickup_timezone:'America/Chicago'},
      {id:'b',operator_id:'leased',load_number:'43'},{id:'c',operator_id:'own',load_number:'RR-POD-LIVE-QA-1126'}],
    rr_lease_documents:[{id:'d',load_id:'a',kind:'bol',file_name:'bol.pdf',is_ready:true,is_current:true,
      revision:2,sha256:'a'.repeat(64),created_at:'2026-10-01T00:34:12Z',storage_path:'private/original',storage_backend:'database'},
      {id:'e',load_id:'a',kind:'pod',is_ready:false,is_current:false},{id:'f',load_id:'b',kind:'pod',is_ready:true,is_current:true}]
  };
  const calls=[];
  const client={auth:{getSession:async()=>({data:{session:{user:{id:session}}}})},from(table){
    calls.push(table);
    let items=rows[table], size=Infinity;
    const q={select(){return q;},eq(key,value){items=items.filter(row=>row[key]===value);return q;},
      in(key,values){items=items.filter(row=>values.includes(row[key]));return q;},
      gt(key,value){items=items.filter(row=>row[key]>value);return q;},
      limit(value){size=value;return q;},order(key){items=[...items].sort((a,b)=>a[key].localeCompare(b[key]));return q;},
      maybeSingle(){return Promise.resolve({data:items[0]||null});},
      then(ok,fail){return Promise.resolve({data:items.slice(0,size)}).then(ok,fail);}
    };return q;
  }};
  return {rows,calls,switchAccount:()=>{account='other';},signOut:()=>{session='other';},replaceDevice:()=>{device='phone:2';},
    deps:{getClient:()=>client,activeAccount:()=>account,getDevice:()=>device}};
}
test('scope to owner workspace, remove fixtures, preserve original stop date and uncertain truck',async()=>{
  const f=fixture(), result=await loadOwnerMyLoadAuditSource({accountId:'owner'},f.deps);
  assert.equal(result.status,'loaded');assert.equal(result.loads.length,1);
  const [load]=result.loads;assert.equal(load.pickup,'2026-09-30');assert.equal(load.truck,'');
  assert.equal(load.ownershipVerified,false);assert.deepEqual(load.documents.map(d=>d.name),['bol.pdf']);
});
test('read the complete inventory across page and document-query boundaries',async()=>{
  const f=fixture();
  for (let index=0;index<172;index++){
    const id='u'+String(index).padStart(3,'0');
    f.rows.rr_lease_loads.push({id,operator_id:'own',load_number:id});
    f.rows.rr_lease_documents.push({id:'doc'+id,load_id:id,kind:'bol',is_current:true,is_ready:true});
  }
  const {loads}=await loadOwnerMyLoadAuditSource({accountId:'owner'},f.deps);
  assert.equal(loads.length,173);assert.equal(loads.at(-1).documents.length,1);
});
test('account changed and transport failure cannot be mistaken for zero owner activity',async()=>{
  const f=fixture();f.switchAccount();
  assert.equal((await loadOwnerMyLoadAuditSource({accountId:'owner'},f.deps)).status,'unlinked');
  assert.deepEqual(f.calls,[]);
  const failed=await loadOwnerMyLoadAuditSource({accountId:'other'},{...f.deps,getClient:()=>{throw Error('offline');}});
  assert.equal(failed.status,'unavailable');
});
test('original is looked up again under the owner and checked after the read',async()=>{
  const f=fixture(),args={accountId:'owner',document:{id:'d',loadId:'a'}};
  const download=(_,row)=>new Blob([row.file_name]);
  assert.equal(await (await readMyLoadAuditOriginal(args,{...f.deps,download})).text(),'bol.pdf');
  await assert.rejects(readMyLoadAuditOriginal({...args,document:{id:'f',loadId:'b'}},{...f.deps,download}),/unavailable/);
  await assert.rejects(readMyLoadAuditOriginal(args,{...f.deps,download(){f.switchAccount();return new Blob();}}),/unavailable/);
});

test('folders include every ready owner original and revision while audit reads only current files',async()=>{
  const f=fixture(), docs=f.rows.rr_lease_documents, latest=docs[0];
  for(const kind of ['bol','invoice','supporting','pod','ratecon']){
    docs.push({...latest,id:'previous-'+kind,kind,file_name:kind+'.pdf',revision:1,is_current:false,sha256:'b'.repeat(64)});
  }
  docs.push({...latest,id:'fixture-doc',load_id:'c'});
  const audit=await loadOwnerMyLoadAuditSource({accountId:'owner'},f.deps);
  assert.deepEqual(audit.loads[0].documents.map(d=>d.id),['d']);
  const folders=await loadOwnerMyLoadAuditSource({accountId:'owner',includeAllReady:true},f.deps);
  assert.deepEqual(folders.loads.map(l=>l.id),['a']);
  const [load]=folders.loads;
  assert.equal(load.ownershipVerified,false);
  assert.equal(load.driverId,'');
  assert.equal(load.truck,'');
  assert.deepEqual(load.documents.map(d=>d.id),['d','previous-bol','previous-invoice','previous-pod','previous-ratecon','previous-supporting']);
  for(const doc of load.documents){
    assert.equal(doc.createdAt,latest.created_at);
    assert.equal(doc.current,doc.id==='d');
    assert.equal(doc.revision,doc.current?2:1);
    assert.equal(doc.sha256,(doc.current?'a':'b').repeat(64));
    assert.ok(!Object.keys(doc).some(key=>/storage|path|chunk/i.test(key)));
    const blob=await readMyLoadAuditOriginal({accountId:'owner',document:doc},{...f.deps,download:(_,row)=>new Blob([row.id])});
    assert.equal(await blob.text(),doc.id);
  }
});

test('stale hash, revision or current flag, mismatched load and unready originals fail before download',async()=>{
  const f=fixture(), {loads}=await loadOwnerMyLoadAuditSource({accountId:'owner'},f.deps);
  const [listed]=loads[0].documents;
  let downloads=0;
  const deps={...f.deps,download:()=>{downloads++;return new Blob();}};
  for(const changed of [{sha256:'b'.repeat(64)},{sha256:'bad'},{revision:1},{current:false},
    {loadId:'b'},{id:'f'},{id:'e'},{id:'d',loadId:'c'}]){
    await assert.rejects(readMyLoadAuditOriginal({accountId:'owner',document:{...listed,...changed}},deps),/unavailable/);
  }
  assert.equal(downloads,0);
});

test('a changed sign-in or device handoff with the same local owner cannot receive an original',async()=>{
  const args={accountId:'owner',document:{id:'d',loadId:'a'}};
  for(const change of ['signOut','replaceDevice']){
    const f=fixture();
    await assert.rejects(readMyLoadAuditOriginal(args,{...f.deps,download(){f[change]();return new Blob(['original']);}}),/unavailable/);
  }
  const f=fixture();
  await assert.rejects(readMyLoadAuditOriginal(args,{...f.deps,getDevice:()=>null}),/unavailable/);
  f.signOut();
  const folders=await loadOwnerMyLoadAuditSource({accountId:'owner',includeAllReady:true},f.deps);
  assert.equal(folders.status,'unlinked');
  assert.deepEqual(folders.loads,[]);
  assert.deepEqual(f.calls,[]);
});
