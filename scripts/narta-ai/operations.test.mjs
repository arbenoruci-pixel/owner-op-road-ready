import test from 'node:test';
import assert from 'node:assert/strict';
import {OPERATIONS_PLAYBOOKS,operationsPlaybook,operationsMoney,operationsCaseKey,validOperationsStatus,billingStage,usableCents} from '../../lib/narta-ai/operations-playbooks.js';
test('each versioned advisory rule supplies a risk, action, alternative and positive proof',()=>{
 assert.equal(Object.keys(OPERATIONS_PLAYBOOKS).length,14);
 assert.match(operationsPlaybook('active_billed').proof,/same invoice/);
 for(const code of Object.keys(OPERATIONS_PLAYBOOKS)){const p=operationsPlaybook(code);assert.ok(p.risk&&p.action&&p.alternative&&p.proof);}
 assert.match(operationsPlaybook('clearance_pending').alternative,/Never bypass/);
 assert.match(operationsPlaybook('factor_receipt_pending').proof,/payment requires separate proof/);
 assert.match(operationsPlaybook('constructor').action,/Review the original/);
});
test('money review deduplicates each load and category, never adds overlapping categories or guesses amounts',()=>{
 const m=operationsMoney([{load_id:'a',rule_code:'invoice_not_submitted',amount_cents:200000},{load_id:'a',rule_code:'invoice_not_submitted',amount_cents:200000},{load_id:'a',rule_code:'lumper_unapproved',amount_cents:15000},{load_id:'b',rule_code:'invoice_not_submitted',amount_cents:null},{load_id:'a',rule_code:'payment_deadline',amount_cents:200000}]);
 assert.deepEqual(m.invoice_not_submitted,{count:2,cents:200000,unknown:1});
 assert.deepEqual(m.lumper_unapproved,{count:1,cents:15000,unknown:0});
 assert.equal(Object.hasOwn(m,'total'),false);assert.equal(usableCents('3000'),null);
});
test('case identity and status distinguish receipt, manual paid, funding and shadow authorization',()=>{
 assert.notEqual(operationsCaseKey({load_id:'l',rule_code:'r',source_key:'one'}),operationsCaseKey({load_id:'l',rule_code:'r',source_key:'two'}));
 assert.notEqual(billingStage('funded_verified'),billingStage('paid_recorded'));
 assert.equal(validOperationsStatus({mode:'automatic',issues:[],rules:[],loads:[],history:[],loadsChecked:1,issuesCount:0}),false);
});

test('driver payout deadline guidance requires settlement payment independently of factor funding',()=>{
 const p=operationsPlaybook('payment_deadline');
 assert.match(p.action,/driver settlement/);
 assert.match(p.proof,/amount matching.*immutable issued balance/);
 assert.match(p.alternative,/Factor funding remains separate/);
 const m=operationsMoney([{load_id:'paid-to-factor',rule_code:'payment_deadline',amount_cents:null}]);
 assert.deepEqual(m.payment_deadline,{count:1,cents:0,unknown:1});
});
