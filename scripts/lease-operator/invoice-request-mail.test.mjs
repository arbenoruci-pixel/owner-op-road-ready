import assert from 'node:assert/strict';
import test from 'node:test';
import {handleInvoiceRequest} from '../../supabase/functions/rr-invoice-request/worker.js';
import {portal, project} from '../../supabase/functions/_shared/operator-outlook.js';

const office = 'nartaexpress@hotmail.com';
const loadId = crypto.randomUUID();
const claim = crypto.randomUUID();
const actor = crypto.randomUUID();
const grant = {enabled:true,sender:'docs@nartaexpress.com',key:'re_synthetic_sender_key_123456789'};
const env = {
  SUPABASE_URL:project, SUPABASE_ANON_KEY:'fixture-anon',
  SUPABASE_SERVICE_ROLE_KEY:'secret-service', RR_OPERATOR_MAIL_CLIENT_SECRET:'secret-client',
};
const secrets = /secret-|fixture-subject|fixture-anon|private-error/;
const headers = {Origin:portal, Authorization:'Bearer secret-user', 'Content-Type':'application/json'};

function input(overrides = {}) {
  const method = overrides.method || 'POST';
  return new Request(project+'/functions/v1/rr-invoice-request',{
    method,headers:{...headers,...overrides.headers},
    body:method === 'POST' ? overrides.body ?? JSON.stringify({loadId}) : undefined,
  });
}

test('only the production portal can preflight or submit from a browser', async () => {
  const f = fixture();
  const res = await handleInvoiceRequest(input({method:'OPTIONS',headers:{Authorization:''}}), f.deps);
  assert.equal(res.status,204);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'),portal);
  assert.match(res.headers.get('Access-Control-Allow-Headers'),/authorization/);
  assert.match(res.headers.get('Access-Control-Allow-Methods'),/POST/);
  for (const method of ['POST','OPTIONS']) {
    const blocked = await handleInvoiceRequest(input({method,headers:{Origin:portal+'.example.test'}}),f.deps);
    assert.equal(blocked.status,403);
    assert.notEqual(blocked.headers.get('Access-Control-Allow-Origin'),portal+'.example.test');
  }
  assert.equal((await f.run({method:'GET'})).code,405);
  assert.deepEqual(f.calls,[]);
});

test('bad credentials, invalid or oversized payloads and recipient overrides stop at the edge', async () => {
  const f = fixture();
  for (const Authorization of ['','Basic secret-user','Bearer a,b','Bearer a b']) {
    assert.equal((await f.run({headers:{Authorization}})).code,401);
  }
  for (const body of ['{','null','{}',' '.repeat(513)+JSON.stringify({loadId}),JSON.stringify({loadId:[loadId]}),
    JSON.stringify({loadId:'../other'}),JSON.stringify({loadId,to:'broker@example.test'}),
    JSON.stringify({loadId,actor:crypto.randomUUID()}),JSON.stringify({loadId,subject:'forged',gross_cents:1})]) {
    assert.equal((await f.run({body})).code,400);
  }
  assert.equal((await f.run({headers:{'Content-Type':'text/plain'}})).code,415);
  assert.deepEqual(f.calls,[]);
});

test('missing keys and other projects cannot route credentials to a different origin',async () => {
  for (const config of [{SUPABASE_URL:project+'.example.test'},{SUPABASE_SERVICE_ROLE_KEY:''},{SUPABASE_ANON_KEY:''}]) {
    const f = fixture({config});
    assert.equal((await f.run()).code,503);
    assert.deepEqual(f.calls,[]);
  }
});

const job = {
  status:'claimed',claim_id:claim,load_id:loadId,carrier_user_id:'adfe5868-3256-4fc4-80a3-27acb7c77404',
  load_number:'00042',broker:'Fixture\nBroker',driver:'Demo\u202e Driver',gross_cents:390025,
  pickup_address:'Carteret, NJ',delivery_address:'Plymouth, MN',pod_count:3,has_draft:true,
};

