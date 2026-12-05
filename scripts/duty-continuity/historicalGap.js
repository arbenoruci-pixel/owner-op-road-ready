// The graph and explicit correction use the same completed-day coverage used by signing.
import { completedDayCoverage } from './recordedCoverage.js';
import { getHomeTerminalTimeZone, homeTerminalDayKey } from '../time/homeTerminalTime.js';

const statuses = new Set(['OFF','SB','D','ON']);
export const gapDriver = state => state.activeDriverId || state.teamDrivers?.[0]?.id || 'driver_primary';

export function confirmedGapRange(block, startText, endText) {
  function minute(text, isEnd) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)) return NaN;
    const [h,m] = text.split(':').map(Number);
    return isEnd && h === 0 && m === 0 ? 1440 : h * 60 + m;
  }
  const startMin=minute(startText,false), endMin=minute(endText,true);
  return block && startMin >= block.startMin && endMin <= block.endMin && startMin < endMin
    ? {startMin,endMin} : null;
}

export function addConfirmedHistoricalGap(state, payload, now = new Date()) {
  const {day, block, status, range, driverId} = payload;
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || day >= homeTerminalDayKey(now, getHomeTerminalTimeZone(state)) ||
      driverId !== gapDriver(state) || !statuses.has(status) || !block || !range ||
      !Number.isInteger(range.startMin) || !Number.isInteger(range.endMin) ||
      range.startMin < block.startMin || range.endMin > block.endMin || range.endMin <= range.startMin) return state;
  const coverage=completedDayCoverage(state,day);
  if (coverage.issues.some(issue => !issue.code.startsWith('missing_recorded_interval_')) ||
      !coverage.gaps.some(gap => gap.startMin === block.startMin && gap.endMin === block.endMin)) return state;
  const rows = state.eventsByDay?.[day] || [];
  const stamp=now.getTime();
  const id='coverage_fix_'+day+'_'+range.startMin+'_'+range.endMin+'_'+stamp;
  const event={id,status,startMin:range.startMin,endMin:range.endMin,city:String(payload.city || '').trim(),
    state:String(payload.state || '').trim().toUpperCase().slice(0,2),note:String(payload.note || '').trim(),
    source:'coverage_fix_wizard',locationSource:'manual',recordedAt:stamp};
  const events=[...rows,event].sort((a,b)=>a.startMin-b.startMin);
  return {...state,activeDay:day,view:'day',selectedEventId:id,sheet:null,
    eventsByDay:{...state.eventsByDay,[day]:events},
    roadGuardTabRequest:{tab:'log',at:stamp,source:'coverage-fix-wizard'}};
}
