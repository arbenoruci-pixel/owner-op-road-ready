import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handleArrivalPodMail} from '../../supabase/functions/rr-arrival-pod-mail/worker.js';
import {project, portal} from '../../supabase/functions/_shared/operator-outlook.js';
import {arrivalDraftWithPods, arrivalEmail} from '../../app/operator/stopGuide.js';
import {domainGrant,resendUrl,legacyRecord,providerReply,verifiedRoute} from './narta-test-adapter.mjs';

const actor = crypto.randomUUID();
const loadId = crypto.randomUUID();
const action = {loadId, stopKey:'4'.repeat(32)+'-1', documentIds:[crypto.randomUUID(),crypto.randomUUID()],
  arrivedAt:'2026-12-04T14:44:00.000Z',recipient:'broker@example.test'};
const sender = 'docs@nartaexpress.com';
const stop = {kind:'delivery',number:2,place:'Example Warehouse',address:'100 Example St, Chicago, IL',zone:'America/Chicago'};

function fixture(options = {}) {
  const contents = options.contents || [Buffer.from('%PDF-1.7\nSigned delivery 1'),Buffer.from('synthetic second POD')];
  const docs = contents.map((bytes,i) => ({
    id:action.documentIds[i],name:'Delivery '+(i+1)+'.pdf',stopLabel:'Delivery '+(i+1),mime:'application/pdf',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),
    ...(i ? {backend:'storage',path:actor+'/'+loadId+'/'+action.documentIds[i]} : {backend:'database',bytes:bytes.toString('base64')}),
  }));
  if (options.alter) options.alter(docs);
  const job = {status:'preparing',jobId:crypto.randomUUID(),claim:crypto.randomUUID(),recipient:action.recipient,
    loadNumber:'SYNTH-6',stop,label:'Delivery 2',arrivedAt:action.arrivedAt,documents:docs,...options.job};
  const messages = [], marks = [], claims = [];
  const holds=[];
  const deps = {getEnv:name => name === 'SUPABASE_URL' ? project : 'fixture', async request(url,init) {
    if (url === project+'/auth/v1/user') {
      assert.equal(init.headers.Authorization,'Bearer fixture');
      return Response.json({id:actor},{status:options.authStatus || 200});
    }
    if (url.startsWith(project+'/rest/v1/rpc/')) {
      const args = JSON.parse(init.body);
      switch (url.split('/').at(-1)) {
        case 'rr_claim_arrival_pod_mail':
          assert.equal(args.p_actor,actor);
          claims.push(args);
          return Response.json(job,{status:options.claimCode || 200});
        case 'rr_advance_arrival_pod_mail':
          assert.equal(args.p_job,job.jobId);
          assert.equal(args.p_claim,job.claim);
          marks.push(args.p_status);
          return Response.json(options.abortAt !== args.p_status);
        case 'rr_broker_auto_route_context':
        case 'rr_broker_mail_route_snapshot':
          return Response.json(options.noThread?{mode:'broker'}:verifiedRoute(job.recipient,job.loadNumber));
        case 'rr_broker_hold_record':
          holds.push(args);
          return Response.json(true);
        case 'rr_broker_hold_claim': return Response.json(null);
        case 'rr_company_resend_invoice_grant':
          return Response.json({...domainGrant,...(options.badSender?{sender:'other@example.test'}:{})});
      }
    }
    if (url === project+'/storage/v1/object/authenticated/rr-lease-private/'+docs[1]?.path) return new Response(contents[1]);
    if (url.includes('/oauth2/v2.0/token')) return Response.json({access_token:'office-token',scope:'Mail.Send'});
    if (url.includes('graph.microsoft.com/v1.0/me?')) return Response.json({id:'narta',mail:options.mailbox || sender});
    if (url === resendUrl) {
      assert.equal(marks.at(-1),'sending');
      assert.equal(init.headers.Authorization,'Bearer '+domainGrant.key);
      const payload=JSON.parse(init.body);
      assert.equal(payload.from,'Narta Express LLC <docs@nartaexpress.com>');
      messages.push(legacyRecord(payload));
      if (options.timeout) throw Error('Response lost');
      return providerReply(options.graphCode || 200);
    }
    throw Error('Unexpected synthetic request '+url);
  }};
  async function run(overrides = {}) {
    const req = new Request(project+'/functions/v1/rr-arrival-pod-mail',{method:'POST',
      headers:{Origin:portal,Authorization:'Bearer fixture'},body:JSON.stringify({...action,...overrides})});
    const res = await handleArrivalPodMail(req,deps);
    return {code:res.status,...await res.json()};
  }
  return {holds,run,job,contents,messages,marks,claims};
}

