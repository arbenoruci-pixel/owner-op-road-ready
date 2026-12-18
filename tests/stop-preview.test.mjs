import test from 'node:test';
import assert from 'node:assert/strict';
import {stopGuideItems} from '../app/operator/stopGuide.js';
import {stopEssentials,stopPreviewItems} from '../app/operator/stopEssentials.js';

const stop={kind:'delivery',number:3,key:'drop3'};
const photo='Send photo BEFORE pickup (−1°F or colder at check-in) and daily in transit.';

test('the main stop preview omits only the routine seal sentence and retains the full reader',()=>{
  const note='Do not break seal. '+photo;
  const items=stopGuideItems({}, {...stop,note});
  const preview=stopPreviewItems(items);
  assert.deepEqual(stopEssentials(preview,stop).map(row=>row.text),[photo]);
  assert.deepEqual(items.map(row=>row.body),['Do not break seal.',photo]);
});

test('a routine reminder alone cannot create a banner or supply a pre-arrival fallback',()=>{
  for(const body of ['Do not break seal.','DO NOT BREAK THE SEAL!',"Don't break seal",'Don’t break the seal','• Never break seal.']){
    const preview=stopPreviewItems([{body}]);
    assert.deepEqual(preview,[]);
    assert.deepEqual(stopEssentials(preview,stop),[]);
  }
});

test('seal conditions, evidence and consequences remain eligible before and after handling',()=>{
  for(const body of ['Do not break seal until authorized.','Do not break seal #582.','Take a photo of the seal.',
    'Do not break seal or a $500 charge applies.','Do not break seal, call receiving.']){
    const preview=stopPreviewItems([{body}]);
    for(const handledAt of [null,'2026-12-17T23:04:00Z']){
      assert.equal(stopEssentials(preview,{...stop,terminalProgress:{handledAt}})[0].text,body);
    }
  }
});

test('the routine sentence never displaces a second actionable instruction',()=>{
  const items=stopGuideItems({}, {...stop,note:'Do not break seal. Gate 2. Photograph the signed POD.'});
  assert.deepEqual(stopEssentials(stopPreviewItems(items),stop).map(row=>row.text),
    ['Gate 2.','Photograph the signed POD.']);
});
