import {portal,project,rpc,sendPilotCode} from '../_shared/operator-outlook.js';
import {ensureInvitedAccount} from '../_shared/operator-account.js';

const id=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reply=(status,body={ok:false})=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
async function readInvite(req) {
  const reader=req.body?.getReader();
  if(!reader)return null;
  const chunks=[];let size=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>2048){await reader.cancel();return null;}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  try {return JSON.parse(await new Blob(chunks).text());} catch{return null;}
}

export async function handleInvite(req,deps) {
  if(req.method!=='POST')return reply(405);
  const auth=req.headers.get('authorization')||'';
  if(!/^Bearer [^\s,]{1,8192}$/i.test(auth))return reply(401);
  if(!req.headers.get('content-type')?.startsWith('application/json'))return reply(415);
  const payload=await readInvite(req);
  const email=typeof payload?.email==='string'?payload.email.trim().toLowerCase():'';
  if(!id.test(payload?.ownerId)||email.length>254||!/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(email))return reply(400);
  const ownerId=payload.ownerId;
  const key=deps.getEnv('SUPABASE_SERVICE_ROLE_KEY'),anon=deps.getEnv('SUPABASE_ANON_KEY');
  if(!anon||!key||deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project)return reply(503);
  try {
    // Only the caller's verified JWT can request or renew this company's pending membership.
    const authorized=await deps.request(project+'/rest/v1/rpc/rr_company_invite_admin',{
      method:'POST',headers:{apikey:anon,Authorization:auth,'Content-Type':'application/json'},
      body:JSON.stringify({p_owner:ownerId,p_email:email}),
    });
    if(!authorized.ok){
      if([401,403].includes(authorized.status))return reply(403);
      return reply(authorized.status>=500?503:409);
    }
    const inviteId=await authorized.json();
    if(typeof inviteId!=='string'||!id.test(inviteId))return reply(503);
    if(!await rpc('rr_lease_reserve_login_request',{p_email:email},deps))return reply(429);
    await ensureInvitedAccount(email,{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},deps.request);
    if(!await sendPilotCode(email,deps,{ownerId,id:inviteId})){
      // Tenants without a connected Outlook sender use their configured Auth email provider.
      const redirect=portal+'/operator/carrier?invite='+inviteId;
      const fallback=await deps.request(project+'/auth/v1/otp?redirect_to='+encodeURIComponent(redirect),{
        method:'POST',headers:{apikey:anon,'Content-Type':'application/json'},body:JSON.stringify({email,create_user:false}),
      });
      if(!fallback.ok)return reply(fallback.status===429?429:503);
    }
    return reply(200,{ok:true});
  } catch {return reply(503);}
}
