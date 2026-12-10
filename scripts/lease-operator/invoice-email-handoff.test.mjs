import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {canShareInvoiceFile,invoiceEmailCheckMs,invoiceEmailCheckValid,invoiceEmailBody,openInvoiceEmail,
  selectedInvoiceAttachments,invoiceDraftRequest,createInvoiceEmailDraft,invoiceDraftConnectUrl,
  recoverFailedInvoiceEmail} from '../../app/operator/invoiceEmailHandoff.js';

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

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function draftFixture(){
  const rows=[['invoice','invoice','Invoice'],['R1','ratecon','Rate confirmation'],['P1','pod','Signed POD 1']];
  const attachments=await Promise.all(rows.map(async([id,kind,label])=>{
    const file=new File(['%PDF-1.7\n'+label+' original bytes\n%%EOF'],id+'.pdf',{type:'application/pdf'});
    return {id,kind,label,file,sha256:hash(new Uint8Array(await file.arrayBuffer()))};
  }));
  return {load:{id:'L1',gross_cents:130000},draft:{officeBilling:{revision:3}},
    packet:{...packet,number:'NEX-FIX-1',date:'2026-12-10',totalCents:130000,attachments,
      sources:attachments.slice(1).map(item=>({doc:{id:item.id,sha256:item.sha256},revision:0}))},
    charges:{freightCents:130000,receipts:[]}};
}

test('native sharing passes all selected original files synchronously, including the separate rate confirmation',async()=>{
  const {packet}=await draftFixture(),calls=[];
  const nav={canShare:data=>data.files.length===3,share:data=>{calls.push(data);return Promise.resolve();}};
  const done=openInvoiceEmail(packet,{checkedUntil:1100,now:1000,nav});
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].files,packet.attachments.map(item=>item.file));
  assert.match(calls[0].text,/Rate confirmation/);
  await done;
});

test('the Outlook request carries exact selected bytes and retains the full source review manifest',async()=>{
  const f=await draftFixture();
  const body=await invoiceDraftRequest(f.load,f.draft,f.packet,f.charges,['invoice','P1']);
  assert.deepEqual(body.attachments.map(item=>item.id),['invoice','P1']);
  assert.deepEqual(body.sources.map(item=>item.id),['R1','P1']);
  assert.equal(body.revision,3);
  for(const item of body.attachments){
    const expected=f.packet.attachments.find(row=>row.id===item.id);
    const actual=Buffer.from(item.base64,'base64');
    assert.deepEqual(actual,Buffer.from(await expected.file.arrayBuffer()));
    assert.equal(item.sha256,hash(actual));
    assert.equal(item.name,expected.file.name);
    assert.equal(item.type,'application/pdf');
  }
  assert.equal(body.approved,true);
});

test('an invoice cannot be omitted and unknown or duplicate selections are rejected',async()=>{
  const f=await draftFixture();
  for(const selection of [[],['R1'],['invoice','unknown'],['invoice','invoice']])
    assert.throws(()=>selectedInvoiceAttachments(f.packet,selection),/attachment_selection/);
  f.packet.attachments[0].sha256='a'.repeat(64);
  await assert.rejects(invoiceDraftRequest(f.load,f.draft,f.packet,f.charges),/attachments_changed/);
});

test('only an Outlook link with the verified selected attachment count becomes a ready draft',async()=>{
  const f=await draftFixture(),calls=[];
  let response={status:'ready',webLink:'https://outlook.live.com/mail/0/deeplink/compose/AQFixture',attachmentCount:3};
  const client={functions:{invoke:async(name,input)=>{calls.push({name,input});return {data:response};}}};
  const actual=await createInvoiceEmailDraft(client,f.load,f.draft,f.packet,f.charges);
  assert.deepEqual(actual,response);
  assert.equal(calls[0].name,'rr-company-invoice-draft');
  assert.equal(calls[0].input.body.attachments.length,3);
  for(const wrong of [
    {...response,attachmentCount:2},
    {...response,webLink:'https://outlook.live.com.evil.example/draft'},
    {...response,webLink:'javascript:alert(1)'},
    {...response,webLink:'https://user:password@outlook.live.com/mail/draft'},
  ]){
    response=wrong;
    assert.deepEqual(await createInvoiceEmailDraft(client,f.load,f.draft,f.packet,f.charges),{status:'review'});
  }
  assert.ok(calls.every(call=>call.name==='rr-company-invoice-draft'),'No send or billing update is invoked.');
});

