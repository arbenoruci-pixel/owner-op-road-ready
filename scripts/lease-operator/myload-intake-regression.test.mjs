import test from 'node:test';
import assert from 'node:assert/strict';
import {localAppointment,pickupWindowDay,printedWindow} from '../../app/operator/appointmentWindow.js';
import {parseScotlynnRate} from '../../app/operator/scotlynnRateLayout.js';
import {companyLoadDraft,dispatchChanges} from '../../app/operator/companyLoadEdit.js';
import {dispatchDraft} from '../../app/operator/companyRateDispatch.js';
import {brokerCallOptions,stepPhones} from '../../app/operator/stopGuide.js';
import {normalizeRateMailResponse} from '../../lib/reader-ai/rate-mail.js';

const input=()=>({
  document:'rate_confirmation',loadNumber:'FX-2079',broker:'Fixture Logistics',carrier:'Narta Express LLC',mc:'871792',
  driverName:'Example Driver',driverLabel:'Driver',driverPhone:'312-555-0123',brokerEmail:'dispatch@fixture.example',
  brokerPhone:'312-555-0137',grossUSD:'2000',equipment:'Van',commodity:'Boxes',weight:'30000 lb',
  reeferInstructions:'',instructions:'',ielPayLines:[],rules:{tracking:'',detention:'',layover:'',lumper:'',podDeadline:''},
  stops:[
    {kind:'pickup',place:'Alpha',address:'123 Example St, Chicago, IL 60601',reference:'0071',schedule:'12/23/2026 09:00 CT',wall:'2026-12-23T09:00',zone:'America/Chicago',detail:''},
    {kind:'delivery',place:'Beta',address:'150 Example Rd, Rockford, IL 61101',reference:'B2',schedule:'12/23/2026 13:00 CT',wall:'2026-12-23T13:00',zone:'America/Chicago',detail:''},
    {kind:'delivery',place:'Delta',address:'456 Example Rd, Detroit, MI 48201',reference:'0009',schedule:'12/24/2026 09:00 ET',wall:'2026-12-24T09:00',zone:'America/New_York',detail:''}
  ]
});
function trip(){
  const load=normalizeRateMailResponse(input()).fields;
  const route=load.steps.slice(0,3).map((s,i)=>({...s,number:i||1,note:s.detail}));
  return {load,route,draft:companyLoadDraft(load,route)};
}

test('local Scotlynn preserves meridiem, signed setpoint, units, mode and split OCR cells',()=>{
  const lines=['Rate Confirmation','Scotlynn USA Division','Trailer: Reefer','Temp:', '-10 F','Reefer Mode: Continuous',
    'Stop Details','PU 1 Name: SAMPLE WORKS','Arrive Between: 12/23/2026 05:00','PM','Address: 123 Sample Drive',
    'And: 12/23/2026 07:00 PM','MADISON WI 53703','Stop Details','SO 2 Name: Sample Depot',
    'Arrive Between: 12/24/2026 1:00 PM','Address: 456 Test Street','And: 12/24/2026 07:00 PM',
    'DEARBORN MI 48120','Total Carrier Pay: $1,500.00','Order: 1234567'];
  const read=()=>parseScotlynnRate([{number:1,observations:[{source:'pdf-text-layer',lines:lines.map(text=>({text}))}]}]);
  const rate=read();
  assert.equal(rate.pickupWindow,'12/23/2026 05:00 PM – 12/23/2026 07:00 PM');
  assert.equal(rate.deliveryWindow,'12/24/2026 1:00 PM – 12/24/2026 07:00 PM');
  assert.equal(rate.reeferInstructions,'Temp: -10 F · Reefer Mode: Continuous');
  lines.splice(5,0,'Temp: 40 F');
  assert.doesNotMatch(read().reeferInstructions,/40 F|-10 F/);
  assert.match(read().warnings.join(' '),/Verify the reefer temperature/);
});

test('manual windows retain the printed dates and distinguish noon, midnight and date-only FCFS',()=>{
  assert.equal(printedWindow('12/24/26 12:00 AM').wall,'2026-12-24T00:00');
  assert.equal(printedWindow('12/24/26 12:00 PM').wall,'2026-12-24T12:00');
  assert.equal(printedWindow('12/24/26 9 PM').wall,'2026-12-24T21:00');
  const form=new FormData();
  for(const [key,value] of Object.entries({operatorId:'op',broker:'Fixture',gross:'1000',loadNumber:'F099',
    pickup:'123 Example Street, Chicago, IL 60601',pickupWindow:'12/23/2026 0900 CT',
    delivery:'456 Test St, Detroit, MI 48201',deliveryWindow:'FCFS 12/24/26'}))form.set(key,value);
  const roster=[{id:'op',workspace_kind:'carrier',carrier_user_id:'office'}];
  const read=()=>dispatchDraft(form,roster,'office').fields;
  assert.equal(read().pickup_at,'2026-12-23T15:00:00.000Z');
  assert.equal(read().delivery_at,null);
  form.set('pickupWindow','FCFS 12/23/2026');
  assert.equal(read().pickup_at,null);
  assert.equal(pickupWindowDay(read()),'2026-12-23');
  assert.equal(pickupWindowDay({steps:[{title:'Pickup 1',schedule:'FCFS 2026-12-25'}]}),'2026-12-25');
  assert.equal(pickupWindowDay({steps:[{title:'Pickup 1',schedule:'FCFS'}]}),'');
});

