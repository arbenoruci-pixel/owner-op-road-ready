import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {handleInvoiceDraft,invoiceDraftLimits} from '../../supabase/functions/rr-company-invoice-draft/worker.js';
import {exchange,scopes,draftScopes,project,portal} from '../../supabase/functions/_shared/operator-outlook.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const graph='https://graph.microsoft.com/v1.0/me/messages';
const checksum=bytes=>createHash('sha256').update(bytes).digest('hex');
const webLink='https://outlook.live.com/owa/?ItemID=fixture-draft&viewmodel=ReadMessageItem';
async function pdfFile(id,kind,name,{invoice=false,large=false}={}){
  const pdf=await PDFDocument.create();
  pdf.addPage().drawText(invoice?'Invoice $3,900.00':kind+' fixture reviewed source');
  if(invoice){
    pdf.setTitle('Narta Express LLC | Invoice NEX-7314 | Load 7314');
    pdf.setAuthor('Narta Express LLC');
    pdf.setSubject('Invoice NEX-7314 | 2026-12-10 | USD cents 390000');
  }
  let bytes=Buffer.from(await pdf.save());
  if(large)bytes=Buffer.concat([bytes,Buffer.alloc(4*1024*1024,32)]);
  return {id,kind,name,type:'application/pdf',sha256:checksum(bytes),base64:bytes.toString('base64')};
}
const invoice=await pdfFile('invoice','invoice','NEX-7314-Invoice.pdf',{invoice:true});
const rate=await pdfFile(uuid(2),'ratecon','Rate-confirmation.pdf');
const pod=await pdfFile(uuid(3),'pod','POD.pdf');
const largePod=await pdfFile(uuid(3),'pod','POD.pdf',{large:true});
// Distinct exact original documents are required in the source manifest.
pod.sha256=checksum(Buffer.from(pod.base64,'base64'));
function input(files=[invoice,rate,pod]){
  return {loadId:uuid(1),revision:0,grossCents:390000,number:'NEX-7314',date:'2026-12-10',
    totalCents:390000,freightCents:390000,receipts:[],sources:[
      {id:rate.id,sha256:rate.sha256,revision:0},
      {id:pod.id,sha256:(files.find(a=>a.id===pod.id)||pod).sha256,revision:0}],attachments:files.map(a=>({...a})),approved:true};
}
function harness(options={}){
  const calls=[],messages=new Map();
  let stored=null,createCount=0,upload=null;
  const deps={getEnv:key=>({SUPABASE_ANON_KEY:'fixture-anon',SUPABASE_SERVICE_ROLE_KEY:'fixture-service',
    SUPABASE_URL:project,RR_OPERATOR_MAIL_CLIENT_SECRET:'fixture-secret'})[key],
    request:async(raw,init={})=>{
      const url=String(raw),method=init.method||'GET';
      calls.push({url,method,body:init.body,headers:init.headers});
      assert.ok(!/\/send(?:Mail)?(?:\?|$)/.test(url),'Draft preparation cannot send a message.');
      if(url===project+'/auth/v1/user')return Response.json({id:options.otherOwner?uuid(99):owner});
      if(url.endsWith('/rr_office_invoice_draft_grant'))return Response.json(options.noConsent?null:
        {sender:'nartaexpress@hotmail.com',subject:'fixture-owner',refresh:'fixture-refresh',revision:'fixture-revision',drafts:true});
      if(url.endsWith('/token')){
        assert.equal(init.body.get('scope'),draftScopes);
        return Response.json({access_token:'fixture-access',scope:options.missingScope?'User.Read Mail.Send':'User.Read Mail.Send Mail.ReadWrite'});
      }
      if(url==='https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName')
        return Response.json({id:'fixture-owner',mail:'nartaexpress@hotmail.com'});
      if(url.endsWith('/rr_company_invoice_draft_claim')){
        const body=JSON.parse(init.body);
        assert.equal(body.p_actor,owner);
        assert.equal(body.p_packet.sources.length,2,'All reviewed sources are checked even when a file is unchecked.');
        if(options.stale)return Response.json({status:'stale'});
        if(stored){
          if(stored.manifest!==body.p_manifest_sha256)return Response.json({status:'review'});
          return Response.json({status:stored.status==='review'&&stored.graphId?'checking':stored.status,
            claim_id:uuid(9),graph_id:['ready','review'].includes(stored.status)?stored.graphId:null});
        }
        stored={manifest:body.p_manifest_sha256,status:'preparing',graphId:null};
        return Response.json({status:'claimed',claim_id:uuid(9)});
      }
      if(url.endsWith('/rr_company_invoice_draft_record')){
        const body=JSON.parse(init.body);stored.graphId=body.p_graph_id;
        return Response.json(true);
      }
      if(url.endsWith('/rr_company_invoice_draft_finish')){
        const body=JSON.parse(init.body);
        if(body.p_status==='ready'&&options.changeDuringUpload){stored.status='review';return Response.json('stale');}
        stored.status=body.p_status;
        return Response.json(body.p_status);
      }
      if(url===graph&&method==='POST'){
        createCount++;
        const msg={...JSON.parse(init.body),id:'fixture-message',isDraft:true,changeKey:'fixture-change',webLink,attachments:[]};
        messages.set(msg.id,msg);
        if(options.lostCreate)throw Error('simulated lost response after create');
        return Response.json({id:msg.id,isDraft:true},{status:201});
      }
      const msg=messages.get('fixture-message');
      if(url===graph+'/fixture-message/attachments'&&method==='POST'){
        const a=JSON.parse(init.body);
        a.id='attachment-'+msg.attachments.length;
        msg.attachments.push(a);
        if(options.lostAttach)throw Error('simulated lost response after attach');
        return Response.json({id:a.id},{status:201});
      }
      if(url===graph+'/fixture-message/attachments/createUploadSession'){
        const {AttachmentItem}=JSON.parse(init.body);
        upload={item:AttachmentItem,chunks:[],size:0};
        return Response.json({uploadUrl:'https://outlook.office.com/fixture-upload?token=fixture',nextExpectedRanges:['0-']},{status:201});
      }
      if(url==='https://outlook.office.com/fixture-upload?token=fixture'){
        assert.equal(method,'PUT');
        assert.equal(init.headers.Authorization,undefined,'Opaque upload URL never gets a Graph bearer token.');
        assert.equal(init.redirect,'error');
        const start=upload.size;upload.size+=init.body.length;upload.chunks.push(Buffer.from(init.body));
        assert.equal(init.headers['Content-Range'],`bytes ${start}-${upload.size-1}/${upload.item.size}`);
        assert.ok(init.body.length<=4*1024*1024);
        if(upload.size===upload.item.size){
          msg.attachments.push({'@odata.type':'#microsoft.graph.fileAttachment',id:'attachment-'+msg.attachments.length,
            name:upload.item.name,contentType:upload.item.contentType,isInline:false,contentBytes:Buffer.concat(upload.chunks).toString('base64')});
          return new Response(null,{status:201});
        }
        return Response.json({nextExpectedRanges:[upload.size+'-']});
      }
      if(url.startsWith(graph+'/fixture-message?$select='))return Response.json({...msg,
        attachments:undefined,isDraft:options.sentAfterCreate?false:msg.isDraft,
        ...(options.changedDuringVerification&&url.endsWith('id,isDraft,changeKey')?{changeKey:'changed'}:{}),
        ...(options.foreignLink?{webLink:'https://attacker.invalid/draft'}:{})});
      if(url.startsWith(graph+'/fixture-message/attachments?$select=')){
        const attachments=msg.attachments.map(({contentBytes,...a})=>({...a,size:Buffer.from(contentBytes,'base64').length}));
        return Response.json({value:options.missingAttachment?attachments.slice(1):attachments});
      }
      const match=url.match(/\/attachments\/(attachment-\d+)\/\$value$/);
      if(match){
        const a=msg.attachments.find(a=>a.id===match[1]);
        const bytes=Buffer.from(a.contentBytes,'base64');
        if(options.corruptAttachment)bytes[bytes.length-1]^=1;
        return new Response(bytes);
      }
      throw Error('Unexpected fixture URL '+url);
    }};
  async function run(body=input(),extraHeaders={}){
    const response=await handleInvoiceDraft(new Request(project+'/functions/v1/rr-company-invoice-draft',{
      method:'POST',headers:{Authorization:'Bearer fixture-user','Content-Type':'application/json',Origin:portal,...extraHeaders},
      body:JSON.stringify(body)}),deps);
    return {http:response.status,...await response.json()};
  }
  return {deps,calls,messages,run,get createCount(){return createCount;},get stored(){return stored;}};
}

