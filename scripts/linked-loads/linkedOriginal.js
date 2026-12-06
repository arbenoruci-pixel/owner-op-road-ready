import {readMyLoadAuditOriginal} from '../smart-import/myLoadAuditSource.js';

export async function linkedOriginal(doc) {
  const link=doc.myLoadOriginal;
  if (!link?.document?.sha256 || link.document.sha256.toLowerCase()!==String(doc.sha256 || doc.content_hash || '').toLowerCase())
    throw Error('Refresh MyLoad before opening this file.');
  const blob=await readMyLoadAuditOriginal(link);
  const name=String(link.document.name || 'MyLoad document').replace(/[\\/\u0000-\u001f]/g,'-');
  return new File([blob],name,{type:blob.type || 'application/octet-stream'});
}
