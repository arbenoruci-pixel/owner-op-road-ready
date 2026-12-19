import test from 'node:test';
import assert from 'node:assert/strict';
import {poHeader,verifiedReminder,poRows,preparePoWatch,readPickupOrders} from '../../supabase/functions/rr-broker-watch/pickup-po.js';
import {driverRequirementMail} from '../../supabase/functions/_shared/broker-driver-auto.js';
import {createBrokerMailbox} from '../../supabase/functions/_shared/broker-mail-match.js';

const address=address=>({emailAddress:{address}});
const job={id:'load',number:'23-1234567',brokerEmail:'agent@triplettransport.com',doc:'doc',stop:'pickup1'};
const sender=address('ChainTracking@TripleTTransport.com');
const text="Triple T - 23\nLoad #1234567\nOrigin: City A\nRecent conversation:\nOperator (Triple T - 23)AI New\n***REMINDER*** Please remember to confirm you receive all PO's listed on your rate confirmation. 07:10 PM CST";
const note={id:'abc',isDraft:false,subject:'Re: Load#1234567 City A to City B - Triple T - 23',
  sender,from:sender,receivedDateTime:'2026-12-19T01:10:00Z',internetMessageHeaders:[],
  toRecipients:[address('nartaexpress@hotmail.com')],ccRecipients:[],uniqueBody:{contentType:'text',content:text}};
test('only the latest matching team PO reminder can trigger the fixed internal check',()=>{
  assert.equal(verifiedReminder(note,note,job,[job]),true);
  for(const patch of [
    {subject:note.subject.replace(' - 23',' - 24')},{subject:'FW: '+note.subject},
    {subject:note.subject.replace('1234567','12345678')},
    {from:address('chaintracking@triplettransport.com.invalid')},{toRecipients:[]},
    {internetMessageHeaders:[{name:'Authentication-Results',value:'dmarc=fail'}]},
    {uniqueBody:{contentType:'text',content:text.replace('***REMINDER***','Disregard this. 08:00 PM CST Older: ***REMINDER***')}}
  ]){
    const bad={...note,...patch};
    assert.equal(verifiedReminder(bad,bad,job,[job]),false);
  }
  assert.equal(poHeader(note,job,[job,{...job,id:'other',number:'1234567'}]),false);
});
test('assigned sender may ask directly, no arbitrary command or second load',()=>{
  const a=address(job.brokerEmail),m={...note,subject:'Re: order # 1234567',sender:a,from:a,
    uniqueBody:{contentType:'text',content:'Please check all POs before leaving the shipper.'}};
  assert.equal(verifiedReminder(m,m,job,[job]),true);
  assert.equal(poHeader({...m,subject:'Re: order # 1234567 / 5555555'},job,[job]),false);
  m.uniqueBody.content='Do not check all POs before leaving.';
  assert.equal(verifiedReminder(m,m,job,[job]),false);
});
test('delivery rows must balance pickup rows and exclude repeated appointment',()=>{
  const ids=['7520000001','7520000002'],appt='87654321';
  const words=['TRIPLE T TRANSPORT, INC.','CONTRACT CARRIER LOAD CONFIRMATION','LOAD #',job.number,
    'Date and time:','Appointment number:',appt,appt,'FROZEN FOOD',appt,'FROZEN FOOD',
    'Date and time:',ids[0],'FROZEN FOOD',ids[1],'FROZEN FOOD'];
  assert.deepEqual(poRows(words,job.number,appt),ids);
  for(const bad of [words.slice(0,-2),[...words,'Date and time:'],words.map(x=>x===ids[1]?ids[0]:x),words.map(x=>x===job.number?'24-1234567':x)])
    assert.deepEqual(poRows(bad,job.number,appt),[]);
});
test('optional mailbox path rechecks source and queues no made-up numbers for an unreadable rate con',async()=>{
  const events=[];
  const call=async(name,{p_input:p})=>{assert.equal(name,'rr_broker_pickup_po');events.push(p);
    if(p.op==='list')return [job];if(p.op==='read')return {data:'AA==',hash:'bad'};return true;};
  const check=await preparePoWatch(call,'lease',[job]);
  const adapter=createBrokerMailbox({token:'mock',request:async url=>Response.json(new URL(url).pathname.endsWith('/abc')?note:{value:[note]})});
  const scan=await adapter.recentScan('2026-12-19T01:00:00Z','2026-12-19T01:15:00Z',[job],check.observe);
  assert.deepEqual(scan.matches,[]);
  await check.finish(adapter);
  assert.deepEqual(events.map(e=>e.op),['list','read','queue']);
  assert.deepEqual(events.at(-1).orders,[]);
  assert.equal(events.at(-1).notice.id,note.id);
  assert.equal(JSON.stringify(events).includes('REMINDER'),false);
});
test('arrival or upcoming pickup permits a single check without email evidence, disabled settings suppress it',async()=>{
  for(const due of [true,false]){
    const events=[];
    const check=await preparePoWatch(async(_,args)=>{
      const p=args.p_input;events.push(p.op);
      return p.op==='list'?[{...job,due}]:{};
    },'lease',[job]);
    await check.finish({});
    assert.deepEqual(events,due?['list','read','queue']:['list']);
  }
  assert.equal(await preparePoWatch(async()=>[],'lease',[job]),null);
});
test('PO email is internal and puts each order on its own line',()=>{
  const mail=driverRequirementMail({id:'00000000-0000-4000-8000-000000000033',
    recipient:'driver@example.invalid',loadNumber:job.number,phase:'pickup',
    action:'Para se me dalë prej shipperit, kontrolloji krejt PO-të. 2 PO: 7520000001, 7520000002. Konfirmo.'}).message;
  assert.match(mail.body.content,/7520000001\n7520000002/);
  assert.deepEqual(mail.toRecipients,[address('driver@example.invalid')]);
  assert.equal(mail.ccRecipients,undefined);assert.equal(mail.bccRecipients,undefined);
});
