import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {handleOfficeNotice} from '../../supabase/functions/rr-pod-notice-office/worker.js';
import {portal, project} from '../../supabase/functions/_shared/operator-outlook.js';

const office = 'nartaexpress@hotmail.com';
const ticket = 'a'.repeat(64);
const req = (body = {ticket}) => new Request(project + '/functions/v1/rr-pod-notice-office', {
  method:'POST', body:JSON.stringify(body),
});
const job = {
  carrier_user_id:'adfe5868-3256-4fc4-80a3-27acb7c77404', claim_id:'acead474-d0d1-4cb5-85f9-5f39c389fe50',
  document_id:'428fc732-c2b5-4e19-97e4-03d374204b59', load_id:'fe0b78c5-15de-4f0d-b77b-5bd41e4dbc86',
  received_at:'2026-11-27T01:10:00Z', broker:'Fixture\nBroker', load_number:'FIX-42', driver:'Fixture Driver',
};
const grant = {sender:office, subject:'fixture-subject', refresh:'fixture-refresh', revision:'v1'};

function setup(options = {}) {
  const queue = [{...job, ...options.job}], statuses = [], messages = [], writes = [], advances = [];
  let valid = options.valid !== false, reads = 0;
  const deps = {
    getEnv: name => name === 'SUPABASE_URL' ? options.project || project : name === 'RR_MAIL_MODE' ? 'verified_graph_delivery' : 'fixture',
    async request(url, init) {
      if (url.startsWith(project + '/rest/v1/rpc/')) {
        const body = JSON.parse(init.body);
        if (url.endsWith('_mail_advance')) advances.push(body);
        switch (url.split('/').pop()) {
          case 'rr_office_pod_consume_wake': {
            assert.equal(body.p_ticket, ticket);
            const accepted = valid;
            valid = false;
            return Response.json(accepted);
          }
          case 'rr_stop_notice_claim': return Response.json(queue.shift() || null);
          case 'rr_office_pod_attachment':
            assert.equal(body.p_document,job.document_id);
            assert.equal(body.p_claim,job.claim_id);
            return Response.json(options.original || {status:'unavailable'});
          case 'rr_office_pod_sender_grant': return Response.json(reads++ ? options.current || null : grant);
          case 'rr_operator_mail_save':
            writes.push(body);
            return Response.json(options.saved !== false);
          case 'rr_facility_arrival_mail_advance':
            assert.equal(options.job.notice_kind, 'facility_arrival');
            assert.equal(body.p_claim, job.claim_id);
            assert.equal(body.p_arrival, options.job.arrival_id);
            statuses.push(body.p_status);
            return Response.json(options.lease !== false);
          case 'rr_broker_arrival_mail_advance':
            assert.equal(options.job.notice_kind, 'broker_arrival');
            assert.equal(body.p_claim, job.claim_id);
            assert.equal(body.p_arrival, options.job.arrival_id);
            statuses.push(body.p_status);
            return Response.json(options.lease !== false);
          case 'rr_office_arrival_mail_advance':
            assert.equal(body.p_claim, job.claim_id);
            assert.equal(body.p_arrival, options.job.arrival_id);
            statuses.push(body.p_status);
            return Response.json(options.lease !== false);
          case 'rr_office_pod_mail_advance':
            assert.equal(body.p_claim, job.claim_id);
            assert.equal(body.p_document, job.document_id);
            statuses.push(body.p_status);
            return Response.json(options.lease !== false);
        }
      }
      if (url === 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token') {
        assert.equal(init.body.get('grant_type'),'refresh_token');
        assert.equal(init.body.get('refresh_token'),grant.refresh);
        return Response.json({access_token:'fixture-access', refresh_token:'fixture-rotated', scope:'User.Read Mail.Send'});
      }
      if (url === 'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName') {
        return Response.json({id:grant.subject, mail:options.mail || office});
      }
      if (url === 'https://graph.microsoft.com/v1.0/me/sendMail') {
        assert.equal(statuses.at(-1), 'sending');
        assert.equal(init.headers.Authorization, 'Bearer fixture-access');
        messages.push(JSON.parse(init.body));
        if (options.lost) throw Error('fixture connection dropped');
        return new Response(null, {status:options.status || 202, headers:options.headers});
      }
      throw Error('Unexpected destination');
    },
  };
  return {deps, statuses, messages, writes, queue, advances};
}

