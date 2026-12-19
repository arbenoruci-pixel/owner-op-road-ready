import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handleBrokerBol} from '../../supabase/functions/rr-broker-bol/worker.js';
import {project, portal} from '../../supabase/functions/_shared/operator-outlook.js';
import {domainGrant,resendUrl,legacyRecord,providerReply,verifiedRoute} from './narta-test-adapter.mjs';

const actor = 'cab4bc2e-760c-4535-9e2b-33aed75bd765';
const action = {loadId:'a3788931-138b-43ea-b2ab-900ff1858d86',documentId:'59aedd33-ae8a-44d2-b4d8-ef2a56fc6ed5',stopKey:'2'.repeat(32)+'-1',recipient:'assigned@example.test'};
const sender = 'docs@nartaexpress.com';

function fixture(options={}) {
  const bytes = options.original || Buffer.from('%PDF-1.5\nexample signed BOL');
  const job = {jobId:crypto.randomUUID(),claim:crypto.randomUUID(),status:'preparing',recipient:action.recipient,
    name:'Signed BOL.pdf',mime:'application/pdf',loadNumber:'TEST-17',backend:'database',size:bytes.length,
    bytes:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex'),...options.job};
  const sent=[], phases=[];
  const holds=[];
  const deps = {getEnv:name=>name==='SUPABASE_URL'?project:'fixture',async request(url,opts) {
    if (url===project+'/auth/v1/user') {
      assert.equal(opts.headers.Authorization,'Bearer driver-fixture');
      return Response.json({id:actor},{status:options.authStatus||200});
    }
    if (url.startsWith(project+'/rest/v1/rpc/')) {
      const body=JSON.parse(opts.body);
      switch (url.split('/').at(-1)) {
        case 'rr_claim_broker_bol_mail':
          assert.equal(body.p_actor,actor);assert.equal(body.p_recipient,action.recipient);
          return Response.json(job);
        case 'rr_broker_auto_route_context':
        case 'rr_broker_mail_route_snapshot':
          return Response.json(options.noThread?{mode:'broker'}:verifiedRoute(job.recipient,job.loadNumber));
        case 'rr_broker_hold_record':
          holds.push(body);
          return Response.json(true);
        case 'rr_broker_hold_claim': return Response.json(null);
        case 'rr_company_resend_invoice_grant':
          return Response.json({...domainGrant,...(options.badSender?{sender:'invalid@example.test'}:{})});
        case 'rr_advance_broker_bol_mail':
          assert.equal(body.p_claim,job.claim);phases.push(body.p_status);
          return Response.json(!(options.changed && body.p_status==='sending'));
      }
    }
    if (url.includes('/oauth2/v2.0/token')) return Response.json({access_token:'narta-access',scope:'mail.send'});
    if (url.includes('graph.microsoft.com/v1.0/me?')) return Response.json({id:'narta',mail:options.mail||sender});
    if (url===project+'/storage/v1/object/authenticated/rr-lease-private/'+job.path) return new Response(bytes);
    if (url===resendUrl) {
      assert.equal(phases.at(-1),'sending');
      assert.equal(opts.headers.Authorization,'Bearer '+domainGrant.key);
      sent.push(legacyRecord(JSON.parse(opts.body)));
      if (options.ambiguous) throw Error('Disconnected');
      return providerReply(options.graphStatus||200);
    }
    throw Error('Unexpected '+url);
  }};
  async function run(diff={}) {
    const req=new Request(project+'/functions/v1/rr-broker-bol',{method:'POST',headers:{Origin:portal,Authorization:'Bearer driver-fixture'},body:JSON.stringify({...action,...diff})});
    return handleBrokerBol(req,deps);
  }
  return {holds,sent,phases,bytes,run};
}

test('broker Reply All contains the exact verified original and records provider acceptance once',async()=>{
  const f=fixture();
  assert.deepEqual(await (await f.run({actor:crypto.randomUUID(),to:'other@example.test',bytes:'fake'})).json(),{status:'accepted',recipient:action.recipient});
  assert.deepEqual(f.phases,['sending','accepted']);
  assert.deepEqual(f.sent[0].message.toRecipients,[{emailAddress:{address:action.recipient}}]);
  const {thread}=verifiedRoute(action.recipient,'TEST-17');
  assert.equal(f.sent[0].message.subject,thread.subject);
  assert.deepEqual(f.sent[0].message.ccRecipients.map(r=>r.emailAddress.address),[...thread.cc,'nartaexpress@hotmail.com']);
  assert.equal(f.sent[0].message.internetMessageHeaders.find(h=>h.name==='In-Reply-To').value,thread.internetMessageId);
  assert.deepEqual(Buffer.from(f.sent[0].message.attachments[0].contentBytes,'base64'),f.bytes);
  assert.equal(f.sent[0].saveToSentItems,true);
  assert.match(f.sent[0].message.body.content,/Please confirm the paperwork is OK and we are clear to leave\./);
});
test('storage-backed original supported; full-size attachment remains under Microsoft simple-send limit',async()=>{
  const f=fixture({original:Buffer.alloc(2900000,65),job:{backend:'storage',path:actor+'/'+action.loadId+'/'+action.documentId}});
  assert.equal((await (await f.run()).json()).status,'accepted');
  assert.ok(Buffer.byteLength(JSON.stringify(f.sent[0]))<4000000);
});
test('signed-in driver, approved mailbox, attachment integrity and current assigned contact are checked before external send',async()=>{
  for (const opts of [{authStatus:401},{job:{sha256:'0'.repeat(64)}},{badSender:true},{changed:true},
    {job:{size:2900001}},{job:{recipient:'other@example.test'}},{job:{backend:'storage',path:'../../other'}}]) {
    const f=fixture(opts); await f.run(); assert.equal(f.sent.length,0);
  }
});
test('accepted, pending and ambiguous dispatches cannot create another provider call; Graph rejection permits explicit retry',async()=>{
  for (const status of ['accepted','sending','review','unavailable']) {
    const f=fixture({job:{status}});assert.equal((await (await f.run()).json()).status,status);assert.equal(f.sent.length,0);
  }
  for (const [options,status] of [[{ambiguous:true},'review'],[{graphStatus:503},'review'],[{graphStatus:429},'retry']]) {
    const f=fixture(options);assert.equal((await (await f.run()).json()).status,status);assert.deepEqual(f.phases,['sending',status]);
  }
});

test('broker-pickup-bol records a hold before attempting any submission without a verified thread',async()=>{
  const f=fixture({noThread:true});
  assert.equal((await (await f.run()).json()).status,'review');
  assert.equal(f.holds.length,1);
  assert.equal(f.holds[0].p_label,'Loaded / BOL');
  assert.equal(f.holds[0].p_load_id,action.loadId);
  assert.equal(f.sent.length,0);
  assert.ok(!f.phases.includes('sending')&&!f.phases.includes('accepted'));
});