test('creates an unsent draft with exact separate attachments, then reuses and re-verifies it',async()=>{
  const h=harness();
  assert.deepEqual(await h.run(),{http:200,status:'ready',webLink,attachmentCount:3});
  const draft=h.messages.get('fixture-message');
  assert.equal(draft.isDraft,true);
  assert.deepEqual(draft.toRecipients,[{emailAddress:{address:'ffg@firstlinefundinggroup.com'}}]);
  assert.deepEqual(draft.attachments.map(a=>a.name),[invoice.name,rate.name,pod.name]);
  for(const [i,file] of [invoice,rate,pod].entries())assert.equal(draft.attachments[i].contentBytes,file.base64);
  const before=h.calls.filter(c=>c.url.endsWith('/$value')).length;
  assert.equal((await h.run()).status,'ready');
  assert.equal(h.createCount,1);
  assert.equal(h.calls.filter(c=>c.url.endsWith('/$value')).length,before+3,'Reopening checks provider bytes again.');
  assert.ok(h.calls.every(c=>!c.url.includes('rr_company_packet_claim')&&!c.url.includes('rr_company_mark_billing')));
});

test('unchecked rate confirmation is omitted from actual attachments and message body while sources remain checked',async()=>{
  const h=harness();
  const answer=await h.run(input([invoice,pod]));
  assert.equal(answer.status,'ready');assert.equal(answer.attachmentCount,2);
  assert.deepEqual(h.messages.get('fixture-message').attachments.map(a=>a.name),[invoice.name,pod.name]);
  assert.ok(!h.messages.get('fixture-message').body.content.includes('rate confirmation'));
});

