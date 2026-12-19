import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {project,portal} from '../../supabase/functions/_shared/operator-outlook.js';
import {handlePickupPacket} from '../../supabase/functions/rr-pickup-packet/worker.js';
import {domainGrant,resendUrl,legacyRecord,providerReply,verifiedRoute} from './narta-test-adapter.mjs';
import {pickupOffice,pickupPacketMessage,pickupMailMaxBytes} from '../../supabase/functions/rr-pickup-packet/message.js';

const actor = crypto.randomUUID(), loadId = crypto.randomUUID(), stopKey = 'a'.repeat(32) + '-1';
function file(kind,bytes,backend='database') {
  const id = crypto.randomUUID();
  return {id,kind,name:'do-not-disclose.jpg',size:bytes.length,mime:kind === 'bol' ? 'application/pdf' : 'image/jpeg',
    sha256:createHash('sha256').update(bytes).digest('hex'),backend,path:[actor,loadId,id].join('/'),
    bytes:backend === 'database' ? bytes.toString('base64') : null};
}

function fixture(opts={}) {
  const seal = Buffer.from('seal photograph');
  const files = opts.files || [file('bol',Buffer.from('%PDF-1.5\npage one')),file('bol',Buffer.from('%PDF-1.5\npage two')),
    file('cargo',Buffer.from('cargo photograph')),file('seal',seal,'storage')];
  const input = {loadId,stopKey,documentIds:files.map(f=>f.id),recipient:'broker@example.test',cc:opts.cc || 'driver@example.test',
    loadNumber:'TEST-602',awaitBrokerOk:opts.awaitBrokerOk ?? false};
  const job = {...input,jobId:crypto.randomUUID(),claim:crypto.randomUUID(),status:'preparing',
    files:files.slice().reverse(),source:'app',...opts.job};
  const sent = [], phases = [], claims = [];
  const holds=[];
  const deps = {getEnv:name=>name==='SUPABASE_URL'?project:'fixture',async request(url,init) {
    if (url === project+'/auth/v1/user') {
      assert.equal(init.headers.Authorization,'Bearer driver-session');
      return Response.json({id:actor},{status:opts.auth || 200});
    }
    if (url.startsWith(project+'/rest/v1/rpc/')) {
      const body = JSON.parse(init.body);
      switch(url.split('/').at(-1)) {
        case 'rr_claim_pickup_mail':
          claims.push(body);
          return Response.json(job,{status:opts.claimResponse || 200});
        case 'rr_advance_pickup_mail':
          assert.equal(body.p_claim,job.claim);
          assert.equal(body.p_job,job.jobId);
          phases.push(body.p_status);
          return Response.json(opts.refuse !== body.p_status);
        case 'rr_broker_auto_route_context':
        case 'rr_broker_mail_route_snapshot':
          return Response.json(opts.noThread?{mode:'broker'}:verifiedRoute(job.recipient,job.loadNumber));
        case 'rr_broker_hold_record':
          holds.push(body);
          return Response.json(true);
        case 'rr_broker_hold_claim': return Response.json(null);
        case 'rr_company_resend_invoice_grant':
          return Response.json({...domainGrant,...(opts.badSender?{sender:'invalid@example.test'}:{})});
      }
    }
    if (url.startsWith(project+'/storage/v1/object/authenticated/rr-lease-private/') && url.endsWith(files.at(-1).path)) {
      return new Response(seal);
    }
    if (url.includes('/oauth2/v2.0/token')) return Response.json({access_token:'test-access',scope:'mail.send'});
    if (url.includes('graph.microsoft.com/v1.0/me?')) return Response.json({id:'mail-owner',mail:opts.mail || pickupOffice});
    if (url === resendUrl) {
      assert.equal(phases.at(-1),'sending');
      assert.equal(init.headers.Authorization,'Bearer '+domainGrant.key);
      sent.push(legacyRecord(JSON.parse(init.body)));
      if (opts.lost) throw Error('connection dropped');
      return providerReply(opts.graph || 200);
    }
    throw Error('Unexpected request '+url);
  }};
  async function run(diff={},origin=portal) {
    const req = new Request(project+'/functions/v1/rr-pickup-packet',{method:'POST',
      headers:{origin,Authorization:'Bearer driver-session'},body:JSON.stringify({...input,...diff})});
    const res = await handlePickupPacket(req,deps);
    return {http:res.status,...await res.json()};
  }
  return {holds,run,sent,phases,claims,input,job,files};
}

