import test from 'node:test';
import assert from 'node:assert/strict';
import places from '../v110421/censusPlaces.js';
import {cityIndex,loadMileageIndex,needsMileageIndex,previousDeliveries,ratePerMile,tripMileage} from '../../app/operator/tripMileage.js';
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

const freightRoute=addresses=>addresses.map((address,i)=>({kind:i?'delivery':'pickup',address}));
const northeast=freightRoute(['Elizabeth, NJ 07202','Cheshire, CT 06410','Rocky Hill, CT 06067','Westfield, MA 01085']);

test('national ZIP lookup covers missing Census names, ZIP+4 and stops without city text',async()=>{
  const data=await loadMileageIndex();
  assert.equal(data,await loadMileageIndex());
  assert.equal([...data.keys()].filter(k=>/^\d{5}$/.test(k)).length,33791);
  const result=tripMileage(load,northeast,null,data);
  assert.deepEqual(result,{loaded:170,empty:null,total:null,cityEstimate:true});
  assert.equal(ratePerMile(290000,result.loaded),'$17.06');
  const unknown=freightRoute(['07202','100 Main St Unlisted CT 06410-1234, USA','Unknown, CT, 06067','01085']);
  assert.deepEqual(tripMileage(load,unknown,null,data),result);
  assert.notEqual(tripMileage(load,[unknown[0],unknown[3]],null,data).loaded,result.loaded);
  assert.equal(tripMileage(load,[{...unknown[0],address:null,place:'NJ 07202'},...unknown.slice(1)],null,data).loaded,170);
});

test('use exact cities for non-area ZIP codes, never skip unlocatable intermediate stops',async()=>{
  const data=await loadMileageIndex();
  assert.ok(tripMileage(load,freightRoute(['Peoria, IL 61641','Rockford, IL 61109']),null,data).loaded>100);
  assert.ok(tripMileage(load,freightRoute(['Chicago IL','Milwaukee, WI']),null,data).loaded>70);
  for(const missing of ['Unknown','60601 Warehouse Rd','Dock 06410','Unknown, CT 00000']){
    const route=[northeast[0],{kind:'delivery',address:missing},northeast[2]];
    assert.equal(tripMileage(load,route,null,data).loaded,null);
  }
  const local=freightRoute(['3 Dock Rd, A, CT 06067','8 Dock Rd, B, CT 06067']);
  assert.equal(tripMileage(load,local,null,data).loaded,null);
  assert.equal(tripMileage(load,stops,'Elsewhere, Chicago, IL',data).empty,null);
  const repeat=[northeast[0],{...northeast[1],address:'7 Main St, CT 06410'},...northeast.slice(2)];
  assert.equal(tripMileage(load,[repeat[0],repeat[1],repeat[1],...repeat.slice(2)],null,data).loaded,170);
});

test('valid dispatch miles take priority and only missing legs are estimated',async()=>{
  const data=await loadMileageIndex();
  const origin='Warehouse, NJ 07114';
  const override=fields=>({broker_rules:{tripMileage:{stops:northeast.map(s=>s.address),...fields}}});
  const full=override({loaded:201,empty:0});
  assert.equal(needsMileageIndex(full,northeast,origin),false);
  assert.deepEqual(tripMileage(full,northeast,origin,data),{loaded:201,empty:0,total:201,cityEstimate:false});
  const partial=override({loaded:201});
  assert.equal(needsMileageIndex(partial,northeast,origin),true);
  const result=tripMileage(partial,northeast,origin,data);
  assert.ok(result.empty>0);
  assert.equal(result.total,201+result.empty);
  assert.equal(result.cityEstimate,true);
  const changed=[northeast[0],northeast[3]];
  assert.equal(needsMileageIndex(full,changed,null),true);
  assert.notEqual(tripMileage(full,changed,null,data).loaded,201);
});
