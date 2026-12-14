import test from 'node:test';
import assert from 'node:assert/strict';
import {companyLoadDate,companyLoadDates,readCompanyDriverLoads,sortCompanyLoads} from '../../app/operator/companyLoadOrder.js';
import {companyToday} from '../../app/operator/companyToday.js';

const completed=(id,actual_delivery_date,extra={})=>({id,load_number:id,status:'delivered',actual_delivery_date,
  pickup_at:null,delivery_timezone:'America/Chicago',...extra});
const ids=rows=>rows.map(row=>row.id);
const dates=(load,route,trip)=>companyLoadDates(load,trip,route).map(d=>[d.label,d.day]);

test('the current trip leads future assignments and uses first pickup and final drop from local windows',()=>{
  const load={id:'258740',load_number:'258740',operator_id:'driver',status:'assigned',load_type:'FREIGHT',
    pickup_at:null,delivery_at:null,updated_at:'2026-12-11T16:40:42Z'};
  const route=[
    {key:'p1',kind:'pickup',number:1,schedule:'12/13/2026 7:00–8:00 AM ET'},
    {key:'p2',kind:'pickup',number:2,schedule:'12/14/2026 1000'},
    {key:'d1',kind:'delivery',number:1,schedule:'2026-12-14 17:00'},
    {key:'d2',kind:'delivery',number:2,schedule:'12/15/2026 7:00–9:00 AM ET'},
  ];
  const next={...load,id:'next',load_number:'next',pickup_at:'2026-12-17T12:00:00Z'};
  const {tripStates,routeEndpoints}=companyToday({operators:[{id:'driver'}],loads:[next,load],routes:{[load.id]:route}},
    Date.parse('2026-12-14T15:00:00Z')).drivers[0];
  assert.equal(tripStates[load.id].key,'active');
  assert.deepEqual(dates(load,routeEndpoints[load.id],tripStates[load.id]),[['Pickup','2026-12-13'],['Delivery','2026-12-15']]);
  const done=completed('1602505','2026-12-13',{delivery_at:'2026-12-12T23:30:00-05:00'});
  assert.deepEqual(ids(sortCompanyLoads([next,done,load],tripStates,routeEndpoints)),['258740','next','1602505']);
  assert.deepEqual(dates(done),[['Delivered','2026-12-13']]);
});

test('separate stop zones and actual finish times survive overnight trips',()=>{
  const pickup={at:'2026-12-12T09:00:00Z',doneAt:'2026-12-14T04:05:00Z',zone:'America/New_York'};
  const delivery={at:'2026-12-16T05:30:00Z',zone:'America/Chicago',doneAt:'2026-12-16T06:30:00Z'};
  assert.deepEqual(dates({status:'picked_up'},{pickup,delivery}),[['Pickup','2026-12-13'],['Delivery','2026-12-15']]);
  const done=completed('legacy',null,{pod_received_at:'2026-12-17T12:00:00Z'});
  assert.deepEqual(dates(done,{delivery}),[['Delivered','2026-12-16']]);
  assert.deepEqual(dates({...done,actual_delivery_date:'2026-12-15'},{delivery}),[['Delivered','2026-12-15']]);
});

test('missing or invalid windows cannot turn an office edit into an active trip date',()=>{
  const load={status:'assigned',updated_at:'2026-12-11T18:00:00Z'};
  assert.deepEqual(dates(load),[]);
  assert.deepEqual(dates(load,{pickup:{schedule:'02/30/2026 09:00'},delivery:{schedule:'12/15 9 AM'}}),[]);
  assert.deepEqual(dates(load,{pickup:{at:'2026-02-30'},delivery:{schedule:'2026-12-15 09:00'}}),[['Delivery','2026-12-15']]);
  assert.deepEqual(dates(load,{pickup:{schedule:'2/9/2026 1130'}}),[['Pickup','2026-02-09']]);
  assert.deepEqual(dates(load,{delivery:{schedule:'12/15/2026 0900'}},{completed:true}),[['Delivery appointment','2026-12-15']]);
});

test('completed history uses actual delivery and ignores later invoice or payment edits',()=>{
  const echo=completed('70299718','2026-12-11',{delivery_at:'2026-12-11T21:30:00Z',pod_received_at:'2026-12-11T22:07:42Z',updated_at:'2026-12-12T12:00:00Z'});
  const old=completed('older','2026-12-09',{pickup_at:'2026-12-08T10:00:00Z',pod_received_at:'2026-12-13T12:00:00Z',updated_at:'2026-12-14T10:00:00Z'});
  const original=[old,echo];
  assert.deepEqual(ids(sortCompanyLoads(original)),['70299718','older']);
  assert.deepEqual(ids(original),['older','70299718']);
  assert.deepEqual(companyLoadDate(echo),{at:'2026-12-11',zone:'UTC',dayOnly:true,label:'Delivered',day:'2026-12-11',time:Date.parse(echo.pod_received_at)});
});

