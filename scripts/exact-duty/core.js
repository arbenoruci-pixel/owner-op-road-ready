import {isSyntheticEvent} from '../../source/src/core/compliance/rawRodsChecks.js';
import {getHomeTerminalTimeZone,homeTerminalDayKey,homeTerminalMinute,addDaysToDayKey} from '../../source/src/core/time/homeTerminalTime.js';
import {officerSignedFingerprint} from '../../source/src/modules/smart-import/officerSimulation.js';

const fail=reason=>({ok:false,reason});
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statuses=new Set(['OFF','SB','ON','D']);
const validRange=r=>Number.isInteger(r?.startMin) && Number.isInteger(r.endMin) && r.startMin>=0 && r.endMin<=1440 && r.startMin<r.endMin;
const validDay=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && addDaysToDayKey(d,0)===d;
const fieldsMatch=(row,ref)=>row && ref && ['id','status','startMin','endMin'].every(k=>row[k]===ref[k]);
const real=r=>r && !r._synthetic && !isSyntheticEvent(r) && !r.deleted && !r.voided && !r.deletedAt;
const overlaps=(a,b)=>a.startMin<b.endMin && a.endMin>b.startMin;
const approvedId=(m,id)=>m.kind==='missing_state' ? m.targetId : 'manual_duty_'+id;
const timezoneDayOffsets=(day,zone)=>{
  const f=new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'longOffset'});
  const offset=hour=>f.formatToParts(new Date(day+'T'+hour+':00:00Z')).find(part=>part.type==='timeZoneName')?.value;
  return offset('00')===offset('23');
};

function signatureMatches(book,day,expected) {
  const signature=book.signatureByDay?.[day],content=signature?.certifiedContent;
  if(expected===null) return !signature?.signed && !content && !signature?.certifiedFingerprint &&
    !['Certified','Needs Recertification'].includes(book.certifyStatus?.[day]);
  return !!signature?.signed && content?.day===day && Array.isArray(content.events) && typeof expected==='string' &&
    expected===signature.certifiedFingerprint && officerSignedFingerprint(content)===expected;
}

export function exactManualApplied(book,m,jobId) {
  if(!idPattern.test(jobId) || m?.version!==2) return false;
  const id=approvedId(m,jobId);
  const matches=book.eventsByDay?.[m.day]?.filter(r=>real(r) && r.id===id) || [];
  const history=book.logbookEditHistoryByDay?.[m.day];
  if(matches.length!==1 || !Array.isArray(history) || history.filter(e=>e.manualCorrectionRequest===jobId &&
      e.targetId===id && e.reason===m.reason).length!==1) return false;
  const [row]=matches;
  if(row.status!==m.status || row.startMin!==m.startMin || row.endMin!==m.endMin) return false;
  if(m.kind==='missing_state') return row.city===m.city && row.state===m.state;
  if(m.kind!=='confirmed_gap' || !m.before || row.source!=='coverage_fix_wizard' || row.manualCorrectionRequest!==jobId ||
      row.driverId!==m.driverId || row.paperLogEndV110315!==true || row.previousEventId!==m.before.id ||
      row.previousEventDay!==m.before.day || row.nextEventId!==(m.after?.id ?? null) || row.nextEventDay!==(m.after?.day ?? null))
    return false;
  return [m.before,m.after].filter(Boolean).every(ref=>{
    const anchors=book.eventsByDay?.[ref.day]?.filter(r=>real(r) && r.id===ref.id) || [];
    return anchors.length===1 && fieldsMatch(anchors[0],ref);
  });
}