test('invalid dates, ambiguous clocks, spring gaps and conflicting zones cannot become exact appointments',()=>{
  for(const clock of ['11/01/2026 01:30','03/08/2026 02:15','02/29/2026 0900','12/28/2026 08:00–10:00 PM','12/23/2026 0900 ET'])
    assert.throws(()=>localAppointment(clock,'','America/Chicago','Pickup'));
  assert.throws(()=>localAppointment('12/23/2026 0900','','','Pickup'),/time zone/);
  assert.equal(localAppointment('12/23/2026 0900 CT','','America/Chicago','Pickup').at,'2026-12-23T15:00:00.000Z');
});

test('automatic reader routes ambiguous dates, missing clocks and missing streets to office review',()=>{
  for(const changed of [{wall:'',schedule:'12/23/2026 0900 CT'},{wall:'',schedule:'12/23/2026 09:00 CT'},
      {zone:'America/New_York'},{wall:'2026-12-22T09:00'},{address:'Chicago, IL 60601'}]){
    const row=input();Object.assign(row.stops[0],changed);
    assert.throws(()=>normalizeRateMailResponse(row),/rate_review_(appointment|address)/);
  }
  const row=input();row.stops[0].schedule='FCFS 12/23/2026';row.stops[0].wall='';
  assert.equal(normalizeRateMailResponse(row).fields.pickup_at,null);
  assert.equal(normalizeRateMailResponse({...row,driverLabel:'Dispatcher'}).driverName,null);
  for(const document of ['revision','cancelled'])assert.throws(()=>normalizeRateMailResponse({...row,document}),/rate_review_document/);
});

test('manual intermediate edits revalidate chronology, local dates and clock offsets',()=>{
  const {load,route,draft}=trip();
  const apply=()=>dispatchChanges(load,route,draft);
  const original={...draft.stops[1]};
  for(const edit of [{at:'2026-12-22T13:00:00-06:00',schedule:'12/22/26 1300 CT'},
    {at:'2026-12-22T13:00:00-06:00'},{zone:'Fake/Chicago'},{zone:'America/New_York'},
    {at:'2026-12-23T13:00:00'},{address:''},{at:'2026-02-30T13:00:00-06:00'}]){
    draft.stops[1]={...original,...edit};assert.throws(apply);
  }
  draft.stops[1]={...original,schedule:'12/23/2026 1400 CT',at:'2026-12-23T14:00:00-06:00'};
  const saved=apply();assert.equal(saved.steps[1].at,'2026-12-23T14:00:00-06:00');
  assert.equal(saved.steps[2].address,route[2].address);
  assert.equal(saved.steps[2].reference,'0009');
});

test('explicit broker replacement and clearing take precedence over the imported PDF and tracking fallback',()=>{
  const {load,route,draft}=trip();
  draft.rules.brokerPhone='219-555-0188';
  const revised={...load,...dispatchChanges(load,route,draft)};
  const instruction={label:'Dispatch',body:'Call broker before arrival'};
  assert.equal(brokerCallOptions(revised,route[0]).assigned.href,'tel:+12195550188');
  assert.equal(stepPhones(instruction,revised)[0].href,'tel:+12195550188');
  const clear=companyLoadDraft(revised,route);
  clear.rules.brokerPhone='';
  const cleared={...revised,...dispatchChanges(revised,route,clear)};
  assert.equal(companyLoadDraft(cleared,route).rules.brokerPhone,'');
  assert.deepEqual(brokerCallOptions(cleared,route[0]),{});
  assert.deepEqual(stepPhones(instruction,cleared),[]);
  assert.equal(cleared.steps.at(-1).brokerPhone,'312-555-0137');
});

test('unreviewed phone conflicts still require manual selection',()=>{
  const {load,route}=trip();
  load.broker_rules={brokerPhone:'312-555-0114'};
  assert.equal(brokerCallOptions(load,route[0]).assigned,undefined);
  assert.deepEqual(stepPhones({label:'Dispatch',body:'Call broker before arrival'},load),[]);
  const legacy={...load,steps:[],broker_rules:{brokerPhone:'312-555-0114',broker_phone:'312-555-0115'}};
  assert.equal(brokerCallOptions(legacy,route[0]).assigned,undefined);
  const draft=companyLoadDraft(legacy,route);
  draft.rules.brokerPhone='312-555-0116';
  const confirmed={...legacy,...dispatchChanges(legacy,route,draft)};
  assert.equal(brokerCallOptions(confirmed,route[0]).assigned.href,'tel:+13125550116');
});