test('only the fixed Narta mailbox receives the claimed POD, with the private production link', async () => {
  const state = setup();
  assert.equal((await handleOfficeNotice(req(),state.deps)).status,204);
  assert.deepEqual(state.statuses,['sending','accepted']);
  const [{message, saveToSentItems}] = state.messages;
  assert.equal(saveToSentItems,true);
  assert.deepEqual(message.toRecipients,[{emailAddress:{address:office}}]);
  assert.equal(message.subject,'[RoadReady] POD received | Fixture Broker | Load #FIX-42');
  assert.ok(message.body.content.includes(portal+'/operator?podInvoice='+job.load_id));
  assert.ok(message.body.content.includes('RR-POD-'+job.document_id));
  assert.deepEqual(Object.keys(message).sort(),['body','subject','toRecipients']);
  assert.deepEqual(state.writes,[{p_sender:office,p_subject:grant.subject,p_refresh:'fixture-rotated',p_revision:'v1'}]);
  assert.equal((await handleOfficeNotice(req(),state.deps)).status,403);
  assert.equal(state.messages.length,1);
});

test('a correction gets its own notification and keeps its document reference', async () => {
  const state=setup({job:{addendum:true}});
  await handleOfficeNotice(req(),state.deps);
  assert.match(state.messages[0].message.subject,/POD correction received/);
  assert.match(state.messages[0].message.body.content,/correction/);
});

test('wrong project, invalid ticket, excess input, different carrier or mailbox never send', async () => {
  for (const [options, body, status, marks] of [
    [{project:'https://isolated.example'},{ticket},503,[]],
    [{},{ticket:'wrong'},400,[]],
    [{},{ticket,extra:'x'.repeat(600)},400,[]],
    [{valid:false},{ticket},403,[]],
    [{job:{carrier_user_id:'wrong'}},{ticket},204,['review']],
    [{mail:'another@example.test'},{ticket},204,['retry']],
    [{lease:false},{ticket},204,['sending']],
  ]) {
    const state=setup(options);
    assert.equal((await handleOfficeNotice(req(body),state.deps)).status,status);
    assert.deepEqual(state.statuses,marks);
    assert.equal(state.messages.length,0);
  }
});

test('concurrent refresh uses only the same authorized grant and leaves the winning revision untouched', async () => {
  for (const [current, count] of [
    [{...grant,revision:'v2'},1], [{...grant,subject:'other',revision:'v2'},0], [grant,0], [null,0],
  ]) {
    const state=setup({saved:false,current});
    await handleOfficeNotice(req(),state.deps);
    assert.equal(state.writes.length,1);
    assert.equal(state.messages.length,count);
  }
});

test('uncertain or forbidden delivery needs review; authentication and throttling remain bounded retries', async () => {
  for (const [options, disposition] of [[{lost:true},'review'],[{status:503},'review'],[{status:403},'review'],[{status:401},'retry'],[{status:429},'retry']]) {
    const state=setup(options);
    await handleOfficeNotice(req(),state.deps);
    assert.deepEqual(state.statuses,['sending',disposition]);
  }
});

test('a throttle persists the provider delay and stops the current sending batch', async () => {
  const state=setup({status:429,headers:{'Retry-After':'1800'}});
  state.queue.push({...job,document_id:'a28fc732-c2b5-4e19-97e4-03d374204b59'});
  assert.equal((await handleOfficeNotice(req(),state.deps)).status,204);
  assert.deepEqual(state.statuses,['sending','retry']);
  assert.equal(state.advances.at(-1).p_retry_after_seconds,1800);
  assert.equal(state.messages.length,1);
  assert.equal(state.queue.length,1,'Do not claim another message after Microsoft throttles this batch.');
});

