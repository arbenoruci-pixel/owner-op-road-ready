import test from 'node:test';
import assert from 'node:assert/strict';
import places from '../v110421/censusPlaces.js';
import {cityIndex,previousDeliveries,ratePerMile,tripMileage} from '../../app/operator/tripMileage.js';
import {companyLoadDraft,dispatchChanges} from '../../app/operator/companyLoadEdit.js';

const index=cityIndex(places);
const stops=['12 Main St, Chicago, IL 60601','14 Main St, Milwaukee, WI 53202','16 Main St, Madison, WI 53703']
  .map((address,i)=>({kind:i?'delivery':'pickup',address,number:i||1}));
const load={steps:[],broker_rules:{},gross_cents:510000};
test('includes intermediate stops and computes both rate bases from integer cents',()=>{
  const route=tripMileage(load,stops,null,index);
  assert.ok(route.loaded>160);
  assert.ok(route.loaded>tripMileage(load,[stops[0],stops[2]],null,index).loaded);
  assert.equal(route.empty,null);
  assert.equal(route.total,null);
  assert.equal(route.cityEstimate,true);
  const reported={...load,broker_rules:{tripMileage:{loaded:1600,empty:100,stops:stops.map(s=>s.address)}}};
  assert.deepEqual(tripMileage(reported,stops,null,null),{loaded:1600,empty:100,total:1700,cityEstimate:false});
  assert.equal(ratePerMile('510000',1700),'$3.00');
  assert.equal(ratePerMile('510000',1600),'$3.19');
  assert.equal(ratePerMile(null,1700),null);
  assert.equal(ratePerMile(0,1700),'$0.00');
  assert.equal(ratePerMile(400000,0),null);
  assert.equal(tripMileage(reported,[stops[0],stops[2]],null,null).loaded,null);
});
test('no partial routes, fictitious same-city miles, or zero for unknown empty origin',()=>{
  assert.equal(tripMileage(load,[stops[0],{...stops[1],address:'Unknown'},stops[2]],null,index).loaded,null);
  assert.equal(tripMileage(load,stops,stops[0].address,index).empty,0);
  assert.equal(tripMileage(load,stops,'Elsewhere in Chicago, Chicago, IL 60601',index).empty,null);
  assert.equal(tripMileage(load,[],null,index).total,null);
});
test('only nearby sequential assignments for the same driver supply a planned empty origin',()=>{
  const make=(id,day,start,end)=>({id,operator_id:'A',load_type:'FREIGHT',status:'assigned',
    pickup_at:day+'T'+start+'Z', delivery_at:day+'T'+end+'Z',delivery_address:id+' address'});
  const a=make('a','2026-10-01','01:00','04:00'), b=make('b','2026-10-01','05:00','08:00'), c=make('c','2026-10-05','09:00','12:00');
  const cross={...a,id:'cross',operator_id:'B'}, tonu={...a,id:'cancel',load_type:'TONU'};
  assert.deepEqual([...previousDeliveries([b,cross,tonu,c,a])],[['b','a address']]);
  assert.equal(previousDeliveries([a,{...a,id:'dup'},b]).size,0);
});
test('office sends whole-mile overrides and preserves unrelated fields',()=>{
  const draft=companyLoadDraft(load,stops);
  assert.deepEqual(dispatchChanges(load,stops,draft),{});
  assert.deepEqual(dispatchChanges(load,stops,{...draft,mileage:{loaded:'146',empty:'0'}}),{broker_rules:{tripMileage:{loaded:146,empty:0}}});
  assert.throws(()=>dispatchChanges(load,stops,{...draft,mileage:{loaded:'0',empty:'0'}}),/whole miles/);
});
