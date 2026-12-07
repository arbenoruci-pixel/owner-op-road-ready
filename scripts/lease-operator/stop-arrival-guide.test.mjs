import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {arrivalEmail, brokerCallOptions, brokerDialNumber, brokerEmail, facilityEmail, guideStorageKey, requestsBrokerBol, stepPhones, stopGuideItems, stopStillOpen} from '../../app/operator/stopGuide.js';

test('a pickup instruction can open the BOL panel without sending the document', () => {
  assert.equal(requestsBrokerBol({body:'Email a signed bill of lading to the broker before leaving.'}), true);
  assert.equal(requestsBrokerBol({label:'Broker directions',body:'Do not send the BOL.'}), false);
  assert.equal(requestsBrokerBol({body:'Email the signed BOL to the receiver.'}), false);
  assert.equal(requestsBrokerBol({body:'Email the broker the signed POD.'}), false);
});
register(new URL('../test-jsx-loader.mjs', import.meta.url));
register(new URL('./step3.css-loader.mjs', import.meta.url));
const {default:StopArrivalGuide} = await import('../../app/operator/StopArrivalGuide.jsx');

const pickup = {key:'pickup-1',kind:'pickup',number:1,place:'Test shipper',address:'100 Fixture Road',note:'Call the broker. Photograph all pages.',zone:'America/Chicago',arrivedAt:null};
const delivery = {key:'drop-2',kind:'delivery',number:2,place:'Test receiver',note:'Use door 12.',zone:'America/New_York',arrivedAt:null};
const load = {id:'training-test',load_number:'ABC-123',steps:[
  {kind:'pickup',title:'Pickup · Fixture',detail:pickup.note},
  {kind:'delivery',title:'Final delivery · Fixture',detail:delivery.note},
  {title:'Pickup instructions',appliesTo:'pickup',detail:'Use an intact seal.'},
  {title:'Delivery 1 requirements',detail:'Use door 19.'},
  {title:'Pallet count',stopKey:'drop-2',detail:'Count four pallets.'},
  {title:'Broker contact',brokerEmail:'broker@example.test',brokerPhone:'(312) 555-0199 ext. 47'},
],broker_rules:{tracking:'Leave tracking on.',podDeadline:'Report to accounting@example.test.'}};

test('each stop shows only its own source notes, scoped additional requirements and load-wide rules', () => {
  const pickupBodies=stopGuideItems(load,pickup).map(x=>x.body);
  const deliveryBodies=stopGuideItems(load,delivery).map(x=>x.body);
  assert.deepEqual(pickupBodies,['Call the broker.','Photograph all pages.','Use an intact seal.','Leave tracking on.']);
  assert.deepEqual(deliveryBodies,['Use door 12.','Count four pallets.','Leave tracking on.','Report to accounting@example.test.']);
  assert.deepEqual(stopGuideItems({steps:null}, {...pickup,note:null}), []);
});

test('route order uses completion and POD evidence, including legacy loads with multiple pickups', () => {
  const done = {...pickup, doneAt:'2026-12-01'}, received = {...delivery,pods:[{id:'pod'}]};
  const multi = [done,pickup,received,delivery];
  assert.equal(multi.find(stop => stopStillOpen(stop,multi,'picked_up')),pickup);
  assert.equal(multi.find(stop => stopStillOpen(stop,multi,'assigned')),pickup);
  assert.equal([pickup,received,delivery].find(stop => stopStillOpen(stop,[pickup,received,delivery],'picked_up')),delivery);
  assert.ok(stopStillOpen({...pickup,arrivedAt:'2026-12-01'},multi,'assigned'));
});

