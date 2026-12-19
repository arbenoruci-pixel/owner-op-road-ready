import test from 'node:test';
import assert from 'node:assert/strict';
import {handlePickupPoAlert,pickupPoAlertMail} from '../../supabase/functions/rr-pickup-po-alert/worker.js';
import {project} from '../../supabase/functions/_shared/operator-outlook.js';
import {nartaFrom,nartaOffice} from '../../supabase/functions/_shared/domain-mail.js';

const ticket='ab'.repeat(32),providerId='10000000-0000-4000-a000-000000000022';
const job={id:'10000000-0000-4000-a000-000000000011',recipient:'driver@example.invalid',office:nartaOffice,
  loadNumber:'23-9999999',status:'missing',expected:['0001','A.2','PO-03/7','PO_004'],
  found:['A.2','0001','0001','B-9'],missing:['PO-03/7','PO_004'],extra:['B-9']};
const post=body=>new Request('https://example.invalid/check',{method:'POST',body});

function mock({claim=job,send=()=>Response.json({id:providerId}),saved=true}={}){
  const delivery=[],receipts=[],claims=[];
  const deps={
    getEnv:key=>({SUPABASE_URL:project,SUPABASE_SERVICE_ROLE_KEY:'dummy'}[key]),
    request:async(url,options)=>{
      const payload=JSON.parse(options.body);
      if(url===project+'/rest/v1/rpc/rr_pickup_po_alert_claim'){
        claims.push(payload);return Response.json(claim);
      }
      if(url===project+'/rest/v1/rpc/rr_company_resend_invoice_grant')
        return Response.json({enabled:true,sender:nartaFrom,key:'re_test_only_12345'});
      if(url==='https://api.resend.com/emails'){
        delivery.push({payload,key:options.headers['Idempotency-Key']});return send();
      }
      if(url===project+'/rest/v1/rpc/rr_pickup_po_alert_finish'){
        receipts.push(payload);return Response.json(saved);
      }
      throw Error('unexpected_mock_request');
    }
  };
  return {delivery,receipts,claims,run:(req=post(JSON.stringify({ticket})))=>handlePickupPoAlert(req,deps)};
}

test('one internal submission lists missing and extra POs and preserves leading zeros and references',async()=>{
  const h=mock();
  assert.equal((await h.run()).status,204);
  assert.deepEqual(h.claims,[{p_ticket:ticket}]);assert.equal(h.delivery.length,1);
  const {payload,key}=h.delivery[0];
  assert.deepEqual(payload.to,[job.recipient]);assert.deepEqual(payload.cc,[nartaOffice]);
  assert.equal(payload.bcc,undefined);assert.equal(payload.attachments,undefined);
  assert.equal(payload.headers['In-Reply-To'],undefined);
  assert.match(payload.subject,/2 PO.*BOL.*23-9999999/);
  assert.match(payload.text,/2 nga 4/);assert.match(payload.text,/PO-03\/7\nPO_004/);
  assert.match(payload.text,/B-9/);assert.match(payload.text,/mos u nis/);
  assert.equal(key,'rr-pickup-po-alert-'+job.id);
  assert.deepEqual(h.receipts,[{p_id:job.id,p_status:'accepted',p_provider_id:providerId}]);
});

test('unclear source requests a manual check without claiming a shortage',async()=>{
  const h=mock({claim:{...job,status:'unclear',extra:[],missing:[]}});
  await h.run();
  const {payload}=h.delivery[0];
  assert.match(payload.subject,/me dorë/);assert.match(payload.text,/0001\nA\.2/);
  assert.doesNotMatch(payload.text,/nuk u gjetën në BOL/);
  const noSource=mock({claim:{...job,status:'unclear',expected:[],found:[],missing:[],extra:[]}});
  await noSource.run();
  assert.doesNotMatch(noSource.delivery[0].payload.text,/0 nga 0/);
});

test('unknown, malformed or replayed tickets cannot submit a notice',async()=>{
  const h=mock({claim:null});
  assert.equal((await h.run(new Request('https://example.invalid/check'))).status,405);
  for(const body of ['{}','x'.repeat(1000),JSON.stringify({ticket,recipient:'another@example.invalid'}),
    JSON.stringify({ticket:ticket.toUpperCase()}),'{"ticket":"'+ticket+'","ticket":"'+ticket+'"}'])
    assert.equal((await h.run(post(body))).status,400);
  assert.equal(h.claims.length,0);
  assert.equal((await h.run()).status,403);
  assert.equal(h.delivery.length,0);assert.equal(h.receipts.length,0);
});

test('claims cannot inject PO text, external office copies or invalid recipients',async()=>{
  for(const field of ['found','expected','missing','extra']){
    for(const value of ['ABC','-1','12 34','1\nBcc: x','0'.repeat(41),3,null])
      assert.throws(()=>pickupPoAlertMail({...job,[field]:[value]}));
  }
  assert.doesNotThrow(()=>pickupPoAlertMail({...job,missing:['0'.repeat(40)]}));
  for(const patch of [{recipient:nartaOffice},{recipient:'a@user.net,other@example.net'},
    {office:'broker@example.invalid'},{loadNumber:'123\nBcc: x'},{status:'clear'}]){
    const h=mock({claim:{...job,...patch}});await h.run();
    assert.equal(h.delivery.length,0);
    assert.deepEqual(h.receipts,[{p_id:job.id,p_status:'failed',p_provider_id:null}]);
  }
});

test('provider failure, uncertainty and lost status recording never cause another submission',async()=>{
  for(const [send,outcome] of [
    [()=>new Response(null,{status:422}),'failed'],
    [()=>new Response(null,{status:503}),'unknown'],
    [()=>{throw Error('timeout');},'unknown'],
    [()=>Response.json({id:'bad'}),'unknown']
  ]){
    const h=mock({send});await h.run();
    assert.equal(h.delivery.length,1);
    assert.deepEqual(h.receipts,[{p_id:job.id,p_status:outcome,p_provider_id:null}]);
  }
  const h=mock({saved:false});
  assert.equal((await h.run()).status,503);assert.equal(h.delivery.length,1);
});
