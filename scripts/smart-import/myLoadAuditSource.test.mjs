import test from 'node:test';
import assert from 'node:assert/strict';
import {loadOwnerMyLoadAuditSource,readMyLoadAuditOriginal,listLearningSamples} from './myLoadAuditSource.js';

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
  const calls=[],queries=[],routes=new Map();
  const client={rpc:async(name,{p_load_id})=>{
    assert.equal(name,'rr_lease_driver_route');
    calls.push('route:'+p_load_id);
    return {data:routes.get(p_load_id)};
  },auth:{getSession:async()=>({data:{session:{user:{id:session}}}})},from(table){
    calls.push(table);
    let items=rows[table], size=Infinity;
    const get=(row,key)=>key.split('.').reduce((value,k)=>value?.[k],row);
    const trace={table,sort:[]};queries.push(trace);
    const q={select(fields){
        trace.fields=fields;
        if(fields.includes('rr_lease_loads!rr_lease_documents_load_id_fkey!inner(')){
          items=items.map(row=>({...row,rr_lease_loads:rows.rr_lease_loads.find(load=>load.id===row.load_id)}));
        }
        return q;
      },eq(key,value){items=items.filter(row=>get(row,key)===value);return q;},
      is(key,value){return q.eq(key,value);},
      or(expression){
        assert.equal(expression,'kind.eq.bol,and(kind.eq.pod,is_current.eq.true)');
        items=items.filter(row=>row.kind==='bol'||(row.kind==='pod'&&row.is_current===true));
        return q;
      },
      in(key,values){items=items.filter(row=>values.includes(get(row,key)));return q;},
      gt(key,value){items=items.filter(row=>row[key]>value);return q;},
      limit(value){trace.limit=size=value;return q;},order(key,{ascending=true}={}){
        trace.sort.push({key,ascending});
        if(trace.sort.length===1)items=[...items].sort((a,b)=>(ascending?1:-1)*a[key].localeCompare(b[key]));
        return q;
      },
      maybeSingle(){return Promise.resolve({data:items[0]||null});},
      then(ok,fail){return Promise.resolve({data:items.slice(0,size)}).then(ok,fail);}
    };return q;
  }};
  return {rows,calls,queries,routes,switchAccount:()=>{account='other';},signOut:()=>{session='other';},replaceDevice:()=>{device='phone:2';},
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

const owner={accountId:'owner'};
function learningFixture() {
  const f=fixture();
  for(const operator of f.rows.rr_lease_operators)operator.company_archived_at=null;
  for(const load of f.rows.rr_lease_loads)Object.assign(load,{status:'delivered',cancelled_at:null,load_type:'FREIGHT'});
  const docs=f.rows.rr_lease_documents;
  Object.assign(docs[0],{is_current:false,mime_type:'image/jpeg',byte_size:128});
  docs.push({...docs[0],id:'pod',kind:'pod',is_current:true,mime_type:'application/pdf',sha256:'b'.repeat(64)});
  f.routes.set('a',[{kind:'pickup',bolFiles:[{id:'d',original:true,name:'private'}]}]);
  return f;
}

test('learning uses only effective BOL and current POD, returning minimal original descriptors',async()=>{
  const f=learningFixture(), [bol]=f.rows.rr_lease_documents;
  for(const [i,change] of [
    {load_id:'b'},{load_id:'c'},{kind:'invoice'},{is_ready:false},{is_current:true},{kind:'pod',is_current:false},
    {mime_type:'image/heic'},{byte_size:0},{sha256:'bad'},{revision:0},
  ].entries())f.rows.rr_lease_documents.push({...bol,id:'x'+i,sha256:String(i).repeat(64),...change});
  f.rows.rr_lease_documents.push({...bol,id:'copy',kind:'pod',is_current:true,sha256:'b'.repeat(64)});
  const samples=await listLearningSamples(owner,f.deps);
  assert.deepEqual(samples,[
    {id:'d',loadId:'a',kind:'bol',sha256:'a'.repeat(64),revision:2,mimeType:'image/jpeg',byteSize:128},
    {id:'pod',loadId:'a',kind:'pod',sha256:'b'.repeat(64),revision:2,mimeType:'application/pdf',byteSize:128},
  ]);
  assert.deepEqual(f.calls,['rr_lease_operators','rr_lease_documents','route:a']);
  assert.doesNotMatch(f.queries[1].fields,/file_name|storage|address|broker|steps/);
  for(const document of samples){
    const result=await readMyLoadAuditOriginal({...owner,document,learning:true},{...f.deps,download:(_,row)=>new Blob([row.id])});
    assert.equal(await result.text(),document.id);
  }
});

test('learning has one bounded newest-first query and refuses stale owners or devices',async()=>{
  const f=learningFixture(), docs=f.rows.rr_lease_documents;
  for(let i=1;i<=80;i++)docs.push({...docs[3],id:'pod'+i,sha256:i.toString(16).padStart(64,'0'),
    created_at:new Date(Date.UTC(2026,10,i)).toISOString()});
  const samples=await listLearningSamples(owner,f.deps);
  assert.equal(samples.length,30);assert.equal(samples[0].id,'pod80');assert.equal(samples.at(-1).id,'pod51');
  assert.equal(f.queries[1].limit,30);
  assert.deepEqual(f.queries[1].sort,[{key:'created_at',ascending:false},{key:'id',ascending:false}]);
  assert.deepEqual(f.calls,['rr_lease_operators','rr_lease_documents']);
  for(const action of ['replaceDevice','switchAccount','signOut']){
    const g=learningFixture(), client=g.deps.getClient(), route=client.rpc;
    client.rpc=async(...args)=>{g[action]();return route(...args);};
    assert.deepEqual(await listLearningSamples(owner,g.deps),[]);
  }
  const g=learningFixture();
  assert.deepEqual(await listLearningSamples(owner,{...g.deps,getDevice:()=>null}),[]);
  assert.deepEqual(g.calls,[]);
});

test('learning excludes archived, non-freight, cancelled and test loads, and rechecks each original',async()=>{
  for(const patch of [{status:'cancelled'},{status:'staging'},{cancelled_at:'2026-12-10'},
    {load_type:'TRAINING'},{load_number:'RR-POD-TEST-5'},{load_number:'QA-5'}]){
    const f=learningFixture();
    Object.assign(f.rows.rr_lease_loads[0],patch);
    assert.deepEqual(await listLearningSamples(owner,f.deps),[]);
    assert.ok(!f.calls.some(name=>name.startsWith('route:')));
  }
  const f=learningFixture();
  f.rows.rr_lease_operators[0].company_archived_at='2026-12-15';
  assert.deepEqual(await listLearningSamples(owner,f.deps),[]);
  const g=learningFixture(), samples=await listLearningSamples(owner,g.deps);
  let reads=0;
  const deps={...g.deps,download:()=>{reads++;return new Blob();}};
  g.routes.set('a',[{kind:'pickup',bolFiles:[{id:'d',original:true,rejected:true}]}]);
  g.rows.rr_lease_documents[3].is_current=false;
  for(const document of samples)await assert.rejects(readMyLoadAuditOriginal({...owner,document,learning:true},deps),/unavailable/);
  assert.equal(reads,0);
  assert.deepEqual(await listLearningSamples(owner,g.deps),[]);
});

test('background polling defers stop RPCs to the single requested BOL and rejects reclassification',async()=>{
  const f=learningFixture();
  f.routes.clear();
  const [bol,pod]=await listLearningSamples({...owner,deferPickupCheck:true},f.deps);
  assert.deepEqual(f.calls,['rr_lease_operators','rr_lease_documents']);
  assert.equal(bol.kind,'bol');
  let reads=0;
  const deps={...f.deps,download:()=>{reads++;return new Blob();}};
  await readMyLoadAuditOriginal({...owner,document:pod,learning:true},deps);
  assert.equal(f.calls.filter(name=>name.startsWith('route:')).length,0);
  await assert.rejects(readMyLoadAuditOriginal({...owner,document:bol,learning:true},deps),/unavailable/);
  assert.equal(f.calls.filter(name=>name.startsWith('route:')).length,1);
  assert.equal(reads,1);
});
