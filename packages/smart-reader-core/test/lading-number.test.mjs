import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeInput,resolveEvidence} from '../src/input.js';
import {ladingNumber} from '../src/ladingNumber.js';

const cell=(text,x,y,width=.08,confidence=.96)=>({text,box:{x,y,width,height:.012},confidence});
const id='0012398745';
function pass(name,split=false){
  return {id:name,sourceImageId:'scan:'+name,lines:[
    ...(split?[cell('Straight Bill',.12,.047,.15),cell('of Lading',.29,.045,.12)]:
      [cell('Straight Bill of Lading',.12,.046,.29)]),
    cell(split?'Lading No.':'Lading No',.68,.046,.06),cell(id,.81,.047,.11),
    cell('Ship Date',.68,.066,.06),cell('11/02/2026',.81,.067),cell('Purchase Order No',.33,.35,.15),cell('9999012345',.5,.35),
  ]};
}
const page=(...observations)=>normalizeInput({documentId:'demo',pages:[{observations}]}).pages[0];

test('a split lading header keeps the literal including leading zeros and exact source slices',()=>{
  const p=page(pass('a'),pass('b',true)),before=structuredClone(p);
  const result=ladingNumber(p);
  assert.equal(result.value,id);
  assert.equal(result.candidates.length,1);
  assert.equal(result.candidates[0].rawValue,id);
  assert.deepEqual(result.evidence.map(e=>e.quote),[id,id]);
  assert.deepEqual(result.evidence.map(e=>e.sourceImageId),['scan:a','scan:b']);
  assert.deepEqual(result.candidates[0].labelEvidence.map(e=>e.quote),
    ['Straight Bill of Lading','Lading No','Ship Date','Straight Bill','of Lading','Lading No.','Ship Date']);
  for(const ref of [...result.evidence,...result.candidates[0].labelEvidence])resolveEvidence({pages:[p]},ref);
  assert.deepEqual(p,before);
});

test('missing anchors, weak, detached or duplicate values and repeated images do not identify a BOL',()=>{
  assert.equal(ladingNumber(page(pass('a'))),null);
  for(const change of [
    o=>{o.sourceImageId='scan:a';},
    o=>{o.lines[0].text='Packing List';},
    o=>{o.lines[1].box.y+=.04;},
    o=>{o.lines[2].text='Order No.';},
    o=>{o.lines[2].confidence=.75;},
    o=>{o.lines[3].box.y+=.022;},
    o=>{o.lines[3].confidence=.83;},
    o=>{o.lines[3].text='0O12398745';},
    o=>{o.lines[4].text='Appointment';},
    o=>{o.lines[4].box.x=.41;},
    o=>{o.lines[4].box.y=.035;},
    o=>{o.lines.push(cell('998877',.91,.047));},
  ]){
    const other=pass('b',true);change(other);
    assert.equal(ladingNumber(page(pass('a'),other)),null,String(change));
  }
});

test('another printed identifier cannot be outvoted and damaged inline labels only veto',()=>{
  const a=pass('a'),b=pass('b',true),c=pass('c');
  c.lines[2].text='0012398746';
  assert.equal(ladingNumber(page(a,b,c)),null);
  c.lines=[cell('Luding No. '+id,.68,.047,.25,.7)];
  assert.equal(ladingNumber(page(a,c)),null);
  assert.equal(ladingNumber(page(a,b,c)).evidence.length,2);
  c.lines[0].text='Luding No. 0012398746';
  assert.equal(ladingNumber(page(a,b,c)),null);
});

test('the local reader recognizes the BOL and offers the original for delivery review without a cloud result',async()=>{
  const {readDocument}=await import('../src/engine.js');
  const {deliveryChoice}=await import('../../../lib/reader-ai/deliveryReview.js');
  const result=readDocument({documentId:'scan',pages:[{observations:[pass('a'),pass('b',true)]}]});
  const [g]=result.documents;
  assert.equal(g.kind,'bol');assert.equal(g.fields.bolNumber.value,id);
  assert.equal(g.reference,id);assert.equal(deliveryChoice(result,g),true);
  assert.equal(g.canAutoFile,false);
});
