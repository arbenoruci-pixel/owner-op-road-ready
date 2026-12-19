import assert from 'node:assert/strict';
import test from 'node:test';
import {samplePair} from './train-page-change.mjs';
import {changedField,detailWidth,detailHeight} from './pageChange.js';

test('a registered digit, amended field and new ink can unlock a look-alike sheet',()=>{
  for(const [seed,type] of [[6163,1],[6109,2],[6103,3],[6105,4]]){
    const {a,b}=samplePair(seed,type);
    const edit=changedField(a,b);
    assert.ok(edit,'expected a changed field on example '+seed);
    assert.ok(edit.x>0 && edit.y>0);
    assert.equal(changedField(a,a),null);
    assert.equal(changedField(b,b),null);
  }
});

test('an unchanged form does not unlock on small shifts, noise or different lighting',()=>{
  for(const seed of [6382,6346,6130,6120,6248,6312,6474,7354,9142,70232]){
    const {a,b}=samplePair(seed,0);
    assert.equal(changedField(a,b),null,'unexpected change on example '+seed);
    assert.equal(changedField(b,a),null);
  }
});

test('missing paper, inadequate text and incompatible references cannot authorize a new page',()=>{
  const empty=new Uint8Array(detailWidth*detailHeight);
  assert.equal(changedField(null,empty),null);
  assert.equal(changedField(empty,empty.subarray(4)),null);
  const dot=empty.slice();
  dot.fill(160,detailWidth*100+128,detailWidth*100+146);
  assert.equal(changedField(empty,dot),null);
});
