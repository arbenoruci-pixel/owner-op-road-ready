import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {podUploadMessage,uploadAssignedPod,withPodUploadDeadline} from '../../app/operator/podUpload.js';

const bytes=Buffer.from('%PDF-1.4\nExact reviewed signed POD\n%%EOF');
const receipt={documentId:'saved-pod',loadId:'load-1',stopKey:'delivery-1',review_status:'PENDING',orphan:false};

test('stalled POD upload releases after deadline and manual retry preserves the exact request, stop and original',async()=>{
  const file=new File([bytes],'signed.pdf',{type:'application/pdf'}),row={file,id:'stable-request'},client={},calls=[];
  let late,failed;
  const api=(client,path,body,headers,{signal})=>{
    calls.push({client,path,body,headers,signal});
    return calls.length===1?new Promise(resolve=>{late=resolve;}):Promise.resolve(receipt);
  };
  try {await uploadAssignedPod(api,client,row,'load-1','delivery-1',{timeoutMs:15});}
  catch(error){failed=error;}
  assert.equal(failed?.code,'OPERATOR_REQUEST_UNCONFIRMED');
  assert.match(podUploadMessage(failed),/status is not confirmed.*same upload/);
  assert.equal(calls[0].signal.aborted,true);
  assert.equal(calls.length,1,'an uncertain transport result never automatically resends');
  assert.equal(row.id,'stable-request');assert.equal(row.file,file);
  late(receipt);await Promise.resolve();
  assert.equal(calls.length,1,'a late server receipt cannot start another request');
  assert.deepEqual(await uploadAssignedPod(api,client,row,'load-1','delivery-1',{timeoutMs:100}),receipt);
  assert.deepEqual(calls[1].headers,calls[0].headers);assert.equal(calls[1].body,calls[0].body);
  assert.equal(calls[1].path,'pod/save-assigned');assert.equal(calls[1].client,client);
  assert.equal(createHash('sha256').update(Buffer.from(await calls[1].body.arrayBuffer())).digest('hex'),createHash('sha256').update(bytes).digest('hex'));
});

test('the existing expired-reservation retry still changes ID only after its persistence callback',async()=>{
  const file=new File([bytes],'signed.pdf',{type:'application/pdf'}),events=[];
  const row={file,id:'expired-request',onRequestIdChanged:async(next,previous)=>events.push({type:'persist',next,previous})};
  const api=async(client,path,body,headers,{signal})=>{
    events.push({type:'send',id:headers['X-Request-Id'],body,signal});
    if(headers['X-Request-Id']==='expired-request')throw Error('pod_upload_expired');
    return receipt;
  };
  assert.deepEqual(await uploadAssignedPod(api,{},row,'load-1','delivery-1',{timeoutMs:100}),receipt);
  assert.deepEqual(events.map(event=>event.type),['send','persist','send']);
  assert.equal(events[1].previous,'expired-request');assert.equal(events[1].next,row.id);
  assert.equal(events[2].id,row.id);assert.equal(events[2].body,file);
  assert.equal(events[0].signal,events[2].signal,'the whole existing reservation flow shares one bounded request window');
});

test('cancellation before a POD starts sends no original and keeps the retry identity',async()=>{
  const controller=new AbortController();controller.abort();let calls=0;
  const row={file:new File([bytes],'signed.pdf',{type:'application/pdf'}),id:'kept-id'};
  await assert.rejects(uploadAssignedPod(()=>{calls++;},{},row,'load-1','delivery-1',{signal:controller.signal,timeoutMs:15}),/not confirmed/);
  assert.equal(calls,0);assert.equal(row.id,'kept-id');
});

test('the scoped orphan/addendum boundary also releases when an API ignores its abort signal',async()=>{
  let signal,calls=0;
  await assert.rejects(withPodUploadDeadline(next=>{calls++;signal=next;return new Promise(()=>{});},{timeoutMs:15}),/not confirmed/);
  assert.equal(calls,1);assert.equal(signal.aborted,true);
});
