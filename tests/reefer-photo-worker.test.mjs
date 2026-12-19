import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {processReeferPhoto} from '../supabase/functions/rr-pod-notice-office/reeferPhoto.js';
import {nartaOffice,nartaFrom} from '../supabase/functions/_shared/domain-mail.js';

import {verifiedRoute} from '../scripts/lease-operator/narta-test-adapter.mjs';

const bytes=Buffer.from([255,216,255,224,0,8,1,2,255,217]);
const sha256=createHash('sha256').update(bytes).digest('hex');

function fixture({claim={},attachment={},status=200,timeout=false,unavailable=false,receipt=true,noThread=false}={}){
  const job={claim_id:randomUUID(),load_id:randomUUID(),document_id:randomUUID(),load_number:'RC-9003',
    load:{reefer_instructions:'Pre-cool to −10°F continuous. Before pickup send temperature photo.'},
    stop:{kind:'pickup',number:1,key:'p1'},recipient:'team@broker.example',sha256,...claim};
  const file={status:'ready',backend:'database',mime:'image/jpeg',size:bytes.length,
    name:'private.jpg',sha256,bytes:bytes.toString('base64'),...attachment};
  const providerId=randomUUID(),requests=[],actions=[],lookups=[],holds=[];
  let started=false;
  async function call(name,args){
    if(name==='rr_reefer_photo_claim')return job;
    if(name==='rr_reefer_photo_file'){lookups.push(args);return file;}
    if(name==='rr_broker_hold_record'){holds.push(args);return true;}
    if(name==='rr_broker_hold_claim')return null;
    if(name==='rr_broker_auto_route_context'||name==='rr_broker_mail_route_snapshot'){
      assert.equal(args.p_event,'pickup_documents');
      assert.equal(args.p_job_id,job.document_id);
      return noThread?{mode:'broker'}:verifiedRoute(job.recipient,job.load_number);
    }
    assert.equal(name,'rr_reefer_photo_advance');
    assert.equal(args.p_document,job.document_id);
    assert.equal(args.p_claim,job.claim_id);
    actions.push(args);
    if(args.p_action==='start'){
      if(started)return false;
      started=true;
    }
    return true;
  }
  async function sender(){
    if(unavailable)throw Error('no sender');
    return {enabled:true,sender:nartaFrom,key:'re_'+'x'.repeat(24)};
  }
  async function request(url,init){
    requests.push({url,init,body:JSON.parse(init.body),prior:actions.at(-1)?.p_action});
    if(timeout)throw Error('timeout after submission');
    return Response.json(receipt?{id:providerId}:{},{status});
  }
  return {job,providerId,requests,actions,lookups,holds,states:()=>actions.map(a=>a.p_action),
    run:()=>processReeferPhoto(call,sender,{request})};
}

test('pickup sends only the original reefer image to the verified broker thread and office',async()=>{
  const f=fixture();await f.run();
  assert.deepEqual(f.states(),['start','submitted']);
  assert.equal(f.actions.at(-1).p_provider_id,f.providerId);
  assert.deepEqual(f.lookups,[{p_document:f.job.document_id,p_claim:f.job.claim_id}]);
  assert.equal(f.requests.length,1);
  const {init,url,body,prior}=f.requests[0];
  assert.equal(prior,'start');assert.equal(init.method,'POST');assert.equal(url,'https://api.resend.com/emails');
  assert.equal(init.headers['Idempotency-Key'],'rr-reefer-'+f.job.document_id);
  const {thread}=verifiedRoute(f.job.recipient,f.job.load_number);
  assert.deepEqual(body.to,[f.job.recipient]);assert.deepEqual(body.cc,[...thread.cc,nartaOffice]);assert.equal(body.bcc,undefined);
  assert.equal(body.reply_to,nartaOffice);assert.ok(body.from.includes(nartaFrom));
  assert.equal(body.subject,thread.subject);
  assert.equal(body.headers['In-Reply-To'],thread.internetMessageId);
  assert.equal(body.headers.References,thread.internetMessageId);
  assert.equal(body.headers['X-RoadReady-Pickup-Reference'],f.job.document_id);
  assert.deepEqual(body.attachments,[{filename:'Reefer-temperature.jpg',content:bytes.toString('base64')}]);
});

test('missing request, wrong stop or invalid recipient cannot read or send the photo',async()=>{
  for(const claim of [{load:{reefer_instructions:'Send a temperature picture daily in transit.'}},
    {stop:{kind:'delivery'}},{recipient:nartaOffice},{recipient:'a@broker.example,b@other.example'}]){
    const f=fixture({claim});await f.run();
    assert.deepEqual(f.states(),['review']);assert.equal(f.lookups.length,0);assert.equal(f.requests.length,0);
  }
});

test('invalid proof, changed bytes, wrong MIME or missing original cannot produce a text-only send',async()=>{
  for(const attachment of [{sha256:'0'.repeat(64)},{bytes:Buffer.alloc(bytes.length).toString('base64')},
    {mime:'application/pdf'},{status:'unavailable'},{size:2900001}]){
    const f=fixture({attachment});await f.run();
    assert.deepEqual(f.states(),['review']);assert.equal(f.requests.length,0);
  }
});

test('replayed claim cannot cross the send boundary twice',async()=>{
  const f=fixture();await f.run();await f.run();
  assert.deepEqual(f.states(),['start','submitted','start']);assert.equal(f.requests.length,1);
});

test('timeouts, missing receipt and provider ambiguity hold for review without replay',async()=>{
  for(const option of [{timeout:true},{receipt:false},{status:503}]){
    const f=fixture(option);await f.run();
    assert.deepEqual(f.states(),['start','review']);assert.equal(f.requests.length,1);
    assert.equal(f.actions.at(-1).p_provider_id,null);
  }
});

test('retry only before sending or after explicit retryable rejection',async()=>{
  const f=fixture({unavailable:true});await f.run();
  assert.deepEqual(f.states(),['retry']);assert.equal(f.requests.length,0);
  for(const status of [401,429,403]){
    const g=fixture({status});await g.run();
    assert.deepEqual(g.states(),['start',status===403?'failed':'rejected_retry']);assert.equal(g.requests.length,1);
  }
});

test('the reefer image stays private when the load has no verified conversation',async()=>{
  const f=fixture({noThread:true});await f.run();
  assert.equal(f.requests.length,0);
  assert.equal(f.holds.length,1);
  assert.equal(f.holds[0].p_load_id,f.job.load_id);
  assert.equal(f.holds[0].p_label,'Reefer photo');
  assert.ok(!f.states().includes('start')&&!f.states().includes('submitted'));
});
