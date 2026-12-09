const project='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const portal='https://owner-op-road-ready.vercel.app';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const alphabet='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const headers={'Content-Type':'application/json','Cache-Control':'no-store','Pragma':'no-cache',
  'Referrer-Policy':'no-referrer','Access-Control-Allow-Origin':portal,
  'Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info',
  'Access-Control-Allow-Methods':'POST,OPTIONS','Vary':'Origin'};
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers});
class ActivationError extends Error {constructor(status,code){super(code);this.status=status;}}
const fail=(status,code)=>{throw new ActivationError(status,code);};
const validEmail=email=>typeof email==='string'&&email.length<=254&&/^[^\s@,;<>\x00-\x1f]+@[^\s@,;<>\x00-\x1f]+\.[^\s@,;<>\x00-\x1f]+$/.test(email);
const normalizeCode=code=>typeof code==='string'?code.toUpperCase().replace(/[\s-]/g,''):'';
const isCode=code=>/^[0-9A-HJKMNP-TV-Z]{12}$/.test(code);
function exact(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))fail(400,'invalid_request');
  return value;
}
async function body(request){
  if(!request.headers.get('content-type')?.startsWith('application/json'))fail(415,'invalid_request');
  const reader=request.body?.getReader();if(!reader)fail(400,'invalid_request');
  let size=0;const chunks=[];
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
    if(size>4096){await reader.cancel();fail(413,'invalid_request');}chunks.push(part.value);}
    try{return JSON.parse(await new Blob(chunks).text());}catch{fail(400,'invalid_request');}
  }finally{reader.releaseLock();}
}
async function digest(value,crypto){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
function settings(deps){
  const service=deps.getEnv('SUPABASE_SERVICE_ROLE_KEY'),anon=deps.getEnv('SUPABASE_ANON_KEY');
  if(!service||!anon||deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project)fail(503,'activation_unavailable');
  return {service,anon};
}
async function send(path,data,auth,apikey,deps){
  const response=await deps.request(project+path,{method:'POST',headers:{apikey,Authorization:'Bearer '+auth,
    'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await response.json().catch(()=>null);
  return {response,result};
}
async function rpc(name,args,auth,apikey,deps){
  const {response,result}=await send('/rest/v1/rpc/'+name,args,auth,apikey,deps);
  if(!response.ok){
    if([401,403].includes(response.status))fail(403,'activation_not_allowed');
    if(response.status===429)fail(429,'activation_rate_limited');
    if(response.status<500)fail(409,'activation_not_available_for_account');
    fail(503,'activation_unavailable');
  }
  return result;
}
function binding(value,email,ownerId){
  if(!value||!uuid.test(value.id)||!uuid.test(value.originInviteId)||!uuid.test(value.reservationId)||!uuid.test(value.ownerId)||
    !uuid.test(value.nonce)||value.email!==email||(ownerId&&value.ownerId!==ownerId)||
    (value.userId!==null&&!uuid.test(value.userId)))fail(503,'activation_unavailable');
  return value;
}
async function issue(payload,request,deps,config){
  exact(payload,['action','ownerId','email']);
  const email=typeof payload.email==='string'?payload.email.trim().toLowerCase():'';
  if(!uuid.test(payload.ownerId)||!validEmail(email))fail(400,'invalid_request');
  const auth=request.headers.get('authorization')||'';
  if(!/^Bearer [^\s,]{1,8192}$/i.test(auth))fail(401,'authentication_required');
  const token=auth.slice(7);
  const current=await deps.request(project+'/auth/v1/user',{headers:{apikey:config.anon,Authorization:auth}});
  const actor=await current.json().catch(()=>null);
  if(!current.ok||actor?.id!==payload.ownerId||!actor.email_confirmed_at||actor.is_anonymous===true)fail(403,'activation_not_allowed');
  const grant=binding(await rpc('rr_company_activation_reserve',{p_owner:payload.ownerId,p_email:email},token,config.anon,deps),email,payload.ownerId);
  let userId=grant.userId;
  if(!userId){
    // Never adopt an arbitrary duplicate identity. Trusted provenance is
    // written only while creating this new, unconfirmed company account.
    const {response,result}=await send('/auth/v1/admin/users',{email,email_confirm:false,
      app_metadata:{rr_company_activation:{reservation_id:grant.reservationId,owner_id:grant.ownerId,
        invite_id:grant.originInviteId,nonce:grant.nonce}}},config.service,config.service,deps);
    if(!response.ok){if([409,422].includes(response.status))fail(409,'activation_not_available_for_account');fail(503,'activation_unavailable');}
    if(!uuid.test(result?.id)||result.email?.toLowerCase()!==email||result.email_confirmed_at)fail(503,'activation_unavailable');
    userId=result.id;
  }
  const bound=binding(await rpc('rr_company_activation_bind',{p_reservation:grant.reservationId,p_user:userId},config.service,config.service,deps),email,grant.ownerId);
  if(bound.id!==grant.id||bound.originInviteId!==grant.originInviteId||bound.reservationId!==grant.reservationId||bound.userId!==userId)fail(503,'activation_unavailable');
  // Each character contains five random bits. The private store retains only
  // a digest of this 60-bit code, and enforces expiry and attempt limits.
  const code=[...deps.crypto.getRandomValues(new Uint8Array(12))].map(byte=>alphabet[byte&31]).join('');
  const saved=await rpc('rr_company_activation_issue',{p_reservation:grant.reservationId,
    p_hash:await digest(grant.id+':'+code,deps.crypto)},token,config.anon,deps);
  if(saved?.id!==grant.id||saved.email!==email||saved.userId!==userId||!Number.isFinite(Date.parse(saved.expiresAt)))fail(503,'activation_unavailable');
  return reply(200,{id:grant.id,email,code:code.match(/.{4}/g).join('-'),expiresAt:saved.expiresAt,
    activationUrl:portal+'/operator?company=1&invite='+grant.id+'&activate=1'});
}
function sessionClaims(access){
  try{const payload=JSON.parse(atob(access.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    return uuid.test(payload.session_id)&&uuid.test(payload.sub)&&payload.role==='authenticated'?payload:null;}catch{return null;}
}
async function localLogout(access,config,deps){
  try{await deps.request(project+'/auth/v1/logout?scope=local',{method:'POST',
    headers:{apikey:config.anon,Authorization:'Bearer '+access}});}catch{}
}
async function redeem(payload,deps,config){
  exact(payload,['action','inviteId','email','code','password']);
  const email=typeof payload.email==='string'?payload.email.trim().toLowerCase():'',code=normalizeCode(payload.code);
  if(!uuid.test(payload.inviteId)||!validEmail(email)||!isCode(code))fail(400,'invalid_or_expired_code');
  if(typeof payload.password!=='string'||[...payload.password].length<12||new TextEncoder().encode(payload.password).byteLength>72)
    fail(400,'password_length');
  const attempt=deps.crypto.randomUUID();
  const claim=await rpc('rr_company_activation_claim',{p_invite:payload.inviteId,p_email:email,
    p_hash:await digest(payload.inviteId+':'+code,deps.crypto),p_attempt:attempt},config.service,config.service,deps);
  if(claim?.ok!==true)fail(409,'invalid_or_expired_code');
  binding(claim,email);
  if(claim.id!==payload.inviteId||claim.attemptId!==attempt||!uuid.test(claim.userId))fail(503,'activation_unavailable');
  let access=null,completed=false;
  try{
    const checked=await rpc('rr_company_activation_check',{p_reservation:claim.reservationId,p_attempt:attempt},config.service,config.service,deps);
    if(checked?.ok!==true||checked.userId!==claim.userId||checked.id!==claim.id)fail(409,'invalid_or_expired_code');
    // Auth's INVITE operation rejects confirmed identities. Never mint a
    // magic link or reset an established user's password for an inviter.
    const generated=await send('/auth/v1/admin/generate_link',{type:'invite',email,
      redirect_to:portal+'/operator?company=1&invite='+claim.id},config.service,config.service,deps);
    if(!generated.response.ok||generated.result?.id!==claim.userId||generated.result.email?.toLowerCase()!==email||
      generated.result.email_confirmed_at||generated.result.verification_type!=='invite'||
      !/^[a-zA-Z0-9_-]{24,256}$/.test(generated.result.hashed_token||''))fail(409,'activation_not_available_for_account');
    const stillValid=await rpc('rr_company_activation_check',{p_reservation:claim.reservationId,p_attempt:attempt},config.service,config.service,deps);
    if(stillValid?.ok!==true||stillValid.userId!==claim.userId)fail(409,'invalid_or_expired_code');
    const verified=await send('/auth/v1/verify',{type:'invite',token_hash:generated.result.hashed_token},config.anon,config.anon,deps);
    const session=verified.result;
    if(verified.response.ok&&typeof session?.access_token==='string'&&session.access_token)access=session.access_token;
    const claims=access?sessionClaims(access):null;
    if(!verified.response.ok||session?.user?.id!==claim.userId||session.user.email?.toLowerCase()!==email||
      !session.user.email_confirmed_at||session.user.is_anonymous===true||typeof session.access_token!=='string'||
      typeof session.refresh_token!=='string'||!session.refresh_token||claims?.sub!==claim.userId)fail(409,'activation_not_available_for_account');
    // This changes only the newly authenticated recipient's own password.
    // It never uses the administrator's password-reset API.
    let needsPasswordSetup=true;
    try{
      const updated=await deps.request(project+'/auth/v1/user',{method:'PUT',headers:{apikey:config.anon,
        Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({password:payload.password})});
      const user=await updated.json().catch(()=>null);
      needsPasswordSetup=!updated.ok||user?.id!==claim.userId;
    }catch{}
    // The recipient's verified JWT accepts the invitation and completes its
    // activation in one transaction. No partially active membership escapes.
    const finalized=await rpc('rr_company_activation_finalize',{p_reservation:claim.reservationId,p_attempt:attempt,
      p_session:claims.session_id},access,config.anon,deps);
    if(finalized?.ok!==true||finalized.ownerId!==claim.ownerId)fail(409,'activation_not_allowed');
    completed=true;
    return reply(200,{session:{access_token:access,refresh_token:session.refresh_token},needsPasswordSetup});
  }finally{
    if(!completed&&access)await localLogout(access,config,deps);
    if(!completed)try{await rpc('rr_company_activation_abort',{p_reservation:claim.reservationId,p_attempt:attempt},config.service,config.service,deps);}catch{}
  }
}
export async function handleCompanyActivation(request,deps){
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(request.method!=='POST')return reply(405,{error:'invalid_request'});
  const origin=request.headers.get('origin');
  if(origin&&origin!==portal)return reply(403,{error:'activation_not_allowed'});
  try{
    const payload=await body(request),config=settings(deps);
    if(payload?.action==='issue')return await issue(payload,request,deps,config);
    if(payload?.action==='redeem')return await redeem(payload,deps,config);
    fail(400,'invalid_request');
  }catch(error){return reply(error instanceof ActivationError?error.status:503,
    {error:error instanceof ActivationError?error.message:'activation_unavailable'});}
}
