import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {project,portal} from '../../supabase/functions/_shared/operator-outlook.js';
import {handlePickupPacket} from '../../supabase/functions/rr-pickup-packet/worker.js';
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
        case 'rr_office_pod_sender_grant':
          return Response.json({sender:pickupOffice,subject:'mail-owner',refresh:'fixture',revision:'1'});
      }
    }
    if (url.startsWith(project+'/storage/v1/object/authenticated/rr-lease-private/') && url.endsWith(files.at(-1).path)) {
      return new Response(seal);
    }
    if (url.includes('/oauth2/v2.0/token')) return Response.json({access_token:'test-access',scope:'mail.send'});
    if (url.includes('graph.microsoft.com/v1.0/me?')) return Response.json({id:'mail-owner',mail:opts.mail || pickupOffice});
    if (url === 'https://graph.microsoft.com/v1.0/me/sendMail') {
      assert.equal(phases.at(-1),'sending');
      assert.equal(init.headers.Authorization,'Bearer test-access');
      sent.push(JSON.parse(init.body));
      if (opts.lost) throw Error('connection dropped');
      return new Response(null,{status:opts.graph || 202});
    }
    throw Error('Unexpected request '+url);
  }};
  async function run(diff={},origin=portal) {
    const req = new Request(project+'/functions/v1/rr-pickup-packet',{method:'POST',
      headers:{origin,Authorization:'Bearer driver-session'},body:JSON.stringify({...input,...diff})});
    const res = await handlePickupPacket(req,deps);
    return {http:res.status,...await res.json()};
  }
  return {run,sent,phases,claims,input,job,files};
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
  assert.deepEqual(m.ccRecipients,address(f.input.cc));
  assert.deepEqual(m.bccRecipients,address(pickupOffice));
  assert.deepEqual(m.attachments.map(a=>a.name),['BOL-1.pdf','BOL-2.pdf','Cargo-1.jpg','Seal-1.jpg']);
  assert.deepEqual(m.attachments.map(a=>createHash('sha256').update(Buffer.from(a.contentBytes,'base64')).digest('hex')),f.files.map(f=>f.sha256));
  assert.deepEqual({subject:m.subject,body:m.body.content},pickupPacketMessage(f.input.loadNumber,false));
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
  assert.equal(m.ccRecipients[0].emailAddress.address,pickupOffice);
  assert.equal(m.attachments.length,1);
  assert.match(m.body.content,/when the driver is cleared to leave/);
  assert.doesNotMatch(pickupPacketMessage('#A\r\nB\u202E',false).subject,/[\r\n\u202E]|##/);
});

test('maximum raw size fits a single Graph write and excess bytes never trigger a partial send',async()=>{
  const bol = file('bol',Buffer.alloc(pickupMailMaxBytes-1,65));
  const f = fixture({files:[bol,file('cargo',Buffer.alloc(1))]});
  assert.equal((await f.run()).status,'accepted');
  assert.ok(Buffer.byteLength(JSON.stringify(f.sent[0]))<4_000_000);
  const tooBig = fixture({files:[bol,file('cargo',Buffer.alloc(2))]});
  assert.match((await tooBig.run()).reason,/2.9 MB/);
  assert.deepEqual(tooBig.phases,['retry']);
  assert.equal(tooBig.sent.length,0);
});

test('reject tampered actor, contact, selection, checksum, storage path and stale claim before Graph handoff',async()=>{
  const page = file('bol',Buffer.from('paperwork'));
  for (const opts of [{auth:401},{claimResponse:403},{job:{recipient:'different@example.test'}},{job:{cc:'different@example.test'}},
    {job:{loadNumber:'OTHER'}},{job:{awaitBrokerOk:true}},{job:{files:[]}},{job:{files:[page]}},{files:[file('seal',Buffer.from('seal'))]},
    {files:[{...page,sha256:'0'.repeat(64)}]},{files:[{...page,backend:'storage',path:'../../bad'}]},
    {mail:'different@example.test'},{refuse:'sending'}]) {
    const f = fixture(opts);
    assert.notEqual((await f.run()).status,'accepted');
    assert.equal(f.sent.length,0);
  }
  const f = fixture();
  for (const diff of [{loadNumber:undefined},{awaitBrokerOk:undefined},{cc:f.input.recipient},{cc:'x@example.test\nbcc:x@example.test'},{recipient:pickupOffice},
    {documentIds:[]},{documentIds:[page.id,page.id]},{documentIds:Array.from({length:26},()=>crypto.randomUUID())}]) {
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