test('missing explicit consent or missing granted scope requests connection before reserving or writing a draft',async()=>{
  for(const options of [{noConsent:true},{missingScope:true}]){
    const h=harness(options),answer=await h.run();
    assert.equal(answer.status,'needs_connection');
    assert.equal(answer.connectUrl,project+'/functions/v1/rr-outlook-sender/connect?drafts=1');
    assert.equal(h.createCount,0);assert.equal(h.stored,null);
    if(options.noConsent)assert.ok(!h.calls.some(c=>c.url.endsWith('/token')));
  }
});

test('owner identity, origin and mandatory invoice checks reject before creating a message',async()=>{
  assert.equal((await harness({otherOwner:true}).run()).status,'denied');
  assert.equal((await harness().run(input(),{Origin:'https://attacker.invalid'})).status,'denied');
  assert.equal((await harness().run(input([rate,pod]))).status,'invalid');
  const body=input();body.attachments[0].sha256='c'.repeat(64);
  assert.equal((await harness().run(body)).status,'invalid');
});

test('provider attachment loss, corruption, sent message and unsafe web link never return ready',async()=>{
  for(const options of [{missingAttachment:true},{corruptAttachment:true},{sentAfterCreate:true},{foreignLink:true},{changedDuringVerification:true}]){
    const h=harness(options),answer=await h.run();
    assert.equal(answer.status,'review');assert.equal(answer.webLink,undefined);
    assert.equal(h.stored.status,'review');assert.equal(h.createCount,1);
    assert.equal((await h.run()).status,'review');assert.equal(h.createCount,1);
  }
});

test('changed evidence before or during preparation prevents a ready response',async()=>{
  const stale=harness({stale:true});assert.equal((await stale.run()).status,'stale');assert.equal(stale.createCount,0);
  const during=harness({changeDuringUpload:true});assert.equal((await during.run()).status,'stale');
  assert.equal(during.stored.status,'review');
});

test('ambiguous create or attachment response reserves the original and never creates a duplicate',async()=>{
  for(const options of [{lostCreate:true},{lostAttach:true}]){
    const h=harness(options);assert.equal((await h.run()).status,'review');
    assert.equal((await h.run()).status,'review');assert.equal(h.createCount,1);
  }
});

test('large attachment uses sequential opaque upload and exact readback',async()=>{
  const h=harness(),body=input([invoice,rate,largePod]);
  const answer=await h.run(body);assert.equal(answer.status,'ready');
  assert.equal(h.calls.filter(c=>c.method==='PUT').length,2);
  assert.equal(h.messages.get('fixture-message').attachments.at(-1).contentBytes,largePod.base64);
});

test('a transient readback failure recovers the same draft without creating or uploading again',async()=>{
  const options={missingAttachment:true},h=harness(options);
  assert.equal((await h.run()).status,'review');
  const writes=h.calls.filter(c=>c.method==='POST'&&c.url.startsWith(graph)).length;
  options.missingAttachment=false;
  assert.equal((await h.run()).status,'ready');
  assert.equal(h.createCount,1);
  assert.equal(h.calls.filter(c=>c.method==='POST'&&c.url.startsWith(graph)).length,writes);
});

test('attachment count limit is explicit and never reserves a draft',async()=>{
  const h=harness(),body=input();body.attachments=Array.from({length:21},()=>({...invoice}));
  assert.deepEqual(await h.run(body),{http:413,status:'too_large',...invoiceDraftLimits});
  assert.equal(h.stored,null);
});

test('legacy token exchange keeps its original scope and optional draft exchange requires Mail.ReadWrite',async()=>{
  const requests=[];
  const deps={getEnv:()=> 'fixture-secret',request:async(url,init)=>{
    requests.push(init.body.get('scope'));
    return Response.json({access_token:'fixture-access',scope:'User.Read Mail.Send'});
  }};
  await exchange({grant_type:'refresh_token',refresh_token:'fixture'},deps);
  assert.equal(requests[0],scopes);assert.ok(!requests[0].includes('Mail.ReadWrite'));
  await assert.rejects(exchange({grant_type:'refresh_token',refresh_token:'fixture'},deps,{drafts:true}),/draft_scope/);
  assert.equal(requests[1],draftScopes);
});