test('an excessive provider delay is held for review instead of being shortened', async () => {
  const state=setup({status:429,headers:{'Retry-After':'172800'}});
  await handleOfficeNotice(req(),state.deps);
  assert.deepEqual(state.statuses,['sending','review']);
  assert.equal(state.advances.at(-1).p_reason,'graph_throttle_exceeds_retry_window');
  assert.equal(state.messages.length,1);
});

for (const notice_kind of ['arrival','broker_arrival','facility_arrival']) {
  test(notice_kind+' persists its throttle delay through the matching arrival RPC',async()=>{
    const state=setup({status:429,headers:{'Retry-After':'1800'},job:{notice_kind,arrival_id:job.document_id,
      stop_kind:'pickup',stop:{number:1},recipient:'dock@example.invalid'}});
    await handleOfficeNotice(req(),state.deps);
    assert.deepEqual(state.statuses,['sending','retry']);
    assert.equal(state.advances.at(-1).p_retry_after_seconds,1800);
    assert.equal(state.advances.at(-1).p_arrival,job.document_id);
    assert.equal(state.messages.length,1);
  });
}

for (const kind of ['pickup','delivery']) {
  test('arrival at ' + kind + ' goes only to dispatch and has its own reference', async () => {
    const state = setup({job:{notice_kind:'arrival',arrival_id:job.document_id,document_id:undefined,
      stop_kind:kind,stop:{number:2,place:'Fixture warehouse',address:'2 Test St'},
      broker_email:'ignored@example.invalid'}});
    assert.equal((await handleOfficeNotice(req(),state.deps)).status,204);
    assert.deepEqual(state.statuses,['sending','accepted']);
    assert.equal(state.messages.length,1);
    const {message}=state.messages[0];
    assert.deepEqual(message.toRecipients,[{emailAddress:{address:office}}]);
    assert.ok(message.subject.includes('Arrived at '+kind+' 2'));
    assert.ok(message.body.content.includes('2 Test St'));
    assert.ok(message.body.content.includes('RR-ARRIVAL-'+job.document_id));
    assert.ok(!message.body.content.includes('podInvoice'));
  });
}

