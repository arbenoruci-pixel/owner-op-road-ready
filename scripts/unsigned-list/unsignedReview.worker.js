import {HOME_TERMINAL_TIMEZONE_STORAGE_KEY} from '../../core/time/homeTerminalTime.js';
import {reviewSignatureAction, reviewUnsignedRow} from './unsignedReviewLogic.js';

let state, timeZone;
const SystemDate = Date;

// The existing log checks read the phone's saved terminal zone and the clock
// in several modules. Supply their read-only inputs from the triggering tap.
// The worker has no access to the page, its storage, or any signing callback.
globalThis.window = Object.freeze({localStorage:Object.freeze({
  getItem(key) { return key === HOME_TERMINAL_TIMEZONE_STORAGE_KEY ? timeZone : null; },
})});

self.onmessage = ({data}) => {
  const {id, kind, observedAt} = data;
  try {
    if (!Number.isFinite(observedAt) || !data.timeZone) throw Error('Missing review time.');
    timeZone = data.timeZone;
    if (Object.hasOwn(data, 'state')) state = data.state;
    if (!state) throw Error('Missing logbook for review.');
    globalThis.Date = class ReviewDate extends SystemDate {
      constructor(...args) { super(...(args.length ? args : [observedAt])); }
      static now() { return observedAt; }
    };
    const value = kind === 'row' ? reviewUnsignedRow(state, data.day)
      : reviewSignatureAction(state, data.days, data.batch);
    self.postMessage({id, value});
  } catch (error) {
    self.postMessage({id, error:error?.message || 'Could not review the selected log.'});
  } finally {
    globalThis.Date = SystemDate;
  }
};
