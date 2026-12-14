import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument} from 'pdf-lib';
import {handleWeeklyDelivery} from '../../supabase/functions/rr-settlement-send/worker.js';
import {portal,project} from '../../supabase/functions/_shared/operator-outlook.js';
import {domainGrant,resendUrl,legacyRecord,providerReply} from './narta-test-adapter.mjs';

const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const input={week:'2026-11-30',revision:3,driverId:id(2),operatorId:id(1),sourceHash:'a'.repeat(64),netCents:9200,email:'driver@example.test'};
const raw={operator_id:id(1),week_start:input.week,revision:3,driver_name:'Demo Driver',company_name:'Test Fleet',
  status:'draft',eligible:true,source_hash:input.sourceHash,saved_hash:input.sourceHash,
  loads:[{id:id(5),load_number:'Demo',billing_channel:'FIRSTLINE_FACTORED',status:'delivered',load_type:'FREIGHT',
    gross_cents:10000,share_bps:9200,pod_complete:true,actual_delivery_date:'2026-12-03'}],
  extras:[],ledger:[],receipts:[],schedules:[],reviews:[]};
function fixture(options={}){
  const messages=[],calls=[],finishes=[],docs=[];
  const deps={now:()=>new Date('2026-12-06T18:00:00Z'),getEnv:key=>key==='SUPABASE_URL'?project:'stub',
    async request(url,init){
      calls.push(url);
      if(url===project+'/auth/v1/user')return Response.json({id:options.actor||owner});
      if(url===project+'/rest/v1/rpc/rr_company_freight_week'){
        assert.equal(init.headers.Authorization,'Bearer user');
        return Response.json({...raw,...options.patch});
      }
      if(url===project+'/rest/v1/rpc/rr_company_week_seal'){
        assert.equal(init.headers.Authorization,'Bearer stub');
        const data=JSON.parse(init.body);
        assert.equal(data.p_actor,owner);assert.equal(data.p_net_cents,input.netCents);
        assert.equal(data.p_email,input.email);assert.equal(data.p_driver_id,input.driverId);
        return Response.json(id(9));
      }
      if(url===project+'/rest/v1/rpc/rr_company_week_claim'){
        assert.equal(init.headers.Authorization,'Bearer user');
        const data=JSON.parse(init.body);
        assert.equal(data.p_ticket,id(9));assert.equal(data.p_actor,undefined);
        if(options.claim)return Response.json({status:options.claim});
        docs.push(data.p_pdf);
        return Response.json({status:'claimed',claim_id:id(4),document_id:id(3),operator_id:id(1),driver_id:id(2),
          week_start:input.week,revision:input.revision,email:input.email,pdf:data.p_pdf,net_cents:input.netCents,...options.job});
      }
      if(url===project+'/rest/v1/rpc/rr_company_resend_invoice_grant')
        return Response.json({...domainGrant,...(options.sender?{sender:options.sender}:{})});
      if(url===resendUrl){
        const payload=JSON.parse(init.body);
        assert.equal(init.headers.Authorization,'Bearer '+domainGrant.key);
        messages.push(legacyRecord(payload));
        if(options.dropped)throw Error('unknown');
        return providerReply(options.code||200);
      }
      if(url===project+'/rest/v1/rpc/rr_company_week_finish'){
        const args=JSON.parse(init.body);assert.equal(args.p_claim_id,id(4));finishes.push(args.p_status);
        return Response.json(!options.lost);
      }
      throw Error('unexpected request');
    }};
  async function run(body=input,origin=portal){
    const r=await handleWeeklyDelivery(new Request(project+'/functions/v1/rr-settlement-send',{method:'POST',
      headers:{Origin:origin,Authorization:'Bearer user','Content-Type':'application/json'},body:JSON.stringify(body)}),deps);
    return (await r.json()).status;
  }
  return {messages,calls,finishes,docs,run};
}
test('single driver receives the exact wallet PDF, saved to Narta Sent Items',async()=>{
  const f=fixture();assert.equal(await f.run(),'accepted');assert.deepEqual(f.finishes,['accepted']);
  assert.equal(f.messages.length,1);const {message,saveToSentItems}=f.messages[0];
  assert.equal(saveToSentItems,true);assert.deepEqual(message.toRecipients,[{emailAddress:{address:input.email}}]);
  assert.equal(message.attachments.length,1);const file=message.attachments[0];assert.equal(file.contentBytes,f.docs[0]);
  assert.match(message.subject,/draft/);assert.match(message.body.content,/MyLoad/);assert.equal(file.contentType,'application/pdf');
  const pdf=await PDFDocument.load(Buffer.from(file.contentBytes,'base64'));
  assert.equal(pdf.getPageCount(),1);assert.match(pdf.getTitle(),/Test Fleet/);
});
test('a carried personal receipt reaches the statement without changing the exact driver check',async()=>{
  const day='2026-11-29',settlement=id(81);
  const patch={settlement_id:settlement,receipts:[{id:id(82),issued_on:day,deferred_to:input.week,is_ready:true,is_current:true}],
    ledger:[{id:id(83),settlement_id:settlement,entry_type:'FUEL',paid_by:'operator',status:'DRAFT',
      amount_cents:12540,driver_effect_cents:0,source_wallet_document_id:id(82),purchased_on:day}]};
  const f=fixture({patch});
  assert.equal(await f.run(),'accepted');
  assert.equal(f.docs.length,1);
  const altered=fixture({patch});
  assert.equal(await altered.run({...input,netCents:input.netCents-12540}),'stale');
  assert.equal(altered.messages.length,0);
});
test('reject altered identity, recipient, week, net, arbitrary files and unsaved or stale data',async()=>{
  const f=fixture();
  for(const patch of [{pdf:'fake'},{email:'x@example.com,y@example.test'},{week:'2026-12-01'},{revision:0},{netCents:'9200'}])
    assert.equal(await f.run({...input,...patch}),'invalid');
  assert.equal(await f.run(input,'https://different.test'),'denied');assert.deepEqual(f.calls,[]);
  for(const [options,expected] of [[{actor:id(1)},'denied'],[{patch:{status:'paid'}},'stale'],[{patch:{saved_hash:null}},'stale'],
    [{patch:{revision:4}},'stale'],[{patch:{blockers:['hold']}},'stale'],[{patch:{operator_id:id(90)}},'stale'],
    [{claim:'denied'},'denied'],[{job:{email:'other@example.test'}},'review'],[{job:{driver_id:id(99)}},'review']]){
    const a=fixture(options);assert.equal(await a.run(),expected);assert.equal(a.messages.length,0);
  }
  assert.equal(await f.run({...input,netCents:9300}),'stale');assert.equal(f.docs.length,0);
});
test('no duplicate email for a previous claim, and ambiguous outcomes stay locked',async()=>{
  for(const claim of ['accepted','sending','review','stale']){
    const f=fixture({claim});assert.equal(await f.run(),claim);assert.equal(f.messages.length,0);
  }
  for(const [options,expect] of [[{sender:'someone@example.test'},'retry'],[{code:429},'retry'],[{code:503},'review'],
      [{dropped:true},'review'],[{lost:true},'review']]){
    const f=fixture(options);assert.equal(await f.run(),expect);
    assert.equal(f.messages.length,options.sender?0:1);assert.equal(f.finishes.length,1);
  }
});
