import test from 'node:test';
import assert from 'node:assert/strict';
import {loadOwnerMyLoadAuditSource,readMyLoadAuditOriginal} from './myLoadAuditSource.js';

function fixture() {
  let account='owner';
  const rows={
    rr_lease_operators:[{id:'own',workspace_kind:'carrier',carrier_user_id:'owner'},{id:'leased',workspace_kind:'leased',carrier_user_id:'owner'}],
    rr_lease_loads:[{id:'a',operator_id:'own',load_number:'42',pickup_at:'2026-10-01T03:00:00Z',pickup_timezone:'America/Chicago'},
      {id:'b',operator_id:'leased',load_number:'43'},{id:'c',operator_id:'own',load_number:'RR-POD-LIVE-QA-1126'}],
    rr_lease_documents:[{id:'d',load_id:'a',kind:'bol',file_name:'bol.pdf',is_ready:true,is_current:true},
      {id:'e',load_id:'a',kind:'pod',is_ready:false,is_current:false},{id:'f',load_id:'b',kind:'pod',is_ready:true,is_current:true}]
  };
  const calls=[];
  const client={auth:{getSession:async()=>({data:{session:{user:{id:account}}}})},from(table){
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
  return {rows,calls,switchAccount:()=>{account='other';},deps:{getClient:()=>client,activeAccount:()=>account}};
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
