import {getHomeTerminalTimeZone, getStoredHomeTerminalTimeZone, homeTerminalDayKey} from '../../core/time/homeTerminalTime.js';

function environmentKey(state, zone, observedAt) {
  const stateZone = getHomeTerminalTimeZone(state);
  const date = new Date(observedAt);
  const today = homeTerminalDayKey(date, zone);
  const stateDay = stateZone === zone ? today : homeTerminalDayKey(date, stateZone);
  return JSON.stringify([zone, today, stateZone, stateDay]);
}

export function unsignedReviewEnvironment(state) {
  return environmentKey(state, getStoredHomeTerminalTimeZone(), Date.now());
}

const cancelled = () => new DOMException('Log review cancelled.', 'AbortError');

export function createUnsignedReviewClient() {
  let worker, sentState, requestId = 0, pending = null, disposed = false;

  function reset(error) {
    worker?.terminate();
    worker = null;
    sentState = null;
    if (pending) {
      const request = pending;
      pending = null;
      request.removeAbort();
      request.reject(error);
    }
  }

  function run(state, task, signal) {
    if (disposed || signal?.aborted) return Promise.reject(cancelled());
    if (pending) reset(cancelled());
    const timeZone = getStoredHomeTerminalTimeZone();
    const observedAt = Date.now();
    const environment = environmentKey(state, timeZone, observedAt);
    const id = ++requestId;
    return new Promise((resolve, reject) => {
      const abort = () => reset(cancelled());
      pending = {id, resolve, reject, environment, observedAt, removeAbort:() => signal?.removeEventListener('abort', abort)};
      signal?.addEventListener('abort', abort, {once:true});
      try {
        if (!worker) {
          const instance = new Worker(new URL('./unsignedReview.worker.js', import.meta.url), {type:'module'});
          worker = instance;
          instance.onerror = instance.onmessageerror = () => {
            if (worker === instance) reset(Error('The background log review could not run.'));
          };
          instance.onmessage = ({data}) => {
            if (worker !== instance || !pending || data?.id !== pending.id) return;
            const request = pending;
            pending = null;
            request.removeAbort();
            if (data.error) request.reject(Error(data.error));
            else if (!data.value) request.reject(Error('The log review returned no result.'));
            else request.resolve({...data.value, environment:request.environment, observedAt:request.observedAt});
          };
        }
        const message = {...task, id, observedAt, timeZone};
        if (sentState !== state) {
          // Wallet originals can be large and are unrelated to log signing.
          // Keep every log day, reference, route and attestation intact.
          const {dotWallet, ...logbook} = state;
          message.state = logbook;
        }
        worker.postMessage(message);
        sentState = state;
      } catch (error) {
        reset(error);
      }
    });
  }

  return {
    reviewDay(state, day, {signal}={}) {
      return run(state, {kind:'row', day}, signal);
    },
    preflight(state, days, {batch=false, signal}={}) {
      return run(state, {kind:'signature', days, batch}, signal);
    },
    cancelReview() { reset(cancelled()); },
    dispose() { disposed = true; reset(cancelled()); },
  };
}

export async function prepareUnsignedSignature(state, days, {batch=false, signal}={}) {
  const client = createUnsignedReviewClient();
  try {
    const result = await client.preflight(state, days, {batch, signal});
    if (typeof result.blockMessage !== 'string' || typeof result.confirmMessage !== 'string') {
      throw Error('Could not verify the selected log.');
    }
    return result;
  } finally {
    client.dispose();
  }
}
