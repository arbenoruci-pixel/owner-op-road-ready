import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRateMailAIHandler} from '../lib/reader-ai/rate-mail-server.js';
import {normalizeRateMail} from '../lib/reader-ai/rate-mail.js';
import {OPENAI_ENDPOINT,OPENAI_MODEL} from '../lib/narta-ai/control.js';
import {POST,maxDuration} from '../app/api/rate-mail-ai/route.js';

const fixture=()=>({
  document:'rate_confirmation',carrier:'NARTA EXPRESS, L.L.C.',mc:'871792',loadNumber:'A-00037',grossUSD:'$2,600.05',
  broker:'Example Logistics',brokerEmail:'dispatch@example.test',brokerPhone:'+1 212-555-0123 ext. 33',
  driverName:'Example Driver',driverLabel:'Driver 1',driverPhone:'(212) 555-0199',
  equipment:'53 ft reefer',weight:'25,000 lb',commodity:'Frozen food',reeferInstructions:'-10 F continuous',
  instructions:'Check seal before leaving and send signed POD after each stop.',
  stops:[
    {kind:'pickup',address:'1 Main St, Newark, NJ 07101',place:'Plant',reference:'P01',schedule:'Dec 16 11:30am EST',
      wall:'2026-12-16T11:30',zone:'America/New_York',detail:'Precool before check-in.'},
    {kind:'delivery',address:'2 Main St, Milford, CT 06460',place:'Door B',reference:'D01',schedule:'12/16 6pm EST',
      wall:'2026-12-16T18:00',zone:'America/New_York',detail:''},
    {kind:'delivery',address:'3 Main St, Springfield, MA 01103',place:'',reference:'D02',schedule:'12/17 10am–noon',
      wall:'2026-12-17T10:00',zone:'America/New_York',detail:''}
  ],
  rules:{tracking:'Macropoint required',detention:'No detention',layover:'',lumper:'Call dispatch',podDeadline:'Within 24h'}
});
const original=Buffer.from('%PDF-1.7\nsynthetic test attachment\n%%EOF\n'),ticket='1'.repeat(64);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha256=digest(original);
const env={READER_AI_ENABLED:'true',ROADREADY_AI_PROVIDER:'openai',OPENAI_API_KEY:'sk-'+'t'.repeat(24),ROADREADY_AI_CONTROL_TOKEN:'2'.repeat(64)};
function request(bytes=original,headers={}){
  return new Request('https://example.test/api/rate-mail-ai',{method:'POST',body:bytes,headers:{
    'Content-Type':'application/pdf','x-rate-ticket':ticket,'x-rate-sha256':sha256,...headers}});
}
function mock({enabled=true,authorized=true,budget=true,content=JSON.stringify(fixture()),refusal=null,finish='stop',usage=true,fail=false}={}){
  const calls=[];
  const handler=createRateMailAIHandler({
    env:()=>enabled?env:{...env,READER_AI_ENABLED:'false'},
    fetcher:async (url,init)=>{
      calls.push({url,body:JSON.parse(init.body),init});
      if(url.endsWith('/rr_rate_mail_ai_consume'))return Response.json(authorized);
      if(url.endsWith('/rr_ai_budget_reserve'))return Response.json(budget);
      if(url.endsWith('/rr_ai_budget_settle'))return Response.json(true);
      if(url!==OPENAI_ENDPOINT)throw Error('unexpected endpoint');
      if(fail)throw Error('do not disclose provider errors');
      return Response.json({choices:[{finish_reason:finish,message:{refusal,content}}],
        usage:usage?{prompt_tokens:1200,completion_tokens:880}:null});
    }
  });
  return {calls,handler};
}

