// Signed Resend webhook; receive untrusted requests but never forward unchecked data.
const project='https://ghwkcgczuwctzxsxmqzx.supabase.co';
const tracked=new Set(['email.sent','email.delivered','email.delivery_delayed','email.bounced','email.complained']);
const address=value=>typeof value==='string'?value.trim().toLowerCase():'';
function bytesFromBase64(value){
  const raw=atob(value.replace(/-/g,'+').replace(/_/g,'/'));
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
function hex(bytes){return Array.from(bytes,c=>c.toString(16).padStart(2,'0')).join('');}
export async function verifyResendEvent(raw,headers,secret,{now=Date.now()}={}){
  const id=headers.get('svix-id'),timestamp=headers.get('svix-timestamp'),signature=headers.get('svix-signature');
  if(typeof raw!=='string'||raw.length>65000||!id||id.length>200||!timestamp||
     !/^\d{10}$/.test(timestamp)||!signature||!secret?.startsWith('whsec_'))throw Error('invalid_signature');
  const moment=Number(timestamp)*1000;
  if(!Number.isFinite(moment)||Math.abs(now-moment)>300000)throw Error('expired_signature');
  let key;
  try{key=bytesFromBase64(secret.slice(6));}catch{throw Error('invalid_signature');}
  if(key.length<16||key.length>128)throw Error('invalid_signature');
  const mac=await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const payload=new TextEncoder().encode(id+'.'+timestamp+'.'+raw);
  for(const part of signature.split(' ')){
    if(!part.startsWith('v1,'))continue;
    try{
      const sig=bytesFromBase64(part.slice(3));
      if(await crypto.subtle.verify('HMAC',mac,sig,payload))return true;
    }catch{}
  }
  throw Error('invalid_signature');
}
export async function handleResendWebhook(req,{getEnv,request}){
  if(req.method!=='POST')return new Response(null,{status:405,headers:{Allow:'POST'}});
  const secret=getEnv('RESEND_WEBHOOK_SECRET'),service=getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if(getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project||!service||!secret)
    return new Response(null,{status:503});
  let raw,payload;
  try{
    raw=await req.text();
    await verifyResendEvent(raw,req.headers,secret);
    payload=JSON.parse(raw);
  }catch{return new Response(null,{status:400});}
  if(!tracked.has(payload?.type))return new Response(null,{status:204});
  const who=Array.isArray(payload?.data?.to)?payload.data.to:[];
  const providerId=payload?.data?.email_id;
  if(typeof providerId!=='string'||providerId.length>160||!who.length||who.length>5)
    return new Response(null,{status:400});
  let recipient=address(who[0]);
  if(!/^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i.test(recipient))
    return new Response(null,{status:400});
  const diagnostic=String(payload.data?.bounce?.message||payload.data?.bounce?.diagnosticCode||'').slice(0,500);
  const rawHash=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))));
  const sent=await request(project+'/rest/v1/rpc/rr_resend_ingest_broker_event',{
    method:'POST',redirect:'error',headers:{apikey:service,Authorization:'Bearer '+service,'Content-Type':'application/json'},
    body:JSON.stringify({p_event_id:req.headers.get('svix-id'),p_provider_message_id:providerId,
      p_recipient:recipient,p_type:payload.type,p_payload_sha256:rawHash,p_diagnostic:diagnostic}),
  });
  return new Response(null,{status:sent.ok?204:503});
}
