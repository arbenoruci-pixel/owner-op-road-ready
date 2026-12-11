import {requestWithDeadline} from './operatorRequestDeadline.js';

export const START_UNCONFIRMED='Start status is not confirmed. Check start status before trying again.';
export const START_CHECK_UNAVAILABLE='Could not confirm the current load status. Reconnect and check again.';

export async function readLoadStartStatus(checkStatus,{signal,timeoutMs=10000}={}) {
  const state=await requestWithDeadline(checkStatus,{signal,timeoutMs,message:START_CHECK_UNAVAILABLE});
  if(typeof state!=='boolean')throw Error(START_CHECK_UNAVAILABLE);
  return state;
}

// Always verify status first, including after the driver closes and reopens a
// timed-out confirmation. An assigned load never receives a second Start call.
export async function startVerifiedLoad({checkStatus,activate,signal,onStart,timeoutMs=45000,checkTimeoutMs=10000}) {
  if(await readLoadStartStatus(checkStatus,{signal,timeoutMs:checkTimeoutMs}))return true;
  if(signal?.aborted)throw Error(START_UNCONFIRMED);
  onStart?.();
  try {await requestWithDeadline(activate,{signal,timeoutMs,message:START_UNCONFIRMED});}
  catch {throw Error(START_UNCONFIRMED);}
  return true;
}
