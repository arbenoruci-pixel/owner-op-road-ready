import {holdForOwner} from './broker-hold.js';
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
  let reason='routing_unavailable';
  try{
    const route=await call('rr_broker_auto_route_context',args);
    if(route?.mode==='held')throw Error('already_held');
    if(route?.mode==='resolve'){
      let adapter=deps.brokerMailbox;
      if(!adapter)try{
        adapter=createBrokerMailbox({token:await brokerWatchAccess(call,deps,{p_actor:route.ownerId,p_lease:null}),request:deps.request});
      }catch{
        reason='mailbox_unavailable';
        await call('rr_broker_mail_route_store',{p_load_id:context.loadId,p_broker:route.brokerEmail,
          p_load_number:route.loadNumber,p_thread:null,p_reason:reason});
        throw Error('broker_lookup_failed');
      }
      const resolved=await refreshBrokerThread(call,adapter,{...route,loadId:context.loadId});
      // Old teams retained for audit must not authorize a new outbound email.
      if(resolved?.mode!=='thread'||!resolved.thread||resolved.thread.source==='confirmed_arrival'){
        reason=resolved?.reason||'no_matching_thread';
        throw Error('no_verified_reply');
      }
    }else if(route?.mode!=='thread'){
      reason=context.startedParts?'previous_part':route?.reason||'no_matching_thread';
      throw Error('no_verified_reply');
    }
    // A multipart continuation uses the exact frozen provider recipients.
    return await routedBrokerMail(call,mail,context);
  }catch(error){
    if(error?.message!=='already_held'){
      try{await holdForOwner(call,deps,context,reason);}
      catch{console.warn('Broker hold notice requires review',context.event,context.jobId);}
    }
    throw Error('broker_mail_held');
  }
}
