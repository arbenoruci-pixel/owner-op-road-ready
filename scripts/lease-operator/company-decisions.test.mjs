import test from 'node:test';
import assert from 'node:assert/strict';
import {companyToday} from '../../app/operator/companyToday.js';
import {companyDecisions,brokerSelection,resolvedBrokerNotes} from '../../app/operator/companyDecisions.js';
import {memoArchiveSelection} from '../../lib/narta-ai/office-dashboard.js';

const now=Date.parse('2026-12-14T17:00:00Z');
const driver={id:'op',driver_name:'Fixture Driver'};
const load={id:'trip',operator_id:driver.id,load_number:'L-7',load_type:'FREIGHT',status:'assigned',
  billing_channel:'FIRSTLINE_FACTORED',broker_name:'Broker'};
const memo={memoId:'a',operatorId:driver.id,loadId:load.id,loadStatus:'assigned',category:'tracking',
  quote:'Check tracking before pickup.',sender:'broker@example.test',receivedAt:'2026-12-14T15:55:00Z'};
const billing={load_id:load.id,status:'invoiced',source:'outlook',invoice_number:'NEX-L7',
  firstlineDelivery:'pending',invoiced_at:'2026-12-14T09:00:00-06:00'};
const view=(attrs={},extra={})=>companyToday({operators:[driver],loads:[{...load,...attrs}],...extra},now);

test('keeps original stop actions, names, keys and destinations without mutating or repeating them',()=>{
  const pod={id:'trip:missing-pod',kind:'missing-pod',tone:'urgent',stopKey:'delivery-3',detail:'Delivery 3',target:'load'};
  const step={id:'trip:stop-workflow:b',kind:'stop-workflow:b',tone:'warning',stopKey:'b',target:'load',action:'Check email status'};
  const today={drivers:[],issues:[pod,pod,step]};
  const before=structuredClone(today);
  assert.deepEqual(companyDecisions(today),[{...pod,action:'Check the stop and link the signed POD'},step]);
  assert.deepEqual(today,before);
  assert.deepEqual(companyDecisions(null,[memo]),[]);
});

test('one broker decision per load with the most urgent evidence, separate from other tasks',()=>{
  const today=view({}, {settlements:[{id:'previous',operator_id:driver.id,week_start:'2026-12-07',status:'draft'}]});
  const rows=[memo,memo,{...memo,memoId:'b',category:'temperature',quote:'RC 40°F and BOL 44°F. Verify today.'}];
  const tasks=companyDecisions(today,rows,now);
  assert.deepEqual(tasks.map(item=>item.kind),['broker-email','settlement']);
  const [first]=tasks;
  assert.equal(first.loadId,load.id);
  assert.equal(first.operatorId,driver.id);
  assert.equal(first.target,'load');
  assert.equal(first.tone,'urgent');
  assert.equal(first.title,'Temperature conflict');
  assert.match(first.detail,/2 items/);
  assert.match(first.action,/40°F.*44°F.*written confirmation/);
  assert.doesNotMatch(JSON.stringify(tasks),/broker@example|Verify today/);
});

test('suppresses archived, stale, foreign, acknowledged and practice memo evidence',()=>{
  for(const change of [{archived:true},{operatorId:'other'},{loadId:'other'},{loadStatus:'closed'},
    {quote:'Tracking is active.'},{sender:'docs@nartaexpress.com'}]){
    assert.deepEqual(companyDecisions(view(),[{...memo,...change}],now),[]);
  }
  for(const change of [{status:'cancelled'},{status:'delivered'},{load_number:'TEST-1'},{broker_rules:{testOnly:true}}]){
    assert.deepEqual(companyDecisions(view(change),[memo],now),[]);
  }
  const done={key:'delivery',kind:'delivery',number:1,doneAt:memo.receivedAt,pods:[{id:'pod'}]};
  const completed=view({status:'picked_up'},{routes:{trip:[done]}});
  assert.equal(completed.drivers[0].tripStates.trip.completed,true);
  assert.deepEqual(companyDecisions(completed,[memo],now),[]);
});

test('resolving one temperature conflict cannot archive a different request or a later message',()=>{
  const today=view();
  const conflict={...memo,memoId:'temp',messageId:'yesterday',category:'temperature',quote:'RC 50F BOL 55F'};
  const other={...conflict,memoId:'other',messageId:'previous',quote:'RC 50F BOL 53F',receivedAt:'2026-12-13T08:00:00Z'};
  const tracking=Array.from({length:29},(_,i)=>({...memo,memoId:'tracking-'+i,messageId:'note-'+i}));
  const rows=[...tracking,other,conflict];
  const [task]=companyDecisions(today,rows,now);
  const selected=brokerSelection(task,new Map(rows.map(n=>[n.memoId,n])));
  assert.equal(selected.notes.length,31);
  assert.deepEqual(memoArchiveSelection(selected.current),[{memoId:'temp',loadId:'trip',messageId:'yesterday'}]);
  const samePair={...other,quote:'RC 50F BOL 55F. Send photos too.'};
  const [headline]=companyDecisions(today,[conflict,samePair],now);
  assert.deepEqual(brokerSelection(headline,new Map([['temp',conflict],['other',samePair]])).current,[conflict]);
  const closed={...conflict,archived:true};
  assert.equal(resolvedBrokerNotes(today,[closed,closed,...tracking]).length,1);
  assert.match(companyDecisions(today,[closed,other,...tracking],now)[0].action,/53°F/);
  assert.equal(companyDecisions(today,[closed],now).length,0);
  assert.deepEqual(resolvedBrokerNotes(today,[{...closed,operatorId:'other'}]),[]);
  assert.deepEqual(resolvedBrokerNotes(view({status:'closed'}),[closed]),[]);
  const later={...conflict,messageId:'new-message',receivedAt:'2026-12-14T16:40:00Z'};
  const [again]=companyDecisions(today,[later],now);
  assert.equal(again.title,'Temperature conflict');
  assert.deepEqual(brokerSelection(again,new Map([[later.memoId,later]])).current,[later]);
  assert.deepEqual(brokerSelection(again,new Map()).current,[]);
});

test('receipt check starts at the 2 hour window, never changes billing and clears on proof',()=>{
  const withBilling=attrs=>view({status:'closed'},{billing:[{...billing,...attrs}]});
  const today=withBilling({});
  const before=structuredClone(today);
  assert.deepEqual(companyDecisions(today,[],now-1),[]);
  const [task]=companyDecisions(today,[],now);
  assert.equal(task.kind,'firstline-receipt');
  assert.equal(task.target,'load');
  assert.match(task.detail,/NEX-L7/);
  assert.doesNotMatch(task.action,/resend|paid/i);
  assert.deepEqual(today,before);
  for(const change of [{source:'manual'},{status:'paid'},{firstlineDelivery:'received'},{invoice_number:''},
    {invoiced_at:'2026-12-01'},{invoiced_at:null},{invoiced_at:'bad'},{load_id:'unrelated'}]){
    assert.deepEqual(companyDecisions(withBilling(change),[],now),[]);
  }
  assert.deepEqual(companyDecisions(withBilling({firstlineDelivery:'failed'}),[],now).map(i=>i.kind),['invoice-delivery']);
});
