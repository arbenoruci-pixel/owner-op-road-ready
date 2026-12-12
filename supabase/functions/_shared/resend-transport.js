// MyLoad: verified-domain transactional transport (staging, disabled unless explicitly enabled).
// The driver never receives API credentials. Resend 200 only means 'submitted'.
export const officeAddress='nartaexpress@hotmail.com';
const endpoint='https://api.resend.com/emails';
const emailRe=/^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i;
const providerId=/^[A-Za-z0-9_-]{6,160}$/;
const digest=/^[A-Za-z0-9:_\-]{8,256}$/;
const allowMime=new Set(['application/pdf','image/jpeg','image/png','image/webp']);
const normalized=(value)=>typeof value==='string'?value.trim().toLowerCase():'';
const who=r=>normalized(r?.emailAddress?.address);
const recipients=(v)=>Array.isArray(v)?v.map(who):[];
const emailOk=x=>emailRe.test(x)&&x.length<=254;
const verifiedFrom=value=>{
  if(typeof value!=='string')return '';
  const match=value.trim().match(/^([a-z0-9._%+\-]+)@([a-z0-9.\-]+\.[a-z]{2,})$/i);
  return match?match[1].toLowerCase()+'@'+match[2].toLowerCase():'';
};

export function resendEnabled(getEnv){
  const value=getEnv('RR_MAIL_MODE');
  if(value!=='verified_resend_delivery'||getEnv('RR_RESEND_LIVE_ENABLED')!=='true')return false;
  const from=verifiedFrom(getEnv('RR_RESEND_FROM'));
  // Refuse public/consumer domains. Domain ownership is verified by Resend.
  if(!from||!emailOk(from)||/@(?:hotmail|outlook|gmail|live|yahoo)\.[a-z.]+$/i.test(from))return false;
  return typeof getEnv('RESEND_API_KEY')==='string'&&/^re_[A-Za-z0-9_-]{8,}$/.test(getEnv('RESEND_API_KEY'));
}

export function emailForResend(graphPayload,{from,includeDriverCc=true}={}){
  const original=typeof graphPayload==='string'?JSON.parse(graphPayload):graphPayload;
  const message=original?.message||original;
  const to=recipients(message?.toRecipients),cc=recipients(message?.ccRecipients);
  if(to.length!==1||!emailOk(to[0])||to[0]===officeAddress||
     !/^[\x20-\x7e\u00a0-\uffff]{5,240}$/.test(message.subject||'')||
     message.body?.contentType!=='Text'||typeof message.body.content!=='string'||
     message.body.content.length>24000||!Array.isArray(message.attachments)||
     !message.attachments.length||message.attachments.length>30)throw Error('invalid_packet');
  const safeFrom=verifiedFrom(from);
  if(!safeFrom||!emailOk(safeFrom)||safeFrom===officeAddress)throw Error('invalid_sender');
  const copies=[officeAddress,...(includeDriverCc?cc.filter(x=>x!==officeAddress&&x!==to[0]):[])];
  if(copies.some(x=>!emailOk(x))||copies.length>3)throw Error('invalid_cc');
  let base64Bytes=0;
  const files=message.attachments.map(file=>{
    if(typeof file?.name!=='string'||!file.name||file.name.length>160||/[\r\n\x00-\x1f]/.test(file.name)||
       !allowMime.has(file.contentType)||typeof file.contentBytes!=='string'||
       !/^[A-Za-z0-9+/]*={0,2}$/.test(file.contentBytes) || file.contentBytes.length%4!==0)throw Error('invalid_attachment');
    base64Bytes+=file.contentBytes.length;
    if(base64Bytes>19*1024*1024)throw Error('packet_too_large');
    return {filename:file.name,content:file.contentBytes};
  });
  if(new Set(files.map(f=>f.filename)).size!==files.length)throw Error('duplicate_attachment');
  return {from:'Narta Express LLC <'+safeFrom+'>',to,cc:[...new Set(copies)],reply_to:officeAddress,
    subject:message.subject,text:message.body.content,attachments:files};
}

export async function submitResendGraphPacket(graphPayload,{getEnv,request,idempotencyKey}){
  if(!resendEnabled(getEnv))throw Error('resend_not_configured');
  if(typeof idempotencyKey!=='string'||!digest.test(idempotencyKey))throw Error('invalid_idempotency_key');
  const payload=emailForResend(graphPayload,{from:getEnv('RR_RESEND_FROM')});
  let result;
  try{
    result=await request(endpoint,{method:'POST',redirect:'error',headers:{
      Authorization:'Bearer '+getEnv('RESEND_API_KEY'),'Content-Type':'application/json',
      'Idempotency-Key':idempotencyKey,
    },body:JSON.stringify(payload)});
  }catch{throw Error('provider_uncertain');}
  if(result.status===429)throw Error('provider_throttled');
  if(result.status!==200&&result.status!==201)throw Error('provider_rejected');
  let data;
  try{data=await result.json();}catch{throw Error('provider_uncertain');}
  if(!providerId.test(data?.id||''))throw Error('provider_uncertain');
  // This is NOT 'delivered'; use signed provider webhooks for broker SMTP receipt.
  return {status:'submitted',provider:'resend',providerMessageId:data.id};
}
