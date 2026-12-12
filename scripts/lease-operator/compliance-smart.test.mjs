import test from 'node:test';
import assert from 'node:assert/strict';
import {smartReview,aiIssueInput,validateAiIssues,validateAiPlan,LEARNING_VERSION,learnedPlan,learnedOrder} from '../../app/operator/complianceSmartCore.js';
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

test('learning cannot downgrade urgency, change source facts or reuse incompatible advice',()=>{
 const actions=[{id:'a',code:'SYNC_LOGBOOK',priority:'urgent',detail:'original'},{id:'b',code:'UCR_RENEWAL',priority:'soon'},{id:'c',code:'CHECK_LOAD_STATUS',priority:'review'}];
 const issues=aiIssueInput(actions),plan=issues.map(x=>({code:x.code,rationale:'verify_before_change'})).reverse();
 const value={rule_version:LEARNING_VERSION,approved_at:'2026-12-12T10:00:00Z',priorities:plan};
 assert.equal(learnedPlan({...value,rule_version:'old'},issues),null);
 assert.throws(()=>learnedPlan(value,issues.slice(0,2)));
 assert.deepEqual(learnedOrder(actions,plan).map(x=>x.id),['a','b','c']);
 assert.equal(actions[0].detail,'original');
});
test('next-year UCR source remains pending until original and office verification exist',()=>{
 const candidate={id:'proof',slot_key:'permit.ucr.2027',file_name:'actual-receipt.pdf',expires_on:'2027-12-31',is_ready:false,is_current:false};
 const src={legacy_wallet:[{key:'ucr_registration',attachment:true,expiry:'2026-12-31'}],ucr_candidates:[candidate],logbook:{last_day:'2026-12-11'},maintenance_count:1};
 const issue=smartReview(operator,data,src,today).filter(x=>x.code==='UCR_RENEWAL');
 assert.equal(issue.length,1);assert.match(issue[0].title,/upload pending/);
 const ready={...candidate,is_ready:true,is_current:true};
 assert.match(smartReview(operator,data,{...src,ucr_candidates:[ready]},today).find(x=>x.code==='UCR_RENEWAL').title,/verify original/);
 const verified={...data,entries:[{requirement:'company_ucr',wallet_document_id:'proof',uploaded:true,decision:'verified',due_on:'2027-12-31',verified_on:'2026-12-12'}]};
 assert.equal(smartReview(operator,verified,{...src,ucr_candidates:[ready]},today).some(x=>x.code==='UCR_RENEWAL'),false);
});
