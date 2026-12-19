import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolveBooking} from '../../supabase/functions/_shared/broker-booking.js';
import {nartaEnvelope,nartaOffice} from '../../supabase/functions/_shared/domain-mail.js';
import {createBrokerMailbox,identifyBrokerMail} from '../../supabase/functions/_shared/broker-mail-match.js';
import {automaticBrokerMail} from '../../supabase/functions/_shared/broker-thread-route.js';
import {followupMail,requestedDocument} from '../../supabase/functions/_shared/broker-document-followup.js';
const assigned='rep@broker.example',ops='ops@broker.example',second='second@broker.example',driver='driver@example.org';
const addr=address=>({emailAddress:{address}}), n='4612345', base=Date.now()-120000, uid=()=>crypto.randomUUID();
const since=new Date(base-100).toISOString();
const msg=(i,from,cc=[],opts={})=>({id:'m'+i,conversationId:'c1',internetMessageId:'<msg'+i+'@broker.example>',
  receivedDateTime:new Date(base+i*1000).toISOString(),isDraft:false,from:addr(from),toRecipients:[addr(nartaOffice)],
  ccRecipients:cc.map(addr),subject:'RE: Rate Confirmation #'+n,internetMessageHeaders:[],...opts});
const route=(rows,verify=async()=>true)=>resolveBooking(rows,n,assigned,since,async()=>'',[],driver,verify);
const env=r=>nartaEnvelope({message:{toRecipients:[addr(assigned)],ccRecipients:[addr(driver)],subject:'POD',
  body:{contentType:'Text',content:'Synthetic'},roadReadyBrokerThread:r.thread,
  internetMessageHeaders:[{name:'X-RoadReady-Delivery-Review-Reference',value:'j'}]}});
test('one copy per recipient and the latest verified parent when a broker adds participants',async()=>{
  const r=await route([msg(1,assigned,[ops]),msg(2,assigned,[driver,ops,ops,second])]),e=env(r);
  assert.deepEqual(e.cc,[driver,ops,second,nartaOffice]);assert.equal(e.headers['In-Reply-To'],'<msg2@broker.example>');
});
for(const [name,latest] of [
  ['removal on the same thread',msg(2,assigned,[],{bodyPreview:'Please reply to me only.'})],
  ['third party added',msg(2,assigned,[ops,second,'customer@shipper.example'])],
  ['new ETA thread drops dispatch',msg(2,assigned,[],{subject:'RE: ETA #'+n,conversationId:'c2'})],
  ['more than seven recipients',msg(2,assigned,Array.from({length:7},(_,i)=>'ops'+i+'@broker.example'))],
  ['reply-to outside team',msg(2,assigned,[ops],{replyTo:[addr('other@external.example')]})],
  ['unreadable parent',msg(2,assigned,[ops],{internetMessageId:null})],
  ['same timestamp on different threads',msg(2,assigned,[ops],{receivedDateTime:msg(1,assigned).receivedDateTime,conversationId:'c2'})]
]){
  test('hold without reviving an older route on '+name,async()=>{
    const r=await route([msg(1,assigned,[ops]),latest]);assert.equal(r.mode,'broker');
    assert.ok(['unverified_team','ambiguous_thread'].includes(r.reason));assert.equal(r.thread,undefined);
  });
}
test('an unrelated colleague at the broker does not establish an assignment',async()=>{
  assert.equal((await route([msg(1,second,[],{subject:'New ETA #'+n})])).reason,'unverified_team');
});
test('failed fresh verification cannot fall back to an old team',async()=>{
  assert.equal((await route([msg(1,assigned,[ops]),msg(2,assigned,[ops])],async m=>m.id!=='m2')).reason,'unverified_team');
});
test('ignore the tracking bot and never add hidden recipients',async()=>{
  const r=await route([msg(1,assigned,['tracking@broker.example',ops],{bccRecipients:[addr(second)]}),
    msg(2,'chaintracking@broker.example')]);assert.deepEqual(r.thread.cc,[ops]);
});
const contact='rep@triplettransport.com',team='team23@triplettransport.com';
const l={id:'L',number:'23-'+n,brokerEmail:contact,mailAlias:n};
const triple=msg(2,contact,[team],{uniqueBody:{contentType:'text',content:'Please send the POD.'}});
test('the same approved alias is recognized by scan, re-read and live booking',async()=>{
  const box=createBrokerMailbox({token:'mock',request:async raw=>{
    const u=new URL(raw);
    return Response.json(u.pathname.endsWith('/m2')?triple:{value:u.searchParams.get('$search')?.includes('23-')?[]:[triple]});
  }});
  const item={messageId:'m2',sender:contact,loadId:l.id,loadNumber:l.number,brokerEmail:contact,mailAlias:n};
  assert.equal(identifyBrokerMail([triple],[l])[0].loadId,l.id);
  assert.equal(await box.operationalSource(item),'Please send the POD.');
  assert.equal((await box.booking({...item,notBefore:since})).thread.messageId,'m2');
});
test('no guessed aliases, mismatched teams, tracking, or multiple possible loads',()=>{
  for(const loads of [[{...l,mailAlias:null}],[{...l,mailAlias:'456789'}],[{...l,brokerEmail:assigned}],[l,{...l,id:'other'}]]){
    assert.deepEqual(identifyBrokerMail([triple],loads),[]);
  }
  for(const m of [msg(2,contact),msg(2,contact,[team,'team42@triplettransport.com']),msg(2,'chaintracking@triplettransport.com',[team])]){
    assert.deepEqual(identifyBrokerMail([m],[l]),[]);
  }
});
test('a newer numeric alias cannot drop the full reference team',async()=>{
  const full=msg(1,contact,[team,'dispatch@triplettransport.com'],{subject:'Re: Load '+l.number});
  const box=createBrokerMailbox({token:'mock',request:async raw=>{
    const u=new URL(raw);
    return Response.json(u.pathname.endsWith('/m1')?full:u.pathname.endsWith('/m2')?triple:
      {value:u.searchParams.get('$search').includes('23-')?[full]:[triple]});
  }});
  assert.equal((await box.booking({...l,loadNumber:l.number,notBefore:since})).reason,'ambiguous_thread');
});
const pdf=Buffer.from('%PDF-1.4\n%%EOF');
const job=async(row,extra={})=>({id:uid(),kind:'pod',status:'claimed',loadNumber:n,recipient:assigned,
  route:await route([row]),originalAt:new Date(base-20000).toISOString(),requestedAt:row.receivedDateTime,
  files:[{id:uid(),mime:'application/pdf',size:pdf.length,bytes:pdf.toString('base64'),
    sha256:createHash('sha256').update(pdf).digest('hex')}],...extra});
