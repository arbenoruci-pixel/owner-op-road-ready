import test from 'node:test';
import assert from 'node:assert/strict';
import {getCompanyScan,saveCompanyScan,MAX_SCAN_BYTES} from '../../app/operator/companyScanStore.js';

const source={id:'signed-delivery'};
const original=new File(['original image'],'Received.jpg',{type:'image/jpeg'});
const correction=new File(['%PDF-1.7\n',Buffer.alloc(393216*2,0xab),'%%EOF'],'Received.pdf',{type:'application/pdf'});

test('office uploads all chunks and reopens the exact copy, then explicitly restores the original',async()=>{
  let revision=0,meta={revision,corrected:false},chunks=[],upload;
  const client={rpc:async(method,args)=>{
    assert.equal(args.p_document_id,source.id);
    if(method==='rr_company_scan_read'){
      if(args.p_index===undefined)return {data:meta};
      assert.equal(args.p_revision,revision);
      return {data:{body:chunks[args.p_index]}};
    }
    assert.equal(method,'rr_company_scan_write');
    assert.equal(args.p_revision,revision);
    if(args.p_restore){
      assert.deepEqual(Object.keys(args).sort(),['p_document_id','p_restore','p_revision']);
      meta={revision:++revision,corrected:false};
      return {data:revision};
    }
    assert.match(args.p_sha256,/^[0-9a-f]{64}$/);
    assert.equal(args.p_bytes,correction.size);
    upload??=args.p_upload_id;
    assert.equal(upload,args.p_upload_id);
    assert.equal(args.p_index,chunks.length);
    assert.ok(args.p_body.length<=524288);
    chunks.push(args.p_body);
    if(chunks.length===3)meta={revision:++revision,corrected:true,bytes:args.p_bytes,sha256:args.p_sha256};
    return {data:revision};
  }};
  assert.deepEqual(await getCompanyScan(client,source,original),{file:original,revision:0,corrected:false});
  assert.equal(await saveCompanyScan(client,source,0,correction),1);
  const current=await getCompanyScan(client,source,original);
  assert.equal(current.file.name,'Received.pdf');
  assert.equal(current.file.type,'application/pdf');
  assert.equal(current.revision,1);
  assert.ok(current.corrected);
  assert.deepEqual(await current.file.arrayBuffer(),await correction.arrayBuffer());
  chunks[0]='AAAA'+chunks[0].slice(4);
  await assert.rejects(getCompanyScan(client,source,original),/verify/);
  chunks.pop();
  await assert.rejects(getCompanyScan(client,source,original),/verify/);
  assert.equal(await saveCompanyScan(client,source,1,null),2);
  assert.deepEqual(await getCompanyScan(client,source,original),{file:original,revision:2,corrected:false});
  assert.equal(await original.text(),'original image');
});

test('reject malformed metadata and never silently substitute the original',async()=>{
  for(const data of [null,{},[],{revision:'1',corrected:false},{revision:-1,corrected:false},
    {revision:3,corrected:false,bytes:1024},{revision:1,corrected:true,bytes:1,sha256:null},
    {revision:2,corrected:true,bytes:MAX_SCAN_BYTES+1,sha256:'b'.repeat(64)}]){
    await assert.rejects(getCompanyScan({rpc:async()=>({data})},source,original),/verify/);
  }
});

test('stale or denied edits cannot advance the local revision or trigger an automatic retry',async()=>{
  for(const [code,msg] of [['40001',/changed/],['42501',/access/],['57014',/confirm the upload/]]){
    let calls=0;
    await assert.rejects(saveCompanyScan({rpc:async()=>{calls++;return {error:{code}};}},source,1,correction),msg);
    assert.equal(calls,1);
  }
  await assert.rejects(saveCompanyScan({rpc:async()=>({data:3})},source,1,null),/changed/);
});

test('validate the PDF and require an explicit restore before contacting storage',async()=>{
  let calls=0;
  const client={rpc:async()=>{calls++;return {data:null};}};
  for(const file of [undefined,original,new Blob([],{type:'application/pdf'}),{type:'application/pdf',size:MAX_SCAN_BYTES+1}]){
    await assert.rejects(saveCompanyScan(client,source,2,file),/Choose a PDF/);
  }
  await assert.rejects(saveCompanyScan(client,source,0,null),/changed/);
  await assert.rejects(saveCompanyScan(client,source,NaN,correction),/changed/);
  await assert.rejects(getCompanyScan(client,{},original),/Choose a load document/);
  assert.equal(calls,0);
});
