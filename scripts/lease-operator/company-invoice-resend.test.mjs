import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {handleInvoiceDraft,prepareOriginalInvoiceResend} from '../../supabase/functions/rr-company-invoice-draft/worker.js';
import {project,portal} from '../../supabase/functions/_shared/operator-outlook.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const graph='https://graph.microsoft.com/v1.0/me/messages';
const number='NEX-31436-17550',title='Narta Express LLC | Invoice '+number+' | Load 31436-17550';
const pdf=await PDFDocument.create();
for(const label of ['Invoice $3,600.00','Rate confirmation','Signed POD'])pdf.addPage().drawText(label);
pdf.setTitle(title);pdf.setAuthor('Narta Express LLC');
pdf.setSubject('Invoice '+number+' | 2026-12-09 | USD cents 360000');
const original=Buffer.from(await pdf.save()),sha256=createHash('sha256').update(original).digest('hex');
const input=()=>({mode:'resend',loadId:uuid(1),documentId:uuid(2),revision:1,sha256,approved:true});

function harness(options={}){
  const calls=[],jobs=[],messages=new Map();
  const deps={getEnv:key=>({SUPABASE_URL:project,SUPABASE_ANON_KEY:'fixture-anon',
    SUPABASE_SERVICE_ROLE_KEY:'fixture-service',RR_OPERATOR_MAIL_CLIENT_SECRET:'fixture-secret'})[key],
    async request(raw,init={}){
      const url=String(raw),method=init.method||'GET',body=typeof init.body==='string'?JSON.parse(init.body):init.body;
      calls.push({url,method,body});
      assert.ok(!/\/send(?:Mail)?(?:\?|$)/.test(url),'Resend preparation creates only an unsent draft.');
      assert.ok(!/rr_company_(?:packet_(?:claim|finish)|mark_billing|reopen_delivery|confirm_delivery)/.test(url),
        'Draft preparation never changes delivery or accounting.');
      if(url===project+'/auth/v1/user')return Response.json({id:options.foreignOwner?uuid(88):owner});
      if(url.endsWith('/rr_company_invoice_resend_context')){
        assert.deepEqual(body,{p_actor:owner,p_load_id:uuid(1),p_document_id:uuid(2),p_revision:1,p_sha256:sha256});
        return Response.json(options.stale?{status:'stale'}:{status:'valid',number,amountCents:360000,
          pdf:(options.changedOriginal?Buffer.concat([original,Buffer.from('changed')]):original).toString('base64')});
      }
      if(url.endsWith('/rr_office_invoice_draft_grant'))return Response.json(options.noConsent?null:
        {sender:'nartaexpress@hotmail.com',subject:'fixture-subject',refresh:'fixture-refresh',revision:'fixture-revision',drafts:true});
      if(url.endsWith('/token'))return Response.json({access_token:'fixture-token',scope:'User.Read Mail.Send Mail.ReadWrite'});
      if(url==='https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName')
        return Response.json({id:'fixture-subject',mail:'nartaexpress@hotmail.com'});
      if(url.endsWith('/rr_company_invoice_resend_claim')){
        let job=body.p_previous_claim_id?jobs.find(j=>j.previous===body.p_previous_claim_id):jobs.at(-1);
        if(job)return Response.json({status:job.status==='sent'?'previous_sent':
          job.status==='review'&&job.graphId?'checking':job.status,claim_id:job.id,
          graph_id:job.status==='preparing'?null:job.graphId});
        if(body.p_previous_claim_id)assert.equal(jobs.find(j=>j.id===body.p_previous_claim_id)?.status,'sent');
        job={id:uuid(10+jobs.length),status:'preparing',previous:body.p_previous_claim_id};jobs.push(job);
        return Response.json({status:'claimed',claim_id:job.id});
      }
      if(url.endsWith('/rr_company_invoice_resend_record')){
        const job=jobs.find(j=>j.id===body.p_claim_id);job.graphId=body.p_graph_id;return Response.json(true);
      }
      if(url.endsWith('/rr_company_invoice_resend_finish')){
        const job=jobs.find(j=>j.id===body.p_claim_id);
        if(body.p_status==='ready'&&options.changeDuringVerification){job.status='review';return Response.json('stale');}
        job.status=body.p_status;return Response.json(body.p_status);
      }
      if(url===graph&&method==='POST'){
        const id='message-'+(messages.size+1),message={...body,id,isDraft:true,changeKey:'change-'+id,
          webLink:'https://outlook.live.com/owa/?ItemID='+id,attachments:[]};
        messages.set(id,message);
        if(options.lostCreate)throw Error('lost create response');
        return Response.json({id,isDraft:true},{status:201});
      }
      const match=url.match(/\/messages\/(message-\d+)/),msg=match&&messages.get(match[1]);
      if(msg&&url.endsWith('/attachments')&&method==='POST'){
        msg.attachments.push({...body,id:'attachment-1'});
        if(options.lostAttach)throw Error('lost attachment response');
        return Response.json({id:'attachment-1'},{status:201});
      }
      if(msg&&url.includes('?$select=')&&!url.includes('/attachments?'))return Response.json({...msg,
        attachments:undefined,...(options.foreignRecipient?{toRecipients:[{emailAddress:{address:'wrong@example.test'}}]}:{})});
      if(msg&&url.includes('/attachments?$select='))return Response.json({value:options.missingAttachment?[]:
        msg.attachments.map(({contentBytes,...a})=>({...a,size:Buffer.from(contentBytes,'base64').length}))});
      if(msg&&url.endsWith('/attachments/attachment-1/$value'))return new Response(options.corruptAttachment?
        Buffer.from('corrupt original'):Buffer.from(msg.attachments[0].contentBytes,'base64'));
      throw Error('Unexpected fixture request '+url);
    }};
  async function run(body=input(),headers={}){
    const res=await handleInvoiceDraft(new Request(project+'/functions/v1/rr-company-invoice-draft',{
      method:'POST',headers:{Authorization:'Bearer fixture-user','Content-Type':'application/json',Origin:portal,...headers},
      body:JSON.stringify(body)}),deps);
    return {http:res.status,...await res.json()};
  }
  return {calls,jobs,messages,deps,run};
}