test('preserves all stops, cents, references, signed temperatures, local times, requirements and broker contact',()=>{
  const result=normalizeRateMail(fixture()),fields=result.fields;
  assert.equal(result.loadNumber,'A-00037');
  assert.equal(result.driverName,'Example Driver');
  assert.equal(result.carrier,'Narta Express LLC');
  assert.equal(fields.gross_cents,260005);
  assert.equal(fields.pickup_at,'2026-12-16T16:30:00.000Z');
  assert.equal(fields.delivery_at,'2026-12-17T15:00:00.000Z');
  assert.equal(fields.delivery_number,'D02');
  assert.equal(fields.pickup_number,'P01');
  assert.deepEqual(fields.steps.filter(s=>s.kind).map(s=>[s.title,s.reference]),
    [['Pickup 1','P01'],['Delivery 1','D01'],['Delivery 2','D02']]);
  assert.equal(fields.steps[1].at,'2026-12-16T23:00:00.000Z');
  assert.equal(fields.reefer_instructions,'-10 F continuous');
  assert.match(fields.steps[3].detail,/25,000 lb/);
  assert.equal(fields.steps.at(-1).brokerEmail,'dispatch@example.test');
  assert.equal(fields.broker_rules.detention,'No detention');
  assert.deepEqual(fields.accessorials,{detention:true,layover:false,lumper:true});
});

test('no driver from dispatcher, signer, missing field or team; no fabricated contacts or midnight',()=>{
  for(const driverLabel of ['','Dispatcher','Carrier signature','Driver 2']){
    const item=fixture();
    Object.assign(item,{driverLabel,brokerEmail:'accounting@example.test'});
    Object.assign(item.stops[1],{wall:'',schedule:'12/16 FCFS'});
    const value=normalizeRateMail(item);
    assert.equal(value.driverName,null);
    assert.equal(value.driverPhone,null);
    assert.equal(value.brokerEmail,null);
    assert.equal(value.fields.steps[1].at,null);
    assert.equal(value.fields.steps[1].schedule,'12/16 FCFS');
  }
  for(const driverName of ['TBD','','Unknown'])assert.equal(normalizeRateMail({...fixture(),driverName}).driverName,null);
});

test('does not file other carriers, offers, corrections, ambiguous totals, invalid steps or injected fields',()=>{
  for(const change of [
    {document:'revision'},{document:'other'},{document:'cancelled'},{document:'uncertain'},{document:'offer'},
    {carrier:'Other'}, {mc:'111111'}, {broker:'Amazon Relay'}, {loadNumber:''}, {broker:' '}, {grossUSD:'-1.00'},
    {grossUSD:'123,4'}, {grossUSD:'0'}, {grossUSD:2500}, {grossUSD:'$1e3'}, {operatorId:'fake'}, {stops:[]}
  ])assert.throws(()=>normalizeRateMail({...fixture(),...change}),/rate_review_/);
  for(const change of [
    {wall:'2026-03-08T02:30'},{wall:'2026-11-01T01:30'},{wall:'2026-12-16T11:29'},
    {wall:'2026-12-32T11:30'}, {wall:''}, {zone:'EST'}, {address:''}, {kind:'pickup_fake'},
    {arrivalNotifyEmail:'somewhere@example.test'},{detail:'x'.repeat(2001)}
  ]){
    const item=fixture();Object.assign(item.stops[1],change);
    assert.throws(()=>normalizeRateMail(item),/rate_review_/);
  }
});

test('production route verifies digest and ticket, reserves once, sends one attachment privately and settles actual usage',async ()=>{
  assert.equal(typeof POST,'function');assert.equal(maxDuration,60);
  const {calls,handler}=mock(),r=await handler(request()),result=await r.json();
  assert.equal(r.status,200);assert.deepEqual(result,{sha256,...normalizeRateMail(fixture())});
  assert.match(r.headers.get('cache-control'),/no-store/);
  assert.equal(calls.length,4);
  assert.deepEqual(calls[0].body,{p_ticket:ticket,p_hash:sha256});
  assert.equal(calls[1].body.p_module,'broker_watch');
  assert.equal(calls[1].body.p_calls,1);
  assert.equal(calls[1].body.p_actor,null);
  const ai=calls[2].body;
  assert.equal(calls[2].url,OPENAI_ENDPOINT);
  assert.equal(ai.model,OPENAI_MODEL);
  assert.equal(ai.store,false);
  assert.equal(ai.stream,false);
  assert.ok(ai.max_completion_tokens<=2200);
  assert.equal(ai.response_format.json_schema.strict,true);
  assert.equal(ai.messages[1].content[0].file.file_data,'data:application/pdf;base64,'+original.toString('base64'));
  assert.ok(!JSON.stringify(ai).includes(ticket));
  assert.equal(calls[3].body.p_id,calls[1].body.p_id);
  assert.equal(calls[3].body.p_prompt_tokens,1200);
  assert.equal(calls[3].body.p_completion_tokens,880);
  assert.ok(calls.every(c=>c.init.cache==='no-store'&&c.init.redirect==='error'));
});