test('phone actions use source instruction or explicit broker contact including extension', () => {
  assert.equal(stepPhones({label:'Stop',body:'Call the broker.'},load)[0].href,'tel:+13125550199;ext=47');
  assert.equal(stepPhones({label:'Stop',body:'Call receiving at 800-555-0123 ext. 2.'},load)[0].href,'tel:+18005550123;ext=2');
  assert.equal(stepPhones({label:'Stop',body:'Text your ETA to 312-555-0156.'},load,'sms')[0].href,'sms:+13125550156');
  assert.equal(stepPhones({label:'Stop',body:'Call 3125550124.'},load)[0].href,'tel:+13125550124');
  const separate={label:'Stop',body:'Call 312-555-0155 and text 312-555-0166.'};
  assert.deepEqual(stepPhones(separate,load).map(p => p.href),['tel:+13125550155']);
  assert.deepEqual(stepPhones(separate,load,'sms').map(p => p.href),['sms:+13125550166']);
  assert.deepEqual(stepPhones({label:'Stop',body:'Call receiving and give PO # 3125550110.'},load),[]);
  assert.deepEqual(stepPhones({label:'Stop',body:'Use PO 8005550123.'},load),[]);
  assert.deepEqual(stepPhones({label:'Stop',body:'Do not call the broker.'},load),[]);
  assert.deepEqual(stepPhones({label:'Stop',body:'Do not text 312-555-0177.'},load,'sms'),[]);
  assert.deepEqual(stepPhones({label:'Stop',body:'Text the broker.'},load,'sms'),[]); // Voice line with extension
  assert.deepEqual(stepPhones({label:'Stop',body:'Call the broker.'},{}),[]);
  assert.deepEqual(stepPhones({label:'Stop',body:'Call the broker.'},{broker_rules:{brokerPhone:'javascript:1234567890'}}),[]);
});

test('Call broker dials a single assigned contact and retains context for stop-specific numbers', () => {
  const assigned = brokerCallOptions(load,pickup);
  assert.equal(assigned.assigned.href,'tel:+13125550199;ext=47');
  const conflicting = {...load,broker_rules:{brokerPhone:'312-555-0102'}};
  assert.equal(brokerCallOptions(conflicting,pickup).assigned,undefined);
  assert.equal(brokerDialNumber('312-555-0199 and 312-555-0102'),null);
  assert.equal(brokerDialNumber('(312) 555-0199 ext. 47').href,assigned.assigned.href);

  const directions = 'Call the broker at 312-555-0133 if the trailer is rejected.';
  const stop = {...pickup,note:'Call receiving at 312-555-0142. ' + directions};
  const contacts = brokerCallOptions({broker_name:'Example brokerage'},stop);
  assert.equal(contacts.assigned,undefined);
  assert.deepEqual(contacts.directions.map(item => [item.phone.href,item.detail]),[['tel:+13125550133',directions]]);
});

test('broker draft uses the explicitly recorded contact and correct stop, guards ambiguity and header injection', () => {
  const msg = arrivalEmail(load,delivery,'Delivery 2','2026-12-02T17:45:00Z');
  const mail=new URL(msg.href);
  assert.equal(msg.recipient,'broker@example.test');
  assert.equal(mail.pathname,'broker@example.test');
  assert.match(mail.searchParams.get('body'),/delivery 2 at Test receiver.*12:45 PM EST/);
  assert.match(mail.searchParams.get('subject'),/delivery 2.*ABC-123/);
  assert.equal(arrivalEmail(load,pickup,'Pickup',null),null);
  assert.equal(brokerEmail({steps:[{title:'Pickup · test',detail:'Booking contact: Jane, jane@example.test. Send POD to bills@example.test.'}]}),'jane@example.test');
  assert.equal(brokerEmail({steps:[{title:'Delivery',detail:'Email warehouse ops@example.test. Accounting: pay@example.test.'}]}),'');
  assert.equal(brokerEmail({broker_rules:{brokerEmail:'a@example.test\r\nBcc:bad@example.test'}}),'');
  assert.equal(brokerEmail({steps:[{title:'Pickup',detail:'Broker contact: a@example.test or b@example.test.'}]}),'');
  assert.equal(new URL(arrivalEmail(load,{...pickup,place:'X &bcc=spam@example.test'},'Pickup','2026-12-02T17:45:00Z').href).searchParams.has('bcc'),false);
});

