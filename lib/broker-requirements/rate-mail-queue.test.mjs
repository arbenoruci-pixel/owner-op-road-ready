import assert from 'node:assert/strict';
import test from 'node:test';
import {inboxView,reviewSummary,prefillRateReview} from '../../app/operator/rateMailReview.js';

const fields={
  gross_cents:176599,pickup_address:'1 Test Rd, Chicago IL',delivery_address:'9 East St, Detroit MI',
  pickup_at:'2026-12-16T16:00:00Z',pickup_timezone:'America/Chicago',delivery_number:'DEL-2',
  steps:[{kind:'pickup',place:'North',reference:'PU-1'},{kind:'delivery',place:'South',schedule:'FCFS'},
    {title:'Dispatch instructions',detail:'Call before arrival.'}]
};
const row={id:1,autoState:'review',reason:'driver_unclear',
  extracted:{loadNumber:'A1234',broker:'Fixture',brokerEmail:'test@example.test',driverName:'Unconfirmed',fields}};
const local={loadNumber:'',pickup:'',gross:'',extraStops:[],warnings:[]};

test('review count comes from the whole inbox and review rows precede pending items',()=>{
  const files=[{id:2,autoState:'reading'},row];
  const view=inboxView({enabled:true,reviewCount:9,total:53,files});
  assert.equal(view.status,'9 to review');
  assert.deepEqual(view.rows.map(e=>e.id),[1,2]);
  assert.equal(files[0].id,2);
  assert.equal(inboxView({enabled:true,total:1,files:[{name:'older.pdf'}]}).status,'1 pending');
  assert.equal(inboxView(null,true).status,'Retry');
  assert.equal(reviewSummary(row).heading,'#A1234 · Fixture · $1765.99');
  assert.equal(reviewSummary(row).reason,'Choose a driver');
});

test('verified manual review fills blanks before editing, never selects a driver or overwrites local values',()=>{
  const read=prefillRateReview({...local,broker:'Local Broker',delivery:'Original address'},row);
  assert.equal(read.broker,'Local Broker');
  assert.equal(read.delivery,'Original address');
  assert.equal(read.loadNumber,'A1234');
  assert.equal(read.pickup,fields.pickup_address);
  assert.equal(read.pickupAt,fields.pickup_at);
  assert.equal(read.pickupTz,'America/Chicago');
  assert.equal(read.pu,'PU-1');
  assert.equal(read.del,'DEL-2');
  assert.equal(read.deliveryWindow,'FCFS');
  assert.equal(read.brokerEmail,row.extracted.brokerEmail);
  assert.equal(read.steps,'Call before arrival.');
  assert.equal(read.gross,'1765.99');
  for(const key of ['operatorId','driver','driverName','brokerReview','accessorials'])assert.equal(Object.hasOwn(read,key),false);
  assert.equal(prefillRateReview({...local,uncertainTotal:true},row).gross,'');
  assert.equal(prefillRateReview({...local,pickupTz:'America/New_York'},row).pickupAt,undefined);
});

test('manual uploads, mismatched loads and revisions keep the original reading',()=>{
  for(const other of [null,{...row,autoState:'reading'},{...row,reason:'existing_load'},{...row,reason:'revised_or_cancelled'}])
    assert.equal(prefillRateReview(local,other),local);
  for(const read of [{...local,invalidDocument:true},{...local,loadNumber:'Other'}])
    assert.equal(prefillRateReview(read,row),read);
});

test('extra stops keep their printed order and existing reader stops are preserved',()=>{
  const via=[{kind:'pickup',address:'West Rd'},{kind:'delivery',address:'East Rd'}];
  const steps=[fields.steps[0],...via,fields.steps[1]];
  const multi={...row,extracted:{...row.extracted,fields:{...fields,steps}}};
  const toStop=(reading,kind)=>({kind,address:reading[kind]});
  assert.deepEqual(prefillRateReview(local,multi,toStop).extraStops,via);
  const extraStops=[{kind:'pickup',address:'Local stop'}];
  assert.equal(prefillRateReview({...local,extraStops},multi,toStop).extraStops,extraStops);
});
