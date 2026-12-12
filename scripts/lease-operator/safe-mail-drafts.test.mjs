// Synthetic-only tests: no mailbox login, credentials, provider calls or live records.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {outgoingMailMode,createVerifiedOfficeDraft} from '../../supabase/functions/_shared/operator-mail-delivery.js';

const email=a=>({emailAddress:{address:a}});
const invoice={
  subject:'Synthetic freight #0001',body:{contentType:'Text',content:'Synthetic document attached.'},
  toRecipients:[email('fake-factor@example.invalid')],
  attachments:[{'@odata.type':'#microsoft.graph.fileAttachment',
    name:'SYNTH-0001.pdf',contentType:'application/pdf',contentBytes:'c3ludGhldGlj'}],
};
const url='https://graph.microsoft.com/v1.0/me/messages';
const safe='https://outlook.live.com/mail/0/drafts/id/fixture-1234';
function fixture(message=invoice,changes={}){
  const calls=[];
  const request=async (path,init={})=>{
    calls.push({path,method:init.method||'GET'});
    if(path===url&&init.method==='POST')
      return Response.json(changes.postBody||{id:'synthetic-id-001',isDraft:true},{status:changes.postStatus||201});
    if(path.startsWith(url+'/synthetic-id-001?$select='))
      return Response.json({id:'synthetic-id-001',isDraft:true,subject:message.subject,
        toRecipients:message.toRecipients,ccRecipients:message.ccRecipients||[],
        bccRecipients:message.bccRecipients||[],webLink:safe,...changes.saved});
    if(path.startsWith(url+'/synthetic-id-001/attachments?'))
      return Response.json({value:message.attachments.map(a=>({
        name:a.name,contentType:a.contentType,isInline:false})),...changes.attachments});
    throw Error('Unexpected provider request '+path);
  };
  return {request,calls};
}

test('fail closed until a transport is explicitly verified',()=>{
  for(const mode of [undefined,null,'graph','smtp','true','','drafts','unknown'])
    assert.equal(outgoingMailMode(mode),'drafts');
  assert.equal(outgoingMailMode('verified_graph_delivery'),'graph');
});

test('one exact synthetic invoice draft is created, read back, with original attachments verified',async()=>{
  const f=fixture();
  const state=await createVerifiedOfficeDraft({message:invoice},'test-token',f.request);
  assert.deepEqual(state,{status:'draft_ready',webLink:safe,attachmentCount:1});
  assert.equal(f.calls.filter(x=>x.method==='POST').length,1);
  assert.ok(f.calls.every(x=>!x.path.includes('/send')&&!x.path.includes('sendMail')));
});

test('two-file pickup and one-file POD preserve recipients and all expected attachment identities',async()=>{
  for(const message of [
    {...invoice,toRecipients:[email('fake-broker@example.invalid')],
      ccRecipients:[email('fake-dispatch@example.invalid')],
      attachments:[...invoice.attachments,{...invoice.attachments[0],name:'SYNTH-seal.jpg',contentType:'image/jpeg'}]},
    {...invoice,subject:'Synthetic POD',attachments:[{...invoice.attachments[0],name:'SYNTH-POD.pdf'}]},
  ]){
    const f=fixture(message);
    assert.equal((await createVerifiedOfficeDraft({message},'token',f.request)).attachmentCount,message.attachments.length);
  }
});

test('broker arrival drafts allow zero attachments only with explicit authorization',async()=>{
  const message={...invoice,attachments:[]};
  await assert.rejects(()=>createVerifiedOfficeDraft({message},'token',fixture(message).request),/invalid_draft/);
  assert.equal((await createVerifiedOfficeDraft({message},'token',fixture(message).request,
    {allowNoAttachments:true})).attachmentCount,0);
});

test('provider 202, missing draft receipt, changed recipients and attachment substitutions never count as ready',async()=>{
  for(const overrides of [
    {postStatus:202},
    {postBody:{id:'synthetic-id-001',isDraft:false}},
    {saved:{isDraft:false}},
    {saved:{toRecipients:[email('attacker@example.invalid')]}},
    {saved:{subject:'changed document'}},
    {attachments:{value:[]}},
    {attachments:{'@odata.nextLink':'https://example.invalid/next'}},
    {attachments:{value:[{name:'not-the-original.pdf',contentType:'application/pdf',isInline:false}]}},
  ]){
    const f=fixture(invoice,overrides);
    await assert.rejects(()=>createVerifiedOfficeDraft({message:invoice},'token',f.request));
    assert.ok(f.calls.every(x=>!x.path.includes('/sendMail')));
  }
});

test('untrusted draft deep link is discarded in favor of the known Drafts folder',async()=>{
  const f=fixture(invoice,{saved:{webLink:'https://evil.example.invalid/send'}});
  const result=await createVerifiedOfficeDraft({message:invoice},'token',f.request);
  assert.equal(result.webLink,'https://outlook.live.com/mail/0/drafts');
});

test('all freight transports are gated and invoice UI uses draft first',()=>{
  const base=new URL('../../',import.meta.url);
  const read=path=>fs.readFileSync(new URL(path,base),'utf8');
  for(const worker of ['rr-pickup-packet','rr-arrival-pod-mail','rr-broker-bol']){
    const source=read('supabase/functions/'+worker+'/worker.js');
    assert.match(source,/outgoingMailMode\(deps\.getEnv\('RR_MAIL_MODE'\)\)/);
    assert.match(source,/createVerifiedOfficeDraft\(/);
    assert.match(source,/(?:mark|record)\('review'/);
  }
  const invoiceWorker=read('supabase/functions/rr-company-packet-send/worker.js');
  assert.match(invoiceWorker,/outgoingMailMode\(deps\.getEnv\('RR_MAIL_MODE'\)\)==='drafts'\)return result\('retry'\)/);
  const invoiceUi=read('app/operator/InvoicePacket.jsx');
  assert.match(invoiceUi,/\[manual,setManual\]=useState\(true\)/);
  assert.match(invoiceUi,/prepareOutlookDraft/);
  assert.doesNotMatch(invoiceUi,/>Send to FirstLine<\/button>/);
});