test('no inference on invalid PDF, exceeded size, mismatched digest, disabled AI, expired ticket, or budget cap',async ()=>{
  const cut=Buffer.from('%PDF-1.7\ncut');
  for(const req of [
    request(cut,{'x-rate-sha256':digest(cut)}),request(original,{'x-rate-sha256':'0'.repeat(64)}),
    request(original,{'x-rate-ticket':'not-a-ticket'}),request(original,{'Content-Type':'text/plain'}),
    request(Buffer.alloc(4*1024*1024+1))
  ]){
    const {handler,calls}=mock();
    assert.equal((await handler(req)).status,400);assert.equal(calls.length,0);
  }
  for(const [config,status,count] of [[{enabled:false},503,0],[{authorized:false},403,1],[{budget:false},429,2]]){
    const {handler,calls}=mock(config);
    assert.equal((await handler(request())).status,status);assert.equal(calls.length,count);
  }
});

test('provider refusals, malformed completions and uncertain outcomes never trigger paid retries or unverified settlement',async ()=>{
  for(const [config,status,count] of [[{refusal:'no'},422,4],[{finish:'length'},422,4],[{content:'bad'},422,4],
    [{content:'{"operatorId":"fake"}'},422,4],[{fail:true},503,3],[{usage:false},200,3]]){
    const {handler,calls}=mock(config),r=await handler(request());
    assert.equal(r.status,status);assert.equal(calls.length,count);
    assert.equal(calls.filter(c=>c.url===OPENAI_ENDPOINT).length,1);
    assert.doesNotMatch(await r.text(),/do not disclose|fake|sk-/);
  }
});

const payRow=(rateType,lineTotalUSD,billingNotes='-')=>({rateType,lineTotalUSD,billingNotes});
test('signed rate reader keeps the net total and distinguishes layover from offset advances',async()=>{
  const ielPayLines=[payRow('Flat Rate','2,400.05'),payRow('Layover','$200'),
    payRow('Lumper Fee','120.30'),payRow('Lumper Fee','27.05'),
    payRow('Advance','-$27.05','Lumper'),payRow('Advance','-120.30','Lumper')];
  for(const document of ['rate_confirmation','revision']){
    const {handler}=mock({content:JSON.stringify({...fixture(),document,broker:'Integrity Express Logistics',ielPayLines})});
    const response=await handler(request());
    assert.equal(response.status,200);
    const result=await response.json();
    assert.deepEqual(result.layoverEvidence,{flatCents:240005,layoverCents:20000,offsetPairs:2});
    assert.equal(result.fields.gross_cents,260005);
    assert.equal(Boolean(result.revision),document==='revision');
  }
});
test('ambiguous revisions stay out of dispatch, including an unpaired fee or conflicting pay table',async()=>{
  const valid=[payRow('Flat Rate','2400.05'),payRow('Layover','200.00')];
  for(const ielPayLines of [[],valid.slice(0,1),[...valid,payRow('Lumper Fee','10')],
    [...valid,payRow('Advance','-10','Lumper')],[...valid,payRow('Layover','45')],
    [valid[0],payRow('Layover','300')],[...valid,payRow('Other','20')],
    [...valid,payRow('Lumper Fee','55'),payRow('Advance','-55','Fuel')]]){
    const {handler}=mock({content:JSON.stringify({...fixture(),document:'revision',ielPayLines})});
    assert.equal((await handler(request())).status,422);
  }
  for(const document of ['cancelled','offer','other','uncertain']){
    const {handler}=mock({content:JSON.stringify({...fixture(),document,ielPayLines:valid})});
    assert.equal((await handler(request())).status,422);
  }
});
