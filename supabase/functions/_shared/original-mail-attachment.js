import {project} from './operator-outlook.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const allowedTypes = {
  'application/pdf':'pdf', 'image/jpeg':'jpg', 'image/png':'png',
  'image/webp':'webp', 'image/heic':'heic', 'image/heif':'heif',
};

export async function boundedBytes(body, limit) {
  const reader = body?.getReader();
  if (!reader) throw Error('Missing content');
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw Error('Content too large');
      }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {out.set(chunk,offset);offset += chunk.length;}
  return out;
}

export async function originalMailAttachment(job, loadId, documentId, cap, title, deps) {
  if (!Number.isInteger(job.size) || job.size<1 || job.size>cap
      || !Object.hasOwn(allowedTypes, job.mime) || !/^[0-9a-f]{64}$/.test(job.sha256)) throw Error('Invalid original');
  let bytes, encoded;
  if (job.backend === 'storage') {
    const parts = String(job.path).split('/');
    if (parts.length!==3 || parts.some(p=>!uuid.test(p)) || parts[1]!==loadId || parts[2]!==documentId) throw Error('Unexpected original path');
    const key = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY');
    const raw = await deps.request(project+'/storage/v1/object/authenticated/rr-lease-private/'+job.path,{
      headers:{apikey:key,Authorization:'Bearer '+key},
    });
    if (!raw.ok) throw Error('Original unavailable');
    bytes = await boundedBytes(raw.body,job.size);
    const binary = [];
    for (let i=0;i<bytes.length;i+=32768) binary.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
    encoded = btoa(binary.join(''));
  } else if (job.backend === 'database' && typeof job.bytes==='string' && job.bytes.length===4*Math.ceil(job.size/3)) {
    encoded = job.bytes;
    if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded);
    else{const raw=atob(encoded);bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);}
  } else throw Error('Original unavailable');
  if (bytes.length!==job.size) throw Error('Incomplete original');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  if (Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')!==job.sha256) throw Error('Original checksum mismatch');
  const stem = String(job.name||title).replace(/\.[^.]+$/,'').replace(/[^\p{Letter}\p{Number} _.-]/gu,'_').slice(0,140).trim() || title;
  return {'@odata.type':'#microsoft.graph.fileAttachment',name:stem+'.'+allowedTypes[job.mime],contentType:job.mime,contentBytes:encoded};
}
