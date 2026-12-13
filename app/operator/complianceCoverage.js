import {validDay,dayShift} from './complianceCore.js';

export function validRange(start,end,today){
  return validDay(start)&&validDay(end)&&validDay(today)&&start<=end&&end<today&&end<=dayShift(start,365);
}
export function savedDayCheck(record){
  const codes=new Set();
  if(!record)return ['missing_day_record'];
  if(record.certification!=='Certified')codes.add('certification_needs_review');
  if(!Array.isArray(record.events)||!record.events.length)return [...codes,'missing_raw_events'];
  const ranges=[];
  for(const e of record.events){
    if(e.voided||e.synthetic)continue;
    const {start,end,status}=e;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>1440||end<=start||!['D','ON','OFF','SB'].includes(status)){
      codes.add('invalid_raw_event');continue;
    }
    if(e.estimated)codes.add('reconstructed_event_needs_evidence');
    ranges.push({start,end,status});
  }
  ranges.sort((a,b)=>a.start-b.start||a.end-b.end);
  if(!ranges.length)return [...codes,'missing_raw_events'];
  let cursor=0;
  for(const r of ranges){
    if(r.start>cursor)codes.add('raw_coverage_gap');
    if(r.start<cursor)codes.add('raw_coverage_overlap');
    cursor=Math.max(cursor,r.end);
  }
  if(cursor<1440)codes.add('raw_coverage_gap');
  return [...codes].sort();
}
export function scanSnapshot(snapshot,start,end,today){
  if(!validRange(start,end,today))throw Error('Choose a completed date range of at most 366 days.');
  if(!snapshot||!Array.isArray(snapshot.days)||!Number.isSafeInteger(snapshot.revision)||snapshot.revision<1)return {available:false,findings:[],checked:0};
  const map=new Map(snapshot.days.map(d=>[d.day,d]));
  const findings=[];
  let checked=0;
  for(let day=start;day<=end;day=dayShift(day,1)){
    const record=map.get(day);if(record)checked++;
    for(const code of savedDayCheck(record))findings.push({day,code,revision:snapshot.revision});
  }
  return {available:true,findings,checked,revision:snapshot.revision,updated_at:snapshot.updated_at};
}

// Compare only actual accepted owner check-ins, with an explicit historical
// Chicago home-terminal confirmation. Ambiguous boundaries and DST transition
// days are not interpreted as duty-status conflicts. Source records remain read-only.
const chicagoClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const offsetClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',timeZoneName:'longOffset'});
function arrivalLocal(stamp){
 const ms=Date.parse(stamp);
 if(!Number.isFinite(ms))return null;
 const p=Object.fromEntries(chicagoClock.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
 const day=p.year+'-'+p.month+'-'+p.day;
 // Conservative skip: a transition within a day of the check-in can affect
 // interpretation of a 24-hour raw timeline on the DST boundary.
 const offset=m=>offsetClock.formatToParts(new Date(m)).find(x=>x.type==='timeZoneName')?.value;
 return {day,minute:Number(p.hour)*60+Number(p.minute),ms,ambiguous:offset(ms-86400000)!==offset(ms+86400000)};
}
export function scanArrivals(snapshot,arrivals,start,end,today,{confirmedChicago=false}={}){
 if(!validRange(start,end,today))throw Error('Choose a completed date range.');
 if(!confirmedChicago||!snapshot||!Array.isArray(snapshot.days)||!Number.isSafeInteger(snapshot.revision)||!Array.isArray(arrivals))return {checked:0,skipped:0,findings:[]};
 const sourceTime=Date.parse(snapshot.updated_at);
 if(!Number.isFinite(sourceTime))return {checked:0,skipped:arrivals.length,findings:[]};
 const days=new Map(snapshot.days.map(d=>[d.day,d]));
 let checked=0,skipped=0;
 const findings=[];
 for(const a of arrivals){
  const loc=arrivalLocal(a.arrived_at);
  if(!a.id||a.status!=='accepted'||a.owner_reported!==true||!loc||loc.ambiguous||loc.day<start||loc.day>end||loc.ms>sourceTime){skipped++;continue;}
  // An accepted arrival may still be manually recorded late or by dispatch.
  // Use it as a review reference, never as a finding of a legal violation.
  const day=days.get(loc.day);
  const events=(Array.isArray(day?.events)?day.events:[]).filter(e=>!e.voided&&!e.synthetic&&Number.isFinite(e.start)&&Number.isFinite(e.end)&&e.start>=0&&e.end<=1440&&e.end>e.start&&['D','ON','OFF','SB'].includes(e.status));
  const at=events.filter(e=>e.start<=loc.minute&&loc.minute<e.end);
  if(at.length>1){skipped++;continue;}
  checked++;
  const code=!at.length?'arrival_no_raw_event':(['OFF','SB'].includes(at[0].status)&&loc.minute-at[0].start>=15&&at[0].end-loc.minute>=15)?'arrival_rest_status_review':null;
  if(code){
   const hour=String(Math.floor(loc.minute/60)).padStart(2,'0'),min=String(loc.minute%60).padStart(2,'0');
   findings.push({day:loc.day,code,revision:snapshot.revision,source_ref:String(a.id),source_detail:('MyLoad '+String(a.load_number||a.load_id||'')+' · '+String(a.kind||'arrival')+' · '+hour+':'+min+' Chicago · '+(at[0]?.status||'No stored event')).slice(0,1000)});
  }
 }
 return {checked,skipped,findings};
}

export const findingLabels={
  missing_day_record:'Day absent from this cloud snapshot',
  certification_needs_review:'Certification status needs review',
  missing_raw_events:'No active raw events in snapshot',
  invalid_raw_event:'Invalid stored event bounds or status',
  raw_coverage_gap:'Uncovered raw minutes — check carryover and source log',
  raw_coverage_overlap:'Overlapping stored events — verify original',
  reconstructed_event_needs_evidence:'Reconstructed / estimated entry — review evidence',
  arrival_rest_status_review:'Recorded MyLoad arrival during stored rest status — review',
  arrival_no_raw_event:'Recorded MyLoad arrival lacks matching raw duty event — review'
};
export function observationRows(operatorId,findings){
 return findings.map(f=>({operator_id:operatorId,source:'owner_logbook_snapshot',source_revision:f.revision,record_day:f.day,code:f.code,source_ref:f.source_ref||'',source_detail:f.source_detail||''}));
}
