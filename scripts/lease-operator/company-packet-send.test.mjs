// Synthetic signed-in owner and mail provider. No request leaves this process.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {buildCompanyInvoicePacket} from '../../app/operator/companyInvoicePacket.js';
import {sendInvoice} from '../../app/operator/invoiceWizard.js';
import {handlePacketSend} from '../../supabase/functions/rr-company-packet-send/worker.js';
import {portal,project} from '../../supabase/functions/_shared/operator-outlook.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function example(treatment='records',embedded=false){
  const load={id:id(1),load_number:'ABC-001',broker_name:'Sample carrier',status:'delivered',
    billing_channel:'FIRSTLINE_FACTORED',load_type:'FREIGHT',final_pod_id:id(3),
    actual_delivery_date:'2026-12-05',gross_cents:240000};
  const files=new Map(),sources=[];
  async function doc(key,kind){
    const pdf=await PDFDocument.create();
    pdf.addPage().drawText(kind,{x:20,y:50});
    const bytes=await pdf.save();
    files.set(key,new File([bytes],kind+'.pdf',{type:'application/pdf'}));
    return {id:key,sha256:digest(bytes),kind,load_id:load.id,byte_size:bytes.length,
      is_ready:true,is_current:true,mime_type:'application/pdf'};
  }
  const ratecon=await doc(id(2),'ratecon'),pod=await doc(id(3),'pod'),lumper=await doc('local-'+id(4),'supporting');
  const draft={draft_id:id(6),load_id:load.id,load_number:load.load_number,broker_name:load.broker_name,
    status:'ready',gross_cents:load.gross_cents,blocking_reasons:[],
    deliveries:{total:1,covered:[{delivery:1,document_id:pod.id}]},
    notifications:[{document_id:pod.id,sha256:pod.sha256,review_status:'APPROVED',verified_for_billing:true}]};
  const billing={load_id:load.id,status:'none',revision:0};
  const date='2026-12-06';
  const charges={freightCents:245000,confirmedOverride:true,lumperIncluded:treatment==='included',
    receipts:treatment==='none'?[]:[{docId:embedded?pod.id:lumper.id,payer:treatment==='records'?'broker':'carrier',treatment,cents:14715,reference:'R-123'}]};
  const packet=await buildCompanyInvoicePacket({load,draft,billing,date,ratecon,charges,documents:[ratecon,pod,lumper],
    readFile:async d=>{
      sources.push({id:d.id,sha256:d.sha256,revision:0});
      return {file:files.get(d.id),corrected:false,revision:0};
    }});
  const bytes=Buffer.from(await packet.file.arrayBuffer());
  return {loadId:load.id,number:packet.number,date,approved:true,sources,receipts:charges.receipts,
    revision:billing.revision,freightCents:charges.freightCents,grossCents:load.gross_cents,totalCents:packet.totalCents,
    pdf:bytes.toString('base64'),sha256:digest(bytes)};
}