test('office sends the reviewed address, canonical arrival text and every original for the authenticated actor',async () => {
  const f = fixture();
  assert.equal((await f.run({actor:crypto.randomUUID(),to:'another@example.test',body:'untrusted',subject:'other',stopLabels:['Delivery 9']})).status,'accepted');
  assert.deepEqual(f.marks,['sending','accepted']);
  assert.deepEqual(f.claims[0],{p_actor:actor,p_load_id:loadId,p_stop_key:action.stopKey,p_recipient:action.recipient,
    p_document_ids:action.documentIds,p_arrived_at:action.arrivedAt,p_status_only:false});
  const {message,saveToSentItems} = f.messages[0];
  assert.equal(saveToSentItems,true);
  const preview = arrivalEmail({load_number:'SYNTH-6'},stop,'Delivery 2',action.arrivedAt,action.recipient);
  const {thread}=verifiedRoute(action.recipient,f.job.loadNumber);
  assert.equal(message.subject,thread.subject);
  assert.deepEqual(message.ccRecipients.map(r=>r.emailAddress.address),[...thread.cc,'nartaexpress@hotmail.com']);
  assert.equal(message.internetMessageHeaders.find(h=>h.name==='In-Reply-To').value,thread.internetMessageId);
  const withPods = arrivalDraftWithPods(preview,f.job.documents);
  assert.equal(message.body.content,withPods.body);
  assert.equal(new URL(withPods.href).searchParams.get('body'),withPods.body);
  assert.match(message.body.content,/Attached PODs: Delivery 1, Delivery 2\.\n\nThank you\.$/);
  assert.equal(arrivalDraftWithPods(preview,[]),preview);
  assert.deepEqual(message.toRecipients,[{emailAddress:{address:action.recipient}}]);
  assert.deepEqual(message.attachments.map(a=>Buffer.from(a.contentBytes,'base64')),f.contents);
});

test('wrong token, stale scope/receipt, missing, duplicate, tampered and substituted originals all block sending',async () => {
  for (const options of [{authStatus:401},{claimCode:403},{abortAt:'sending'},{badSender:true},
    {job:{arrivedAt:'2026-12-04T12:00Z'}},{job:{recipient:'other@example.test'}},
    {alter:docs=>docs.pop()},{alter:docs=>{docs[0].stopLabel='Unverified';}},{alter:docs=>{docs[1].id=docs[0].id;}},
    {alter:docs=>{docs[0].sha256='0'.repeat(64);}},{alter:docs=>{docs[1].path='../'+loadId+'/'+action.documentIds[1];}}]) {
    const f = fixture(options);
    await f.run();
    assert.equal(f.messages.length,0);
  }
  const f = fixture();
  assert.equal((await f.run({documentIds:[action.documentIds[0],action.documentIds[0]]})).code,400);
  assert.equal((await f.run({recipient:'broker@example.test\r\nBcc:evil@example.test'})).code,400);
  assert.equal(f.claims.length,0);
});

test('accepted and ambiguous attempts remain single handoffs; elected status checks never trigger a send',async () => {
  for (const status of ['accepted','sending','review','ready','retry','attachment_limit']) {
    const f = fixture({job:{status}});
    assert.equal((await f.run({statusOnly:true})).status,status);
    assert.equal(f.claims[0].p_status_only,true);
    assert.equal(f.messages.length,0);
    assert.deepEqual(f.marks,[]);
  }
  const pending = fixture({job:{status:'preparing',claim:null}});
  assert.equal((await pending.run()).status,'preparing');
  assert.equal(pending.messages.length,0);
  for (const [options,status,recorded] of [[{timeout:true},'review','review'],[{graphCode:503},'review','review'],
    [{graphCode:429},'retry','retry'],[{graphCode:413},'attachment_limit','retry']]) {
    const f = fixture(options);
    assert.equal((await f.run()).status,status);
    assert.equal(f.messages.length,1);
    assert.deepEqual(f.marks,['sending',recorded]);
  }
});