test('legacy completion fallbacks are chronological and retain truthful date labels',()=>{
  const examples=[
    completed('pod',null,{pod_received_at:'2026-12-11T02:00:00Z'}),
    completed('appointment',null,{delivery_at:'2026-12-09T21:00:00Z'}),
    completed('pickup','invalid',{pickup_at:'2026-12-08T15:00:00Z'}),
    completed('updated','2026-02-30',{updated_at:'2026-12-07T10:00:00Z'}),
    completed('unknown',null),
  ];
  assert.deepEqual(ids(sortCompanyLoads([...examples].reverse())),['pod','appointment','pickup','updated','unknown']);
  assert.deepEqual(examples.map(load=>companyLoadDate(load)?.label),['POD received','Delivery appointment','Pickup','Updated',undefined]);
  assert.equal(companyLoadDate(examples[0]).day,'2026-12-10','POD fallback follows the delivery timezone');
  assert.equal(companyLoadDate(completed('day','2026-12-11')).day,'2026-12-11','A confirmed date is never shifted by browser timezone');
});

test('open assignments stay visible while real cancellations and test freight do not interrupt completed history',()=>{
  const rows=[completed('old','2026-12-08'),completed('cancelled','2026-12-14',{cancelled_at:'2026-12-14T00:00:00Z'}),
    completed('TEST-invoice','2026-12-15',{status:'cancelled'}),completed('practice','2026-12-15',{broker_rules:{testOnly:true}}),
    {id:'next',status:'assigned',pickup_at:'2026-12-15T10:00:00Z'},
    {id:'stale-status',status:'assigned',pod_received_at:'2026-12-12T10:00:00Z'},completed('new','2026-12-11')];
  assert.deepEqual(ids(sortCompanyLoads(rows,{'stale-status':{completed:true}})),['next','stale-status','new','old','cancelled']);
  assert.deepEqual(ids(sortCompanyLoads([completed('b',null),completed('a',null)])),['a','b']);
});

function clientFor(rows,failAt=Infinity){
  const calls=[];
  return {calls,from(table){
    assert.equal(table,'rr_lease_loads');
    return {select(fields){
      for(const field of ['actual_delivery_date','pod_received_at','delivery_at','updated_at','broker_rules','cancelled_at'])assert.ok(fields.split(',').includes(field));
      return {eq(field,value){
        assert.equal(field,'operator_id');assert.equal(value,'driver');
        return {order(field){
          assert.equal(field,'id');
          return {async range(start,end){
            calls.push([start,end]);
            if(start>=failAt)return {data:null,error:Error('History read failed')};
            return {data:rows.slice(start,end+1)};
          }};
        }};
      }};
    }};
  }};
}

test('newest delivery on a later server page moves to the first display page without omissions or duplicates',async()=>{
  const rows=Array.from({length:225},(_,i)=>completed(String(i).padStart(3,'0'),'2026-12-01',{pickup_at:'2026-11-30T10:00:00Z'}));
  rows.push(completed('70299718','2026-12-11'));
  const client=clientFor(rows);
  const ordered=sortCompanyLoads(await readCompanyDriverLoads(client,'driver'));
  assert.deepEqual(client.calls,[[0,199],[200,399]]);
  assert.equal(ordered.slice(0,25)[0].id,'70299718');
  const pages=Array.from({length:Math.ceil(ordered.length/25)},(_,page)=>ordered.slice(page*25,(page+1)*25));
  assert.equal(pages.at(-1).length,1);
  assert.equal(new Set(ids(pages.flat())).size,226);
  assert.deepEqual(new Set(ids(pages.flat())),new Set(ids(rows)));
});

test('missing totals are harmless; a failed later page never presents incomplete history as complete',async()=>{
  const rows=Array.from({length:200},(_,i)=>completed(String(i),'2026-12-01'));
  const client=clientFor(rows);
  assert.equal((await readCompanyDriverLoads(client,'driver')).length,200);
  assert.deepEqual(client.calls,[[0,199],[200,399]]);
  await assert.rejects(readCompanyDriverLoads(clientFor(rows,200),'driver'),/History read failed/);
  await assert.rejects(readCompanyDriverLoads(clientFor([rows[0],rows[0]]),'driver'),/load list changed/);
});

test('legacy history applies the shared practice filters before pagination',async()=>{
  const {realLoadHistory,isRetiredTestLoad}=await import('../../app/operator/loadIdentity.js');
  const filters=[],query={
    not(key,op,value){assert.equal(key,'load_number');assert.equal(op,'ilike');filters.push(value);return this;},
    or(condition){assert.equal(condition,'broker_rules->>testOnly.is.null,broker_rules->>testOnly.neq.true');return this;},
  };
  assert.equal(realLoadHistory(query),query);
  assert.deepEqual(filters,['TEST-%','QA-%','RR-POD-TEST-%','RR-POD-LIVE-QA-%']);
  for(const value of filters)assert.equal(isRetiredTestLoad({load_number:value.replace('%','001').toLowerCase(),status:'cancelled'}),true);
  assert.equal(isRetiredTestLoad({load_number:'70299718',status:'cancelled'}),false);
});
