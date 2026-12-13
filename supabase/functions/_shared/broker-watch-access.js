import {clientId,mailbox} from './operator-outlook.js';
import {officeMailbox} from './broker-mail-match.js';
export async function brokerWatchAccess(call,deps,selector){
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
