import test from 'node:test';
import assert from 'node:assert/strict';
import {smartReview,aiIssueInput,validateAiIssues,validateAiPlan} from '../../app/operator/complianceSmartCore.js';
const operator={workspace_kind:'carrier'},data={office:true,entries:[],wallet:[],conditions:[]},today='2026-12-12';
test('source-first smart review uses existing originals and does not mistake missing BOL tags for missing documents',()=>{
 const source={legacy_wallet:[{key:'driver_license',attachment:true,expiry:'2028-01-01'},{key:'ucr_registration',attachment:true,expiry:'2026-12-31'},{key:'trailer_annual_inspection',attachment:false,inspection_date:'2026-01-16',expiry:'2027-07-16'}],logbook:{last_day:'2026-12-06',needs_review_dates:[{day:'2026-12-05'}]},loads:[{load_number:'abc',status:'delivered',bol:false,pod:true}],maintenance_count:1};
 const before=JSON.stringify(source),a=smartReview(operator,data,source,today);
 for(const k of ['SYNC_LOGBOOK','CERTIFICATION','UCR_RENEWAL','INSPECTION_PROOF','INSPECTION_DATE','REUSE_WALLET','CHECK_BOL_POD'])assert.ok(a.some(x=>x.code===k),k);
 assert.ok(a.find(x=>x.code==='REUSE_WALLET').refs.includes('CDL'));assert.equal(JSON.stringify(source),before);
 const safe=aiIssueInput(a);assert.ok(!JSON.stringify(safe).includes('abc'));assert.ok(!JSON.stringify(safe).includes('2026-12-05'));assert.deepEqual(validateAiIssues(safe),safe);
 assert.throws(()=>validateAiIssues([{...safe[0],note:'secret'}]));
 const ranked=validateAiPlan({priorities:safe.map(x=>({code:x.code,rationale:'routine_review'})).reverse()},safe);assert.equal(ranked.length,safe.length);
 assert.throws(()=>validateAiPlan({priorities:[{code:'invented',rationale:'safety'}]},safe));
});
