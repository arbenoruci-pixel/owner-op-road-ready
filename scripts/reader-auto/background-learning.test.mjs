import test from 'node:test';
import assert from 'node:assert/strict';
import {learningState,setLearning,learnNext} from '../../lib/reader-ai/backgroundLearning.js';
import {freightLayoutHints} from '../../packages/smart-reader-core/src/freightLayout.js';
import {readDocument} from '../../packages/smart-reader-core/src/index.js';

function scan(number,kind='bol'){
  const labels=kind==='bol'?['BILL OF LADING','TRAILER #',number,'Ship From: Example Mill','Ship To: Example Market']:
    ['PROOF OF DELIVERY','PO #',number,'BOL No: B-204','Received by: Example Receiver'];
  const lines=labels.map((text,i)=>({text,confidence:.95,box:{x:.4,y:[.05,.2,.22][i]??.35+i*.03,width:.1,height:.015}}));
  return readDocument({documentId:'page',pages:[{observations:[{source:'existing-phone-ocr',sourceImageId:'image',lines}]}]});
}
function fixture(kind){
  const raw=new Map(),storage={getItem:k=>raw.get(k),setItem:(k,v)=>raw.set(k,v),removeItem:k=>raw.delete(k)};
  const owner='acct',control=new AbortController(),calls=[];
  let time=1;
  const samples=['a','a','b','c'].map((n,i)=>({id:'private-doc-'+i,loadId:'private-load-'+(i<3?1:2),
    sha256:n.repeat(64),byteSize:3,kind}));
  const state=()=>learningState(owner,storage);
  const run=(props={})=>learnNext({owner,signal:control.signal,storage,active:()=>true,now:()=>time,
    list:async()=>samples,read:async input=>{calls.push(input);return new Blob(['abc']);},
    recognize:async()=>scan('999000'+calls.length,kind).pages,...props});
  return {calls,raw,storage,owner,state,run,control,tick(){time+=301000;},enable(on){setLearning(owner,on,storage);}};
}
for(const kind of ['bol','pod'])test(kind+' learns from distinct confirmed sources on separate loads and looks up only the new number',async()=>{
  const f=fixture(kind);
  await f.run();assert.equal(f.calls.length,0);
  f.enable(true);await f.run();await f.run();
  assert.equal(f.calls.length,1);assert.equal(f.state().templates.length,0);
  f.tick();await f.run();
  assert.equal(f.calls[1].document.id,'private-doc-3');
  assert.ok(f.calls.every(c=>c.learning===true&&c.accountId===f.owner));
  const stored=JSON.stringify([...f.raw.values()]);
  assert.doesNotMatch(stored,/private-load|private-doc|999000|Example|image|a{64}/);
  assert.equal(f.state().templates.length,1);
  assert.equal(freightLayoutHints(scan('00008220',kind),f.state().templates)[0].value,'00008220');
  assert.equal(learningState('other',f.storage).enabled,false);
  f.enable(false);assert.equal(f.raw.size,0);
});
test('repeated photos from one load do not teach a field',async()=>{
  const f=fixture('bol');f.enable(true);
  const list=async()=>[1,2].map(i=>({id:'doc'+i,loadId:'same',sha256:String(i).repeat(64),kind:'bol',byteSize:3}));
  await f.run({list});f.tick();await f.run({list});
  assert.equal(f.state().templates.length,0);
  assert.equal(f.state().samples.length,2);
});
test('changing accounts, cancellation, concurrent polling and turning off during a read are safe',async()=>{
  const f=fixture('pod');f.enable(true);await f.run({active:()=>false});assert.equal(f.calls.length,0);
  await f.run({recognize:async()=>{await f.run();f.enable(false);return scan('888888','pod').pages;}});
  assert.equal(f.raw.size,0);assert.equal(f.calls.length,1);
  f.enable(true);await f.run({read:async()=>{f.control.abort();return new Blob(['abc']);}});
  assert.equal(f.state().samples.length,0);
});
test('a stale pickup is skipped, the next job can read a different original, and retired examples leave memory',async()=>{
  const f=fixture('bol');f.enable(true);
  await f.run({read:async()=>{throw new Error('Unavailable');}});
  assert.equal(f.state().templates.length,0);
  f.tick();await f.run();assert.equal(f.calls[0].document.id,'private-doc-3');
  f.tick();await f.run();assert.equal(f.state().templates.length,1);
  for(let i=0;i<49;i++)f.tick();
  await f.run({list:async()=>[f.calls[0].document]});
  assert.equal(f.state().templates.length,0);
});