test('resend uses the exact historical archived original, fixed recipient and same number and amount',async()=>{
  const h=harness(),answer=await h.run();
  assert.deepEqual(answer,{http:200,status:'ready',webLink:'https://outlook.live.com/owa/?ItemID=message-1',attachmentCount:1});
  const msg=h.messages.get('message-1');
  assert.equal(msg.isDraft,true);assert.equal(msg.subject,title);
  assert.deepEqual(msg.toRecipients,[{emailAddress:{address:'ffg@firstlinefundinggroup.com'}}]);
  assert.match(msg.body.content,/another copy of the original invoice NEX-31436-17550/);
  assert.match(msg.body.content,/\$3,600\.00/);assert.match(msg.body.content,/Please confirm receipt/);
  assert.equal(msg.attachments.length,1);assert.equal(msg.attachments[0].name,number+'.pdf');
  assert.deepEqual(Buffer.from(msg.attachments[0].contentBytes,'base64'),original);
  assert.equal((await h.run()).status,'ready');assert.equal(h.messages.size,1);
});

test('a known sent draft requires an explicit new-copy action and replay reopens that successor',async()=>{
  const h=harness();assert.equal((await h.run()).status,'ready');
  h.messages.get('message-1').isDraft=false;
  const sent=await h.run();assert.equal(sent.status,'previous_sent');assert.equal(sent.previousClaimId,uuid(10));
  assert.equal((await h.run()).status,'previous_sent');assert.equal(h.messages.size,1);
  const next={...input(),previousClaimId:sent.previousClaimId};
  assert.equal((await h.run(next)).status,'ready');assert.equal(h.messages.size,2);
  assert.equal((await h.run(next)).status,'ready');assert.equal(h.messages.size,2);
});

test('owner authorization, stale billing, altered original and missing consent never create a draft',async()=>{
  for(const [options,status] of [[{foreignOwner:true},'denied'],[{stale:true},'stale'],
    [{changedOriginal:true},'review'],[{noConsent:true},'needs_connection']]){
    const h=harness(options);assert.equal((await h.run()).status,status);assert.equal(h.messages.size,0);
  }
  assert.equal((await harness().run(input(),{Origin:'https://foreign.example.test'})).status,'denied');
  for(const patch of [{approved:false},{recipient:'other@example.test'},{pdf:'JVBERi0='},{revision:-1},{previousClaimId:'bad'}])
    assert.equal((await harness().run({...input(),...patch})).status,'invalid');
});

test('a lost create or attachment response cannot duplicate the reserved draft',async()=>{
  for(const options of [{lostCreate:true},{lostAttach:true}]){
    const h=harness(options);assert.equal((await h.run()).status,'review');
    const next=await h.run();assert.ok(['review','ready'].includes(next.status));assert.equal(h.messages.size,1);
  }
});

test('missing, changed or misaddressed provider attachment never claims a verified draft',async()=>{
  for(const options of [{missingAttachment:true},{corruptAttachment:true},{foreignRecipient:true},{changeDuringVerification:true}]){
    const h=harness(options),answer=await h.run();assert.ok(['review','stale'].includes(answer.status));
    assert.equal(answer.webLink,undefined);assert.equal(h.jobs[0].status,'review');
  }
});

test('trusted bounce coordinator reuses the same helper and original reservation',async()=>{
  const h=harness();
  const response=await prepareOriginalInvoiceResend(input(),h.deps);
  assert.equal((await response.json()).status,'ready');
  assert.equal((await h.run()).status,'ready');assert.equal(h.messages.size,1);
});
