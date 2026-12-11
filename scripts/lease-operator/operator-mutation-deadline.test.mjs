import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {filePickupAttachment} from '../../app/operator/pickupBol.js';
import {requestWithDeadline} from '../../app/operator/operatorRequestDeadline.js';
import {readLoadStartStatus,startVerifiedLoad} from '../../app/operator/startLoadRequest.js';

test('a stalled pickup upload aborts and manual retry keeps its exact bytes and request ID',async()=>{
  const bytes=Buffer.from('%PDF-1.4\nSaved original BOL\n%%EOF');
  const file=new File([bytes],'original.pdf',{type:'application/pdf'}),calls=[];
  const digest=createHash('sha256').update(bytes).digest('hex');
  let interrupted,release;
  const client={rpc(name,args){
    calls.push({name,args});
    if(calls.length===1)return {abortSignal(signal){interrupted=signal;return new Promise(resolve=>{release=resolve;});}};
    return Promise.resolve({data:{id:'document-1',load_id:'load-1',kind:'bol',attachment_kind:'bol',sha256:digest}});
  }};
  await assert.rejects(filePickupAttachment(client,'load-1','pickup-1',file,'stable-request','bol',false,{timeoutMs:15}),/Upload status is not confirmed/);
  assert.equal(interrupted.aborted,true);
  assert.equal(calls.length,1,'an uncertain response cannot trigger an automatic mutation retry');
  release({data:{id:'late-confirmation'}});
  await Promise.resolve();
  assert.equal(calls.length,1);
  const confirmed=await filePickupAttachment(client,'load-1','pickup-1',file,'stable-request','bol',false,{timeoutMs:100});
  assert.equal(confirmed.id,'document-1');
  assert.deepEqual(calls[1],calls[0]);
  assert.equal(calls[1].args.p_base64,bytes.toString('base64'));
});

test('a request canceled before it starts sends no mutation',async()=>{
  const controller=new AbortController();controller.abort();let sent=0;
  await assert.rejects(requestWithDeadline(()=>{sent++;},{signal:controller.signal,timeoutMs:20}),/not confirmed/);
  assert.equal(sent,0);
});

test('an unconfirmed start is checked before another write, including after dialog reopen',async()=>{
  let writes=0,status=false,signal;
  const checkStatus=async()=>status;
  const activate=next=>{writes++;signal=next;return new Promise(()=>{});};
  await assert.rejects(startVerifiedLoad({checkStatus,activate,timeoutMs:15}),/Start status is not confirmed/);
  assert.equal(signal.aborted,true);assert.equal(writes,1);
  status=true;
  assert.equal(await startVerifiedLoad({checkStatus,activate,timeoutMs:15}),true);
  assert.equal(writes,1,'a later confirmed assignment cannot resend Start');
});

test('unavailable or invalid load status cannot start a load',async()=>{
  let writes=0,signal;
  await assert.rejects(startVerifiedLoad({checkStatus:next=>{signal=next;return new Promise(()=>{});},activate:()=>{writes++;},checkTimeoutMs:15}),/current load status/);
  assert.equal(signal.aborted,true);assert.equal(writes,0);
  await assert.rejects(startVerifiedLoad({checkStatus:async()=>null,activate:()=>{writes++;}}),/current load status/);
  assert.equal(writes,0);
});

test('a confirmed staging status permits only the driver-requested Start',async()=>{
  let checks=0,writes=0;
  const checkStatus=async()=>{checks++;return false;};
  assert.equal(await readLoadStartStatus(checkStatus),false);
  assert.equal(writes,0,'checking staging never writes');
  assert.equal(await startVerifiedLoad({checkStatus,activate:async()=>{writes++;}}),true);
  assert.equal(checks,2);assert.equal(writes,1);
});