test('only the assigned driver is allowed as a non-broker CC and cannot request a resend',async()=>{
  assert.equal(requestedDocument('Please send the signed POD.',assigned),'pod');
  const j=await job(msg(2,assigned,[driver,ops]),{driverEmail:driver});
  assert.deepEqual(nartaEnvelope(await followupMail(j,assigned)).cc,[driver,ops,nartaOffice]);
  await assert.rejects(followupMail(j,driver),/unverified_team/);
  await assert.rejects(followupMail({...j,driverEmail:null},assigned),/unverified_team/);
  assert.ok(await followupMail(await job(msg(2,assigned,[ops])),assigned));
});
test('resend on short Triple T subject requires current approved alias and matching team',async()=>{
  const r=await resolveBooking([triple],n,contact,since,async()=>'');
  const j=await job(msg(2,assigned),{route:r,loadNumber:l.number,mailAlias:n,recipient:contact});
  assert.ok(await followupMail(j,contact));await assert.rejects(followupMail({...j,mailAlias:null},contact),/unverified_thread/);
});
test('resend rechecks the exact conversation, parent, visible team and intervening submissions',async()=>{
  const row=msg(2,assigned,[ops]),j=await job(row);
  const verify=rows=>createBrokerMailbox({token:'mock',request:async()=>Response.json({value:rows})})
    .verifyFollowup({messageId:row.id,loadNumber:n,brokerEmail:assigned,sender:assigned},j);
  assert.equal(await verify([row]),true);
  assert.equal(await verify([{...row,conversationId:'another'}]),false);
  assert.equal(await verify([{...row,ccRecipients:[]}]),false);
  assert.equal(await verify([row,msg(3,nartaOffice,[ops],{hasAttachments:true})]),false);
  j.route.thread.messageId='old';assert.equal(await verify([row]),false);
});
test('retry only the durable private hold when its receipt is lost',async()=>{
  let saves=0,alerts=0;const args=[];
  const call=async(name,input)=>{
    if(name==='rr_broker_auto_route_context')return {mode:'resolve',brokerEmail:assigned,loadNumber:n};
    if(name==='rr_broker_mail_route_store')return true;
    if(name==='rr_broker_hold_record'){saves++;args.push(input);if(saves===1)throw Error('lost receipt');return true;}
    if(name==='rr_broker_hold_claim'){alerts++;return null;}
    throw Error('unexpected call '+name);
  };
  const ctx={event:'pod',jobId:uid(),recipient:assigned,loadId:uid()};
  const deps={brokerMailbox:{booking:async()=>({mode:'broker',reason:'no_matching_thread'})}};
  await assert.rejects(automaticBrokerMail(call,{},ctx,deps),/broker_mail_held/);
  assert.equal(saves,2);assert.deepEqual(args[0],args[1]);assert.equal(alerts,1);
  for(const fail of [async()=>false,async()=>{throw Error('database down');}]){
    await assert.rejects(automaticBrokerMail((name,arg)=>name==='rr_broker_hold_record'?fail():call(name,arg),{},ctx,deps),/broker_hold_not_recorded/);
  }
  assert.equal(alerts,1);
});
test('follow-up claim excludes unverified routes, different parents and outstanding holds',()=>{
  const sql=readFileSync(new URL('../../supabase/migrations/20261219190830_broker_reply_safety.sql',import.meta.url),'utf8');
  assert.match(sql,/route_reason is null/);
  assert.match(sql,/broker_mail_holds h[^;]+h\.handled_at is null/);
  assert.match(sql,/thread,messageId\}' is distinct from p_message_id/);
  assert.equal((sql.match(/as "mailAlias"/g)||[]).length,2);
});