function setup(options={}){
  const messages=[],calls=[],claims=[],finishes=[],archives=[],dispatches=[];
  const deps={getEnv:key=>key==='SUPABASE_URL'?project:'stub',
    async request(url,init){
      calls.push(url);
      if(url===project+'/auth/v1/user'){
        assert.equal(init.headers.Authorization,'Bearer fake-owner');
        return Response.json({id:options.actor||owner});
      }
      if(url===project+'/rest/v1/rpc/rr_company_resend_invoice_grant')
        return Response.json(options.sender?{enabled:false,sender:'docs@nartaexpress.com',key:'re_stub_key_for_tests_001'}:
          {enabled:true,sender:'docs@nartaexpress.com',key:'re_stub_key_for_tests_001'});
      if(url===project+'/rest/v1/rpc/rr_company_packet_claim'){
        assert.equal(init.headers.Authorization,'Bearer stub');
        claims.push(JSON.parse(init.body));
        if(options.claim)return Response.json({status:options.claim});
        if(claims.length>1)return Response.json({status:'sending'});
        return Response.json({status:'claimed',claim_id:id(7),invoice_number:'NEX-ABC-001',load_number:'ABC-001',...options.job});
      }
      if(url===project+'/rest/v1/rpc/rr_company_packet_store'){
        assert.equal(init.headers.Authorization,'Bearer stub');
        archives.push(JSON.parse(init.body));
        if(options.archiveDropped)throw Error('Archive response lost');
        return Response.json(options.archive!==false);
      }
      if(url===project+'/rest/v1/rpc/rr_company_packet_begin_dispatch'){
        assert.equal(init.headers.Authorization,'Bearer stub');
        assert.equal(archives.length,1);
        const args=JSON.parse(init.body);
        assert.deepEqual(args,{p_load_id:id(1),p_claim_id:id(7),p_sha256:digest(Buffer.from(archives[0].p_pdf,'base64'))});
        dispatches.push(args);
        if(options.dispatchDropped)throw Error('Dispatch decision lost');
        return Response.json(options.permission??'started');
      }
      if(url==='https://api.resend.com/emails'){
        assert.equal(dispatches.length,1,'Provider retries must use the original dispatch decision.');
        assert.equal(archives.length,1,'The exact invoice must be archived before email submission.');
        assert.equal(init.headers.Authorization,'Bearer re_stub_key_for_tests_001');
        assert.equal(init.headers['Idempotency-Key'],'narta-invoice:'+id(7));
        messages.push(JSON.parse(init.body));
        if(options.dropped)throw Error('Simulated disconnect');
        return options.code?Response.json({error:'synthetic error'},{status:options.code}):
          Response.json({id:id(8)});
      }
      if(url===project+'/rest/v1/rpc/rr_company_resend_invoice_record'){
        assert.equal(JSON.parse(init.body).p_provider_message_id,id(8));
        return Response.json(true);
      }
      if(url===project+'/rest/v1/rpc/rr_company_packet_finish'){
        assert.equal(init.headers.Authorization,'Bearer stub');
        const args=JSON.parse(init.body);
        assert.equal(args.p_claim_id,id(7));
        assert.equal(args.p_load_id,id(1));
        finishes.push(args.p_status);
        return Response.json(!options.lost);
      }
      throw Error('Unexpected outbound request');
    }};
  async function send(body,origin=portal){
    const res=await handlePacketSend(new Request(project+'/functions/v1/rr-company-packet-send',{
      method:'POST',headers:{origin,Authorization:'Bearer fake-owner','Content-Type':'application/json'},body:JSON.stringify(body)}),deps);
    return (await res.json()).status;
  }
  return {send,messages,claims,finishes,calls,archives,dispatches};
}
test('exact reviewed packet, fixed FirstLine recipient and Narta CC, charging only a separate carrier expense',async()=>{
  for(const treatment of ['records','included','reimburse']){
    const f=setup(),body=await example(treatment);
    assert.equal(body.totalCents,treatment==='reimburse'?259715:245000);
    assert.equal(await f.send(body),'accepted');
    const {loadId,approved,pdf,...manifest}=body;
    assert.deepEqual(f.claims,[{p_actor:owner,p_load_id:loadId,p_packet:manifest}]);
    assert.deepEqual(f.finishes,['accepted']);
    assert.deepEqual(f.archives,[{p_actor:owner,p_load_id:loadId,p_claim_id:id(7),p_pdf:pdf}]);
    assert.deepEqual(f.dispatches,[{p_load_id:loadId,p_claim_id:id(7),p_sha256:body.sha256}]);
    assert.equal(f.messages.length,1);
    const [message]=f.messages;
    assert.deepEqual(message.to,['ffg@firstlinefundinggroup.com']);
    assert.deepEqual(message.cc,['nartaexpress@hotmail.com']);
    assert.equal(message.reply_to,'nartaexpress@hotmail.com');
    assert.equal(message.from,'Narta Express LLC <docs@nartaexpress.com>');
    assert.equal(message.subject,'Narta Express LLC | Invoice NEX-ABC-001 | Load ABC-001');
    assert.equal(message.attachments.length,1);
    assert.equal(message.attachments[0].content,pdf);
    assert.equal(message.attachments[0].filename,'NEX-ABC-001.pdf');
    assert.equal(message.text.includes('documentation only'),treatment==='records');
    assert.equal(message.text.includes('not been added again'),treatment==='included');
    assert.equal(await f.send(body),'sending');
    assert.equal(f.messages.length,1);
  }
});
test('a failed or uncertain invoice archive never calls the mail provider',async()=>{
  const body=await example();
  for(const options of [{archive:false},{archiveDropped:true}]){
    const f=setup(options);
    assert.equal(await f.send(body),'retry');
    assert.equal(f.archives.length,1);
    assert.equal(f.dispatches.length,0);
    assert.equal(f.messages.length,0);
    assert.deepEqual(f.finishes,['retry']);
    assert.ok(f.calls.every(url=>!url.startsWith('https://api.resend.com/')&&!url.startsWith('https://graph.microsoft.com/')));
  }
});
test('a return after archive and an uncertain dispatch permission both stop submission',async()=>{
  const body=await example();
  for(const [options,expected] of [[{permission:'blocked'},'retry'],[{permission:'review'},'review'],[{dispatchDropped:true},'review']]){
    const f=setup(options);
    assert.equal(await f.send(body),expected);
    assert.equal(f.archives.length,1);
    assert.equal(f.dispatches.length,1);
    assert.equal(f.messages.length,0);
    assert.deepEqual(f.finishes,[expected]);
    assert.ok(f.calls.every(url=>!url.startsWith('https://api.resend.com/')));
  }
});
test('rejects tampering with the packet, routing, payer, totals and receipt identifiers before reserving a send',async()=>{
  const f=setup(),body=await example(),receipt=body.receipts[0];
  for(const patch of [{approved:false},{approved:'true'},{to:'someone@example.test'},{sender:'someone@example.test'},
    {sha256:'e'.repeat(64)},{number:'NEX-abc'},{date:'2026-12-01'},{grossCents:-5},{totalCents:body.totalCents+1},
    {freightCents:25,totalCents:25},{sources:body.sources.slice(0,2)},{receipts:[]},
    {receipts:[{...receipt,treatment:'reimburse'}],totalCents:body.totalCents+14715},
    {receipts:[{...receipt,payer:'carrier'}]},{receipts:[receipt,receipt]},
    {receipts:[receipt,{...receipt,docId:id(3),reference:'r123'}]},
    {sources:[...body.sources,body.sources[1]]},
    {sources:[...body.sources,{...body.sources[1],id:id(10)}]},
    {pdf:'JVBERi0xLjQKJSVFT0Y=',sha256:digest('%PDF-1.4\n%%EOF')},
    {pdf:'JVBERi0'+'A'.repeat(3850000)}]){
    assert.equal(await f.send({...body,...patch}),'invalid');
  }
  assert.equal(f.claims.length,0);
  assert.equal(f.messages.length,0);
});
test('only the authenticated owner may use the verified mailbox, and stale or already submitted loads are blocked',async()=>{
  const body=await example();
  const foreign=setup();
  assert.equal(await foreign.send(body,'https://other.example.test'),'denied');
  assert.deepEqual(foreign.calls,[]);
  for(const [options,status] of [[{actor:id(6)},'denied'],[{sender:'other@example.test'},'retry'],
    [{claim:'accepted'},'invoiced'],[{claim:'sending'},'sending'],[{claim:'review'},'review'],
    [{claim:'stale'},'stale'],[{claim:'denied'},'denied'],[{job:{load_number:'OTHER'}},'review']]){
    const f=setup(options);
    assert.equal(await f.send(body),status);assert.equal(f.messages.length,0);
    if(options.actor)assert.equal(f.claims.length,0);
  }
});
test('uncertain provider results or missing final audit stay locked after bounded same-key recovery',async()=>{
  const body=await example();
  for(const [options,status] of [[{dropped:true},'review'],[{lost:true},'review'],[{code:503},'review'],[{code:429},'review']]){
    const f=setup(options);
    assert.equal(await f.send(body),status);assert.equal(f.messages.length,options.dropped||options.code===503?2:1);
    assert.deepEqual(f.finishes,[options.lost?'accepted':status]);
  }
});

