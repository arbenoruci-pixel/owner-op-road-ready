import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {relayDraftCostsHandler} from '../../lib/rr-lease/relay-draft-costs-api.js';
import {signRelayDraft} from '../../lib/rr-lease/relay-draft-attestation.js';
import {fixture,digest} from './relay-cost-fixture.mjs';

async function setup({user=true,sourceBad=false,commitError=null,changedAfterSave=false,missingKey=false}={}) {
  const f=await fixture(),actor=randomUUID(),calls=[];
  const keyValue=JSON.stringify({keyId:'fixture-key',secretHex:randomBytes(32).toString('hex')});
  const requestHash=digest('canonical request from database');
  const extras=[{id:randomUUID(),kind:'eld',description:'Setup',amountCents:5000,reference:'ELD-ONE'}];
  const body={operatorId:f.context.operatorId,reportId:f.context.reportId,draftId:f.context.draftId,revision:0,
    stamp:f.context.stamp,requestId:randomUUID(),extras};
  let current=f.context,requestSaved=false,writeCalls=0;
  const client={auth:{getUser:async()=>({data:{user:user?{id:actor,email_confirmed_at:'2026-01-01',is_anonymous:false}:null}})},
    rpc:async(name,args)=>{
      calls.push({role:'actor',name,args});
      if(name==='rr_company_relay_draft_costs') return {data:changedAfterSave&&requestSaved?{...current,draftId:randomUUID()}:current};
      if(name==='rr_lease_wallet_download_chunk') return {data:Buffer.from(sourceBad?Uint8Array.of(1,2,3):f.reportBytes).toString('base64')};
      if(name==='rr_company_relay_save_draft_costs') return {data:requestSaved?{...current,status:'existing'}:
        {...current,status:'preview',extras:args.p_extras,netCents:36000,requestHash}};
      if(name==='rr_company_relay_commit_draft_costs') {
        writeCalls++;
        if(commitError) return {error:commitError};
        assert.equal(args.p_actor,undefined,'the database derives the bearer actor');
        const pdf=Buffer.from(args.p_pdf,'base64');
        const proof=signRelayDraft({actorId:actor,requestHash,pdf,keyValue,now:(args.p_expires_at-120)*1000});
        assert.equal(args.p_signature,proof.signature);
        assert.equal(args.p_key_id,proof.keyId);
        assert.ok(pdf.subarray(0,5).equals(Buffer.from('%PDF-')));
        requestSaved=true;
        current={...f.context,revision:1,draftId:randomUUID(),stamp:digest('saved'),extras:args.p_extras,netCents:36000};
        return {data:{...current,status:'saved'}};
      }
      throw Error('Unexpected actor RPC '+name);
    }};
  const handler=relayDraftCostsHandler({authFactory:()=>({client,token:'verified-test-token'}),
    env:missingKey?{}:{RR_RELAY_DRAFT_SIGNING_KEY:keyValue}});
  const post=value=>handler(new Request('https://example.test/api/operator/relay-draft-costs',{
    method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer test'},body:JSON.stringify(value)}));
  const get=()=>handler(new Request('https://example.test/api/operator/relay-draft-costs?'+new URLSearchParams({operatorId:body.operatorId,reportId:body.reportId}),
    {headers:{Authorization:'Bearer test'}}));
  return {f,actor,calls,body,post,get,writes:()=>writeCalls};
}

test('server attests the verified actor, canonical SQL request and generated PDF without privileged database credentials',async()=>{
  const t=await setup();
  const read=await t.get(),model=await read.json();assert.equal(read.status,200);assert.equal(model.editable,true);
  assert.equal(model.quote,undefined);assert.equal(model.report,undefined,'private source internals are omitted');
  const saved=await t.post(t.body),result=await saved.json();assert.equal(saved.status,200);assert.equal(result.netCents,36000);
  assert.equal(result.status,'saved');assert.equal(t.writes(),1);
  assert.equal(result.signature,undefined);assert.equal(result.requestHash,undefined);assert.equal(result.keyId,undefined);
  const preflight=t.calls.find(x=>x.name==='rr_company_relay_save_draft_costs');
  assert.equal(preflight.args.p_actor,undefined);assert.equal(preflight.args.p_pdf,undefined);
  const again=await t.post(t.body);assert.equal((await again.json()).status,'existing');assert.equal(t.writes(),1);
});

test('caller-supplied actors, PDFs, unauthenticated callers and changed originals never reach commit',async()=>{
  for(const bad of [{p_actor:randomUUID()},{actor:randomUUID()},{p_pdf:'forged'},{pdf:'forged'},
    {p_signature:'0'.repeat(64)},{signature:'0'.repeat(64)},{base:{grossCents:9999999}}]) {
    const t=await setup();assert.equal((await t.post({...t.body,...bad})).status,400);assert.equal(t.writes(),0);
  }
  const unauthorized=await setup({user:false});assert.equal((await unauthorized.post(unauthorized.body)).status,401);assert.equal(unauthorized.writes(),0);
  const changed=await setup({sourceBad:true});
  assert.equal((await changed.get()).status,200);assert.equal((await (await changed.get()).json()).editable,false);
  const failure=await changed.post(changed.body);assert.equal(failure.status,409);assert.equal((await failure.json()).code,'locked');assert.equal(changed.writes(),0);
  const missing=await setup({missingKey:true});assert.equal((await missing.post(missing.body)).status,503);assert.equal(missing.writes(),0);
});

test('concurrent changes, revocation and duplicate requests retain precise review errors',async()=>{
  for(const [dbCode,status,code] of [['40001',409,'stale'],['23505',409,'duplicate'],['55000',409,'locked'],['42501',403,'access']]) {
    const t=await setup({commitError:{code:dbCode}});const result=await t.post(t.body);
    assert.equal(result.status,status);assert.equal((await result.json()).code,code);
  }
  const t=await setup({changedAfterSave:true});const result=await t.post(t.body);
  assert.equal(result.status,409);assert.equal((await result.json()).code,'stale');
});
