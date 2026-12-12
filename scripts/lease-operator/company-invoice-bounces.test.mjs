import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {parseInvoiceNdr,verifyInvoiceBounce,handleInvoiceBounces} from '../../supabase/functions/rr-company-invoice-bounces/worker.js';
import {project} from '../../supabase/functions/_shared/operator-outlook.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404',office='nartaexpress@hotmail.com',ffg='ffg@firstlinefundinggroup.com';
const graph='https://graph.microsoft.com/v1.0/me',ticket='a'.repeat(64),number='NEX-FIXTURE-3600';
const subject='Narta Express LLC | Invoice '+number+' | Load FIXTURE-3600';
const originalId='<synthetic-original@EXAMPLE.prod.outlook.com>',ndrId='<synthetic-failure@EXAMPLE.prod.outlook.com>';
const sentAt=new Date(Date.now()-60000).toISOString(),receivedAt=new Date(Date.now()-20000).toISOString();
const pdf=await PDFDocument.create();pdf.addPage([120,120]);pdf.setTitle(subject);pdf.setAuthor('Narta Express LLC');
pdf.setSubject('Invoice '+number+' | 2026-12-10 | USD cents 360000');
const bytes=Buffer.from(await pdf.save()),sha=createHash('sha256').update(bytes).digest('hex');
const who=address=>({emailAddress:{address}});
const job={owner_id:owner,claim_id:'11111111-1111-4111-8111-111111111111',lease_id:'22222222-2222-4222-8222-222222222222',
  load_id:'33333333-3333-4333-8333-333333333333',document_id:'44444444-4444-4444-8444-444444444444',
  revision:1,sha256:sha,byte_size:bytes.length,invoice_number:number,accepted_at:sentAt,cutoff_at:null,
  draft_graph_id:null,draft_claim_id:null,draft_status:null,draft_created_at:null,recovery:null};
const draftClaim='55555555-5555-4555-8555-555555555555';
// Sanitized shape of the observed Exchange 550 5.7.501 NDR. These are synthetic
// identities; folded original headers match the provider's actual layout.
const text=[
  'Delivery has failed to these recipients or groups:','',ffg,
  'Your message wasn’t delivered. Please try resending the message.','',
  'Diagnostic information for administrators:',
  'Generating server: FIXTURE.namprd14.prod.outlook.com',ffg,
  "Remote server returned '554 5.7.0 < #5.7.501 smtp;550 5.7.501 Service unavailable. Spam abuse detected from IP range. AS(130)>'",
  'Original message headers:','Received: synthetic local fixture','MIME-Version: 1.0','Content-Type: text/plain',
  'Date: Thu, 10 Dec 2026 02:20:47 +0000','Message-ID:',' '+originalId,'Subject: '+subject,
].join('\r\n');
const ndr={id:'ndr-graph',internetMessageId:ndrId,subject:'Undeliverable: '+subject,
  from:who('postmaster@outlook.com'),sender:who('postmaster@outlook.com'),receivedDateTime:receivedAt,
  body:{contentType:'Text',content:text}};
const sent={id:'sent-graph',internetMessageId:originalId,isDraft:false,subject,from:who(office),sender:who(office),
  toRecipients:[who(ffg)],ccRecipients:[],bccRecipients:[],sentDateTime:sentAt,changeKey:'sent-key'};
const attachment={'@odata.type':'#microsoft.graph.fileAttachment',id:'pdf-file',name:number+'.pdf',contentType:'application/pdf',isInline:false};
const json=(value,status=200)=>Response.json(value,{status});
const request=body=>new Request(project+'/functions/v1/rr-company-invoice-bounces',{method:'POST',body:JSON.stringify(body??{ticket})});

