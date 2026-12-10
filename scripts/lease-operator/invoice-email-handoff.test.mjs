import test from 'node:test';
import assert from 'node:assert/strict';
import {canShareInvoiceFile,invoiceEmailCheckMs,invoiceEmailCheckValid,invoiceEmailLink,invoiceEmailBody,openInvoiceEmail} from '../../app/operator/invoiceEmailHandoff.js';

const file=new File(['%PDF-1.7\nFixture invoice, original rate confirmation and all signed PODs\n%%EOF'],'NEX-FIX-1.pdf',{type:'application/pdf'});
const packet={file,recipient:'billing@example.test',subject:'Invoice NEX-FIX-1 · Load FIX-1'};

test('final tap shares the exact complete PDF synchronously without a send operation',async()=>{
  const calls=[],nav={canShare:data=>data.files.length===1&&data.files[0]===file,
    share:data=>{calls.push(data);return Promise.resolve();}};
  const result=openInvoiceEmail(packet,{checkedUntil:1100,now:1000,nav});
  assert.equal(calls.length,1,'The share call happens before awaiting any work.');
  assert.deepEqual(calls[0],{files:[file],title:packet.subject,text:invoiceEmailBody});
  assert.equal(calls[0].files[0],file,'No re-rendered, compressed or omitted attachment replaces the reviewed packet.');
  await result;
  assert.equal(calls.length,1);
});

test('expired or unbounded document checks never open a share target',()=>{
  let calls=0;
  const nav={canShare:()=>true,share:()=>{calls++;return Promise.resolve();}};
  for(const checkedUntil of [undefined,NaN,999,1000+invoiceEmailCheckMs+1])
    assert.throws(()=>openInvoiceEmail(packet,{checkedUntil,now:1000,nav}),/review_expired/);
  assert.equal(calls,0);
});

test('reading the email instructions does not consume the final native action',async()=>{
  const checkedAt=1000,checkedUntil=checkedAt+invoiceEmailCheckMs,now=checkedAt+60000;
  const calls=[],nav={canShare:()=>true,share:data=>{calls.push(data);return Promise.resolve();}};
  assert.equal(invoiceEmailCheckValid(checkedUntil,now),true,'A minute of reading stays within the visible check window.');
  const result=openInvoiceEmail(packet,{checkedUntil,now,nav});
  assert.equal(calls.length,1,'The named action opens the native share on this tap.');
  assert.equal(calls[0].files[0],file);
  await result;
  assert.equal(invoiceEmailCheckValid(checkedUntil,checkedUntil+1),false,'Expired checks still block every native handoff.');
});

test('unsupported file sharing is detected before opening another app',()=>{
  for(const nav of [{},{share:()=>{throw Error('must not be called');},canShare:()=>false},
    {share:()=>{throw Error('must not be called');},canShare:()=>{throw Error('unsupported');}}]){
    assert.equal(canShareInvoiceFile(file,nav),false);
    assert.throws(()=>openInvoiceEmail(packet,{checkedUntil:1100,now:1000,nav}),/file_share_unavailable/);
  }
});

test('cancel or failed native handoff remains observable without a retry or sent result',async()=>{
  for(const name of ['AbortError','NotAllowedError','DataError']){
    let calls=0;
    const error=new DOMException('Fixture cancellation or failure',name);
    const nav={canShare:()=>true,share:()=>{calls++;return Promise.reject(error);}};
    await assert.rejects(openInvoiceEmail(packet,{checkedUntil:1100,now:1000,nav}),err=>err===error);
    assert.equal(calls,1);
  }
});

test('manual email fallback contains recipient, subject and body, with no attachment claim in the URL',()=>{
  const url=new URL(invoiceEmailLink(packet));
  assert.equal(url.protocol,'mailto:');
  assert.equal(url.pathname,packet.recipient);
  assert.equal(url.searchParams.get('subject'),packet.subject);
  assert.equal(url.searchParams.get('body'),invoiceEmailBody);
  assert.deepEqual([...url.searchParams.keys()],['subject','body']);
  assert.ok(!url.href.includes(file.name),'The user attaches the downloaded PDF explicitly.');
});
