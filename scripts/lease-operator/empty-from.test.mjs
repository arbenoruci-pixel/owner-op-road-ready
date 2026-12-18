import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mergeOrigins,originForLoad,saveOrigin,validOriginZip} from '../../app/operator/emptyFrom.js';
import {companyToday} from '../../app/operator/companyToday.js';
import {cityIndex,ratePerMile,tripMileageDetails} from '../../app/operator/tripMileage.js';
import {decodeFreightNetwork} from '../../app/operator/freightNetwork.js';
import places from '../v110421/censusPlaces.js';
import zipRows from '../../app/operator/usZipPoints.js';

const load={id:'active',operator_id:'driver',pickup_address:'Allentown, PA 18106',delivery_address:'Oak Creek, WI 53154',
  load_type:'FREIGHT',status:'assigned',load_number:'2103',pickup_at:'2026-12-19T02:00:00Z',gross_cents:200000};
const row={load_id:load.id,pickup_address:load.pickup_address,empty_from_zip:'08857',changed_at:'2026-12-18T16:00:00Z'};

test('empty ZIP is a string scoped to a specific pickup, and a reset survives stale reads',()=>{
  assert.ok(validOriginZip('08857'));
  for(const bad of ['8857','00000','08857-1234','0885x',8857,null,12345])assert.equal(validOriginZip(bad),false);
  const first=mergeOrigins([row]);
  assert.equal(originForLoad(first,load),'08857');
  assert.equal(originForLoad(first,{...load,id:'another'}),null);
  assert.equal(originForLoad(first,{...load,pickup_address:'Other'}),null);
  const reset={...row,empty_from_zip:null,changed_at:'2026-12-18T16:02:00Z'};
  assert.equal(originForLoad(mergeOrigins([reset],first),load),null);
  assert.equal(originForLoad(mergeOrigins([row],mergeOrigins([reset])),load),null);
});

test('only the origin RPC saves and resets the ZIP, and a stale editor cannot overwrite other changes',async()=>{
  const calls=[];
  const client={rpc:async(name,args)=>{
    calls.push([name,args]);
    return {data:{...row,empty_from_zip:args.p_zip}};
  }};
  await assert.rejects(saveOrigin(client,load,'8888',null),/five-digit/);
  assert.deepEqual(await saveOrigin(client,load,'08857',null),row);
  assert.equal((await saveOrigin(client,load,null,'08857')).empty_from_zip,null);
  assert.deepEqual(calls,[['08857',null],[null,'08857']].map(([p_zip,p_expected_zip])=>['rr_set_empty_from_zip',{
    p_load_id:load.id,p_operator_id:load.operator_id,p_pickup_address:load.pickup_address,p_zip,p_expected_zip}]));
  for(const [response,match] of [[{error:{code:'40001'}},/another device/],[{error:{code:'42501'}},/assignment/],
    [{data:{...row,load_id:'other'}},/confirm/],[{data:{...row,empty_from_zip:'00001'}},/confirm/]]) {
    await assert.rejects(saveOrigin({rpc:async()=>response},load,'08857',null),match);
  }
});

test('driver and company use the same shared origin without changing the loaded leg',()=>{
  const index=cityIndex(places,zipRows,decodeFreightNetwork(readFileSync(new URL('../../public/miles/faf5-v1.bin',import.meta.url))));
  const stops=[{kind:'pickup',address:load.pickup_address,number:1,key:'s1'},
    {kind:'delivery',address:load.delivery_address,number:1,key:'s2'}];
  const before=tripMileageDetails(load,stops,'Westfield, MA 01085',index);
  const driver=tripMileageDetails(load,stops,originForLoad(mergeOrigins([row]),load),index);
  assert.equal(before.empty,273.9);
  assert.equal(driver.empty,89.4);
  assert.equal(driver.loaded,before.loaded);
  assert.equal(driver.loaded,809.4);
  assert.equal(driver.total,898.8);
  assert.equal(ratePerMile(load.gross_cents,driver.total),'$2.23');
  const office=companyToday({operators:[{id:load.operator_id}],loads:[load],origins:[row],
    routes:{[load.id]:stops},places:index},Date.parse('2026-12-18T22:00:00Z')).drivers[0].mileage;
  assert.equal(office.total,driver.total);
  assert.equal(office.rate,'$2.23');
});
