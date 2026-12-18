import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import places from '../v110421/censusPlaces.js';
import zipRows from '../../app/operator/usZipPoints.js';
import {decodeFreightNetwork} from '../../app/operator/freightNetwork.js';
import {cityIndex, estimateLeg, estimateLegDetails, loadMileageIndex, ratePerMile, tripMileage, tripMileageDetails} from '../../app/operator/tripMileage.js';

const bytes=readFileSync(new URL('../../public/miles/faf5-v1.bin',import.meta.url));
const index=cityIndex(places,zipRows,decodeFreightNetwork(bytes));
const origin='Old Bridge, NJ 08857';
const addresses=['150 Bayway Ave, Elizabeth, NJ 07202','Cheshire, CT 06410','Rocky Hill, CT 06067','Westfield, MA 01085'];
const stops=addresses.map((address,i)=>({address,kind:i?'delivery':'pickup'}));
const dispatch=fields=>({broker_rules:{tripMileage:{stops:addresses,...fields}}});

test('driver, ZIP calculator and office use the same ordered, tenths-of-a-mile highway distances',()=>{
  const summary={loaded:180.5,empty:22.4,total:202.9,cityEstimate:true};
  const road=tripMileageDetails({},stops,origin,index);
  assert.deepEqual(road,{...summary,source:'road',legs:[107.2,25.2,48.1]});
  assert.deepEqual(tripMileage({},stops,origin,index),summary);
  assert.equal(estimateLeg('08857','07202',index),22.4);
  assert.equal(estimateLeg('07202-9999, USA','06410',index),107.2);
  assert.equal(ratePerMile(260000,road.total),'$12.81');
  assert.notEqual(tripMileage({},[stops[0],stops[3]],origin,index).loaded,road.loaded);
});

test('directed road miles account for barriers and are not symmetric by construction',()=>{
  // Milwaukee to Muskegon around the southern end of Lake Michigan. No ferry.
  assert.equal(estimateLeg('53202','49440',index),279.8);
  assert.equal(estimateLeg('49440','53202',index),279.9);
  assert.equal(estimateLegDetails('Chicago, IL','Milwaukee, WI',index).source,'road');
  assert.equal(estimateLegDetails('Peoria, IL 61641','Rockford, IL 61109',index).source,'road');
  assert.equal(estimateLegDetails('08857','07202',cityIndex([],zipRows)).source,'coarse');
});

test('no implicit zero, no partial mileage or rate for a missing delivery',()=>{
  const broken=stops.map((s,i)=>i===2 ? {...s,address:'Dock 06067'} : s);
  const result=tripMileageDetails({},broken,null,index);
  assert.deepEqual(result.legs,[107.2,null,null]);
  assert.equal(result.loaded,null);
  assert.equal(result.empty,null);
  assert.equal(result.total,null);
  assert.equal(ratePerMile(260000,result.total),null);
  assert.equal(estimateLeg('07202','07202',index),null);
  assert.equal(estimateLeg('1 Bayway Ave, Elizabeth, NJ 07202',addresses[0],index),null);
  assert.equal(estimateLeg('Unknown, XX 00000',addresses[0],index),null);
  assert.equal(estimateLeg(addresses[0],addresses[0],index),0);
  assert.equal(tripMileage({},stops,null,index).total,null);
});

test('matched dispatch figures override estimates per field and route changes invalidate them',()=>{
  const full=dispatch({empty:0,loaded:205});
  const a=tripMileageDetails(full,stops,origin,index);
  assert.equal(a.total,205);
  assert.equal(a.source,'dispatch');
  assert.equal(a.cityEstimate,false);
  assert.equal(tripMileageDetails(dispatch({loaded:205}),stops,origin,index).total,227.4);
  assert.equal(tripMileageDetails(dispatch({empty:22}),stops,origin,index).total,202.5);
  assert.equal(tripMileageDetails(dispatch({empty:22}),stops,origin,index).source,'mixed');
  assert.equal(tripMileageDetails(full,stops.slice(0,2),origin,index).total,129.6);
});

test('only fetch the common file, fall back on corruption and share a subsequent successful read',async t=>{
  assert.throws(()=>decodeFreightNetwork(bytes.subarray(0,28)),/Invalid/);
  const wrong=Uint8Array.from(bytes);
  wrong[0]^=1;
  assert.throws(()=>decodeFreightNetwork(wrong),/Invalid/);
  const wasWindow=globalThis.window;
  globalThis.window={};
  t.after(()=>{if(wasWindow===undefined)delete globalThis.window;else globalThis.window=wasWindow;});
  const request=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'/miles/faf5-v1.bin');
    assert.equal(options.credentials,'omit');
    return new Response(request.mock.callCount()===0 ? wrong : bytes);
  });
  const fallback=await loadMileageIndex();
  assert.equal(tripMileageDetails({},stops,origin,fallback).source,'coarse');
  const [a,b]=await Promise.all([loadMileageIndex(),loadMileageIndex()]);
  assert.equal(a,b);
  assert.equal(request.mock.callCount(),2);
  assert.equal(tripMileageDetails({},stops,origin,a).source,'road');
});
