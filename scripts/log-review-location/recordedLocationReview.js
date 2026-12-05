import {isRecordedDutyRow} from '../timeline/coverageGuard.js';
import {activeDutyDriver} from '../timeline/liveDutyOwnership.js';
import {timeLabel} from '../../shared/utils/time.js';

const labels = {OFF:'Off Duty', SB:'Sleeper', D:'Driving', ON:'On Duty'};
const dateFormat = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const dateMinute = day => Date.parse(day+'T00:00:00Z') / 60000;

function missingParts(row) {
  const city = String(row.city ?? '').trim();
  const state = String(row.state ?? '').trim();
  return [!city || city.toUpperCase() === 'GPS' ? 'city' : null,
    !state || state.toUpperCase() === 'UNK' ? 'state' : null].filter(Boolean);
}
function belongs(row, driver) {
  return isRecordedDutyRow(row) && (!row.driverId || row.driverId === driver) && Object.hasOwn(labels,row.status);
}

function isExactGapInsert(state, day, row, driver) {
  const request=row.manualCorrectionRequest;
  if (row.source!=='coverage_fix_wizard' || row.driverId!==driver || !row.paperLogEndV110315 ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(request || '') ||
      row.id!=='manual_duty_'+request || row.city!=='' || row.state!=='' || row.status==='D') return false;
  const history=state.logbookEditHistoryByDay?.[day];
  if (!Array.isArray(history)) return false;
  const receipts=history.filter(change=>change?.manualCorrectionRequest===request);
  if (receipts.length!==1) return false;
  const [receipt]=receipts;
  if (receipt.kind!=='insert' || receipt.source!=='authorized_manual_correction' ||
      receipt.targetId!==row.id || !Array.isArray(receipt.afterEvents)) return false;
  const snapshots=receipt.afterEvents.filter(item=>item?.id===row.id);
  if (snapshots.length!==1 || !['driverId','source','status','startMin','endMin','previousEventId',
      'previousEventDay','manualCorrectionRequest'].every(key=>snapshots[0][key]===row[key])) return false;
  return Object.values(state.eventsByDay || {}).every(rows=>!Array.isArray(rows) ||
    rows.every(item=>item===row || !isRecordedDutyRow(item) ||
      (item.manualCorrectionRequest!==request && item.id!==row.id)));
}

// A confirmed continuation intentionally stores duty time without creating a
// new location. Check the source row so a later genuine change still surfaces.
function isPureContinuation(state, day, row, driver) {
  const books=state.eventsByDay;
  const exact=isExactGapInsert(state,day,row,driver);
  if ((!exact && row.source!=='driver_confirmed_duty_continuation') || !row.previousEventId ||
      !row.previousEventDay || row.previousEventDay>day) return false;
  const originRows=books[row.previousEventDay] || [];
  const origins=originRows.filter(item=>belongs(item,driver) && item.id===row.previousEventId);
  if (origins.length!==1 || origins[0].status!==row.status) return false;
  const origin=origins[0];
  const from=dateMinute(row.previousEventDay)+origin.endMin;
  const to=dateMinute(day)+row.startMin;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from>to || to-from>1440) return false;
  if (exact && (row.previousEventDay===day ? from!==to :
      row.startMin!==0 || dateMinute(day)-dateMinute(row.previousEventDay)!==1440)) return false;
  return ![...new Set([row.previousEventDay,day])].some(key=>(books[key]||[]).some(item=>
    belongs(item,driver) && item!==row && item!==origin && (exact || item.status!==row.status) &&
    dateMinute(key)+item.endMin>from && dateMinute(key)+item.startMin<to));
}

// Use the same calendar-minute review window as the HOS panel, but read only
// stored duty rows. Projected gaps or carry lines have no editable location.
export function locationWarnings(state, clock) {
  const day = state.activeDay, driver = activeDutyDriver(state);
  if (!day || day>clock.day) return [];
  const end = dateMinute(day)+(day===clock.day?clock.minute:1440);
  const start = end-21*1440;
  const warnings=[];
  for (const [recordDay, rows] of Object.entries(state.eventsByDay || {})) {
    if (!Array.isArray(rows) || recordDay>day) continue;
    const base=dateMinute(recordDay);
    if (!Number.isFinite(base) || base+1440<=start || base>=end) continue;
    for (const row of rows) {
      if (!belongs(row,driver) || !Number.isInteger(row.startMin) || !Number.isInteger(row.endMin) ||
          row.startMin<0 || row.endMin<=row.startMin || row.endMin>1440 ||
          base+row.startMin>=end || base+row.endMin<=start) continue;
      const fields=missingParts(row);
      if (!fields.length || isPureContinuation(state,recordDay,row,driver)) continue;
      const target = {type:'missingLocation',originDay:day,driver,day:recordDay,eventId:row.id,
        status:row.status,startMin:row.startMin,endMin:row.endMin,fields,
        canEdit:Boolean(row.id) && rows.filter(item=>item?.id===row.id).length===1};
      const text = dateFormat.format(new Date(base*60000))+' · '+labels[row.status]+' · '+
        timeLabel(row.startMin)+'–'+timeLabel(row.endMin)+' · Missing '+fields.join(' and ');
      warnings.push({severity:'medium',text,locationTarget:target});
    }
  }
  return warnings.sort((a,b)=>a.locationTarget.day.localeCompare(b.locationTarget.day) ||
    a.locationTarget.startMin-b.locationTarget.startMin);
}

// Recheck the exact dated row against the active book when Show is tapped.
export function openRecordedLocation(state, target) {
  if (!target || target.driver!==activeDutyDriver(state) || state.activeDay!==target.originDay || state.sheet) return state;
  const rows=state.eventsByDay?.[target.day] || [];
  const row=rows.find(item=>belongs(item,target.driver) && item.id===target.eventId &&
    item.status===target.status && item.startMin===target.startMin && item.endMin===target.endMin);
  if (!row) return state;
  const fields=missingParts(row);
  if (!fields.length || isPureContinuation(state,target.day,row,target.driver)) return state;
  const navigation={...state,activeDay:target.day,view:'day',selectMode:false,selectedIds:[],
    selectedEventId:null,sheet:null,roadGuardTabRequest:{tab:'log',at:Date.now()}};
  if (!target.canEdit || !row.id || rows.filter(item=>item?.id===row.id).length!==1) return navigation;
  return {...navigation,selectedEventId:row.id,
    sheet:{type:'edit',id:row.id,reviewLocation:{day:target.day,driver:target.driver,eventId:row.id,fields}}};
}