test('a complete 17-page-size file fits; oversized aggregate never sends a partial packet',async () => {
  const single = [action.documentIds[0]];
  const f = fixture({contents:[Buffer.alloc(3141283,65)]});
  assert.equal((await f.run({documentIds:single})).status,'accepted');
  assert.match(f.messages[0].message.body.content,/Attached POD: Delivery 1\./);
  assert.ok(Buffer.byteLength(JSON.stringify(f.messages[0]))<=4*1024*1024);
  const grouped=fixture({contents:[Buffer.alloc(2_800_000,65),Buffer.alloc(2_800_000,66)],alter:docs=>docs.forEach(doc=>doc.name='same-name.pdf')});
  assert.equal((await grouped.run()).status,'accepted');
  assert.equal(grouped.messages.length,1);
  assert.equal(new Set(grouped.messages[0].message.attachments.map(a=>a.name)).size,2);
  for (const sizes of [[18_000_001],[9_000_000,9_000_001]]) {
    const big = fixture({contents:sizes.map(size=>Buffer.alloc(size,65))});
    assert.equal((await big.run({documentIds:action.documentIds.slice(0,sizes.length)})).status,'attachment_limit');
    assert.deepEqual(big.marks,['retry']);
    assert.equal(big.messages.length,0);
  }
});

test('delivery review sends only current-stop originals with a clearance request, independent of arrival email',async () => {
  const review = {purpose:'delivery_review',arrivedAt:null,statusOnly:false};
  const options = {job:{purpose:'delivery_review',arrivedAt:null},alter:docs=>docs.forEach(doc=>{
    doc.stopKey=action.stopKey;doc.stopLabel='Delivery 2';
  })};
  const f = fixture(options);
  assert.equal((await f.run(review)).status,'accepted');
  assert.equal(f.claims[0].p_purpose,'delivery_review');
  assert.equal(f.claims[0].p_arrived_at,null);
  const {message} = f.messages[0];
  assert.equal(message.subject,verifiedRoute(action.recipient,f.job.loadNumber).thread.subject);
  assert.match(message.body.content,/SYNTH-6/);
  assert.match(message.body.content,/Please confirm the paperwork is OK and we are clear to leave\./);
  assert.doesNotMatch(message.body.content,/I have arrived/i);
  assert.deepEqual(message.attachments.map(a=>Buffer.from(a.contentBytes,'base64')),f.contents);
  assert.equal(message.internetMessageHeaders[0].name,'X-RoadReady-Delivery-Review-Reference');
  for (const changes of [{alter:docs=>{docs[1].stopKey='different-stop';}},
    {job:{purpose:'arrival'}},{job:{purpose:'delivery_review',stop:{...stop,kind:'pickup'}}}]) {
    const blocked = fixture({...options,...changes});
    await blocked.run(review);
    assert.equal(blocked.messages.length,0);
  }
  const preview = fixture({...options,job:{status:'ready'}});
  assert.equal((await preview.run({...review,statusOnly:true})).status,'ready');
  assert.equal(preview.messages.length,0);
  assert.equal((await preview.run({...review,statusOnly:undefined})).code,400);
  assert.equal((await preview.run({...review,purpose:'something else'})).code,400);
});

test('arrival-pod-mail records a hold before attempting any submission without a verified thread',async()=>{
  const f=fixture({noThread:true});
  assert.equal((await f.run()).status,'review');
  assert.equal(f.holds.length,1);
  assert.equal(f.holds[0].p_label,'POD');
  assert.equal(f.holds[0].p_load_id,loadId);
  assert.equal(f.messages.length,0);
  assert.ok(!f.marks.includes('sending')&&!f.marks.includes('accepted'));
});
