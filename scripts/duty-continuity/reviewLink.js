import {getHomeTerminalTimeZone,homeTerminalDayKey} from '../core/time/homeTerminalTime.js';
import {isSyntheticEvent} from '../core/compliance/rawRodsChecks.js';

function dayKey(value) {
  if (typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date=new Date(value+'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===value;
}

export function parseDutyReviewFragment(hash) {
  if (hash==='#review-log-gaps') return 'gaps';
  const match=typeof hash==='string' && /^#review-log=(\d{4}-\d{2}-\d{2})$/.exec(hash);
  return match && match[0]===hash && dayKey(match[1]) ? match[1] : null;
}

// The top-level book belongs to the selected driver; never read another book
// or switch drivers to satisfy an external link.
export function canReviewDuty(state) {
  if (!state) return false;
  const drivers=Array.isArray(state.teamDrivers) ? state.teamDrivers : [];
  const primary=drivers.find(row=>row?.id==='driver_primary')?.id || drivers[0]?.id || 'driver_primary';
  return (state.activeDriverId || drivers[0]?.id || 'driver_primary')===primary;
}

export function openDutyReview(state, destination, now=new Date()) {
  if (!canReviewDuty(state) || state.sheet || state.selectMode) return state;
  if (destination==='gaps') return {...state,view:'dutyGapReview',sheet:null};
  if (!dayKey(destination) || destination>=homeTerminalDayKey(now,getHomeTerminalTimeZone(state))) return state;
  const rows=state.eventsByDay?.[destination];
  if (!Array.isArray(rows) || !rows.some(row=>row && ['OFF','SB','D','ON'].includes(row.status) &&
    !row.deleted && !row.deletedAt && !row.voided && !row._synthetic && !isSyntheticEvent(row))) return state;
  return {...state,view:'day',activeDay:destination,selectedEventId:null,selectedIds:[],
    roadGuardTabRequest:{tab:'log',at:now.getTime(),source:'open-day'}};
}
