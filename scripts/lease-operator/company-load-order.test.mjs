import test from 'node:test';
import assert from 'node:assert/strict';
import {companyLoadDate,readCompanyDriverLoads,sortCompanyLoads} from '../../app/operator/companyLoadOrder.js';

const completed=(id,actual_delivery_date,extra={})=>({id,load_number:id,status:'delivered',actual_delivery_date,
  pickup_at:null,delivery_timezone:'America/Chicago',...extra});
const ids=rows=>rows.map(row=>row.id);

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
