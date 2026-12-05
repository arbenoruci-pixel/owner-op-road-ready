import { completedDayCoverage } from './recordedCoverage.js';
import { isSyntheticEvent } from './rawRodsChecks.js';
import { addDaysToDayKey, getHomeTerminalTimeZone } from '../time/homeTerminalTime.js';
import { officerSignedFingerprint } from '../../modules/smart-import/officerSimulation.js';

const repairSource = 'driver_confirmed_duty_continuation';
const restOrWork = new Set(['SB', 'OFF', 'ON']);
const statusCodes = new Set([...restOrWork, 'D']);
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const activeDriver = state => state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';
const validDay = day => dayPattern.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day;
const special = event => String(event.specialMode || event.special_mode || 'none').toLowerCase() !== 'none';
const ordinary = row => row && !isSyntheticEvent(row) && !row._synthetic;
const tombstone = row => row.voided || row.deleted || row.deletedAt;
const ended = row => row.paperLogEndV110315 || row.explicitEnd || row.explicitEndLocked || row.endedAt ||
  row.manualEnd || row.manualEndLocked || row.manualEndUpdatedAt;
const normalizedName = name => String(name || '').trim().toLowerCase().replace(/\s+/g,' ');

function terminalClock(zone) {
  const formatter = new Intl.DateTimeFormat('en-US', {timeZone:zone, year:'numeric', month:'2-digit',
    day:'2-digit', hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function local(ms) {
    const parts = Object.fromEntries(formatter.formatToParts(ms).map(part => [part.type,part.value]));
    return {day:parts.year+'-'+parts.month+'-'+parts.day,minute:Number(parts.hour)*60+Number(parts.minute)};
  }
  function midnight(day) {
    const desired = Date.parse(day+'T00:00:00Z');
    let epoch = desired;
    for (let attempt=0; attempt<3; attempt++) {
      const actual = local(epoch);
      const adjustment = desired - (Date.parse(actual.day+'T00:00:00Z') + actual.minute*60000);
      if (!adjustment) return epoch;
      epoch += adjustment;
    }
    return NaN;
  }
  return {local, ordinaryDay:day => midnight(addDaysToDayKey(day,1))-midnight(day)===86400000};
}

// A full before/after history can distinguish a note edit from a changed duty
// interval. Retain both time ranges for every change so deleted evidence and a
// shift out of a gap still take precedence over a proposed continuation.
function dutyEdits(history, raw, peers, driverId, day) {
  const changes=[], documented=new Set();
  const ownIds=new Set(raw.filter(Boolean).map(r=>r.id));
  // Older team edit histories could contain rows from both drivers. A changed
  // identity may be disregarded only when another book actually owns it.
  function belongsToPeer(id,oldRow,newRow) {
    if (ownIds.has(id) || [oldRow,newRow].some(r=>r?.driverId===driverId)) return false;
    const owners=Object.entries(peers || {}).filter(([owner,book])=>owner!==driverId &&
      book?.eventsByDay?.[day]?.some(r=>r?.id===id && ordinary(r) && !tombstone(r)));
    return owners.length===1;
  }
  if (!Array.isArray(history)) return null;
  function indexed(rows) {
    if (!Array.isArray(rows)) return null;
    const events=rows.filter(ordinary);
    if (events.some(r=>!r.id || !statusCodes.has(r.status) || !Number.isInteger(r.startMin) ||
        !Number.isInteger(r.endMin) || r.startMin<0 || r.endMin<=r.startMin || r.endMin>1440) ||
        new Set(events.map(r=>r.id)).size!==events.length) return null;
    return new Map(events.map(r=>[r.id,r]));
  }
  const shape=r=>r && JSON.stringify([r.status,r.startMin,r.endMin,r.source,r.driverId,
    String(r.specialMode || r.special_mode || 'none').toLowerCase(),!!ended(r),!!tombstone(r)]);
  for (const entry of history) {
    if (!entry || !['insert','edit','delete','bulk_shift'].includes(entry.kind)) return null;
    const before=indexed(entry.beforeEvents), after=indexed(entry.afterEvents);
    if (!before || !after) return null;
    const ids=new Set([...before.keys(),...after.keys()]);
    if (entry.changedIds!=null && !Array.isArray(entry.changedIds)) return null;
    const reported=[entry.targetId,...(entry.changedIds || [])].filter(Boolean);
    if (!ids.size || !reported.length || reported.some(id=>!ids.has(id))) return null;
    for (const id of ids) {
      const oldRow=before.get(id), newRow=after.get(id);
      if (shape(oldRow)!==shape(newRow)) {
        if (!belongsToPeer(id,oldRow,newRow)) changes.push({id,before:oldRow,after:newRow});
      }
      else if (reported.includes(id)) documented.add(id);
    }
  }
  return {changes:[...changes,...raw.filter(r=>r && tombstone(r)).map(before=>({id:before.id,before}))],documented};
}
function editConflicts(review, from, to, left, right) {
  return review.edits.changes.some(({id,before,after})=>{
    const images=[before,after].filter(Boolean);
    if (images.some(r=>!Number.isInteger(r.startMin) || !Number.isInteger(r.endMin) ||
        r.startMin<0 || r.endMin<=r.startMin || r.endMin>1440 || (r.startMin<to && r.endMin>from))) return true;
    if (id===left?.id) {
      // A signed correction to the start or duty label remains authoritative
      // when it left the outgoing endpoint intact. A shortened/explicit End,
      // deletion, new insertion or replaced automatic Driving remains a fence.
      return !review.verified || !before || !after || before.endMin!==after.endMin ||
        images.some(r=>ended(r) || tombstone(r) || special(r) || !restOrWork.has(r.status) ||
          r.source!==left.source || (r.driverId && left.driverId && r.driverId!==left.driverId));
    }
    if (id!==right?.id) return false;
    // A signed next action may have been corrected earlier. Stop at the
    // exact accepted start, provided neither version ever occupies the gap
    // and its action/owner identity stayed the same. Deletions fail closed.
    if (review.verified && !before && after?.source==='manual' && after.status===right.status &&
        after.startMin>=right.startMin && !tombstone(after) && !special(after)) return false;
    return !review.verified || !before || !after || images.some(r=>r.status!==right.status || r.source!==right.source ||
      special(r)!==special(right) || ended(r) || tombstone(r) || r.startMin<right.startMin ||
      (r.driverId && right.driverId && r.driverId!==right.driverId));
  });
}

function dayReview(state, day, driverId, clock) {
  const raw = state.eventsByDay?.[day];
  const invalid = {day, rows:[], gaps:[], error:'Review the original entries on this date.'};
  if (!Array.isArray(raw)) return invalid;
  const rows = raw.filter(ordinary).filter(e=>!tombstone(e)).sort((a,b)=>a.startMin-b.startMin);
  const coverage = completedDayCoverage(state,day);
  const info = {day,rows,gaps:coverage.gaps,error:''};
  const signature = state.signatureByDay?.[day];
  info.edits=dutyEdits(state.logbookEditHistoryByDay?.[day] || [],raw,state.teamLogbooksByDriverId,driverId,day);
  const driverName = state.teamDrivers?.find(d=>d.id===driverId)?.name || state.driverProfile?.name || state.driver?.name;
  const recordedDriver = signature?.driverName || signature?.certifiedContent?.form?.driver;
  if ((recordedDriver && driverName && normalizedName(recordedDriver)!==normalizedName(driverName)) ||
      rows.some(row=>row.driverId && row.driverId!==driverId))
    info.error='The recorded driver could not be matched.';
  else if (!info.edits)
    info.error='The time range of an earlier duty edit could not be verified.';
  else if (!clock.ordinaryDay(day))
    info.error='Review the home-terminal clock change on this date.';
  else if (coverage.issues.some(issue=>!issue.code.startsWith('missing_recorded_interval_')) ||
      rows.some((row,i)=>!row.id || !statusCodes.has(row.status) || !Number.isInteger(row.startMin) ||
        !Number.isInteger(row.endMin) || row.startMin<0 || row.startMin>=row.endMin || row.endMin>1440 ||
        (i>0 && row.startMin<rows[i-1].endMin)) || new Set(rows.map(row=>row.id)).size!==rows.length)
    info.error='Review invalid or overlapping original entries.';
  else if (signature?.signed || signature?.certifiedContent || signature?.certifiedFingerprint ||
      ['Certified','Needs Recertification'].includes(state.certifyStatus?.[day])) {
    const content=signature?.certifiedContent;
    if (!signature?.signed || content?.day!==day || content?.version!==1 || !Array.isArray(content.events) ||
        !signature.certifiedFingerprint || officerSignedFingerprint(content)!==signature.certifiedFingerprint) {
      info.error='The original signed snapshot could not be verified.';
    } else {
      // Validate the frozen packet independently. An unrelated later change to
      // a route or shipping document does not invalidate its signed duty bounds.
      const interval=r=>JSON.stringify([r.status,r.startMin,r.endMin,String(r.specialMode || r.special_mode || 'none').toLowerCase()]);
      const signedRows=content.events.map(interval).sort();
      const signedIntervals=new Set(signedRows);
      const currentRows=rows.filter(row=>row.source!==repairSource || signedIntervals.has(interval(row))).map(interval).sort();
      if (currentRows.length!==signedRows.length || currentRows.some((key,i)=>key!==signedRows[i]))
        info.error='The recorded intervals differ from the original signed snapshot.';
      else info.verified=true;
    }
  }
  return info;
}

function ownsAction(review,row,driverId,books) {
  if (!row || (row.editedAt && !review.edits.documented.has(row.id)) || special(row)) return false;
  return !Object.entries(books || {}).some(([id,book])=>id!==driverId &&
    book?.eventsByDay?.[review.day]?.some(e=>e?.id===row.id && !tombstone(e)));
}

function tapEvidence(review,row,clock) {
  if (row.source!=='live_status' || !/^live_\d{13}$/.test(row.id) || ended(row)) return null;
  const tap=clock.local(Number(row.id.slice(5)));
  if (tap.day!==review.day || tap.minute<row.startMin || tap.minute-row.startMin>240) return null;
  return {cut:row.endMin===Math.max(row.startMin+1,tap.minute)};
}

// Older releases stored manual days to 23:59 and split explicit status events
// at midnight. A signed, unchanged boundary on both sides plus the driver's
// confirmation establishes the continuation without reconstructing a tap time.
function automaticDriving(row) {
  return row.autoRecorded===true || row.automaticallyRecorded===true || row.eld===true || row.vehicleGateway===true ||
    row.locationSource==='eld' || [row.source,row.drivingSource,row.recordingSource].some(value=>
      /^(?:eld|vehicle_gateway|gateway|engine|automatic|auto_driv|gps_drive)(?:$|[_ -])/i.test(String(value || '')));
}
function signedOutgoing(previous,left,following,right,review,state,driverId) {
  if (!previous.verified || !following.verified || ended(left)) return false;
  if (left.status==='D') {
    return left.source==='live_status' && left.crossMidnightContinues===true && left.endMin===1439 &&
      following.day===addDaysToDayKey(previous.day,1) && right.startMin===0 && right.status==='D' &&
      right.source==='manual_drive_midnight_continuation' && right.crossMidnightContinuation===true &&
      right.crossMidnightFromDay===previous.day && right.crossMidnightFromEventId===left.id &&
      !automaticDriving(left) && !automaticDriving(right) && !ended(right);
  }
  if (!restOrWork.has(left.status)) return false;
  if (left.source==='live_status') return !/_left_|_right_/.test(left.id);
  if (left.source==='manual') return left.endMin===1439 && following.day!==previous.day;
  if (left.source!=='off_duty_midnight_continuation' || left.status!=='OFF' || left.startMin!==0 ||
      !left.crossMidnightContinuation || left.crossMidnightFromDay!==addDaysToDayKey(previous.day,-1)) return false;
  const prior=review(left.crossMidnightFromDay);
  const origin=prior.rows.at(-1);
  return prior.verified && !prior.error && origin?.id===left.crossMidnightFromEventId && origin.status===left.status &&
    origin.endMin===1440 && !ended(origin) && ownsAction(prior,origin,driverId,state.teamLogbooksByDriverId);
}
function signedIncoming(previous,left,following,right) {
  // This boundary uses only the incoming action's signed start. Its later End
  // is an independent boundary and remains exactly as recorded.
  if (!previous.verified || !following.verified) return false;
  if (['live_status','manual','coverage_fix_wizard'].includes(right.source)) return true;
  // A separately signed, matching midnight record is a checkpoint even if the
  // release encoded it as a carry rather than as a new change of duty.
  return previous.day!==following.day && right.startMin===0 && right.status===left.status &&
    (right.source==='certified_carry_forward' ||
      (right.source==='manual_drive_midnight_continuation' && right.crossMidnightContinuation===true));
}

function dayRevision(state, review) {
  const signature=state.signatureByDay?.[review.day];
  // Scope the optimistic check to this date's actual recorded boundaries and
  // signature, including all manual edits. No large scanner files enter the preview.
  return JSON.stringify([signature?.certifiedFingerprint || '',signature?.signedAt || '',state.certifyStatus?.[review.day] || '',
    review.edits?.changes.map(edge=>[edge.before,edge.after].map(r=>r && [r.id,r.status,r.startMin,r.endMin])) || [],
    review.rows.map(r=>[r.id,r.status,r.startMin,r.endMin,r.source,Boolean(ended(r)),r.driverId || '',r.specialMode || r.special_mode || ''])]);
}

export function planHistoryRepair(state, now=new Date()) {
  const driverId=activeDriver(state);
  const currentZone=getHomeTerminalTimeZone(state);
  const clocks=new Map();
  function clockFor(zone) {
    if (!clocks.has(zone)) clocks.set(zone,terminalClock(zone));
    return clocks.get(zone);
  }
  const today=clockFor(currentZone).local(now).day;
  const dates=Object.keys(state.eventsByDay || {}).filter(day=>validDay(day) && day<=today).sort();
  const days=new Map();
  const candidates=[], excluded=[], revisions={}, cutoffs={};
  function review(day) {
    if (!days.has(day)) {
      const zone=state.signatureByDay?.[day]?.certifiedContent?.homeTimezone || currentZone;
      try { days.set(day,{...dayReview(state,day,driverId,clockFor(zone)),zone}); }
      catch (error) {
        if (!(error instanceof RangeError)) throw error;
        days.set(day,{day,zone,rows:[],gaps:[],error:'The original home-terminal time zone needs review.'});
      }
    }
    return days.get(day);
  }
  for (const day of dates) {
    if (day===today) continue;
    const info=review(day);
    // A blank UI placeholder alone does not establish an active logbook date.
    if (!info.rows.length && !state.signatureByDay?.[day]?.signed) continue;
    for (const gap of info.gaps) {
      const item={day,...gap};
      const previous=gap.startMin===0 ? review(addDaysToDayKey(day,-1)) : info;
      const following=gap.endMin===1440 ? review(addDaysToDayKey(day,1)) : info;
      // Accepted pieces have already been bounded by these same original taps.
      // Reuse those two boundaries if the driver accepts the other day later.
      const leftRows=previous.rows.filter(r=>r.source!==repairSource);
      const rightRows=following.rows.filter(r=>r.source!==repairSource);
      const left=gap.startMin===0 ? leftRows.at(-1) : leftRows.find(r=>r.endMin===gap.startMin);
      const right=gap.endMin===1440 ? rightRows[0] : rightRows.find(r=>r.startMin===gap.endMin);
      let reason=info.error || previous.error || following.error;
      if (previous.zone!==following.zone) reason ||= 'The home-terminal time zones on these dates differ.';
      if (!info.rows.length || !left || !right || (previous.day===following.day && left===right))
        reason ||= 'A recorded status change is missing on one side.';
      let clippedAt=null;
      if (!reason) {
        const sameDay=previous.day===following.day;
        const priorConflict=editConflicts(previous,left.endMin,sameDay?right.startMin:1440,left,sameDay?right:null);
        const nextConflict=!sameDay && (day===following.day || !previous.verified || !following.verified) &&
          editConflicts(following,0,right.startMin,null,right);
        if (priorConflict || nextConflict) {
          const conflictDay=priorConflict ? previous : following;
          // Preserve the proven part before the first competing interval. After
          // a competing event, the earlier status cannot resume on guesswork.
          const competing=conflictDay.edits.changes.flatMap(c=>[c.before,c.after]).filter(r=>r &&
            r.startMin<gap.endMin && r.endMin>gap.startMin).sort((a,b)=>a.startMin-b.startMin)[0];
          const earliest=competing?.startMin ?? gap.endMin;
          if (previous.verified && following.verified && conflictDay===info &&
              earliest>gap.startMin && earliest<gap.endMin &&
              !editConflicts(info,gap.startMin,earliest,info===previous?left:null,null)) {
            item.endMin=earliest;clippedAt={day:conflictDay.day,eventId:competing.id,minute:earliest,status:competing.status};
          } else reason='An earlier duty edit changed this interval or one of its bordering entries.';
        }
      }
      if (!reason) {
        // Certified carry IDs contain only the date/status, so a co-driver can
        // have the same generated ID. Its exact owner-attested midnight bounds
        // suffice solely as a matching right-hand checkpoint. Never adopt it
        // as the driver's originating status.
        const signedCheckpoint=previous.verified && following.verified && right.startMin===0 &&
          following.day!==previous.day && right.status===left.status && right.source==='certified_carry_forward' &&
          right.id==='certified_carry_'+following.day+'_'+right.status && !special(right);
        const belongs=ownsAction(previous,left,driverId,state.teamLogbooksByDriverId) &&
          (signedCheckpoint || ownsAction(following,right,driverId,state.teamLogbooksByDriverId));
        const firstTap=tapEvidence(previous,left,clockFor(previous.zone));
        const nextTap=tapEvidence(following,right,clockFor(following.zone));
        if (!belongs) reason='One of the bordering actions has uncertain ownership or driving mode.';
        else if (!(restOrWork.has(left.status) && firstTap?.cut) &&
            !signedOutgoing(previous,left,following,right,review,state,driverId))
          reason='The preceding status has no verified open boundary.';
        else if (!nextTap && !signedIncoming(previous,left,following,right))
          reason='The next recorded status change needs verification.';
      }
      if (reason) { excluded.push({day,...gap,reason}); continue; }
      if (clippedAt) excluded.push({day,startMin:item.endMin,endMin:gap.endMin,
        reason:'Earlier duty edits show a competing status during these minutes.'});
      for (const involved of [previous,info,following]) {
        if (!(involved.day in revisions)) revisions[involved.day]=dayRevision(state,involved);
      }
      const id=[driverId,day,item.startMin,item.endMin,left.id,right.id].join('|');
      if (clippedAt) cutoffs[id]=clippedAt;
      candidates.push({...item,id,status:left.status,anchorDay:previous.day,anchorId:left.id,nextDay:following.day,nextId:right.id});
    }
  }
  return {driverId,candidates,excluded,revisions,cutoffs};
}

export function applyHistoryRepair(state,plan,now=new Date(),selectedIds=null) {
  const fail=reason=>({ok:false,state,days:[],reason});
  if (!plan || plan.driverId!==activeDriver(state) || !Array.isArray(plan.candidates))
    return fail('The active driver changed. Review the current driver’s log again.');
  const ids=selectedIds===null ? plan.candidates.map(row=>row.id) : selectedIds;
  if (!Array.isArray(ids) || !ids.length || ids.length!==new Set(ids).size)
    return fail('Select the intervals to confirm.');
  const fresh=planHistoryRepair(state,now);
  const byId=new Map(fresh.candidates.map(c=>[c.id,c]));
  const shown=new Map(plan.candidates.map(c=>[c.id,c]));
  const chosen=ids.map(id=>byId.get(id));
  const samePreview=(expected,actual)=>expected && ['id','day','startMin','endMin','status','anchorDay','anchorId','nextDay','nextId']
    .every(field=>expected[field]===actual[field]);
  if (chosen.some(c=>!c || !samePreview(shown.get(c.id),c) ||
      [c.day,c.anchorDay,c.nextDay].some(day=>plan.revisions?.[day]!==fresh.revisions[day])))
    return fail('The log changed after review. Open the latest intervals before saving.');
  const eventsByDay={...state.eventsByDay}, certifyStatus={...state.certifyStatus};
  const days=[...new Set(chosen.map(c=>c.day))], stamp=now.getTime();
  for (const day of days) {
    const added=chosen.filter(c=>c.day===day).map(c=>({
      id:'confirmed_duty_'+c.id,status:c.status,startMin:c.startMin,endMin:c.endMin,driverId:plan.driverId,
      source:repairSource,note:'Driver confirmed that the preceding duty status continued through this interval.',
      recordedAt:stamp,confirmedAt:stamp,previousEventId:c.anchorId,previousEventDay:c.anchorDay,
      nextEventId:c.nextId,nextEventDay:c.nextDay,
      ...(fresh.cutoffs[c.id] ? {stoppedAtPriorDutyEdit:fresh.cutoffs[c.id]} : {})
    }));
    eventsByDay[day]=[...eventsByDay[day],...added].sort((a,b)=>a.startMin-b.startMin);
    certifyStatus[day]=state.signatureByDay?.[day]?.signed ? 'Needs Recertification' : 'Needs signature';
  }
  return {ok:true,state:{...state,eventsByDay,certifyStatus},days,reason:''};
}
