import assert from 'node:assert/strict';
import test from 'node:test';
import {categoryFor,brokerScope,senderMatches,subjectMatches,normalizeTemplate,memoryKey,buildCandidates,applyMemory,applyAiSuggestions,requirementSteps,mergeRequirementSteps,approvedMemory,autoAiBatch} from './core.js';

test('Lange-style instructions use the current email evidence and preserve amounts',()=>{
  const body='1. REQUIRED: BOLS and a picture of the reefer temp setting MUST be sent once loaded. $250 fine for not sending immediately.\n2. REEFER MUST BE SET ON CONTINUOUS.\n3. TRACKING is required on all loads.\n4. Trailer is precooled before arriving to pickup ($50 fee).\n5. Driver must scale immediately after loading.\n6. PODS must be sent within 24hrs of delivery.\n\nPu#500302';
  const {rows,incomplete}=buildCandidates([{body,messageId:'example',sender:'broker@example.invalid'}]);
  assert.equal(incomplete,false);
  for(const cat of ['loaded_documents','temperature','tracking','pre_cool','scale','pod','pickup_ref'])assert.ok(rows.some(r=>r.category===cat),cat);
  assert.ok(rows.some(r=>r.quote.includes('$250')));
  assert.ok(rows.some(r=>r.quote.includes('500302')));
});
test('a different load or unrelated sender is not an automatic match',()=>{
  assert.equal(subjectMatches('RE: Load #123456 (FL-NJ)','123456'),true);
  assert.equal(subjectMatches('Load #9123456','123456'),false);
  assert.equal(subjectMatches('Load #123456-2','123456'),false);
  assert.equal(senderMatches('tracking@broker.example','dispatch@broker.example'),true);
  assert.equal(senderMatches('dispatch@broker.example.evil.com','dispatch@broker.example'),false);
  assert.equal(senderMatches('stranger@gmail.com','broker@gmail.com'),false);
  assert.equal(brokerScope('broken'),'');
});
test('learned categories never replay an old number or amount',async()=>{
  const old='Special manifest X due within 12 hours, fee $100.';
  const current='Special manifest X due within 24 hours, fee $250.';
  assert.equal(normalizeTemplate(old),normalizeTemplate(current));
  const key=await memoryKey('broker.example',old);
  assert.equal(key,await memoryKey('broker.example',current));
  assert.notEqual(key,await memoryKey('another.example',current));
  const row={id:1,key,quote:current,category:'',origin:'unclassified',source:{messageId:'new'}};
  const learned=applyMemory([row],{[key]:'other'});
  assert.equal(learned[0].origin,'learned');
  const step=requirementSteps(learned)[0];
  assert.equal(step.detail,current);
  assert.equal(step.brokerRequirement.source.messageId,'new');
  assert.ok(!step.detail.includes('$100'));
  assert.deepEqual(approvedMemory(learned),{});
});
test('unknown and unsupported AI categories cannot silently pass review',()=>{
  const {rows}=buildCandidates([{body:'Unusual instruction for this shipment.'}]);
  assert.equal(rows[0].category,'');
  assert.throws(()=>requirementSteps(rows),/Review every clause/);
  assert.equal(applyAiSuggestions(rows,{0:'invented'})[0].category,'');
  const approved=applyAiSuggestions(rows,{0:'other'});
  assert.equal(approved[0].origin,'ai');
  assert.equal(requirementSteps(approved)[0].detail,rows[0].quote);
  assert.equal(requirementSteps([{...rows[0],category:'ignore'}]).length,0);
});
test('duplicates do not change route and overflow does not silently discard instructions',()=>{
  const original=[{title:'Pickup 1',kind:'pickup',detail:'Original stop'}];
  const step={title:'Broker requirement · Tracking',detail:'Tracking required'};
  const merged=mergeRequirementSteps(original,[step,step]);
  assert.equal(merged.length,2);assert.deepEqual(merged[0],original[0]);
  assert.throws(()=>mergeRequirementSteps(Array.from({length:50},(_,i)=>({detail:'old '+i})),[step]),/Too many/);
  const large=buildCandidates([{body:'A'.repeat(2000)}]);
  assert.equal(large.incomplete,true);
});


test('operational misses are now recognized locally without AI',()=>{
  for(const [quote,expected] of [
    ['Please remember to send pictures of 2 boxes of tomatoes, taking the lids off of them, before departing','count_check'],
    ['Please message here once you’re loaded','updates'],
    ['Please let us know once you’re checked in','updates'],
    ['This place is closed','delay'],
    ["They're open at 8 AM",'delay'],
    ['Check-Out Time?','delivery'],
    ['Clean bills?','pod'],
    ['Pu#500302','pickup_ref']
  ])assert.equal(categoryFor(quote),expected,quote);
});
test('automatic AI selects only actionable unknown clauses, with a hard bound',()=>{
  const rows=[
    {id:0,key:'a',quote:'Thank you for your business',category:''},
    {id:1,key:'b',quote:'Please attach the unusual manifest before departure',category:''},
    {id:2,key:'c',quote:'Please submit proof',category:'pod'},
    {id:3,quote:'Please send document',category:''}
  ];
  assert.deepEqual(autoAiBatch(rows).map(r=>r.id),[1]);
  assert.equal(autoAiBatch(Array.from({length:20},(_,i)=>({id:i,key:'key'+i,quote:'Please provide unfamiliar proof',category:''}))).length,12);
});
