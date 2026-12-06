import {displayEventsForDayFromState} from '../../core/timeline/displayTimeline.js';
import {materializeCarriedDayForCertificationV11026} from './continuityV11026.js';
import {dayDurationMinutes, logSignState, signBlockMessage, signConfirmMessage, signingWarnings} from './signing.js';

export function reviewUnsignedRow(state, day) {
  const events = displayEventsForDayFromState(state.eventsByDay || {}, day, {nowMinute:1440});
  return {
    durationMinutes:dayDurationMinutes(events),
    label:logSignState(state, day).label,
    count:signingWarnings(state, day).length,
  };
}

export function reviewSignatureAction(state, days, batch) {
  if (!Array.isArray(days) || !days.length || (!batch && days.length !== 1)) {
    throw Error('Choose the log day to review.');
  }
  const selected = [...new Set(days)];
  if (selected.some(day => typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))) {
    throw Error('A valid log day is required.');
  }
  const prepared = selected.reduce(
    (draft, day) => materializeCarriedDayForCertificationV11026(draft, day), state
  );
  if (!batch) {
    const blockMessage = signBlockMessage(prepared, selected[0]);
    return {blockMessage, confirmMessage:blockMessage ? '' : signConfirmMessage(prepared, selected[0])};
  }
  const blocked = [], warnings = [];
  for (const day of selected) {
    const message = signBlockMessage(prepared, day);
    if (message) blocked.push(day + ':\n' + message);
  }
  if (blocked.length) return {blockMessage:blocked.join('\n\n'), confirmMessage:''};
  for (const day of selected) {
    const message = signConfirmMessage(prepared, day);
    if (message) warnings.push(day + ': ' + message.replace('Review before signing this log:', '').trim());
  }
  return {blockMessage:'', confirmMessage:warnings.length ? 'Review before signing listed logs:\n\n' + warnings.join('\n\n') : ''};
}
