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
export const findingLabels={
  missing_day_record:'Day absent from this cloud snapshot',
  certification_needs_review:'Certification status needs review',
  missing_raw_events:'No active raw events in snapshot',
  invalid_raw_event:'Invalid stored event bounds or status',
  raw_coverage_gap:'Uncovered raw minutes — check carryover and source log',
  raw_coverage_overlap:'Overlapping stored events — verify original',
  reconstructed_event_needs_evidence:'Reconstructed / estimated entry — review evidence'
};
export function observationRows(operatorId,findings){
 return findings.map(f=>({operator_id:operatorId,source:'owner_logbook_snapshot',source_revision:f.revision,record_day:f.day,code:f.code}));
}
