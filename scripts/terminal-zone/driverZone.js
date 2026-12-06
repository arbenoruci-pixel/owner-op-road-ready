import {
  getHomeTerminalTimeZone, homeTerminalDayKey, homeTerminalMinute,
  isValidTimeZone, timeZoneDisplayName, timeZoneShortLabel,
} from './homeTerminalTime.js';
import {activeDutyDriver} from '../timeline/liveDutyOwnership.js';
import {getOpenDutyAnchor} from '../timeline/openDutyContinuity.js';
import {isSyntheticEvent} from '../compliance/rawRodsChecks.js';

function driverChoice(state) {
  return state.driverTerminalZones?.[activeDutyDriver(state)];
}

export function preferredZone(state) {
  const choice = driverChoice(state);
  return choice?.pending || choice?.zone || getHomeTerminalTimeZone(state);
}

function canSwitch(state, from, to, now) {
  if (from === to) return true;
  const day = homeTerminalDayKey(now, from);
  if (day !== homeTerminalDayKey(now, to) || state.currentStatus === 'D' ||
      state.gpsTrip?.status === 'active' || state.manualDrivingSession?.active ||
      state.signatureByDay?.[day]?.signed || ['Certified','Needs Recertification'].includes(state.certifyStatus?.[day])) return false;
  // A clock change must never cut a live interval, add an hour of work or
  // put the next status before a saved endpoint. A clean new day can use the
  // new clock before ordinary midnight continuity starts its first row.
  const anchor = getOpenDutyAnchor(state);
  if (anchor && (anchor.day >= day || anchor.row.status === 'ON')) return false;
  const cutoff = homeTerminalMinute(now, to);
  return (state.eventsByDay?.[day] || []).every(row =>
    !row || row.voided || row.deleted || row.deletedAt || isSyntheticEvent(row) ||
    (Number.isInteger(row.endMin) && row.endMin <= cutoff));
}

function applyZone(state, zone, now) {
  if (state.homeTerminalTimeZone === zone && state.settings?.homeTerminalTimeZone === zone &&
      state.homeTerminalTimeZoneLabel === timeZoneDisplayName(zone)) return state;
  const fields = {
    homeTerminalTimeZone:zone,
    homeTerminalTimeZoneLabel:timeZoneDisplayName(zone),
    homeTerminalTimeZoneShort:timeZoneShortLabel(zone, now),
  };
  return {...state, ...fields, settings:{...state.settings, ...fields}};
}

export function chooseDriverZone(state, zone, now = new Date()) {
  if (typeof zone !== 'string' || !isValidTimeZone(zone)) return state;
  zone = zone.trim();
  const driver = activeDutyDriver(state);
  const current = getHomeTerminalTimeZone(state);
  const choice = canSwitch(state, current, zone, now)
    ? {zone}
    : {zone:current, pending:zone, after:homeTerminalDayKey(now, current)};
  const next = {
    ...state,
    // Legacy team books shared one setting. Retain it for drivers who have
    // yet to make a choice, even when another driver changes theirs.
    originalTerminalZone:state.originalTerminalZone || current,
    driverTerminalZones:{...state.driverTerminalZones, [driver]:choice},
  };
  return applyZone(next, choice.zone, now);
}

export function resolveDriverZone(state, now = new Date()) {
  const choice = driverChoice(state);
  const zone = choice?.zone || state.originalTerminalZone;
  if (!zone || !isValidTimeZone(zone)) return state;
  const current = applyZone(state, zone, now);
  if (choice?.pending && homeTerminalDayKey(now, zone) > choice.after &&
      isValidTimeZone(choice.pending) && canSwitch(current, zone, choice.pending, now)) {
    return chooseDriverZone(current, choice.pending, now);
  }
  return current;
}

// Only an explicit account request can override a legacy phone setting.
// A selection already made on the phone always wins, including a cancellation.
export function applyAccountZone(state, account, uid, now = new Date()) {
  const request = account?.profile?.terminalZoneRequest;
  if (!uid || account?.user_id !== uid || request?.version !== 1 ||
      request.driverId !== activeDutyDriver(state) || driverChoice(state) ||
      request.from !== getHomeTerminalTimeZone(state) || request.to !== account.home_timezone) return state;
  return chooseDriverZone(state, request.to, now);
}