test('connection and ambiguous provider failures never report a draft ready or retry automatically',async()=>{
  const f=await draftFixture();
  let calls=0;
  const connect={functions:{invoke:async()=>{calls++;return {error:{context:{json:async()=>({status:'needs_connection',connectUrl:'https://wrong.example/'})}}};}}};
  assert.deepEqual(await createInvoiceEmailDraft(connect,f.load,f.draft,f.packet,f.charges),{status:'needs_connection',connectUrl:invoiceDraftConnectUrl});
  const failed={functions:{invoke:async()=>{calls++;throw Error('timeout');}}};
  assert.deepEqual(await createInvoiceEmailDraft(failed,f.load,f.draft,f.packet,f.charges),{status:'review'});
  assert.equal(calls,2);
});

test('an oversized selection is stopped before any mailbox request',async()=>{
  const f=await draftFixture();
  f.packet.attachments[0].file=new File([new Uint8Array(18*1024*1024+1)],'large.pdf',{type:'application/pdf'});
  let calls=0;
  const client={functions:{invoke:async()=>{calls++;return {data:{status:'ready'}};}}};
  await assert.rejects(createInvoiceEmailDraft(client,f.load,f.draft,f.packet,f.charges),/attachments_too_large/);
  assert.equal(calls,0);
});

test('a definite send rejection creates one unsent draft with the exact reviewed selection',async()=>{
  const f=await draftFixture(),calls=[];
  const client={functions:{invoke:async(name,input)=>{
    calls.push({name,input});
    return {data:{status:'ready',webLink:'https://outlook.live.com/mail/0/deeplink/compose/AQFixture',attachmentCount:2}};
  }}};
  const result=await recoverFailedInvoiceEmail(client,'retry',f.load,f.draft,f.packet,f.charges,['invoice','P1']);
  assert.equal(result.status,'ready');
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,'rr-company-invoice-draft');
  assert.equal(calls[0].input.body.number,f.packet.number);
  assert.equal(calls[0].input.body.totalCents,f.packet.totalCents);
  assert.deepEqual(calls[0].input.body.attachments.map(item=>item.id),['invoice','P1']);
  for(const item of calls[0].input.body.attachments){
    const original=f.packet.attachments.find(row=>row.id===item.id);
    assert.deepEqual(Buffer.from(item.base64,'base64'),Buffer.from(await original.file.arrayBuffer()));
  }
});

test('unknown, accepted, and in-flight send outcomes never automatically create drafts',async()=>{
  const f=await draftFixture();
  let calls=0;
  const client={functions:{invoke:async()=>{calls++;throw Error('unexpected request');}}};
  for(const status of ['accepted','review','sending','unavailable','invoiced','invalid','denied','stale',undefined])
    assert.equal(await recoverFailedInvoiceEmail(client,status,f.load,f.draft,f.packet,f.charges),null);
  assert.equal(calls,0);
});

test('failed draft recovery remains visible without another send or ready status',async()=>{
  const f=await draftFixture();
  let calls=0;
  const client={functions:{invoke:async()=>{calls++;throw Error('timeout');}}};
  assert.deepEqual(await recoverFailedInvoiceEmail(client,'retry',f.load,f.draft,f.packet,f.charges),{status:'review'});
  assert.equal(calls,1);
  f.packet.attachments[0].sha256='a'.repeat(64);
  assert.deepEqual(await recoverFailedInvoiceEmail(client,'retry',f.load,f.draft,f.packet,f.charges),{status:'stale'});
  assert.equal(calls,1);
});
