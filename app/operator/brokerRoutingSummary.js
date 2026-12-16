// Preview only the saved broker recipients. A send also includes internal
// copies and may refresh the route or use an earlier event snapshot.
export function brokerRoutingSummary(state){
  if(!state?.watchEnabled||state.stale||!state.brokerEmail)return null;
  const route=state.settings?.pod;
  if(route?.mode==='broker')return {mode:'broker',to:[state.brokerEmail],cc:[],
    note:state.reason?'Only the assigned broker is saved.':''};
  const thread=route?.thread;
  if(route?.mode!=='thread'||!Array.isArray(thread?.to)||!thread.to.length||!Array.isArray(thread.cc))return null;
  // The assigned broker is always on To, even if originally listed on Cc.
  const to=[...new Set([state.brokerEmail,...thread.to])];
  const cc=[...new Set(thread.cc)].filter(address=>!to.includes(address));
  return {mode:'thread',subject:thread.subject,to,cc,
    note:state.reason?'The previously verified conversation is still saved.':''};
}