function fixture(options = {}) {
  const calls = [], messages = [], marks = [];
  const config = {...env,...options.config};
  let locked;
  const deps = {getEnv:name => config[name],async request(url, init) {
    calls.push({url,init});
    if (url === project+'/auth/v1/user') {
      if (options.authDrop) throw Error('private-error secret-user');
      return Response.json({id:options.actor ?? actor,error:'private-error'},{status:options.authCode || 200});
    }
    if (url === 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token') {
      return Response.json({access_token:'secret-outlook',scope:options.scope || 'Mail.Send User.Read',
        refresh_token:'secret-rotated'}, {status:options.tokenCode || 200});
    }
    if (url === 'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName') {
      return Response.json({id:grant.subject,mail:options.mailbox || office});
    }
    if (url === 'https://api.resend.com/emails') {
      const p=JSON.parse(init.body);
      messages.push({message:{subject:p.subject,body:{contentType:'Text',content:p.text},
        toRecipients:p.to.map(address=>({emailAddress:{address}}))},saveToSentItems:true,from:p.from,cc:p.cc});
      if (options.drop) throw Error('private-error secret-outlook');
      return Response.json(options.badReceipt?{}:{id:crypto.randomUUID()},{status:options.graphCode || 200});
    }
    if (!url.startsWith(project+'/rest/v1/rpc/')) throw Error('Unexpected synthetic request');
    const body = JSON.parse(init.body);
    switch (url.split('/').at(-1)) {
      case 'rr_company_resend_invoice_grant': return Response.json({...grant,...options.grant});
      case 'rr_operator_mail_save': return Response.json(true);
      case 'rr_company_invoice_claim':
        if (options.claimDrop) throw Error('private-error secret-service');
        if (options.claimCode) return new Response('private-error',{status:options.claimCode});
        if (locked) return Response.json({status:locked});
        locked = 'sending';
        return Response.json({...job,...options.job});
      case 'rr_company_invoice_finish':
        marks.push(body);
        if (options.finishDrop) throw Error('private-error secret-service');
        if (options.finishDenied) return Response.json(false);
        locked = body.p_status === 'retry' ? null : body.p_status;
        return Response.json(true);
    }
    throw Error('Unexpected RPC');
  }};
  async function run(overrides = {}) {
    const res = await handleInvoiceRequest(input(overrides),deps);
    const text = await res.text();
    assert.doesNotMatch(text,secrets);
    assert.equal(res.headers.get('Cache-Control'),'no-store');
    return {code:res.status,...JSON.parse(text)};
  }
  return {run,deps,calls,messages,marks};
}

