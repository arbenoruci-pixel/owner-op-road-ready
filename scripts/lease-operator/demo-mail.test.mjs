import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleDemoMail} from '../../supabase/functions/rr-demo-mail/worker.js';
import {portal,project} from '../../supabase/functions/_shared/operator-outlook.js';
import {pickupMailMaxBytes,pickupMailMaxFiles,pickupPacketMessage} from '../../supabase/functions/rr-pickup-packet/message.js';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const office='nartaexpress@hotmail.com';
const envelope={event:'arrival',stop:0,part:1,parts:1,files:[]};
const pdf=kind=>({kind,mime:'application/pdf',base64:Buffer.from('%PDF-1.7\nMock '+kind).toString('base64')});
const photo=kind=>({kind,mime:'image/jpeg',base64:Buffer.from([255,216,255,1,2,kind==='seal'?3:4]).toString('base64')});
const pickup={event:'pickup',files:[pdf('bol'),photo('cargo'),photo('seal')]};
const pod={event:'delivery',stop:5,files:[pdf('pod')]};
const stops=Array.from({length:6},(_,n)=>({
  kind:n?'delivery':'pickup',place:'Warehouse '+n,address:'Dock '+n,zone:'America/Chicago',
  email:'someone@example.test',note:'Private note',pods:[{id:'Live document'}],
}));
const ratecon={number:'3792759',stops};
const auth={id:owner,email:office,email_confirmed_at:'2026-12-03T14:00:00Z',is_anonymous:false};

function fixture(opts={}) {
  const sent=[],calls=[],errors=[];
  const userHeaders={apikey:'anon',Authorization:'Bearer test-session'};
  const env={SUPABASE_URL:project,SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'private',RR_OPERATOR_MAIL_CLIENT_SECRET:'secret'};
  const deps={getEnv:n=>env[n],async request(url,init) {
    calls.push(url);
    try {
      if (url===project+'/auth/v1/user') {
        assert.deepEqual(init.headers,userHeaders);
        return Response.json({...auth,...opts.user},{status:opts.auth || 200});
      }
      if (url===project+'/rest/v1/rpc/rr_my_demo_ratecon') {
        assert.deepEqual(init.headers,{...userHeaders,'Content-Type':'application/json'});
        assert.equal(init.method,'POST');
        assert.deepEqual(JSON.parse(init.body),{p_with_pdf:false});
        return Response.json(opts.ratecon ?? ratecon,{status:opts.read || 200});
      }
      if (url===project+'/rest/v1/rpc/rr_office_pod_sender_grant') {
        assert.equal(init.headers.Authorization,'Bearer private');
        assert.deepEqual(JSON.parse(init.body),{});
        return Response.json({sender:opts.grant || office,subject:'mail-id',refresh:'test',revision:'1'});
      }
      if (url==='https://login.microsoftonline.com/consumers/oauth2/v2.0/token')
        return Response.json({access_token:'test-access',scope:opts.scope || 'mail.send'});
      if (url==='https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName')
        return Response.json({id:'mail-id',mail:opts.mailbox || office});
      if (url==='https://graph.microsoft.com/v1.0/me/sendMail') {
        assert.equal(init.method,'POST');
        assert.equal(init.redirect,'error');
        assert.equal(init.headers.Authorization,'Bearer test-access');
        assert.ok(Buffer.byteLength(init.body)<=4_000_000);
        sent.push(JSON.parse(init.body));
        if (opts.timeout) return Promise.reject(Error('Graph response lost'));
        return new Response(null,{status:opts.graph || 202});
      }
      assert.fail('Unexpected outbound call '+url);
    } catch(error) {errors.push(error);throw error;}
  }};
  async function run(diff={},opts={}) {
    const headers={Origin:portal,Authorization:userHeaders.Authorization,'Content-Type':'application/json',...opts.headers};
    const method=opts.method || 'POST';
    const req=new Request(project+'/functions/v1/rr-demo-mail',{method,headers,
      body:method==='POST'?(opts.body ?? JSON.stringify({...envelope,...diff})):undefined});
    const response=await handleDemoMail(req,deps);
    assert.deepEqual(errors,[]);
    assert.equal(response.headers.get('access-control-allow-origin'),portal);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const data=response.status===204?{}:await response.json();
    if (response.status!==204) assert.deepEqual(Object.keys(data),['status']);
    return {http:response.status,...data};
  }
  return {run,sent,calls};
}

test('demo only sends from the checked office account to itself at all six stops',async()=>{
  const f=fixture();
  for(let stop=0;stop<=5;stop++) {
    assert.deepEqual(await f.run({stop}),{http:200,status:'accepted'});
    const {message:m,saveToSentItems}=f.sent[stop];
    assert.equal(saveToSentItems,true);
    assert.deepEqual(Object.keys(m).sort(),['body','subject','toRecipients']);
    assert.deepEqual(m.toRecipients,[{emailAddress:{address:office}}]);
    assert.match(m.subject,/^\[TEST\] Arrival at .*3792759/);
    assert.ok(m.subject.includes(stop?'delivery '+stop:'pickup 1'));
    assert.ok(m.body.content.includes('Warehouse '+stop+', Dock '+stop));
    assert.match(m.body.content,/practice only/);
    assert.doesNotMatch(JSON.stringify(m),/example\.test|Private note|Live document/);
  }
  assert.equal(f.sent.length,6);
});