test('UI sender and worker agree on the preview and manifest, including an imported receipt',async()=>{
  const body=await example('reimburse');
  const f=setup();
  const client={functions:{invoke:async(name,{body:sent})=>{
    assert.equal(name,'rr-company-packet-send');
    assert.deepEqual(sent,body);
    return {data:{status:await f.send(sent)}};
  }}};
  const load={id:body.loadId,gross_cents:body.grossCents};
  const draft={officeBilling:{revision:body.revision}};
  const packet={file:new File([Buffer.from(body.pdf,'base64')],body.number+'.pdf',{type:'application/pdf'}),
    date:body.date,number:body.number,totalCents:body.totalCents,
    sources:body.sources.map(({revision,...doc})=>({doc,revision}))};
  const charges={freightCents:body.freightCents,receipts:body.receipts};
  assert.equal(await sendInvoice(client,load,draft,packet,charges),'accepted');
  assert.equal(f.messages.length,1);
  client.functions.invoke=async()=>{throw Error('Lost HTTP response');};
  assert.equal(await sendInvoice(client,load,draft,packet,charges),'review');
  assert.equal(f.messages.length,1);
});

test('no receipt and a receipt embedded in an approved POD each preserve three pages',async()=>{
  for(const treatment of ['none','records','reimburse']){
    const f=setup(),body=await example(treatment,true);
    assert.equal(body.totalCents,treatment==='reimburse'?259715:245000);
    assert.equal(body.sources.length,2);
    assert.equal(await f.send(body),'accepted');
    const bytes=Buffer.from(f.messages[0].attachments[0].content,'base64');
    assert.equal((await PDFDocument.load(bytes)).getPageCount(),3);
  }
});