test('arrival drafts for this load use the assigned representative at pickup and delivery', () => {
  const assigned = {...load, broker_rules:{brokerEmail:'rep+load@example.test'}};
  const time = '2026-12-02T17:45:00Z';
  for (const [stop, label] of [[pickup, 'Pickup'], [delivery, 'Delivery 2']]) {
    const draft = arrivalEmail(assigned, stop, label, time);
    assert.equal(decodeURIComponent(new URL(draft.href).pathname), 'rep+load@example.test');
    const html = renderToStaticMarkup(React.createElement(StopArrivalGuide, {
      load:assigned, stop:{...stop,arrivedAt:time}, label, canArrive:true,
    }));
    assert.match(html, /href="mailto:rep%2Bload@example\.test\?subject=/);
    assert.match(html, /To: rep\+load@example\.test/);
    assert.doesNotMatch(html, /mailto:broker@example\.test/);
  }
});

test('an unassigned load never launches a recipientless draft or substitutes an after-hours address', () => {
  const unassigned = {...load,steps:[{title:'Pickup',detail:'After 5 PM ET booking contact: nights@example.test.'}]};
  const time = '2026-12-02T17:45:00Z';
  assert.equal(brokerEmail(unassigned), '');
  assert.equal(arrivalEmail(unassigned, pickup, 'Pickup', time), null);
  for (const brokerEmailValue of [null,'','a@example.test, b@example.test']) {
    assert.equal(brokerEmail({...load,broker_rules:{brokerEmail:brokerEmailValue}}), '');
  }
  const html = renderToStaticMarkup(React.createElement(StopArrivalGuide, {
    load:unassigned, stop:{...pickup,arrivedAt:time}, label:'Pickup', canArrive:true,
  }));
  assert.doesNotMatch(html, /mailto:/);
  assert.match(html, /Ask dispatch to confirm the broker email for this load/);
});

test('progress stays separate per load, stop and revision', () => {
  const items=stopGuideItems(load,pickup),key=guideStorageKey(load.id,pickup.key,items);
  for (const next of [guideStorageKey('another',pickup.key,items),guideStorageKey(load.id,'other',items),guideStorageKey(load.id,pickup.key,[...items,{label:'Pickup',body:'Changed dispatch note'}])]) assert.notEqual(key,next);
});

test('arrival is intentional, capability/version gated, and submitted is distinct from queued', () => {
  const render = (stop,canArrive=true) => renderToStaticMarkup(React.createElement(StopArrivalGuide,{
    load,stop,label:'Pickup',canArrive,isExpected:true,
    recordArrival(){throw Error('Render must not record an arrival');},onRecorded(){throw Error('Render must not dispatch');},
  }));
  assert.match(render(pickup),/Arrive at shipper</);
  assert.doesNotMatch(render({...pickup,arrivedAt:undefined,arrivalEnabled:false}),/Arrive at shipper</);
  const {arrivedAt:omitted,...legacy}=pickup;
  assert.doesNotMatch(render(legacy),/Arrive at shipper</);
  assert.doesNotMatch(render({...pickup,doneAt:'2026-01-01'}),/Arrive at shipper</);
  assert.doesNotMatch(render({...pickup,pods:[{id:'pod'}]}),/Arrive at shipper</);
  assert.doesNotMatch(render(pickup,false),/Arrive at shipper</);
  assert.doesNotMatch(render({...pickup,arrivalNeedsReview:true}),/Arrive at shipper</);
  assert.match(render({...pickup,arrivalNeedsReview:true}),/confirm the earlier arrival/);
  assert.doesNotMatch(render(pickup),/mailto:|email queued|email submitted/i);
  const arrived={...pickup,arrivedAt:'2026-12-02T17:45:00Z',officeNotice:'queued'};
  assert.match(render(arrived),/mailto:broker@example.test/);
  assert.match(render(arrived),/Dispatch email queued/);
  assert.doesNotMatch(render(arrived),/Arrive at shipper</);
  assert.match(render({...arrived,officeNotice:'submitted'}),/Dispatch email submitted/);
});

test('a facility recipient is specific to the stop and its role', () => {
  const time = '2026-12-02T17:45:00Z';
  const stop = {...pickup,note:'Check in at the gate.\nShipper email: shipper@example.test\nReceiver email: receiver@example.test'};
  assert.equal(facilityEmail(stop),'shipper@example.test');
  assert.equal(facilityEmail({...stop,kind:'delivery'}),'receiver@example.test');
  assert.equal(facilityEmail({...stop,note:'Billing email: bills@example.test'}),'');
  assert.equal(facilityEmail({...stop,note:'Shipper email: one@example.test\nShipper email: two@example.test'}),'');
  const draft = arrivalEmail(load,stop,'Pickup',time,facilityEmail(stop));
  assert.equal(new URL(draft.href).pathname,'shipper@example.test');
  assert.equal(arrivalEmail(load,stop,'Pickup',time,'shipper@example.test?bcc=office@example.test'),null);
});

test('confirmed arrivals on completed stops can reopen the email without another arrival', () => {
  const time = '2026-12-02T17:45:00Z';
  const html = renderToStaticMarkup(React.createElement(StopArrivalGuide, {
    load, stop:{...pickup,arrivedAt:time,doneAt:time}, label:'Pickup', canArrive:false,
  }));
  assert.match(html,/Email arrival update/);
  assert.match(html,/mailto:broker@example.test/);
  assert.doesNotMatch(html,/Arrive at shipper</);
});

test('a carrier can review the stop without recording arrival or preparing a driver arrival email', () => {
  function preview(stop) {
    return renderToStaticMarkup(React.createElement(StopArrivalGuide, {
      load, stop, label:'Pickup', readOnly:true, canArrive:true, isExpected:true,
    }));
  }
  assert.match(preview(pickup), /<button[^>]*disabled=""[^>]*>.*?Arrive at shipper</s);
  const html = preview({...pickup, arrivedAt:'2026-12-02T17:45:00Z', officeNotice:'submitted'});
  assert.match(html, /Dispatch email submitted/);
  assert.match(html, /Driver instructions/);
  assert.doesNotMatch(html, /mailto:|aria-label="Arrival email"/);
});

test('automatic arrival never offers a separate shipper or receiver action and preserves dispatch, broker and paperwork',()=>{
  for (const stop of [pickup,delivery]) {
    const role=stop.kind==='pickup'?'Shipper':'Receiver';
    const render=props=>renderToStaticMarkup(React.createElement(StopArrivalGuide,{
      load,stop:{...stop,arrivedAt:'2026-12-02T17:45:00Z',autoBrokerArrivalEnabled:true,officeNotice:'queued',
        brokerArrivalNotice:'queued',...props},label:role,canArrive:true,
      quickTools:React.createElement('button',null,'Paperwork'),
    }));
    for(const props of [{},{note:role+' email: info@example.test'},{brokerArrivalNotice:'missing'},{brokerArrivalNotice:null}]){
      const html=render(props);
      assert.doesNotMatch(html,/Email receiver|Email shipper|Email arrival update|aria-label="Arrival email"|(?:Receiver|Shipper) arrival email/i);
      assert.match(html,/Dispatch email queued/);
      assert.match(html,/Paperwork/);
    }
    for(const [facilityArrivalNotice,status] of [['queued','queued.'],['submitted','submitted.'],['review','needs office review.']]){
      const html=render({facilityArrivalNotice,arrivalNotifyEmail:'gate@example.test'});
      assert.ok(html.includes(role+' arrival email '+status));
      assert.match(html,/Broker arrival email queued/);
      assert.doesNotMatch(html,/Email receiver|Email shipper|Email arrival update|gate@example.test/i);
    }
  }
});