test('demo pickup parts and per-delivery POD preserve selected bytes with test names and no third-party copies',async()=>{
  const f=fixture();
  const parts=[{...pickup,parts:2},{event:'pickup',part:2,parts:2,files:[photo('cargo')]},
    ...Array.from({length:5},(_,n)=>({...pod,stop:n+1})),{...pod,part:2,parts:2}];
  for (const input of parts) {
    assert.deepEqual(await f.run(input),{http:200,status:'accepted'});
    const {message:m}=f.sent.at(-1);
    assert.deepEqual(Object.keys(m).sort(),['attachments','body','subject','toRecipients']);
    assert.deepEqual(m.toRecipients,[{emailAddress:{address:office}}]);
    assert.match(m.subject,/^\[TEST\] .*3792759/);
    assert.match(m.body.content,/attachments are for practice only/);
    if (input.event==='pickup') {
      const real=pickupPacketMessage('3792759',false,input.part||1,2);
      assert.equal(m.subject,'[TEST] '+real.subject);
      assert.ok(m.body.content.endsWith(real.body));
    } else assert.ok(m.subject.includes('Delivery '+input.stop+' of 5'));
    assert.deepEqual(m.attachments.map(a=>a.contentBytes),input.files.map(a=>a.base64));
    for (const a of m.attachments) assert.match(a.name,/^TEST-(Part-\d+-)?(BOL|POD|Seal|Cargo)-\d+\.(pdf|jpg)$/);
  }
});

test('demo denies a driver, wrong mailbox, unconfirmed owner, inaccessible or mismatched practice rate and altered itinerary',async()=>{
  for(const opts of [{auth:401},{user:{id:crypto.randomUUID()}},{user:{email:'other@example.test'}},
    {user:{email_confirmed_at:null}},{user:{is_anonymous:true}},{ratecon:{}},{ratecon:[ratecon]},
    {ratecon:{...ratecon,number:'OTHER'}},{ratecon:{...ratecon,stops:stops.slice(0,5)}},
    {ratecon:{...ratecon,stops:[...stops].reverse()}},{ratecon:{...ratecon,stops:[...stops,{kind:'pickup'}]}},
    {ratecon:{...ratecon,stops:[stops[0],stops[0],...stops.slice(2)]}},{read:403},{read:500},{grant:'other@example.test'},
    {mailbox:'other@example.test'},{scope:'user.read'}]) {
    const f=fixture(opts);
    const r=await f.run(pickup);
    assert.equal(r.status,'failed');
    assert.equal(f.sent.length,0);
  }
});

test('demo rejects extra fields, injected recipients, wrong stop types, noncanonical bytes and unsupported content',async()=>{
  const f=fixture();
  for(const diff of [
    ...['recipient','from','cc','bcc','replyTo','subject','actor','loadId','stopKey','loadNumber','toRecipients','note'].map(k=>({[k]:'other@example.test'})),
    {event:'invoice'},{event:['arrival']},{stop:6},{stop:-1},{stop:1.1},{stop:'0'},{parts:2},{part:0},
    {files:[pdf('bol')]},{...pickup,files:[]},{...pickup,stop:1},{...pickup,files:[photo('seal')]},
    {...pickup,files:[pdf('bol'),pdf('pod')]},{...pod,stop:0},{...pod,part:3,parts:2},{...pod,files:[pdf('bol')]},
    ...[{mime:'text/html'},{mime:'image/jpeg'},{base64:''},{base64:'garbage'},{base64:pdf('pod').base64+'\n'},
      {name:'doc.pdf'},{to:'someone@example.test'},{kind:['pod']}].map(diff=>({...pod,files:[{...pdf('pod'),...diff}]})),
  ]) assert.deepEqual(await f.run(diff),{http:400,status:'failed'});
  assert.equal((await f.run({},{body:'{broken'})).http,400);
  assert.ok(f.calls.every(url=>url===project+'/auth/v1/user'));
  assert.equal(f.sent.length,0);
});

test('demo allows the full per-part transport budget and rejects over-budget requests without a partial send',async()=>{
  const f=fixture();
  const file=size=>{const raw=Buffer.alloc(size);raw.write('%PDF-1.7');return {...pdf('pod'),base64:raw.toString('base64')};};
  const max=pickupMailMaxFiles;
  assert.equal((await f.run({...pod,files:[file(pickupMailMaxBytes)]})).status,'accepted');
  assert.equal((await f.run({...pod,files:Array(max).fill(pdf('pod'))})).status,'accepted');
  assert.equal((await f.run({...pod,files:[file(pickupMailMaxBytes),pdf('pod')]})).http,400);
  assert.equal((await f.run({...pod,files:Array(max+1).fill(pdf('pod'))})).http,400);
  assert.equal((await f.run({},{body:' '.repeat(4_000_001)})).http,400);
  assert.equal(f.sent.length,2);
});

test('demo treats unconfirmed handoffs as review and never resubmits after Graph timeouts',async()=>{
  for(const graph of [200,400,401,403,413,429,500,503,'timeout']) {
    const f=fixture(graph==='timeout'?{timeout:true}:{graph});
    const result=await f.run(pod);
    assert.equal(result.status,[400,401,403,413,429].includes(graph)?'failed':'review');
    assert.equal(f.sent.length,1);
  }
});

test('demo enforces method, origin, JSON and bearer credentials before making calls',async()=>{
  const f=fixture();
  for (const [options,http] of [[{method:'OPTIONS'},204],[{method:'GET'},405],
    [{headers:{Origin:'https://external.test'}},403],[{headers:{Authorization:''}},401],
    [{headers:{'Content-Type':'text/plain'}},415]])
    assert.equal((await f.run({},options)).http,http);
  assert.equal(f.calls.length,0);
});
