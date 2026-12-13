import {project,portal,rpc,clientId,mailbox} from '../_shared/operator-outlook.js';
import {brokerScope,validLoadNumber,createBrokerMailbox,officeMailbox} from '../_shared/broker-mail-match.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';
import {routingEvents} from '../_shared/broker-thread.js';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const cors={'Access-Control-Allow-Origin':portal,'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'no-store'};
const reply=(value,status=200)=>Response.json(value,{status,headers:cors});
async function access(call,deps,selector){
  const get=()=>call('rr_broker_watch_grant',selector);
  const grant=await get();
  if(grant?.sender!==officeMailbox||!grant.subject||!grant.refresh||!grant.revision)throw Error('broker_connection');
  const secret=deps.getEnv('RR_OPERATOR_MAIL_CLIENT_SECRET');if(!secret)throw Error('configuration');
  const res=await deps.request('https://login.microsoftonline.com/consumers/oauth2/v2.0/token',{method:'POST',redirect:'error',body:new URLSearchParams({
    client_id:clientId,client_secret:secret,grant_type:'refresh_token',refresh_token:grant.refresh,
    scope:'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite'
  })});
  if(!res.ok)throw Error('broker_connection');
  const token=await res.json();
  if(typeof token.access_token!=='string'||!token.access_token||
    (typeof token.scope==='string'&&!token.scope.toLowerCase().split(/\s+/).some(s=>/^(?:https:\/\/graph\.microsoft\.com\/)?mail\.read(?:write)?$/.test(s))))throw Error('broker_connection');
  const me=await mailbox(token.access_token,deps.request);
  if(me.id!==grant.subject||![me.mail,me.userPrincipalName].some(x=>x?.toLowerCase()===officeMailbox))throw Error('broker_connection');
  if(token.refresh_token&&token.refresh_token!==grant.refresh){
    const saved=await call('rr_operator_mail_save',{p_sender:officeMailbox,p_subject:grant.subject,p_refresh:token.refresh_token,p_revision:grant.revision});
    if(!saved){const current=await get();if(current?.sender!==officeMailbox||current.subject!==grant.subject||!current.refresh||current.revision===grant.revision)throw Error('broker_connection');}
  }
  return token.access_token;
}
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
      const token=await access(call,deps,{p_actor:null,p_lease:lease});
      const adapter=createBrokerMailbox({token,request:deps.request});
      const matches=await adapter.recent(new Date(job.from).toISOString(),new Date(job.through).toISOString(),job.loads);
      if(await call('rr_broker_watch_finish',{p_lease:lease,p_matches:matches,p_error:null})!==true)throw Error('finish_unverified');
      return new Response(null,{status:204});
    }
    if(req.headers.get('origin')&&req.headers.get('origin')!==portal)return reply({error:'Open MyLoad'},403);
    const routing=['thread-options','thread-save'].includes(input?.action);
    if(routing?!uuid.test(input.loadId||''):(input?.action!=='requirements'||!validLoadNumber(input.loadNumber)||!brokerScope(input.brokerEmail)))return reply({error:'Check the load number and broker email'},400);
    const authorization=req.headers.get('authorization')||'',anon=deps.getEnv('SUPABASE_ANON_KEY');
    if(!anon||!/^Bearer [^\s,]{1,8192}$/i.test(authorization))return reply({error:'Sign in to Company Control'},401);
    const response=await deps.request(project+'/auth/v1/user',{headers:{apikey:anon,Authorization:authorization}});
    if(!response.ok)return reply({error:'Sign in to Company Control'},401);
    const user=await response.json();
    if(!uuid.test(user.id||'')||!user.email_confirmed_at||user.email?.toLowerCase()!==officeMailbox)return reply({error:'Office owner required'},403);
    if(routing){
      const ctx=await call('rr_broker_mail_route_context',{p_actor:user.id,p_load_id:input.loadId});
      if(!ctx||!validLoadNumber(ctx.loadNumber)||!brokerScope(ctx.brokerEmail))return reply({error:'Current assigned broker could not be verified'},409);
      if(input.action==='thread-save'){
        if(!input.choices||Object.keys(input.choices).length!==routingEvents.length||
          !routingEvents.every(e=>Object.hasOwn(input.choices,e)))return reply({error:'Select the routing for each event'},400);
        const settings={},cache=new Map();
        let adapter;
        for(const event of routingEvents){
          const choice=input.choices[event];
          if(choice?.mode==='broker'){settings[event]={mode:'broker'};continue;}
          if(choice?.mode!=='thread')return reply({error:'Choose Broker only or a reviewed email thread'},400);
          adapter??=createBrokerMailbox({token:await access(call,deps,{p_actor:user.id,p_lease:null}),request:deps.request});
          const key=choice.messageId+'\0'+choice.key;
          if(!cache.has(key))cache.set(key,await adapter.thread(choice.messageId,ctx.loadNumber,ctx.brokerEmail,choice.key));
          settings[event]={mode:'thread',thread:cache.get(key)};
        }
        const saved=await call('rr_broker_mail_routes_save',{p_actor:user.id,p_load_id:input.loadId,p_broker:ctx.brokerEmail,p_number:ctx.loadNumber,
          p_expected:input.expected??null,p_settings:settings});
        return saved?reply({saved:true,revision:saved}):reply({error:'Load or routing changed. Reopen and review.'},409);
      }
      const token=await access(call,deps,{p_actor:user.id,p_lease:null});
      return reply(await createBrokerMailbox({token,request:deps.request}).threadOptions(ctx.loadNumber,ctx.brokerEmail));
    }
    const token=await access(call,deps,{p_actor:user.id,p_lease:null});
    const adapter=createBrokerMailbox({token,request:deps.request});
    return reply(await adapter.requirements(input.loadNumber,input.brokerEmail));
  }catch(error){
    if(lease){const reason=/^[a-z0-9_]{1,60}$/.test(error.message)?error.message:'broker_watch_error';
      try{await call('rr_broker_watch_finish',{p_lease:lease,p_matches:[],p_error:reason});}catch{}}
    return reply({error:'Broker email check unavailable. Check the original Outlook thread.'},503);
  }
}
