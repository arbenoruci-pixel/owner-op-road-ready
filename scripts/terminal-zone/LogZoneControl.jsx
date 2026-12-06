import React from 'react';
import {preferredZone} from '../../core/time/driverZone.js';
import {isValidTimeZone, timeZoneShortLabel} from '../../core/time/homeTerminalTime.js';
import {timeLabel} from '../utils/time.js';

function city(zone) {
  return zone.split('/').at(-1).replaceAll('_', ' ');
}

function signedTimeLabel(signature, day, currentZone) {
  if (!signature?.signed) return '';
  const snapshot = signature.certifiedContent;
  if (snapshot?.day && snapshot.day !== day) return '';
  const zone = snapshot?.homeTimezone || signature.certificationContext?.homeTimezone;
  if (!zone || zone === currentZone || !isValidTimeZone(zone)) return '';
  const date = new Date(day + 'T12:00:00Z');
  return 'Signed times · ' + city(zone) + ' · ' + timeZoneShortLabel(zone, date);
}

export default function LogZoneControl({state, clock, day, onTimeZone}) {
  const {timeZone, at, minute} = clock;
  const preferred = preferredZone(state);
  const signed = day ? signedTimeLabel(state.signatureByDay?.[day], day, timeZone) : '';
  const scheduled = preferred !== timeZone ? 'Pending · ' + city(preferred) + ' · Next available log day' : '';
  const current = 'Log time · ' + city(timeZone) + ' · ' + timeLabel(minute) + ' ' + timeZoneShortLabel(timeZone, at);
  return (
    <button type="button" className="rr-log-zone" onClick={onTimeZone}
      aria-label={['Change log time zone', current, scheduled, signed].filter(Boolean).join('. ')}>
      <span>
        <b>{current}</b>
        {scheduled && <small className="rr-zone-scheduled">{scheduled}</small>}
        {signed && <small>{signed}</small>}
      </span>
      <strong>Change ›</strong>
    </button>
  );
}
