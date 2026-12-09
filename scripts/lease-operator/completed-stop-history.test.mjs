import test from 'node:test';
import assert from 'node:assert/strict';
import {completedStopEvents, completedStopFiles} from '../../app/operator/completedStopHistory.js';

const load = {id:'load-a'};
const pick = {kind:'pickup',key:'one',number:1};
const drop = {kind:'delivery',key:'two',number:1};
const otherDrop = {kind:'delivery',key:'three',number:2};
const t = hour=>'2026-12-04T'+hour+':00:00Z';
const doc = (id, kind, loadId='load-a')=>({id,kind,load_id:loadId,is_ready:true,file_name:id+'.pdf'});
const receipt = (id,kind='pod')=>({documentId:id,stopKey:'two',kind,status:'accepted',at:t('15')});

test('legacy load-wide receipts attach to a single delivery and never fill each drop',()=>{
  const item={...load,final_pod_id:'approved'};
  const docs=[doc('approved','pod'),doc('prior','pod'),doc('wrong','pod','other')];
  const reviews=[
    {load_id:load.id,document_id:'approved',review_status:'APPROVED'},
    {load_id:load.id,document_id:'prior',review_status:'REJECTED'},
    {load_id:'other',document_id:'wrong',review_status:'APPROVED'},
  ];
  const one=completedStopFiles(item,[pick,drop],drop,docs,reviews);
  assert.deepEqual(one.map(f=>[f.id,f.original,!!f.rejected]),[['approved',true,false],['prior',true,true]]);
  assert.deepEqual(completedStopFiles(item,[pick,drop,otherDrop],drop,docs,reviews),[]);
});

test('confirmed stop identity wins for multi-stop originals, restricted originals remain unavailable',()=>{
  const stop={...drop,pods:[{id:'pod',name:'addendum',original:false,attachedAt:t('14')}]};
  const docs=[doc('pod','pod'),doc('unlinked','pod'),doc('bol','bol')];
  const route=[pick,stop,otherDrop];
  const [file]=completedStopFiles(load,route,stop,docs);
  assert.deepEqual(file,{id:'pod',kind:'pod',name:'addendum',original:false,attachedAt:t('14')});
  assert.deepEqual(completedStopFiles(load,route,otherDrop,docs),[]);
  assert.deepEqual(completedStopFiles(load,[pick,{...pick,key:'another'}],pick,docs),[]);
  assert.equal(completedStopFiles(load,route,pick,docs)[0].id,'bol');
  assert.deepEqual(completedStopFiles(load,route,{...pick,bolFiles:[]},docs),[]);
});

test('history distinguishes file saved, confirmed transport submission, physical unloading, broker OK and completion',()=>{
  const stop={...drop,arrivedAt:t('10'),doneAt:t('18'),terminalProgress:{checkedInAt:t('11'),handledAt:t('12'),brokerOkAt:t('16')}};
  const files=[{id:'p',kind:'pod',name:'scan.pdf',attachedAt:t('13')}];
  const receipts=[
    receipt('p'),{...receipt('p'),status:'draft'},{...receipt('p'),stopKey:'three'},
    receipt('p','bol'),receipt('different'),{...receipt('p'),at:'invalid'},
  ];
  assert.deepEqual(completedStopEvents(stop,files,receipts).map(e=>e.label),
    ['Arrived','Checked in','Unloaded','POD saved','POD submitted to broker','Broker OK confirmed','Delivery completed']);
  assert.deepEqual(completedStopEvents({...pick,doneAt:t('18')},[],null).map(e=>e.label),['Pickup completed']);
  assert.deepEqual(completedStopEvents(drop,files,[]).map(e=>e.label),['POD saved']);
  assert.deepEqual(completedStopEvents(drop,files,[receipt('p')]).map(e=>e.label),['POD saved','POD submitted to broker']);
});