function fixture(options={}){
  const calls=[],finishes=[],records=[],posts=[];let claims=0,ready=Boolean(options.ready),created=0;
  const grant={drafts:true,sender:office,subject:'mailbox-subject',refresh:'private-test-refresh',revision:'grant-revision'};
  const deps={getEnv:name=>({SUPABASE_URL:project,SUPABASE_SERVICE_ROLE_KEY:'fixture-service',RR_OPERATOR_MAIL_CLIENT_SECRET:'fixture-secret'})[name],
    request:async(url,init={})=>{
      url=String(url);calls.push({url,method:init.method||'GET'});
      if(/\/send(?:Mail)?(?:\?|$)/i.test(url))throw Error('Sending is forbidden in this fixture');
      if(url.startsWith(project+'/rest/v1/rpc/')){
        const name=url.split('/').at(-1),body=JSON.parse(init.body);
        if(name==='rr_company_invoice_bounces_consume_wake')return json(options.invalidTicket?false:true);
        if(name==='rr_company_invoice_bounce_claim')return json(claims++===0&&!options.empty?{...job,...options.job}:null);
        if(name==='rr_office_invoice_draft_grant')return json(grant);
        if(name==='rr_company_invoice_bounce_record'){records.push(body);return json(options.stale?{status:'stale'}:{status:'matched',previousClaimId:body.p_previous_claim_id});}
        if(name==='rr_company_invoice_bounce_finish'){finishes.push(body);return json(true);}
        if(name==='rr_company_invoice_resend_context')return json({status:'valid',number,amountCents:360000,pdf:bytes.toString('base64')});
        if(name==='rr_company_invoice_resend_claim')return json({status:ready?'ready':'claimed',claim_id:draftClaim,...(ready?{graph_id:'draft-graph'}:{})});
        if(name==='rr_company_invoice_resend_record')return json(true);
        if(name==='rr_company_invoice_resend_finish'){ready=body.p_status==='ready';return json(body.p_status);}
        throw Error('Unexpected RPC '+name);
      }
      if(url.includes('/oauth2/v2.0/token'))return json({access_token:'fixture-access',scope:'Mail.Send Mail.ReadWrite User.Read'});
      if(url===graph+'?$select=id,mail,userPrincipalName')return json({id:'mailbox-subject',mail:office,userPrincipalName:office});
      if(url.startsWith(graph+'/mailFolders/inbox/messages')){
        if(options.throttle)return new Response('',{status:429,headers:{'Retry-After':String(options.throttle)}});
        return json({value:options.ndrs??[ndr],...(options.overflow?{'@odata.nextLink':'ignored'}:{})});
      }
      if(url.startsWith(graph+'/mailFolders/sentitems/messages?'))return json({value:options.sentMatches??[{...sent,...options.sent}]});
      if(url.includes('/sentitems/messages/sent-graph/attachments?'))return json({value:options.attachments??[attachment]});
      if(url.endsWith('/sentitems/messages/sent-graph/attachments/pdf-file/$value'))return new Response(options.wrongBytes?Buffer.from('different'):bytes);
      if(url.includes('/sentitems/messages/sent-graph?$select='))return json({id:sent.id,isDraft:false,changeKey:options.changed?'other-key':'sent-key'});
      if(url===graph+'/messages'&&init.method==='POST'){posts.push(JSON.parse(init.body));created++;return json({id:'draft-graph',isDraft:true},201);}
      if(url===graph+'/messages/draft-graph/attachments'&&init.method==='POST'){posts.push(JSON.parse(init.body));return json({id:'pdf-file'},201);}
      if(url.startsWith(graph+'/messages/draft-graph/attachments?'))return json({value:[attachment]});
      if(url.endsWith('/messages/draft-graph/attachments/pdf-file/$value'))return new Response(bytes);
      if(url.startsWith(graph+'/messages/draft-graph?$select='))return json({id:'draft-graph',isDraft:true,changeKey:'draft-key',subject,
        from:who(office),sender:who(office),toRecipients:[who(ffg)],ccRecipients:[],bccRecipients:[],webLink:'https://outlook.live.com/mail/0/drafts/id/draft-graph'});
      throw Error('Unexpected provider operation '+url);
    }};
  return {deps,calls,finishes,records,posts,get created(){return created;}};
}

