import {RULES,assess,dayShift,validDay} from './complianceCore.js';
export function fleetItems(scope,entries,today,conditions=[],subject=null){
 return RULES.filter(r=>r.scope===scope&&(!r.conditional||conditions.includes(r.key))).map(r=>{
  const scoped=entries.filter(e=>scope==='asset'?e.asset_id===subject:scope==='event'?e.event_id===subject:!e.asset_id&&!e.event_id);
  return {...assess(r,scoped,today),assetId:scope==='asset'?subject:null,eventId:scope==='event'?subject:null};
 });
}
export function eventItems(event,entries,today){
 const keys=event.kind==='accident'?(event.reports_required?['event_accident_report']:[]):
  event.kind==='roadside'?['event_roadside_report','event_roadside_cert',...(event.return_requested?['event_roadside_return']:[])]:
  event.kind==='dvir'?['event_dvir','event_dvir_cert','event_dvir_review']:[];
 return fleetItems('event',entries,today,[],event.id).filter(x=>keys.includes(x.key));
}
export function eventAttention(event,items,today){
 const outstanding=items.filter(x=>x.status!=='verified'||x.pending||x.incomplete);
 const deadline=event.kind==='roadside'?dayShift(event.event_date,15):null;
 const certifications=items.filter(x=>['event_roadside_cert','event_roadside_return'].includes(x.key));
 const late=deadline&&certifications.some(x=>x.status==='verified'&&x.current.document_on>deadline);
 const pendingDeadline=deadline&&certifications.some(x=>x.status!=='verified');
 return {outstanding:outstanding.length,deadline,late:!!late,overdue:!!(pendingDeadline&&today>deadline),safetyReview:!!(event.safety_defect&&items.some(x=>['event_roadside_cert','event_dvir_cert'].includes(x.key)&&x.status!=='verified'))};
}
export function expirySeverity(due,today){
 if(!validDay(due)||!validDay(today))return 'unknown';
 if(due<today)return 'expired';
 if(due===today)return 'today';
 if(due<=dayShift(today,1))return 'immediate';
 if(due<=dayShift(today,7))return 'urgent';
 if(due<=dayShift(today,15))return 'within15';
 if(due<=dayShift(today,30))return 'soon';
 if(due<=dayShift(today,60))return 'upcoming';
 return 'current';
}
export function activeAssets(assets,releases,today){
 return assets.filter(a=>a.control_start<=today&&!releases.some(r=>r.asset_id===a.id&&r.control_end<=today));
}
export function serviceAttention(records,today){
 const pending=records.filter(r=>r.record_kind==='schedule'&&!records.some(done=>done.record_kind==='performed'&&done.completes_schedule_id===r.id));
 return pending.map(r=>({...r,status:expirySeverity(r.due_on,today)}));
}
export function assetRetention(a,release){
 // No automatic deletion. The one-year maintenance record and six-month post-control rules
 // are independent. A legal hold always wins.
 return {maintenanceMonths:12,afterReleaseMonths:6,annualInspectionMonths:14,release:release?.control_end||null};
}

export function currentVehicleLinks(rows){
 const replaced=new Set((rows||[]).map(r=>r.supersedes_id).filter(Boolean));
 return (rows||[]).filter(r=>!replaced.has(r.id)).sort((a,b)=>b.start_on.localeCompare(a.start_on)||String(a.id).localeCompare(String(b.id)));
}
export function vehicleLinkInScope(row,start,end){
 return validDay(start)&&validDay(end)&&start<=end&&validDay(row?.start_on)&&validDay(row?.end_on)&&row.start_on<=row.end_on&&row.start_on<=end&&row.end_on>=start;
}
export function vehicleLinkVersionsInScope(rows,start,end,driverId=null){
 const all=(rows||[]).filter(r=>!driverId||r.driver_operator_id===driverId);
 const selected=new Set(all.filter(r=>vehicleLinkInScope(r,start,end)).map(r=>r.id));
 let changed=true;
 while(changed){changed=false;for(const r of rows||[]){
  if(selected.has(r.id)&&r.supersedes_id&&!selected.has(r.supersedes_id)){selected.add(r.supersedes_id);changed=true;}
  if(r.supersedes_id&&selected.has(r.supersedes_id)&&!selected.has(r.id)){selected.add(r.id);changed=true;}
 }}
 return (rows||[]).filter(r=>selected.has(r.id));
}
