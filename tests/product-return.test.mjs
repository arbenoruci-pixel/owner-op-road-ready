import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {processProductReturn} from '../supabase/functions/rr-pod-notice-office/productReturn.js';
import {reportReturn} from '../app/operator/productReturns.js';

test('no photos required, hold before upload, partial upload does not undo a hold',async()=>{
  for(const count of [0,2]){
    const steps=[];
    const client={rpc:(name,args)=>{
      steps.push(name);
      if(name==='rr_report_product_return'){
        assert.equal(args.p_expected,count);
        return {data:{id:'held',own_request:true}};
      }
      assert.deepEqual(args.p_documents,['photo']);
      return {data:true};
    }};
    const result=await reportReturn({client,loadId:'load',note:'',requestId:'unique',files:[1,2].slice(0,count),
      onHold:()=>steps.push('held'),upload:async(c,l,k,f)=>{steps.push(k);if(f===1)throw Error();return ['photo'];}});
    assert.equal(result.missing,count?1:0);
    assert.deepEqual(steps,['rr_report_product_return','held',...(count?['return_photo','return_photo','rr_product_return_photos']:[])]);
  }
});
test('no false confirmation when disconnected and no second photo batch on duplicate reports',async()=>{
  const args={client:{rpc:async()=>({error:{}})},note:'',files:[1],onHold:()=>assert.fail(),upload:()=>assert.fail()};
  await assert.rejects(reportReturn(args),/confirm/);
  const result=await reportReturn({...args,client:{rpc:()=>({data:{id:'existing',own_request:false}})},onHold:()=>{}});
  assert.equal(result.missing,1);
});

async function simulate({count=0,authorized=true,timeout=false,recipient='broker@example.com',missing=false,thread=true,closed=false}={}){
  const job={id:randomUUID(),claim_id:randomUUID(),load_id:randomUUID(),recipient,load_number:'12345',
    closed,delivery:'2',note:'6 cases refused',photos:Array.from({length:count},()=>randomUUID())};
  const seq=[],sent=[],holds=[];
  const call=async(name,a)=>{
    if(name==='rr_return_notice_claim')return job;
    if(name==='rr_return_notice_file'){
      if(missing)return null;
      const raw=Buffer.from(a.p_document);
      return {status:'ready',backend:'database',size:raw.length,mime:'image/jpeg',bytes:raw.toString('base64'),
        sha256:createHash('sha256').update(raw).digest('hex')};
    }
    if(name==='rr_broker_hold_record'){holds.push(a);return true;}
    if(name==='rr_broker_hold_claim')return null;
    if(name==='rr_broker_auto_route_context'||name==='rr_broker_mail_route_snapshot'){
      assert.equal(a.p_job_id,job.id);assert.equal(a.p_event,'pod');assert.equal(a.p_recipient,recipient);
      return thread?{mode:'thread',thread:{subject:'Re: Load 12345',internetMessageId:'<reply@example.com>',
        sender:recipient,messageId:'booking',conversationId:'rate-confirmation',receivedAt:'2026-11-24T10:00:00Z',
        to:[recipient],cc:['team@example.com']}}:{mode:'broker'};
    }
    assert.equal(name,'rr_return_notice_advance');
    seq.push(a.p_action);
    return authorized;
  };
  const sender=async()=>({enabled:true,key:'re_fake_test_only_0',sender:'docs@nartaexpress.com'});
  const request=async(_,options)=>{
    assert.equal(options.headers['Idempotency-Key'],'rr-product-return-'+job.id);
    sent.push(JSON.parse(options.body));seq.push('submit');
    if(timeout)throw Error();
    return Response.json({id:randomUUID()});
  };
  await processProductReturn(call,sender,{request});
  return {seq,sent,holds,job};
}
test('one urgent broker message with office copy for zero or multiple photos',async()=>{
  for(const count of [0,7]){
    const {seq,sent}=await simulate({count});
    assert.deepEqual(seq,['start','submit','submitted']);
    assert.equal(sent.length,1);assert.equal(sent[0].attachments?.length||0,count);
    assert.deepEqual(sent[0].to,['broker@example.com']);assert.ok(sent[0].cc.includes('nartaexpress@hotmail.com'));
    assert.match(sent[0].text,/6 cases refused/);assert.match(sent[0].text,/written instructions as soon as possible/);
  }
});
test('missing photo still requests instructions, unsafe recipient or lost send authorization prevents submission',async()=>{
  assert.equal((await simulate({count:1,missing:true})).sent.length,1);
  assert.equal((await simulate({recipient:'bad address'})).sent.length,0);
  assert.equal((await simulate({authorized:false})).sent.length,0);
  assert.deepEqual((await simulate({timeout:true})).seq,['start','submit','review']);
});
test('product returns reply to the verified team even after a load is closed',async()=>{
  for(const closed of [false,true]){
    const {sent}=await simulate({thread:true,closed});
    assert.equal(sent.length,1);
    assert.deepEqual(sent[0].to,['broker@example.com']);
    assert.ok(sent[0].cc.includes('team@example.com'));
    assert.equal(sent[0].subject,'Re: Load 12345');
    assert.equal(sent[0].headers['In-Reply-To'],'<reply@example.com>');
    assert.equal(sent[0].headers.References,'<reply@example.com>');
  }
});

test('unverified return notices never use a separate broker email, even on closed loads',async()=>{
  for(const closed of [false,true]){
    const {seq,sent,holds,job}=await simulate({thread:false,closed,count:1});
    assert.equal(holds.length,1);
    assert.equal(holds[0].p_load_id,job.load_id);
    assert.equal(holds[0].p_label,'Product return');
    assert.equal(sent.length,0);
    assert.ok(!seq.includes('start')&&!seq.includes('submitted'));
  }
});