test('verified actor and service-only claim produce one fixed office message with a private Company Control link',async () => {
  const f = fixture({job:{recipient:'broker@example.test',ccRecipients:['fake@example.test'],link:'https://evil.example.test'}});
  assert.deepEqual(await f.run(),{code:200,status:'accepted'});
  assert.deepEqual(f.marks,[{p_load_id:loadId,p_claim_id:claim,p_status:'accepted'}]);
  const [auth,claimCall,grantCall,send,finish] = f.calls;
  assert.equal(auth.url,project+'/auth/v1/user');
  assert.deepEqual(auth.init.headers,{Authorization:headers.Authorization,apikey:env.SUPABASE_ANON_KEY});
  assert.equal(claimCall.url,project+'/rest/v1/rpc/rr_company_invoice_claim');
  assert.deepEqual(JSON.parse(claimCall.init.body),{p_load_id:loadId,p_actor:actor});
  for (const step of [claimCall,grantCall,finish]) {
    assert.equal(step.init.headers.Authorization,'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(step.init.headers.apikey,env.SUPABASE_SERVICE_ROLE_KEY);
  }
  assert.equal(grantCall.url,project+'/rest/v1/rpc/rr_company_resend_invoice_grant');
  assert.equal(send.init.headers.Authorization,'Bearer '+grant.key);
  assert.equal(send.init.redirect,'error');
  assert.equal(f.messages[0].from,'Narta Express LLC <docs@nartaexpress.com>');
  assert.equal(f.messages[0].cc,undefined);
  assert.equal(JSON.parse(send.init.body).reply_to,office);
  assert.equal(f.messages.length,1);
  const {message,saveToSentItems} = f.messages[0];
  assert.equal(saveToSentItems,true);
  assert.deepEqual(Object.keys(message).sort(),['body','subject','toRecipients']);
  assert.deepEqual(message.toRecipients,[{emailAddress:{address:office}}]);
  assert.match(message.subject,/Invoice requested.*#00042/);
  assert.equal(message.body.contentType,'Text');
  for (const item of ['FirstLine','Broker: Fixture Broker','Driver: Demo Driver','Gross: $3,900.25','PODs: 3',
    'Pickup: Carteret, NJ','Delivery: Plymouth, MN',portal+'/operator?company=1&invoiceLoad='+loadId]) {
    assert.ok(message.body.content.includes(item),item);
  }
  assert.doesNotMatch(send.init.body,/example\.test|\u202e/);
  assert.doesNotMatch(send.init.body,secrets);
});

test('loads without drafts use the same private link and missing amounts stay unspecified',async () => {
  const f = fixture({job:{has_draft:false,gross_cents:null,pod_count:0,load_number:'00042\r\n Bcc: forged'}});
  assert.equal((await f.run()).status,'accepted');
  const {subject,body} = f.messages[0].message;
  assert.doesNotMatch(subject,/[\r\n]/);
  assert.doesNotMatch(body.content,/Gross:|invoice draft/);
  assert.match(body.content,/PODs: 0/);
  assert.ok(body.content.includes(portal+'/operator?company=1&invoiceLoad='+loadId));
});

test('invalid sessions and auth outages never reach privileged RPCs',async () => {
  for (const [options,code] of [[{authCode:401},401],[{authCode:403},401],[{actor:'missing'},401],
    [{actor:[actor]},401],[{authDrop:true},503],[{authCode:500},503]]) {
    const f = fixture(options);
    assert.deepEqual(await f.run(),{code});
    assert.equal(f.calls.length,1);
    assert.equal(f.messages.length,0);
  }
});

test('membership denials, ineligible loads, duplicate claims and unknown statuses cannot trigger Outlook',async () => {
  for (const [status,code] of [['denied',403],['ineligible',409],['invoiced',409],['accepted',200],
    ['sending',202],['review',409]]) {
    const f = fixture({job:{status}});
    assert.deepEqual(await f.run(),{code,status});
    assert.equal(f.calls.length,2);
    assert.equal(f.messages.length,0);
  }
  for (const options of [{claimDrop:true},{claimCode:403},{job:{status:'private-error'}},{job:{status:'constructor'}}]) {
    const f = fixture(options);
    assert.deepEqual(await f.run(),{code:503});
    assert.equal(f.calls.length,2);
  }
});

test('a stale or out-of-scope claim never opens the sender grant',async () => {
  for (const update of [{carrier_user_id:crypto.randomUUID()},{load_id:crypto.randomUUID()},{claim_id:null},
    {claim_id:[claim]},{pod_count:-1},{has_draft:'true'}]) {
    const f = fixture({job:update});
    assert.equal((await f.run()).status,'review');
    assert.equal(f.calls.length,2);
    assert.equal(f.messages.length,0);
  }
});

test('concurrent and subsequent taps cause one handoff',async () => {
  const f = fixture();
  const concurrent = await Promise.all([f.run(),f.run()]);
  assert.deepEqual(concurrent.map(r => r.status).sort(),['accepted','sending']);
  assert.deepEqual(await f.run(),{code:200,status:'accepted'});
  assert.equal(f.messages.length,1);
  assert.equal(f.marks.length,1);
});

test('sender preflight failures permit a later manual retry without a send',async () => {
  for (const options of [{grant:{sender:'other@example.test'}},{grant:{enabled:false}},
    {grant:{key:'invalid'}},{grant:{key:null}}]) {
    const f = fixture(options);
    assert.deepEqual(await f.run(),{code:503,status:'retry'});
    assert.equal(f.messages.length,0);
    assert.deepEqual(f.marks,[{p_load_id:loadId,p_claim_id:claim,p_status:'retry'}]);
  }
});

test('definitive Graph refusals allow an explicit retry, with no automatic resends',async () => {
  for (const graphCode of [401,403,429]) {
    const options = {graphCode};
    const f = fixture(options);
    assert.deepEqual(await f.run(),{code:503,status:'retry'});
    assert.equal(f.messages.length,1);
    options.graphCode = 200;
    assert.deepEqual(await f.run(),{code:200,status:'accepted'});
    assert.equal(f.messages.length,2);
    assert.deepEqual(f.marks.map(m => m.p_status),['retry','accepted']);
  }
});

test('ambiguous provider responses and lost acknowledgements remain locked for review',async () => {
  for (const options of [{drop:true},{graphCode:500},{badReceipt:true},{finishDrop:true},{finishDenied:true}]) {
    const f = fixture(options);
    assert.deepEqual(await f.run(),{code:409,status:'review'});
    const lost = options.finishDrop || options.finishDenied;
    assert.equal(f.marks[0].p_status,lost ? 'accepted' : 'review');
    assert.equal((await f.run()).status,lost ? 'sending' : 'review');
    assert.equal(f.messages.length,1);
  }
});
