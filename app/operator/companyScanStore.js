// The office works on a copy. Neither driver's evidence nor a previously sent
// invoice is replaced. A revision also advances when the original is restored.
export const MAX_SCAN_BYTES=24*1024*1024;
const PART=393216;
const changed='This document changed. Open it again before editing.';
const invalid='Could not verify the corrected PDF. Open the document again.';

async function digest(bytes){
  const result=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(result),v=>v.toString(16).padStart(2,'0')).join('');
}
function encode(bytes){
  let text='';
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(text);
}
async function request(client,action,source,params){
  if(!source?.id)throw Error('Choose a load document first.');
  const {data,error}=await client.rpc('rr_company_scan_'+action,{p_document_id:source.id,...params});
  if(error?.code==='40001')throw Error(changed);
  if(error?.code==='42501')throw Error('Company access is required for this document.');
  if(error)throw Error(action==='write'?'Could not confirm the upload. Reopen the document to check the saved copy.':
    'Could not check the latest document. Try again.');
  return data;
}

export async function getCompanyScan(client,source,original){
  const meta=await request(client,'read',source);
  const {revision,corrected,bytes,sha256}=meta||{};
  if(!Number.isSafeInteger(revision)||revision<0||typeof corrected!=='boolean')throw Error(invalid);
  if(!corrected){
    if(bytes!=null||sha256!=null)throw Error(invalid);
    return {file:original,revision,corrected};
  }
  if(!revision||!Number.isSafeInteger(bytes)||bytes<1||bytes>MAX_SCAN_BYTES||!/^[a-f0-9]{64}$/.test(sha256))throw Error(invalid);
  const buffer=new Uint8Array(bytes);
  async function read(index){
    const part=await request(client,'read',source,{p_revision:revision,p_index:index});
    if(typeof part?.body!=='string'||part.body.length>PART*4/3)throw Error(invalid);
    const data=atob(part.body);
    const start=index*PART;
    if(data.length!==Math.min(PART,bytes-start))throw Error(invalid);
    for(let i=0;i<data.length;i++)buffer[start+i]=data.charCodeAt(i);
  }
  const count=Math.ceil(bytes/PART);
  for(let i=0;i<count;i+=4)await Promise.all(Array.from({length:Math.min(4,count-i)},(_,offset)=>read(i+offset)));
  if(await digest(buffer)!==sha256)throw Error(invalid);
  const filename=(original.name||'Document').replace(/\.[^.]+$/,'')+'.pdf';
  return {file:new File([buffer],filename,{type:'application/pdf'}),revision,corrected};
}

export async function saveCompanyScan(client,source,revision,file){
  if(!Number.isSafeInteger(revision)||revision<0)throw Error(changed);
  const write=params=>request(client,'write',source,{p_revision:revision,...params});
  if(file===null){
    if(!revision||await write({p_restore:true})!==revision+1)throw Error(changed);
    return revision+1;
  }
  if(file?.type!=='application/pdf'||!file.size||file.size>MAX_SCAN_BYTES)throw Error('Choose a PDF up to 24 MB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const info={p_upload_id:crypto.randomUUID(),p_bytes:bytes.length,p_sha256:await digest(bytes)};
  // The first chunk starts a fresh attempt. The final one commits atomically.
  for(let start=0;start<bytes.length;start+=PART){
    const next=await write({...info,p_index:start/PART,p_body:encode(bytes.subarray(start,start+PART))});
    if(next!==(start+PART>=bytes.length?revision+1:0))throw Error(changed);
  }
  return revision+1;
}
