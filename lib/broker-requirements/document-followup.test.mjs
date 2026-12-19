import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {requestedDocument,followupMail,dispatchDocumentFollowup} from '../../supabase/functions/_shared/broker-document-followup.js';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';
import {nartaEnvelope} from '../../supabase/functions/_shared/domain-mail.js';

const addr=address=>({emailAddress:{address}}), office='nartaexpress@hotmail.com';
const sender='team@broker.test',recipient='ops@broker.test',loadNumber='12345';
const options={recipient,loadNumber,originalAt:'2026-12-15T16:00:00Z',requestedAt:'2026-12-15T17:00:00Z'};
const thread={messageId:'original',receivedAt:options.requestedAt,subject:'Re: Load 12345',sender,conversationId:'first',internetMessageId:'<same@broker.test>',to:[sender],cc:[]};
const pdf='%PDF-1.4\n%%EOF\n',jpg='\xff\xd8\xffabc\xff\xd9';
const doc=(raw=pdf,mime='application/pdf')=>{
 const bytes=Buffer.from(raw,'latin1');
 return {id:randomUUID(),name:'page',bytes:bytes.toString('base64'),mime,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
};
const job=(kind='pod',files=[doc()])=>({...options,id:randomUUID(),status:'claimed',kind,files,route:{mode:'thread',thread}});
const item={sender,loadNumber,loadId:randomUUID(),messageId:'original',brokerEmail:recipient};
const inbound={id:'original',from:addr(sender),subject:'Load 12345',toRecipients:[addr(office)],receivedDateTime:options.requestedAt};
const mailbox=rows=>createBrokerMailbox({token:'fixture',request:async()=>Response.json({value:rows})});

test('only current direct or marked team requests qualify, not driver history or redirects',()=>{
 const quoted='Latest message fromTeam Member\nTeam Member Hi team, Please share the POD. 11:01 AM CST\nTeam Member New Good evening, please send the POD 09:27 PM CST';
 assert.equal(requestedDocument(quoted,'chainchi@langelogistics.com'),'pod');
 assert.equal(requestedDocument(quoted.replace('fromTeam Member','fromDriver'),'chainchi@langelogistics.com'),null);
 assert.equal(requestedDocument('Please share the BOL.',sender),'bol');
 for(const v of ['Do not send the POD.','Please send the POD to someone else.','Please send the POD.\nFrom: another@example.test','Please send the BOL and POD.',quoted])
  assert.equal(requestedDocument(v,sender),null);
});
test('BOL allows verified original JPG/PDF in order and regenerates unique safe filenames',async()=>{
 const j=job('bol',[doc(jpg,'image/jpeg'),doc()]);
 const m=nartaEnvelope(await followupMail(j,sender));
 assert.deepEqual(m.to,[recipient,sender]);assert.deepEqual(m.cc,[office]);
 assert.equal(m.attachments.length,2);assert.deepEqual(m.attachments.map(a=>a.filename),['BOL-12345-01.jpg','BOL-12345-02.pdf']);
 assert.match(m.text,/10:00:00 AM CT/);assert.match(m.text,/submitted/);
});
test('reject changed bytes, non-PDF PODs, unverified addresses, wrong load, oversized files',async()=>{
 const base=job();
 for(const v of [job('pod',[doc(jpg,'image/jpeg')]),job('bol',[doc(pdf,'image/jpeg')]),job('bol',[doc('partial','image/jpeg')]),job('bol',[doc('%PDF-'+ 'a'.repeat(5000000)+'%%EOF')]),
  {...base,route:{mode:'thread',thread:{...thread,subject:'Re: Load 112345'}}},
  {...base,files:[{...doc(),sha256:'a'.repeat(64)}]},{...base,files:[base.files[0],base.files[0]]}])
   await assert.rejects(followupMail(v,sender));
 await assert.rejects(followupMail(base,'unknown@broker.test'));
});
test('verified sender and subsequent manual mail are checked before dispatch',async()=>{
 const sent={...inbound,id:'sent',from:addr(office),toRecipients:[addr(sender)],hasAttachments:true,sentDateTime:'2026-12-15T17:01:00Z'};
 for(const [rows,yes] of [[[inbound],true],[[inbound,sent],false],[[inbound,{...sent,subject:'Load 54321'}],true],[[{...inbound,replyTo:[addr('wrong@outside.test')]}],false],[[],false]])
   assert.equal(await mailbox(rows).verifyFollowup(item,job()),yes);
});
test('route reads beyond first page and holds on an incomplete or looping search',async()=>{
 const first={...inbound,conversationId:'first',internetMessageId:'<test@broker.test>',isDraft:false};
 const second={...first,id:'second',toRecipients:[addr(office),addr(recipient)]};
 const next='https://graph.microsoft.com/v1.0/me/messages?$skip=100';
 const adapter=createBrokerMailbox({token:'fake',request:async u=>Response.json(u===next?{value:[second]}:{value:[first],'@odata.nextLink':next})});
 const res=await adapter.threadOptions(loadNumber,recipient);
 assert.equal(res.incomplete,false);assert.equal(res.candidates.length,2);
 const loop=createBrokerMailbox({token:'fake',request:async()=>Response.json({value:[first],'@odata.nextLink':next})});
 assert.equal((await loop.threadOptions(loadNumber,recipient)).incomplete,true);
});
async function exercise(mode){
 const ledger=[],out=[];
 await dispatchDocumentFollowup({item,lease:'mock',body:'Please send the POD.',resolveSender:async()=>({}),verify:async()=>mode!=='hold',
   call:async(rpc,p)=>{
     if(rpc.endsWith('_claim'))return mode==='duplicate'?null:job();
     ledger.push(p.p_status);
     return !(mode==='lost'&&p.p_status==='accepted');
   },
   send:async mail=>{out.push(nartaEnvelope(mail));if(mode==='timeout')throw Error('uncertain');return {status:202,providerMessageId:randomUUID()};}});
 return [ledger,out.filter(e=>e.to.includes(sender)).length,out.filter(e=>e.to.includes(office)).length];
}
test('unknown submission and lost receipt both warn the office without another external send',async()=>{
 assert.deepEqual(await exercise('ok'),[['accepted'],1,0]);
 assert.deepEqual(await exercise('timeout'),[['unknown'],1,1]);
 assert.deepEqual(await exercise('lost'),[['accepted','unknown'],1,1]);
 assert.deepEqual(await exercise('hold'),[['held'],0,1]);
 assert.deepEqual(await exercise('duplicate'),[[],0,0]);
});
