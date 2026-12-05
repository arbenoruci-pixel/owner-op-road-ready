import {isSyntheticEvent} from '../compliance/rawRodsChecks.js';
import {certificationStatusV1032} from '../../modules/logbook/public-api.js';

const statuses = new Set(['SB', 'OFF', 'ON', 'D']);
const sources = new Set(['live_status', 'auto_stop', 'live_duty_continuation', 'manual_drive_midnight_continuation']);
const labels = {SB:'Sleeper Berth', OFF:'Off Duty', ON:'On Duty', D:'Driving'};
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const unitDay = 86400000;
const person = state => state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';

function dayNumber(value) {
  if (typeof value !== 'string' || !datePattern.test(value)) return NaN;
  const ms=Date.parse(value+'T00:00:00.000Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10)===value ? ms/unitDay : NaN;
}
const keyFor = offset => new Date(offset * unitDay).toISOString().slice(0,10);

function signatureGuards(state,day) {
  const sig=state.signatureByDay?.[day], status=state.certifyStatus?.[day];
  return Boolean(sig?.signed || sig?.certifiedFingerprint || sig?.certifiedContent || status==='Certified' || status==='Needs Recertification');
}
function trustedSignedEnd(state,day,row) {
  const sig=state.signatureByDay?.[day];
  const list=sig?.certifiedContent?.events;
  if (!sig?.signed || sig.needsRecertification || sig.changedAfterSignAt || state.certifyStatus?.[day]!=='Certified' ||
      sig.certifiedContent?.day!==day || sig.certifiedContent.version!==1 || sig.certificationContext?.version!==1 ||
      !Array.isArray(list) || !sig.certifiedFingerprint || row.endMin!==1440) return false;
  const verification=certificationStatusV1032(state,day);
  if (!verification.signed || verification.changed || verification.currentFingerprint!==sig.certifiedFingerprint) return false;
  const last=[...list].sort((a,b)=>b.startMin-a.startMin)[0];
  return Boolean(last && last.status===row.status && last.startMin===row.startMin && last.endMin===1440 &&
    (!last.id || last.id===row.id));
}
function realRows(state, day) {
  const all=state.eventsByDay?.[day] ?? [];
  if (!Array.isArray(all)) return null;
  const rows=all.filter(row=>row && !row.voided && !row.deleted && !row.deletedAt && !row._synthetic && !isSyntheticEvent(row)).sort((a,b)=>a.startMin-b.startMin);
  if (rows.some((row,i)=>!row.id || !statuses.has(row.status) ||
      !Number.isInteger(row.startMin) || !Number.isInteger(row.endMin) ||
      row.startMin<0 || row.endMin<=row.startMin || row.endMin>1440 ||
      (i>0 && rows[i-1].endMin>row.startMin)) || new Set(rows.map(row=>row.id)).size!==rows.length) return null;
  return rows;
}
export function getOpenDutyAnchor(state) {
  const driving=state.currentStatus==='D';
  const token=driving ? state.manualDrivingSession : state.liveNonDrivingDuty;
  if (!token?.eventId || (token.driverId && token.driverId!==person(state)) || token.status!==state.currentStatus ||
      !statuses.has(token.status) || state.gpsTrip?.status==='active' || (driving && token.active!==true)) return null;
  const day=driving?token.startDay:token.day;
  if (!Number.isFinite(dayNumber(day))) return null;
  // Pre-upgrade markers had no driver ID. An event with the same identity
  // in a second book is ambiguous and cannot establish ownership.
  if (!token.driverId && Object.entries(state.teamLogbooksByDriverId || {}).some(([driver,book]) =>
    driver!==person(state) && Array.isArray(book?.eventsByDay?.[day]) &&
    book.eventsByDay[day].some(event => event?.id===token.eventId && !event.deleted && !event.deletedAt && !event.voided))) return null;
  const rows=realRows(state,day);
  const row=rows?.find(event=>event.id===token.eventId);
  if (!row || row.status!==token.status || !sources.has(row.source) || row.paperLogEndV110315) return null;
  return {token,day,rows,row,driving};
}
function rolloverRow(previous,token,driverId,day,fromDay,endMin) {
  const root=token.rootEventId || token.eventId;
  // Do not copy trip mileage, odometer, fuel, inspection, document or GPS
  // fields into a new civil day. The location is the last reported origin.
  return {id:'duty_cont_'+driverId+'_'+root+'_'+day,status:previous.status,startMin:0,endMin,
    ...(previous.specialMode ? {specialMode:previous.specialMode} : {}),
    city:previous.city || '',state:previous.state || '',locationSource:'prior_status',
    note:labels[previous.status],source:previous.status==='D' ? 'manual_drive_midnight_continuation' : 'live_duty_continuation',
    crossMidnightFromDay:fromDay,crossMidnightFromEventId:previous.id,crossMidnightContinuation:true};
}

// Only an explicit open cursor can advance the driver's clock. The latest
// status text, the graph, a blank day, or a route alone never supplies one.
export function advanceOpenDuty(state, {today,minute}) {
  const last=dayNumber(today);
  if (!Number.isFinite(last) || !Number.isInteger(minute) || minute<0 || minute>=1440) return state;
  const anchor=getOpenDutyAnchor(state);
  if (!anchor || anchor.day>today) return state;
  const {token,driving}=anchor, first=dayNumber(anchor.day), driverId=person(state);
  let events=state.eventsByDay, certification=state.certifyStatus || {}, pointerDay=anchor.day, pointer=anchor.row;
  let ended=false;
  const replaceRows=(day,rows)=>{
    if(events===state.eventsByDay) events={...events};
    events[day]=rows;
    if(!certification[day]){
      if(certification===state.certifyStatus || !state.certifyStatus) certification={...certification};
      certification[day]=day===today?'Active day / Not certified yet':'Needs signature';
    }
  };
  for(let n=first;n<=last;n++){
    const day=keyFor(n), cutoff=day===today?minute:1440;
    if(n>first && cutoff===0) break;
    const signed=signatureGuards(state,day);
    const rows=n===first?anchor.rows:realRows(state,day);
    if(!rows || (signed && (n!==first || !trustedSignedEnd(state,day,pointer)))) break;
    let next;
    if(n===first){
      next=rows[rows.indexOf(pointer)+1];
      const end=Math.min(cutoff,next?.startMin ?? 1440);
      if(end>pointer.endMin && !signed){
        const updated={...pointer,endMin:end};
        replaceRows(day,events[day].map(row=>row===pointer?updated:row));
        pointer=updated;
      }
    } else {
      next=rows[0];
      const end=Math.min(cutoff,next?.startMin ?? 1440);
      if(end>0){
        const bridge=rolloverRow(pointer,token,driverId,day,pointerDay,end);
        if((events[day] || []).some(row=>row?.id===bridge.id)) break;
        replaceRows(day,[bridge,...(events[day] || [])]);
        pointer=bridge;pointerDay=day;
      }
    }
    if(next && next.startMin<=cutoff) {ended=true;break;}
  }
  if(events===state.eventsByDay && pointerDay===anchor.day && !ended) return state;
  const revised={...token,eventId:pointer.id,driverId,rootEventId:token.rootEventId || token.eventId};
  const session=driving
    ? {manualDrivingSession:{...revised,startDay:pointerDay,active:!ended}}
    : {liveNonDrivingDuty:ended?null:{...revised,day:pointerDay}};
  return {...state,...session,eventsByDay:events,certifyStatus:certification,
    ...(driving && state.activeDay===anchor.day && state.view==='driveMode' ? {activeDay:pointerDay} : {})};
}

// At 00:00 there is no elapsed minute for a new row. Preserve the confirmed
// driving cursor across the legacy normalizer until a minute can be recorded.
export function retainOpenDrivingAtMidnight(source,result,{today,minute}) {
  if(minute!==0 || source.currentStatus!=='D' || result.currentStatus==='D') return result;
  const anchor=getOpenDutyAnchor(source);
  if(!anchor || dayNumber(anchor.day)!==dayNumber(today)-1 || anchor.row.endMin!==1440 ||
    realRows(result,today)?.length!==0 || signatureGuards(result,today) ||
    (signatureGuards(source,anchor.day) && !trustedSignedEnd(source,anchor.day,anchor.row))) return result;
  return {...result,currentStatus:'D',currentReason:source.currentReason,manualDrivingSession:source.manualDrivingSession};
}
