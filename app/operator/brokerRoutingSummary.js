import {validateThread} from '../../supabase/functions/_shared/broker-thread.js';

// Preview only the saved broker recipients. A send also includes internal
// copies and may refresh the route or use an earlier event snapshot.
export function brokerRoutingSummary(state){
  if(!state?.watchEnabled||state.stale||state.reason||!state.brokerEmail)return null;
  const route=state.settings?.pod;
  const thread=route?.thread;
  if(route?.mode!=='thread'||thread?.source==='confirmed_arrival'||!thread?.messageId||!thread.conversationId)return null;
  try{validateThread(thread);}catch{return null;}
  // The assigned broker is always on To, even if originally listed on Cc.
  const to=[...new Set([state.brokerEmail,...thread.to])];
  const cc=[...new Set(thread.cc)].filter(address=>!to.includes(address));
  return {mode:'thread',subject:thread.subject,to,cc,note:''};
}
