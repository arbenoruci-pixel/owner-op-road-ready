// No public links or recipient overrides: the existing claimed office job is authoritative.
// Match the existing Narta domain envelope's 19 MiB base64 budget.
// This replaces the obsolete direct Hotmail cap; uploads remain independent.
const maxBytes=14942208;
const types={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function bounded(body, limit) {
  const reader=body?.getReader();
  if (!reader) throw Error('Original unavailable');
  const chunks=[]; let length=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      length+=value.length;
      if (length>limit) {await reader.cancel(); throw Error('Original too large');}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const bytes=new Uint8Array(length); let offset=0;
  for (const part of chunks) {bytes.set(part,offset);offset+=part.length;}
  return bytes;
}

export async function officePodAttachment(job,call,deps) {
  const source=await call('rr_office_pod_attachment',{p_document:job.document_id,p_claim:job.claim_id});
  const copy=source?.copy===true;
  if (source?.status==='too_large') return {status:'too_large',copy};
  if (source?.status!=='ready') return {status:'unavailable',copy};
  try {
    if (!Number.isSafeInteger(source.size)||source.size<1||source.size>maxBytes||
        !Object.hasOwn(types,source.mime)||!/^[a-f0-9]{64}$/.test(source.sha256)) throw Error('Invalid metadata');
    let bytes, encoded;
    if (source.backend==='database' && typeof source.bytes==='string' && source.bytes.length===4*Math.ceil(source.size/3)) {
      encoded=source.bytes;
      if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded);
      else{const raw=atob(encoded);bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);}
    } else if (source.backend==='storage') {
      const parts=String(source.path).split('/');
      if (parts.length!==3||parts.some(p=>!uuid.test(p))||parts[1]!==job.load_id||parts[2]!==job.document_id) throw Error('Wrong original');
      const key=deps.getEnv('SUPABASE_SERVICE_ROLE_KEY');
      const raw=await deps.request(deps.getEnv('SUPABASE_URL').replace(/\/$/,'')+'/storage/v1/object/authenticated/rr-lease-private/'+source.path,{
        headers:{apikey:key,Authorization:'Bearer '+key},
      });
      if (!raw.ok) throw Error('Original unavailable');
      bytes=await bounded(raw.body,source.size);
      const parts64=[];
      for (let i=0;i<bytes.length;i+=32768) parts64.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
      encoded=btoa(parts64.join(''));
    } else throw Error('Original unavailable');
    if (bytes.length!==source.size) throw Error('Incomplete original');
    const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if (sha!==source.sha256) throw Error('Original checksum mismatch');
    const stem=String(source.name||'POD').replace(/\.[^.]+$/,'').replace(/[^\p{Letter}\p{Number} _.-]/gu,'_').slice(0,140).trim()||'POD';
    return {status:'attached',copy,file:{'@odata.type':'#microsoft.graph.fileAttachment',name:stem+'.'+types[source.mime],contentType:source.mime,contentBytes:encoded}};
  } catch {return {status:'unavailable',copy};}
}
