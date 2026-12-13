import test from 'node:test';
import assert from 'node:assert/strict';
import {healthGuidance,recoveryLabel} from '../../lib/narta-ai/health-playbooks.js';
test('known recurring errors reuse bounded guidance without implying new sends or payment',()=>{
 const g=healthGuidance({module:'invoice_delivery',reason:'bounce_recorded',previousRecoveries:2,sourceNotRechecked:true});
 assert.equal(g.seenBefore,true);assert.equal(g.sourceNotRechecked,true);assert.match(g.action,/funding remains separate/);
 assert.equal(recoveryLabel('existing_packet_accepted'),'Original packet accepted');
 assert.match(healthGuidance({module:'ai_usage',reason:'usage_unverified'}).action,/Do not repeat/);
});
test('untrusted arbitrary module names cannot generate actions',()=>{
 assert.equal(healthGuidance({module:'constructor',reason:'toString'}).module,'Other workflow');
 assert.equal(recoveryLabel('__proto__'),'Observed source recovery');
});

test('accepted pickup mail and missing finish use deterministic, no-resend guidance',()=>{
 const g=healthGuidance({module:'pickup_finish',reason:'finish_pending_after_mail',previousRecoveries:1});
 assert.equal(g.module,'Pickup completion');
 assert.equal(g.seenBefore,true);
 assert.match(g.action,/Do not resend the email/);
 assert.equal(recoveryLabel('existing_pickup_completion'),'Exact pickup completion recorded');
});
