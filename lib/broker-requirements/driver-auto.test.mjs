import test from 'node:test';
import assert from 'node:assert/strict';
import {driverRequirementMail,dispatchDriverRequirements} from '../../supabase/functions/_shared/broker-driver-auto.js';
const job={id:'00000000-0000-4000-8000-000000000033',recipient:'assigned@example.invalid',loadNumber:'123456',phase:'pickup',action:'Before leaving pickup, take and upload photos of 2 boxes of tomatoes in MyLoad.'};
test('driver notice is limited to assigned recipient and canonical requirement',()=>{
  const mail=driverRequirementMail(job);
  assert.deepEqual(mail.message.toRecipients,[{emailAddress:{address:job.recipient}}]);
  assert.match(mail.message.body.content,/2 boxes/);
  assert.equal(mail.message.internetMessageHeaders[0].value,job.id);
  assert.throws(()=>driverRequirementMail({...job,recipient:'one@example.invalid,two@example.invalid'}));
  assert.throws(()=>driverRequirementMail({...job,loadNumber:'123\n456'}));
});
test('outbox claims once and records provider acceptance rather than delivery',async()=>{
  const calls=[];let claimed=false,sent=0;
  const call=async(name,args)=>{
    calls.push([name,args]);
    if(name.endsWith('_prepare'))return 1;
    if(name.endsWith('_claim')){if(claimed)return null;claimed=true;return job;}
    if(name.endsWith('_finish'))return true;
    throw Error('unexpected RPC');
  };
  await dispatchDriverRequirements({call,lease:'lease',request:async()=>{},resolveSender:async()=>({}),
    send:async(mail,sender,request,key)=>{sent++;assert.equal(key,'rr-driver-requirement-'+job.id);return {status:202,providerMessageId:'00000000-0000-4000-8000-000000000099'};}});
  assert.equal(sent,1);
  assert.equal(calls.find(([name])=>name.endsWith('_finish'))[1].p_status,'accepted');
});
test('an uncertain provider response is recorded and never automatically retried',async()=>{
  let claimed=false,sends=0,final;
  await dispatchDriverRequirements({lease:'lease',request:async()=>{},resolveSender:async()=>({}),
    call:async(name,args)=>{if(name.endsWith('_prepare'))return 1;if(name.endsWith('_claim')){if(claimed)return null;claimed=true;return job;}if(name.endsWith('_finish')){final=args;return true;}throw Error('unexpected');},
    send:async()=>{sends++;throw Error('delivery_unknown');}});
  assert.equal(sends,1);assert.equal(final.p_status,'unknown');assert.equal(final.p_provider_id,null);
});
test('a disabled owner option cannot send when the database grants no claim',async()=>{
  let sends=0;
  await dispatchDriverRequirements({lease:'lease',request:async()=>{},call:async(name)=>name.endsWith('_prepare')?0:null,send:async()=>{sends++;}});
  assert.equal(sends,0);
});

test('internal task explains the action, purpose, safe timing and owner communication boundary',()=>{
 const message=driverRequirementMail(job).message;
 assert.match(message.body.content,/WHAT TO DO:.*2 boxes/);
 assert.match(message.body.content,/WHY IT MATTERS:.*protecting the driver and Narta Express/);
 assert.match(message.body.content,/only when safely stopped/);
 assert.match(message.body.content,/Dispatch handles broker communication/);
 assert.equal(message.toRecipients.length,1);
 assert.equal(message.ccRecipients,undefined);assert.equal(message.bccRecipients,undefined);
});
