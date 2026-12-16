// A saved file confirms the upload only. The separate email receipt is bound
// to the server document ID, even when the phone keeps its original local ID.
export function photoMailState(doc,rows) {
  if(doc.pendingSync || doc.localOnly || (doc.localId && !doc.serverId))
    return {state:'local',label:'Saved on phone · Waiting for sync'};
  const id=doc.serverId || doc.id;
  if(rows===undefined)return {state:'checking',label:'Saved · Checking email…'};
  const matches=Array.isArray(rows)&&id ? rows.filter(row=>row?.documentId===id) : [];
  const row=matches.length===1?matches[0]:null;
  const unavailable={state:'unknown',label:'Saved · Email status unavailable'};
  if(!row || (doc.sha256 && row.sha256 && doc.sha256!==row.sha256))return unavailable;
  const recipient=typeof row.recipient==='string'?row.recipient.trim():'';
  switch(row.status) {
    case 'queued':return {state:'queued',label:'Broker email queued',recipient};
    case 'sending':return {state:'sending',label:'Submitting broker email…',recipient};
    case 'submitted':return {state:'submitted',label:'✓ Email submitted',recipient};
    case 'review':return {state:'review',label:'Email needs dispatch review'};
    case 'failed':return {state:'failed',label:'Email failed · Contact dispatch'};
    default:return unavailable;
  }
}
