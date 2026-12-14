import test from 'node:test';
import assert from 'node:assert/strict';
import {officeOperationsMail,dispatchOpsOffice} from '../../supabase/functions/_shared/operations-office-alert.js';
const job={id:'00000000-0000-4000-8000-000000000001',recipient:'nartaexpress@hotmail.com',kind:'urgent',cases:[{caseId:'00000000-0000-4000-8000-000000000002',episode:1,ruleCode:'temperature_conflict',loadNumber:'123456'},{caseId:'00000000-0000-4000-8000-000000000003',episode:1,ruleCode:'lumper_unapproved',loadNumber:'987654',amountCents:12500}]};
test('office alert has a fixed internal recipient and deterministic, bounded advice',()=>{
 const x=officeOperationsMail(job).message;
 assert.deepEqual(x.toRecipients,[{emailAddress:{address:job.recipient}}]);assert.match(x.body.content,/do not change settings automatically/);
 assert.match(x.body.content,/\$125\.00 \(review; not a confirmed loss\)/);assert.match(x.body.content,/No broker email, invoice, payment/);
 assert.throws(()=>officeOperationsMail({...job,recipient:'broker@example.invalid'}));
 assert.throws(()=>officeOperationsMail({...job,cases:[job.cases[0],job.cases[0]]}));
 assert.throws(()=>officeOperationsMail({...job,cases:[{...job.cases[0],ruleCode:'constructor'}]}));
});
test('one durable internal claim records uncertain submission without an automatic retry',async()=>{
 let sent=0,result;
 await dispatchOpsOffice({lease:'lease',call:async(name,args)=>{if(name==='rr_ops_office_claim')return job;if(name==='rr_ops_office_finish'){result=args;return true;}throw Error(name);},
 resolveSender:async()=>({}),send:async(m,s,r,key)=>{sent++;assert.equal(key,'rr-office-ops-'+job.id);throw Error('unknown');}});
 assert.equal(sent,1);assert.equal(result.p_status,'unknown');
});

test('driver payout notice requires settlement payment and never labels freight gross as driver payable',()=>{
 const mail=officeOperationsMail({...job,cases:[{...job.cases[0],ruleCode:'payment_deadline',amountCents:400000}]}).message;
 assert.match(mail.body.content,/linked driver settlement/);
 assert.match(mail.body.content,/bank payment reference, date and issued balance/);
 assert.match(mail.body.content,/Factor funding remains separate/);
 assert.doesNotMatch(mail.body.content,/\$4000\.00|Recorded amount:/);
});
