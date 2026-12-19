import {dispatchBrokerHold} from '../_shared/broker-hold.js';
import {project,portal,rpc} from '../_shared/operator-outlook.js';
import {brokerScope,validLoadNumber,createBrokerMailbox,officeMailbox} from '../_shared/broker-mail-match.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';
import {brokerWatchAccess as access} from '../_shared/broker-watch-access.js';
import {refreshBrokerThread} from '../_shared/broker-thread-route.js';
import {createRateMailIntake} from '../_shared/rate-mail-intake.js';
import {analyzeBrokerWatch,revisitBrokerWatch} from '../_shared/broker-operational-worker.js';
import {preparePoWatch} from './pickup-po.js';
import {dispatchDriverRequirements} from '../_shared/broker-driver-auto.js';
import {dispatchProactiveOperations} from '../_shared/proactive-operations.js';
import {runIntakeLearning} from '../_shared/intake-learning.js';
import {runAutoRateImport} from '../_shared/rate-auto-import.js';
import {dispatchOpsOffice} from '../_shared/operations-office-alert.js';
import {runAutomaticInvoices} from '../_shared/automatic-invoice.js';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const cors={'Access-Control-Allow-Origin':portal,'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'no-store'};
const reply=(value,status=200)=>Response.json(value,{status,headers:cors});
export async function handleBrokerWatch(req,deps){
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(req.method!=='POST')return reply({error:'Method not allowed'},405);
  if(deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project||!deps.getEnv('SUPABASE_SERVICE_ROLE_KEY'))return reply({error:'Broker Watch unavailable'},503);
  let input;
  try{input=JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,14000)));}catch{return reply({error:'Invalid request'},400);}
  const call=(name,args)=>rpc(name,args,deps);
  let lease;
  try{
    if(input&&Object.keys(input).length===1&&/^[a-f0-9]{64}$/.test(input.ticket||'')){
      const job=await call('rr_broker_watch_claim',{p_ticket:input.ticket});
      if(!job||!uuid.test(job.lease||''))return reply({error:'Not authorized'},403);
      lease=job.lease;
      if(!Array.isArray(job.loads)||job.loads.length>60||!Number.isFinite(Date.parse(job.from))||!Number.isFinite(Date.parse(job.through)))throw Error('load_coverage');
      try{await dispatchBrokerHold(call,deps);}catch{/* Durable owner card remains visible. */}
      const token=await access(call,deps,{p_actor:null,p_lease:lease});
      const adapter=createBrokerMailbox({token,request:deps.request});
      const from=new Date(job.from).toISOString();
      const rateFrom=Number.isFinite(Date.parse(job.rateFrom))?new Date(job.rateFrom).toISOString():from;
      const checks=await preparePoWatch(call,lease,job.loads).catch(()=>null);
      const scan=await adapter.recentScan(rateFrom<from?rateFrom:from,new Date(job.through).toISOString(),job.loads,checks?.observe);
      const matches=scan.matches.filter(m=>Date.parse(m.receivedAt)>=Date.parse(from));
      const rateMessages=scan.rateMessages.filter(m=>Date.parse(m.receivedAt)>=Date.parse(rateFrom));
      // Register locators first so even transient attachment errors cannot lose a candidate.
      for(let i=0;i<rateMessages.length;i+=100){
        if(await call('rr_rate_mail_discover',{p_lease:lease,p_messages:rateMessages.slice(i,i+100)})!==true)throw Error('rate_intake_discovery');
      }
      if(!rateMessages.length&&await call('rr_rate_mail_discover',{p_lease:lease,p_messages:[]})!==true)throw Error('rate_intake_discovery');
      // Prepare routes for new loads and changed broker threads using this same
      // mailbox session. Bounded to four searches per scheduled wake.
      try{
        const targets=await call('rr_broker_mail_route_refresh_targets',{p_lease:lease,
          p_changed_load_ids:[...new Set(matches.filter(m=>m.senderMatched).map(m=>m.loadId))]});
        if(Array.isArray(targets))for(const target of targets.slice(0,4))await refreshBrokerThread(call,adapter,target);
      }catch{/* Keep normal email discovery available if the routing cache cannot be refreshed. */}
      // Four bounded attachment-metadata lookups. The separate learned intake
      // may hash at most two small PDFs; no OCR or paid inference for preflight.
      const intake=createRateMailIntake({token,request:deps.request});
      const pending=await call('rr_rate_mail_pending',{p_lease:lease});
      if(!Array.isArray(pending))throw Error('rate_intake_queue');
      for(const item of pending.slice(0,4)){
        let files=[],error=null;
        try{files=await intake.list(item);}
        catch(e){error=/^[a-z0-9_]{1,60}$/.test(e.message)?e.message:'rate_mail_unavailable';}
        if(await call('rr_rate_mail_record_files',{p_lease:lease,p_message_id:item.messageId,p_files:files,p_error:error})!==true)throw Error('rate_intake_record');
      }
      try {
        // Independent of AI review. Queue only fixed, internal driver instructions.
        if(checks)await checks.finish(adapter);
        // Current verified broker messages are processed even when MyLoad is closed.
        // Failed analysis must not advance the mailbox cursor or hide a pending task.
        await analyzeBrokerWatch({call,lease,matches,adapter,request:deps.request,portal});
        try{await revisitBrokerWatch({call,lease,request:deps.request,portal});}catch{/* Evidence already preserved; review remains available. */}
        // Owner opt-in is enforced in the database. This sends only to the assigned driver.
        try{await dispatchDriverRequirements({call,lease,request:deps.request});}catch{/* Mail failures stay isolated from the mailbox cursor. */}
        // Proactive notices reuse the same verified owner mailbox lease. No paid inference.
        try{await dispatchProactiveOperations({call,lease,request:deps.request,brokerMailbox:adapter});}catch{/* Keep original evidence and durable mail state; never retry an uncertain send. */}
        // The separate office-only opt-in is enforced by the durable claim RPC.
        try{await dispatchOpsOffice({call,lease,request:deps.request});}catch{/* Do not block broker evidence or retry an uncertain send. */}
      } finally {
        // Independent mailbox cursor. Even an unavailable broker analysis
        // service must not interrupt deterministic FirstLine checks.
        await runIntakeLearning({call,lease,adapter,intake});
        // One new original per wake. Import failures leave it available to the office.
        try{await runAutoRateImport({call,lease,intake,adapter,request:deps.aiRequest||deps.request});}catch{/* The mailbox cursor is independent. */}
      }
      // Future-only owner consent and exact reviewed billing evidence are
      // rechecked by the queue. Unknown submissions are never repeated.
      try{await runAutomaticInvoices({call,lease,request:deps.request});}catch{/* Invoice holds remain visible without blocking broker evidence. */}
      if(await call('rr_broker_watch_finish',{p_lease:lease,p_matches:matches,p_error:null})!==true)throw Error('finish_unverified');
      return new Response(null,{status:204});
    }
    if(req.headers.get('origin')&&req.headers.get('origin')!==portal)return reply({error:'Open MyLoad'},403);
    const ratePdf=input?.action==='rate-pdf';
    if(ratePdf?!uuid.test(input.fileId||''):(input?.action!=='requirements'||!validLoadNumber(input.loadNumber)||!brokerScope(input.brokerEmail)))return reply({error:'Check the selected file or load identity'},400);
    const authorization=req.headers.get('authorization')||'',anon=deps.getEnv('SUPABASE_ANON_KEY');
    if(!anon||!/^Bearer [^\s,]{1,8192}$/i.test(authorization))return reply({error:'Sign in to Company Control'},401);
    const response=await deps.request(project+'/auth/v1/user',{headers:{apikey:anon,Authorization:authorization}});
    if(!response.ok)return reply({error:'Sign in to Company Control'},401);
    const user=await response.json();
    if(!uuid.test(user.id||'')||!user.email_confirmed_at||user.email?.toLowerCase()!==officeMailbox)return reply({error:'Office owner required'},403);
    const token=await access(call,deps,{p_actor:user.id,p_lease:null});
    if(ratePdf){
      const file=await call('rr_rate_mail_file_context',{p_actor:user.id,p_id:input.fileId});
      if(!file||file.status!=='pending')return reply({error:'Original is unavailable or already filed'},409);
      const {bytes,hash}=await createRateMailIntake({token,request:deps.request}).read(file);
      const result=await call('rr_rate_mail_digest',{p_actor:user.id,p_id:input.fileId,p_sha:hash});
      if(result?.status==='filed')return reply({alreadyFiled:true,loadNumber:result.loadNumber});
      if(result?.status==='ambiguous')return reply({error:'This PDF matches more than one record or a non-current load. Review its original load association.'},409);
      if(result?.status!=='pending')return reply({error:'Original changed. Review it in Outlook.'},409);
      return new Response(bytes,{status:200,headers:{...cors,'Content-Type':'application/octet-stream',
        'Access-Control-Expose-Headers':'X-MyLoad-Rate-SHA256','X-MyLoad-Rate-SHA256':hash}});
    }
    const adapter=createBrokerMailbox({token,request:deps.request});
    const {routeCandidate,...requirements}=await adapter.requirements(input.loadNumber,input.brokerEmail,{includeRoute:true});
    // The same authenticated Graph header read supplies exact-load routing.
    // No AI call, no body-address mining, and no cross-load recipient copying.
    let routeSaved=false;
    if(routeCandidate)try{
      routeSaved=await call('rr_stage_broker_import_route',{p_actor:user.id,p_load_number:input.loadNumber,
        p_broker:input.brokerEmail.toLowerCase(),p_thread:routeCandidate.thread||null,p_reason:routeCandidate.reason||null})===true;
    }catch{/* Import remains available; the scheduled monitor resolves the route later. */}
    return reply({...requirements,brokerRouting:{status:routeSaved?(routeCandidate.mode==='thread'?'verified':'review'):'pending',
      ...(routeSaved&&routeCandidate.mode==='thread'?{to:routeCandidate.thread.to,cc:routeCandidate.thread.cc}:{})}});
  }catch(error){
    if(lease){const reason=/^[a-z0-9_]{1,60}$/.test(error.message)?error.message:'broker_watch_error';
      try{await call('rr_broker_watch_finish',{p_lease:lease,p_matches:[],p_error:reason});}catch{}}
    return reply({error:'Broker email check unavailable. Check the original Outlook thread.'},503);
  }
}
