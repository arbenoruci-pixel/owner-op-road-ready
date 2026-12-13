import test from 'node:test';
import assert from 'node:assert/strict';
import {brokerSolution,recoverySolution,advisorPrompt,validateAdvice} from '../../lib/narta-ai/advisor-policy.js';
test('company adviser gives risk, recommended action, alternative and proof without permission to send',()=>{
  const p=advisorPrompt();for(const term of ['Narta Express LLC','assigned driver','require owner approval','never guess','current RateCon','cash flow'])assert.ok(p.toLowerCase().includes(term.toLowerCase()),term);
  for(const key of ['temperature','pickup_ref','count_check','detention','lumper','billing','driver_hours','unknown','constructor']){
    const plan=brokerSolution(key);assert.ok(plan.risk&&plan.recommended&&plan.alternative&&plan.proof);
    assert.ok(validateAdvice(plan));
  }
  assert.match(brokerSolution('lumper').recommended,/Broker-paid: add no duplicate/);
  assert.match(brokerSolution('count_check').recommended,/photos/);
  assert.match(brokerSolution('other',true).recommended,/written clarification/);
  assert.match(recoverySolution({module:'pickup_finish'}).recommended,/do not resend/i);
  assert.match(recoverySolution({module:'ai_usage'}).recommended,/Do not repeat/);
  assert.equal(validateAdvice({...brokerSolution('billing'),send:true}),null);
});
