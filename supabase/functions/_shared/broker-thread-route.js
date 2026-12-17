import {createBrokerMailbox} from './broker-mail-match.js';
import {brokerWatchAccess} from './broker-watch-access.js';
import {chooseAutomaticThread,routedBrokerMail} from './broker-thread.js';

export async function refreshBrokerThread(call,adapter,context){
  let route;
  try{route=adapter.booking?await adapter.booking(context):chooseAutomaticThread(await adapter.threadOptions(context.loadNumber,context.brokerEmail,context.notBefore));}
  catch{route={mode:'broker',reason:'mailbox_unavailable'};}
  const saved=await call('rr_broker_mail_route_store',{
    p_load_id:context.loadId,p_broker:context.brokerEmail,p_load_number:context.loadNumber,
    p_thread:route.thread||null,p_reason:route.reason||null
  });
  if(saved!==true)throw Error('broker_route_changed');
  return route;
}
export async function automaticBrokerMail(call,mail,context,deps){
  const args={p_load_id:context.loadId,p_job_id:context.jobId,p_event:context.event,
    p_recipient:context.recipient,p_started_parts:context.startedParts||0};
  const route=await call('rr_broker_auto_route_context',args);
  if(!route||!['resolve','broker','thread'].includes(route.mode))throw Error('broker_route_unavailable');
  if(route.mode==='resolve'){
    let adapter;
    try{adapter=createBrokerMailbox({token:await brokerWatchAccess(call,deps,{p_actor:route.ownerId,p_lease:null}),request:deps.request});}
    catch{await call('rr_broker_mail_route_store',{p_load_id:context.loadId,p_broker:route.brokerEmail,p_load_number:route.loadNumber,
      p_thread:null,p_reason:'mailbox_unavailable'}).then(saved=>{if(saved!==true)throw Error('broker_route_changed');});}
    if(adapter)await refreshBrokerThread(call,adapter,{...route,loadId:context.loadId});
  }
  // The server freezes this event's recipient set before provider submission.
  // A retry or multipart send never picks a different team halfway through.
  return routedBrokerMail(call,mail,context);
}