test('observed Exchange text and HTML diagnostics yield the exact folded original Message-ID',()=>{
  assert.equal(parseInvoiceNdr(ndr,number).originalMessageId,originalId);
  const html=text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\r\n','<br>');
  assert.equal(parseInvoiceNdr({...ndr,body:{contentType:'HTML',content:'<div>'+html+'</div>'}},number).originalMessageId,originalId);
  for(const edited of [
    {...ndr,from:who('attacker@example.invalid')},{...ndr,sender:who('attacker@example.invalid')},
    {...ndr,subject:'Undeliverable: something else'},
    {...ndr,body:{contentType:'Text',content:text.replace(ffg,'wrong@example.invalid').replace(ffg,'wrong@example.invalid')}},
    {...ndr,body:{contentType:'Text',content:text.replace('5.7.0','4.7.0').replaceAll('5.7.501','4.7.501')}},
    {...ndr,body:{contentType:'Text',content:text+'\r\nMessage-ID: <ambiguous@example.invalid>'}},
    {...ndr,body:{contentType:'Text',content:text.replace('Original message headers:','Quoted text:')}},
  ])assert.equal(parseInvoiceNdr(edited,number),null);
});

test('Graph NDR and Sent Items may omit From while Sender must match the trusted account',async()=>{
  const missing={...ndr};delete missing.from;
  assert.equal(parseInvoiceNdr(missing,number)?.originalMessageId,originalId);
  assert.equal(parseInvoiceNdr({...ndr,from:null},number)?.originalMessageId,originalId);
  assert.equal(parseInvoiceNdr({...missing,sender:who('attacker@example.invalid')},number),null);
  const f=fixture({ndrs:[missing],sent:{from:null}});
  const proof=await verifyInvoiceBounce(job,missing,'token',f.deps);
  assert.equal(proof?.originalMessageId,originalId);
  assert.equal((await handleInvoiceBounces(request(),f.deps)).status,204);
  assert.equal(f.records.length,1);
  assert.equal(f.created,1);
  assert.equal(f.finishes.at(-1)?.p_outcome,'ready');
  const adversarial=fixture({ndrs:[{...missing,sender:who('attacker@example.invalid')}],sent:{from:null}});
  await handleInvoiceBounces(request(),adversarial.deps);
  assert.equal(adversarial.records.length,0);
  assert.equal(adversarial.created,0);
});

test('rendered Markdown labeled HTML preserves bracketed Message-ID and four-space original headers',async()=>{
  const marker='Original message headers:\r\n',split=text.indexOf(marker)+marker.length;
  const rendered=(text.slice(0,split)+text.slice(split).split('\r\n').map(line=>'    '+line).join('\r\n'))
    .replace('Delivery has failed to these recipients or groups:','**Delivery has failed to these recipients or groups:**')
    .replace('Diagnostic information for administrators:','**Diagnostic information for administrators:**')
    .replace('Original message headers:','**Original message headers:**')
    .replace(ffg,'['+ffg+'](mailto:'+ffg+')');
  const observed={...ndr,body:{contentType:'html',content:rendered}};
  assert.equal(parseInvoiceNdr(observed,number)?.originalMessageId,originalId);
  const f=fixture();assert.equal((await verifyInvoiceBounce(job,observed,'token',f.deps))?.sentId,sent.id);
  assert.equal(parseInvoiceNdr({...observed,sender:who('wrong@example.invalid')},number),null);
  assert.equal(parseInvoiceNdr({...observed,body:{contentType:'html',content:rendered+'\r\n    Message-ID: <ambiguous@example.invalid>'}},number),null);
});

test('indented provider text removes common quote whitespace before folding original headers',()=>{
  const marker='Original message headers:\r\n',split=text.indexOf(marker)+marker.length;
  for(const indent of ['    ','\t']){
    const headers=text.slice(split).replace('Subject: '+subject,'Subject: Narta Express LLC |\r\n Invoice '+number+' | Load FIXTURE-3600');
    const indented=text.slice(0,split)+headers.split('\r\n').map(line=>indent+line).join('\r\n');
    assert.equal(parseInvoiceNdr({...ndr,body:{contentType:'Text',content:indented}},number)?.originalMessageId,originalId);
  }
});

