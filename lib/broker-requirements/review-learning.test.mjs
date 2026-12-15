import assert from 'node:assert/strict';
import test from 'node:test';
import {applyAiSuggestions,applyMemory,approvedMemory,autoAiBatch,brokerScope,buildCandidates,
  conflictingPatterns,distinctAiRows,memoryKey,mergeRequirementSteps,prepareReviewPatterns,
  requirementSteps,reviewLookups} from './core.js';
import {prepareOperationalRows,applyApprovedPatterns} from '../../supabase/functions/_shared/broker-operational.js';

const context={brokerEmail:'team@broker.example',loadNumber:'PO1234',confirmed:true};
const scope=brokerScope(context.brokerEmail);
const source={subject:'RE: Shipment PO1234',sender:'agent@broker.example',messageId:'new-email'};
const makeRows=body=>prepareReviewPatterns(buildCandidates([{...source,body}]).rows,scope);
const select=(row,category)=>({...row,origin:'manual',category});

test('a reviewed numbered clause teaches background and dispatch the same rule without inheriting values',async()=>{
  const [old]=await makeRows('1. Please attach the inspection card within 2 hours.');
  assert.ok(old.legacyKey);
  const memory=approvedMemory([select(old,'loaded_documents')],context);
  assert.deepEqual(memory,{[old.key]:'loaded_documents'});
  const quote='Please attach the inspection card within 4 hours.';
  const watch=applyApprovedPatterns(await prepareOperationalRows(scope,quote),memory);
  assert.equal(watch[0].origin,'learned');
  assert.equal(watch[0].quote,quote);
  const review=applyMemory(await makeRows('• '+quote),memory);
  assert.equal(review[0].origin,'learned');
  assert.deepEqual(autoAiBatch(review),[]);
  const [step]=requirementSteps(review);
  assert.equal(step.appliesTo,'pickup');
  assert.equal(step.detail,'• '+quote);
  assert.equal(step.brokerRequirement.source.messageId,source.messageId);
  const other=await prepareOperationalRows('other.example',quote);
  assert.deepEqual(applyApprovedPatterns(other,memory),other);
});

test('honors existing reviewed list keys and does not collapse signed numbers or reference IDs',async()=>{
  const [row]=await makeRows('2) Please attach the inspection card within 3 hours.');
  assert.equal(row.legacyKey,await memoryKey(scope,row.quote));
  assert.equal(applyMemory([row],{[row.legacyKey]:'delivery'})[0].category,'delivery');
  assert.equal(applyMemory([row],{[row.legacyKey]:'delivery',[row.key]:'loaded_documents'})[0].category,'loaded_documents');
  assert.deepEqual(applyMemory([row],Object.create({[row.key]:'billing'})),[row]);
  for(const quote of ['-10 F continuous','- 5 F continuous','1234. Order requires photos','> Please attach the certificate']){
    const [r]=await prepareReviewPatterns([{quote}],scope);
    assert.equal(r.key,await memoryKey(scope,quote));
    assert.equal(r.legacyKey,'');
  }
});

test('verified current broker and explicit review required, including for model suggestions',async()=>{
  const rows=await makeRows('Please attach the manifest within 3 hours.');
  const [r]=applyAiSuggestions(rows,{0:'other'});
  assert.equal(r.origin,'ai');
  assert.deepEqual(approvedMemory([r]),{});
  assert.deepEqual(approvedMemory([r],{...context,confirmed:false}),{});
  assert.deepEqual(approvedMemory([r],{...context,loadNumber:'1234'}),{});
  assert.deepEqual(approvedMemory([r],{...context,brokerEmail:'team@other.example'}),{});
  for(const changed of [{sender:'fake@broker.example.com'},{messageId:''},{subject:'Shipment PO1234-2'},{}]){
    const current={...r,source:Object.keys(changed).length?{...r.source,...changed}:{}};
    assert.deepEqual(approvedMemory([current],context),{});
  }
  assert.deepEqual(approvedMemory([r],context),{[r.key]:'other'});
  assert.deepEqual(approvedMemory([{...r,origin:'learned'}],context),{});
  assert.deepEqual(approvedMemory([{...r,origin:'local'}],context),{});
});

test('deduplicates normalized AI work while preserving each current instruction and holding conflicting patterns',async()=>{
  const rows=await makeRows('Please attach the manifest within 3 hours.\n\nPlease attach the manifest within 5 hours.');
  assert.equal(rows.length,2);
  assert.equal(rows[0].key,rows[1].key);
  assert.equal(distinctAiRows(rows).length,1);
  assert.equal(autoAiBatch(rows).length,1);
  const approved=applyAiSuggestions(rows,{0:'loaded_documents'});
  assert.deepEqual(approved.map(r=>r.category),['loaded_documents','loaded_documents']);
  assert.deepEqual(requirementSteps(approved).map(s=>s.detail),rows.map(r=>r.quote));
  assert.deepEqual(approvedMemory(approved,context),{[rows[0].key]:'loaded_documents'});
  for(const category of ['ignore','delivery']){
    const conflict=[approved[0],select(approved[1],category)];
    assert.equal(conflictingPatterns(conflict).size,1);
    assert.deepEqual(approvedMemory(conflict,context),{});
    assert.deepEqual(approvedMemory(conflict.reverse(),context),{});
  }
});

test('existing checklist corrections update only the original message and preserve unrelated stop evidence',async()=>{
  const [row]=await makeRows('Send BOL before departing.');
  const [step]=requirementSteps([select(row,'loaded_documents')]);
  const route={kind:'pickup',detail:'Check in at the office'};
  const corrected=requirementSteps([select(row,'dispatch')]);
  const merged=mergeRequirementSteps([route,step],corrected);
  assert.equal(merged.length,2);
  assert.deepEqual(merged[0],route);
  assert.equal(merged[1].brokerRequirement.actor,'dispatch');
  assert.equal('appliesTo' in merged[1],false);
  assert.equal(step.appliesTo,'pickup');
  const other=requirementSteps([select({...row,source:{...source,messageId:'other'}},'dispatch')]);
  assert.deepEqual(mergeRequirementSteps([route,step],other),[route,step]);
});

test('lookup chunks stay bounded and include each current or legacy key once',()=>{
  const rows=Array.from({length:120},(_,i)=>({key:'k'+i,legacyKey:'l'+i}));
  const chunks=reviewLookups([...rows,...rows]);
  assert.deepEqual(chunks.map(c=>c.length),[120,120]);
  assert.equal(new Set(chunks.flat()).size,240);
});