test('one Narta message attaches precisely the reviewed BOL pages, cargo and seal, CCs the driver and copies the office',async()=>{
  const f = fixture();
  const result = await f.run({actor:crypto.randomUUID(),from:'other@example.test',to:'other@example.test',bcc:'fake@example.test',body:'ignore'});
  assert.equal(result.status,'accepted');
  assert.ok(Number.isFinite(Date.parse(result.sentAt)));
  assert.deepEqual(f.claims,[{p_actor:actor,p_load_id:loadId,p_stop_key:stopKey,p_document_ids:f.input.documentIds,
    p_recipient:f.input.recipient,p_cc:f.input.cc}]);
  assert.deepEqual(f.phases,['sending','accepted']);
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].saveToSentItems,true);
  const {message:m} = f.sent[0];
  const address = address => [{emailAddress:{address}}];
  assert.deepEqual(m.toRecipients,address(f.input.recipient));
  const {thread}=verifiedRoute(f.input.recipient,f.input.loadNumber);
  assert.deepEqual(m.ccRecipients,[...thread.cc,f.input.cc,pickupOffice].flatMap(address));
  assert.equal(m.internetMessageHeaders.find(h=>h.name==='In-Reply-To').value,thread.internetMessageId);
  assert.equal(m.bccRecipients,undefined);
  assert.deepEqual(m.attachments.map(a=>a.name),['BOL-1.pdf','BOL-2.pdf','Cargo-1.jpg','Seal-1.jpg']);
  assert.deepEqual(m.attachments.map(a=>createHash('sha256').update(Buffer.from(a.contentBytes,'base64')).digest('hex')),f.files.map(f=>f.sha256));
  assert.equal(m.subject,thread.subject);
  assert.equal(m.body.content,pickupPacketMessage(f.input.loadNumber,false).body);
  assert.doesNotMatch(m.body.content,/departed|en route|clear to leave/i);
  assert.equal(result.claim,undefined);
  assert.equal(result.files,undefined);
});