test('unique Sent message, exact recipient, accepted time and original PDF bytes establish a match',async()=>{
  const f=fixture();const proof=await verifyInvoiceBounce(job,ndr,'token',f.deps);
  assert.equal(proof.originalMessageId,originalId);assert.equal(proof.sentId,'sent-graph');assert.equal(proof.previousClaimId,null);
  assert.equal(f.posts.length,0);assert.ok(f.calls.every(c=>c.method==='GET'));
});

test('wrong recipient, another send time, duplicate Sent match, changed attachment and provider edits never match',async()=>{
  for(const options of [
    {sent:{toRecipients:[who('wrong@example.invalid')]}},{sent:{sentDateTime:new Date(Date.now()-3600000).toISOString()}},
    {sent:{from:who('wrong@example.invalid')}},{sent:{sender:who('wrong@example.invalid')}},{sent:{isDraft:true}},{sentMatches:[sent,sent]},
    {wrongBytes:true},{changed:true},{attachments:[attachment,{...attachment,id:'extra'}]},
  ]){
    const f=fixture(options);assert.equal(await verifyInvoiceBounce(job,ndr,'token',f.deps),null);assert.equal(f.posts.length,0);
  }
});

test('old NDR after a newer receipt/dispute cutoff is rejected before mailbox reads',async()=>{
  const f=fixture();assert.equal(await verifyInvoiceBounce({...job,cutoff_at:new Date(Date.now()-10000).toISOString()},ndr,'token',f.deps),null);
  assert.equal(f.calls.length,0);
});

test('verified bounce records evidence and creates one verified UNSENT original draft',async()=>{
  const f=fixture();assert.equal((await handleInvoiceBounces(request(),f.deps)).status,204);
  assert.equal(f.records.length,1);assert.equal(f.created,1);assert.equal(f.finishes.at(-1).p_outcome,'ready');
  assert.deepEqual(f.posts[0].toRecipients,[who(ffg)]);assert.equal(f.posts[1].contentBytes,bytes.toString('base64'));
  assert.equal(f.posts[1].name,number+'.pdf');assert.ok(f.calls.every(c=>!c.url.includes('/sendMail')));
});

test('recovery reuses the same stored draft and uploads no second copy',async()=>{
  const f=fixture({ready:true,job:{recovery:{previousClaimId:null}}});
  assert.equal((await handleInvoiceBounces(request(),f.deps)).status,204);
  assert.equal(f.records.length,0);assert.equal(f.created,0);assert.equal(f.posts.length,0);assert.equal(f.finishes[0].p_outcome,'ready');
});

test('concurrent paid/receipt stale rejection never creates a draft',async()=>{
  const f=fixture({stale:true});assert.equal((await handleInvoiceBounces(request(),f.deps)).status,204);
  assert.equal(f.records.length,1);assert.equal(f.created,0);assert.equal(f.finishes.at(-1).p_outcome,'checked');
});

test('provider Retry-After is persisted without waiting or retrying Graph POST',async()=>{
  const f=fixture({throttle:900});assert.equal((await handleInvoiceBounces(request(),f.deps)).status,204);
  assert.equal(f.created,0);assert.equal(f.finishes[0].p_outcome,'retry');assert.equal(f.finishes[0].p_retry_after,900);
  const tooLong=fixture({throttle:90000});await handleInvoiceBounces(request(),tooLong.deps);
  assert.equal(tooLong.finishes[0].p_outcome,'review');
});

test('empty queue and consumed/replayed ticket never refresh OAuth or inspect the mailbox',async()=>{
  for(const options of [{empty:true},{invalidTicket:true}]){
    const f=fixture(options);const response=await handleInvoiceBounces(request(),f.deps);
    assert.equal(response.status,options.empty?204:403);assert.ok(f.calls.every(c=>c.url.startsWith(project)));
  }
  const f=fixture();assert.equal((await handleInvoiceBounces(request({ticket:'short'}),f.deps)).status,400);assert.equal(f.calls.length,0);
});
