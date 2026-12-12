import {portal, project, rpc} from '../_shared/operator-outlook.js';
import {nartaSender,submitNartaMail} from '../_shared/domain-mail.js';
import {boundedBytes} from '../_shared/original-mail-attachment.js';
import {arrivalMessage} from '../_shared/arrival-message.js';
import {documentReviewMessage} from '../_shared/document-review-message.js';
import {pickupPacketMessage, pickupOffice, pickupMailMaxFiles} from '../rr-pickup-packet/message.js';

// The caller may supply practice files and a position on this one route. No
// client or load field can select an envelope address, sender or message text.
const owner = 'adfe5868-3256-4fc4-80a3-27acb7c77404';
const loadNumber = '3792759';
const graphLimit = 4_000_000;
const pickupMailMaxBytes=2_900_000; // The practice client still carries bytes in its HTTP request.
const cors = {'Access-Control-Allow-Origin':portal,'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
  'Cache-Control':'no-store','Vary':'Origin'};
const result = (status='failed',http=200) => Response.json({status},{status:http,headers:cors});
const exact = (value,keys) => value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));

function valid(input) {
  if (!exact(input,['event','stop','part','parts','files'])) return false;
  const {event,stop,part,parts,files} = input;
  if (![stop,part,parts].every(Number.isSafeInteger) || stop<0 || stop>5 || part<1 || parts<part ||
      !Array.isArray(files) || files.length>pickupMailMaxFiles) return false;
  if (event==='arrival') return part===1 && parts===1 && files.length===0;
  if (!files.length || !files.every(f=>exact(f,['kind','mime','base64']) &&
      typeof f.kind==='string' && typeof f.mime==='string' && typeof f.base64==='string')) return false;
  if (event==='pickup') return stop===0 && files.every(f=>['bol','cargo','seal'].includes(f.kind)) &&
    (part>1 || files.some(f=>f.kind==='bol'));
  return event==='delivery' && stop>0 && files.every(f=>f.kind==='pod');
}

function extension(mime,raw) {
  switch (mime) {
    case 'application/pdf': return raw.startsWith('%PDF-') && 'pdf';
    case 'image/jpeg': return raw.startsWith('\xff\xd8\xff') && 'jpg';
    case 'image/png': return raw.startsWith('\x89PNG\r\n\x1a\n') && 'png';
    case 'image/webp': return raw.startsWith('RIFF') && raw.slice(8,12)==='WEBP' && 'webp';
    case 'image/heic':
    case 'image/heif': return raw.slice(4,8)==='ftyp' && /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(raw.slice(8,12)) && mime.slice(6);
    default: return false;
  }
}

function attachments({files,part,parts}) {
  let total=0;
  const title={pod:'POD',bol:'BOL',cargo:'Cargo',seal:'Seal'};
  return files.map(({kind,mime,base64},i)=>{
    const raw=atob(base64);
    total+=raw.length;
    const ext=extension(mime,raw);
    if (!ext || btoa(raw)!==base64 || total>pickupMailMaxBytes) throw Error('Invalid attachment');
    const name='TEST-'+(parts>1?'Part-'+part+'-':'')+title[kind]+'-'+(i+1)+'.'+ext;
    return {'@odata.type':'#microsoft.graph.fileAttachment',name,contentType:mime,contentBytes:base64};
  });
}

// The owner-scoped practice RPC returns a redacted snapshot of the rate
// confirmation. It never needs the document or any live trip activity here.
async function readRoute(headers,deps) {
  const r=await deps.request(project+'/rest/v1/rpc/rr_my_demo_ratecon',{
    method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({p_with_pdf:false}),
  });
  if (!r.ok) throw Error('Source unavailable');
  const source=await r.json();
  const route=source?.stops;
  return source?.number===loadNumber && Array.isArray(route) && route.length===6 &&
    route.every((s,i)=>s?.kind===(i===0?'pickup':'delivery')) ? route : null;
}

function envelope({event,stop,part,parts},files,source) {
  const label=stop===0?'Pickup 1':'Delivery '+stop;
  const clean=value=>typeof value==='string' && !value.includes('@') ? value.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,200) : '';
  const location={place:clean(source.place),address:clean(source.address),zone:clean(source.zone) || 'America/Chicago'};
  const message=event==='arrival' ? arrivalMessage(loadNumber,location,label,new Date().toISOString()) :
    event==='pickup' ? pickupPacketMessage(loadNumber,false,part,parts) : documentReviewMessage('pod',loadNumber,label);
  const suffix=event==='delivery' ? ' | '+label+' of 5'+(parts>1?' ('+part+' of '+parts+')':'') : '';
  return JSON.stringify({message:{
    subject:'[TEST] '+message.subject+suffix,
    body:{contentType:'Text',content:'MyLoad practice only. This is a test of '+label+
      '. No action is required. Any attachments are for practice only.\n\n'+message.body},
    toRecipients:[{emailAddress:{address:pickupOffice}}],
    ...(files.length && {attachments:files}),
  },saveToSentItems:true});
}

export async function handleDemoMail(req,deps) {
  const origin=req.headers.get('origin');
  if (origin!==null && origin!==portal) return result('failed',403);
  if (req.method==='OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method!=='POST') return result('failed',405);
  const auth=req.headers.get('authorization') || '';
  if (!/^Bearer [^\s,]{1,8192}$/i.test(auth)) return result('failed',401);
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') || '')) return result('failed',415);
  const anon=deps.getEnv('SUPABASE_ANON_KEY');
  if (!anon || !deps.getEnv('SUPABASE_SERVICE_ROLE_KEY') || deps.getEnv('SUPABASE_URL')?.replace(/\/$/,'')!==project)
    return result('failed',503);
  const headers={apikey:anon,Authorization:auth};
  try {
    const identity=await deps.request(project+'/auth/v1/user',{headers});
    if (!identity.ok) return result('failed',[401,403].includes(identity.status)?401:503);
    const actor=await identity.json();
    if (actor?.id!==owner || actor.email?.toLowerCase()!==pickupOffice || !actor.email_confirmed_at ||
        actor.is_anonymous===true) return result('failed',403);
  } catch {return result('failed',503);}
  let input,files;
  try {
    input=JSON.parse(new TextDecoder().decode(await boundedBytes(req.body,graphLimit)));
    if (!valid(input)) return result('failed',400);
    files=attachments(input);
  } catch {return result('failed',400);}
  let body,sender;
  try {
    const route=await readRoute(headers,deps);
    if (!route) return result('failed',409);
    body=envelope(input,files,route[input.stop]);
    if (new TextEncoder().encode(body).length>graphLimit) return result('failed',413);
    sender=await nartaSender((name,args)=>rpc(name,args,deps));
  } catch {return result('failed',503);}
  // Never automatically replay a dispatch when Graph may already have it.
  try {
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body)));
    const hash=Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
    const sent=await submitNartaMail(body,sender,deps.request,'rr-demo-'+hash);
    if (sent.status===202) return result('accepted');
    if ([400,401,403,413,429].includes(sent.status)) return result('failed');
  } catch { /* Lost response after handing the message to Outlook. */ }
  return result('review');
}
