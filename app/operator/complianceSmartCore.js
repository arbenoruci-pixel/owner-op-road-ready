import {validDay,dayShift,yearDue,checklist} from './complianceCore.js';

export const LEARNING_VERSION='smart-priority-v1';
export const ISSUE_CODES=['SYNC_LOGBOOK','CERTIFICATION','SOURCE_RECONSTRUCTION','SOURCE_COVERAGE','UCR_RENEWAL','INSPECTION_PROOF','INSPECTION_DATE','DOCUMENT_EXPIRY','REUSE_WALLET','CHECK_QUALIFICATION','CHECK_BOL_POD','CHECK_LOAD_STATUS','INDEPENDENT_BACKUP','EXTERNAL_ELD','VERIFY_COMPANY','CHECK_MAINTENANCE'];
export const LEGACY_LABELS={driver_license:'CDL',medical_certificate:'Medical certificate',irp_cab_card:'IRP cab card',truck_registration:'Truck registration',trailer_registration:'Trailer registration',truck_annual_inspection:'Truck annual inspection',trailer_annual_inspection:'Trailer annual inspection',insurance_card:'Insurance card',mcs90_endorsement:'MCS-90',ucr_registration:'UCR',operating_authority:'Operating authority',supporting_permits:'Supporting permits'};
const mapped={cdl:'driver_license',medical:'medical_certificate',company_financial:'mcs90_endorsement'};
const priorityOrder={urgent:0,soon:1,review:2};
export function smartReview(operator,data,source,today){
 if(!data?.office||!source||!validDay(today))throw Error('Owner source review unavailable.');
 const actions=[];
 const push=(code,priority,title,detail,action,refs=[])=>actions.push({id:code+':'+actions.length,code,priority,title,detail,action,refs});
 const wallet=Array.isArray(source.legacy_wallet)?source.legacy_wallet:[];
 const byKey=new Map(wallet.map(w=>[w.key,w]));
 const logs=source.logbook, loads=Array.isArray(source.loads)?source.loads:[];
 const ucrCandidates=Array.isArray(source.ucr_candidates)?source.ucr_candidates:[];
 const nextUcrYear=Number(today.slice(0,4))+(today.slice(5,7)>='11'?1:0);
 const renewalCandidate=ucrCandidates.filter(d=>d.slot_key==='permit.ucr.'+nextUcrYear&&d.expires_on===nextUcrYear+'-12-31').sort((a,b)=>Number(!!b.is_ready&&!!b.is_current)-Number(!!a.is_ready&&!!a.is_current))[0];
 const verifiedRenewal=renewalCandidate?.is_ready&&renewalCandidate.is_current&&(data.entries||[]).some(e=>e.requirement==='company_ucr'&&e.wallet_document_id===renewalCandidate.id&&e.uploaded&&e.decision==='verified'&&e.due_on===renewalCandidate.expires_on&&validDay(e.verified_on)&&e.verified_on<=today);
 if(operator.workspace_kind==='carrier'){
  if(!logs||!logs.last_day||!validDay(logs.last_day)||logs.last_day<dayShift(today,-1)){
   push('SYNC_LOGBOOK','urgent','Reconcile cloud logbook','Latest saved day: '+(logs?.last_day||'Unavailable')+'. This does not establish missing device logs.','Open original logbook, verify sync, retain a separate verified backup and recheck the source.');
  }
  if(logs?.needs_review_dates?.length)push('CERTIFICATION','urgent','Review certification status',logs.needs_review_dates.length+' saved days need certification review.','Inspect the actual records and certify or recertify only after confirming they are accurate.',logs.needs_review_dates.map(x=>x.day+' · '+(x.status||'Unknown')));
  if(logs?.reconstructed_dates?.length)push('SOURCE_RECONSTRUCTION','review','Review reconstructed records',logs.reconstructed_dates.length+' dates contain reconstruction labels.','Compare with the original BOL, dispatch records and actual duty evidence. Preserve edits and annotations.',logs.reconstructed_dates);
  if(logs&&validDay(logs.from)&&validDay(logs.through)){
   const n=Math.round((Date.parse(logs.through+'T12:00:00Z')-Date.parse(logs.from+'T12:00:00Z'))/86400000)+1;
   if(n>logs.saved_days)push('SOURCE_COVERAGE','review','Check source date coverage',logs.saved_days+' of '+n+' calendar days in source range.','Confirm actual carrier service dates and exceptions. Retrieve existing records for uncovered required dates.');
  }
  push('INDEPENDENT_BACKUP','review','Verify independent logbook backup','Cloud source copies and a separate backup are different controls.','Verify a restorable copy outside the primary database; do not replace or delete source records.');
  for(const d of wallet){
   const label=LEGACY_LABELS[d.key];if(!label)continue;
   const annual=d.key.endsWith('_annual_inspection');
   if(annual&&(!d.attachment||!validDay(d.inspection_date)))push('INSPECTION_PROOF','urgent',label+' · original check','Original report not confirmed in this snapshot.','Locate the actual inspection report for the exact unit. If a valid report cannot be established, arrange required inspection before operation.');
   if(annual&&validDay(d.inspection_date)){
    const anniversary=yearDue(d.inspection_date);
    if(!validDay(d.expiry)||d.expiry!==anniversary)push('INSPECTION_DATE','soon',label+' · verify dates','Recorded inspection '+d.inspection_date+'; conservative anniversary '+anniversary+'; saved expiry '+(d.expiry||'unrecorded')+'.','Confirm the actual report and applicable inspection rule; correct only inaccurate metadata with evidence.');
    if(anniversary<=dayShift(today,60))push('DOCUMENT_EXPIRY',anniversary<today?'urgent':'soon',label+' · renewal review','Conservative reminder: '+anniversary+'.','Verify applicable due date and schedule inspection before required expiry.');
   }else if(d.key==='ucr_registration'){
    if(!renewalCandidate&&validDay(d.expiry)&&d.expiry<=dayShift(today,60))push('UCR_RENEWAL',d.expiry<today?'urgent':'soon','UCR renewal','Recorded expiry '+d.expiry+'.','Check official renewal status, link the current registration and retain the prior record.');
   }else if(validDay(d.expiry)&&d.expiry<=dayShift(today,60))push('DOCUMENT_EXPIRY',d.expiry<today?'urgent':'soon',label+' · expiry','Recorded expiry '+d.expiry+'.','Verify the original and renew if applicable.');
  }
  if(renewalCandidate&&!verifiedRenewal)push('UCR_RENEWAL',renewalCandidate.is_ready?'review':'soon','UCR '+nextUcrYear+' · '+(renewalCandidate.is_ready?'verify original':'original upload pending'),'Existing receipt reference · recorded expiry '+renewalCandidate.expires_on+'.','Complete the original upload and verify the actual receipt before confirming compliance. Do not pay again solely because the older wallet record expires.',[renewalCandidate.file_name]);
  if(!byKey.has('mcs90_endorsement')||!byKey.get('mcs90_endorsement').attachment)push('VERIFY_COMPANY','urgent','Financial responsibility proof','Original endorsement not located in the old wallet metadata.','Find MCS-90 or applicable evidence of financial responsibility and verify coverage.');
 }
 const items=checklist(operator,data.entries||[],today,data.conditions||[],data.service_history||null).filter(x=>!x.operational);
 const candidates=[],missing=[];
 for(const item of items){
  if(item.status==='verified'&&!item.pending&&!item.incomplete)continue;
  const legacy=byKey.get(mapped[item.key]);
  const existing=legacy?.attachment||(data.wallet||[]).some(w=>w.is_ready&&w.is_current&&item.wallet?.includes(w.category));
  if(existing)candidates.push(item.title);else missing.push(item.title);
 }
 if(candidates.length)push('REUSE_WALLET','review','Reuse documents already on file',candidates.length+' document categories have a possible source.','Inspect and link the existing original. Remove duplicate upload tasks, while preserving all originals and versions.',candidates);
 if(missing.length)push('CHECK_QUALIFICATION','urgent','Complete driver qualification review',missing.length+' requirements have no reviewed original in this checklist.','Check signed driver file, employer records, official driving records, Clearinghouse and testing records as applicable; link or obtain missing required evidence.',missing);
 const delivered=loads.filter(l=>['delivered','closed'].includes(l.status));
 const noBol=delivered.filter(l=>!l.bol),noPod=delivered.filter(l=>!l.pod),mismatch=loads.filter(l=>l.status==='assigned'&&l.pod);
 if(noBol.length||noPod.length)push('CHECK_BOL_POD','review','Reconcile supporting paperwork',noBol.length+' delivered loads lack a separately tagged BOL; '+noPod.length+' lack a tagged POD.','Check signed combined BOL/POD, supporting documents and the old document library first. Do not demand a duplicate original just because the label differs.',[...new Set([...noBol,...noPod].map(l=>String(l.load_number||l.id)))]);
 if(mismatch.length)push('CHECK_LOAD_STATUS','review','Review MyLoad status',mismatch.length+' assigned loads already have a POD-tagged document.','Verify actual delivery and document identity before any status correction.',mismatch.map(l=>String(l.load_number||l.id)));
 if(operator.workspace_kind!=='carrier'){
  const archive=checklist(operator,data.entries||[],today,data.conditions||[],data.service_history||null).find(r=>r.key==='hos_archive');
  if(archive?.status!=='verified')push('EXTERNAL_ELD','review','Quarterly ELD import','Reviewed coverage is incomplete or unknown.','Import original provider records manually for each completed quarter and confirm service dates.');
 }
 if(operator.workspace_kind==='carrier'&&!source.maintenance_count)push('CHECK_MAINTENANCE','review','Verify maintenance records','No recent MyTruck maintenance record found.','Locate existing vehicle maintenance history and applicable schedules before requesting an additional document.');
 return actions.sort((a,b)=>priorityOrder[a.priority]-priorityOrder[b.priority]||a.id.localeCompare(b.id));
}
// Only this limited, fixed vocabulary may be sent to an AI provider.
export function aiIssueInput(actions){
 const byCode=new Map();
 for(const a of actions||[]){
  if(!ISSUE_CODES.includes(a.code)||!(a.priority in priorityOrder))continue;
  const prev=byCode.get(a.code);
  byCode.set(a.code,{code:a.code,priority:prev&&priorityOrder[prev.priority]<priorityOrder[a.priority]?prev.priority:a.priority,count:Math.min(99,(prev?.count||0)+1)});
 }
 return [...byCode.values()].sort((a,b)=>priorityOrder[a.priority]-priorityOrder[b.priority]||a.code.localeCompare(b.code));
}
export function validateAiIssues(rows){
 if(!Array.isArray(rows)||rows.length<1||rows.length>ISSUE_CODES.length)throw Error('invalid_issues');
 const seen=new Set();
 return rows.map(r=>{
  if(!r||Object.keys(r).sort().join(',')!=='code,count,priority'||!ISSUE_CODES.includes(r.code)||!Object.hasOwn(priorityOrder,r.priority)||!Number.isSafeInteger(r.count)||r.count<1||r.count>99||seen.has(r.code))throw Error('invalid_issues');
  seen.add(r.code);return {code:r.code,priority:r.priority,count:r.count};
 });
}
export const AI_RATIONALES=['safety','deadline','recover_source','verify_before_change','avoid_duplicate','routine_review'];
export function validateAiPlan(value,issues){
 const rows=value?.priorities;
 if(!Array.isArray(rows)||rows.length!==issues.length)throw Error('invalid_ai_result');
 const allowed=new Set(issues.map(x=>x.code)),seen=new Set();
 for(const r of rows)if(!r||Object.keys(r).sort().join(',')!=='code,rationale'||!allowed.has(r.code)||seen.has(r.code)||!AI_RATIONALES.includes(r.rationale))throw Error('invalid_ai_result');else seen.add(r.code);
 const byCode=new Map(issues.map(x=>[x.code,x]));
 // Model may order within severity groups only. Never downgrade a high-priority source issue.
 return [...rows].sort((a,b)=>priorityOrder[byCode.get(a.code).priority]-priorityOrder[byCode.get(b.code).priority]);
}

export function learnedPlan(value,issues){
 if(!value||value.rule_version!==LEARNING_VERSION||!value.approved_at)return null;
 return validateAiPlan(value,issues);
}
export function learnedOrder(actions,plan){
 if(!plan)return actions;
 const order=new Map(plan.map((x,i)=>[x.code,i]));
 return [...actions].sort((a,b)=>priorityOrder[a.priority]-priorityOrder[b.priority]||(order.get(a.code)??999)-(order.get(b.code)??999));
}
