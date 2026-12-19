import test from 'node:test';
import assert from 'node:assert/strict';
import {proactiveOperationsMessage,dispatchProactiveOperations} from '../../supabase/functions/_shared/proactive-operations.js';
import {nartaEnvelope} from '../../supabase/functions/_shared/domain-mail.js';
import {verifiedRoute} from '../../scripts/lease-operator/narta-test-adapter.mjs';
const base={id:'00000000-0000-4000-8000-000000000001',recipient:'assigned@example.invalid',loadNumber:'123456'};
test('reminders are conditional and never instruct duplicate uploads, unsafe action or completion without proof',()=>{
 const x=proactiveOperationsMessage({...base,kind:'requirement_reminder',action:'Take and upload photos of two boxes.'}).message;
 assert.match(x.body.content,/do not see your confirmation/);
 assert.match(x.body.content,/already completed/);
 assert.match(x.body.content,/safely stopped/);
 assert.match(x.body.content,/Do not upload or send duplicates/);
 assert.equal(x.toRecipients.length,1);
 assert.match(proactiveOperationsMessage({...base,kind:'delivery_progress'}).message.body.content,/does not yet show completion/);
});
test('broker name reply contains only load and verified name, no arbitrary action or address',()=>{
 const x=proactiveOperationsMessage({...base,kind:'broker_driver_name',driverName:'Test Driver'}).message;
 assert.match(x.body.content,/assigned driver for load #123456 is Test Driver/);
 assert.equal(x.toRecipients.length,1);
 assert.throws(()=>proactiveOperationsMessage({...base,kind:'broker_driver_name',driverName:'Test Driver\nPhone: 555-1234'}));
 assert.throws(()=>proactiveOperationsMessage({...base,kind:'broker_driver_name',driverName:'Test Driver',action:'Send private details'}));
 assert.throws(()=>proactiveOperationsMessage({...base,recipient:'one@example.invalid,two@example.invalid',kind:'pickup_progress'}));
 assert.throws(()=>proactiveOperationsMessage({...base,kind:'arbitrary'}));
});
test('durable claim controls sending and uncertain provider outcome is not retried',async()=>{
 let count=0,record,sends=0;
 const call=async(name,args)=>{if(name.endsWith('_prepare'))return 1;if(name.endsWith('_claim'))return count++===0?{...base,kind:'pickup_progress'}:null;if(name.endsWith('_finish')){record=args;return true;}throw Error(name);};
 await dispatchProactiveOperations({call,lease:'test',resolveSender:async()=>({}),send:async(m,s,r,key)=>{sends++;assert.equal(key,'rr-proactive-'+base.id);throw Error('unknown');}});
 assert.equal(sends,1);assert.equal(record.p_status,'unknown');assert.equal(record.p_provider_id,null);
});

test('driver-name requests only disclose the name in a verified Reply All',async()=>{
 const job={...base,kind:'broker_driver_name',driverName:'Test Driver',loadId:crypto.randomUUID()};
 for(const verified of [true,false]){
  const sent=[],holds=[],results=[];
  let claimed=false;
  const call=async(name,args)=>{
   if(name==='rr_proactive_prepare')return 1;
   if(name==='rr_proactive_claim'){if(claimed)return null;claimed=true;return job;}
   if(name==='rr_broker_auto_route_context'||name==='rr_broker_mail_route_snapshot'){
    assert.equal(args.p_job_id,job.id);
    assert.equal(args.p_load_id,job.loadId);
    return verified?verifiedRoute(job.recipient,job.loadNumber):{mode:'broker'};
   }
   if(name==='rr_broker_hold_record'){holds.push(args);return true;}
   if(name==='rr_broker_hold_claim')return null;
   if(name==='rr_proactive_finish'){results.push(args);return true;}
   throw Error(name);
  };
  await dispatchProactiveOperations({call,lease:'test',resolveSender:async()=>({}),send:async message=>{
   sent.push(nartaEnvelope(message));return {status:202,providerMessageId:crypto.randomUUID()};
  }});
  assert.deepEqual(results.map(r=>r.p_status),[verified?'accepted':'failed']);
  if(verified){
   assert.equal(holds.length,0);
   assert.equal(sent.length,1);
   assert.equal(sent[0].subject,'Re: Rate Confirmation 123456');
   assert.equal(sent[0].headers['In-Reply-To'],'<booking-123456@example.invalid>');
   assert.deepEqual(sent[0].to,[job.recipient]);
   assert.ok(sent[0].cc.includes('dispatchdesk@example.invalid'));
  }else{
   assert.equal(sent.length,0);
   assert.equal(holds.length,1);
   assert.equal(holds[0].p_load_id,job.loadId);
   assert.equal(holds[0].p_label,'Driver name');
  }
 }
});