test('opening a filing rechecks released driver visibility before reading the verified original',async()=>{
  const {loadCompletedOriginal}=await import('../../app/operator/completedStopHistory.js');
  const {createHash}=await import('node:crypto');
  const bytes=Buffer.from('%PDF synthetic receipt');
  const file={id:'d',kind:'bol',original:true};
  const row={...doc('d','bol'),mime_type:'application/pdf',storage_backend:'database',
    chunk_count:1,byte_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  const conditions=[];
  let allowed=true, downloads=0;
  const query={select(){return this;},eq(k,v){conditions.push([k,v]);return this;},
    neq(k,v){conditions.push([k,'not '+v]);return this;},async maybeSingle(){return {data:allowed?row:null};}};
  const client={from(table){assert.equal(table,'rr_lease_documents');return query;},
    rpc(name,args){assert.equal(name,'rr_lease_download_chunk');assert.equal(args.p_document_id,'d');
      downloads++;return {data:bytes.toString('base64')};}};
  const result=await loadCompletedOriginal(client,load.id,file,true);
  assert.deepEqual(conditions,[['is_ready',true],['operator_visible',true],['rr_lease_loads.status','not staging'],['id','d'],['load_id',load.id],['kind','bol']]);
  assert.equal(result.blob.type,'application/pdf');
  assert.equal(await result.blob.text(),bytes.toString());
  allowed=false;
  await assert.rejects(loadCompletedOriginal(client,load.id,file,true),/unavailable/);
  await assert.rejects(loadCompletedOriginal(client,load.id,{...file,original:false},false),/unavailable/);
  assert.equal(downloads,1);
});

test('a mail composer and driver confirmation never imply verified mail transport',()=>{
  const files=[{id:'manual',kind:'bol',name:'bol.pdf',attachedAt:t('13')}];
  const stop={...pick,terminalProgress:{manuallySentDocumentId:'manual',manuallySentAt:t('14')}};
  assert.deepEqual(completedStopEvents(pick,files,[]).map(e=>e.label),['BOL saved']);
  assert.deepEqual(completedStopEvents(stop,files,[]).map(e=>e.label),
    ['BOL saved','BOL email marked sent by driver']);
});

test('a corrected BOL keeps its stop binding and downloads the unchanged supporting original',async()=>{
  const {loadCompletedOriginal}=await import('../../app/operator/completedStopHistory.js');
  const {createHash}=await import('node:crypto');
  const bytes=Buffer.from('Synthetic original photo, untouched after classification');
  const physical={...doc('corrected','supporting'),file_name:'pickup-original.jpg',mime_type:'image/jpeg',
    storage_backend:'database',chunk_count:1,byte_size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),operator_visible:true};
  const stopped={...pick,doneAt:t('18'),bolFiles:[{id:physical.id,name:physical.file_name,original:true,attachedAt:t('13')}]};
  const [file]=completedStopFiles(load,[stopped,drop],stopped,[physical]);
  assert.equal(file.kind,'bol');
  assert.equal(file.stopKey,stopped.key);
  let rows=[{...physical,kind:'bol',attachment_kind:'bol'}],downloads=0;
  const client={
    from(){throw Error('A physical kind query would hide this original');},
    async rpc(name,args){
      if(name==='rr_pickup_attachments'){
        assert.deepEqual(args,{p_load_id:load.id,p_stop_key:stopped.key});
        return {data:rows};
      }
      assert.equal(name,'rr_lease_download_chunk');
      assert.equal(args.p_document_id,physical.id);
      downloads++;
      return {data:bytes.toString('base64')};
    },
  };
  const result=await loadCompletedOriginal(client,load.id,file,true);
  assert.equal(result.name,physical.file_name);
  assert.equal(result.blob.type,physical.mime_type);
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),bytes);
  for(const patch of [{id:'other'},{load_id:'other'},{kind:'supporting',attachment_kind:'seal'},
    {attachment_kind:'cargo'},{is_ready:false},{operator_visible:false}]){
    rows=[{...physical,kind:'bol',attachment_kind:'bol',...patch}];
    await assert.rejects(loadCompletedOriginal(client,load.id,file,true),/unavailable/);
  }
  rows=[];
  await assert.rejects(loadCompletedOriginal(client,load.id,file,false),/unavailable/);
  assert.equal(downloads,1,'unavailable or reclassified originals never reach chunk retrieval');
});