test('reconnected arrival shows the driver tap and later server receipt in Chicago time', async () => {
  const state=setup({job:{notice_kind:'arrival',arrival_id:job.document_id,reported_at:'2026-11-25T15:30:00Z',
    stop_kind:'pickup',stop:{number:1,place:'Fixture'}}});
  await handleOfficeNotice(req(),state.deps);
  const {message}=state.messages[0];
  assert.match(message.body.content,/Arrived: Nov 25, 2026, 9:30 AM \(Chicago time\)/);
  assert.match(message.body.content,/RoadReady received the driver's report: Nov 26, 2026, 7:10 PM \(Chicago time\)/);
  assert.deepEqual(message.toRecipients,[{emailAddress:{address:office}}]);
});

for (const kind of ['pickup', 'delivery']) {
  test('broker receives a short ' + kind + ' message with stop-local time and no private workspace link', async () => {
    const recipient = 'fixture-broker@example.invalid';
    const state = setup({job:{notice_kind:'broker_arrival',arrival_id:job.document_id,
      stop_kind:kind,stop:{number:2,place:'Fixture Warehouse',zone:'America/New_York'},
      recipient,reported_at:'2026-11-26T21:15:00Z'}});
    assert.equal((await handleOfficeNotice(req(),state.deps)).status,204);
    assert.deepEqual(state.statuses,['sending','accepted']);
    const [{message}]=state.messages;
    assert.deepEqual(message.toRecipients,[{emailAddress:{address:recipient}}]);
    assert.ok(message.subject.includes(kind + ' 2'));
    assert.ok(message.body.content.includes('4:15 PM EST'));
    assert.ok(message.body.content.includes('RR-BROKER-ARRIVAL-' + job.document_id));
    assert.ok(!message.body.content.includes(portal));
  });
}

test('broker notice rejects missing, ambiguous and office-only addresses', async () => {
  for (const recipient of [undefined,office,'test@example.invalid,other@example.invalid','test@example.invalid\n']) {
    const state=setup({job:{notice_kind:'broker_arrival',arrival_id:job.document_id,
      stop_kind:'pickup',stop:{number:1},recipient}});
    await handleOfficeNotice(req(),state.deps);
    assert.deepEqual(state.statuses,['review']);
    assert.equal(state.messages.length,0);
  }
});


test('office POD preserves deployed attachment, private-link fallback, and explicit-copy behavior',async()=>{
  const bytes=Buffer.from('%PDF-1.4\nDisposable fixture\n%%EOF');
  const original={status:'ready',backend:'database',name:'fixture.pdf',mime:'application/pdf',
    size:bytes.length,bytes:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')};
  for (const copy of [false,true]) {
    const state=setup({original:{...original,copy}});
    await handleOfficeNotice(req(),state.deps);
    assert.deepEqual(state.statuses,['sending','accepted']);
    const {message}=state.messages[0];
    assert.deepEqual(message.toRecipients,[{emailAddress:{address:office}}]);
    assert.deepEqual(message.attachments,[{'@odata.type':'#microsoft.graph.fileAttachment',name:'fixture.pdf',
      contentType:'application/pdf',contentBytes:original.bytes}]);
    assert.equal(message.subject.includes('original copy'),copy);
  }
  const oversized=setup({original:{status:'too_large'}});
  await handleOfficeNotice(req(),oversized.deps);
  assert.match(oversized.messages[0].message.body.content,/exceeds the direct Hotmail attachment limit/);
  const badCopy=setup({original:{...original,copy:true,sha256:'a'.repeat(64)}});
  await handleOfficeNotice(req(),badCopy.deps);
  assert.deepEqual(badCopy.statuses,['review']);
  assert.equal(badCopy.messages.length,0);
});

for (const kind of ['pickup','delivery']) {
  test('one private text-only arrival for the requested '+kind+' contact',async()=>{
    const recipient='gate@example.invalid';
    const requestJob={notice_kind:'facility_arrival',arrival_id:job.document_id,recipient,
      stop_kind:kind,stop:{number:4,place:'Synthetic dock',zone:'America/Chicago'},
      reported_at:'2026-11-26T21:15:00Z'};
    const state=setup({job:requestJob});
    assert.equal((await handleOfficeNotice(req(),state.deps)).status,204);
    assert.deepEqual(state.statuses,['sending','accepted']);
    assert.equal(state.messages.length,1);
    const [{message}]=state.messages;
    assert.deepEqual(Object.keys(message).sort(),['body','subject','toRecipients']);
    assert.deepEqual(message.toRecipients,[{emailAddress:{address:recipient}}]);
    assert.equal(message.body.contentType,'Text');
    assert.ok(message.subject.includes(kind+' 4'));
    assert.match(message.body.content,/Synthetic dock.*3:15 PM CST/);
    assert.ok(message.body.content.includes('RR-FACILITY-ARRIVAL-'+job.document_id));
    for (const privateValue of [portal,office,job.driver,'Fixture Broker','podInvoice']) assert.ok(!message.body.content.includes(privateValue));
    for (const override of [{lease:false},{job:{...requestJob,recipient:office}},{job:{...requestJob,recipient:'a@example.invalid,b@example.invalid'}}]) {
      const blocked=setup({job:requestJob,...override});
      await handleOfficeNotice(req(),blocked.deps);
      assert.equal(blocked.messages.length,0);
    }
  });
}
