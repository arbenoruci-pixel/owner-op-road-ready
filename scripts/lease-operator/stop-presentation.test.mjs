import test from 'node:test';
import assert from 'node:assert/strict';
import {stopPresentation} from '../../app/operator/stopPresentation.js';

const pickup = {number:1,kind:'pickup',place:'North Warehouse',address:'North Warehouse, 12-02 36th Ave, Queens, NY 11106',key:'p1',reference:'PU-542'};
const receiver = {number:1,kind:'delivery',place:'West Warehouse',address:'32 Main St, Austin, TX 78701',key:'d1'};
const route = [pickup,receiver];
const show = (stop = pickup,load = {},stops = route) => stopPresentation(load,stop,stops);

test('Maps, display and copy share just the supplied street and locality', () => {
  const expected = '12-02 36th Ave, Queens, NY 11106';
  for (const address of [
    pickup.address,
    'North Warehouse\n12-02 36th Ave\nQueens, NY 11106. Gate code 401.',
    'North Warehouse - 12-02 36th Ave, Queens, NY 11106',
    'Warehouse 14, 12-02 36th Ave, Queens, NY 11106',
  ]) {
    const card = show({...pickup,address});
    assert.equal(card.address,expected);
    assert.equal(new URL(card.mapsHref).searchParams.get('destination'),expected);
  }
  assert.equal(show({...pickup,address:'7 Eleven, Dallas, TX 75201',place:'7 Eleven'}).mapsHref,'');
  assert.equal(show({...pickup,address:'North Warehouse, Queens, NY 11106'}).mapsHref,'');
  assert.equal(show({...pickup,address:'123 Area Logistics, Queens, NY 11106'}).mapsHref,'');
  assert.equal(show({...pickup,address:'12 Main Rd, Queens, NY 11106 or 25 Second St, Brooklyn, NY 11201'}).mapsHref,'');
  assert.equal(show({...pickup,address:'Miami, FL'}).mapsHref,'');
  const multi = [pickup,{...receiver,address:null},{...receiver,number:2,key:'d2'}];
  assert.equal(show(multi[1],{delivery_address:'5 Other St, Albany, NY 12202'},multi).mapsHref,'');
});

test('route steps retain per-stop structured addresses, PO and distinct pickup references', () => {
  const load = {steps:[
    {title:'Pickup 1',street:'150 Shipping Way',city:'Albany',state:'NY',zip:'12202',poNumbers:['00321','00322']},
    {title:'Pickup 2',street:'44 Example Ave',city:'Ponce',state:'PR',zip:'00731',poNumber:'00222'},
  ]};
  const stop = {...pickup,reference:'PU-542 / PO #00321, 00077',note:'Use P.O. 0991 at check-in.'};
  const second = {...stop,key:'p2',number:2,reference:'X-102',note:''};
  const card = show(stop,load,[stop,second,receiver]);
  assert.equal(card.address,'150 Shipping Way, Albany, NY 12202');
  assert.deepEqual(card.references.map(row=>row.value),['PU-542','00321','00077','00322','0991']);
  assert.equal(show(second,load,[stop,second,receiver]).address,'44 Example Ave, Ponce, PR 00731');
  assert.deepEqual(show(second,load,[stop,second,receiver]).references.map(row=>row.value),['X-102','00222']);
});

test('facility dial chips require a direction and a matching phone for the stop', () => {
  const call = note => show({...pickup,note}).facilityCalls.map(phone => phone.href);
  assert.deepEqual(call('Call shipper at (312) 555-0114 ext. 8 before arrival.'),['tel:+13125550114;ext=8']);
  assert.deepEqual(call('Call 312-555-0124 when you reach the gate.'),['tel:+13125550124']);
  assert.deepEqual(call('Shipper phone: 312-555-0120\nCall the shipping office 30 minutes before arrival.'),['tel:+13125550120']);
  for (const note of ['Shipper phone: 312-555-0114','Call broker at 312-555-0114.','Do not call the shipper at 312-555-0114.',
    'Call receiver at 312-555-0114.','Call shipper, or ask dispatch at 312-555-0114.','Call shipper and give PO #3125550114.']) assert.deepEqual(call(note),[]);
  const instructions = {steps:[{title:'Delivery 2 instructions',detail:'Call receiving at 509-555-0114 on arrival.'}]};
  const two = [{...receiver,number:1},{...receiver,number:2}];
  assert.deepEqual(show(two[0],instructions,two).facilityCalls,[]);
  assert.equal(show(two[1],instructions,two).facilityCalls[0].href,'tel:+15095550114');
  const everyone={steps:[{title:'Important',detail:'Call shipper at 312-555-0114.'}]};
  assert.deepEqual(show(pickup,everyone,[pickup,{...pickup,number:2}]).facilityCalls,[]);
});