test('carrier driver receives one office copy, broker clearance is requested only when needed, duplicate bytes are suppressed',async()=>{
  const page = file('bol',Buffer.from('duplicate'));
  const f = fixture({cc:pickupOffice,awaitBrokerOk:true,files:[page,{...page,id:crypto.randomUUID()}]});
  assert.equal((await f.run()).status,'accepted');
  const {message:m} = f.sent[0];
  assert.equal(m.bccRecipients,undefined);
  assert.deepEqual(m.ccRecipients.map(r=>r.emailAddress.address),[...verifiedRoute(f.input.recipient,f.input.loadNumber).thread.cc,pickupOffice]);
  assert.equal(m.attachments.length,1);
  assert.match(m.body.content,/when the driver is cleared to leave/);
  assert.doesNotMatch(pickupPacketMessage('#A\r\nB\u202E',false).subject,/[\r\n\u202E]|##/);
});

test('maximum raw size fits the verified domain envelope and excess bytes never trigger a partial send',async()=>{
  const bol = file('bol',Buffer.alloc(pickupMailMaxBytes-1,65));
  const f = fixture({files:[bol,file('cargo',Buffer.alloc(1))]});
  assert.equal((await f.run()).status,'accepted');
  assert.ok(Buffer.byteLength(JSON.stringify(f.sent[0]))<24_500_000);
  const tooBig = fixture({files:[bol,file('cargo',Buffer.alloc(2))]});
  assert.match((await tooBig.run()).reason,/size limit/);
  assert.deepEqual(tooBig.phases,['retry']);
  assert.equal(tooBig.sent.length,0);
});

test('reject tampered actor, contact, selection, checksum, storage path and stale claim before Graph handoff',async()=>{
  const page = file('bol',Buffer.from('paperwork'));
  for (const opts of [{auth:401},{claimResponse:403},{job:{recipient:'different@example.test'}},{job:{cc:'different@example.test'}},
    {job:{loadNumber:'OTHER'}},{job:{awaitBrokerOk:true}},{job:{files:[]}},{job:{files:[page]}},{files:[file('seal',Buffer.from('seal'))]},
    {files:[{...page,sha256:'0'.repeat(64)}]},{files:[{...page,backend:'storage',path:'../../bad'}]},
    {badSender:true},{refuse:'sending'}]) {
    const f = fixture(opts);
    assert.notEqual((await f.run()).status,'accepted');
    assert.equal(f.sent.length,0);
  }
  const f = fixture();
  for (const diff of [{loadNumber:undefined},{awaitBrokerOk:undefined},{cc:f.input.recipient},{cc:'x@example.test\nbcc:x@example.test'},{recipient:pickupOffice},
    {documentIds:[]},{documentIds:[page.id,page.id]},{documentIds:[page.id,'invalid ID']}]) {
    assert.equal((await f.run(diff)).http,400);
  }
  assert.equal((await f.run({},'https://other.example.test')).http,403);
  assert.equal(f.claims.length,0);
});

test('an existing acceptance or unresolved attempt never causes a second provider call',async()=>{
  for (const status of ['accepted','sending','review','unavailable','preparing']) {
    const f = fixture({job:{status,claim:null,source:'outlook'}});
    assert.equal((await f.run()).status,status);
    assert.equal(f.sent.length,0);
  }
  for (const [opts,status] of [[{lost:true},'review'],[{graph:503},'review'],[{graph:413},'retry'],[{graph:429},'retry']]) {
    const f = fixture(opts);
    assert.equal((await f.run()).status,status);
    assert.deepEqual(f.phases,['sending',status]);
    assert.equal(f.sent.length,1);
  }
  const lostReceipt = fixture({refuse:'accepted'});
  assert.equal((await lostReceipt.run()).status,'review');
  assert.deepEqual(lostReceipt.phases,['sending','accepted']);
  assert.equal(lostReceipt.sent.length,1);
});

function multipart(files,start,end,part,parts,opts={}) {
  return fixture({...opts,files,job:{part,parts,sentParts:part-1,offset:start,count:files.length,
    files:files.slice(start,end),...opts.job}});
}

test('one action can continue through more than 25 files, with a resumed photo-only second part and no repeated BOL',async()=>{
  const files = Array.from({length:28},(_,i)=>file(i<25?'bol':i<27?'cargo':'seal',Buffer.from('file-' + i)));
  const first = multipart(files,0,25,1,2,{awaitBrokerOk:true});
  const next = await first.run();
  assert.equal(next.status,'continue');
  assert.deepEqual([next.sentParts,next.part,next.parts,next.count],[1,1,2,28]);
  assert.deepEqual(next.documentIds,first.input.documentIds);
  assert.equal(first.sent.length,1);
  assert.deepEqual(first.phases,['sending','accepted']);
  assert.equal(first.sent[0].message.attachments.length,25);
  assert.equal(first.sent[0].message.subject,verifiedRoute(first.input.recipient,first.input.loadNumber).thread.subject);
  assert.match(first.sent[0].message.body.content,/1 of 2/);
  assert.doesNotMatch(first.sent[0].message.body.content,/cleared to leave/);
  const second = multipart(files,25,28,2,2,{awaitBrokerOk:true});
  const done = await second.run(first.input);
  assert.equal(done.status,'accepted');
  assert.deepEqual([done.sentParts,done.part,done.parts,done.count],[2,2,2,28]);
  assert.deepEqual(second.claims[0].p_document_ids,first.input.documentIds);
  assert.equal(second.sent.length,1);
  assert.deepEqual(second.phases,['sending','accepted']);
  assert.equal(second.sent[0].message.subject,first.sent[0].message.subject);
  assert.match(second.sent[0].message.body.content,/2 of 2/);
  assert.match(second.sent[0].message.body.content,/cleared to leave/);
  assert.deepEqual(second.sent[0].message.attachments.map(a=>a.name),['Part-2-Cargo-1.jpg','Part-2-Cargo-2.jpg','Part-2-Seal-1.jpg']);
  const all = [...first.sent,...second.sent].flatMap(m=>m.message.attachments.map(a=>a.contentBytes));
  assert.deepEqual(all,files.map(f=>f.bytes));
});

test('the full ID list may exceed 4 KiB, and multi-megabyte packets are bounded per Outlook request',async()=>{
  const pages = Array.from({length:160},(_,i)=>file('bol',Buffer.from('scan-'+i)));
  const many = multipart(pages,0,25,1,7);
  assert.ok(JSON.stringify(many.input).length>4096);
  assert.equal((await many.run()).status,'continue');
  assert.equal(many.sent[0].message.attachments.length,25);
  const files = [file('bol',Buffer.alloc(2_000_000,65)),file('cargo',Buffer.alloc(2_000_000,66))];
  const combined=fixture({files});
  assert.equal((await combined.run()).status,'accepted');
  assert.equal(combined.sent.length,1);assert.equal(combined.sent[0].message.attachments.length,2);
  // Previously claimed smaller multipart boundaries remain valid.
  for (const part of [1,2]) {
    const f = multipart(files,part-1,part,part,2);
    assert.equal((await f.run()).status,part===1?'continue':'accepted');
    assert.equal(f.sent.length,1);
    assert.equal(f.sent[0].message.attachments[0].contentBytes,files[part-1].bytes);
    assert.ok(Buffer.byteLength(JSON.stringify(f.sent[0]))<24_500_000);
  }
});

test('never continue after ambiguous acceptance, a lost receipt, stale documents, invalid part boundaries or missing BOL',async()=>{
  const files = [file('bol',Buffer.from('test BOL')),file('cargo',Buffer.from('cargo')),file('seal',Buffer.from('seal'))];
  for (const opts of [{lost:true},{graph:503},{refuse:'accepted'}]) {
    const f = multipart(files,0,1,1,2,opts);
    assert.equal((await f.run()).status,'review');
    assert.equal(f.sent.length,1);
  }
  for (const job of [{part:3},{sentParts:0},{parts:4},{count:2},{offset:0},{offset:2},{files:[files[0],files[2]]},
    {documentIds:files.map(f=>f.id).reverse()},{documentIds:[files[1].id,files[2].id]}]) {
    const f = multipart(files,1,3,2,2,{job});
    assert.equal((await f.run()).status,'retry');
    assert.equal(f.sent.length,0);
  }
  const bad = multipart([files[1],files[0],files[2]],0,1,1,2);
  assert.equal((await bad.run()).status,'retry');
  assert.equal(bad.sent.length,0);
  const rejected = multipart(files,1,3,2,2,{graph:429});
  const retry = await rejected.run();
  assert.equal(retry.status,'retry');
  assert.equal(retry.sentParts,1);
  assert.deepEqual(retry.documentIds,files.map(f=>f.id));
});

test('a cached one-email review may interleave photos, without accepting substituted IDs or reordered multipart claims',async()=>{
  const bol = file('bol',Buffer.from('page'));
  const cargo = file('cargo',Buffer.from('truck'));
  const seal = file('seal',Buffer.from('lock'));
  const docs = [bol,seal,cargo];
  const canonical = [bol.id,cargo.id,seal.id];
  const old = multipart(docs,0,3,1,1,{job:{documentIds:canonical,files:[bol,cargo,seal]}});
  assert.equal((await old.run()).status,'accepted');
  assert.deepEqual(old.sent[0].message.attachments.map(a=>a.name),['BOL-1.pdf','Cargo-1.jpg','Seal-1.jpg']);
  for (const documentIds of [[bol.id,cargo.id,cargo.id],[bol.id,cargo.id,crypto.randomUUID()]]) {
    const changed = multipart(docs,0,3,1,1,{job:{documentIds}});
    assert.equal((await changed.run()).status,'retry');
    assert.equal(changed.sent.length,0);
  }
  const multi = multipart(docs,0,1,1,2,{job:{documentIds:canonical}});
  assert.equal((await multi.run()).status,'retry');
  assert.equal(multi.sent.length,0);
});

test('pickup-packet-mail records a hold before attempting any submission without a verified thread',async()=>{
  const f=fixture({noThread:true});
  assert.equal((await f.run()).status,'review');
  assert.equal(f.holds.length,1);
  assert.equal(f.holds[0].p_label,'Loaded / BOL');
  assert.equal(f.holds[0].p_load_id,loadId);
  assert.equal(f.sent.length,0);
  assert.ok(!f.phases.includes('sending')&&!f.phases.includes('accepted'));
});