export function prepareExactManual(book,m,jobId,now=new Date(),createdAt=now) {
  if(!idPattern.test(jobId) || m?.version!==2 || m.driverId!=='driver_primary' ||
     (book?.activeDriverId || book?.teamDrivers?.[0]?.id || 'driver_primary')!==m.driverId)
    return fail('The authorized driver or correction could not be matched.');
  if(!validDay(m.day) || !validRange(m) || !statuses.has(m.status) || !['confirmed_gap','missing_state'].includes(m.kind) ||
    !m.before || !Object.hasOwn(m,'after') || typeof m.reason!=='string' || m.reason.trim().length<5 || m.reason.length>600)
    return fail('The confirmed correction is incomplete.');
  const zone=getHomeTerminalTimeZone(book), today=homeTerminalDayKey(now,zone);
  if(m.day>today || (m.day===today && m.endMin>homeTerminalMinute(now,zone))) return fail('The interval has not elapsed on the home-terminal clock.');
  const days=[...new Set([m.before.day,m.day,m.after?.day].filter(Boolean))].sort();
  const dates=new Set([addDaysToDayKey(m.day,-1),m.day,addDaysToDayKey(m.day,1)]);
  if(!m.signatures || Array.isArray(m.signatures) || Object.keys(m.signatures).length!==days.length ||
      days.some(d=>!dates.has(d) || !Object.hasOwn(m.signatures,d) || !signatureMatches(book,d,m.signatures[d])))
    return fail('The original day or signature evidence changed.');
  const timeline=[];
  for(const day of days) {
    const raw=book.eventsByDay?.[day];
    if(!Array.isArray(raw)) return fail('A referenced day is unavailable on this phone.');
    const rows=raw.filter(real).sort((a,b)=>a.startMin-b.startMin);
    if(rows.some((row,i)=>!row.id || !validRange(row) || !statuses.has(row.status) || (i && rows[i-1].endMin>row.startMin) ||
        (row.driverId && row.driverId!==m.driverId)) || new Set(rows.map(r=>r.id)).size!==rows.length ||
        !Array.isArray(book.logbookEditHistoryByDay?.[day] || []))
      return fail('The referenced day has ambiguous recorded entries.');
    timeline.push(...rows.map(row=>({day,row})));
  }
  const previous=timeline.filter(({day,row})=>day<m.day || (day===m.day && row.endMin<=m.startMin)).at(-1);
  const next=timeline.find(({day,row})=>day>m.day || (day===m.day && row.startMin>=m.endMin));
  const sameRef=(actual,expected)=>expected===null ? !actual : actual?.day===expected?.day && fieldsMatch(actual?.row,expected);
  if(!sameRef(previous,m.before) || !sameRef(next,m.after))
    return fail('The adjacent recorded entries changed. Review the interval on this phone.');
  const referenced=[previous,next].filter(Boolean);
  if(referenced.some(({row})=>String(row.specialMode || row.special_mode || 'none').toLowerCase()!=='none') ||
     Object.entries(book.teamLogbooksByDriverId || {}).some(([driver,other])=>driver!==m.driverId &&
         [...referenced,{day:m.day,row:{id:m.targetId}}].some(({day,row})=>row.id && other?.eventsByDay?.[day]?.some(r=>real(r) && r.id===row.id))))
    return fail('The original entries could not be assigned to a single ordinary duty record.');
  const before=book.eventsByDay[m.day], id=approvedId(m,jobId);
  const history=book.logbookEditHistoryByDay?.[m.day] || [];
  if(history.some(e=>e?.manualCorrectionRequest===jobId)) return fail('This correction is already in the edit history.');
  let rows;
  if(m.kind==='missing_state') {
    const target=before.find(r=>real(r) && r.id===id);
    const frozen=book.signatureByDay?.[m.day]?.certifiedContent?.events || [];
    const contradicts=frozen.some(r=>r.status===m.status && r.startMin===m.startMin && r.endMin===m.endMin &&
      ((String(r.state || '').trim() && String(r.state).trim().toUpperCase()!==m.state) ||
       (String(r.city || '').trim() && String(r.city).trim().toUpperCase()!==String(m.city).trim().toUpperCase())));
    if(contradicts || !fieldsMatch(target,{...m,id}) || String(target.state || '').trim() || typeof m.city!=='string' || !m.city.trim() ||
        !/^[A-Z]{2}$/.test(m.state) || target.city!==m.city || !next || referenced.some(({row})=>row.city!==m.city || row.state!==m.state))
      return fail('The blank state or its two matching location records changed.');
    rows=before.map(r=>r===target ? {...r,state:m.state} : r);
  } else {
    const issued=new Date(createdAt);
    const issueDay=Number.isFinite(issued.getTime()) && homeTerminalDayKey(issued,zone);
    const elapsedWhenConfirmed=issueDay && (m.day<issueDay || (m.day===issueDay && m.endMin<=homeTerminalMinute(issued,zone)));
    if(!timezoneDayOffsets(m.day,zone) || !elapsedWhenConfirmed || (m.after===null && m.day!==issueDay) || m.targetId!==null || m.city!=='' || m.state!=='' ||
        !['OFF','SB','ON'].includes(m.status) || previous.row.status!==m.status ||
        (previous.day===m.day ? previous.row.endMin!==m.startMin : m.startMin!==0) ||
        (next && (next.day===m.day ? next.row.startMin!==m.endMin : m.endMin!==1440)) ||
        before.some(r=>r?.id===id || (r && !isSyntheticEvent(r) && overlaps(r,m))) ||
        book.signatureByDay?.[m.day]?.certifiedContent?.events?.some(r=>overlaps(r,m)))
      return fail('The confirmed gap is no longer empty, elapsed, or exactly bounded.');
    // Keep the driver's manual stop and its original history. The confirmed
    // continuation is a separate, finite record even on the active day.
    const extra={id,driverId:m.driverId,status:m.status,startMin:m.startMin,endMin:m.endMin,city:'',state:'',
      note:m.reason,source:'coverage_fix_wizard',paperLogEndV110315:true,manualCorrectionRequest:jobId,recordedAt:now.getTime(),
      previousEventId:m.before.id,previousEventDay:m.before.day,nextEventId:m.after?.id ?? null,nextEventDay:m.after?.day ?? null};
    rows=[...before,extra].sort((a,b)=>a.startMin-b.startMin);
  }
  const change={kind:m.kind==='missing_state'?'edit':'insert',source:'authorized_manual_correction',editedAt:now.toISOString(),
    targetId:id,changedIds:[id],manualCorrectionRequest:jobId,reason:m.reason,beforeEvents:structuredClone(before),afterEvents:structuredClone(rows)};
  return {ok:true,candidateIds:[jobId],days:[m.day],state:{...book,eventsByDay:{...book.eventsByDay,[m.day]:rows},
    logbookEditHistoryByDay:{...book.logbookEditHistoryByDay,[m.day]:[...history,change]},
    certifyStatus:{...book.certifyStatus,[m.day]:book.signatureByDay?.[m.day]?.signed?'Needs Recertification':'Needs signature'}}};
}
