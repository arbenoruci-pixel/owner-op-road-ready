// Historical mail records and the stop's current paperwork are independent.
// Never use today's broker team to fill gaps in an earlier message.
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const validCount=n=>Number.isSafeInteger(n)&&n>=0;
const list=v=>Array.isArray(v)?v:[];
const email=value=>typeof value==='string'&&value.length<=254&&/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value)?value.toLowerCase():'';
const unique=addresses=>[...new Set(addresses.map(email).filter(Boolean))];
const reasons={
  unverified_team:'Check the broker team and the original conversation.',
  unverified_document:'Check the original send and the filed pages.',
  already_attempted:'A previous attempt exists. Check its record before replying.',
  document_or_sender_unverified:'Check the file and sender before replying.',
  verification_pending:'Verification is incomplete. Check the mail record.',
  submission_uncertain:'Check the provider and Sent folder before replying.'
};

function message(entry,checkedAt){
  const {kind,source,status,receiptAt,returnedAt,updatedAt,recipient,teamTo,teamCc,reason}=entry;
  if(!['pod','bol'].includes(kind)||!['app','manual','outlook','followup'].includes(source)||!time(updatedAt))throw Error('Invalid history');
  const followup=source==='followup';
  const recorded=source==='manual'||source==='outlook';
  const title=[entry.stop?'Stop '+entry.stop:null,kind.toUpperCase(),followup?'follow-up':recorded?'office or driver record':'original'].filter(Boolean).join(' · ');
  let state,action='';
  if(!followup&&!recorded&&kind==='pod'&&status==='accepted'&&time(receiptAt)){
    state='Broker receipt recorded by office';
  }else if(time(returnedAt)){
    state='Reported returned';
    action='Check the returned message with the office.';
  }else if(recorded){
    state='Marked sent manually · receipt unconfirmed';
  }else if(status==='accepted'){
    state='Provider accepted · broker receipt unconfirmed';
  }else if(status==='held'){
    state='Held for review';
    action=Object.hasOwn(reasons,reason)?reasons[reason]:'Check the broker request and original email.';
  }else if(['claimed','preparing','sending'].includes(status)){
    state='Waiting for provider confirmation';
    if(Date.parse(checkedAt)-Date.parse(updatedAt)>=5*60_000)action='No confirmation after 5 minutes. Check mail history before trying again.';
  }else if(status==='retry'){
    state='Send incomplete';
    action='Verify previous attempts before retrying.';
  }else{
    state='Submission uncertain';
    action='Check the provider and Sent folder. Do not resend yet.';
  }
  const to=status==='held'?[]:unique([recipient,...list(teamTo)]);
  const cc=status==='held'?[]:unique(list(teamCc)).filter(value=>!to.includes(value));
  return {title,state,action,updatedAt,to,cc};
}

export function documentStatus(payload,loadId){
  if(!loadId||payload?.loadId!==loadId||!time(payload.checkedAt)||!Array.isArray(payload.stops)||
    !payload.stops.length||!Array.isArray(payload.history))throw Error('Document status unavailable');
  const stops=payload.stops.map((s,i)=>{
    if(s.number!==i+1||!['pickup','delivery'].includes(s.kind)||!validCount(s.linked)||
      (s.linked>0&&!time(s.filedAt))||(s.doneAt!=null&&!time(s.doneAt)))throw Error('Invalid stop');
    const kind=s.kind==='pickup'?'BOL':'POD';
    const peer=s.kind==='delivery'&&s.sameSite!=null&&payload.stops.find(other=>other!==s&&
      other.kind==='delivery'&&other.sameSite===s.sameSite&&other.linked>0);
    let action='';
    if(!s.linked&&s.doneAt){
      action=peer?'Same address as stop '+peer.number+'. Verify which deliveries the signed POD covers. Do not duplicate it.':
        'Stop marked complete. Verify the '+kind+' for this stop.';
    }else if(s.officePending){
      action='Office notice is unconfirmed. Check its status before repeating.';
    }
    return {title:'Stop '+s.number+' · '+kind+(s.site?' · '+s.site:''),kind,action,linked:s.linked,
      state:s.linked?s.linked+' linked':s.doneAt?'No current link':'Awaiting paperwork',filedAt:s.linked?s.filedAt:null};
  });
  const history=payload.history.map(entry=>message(entry,payload.checkedAt));
  const coverage=['BOL','POD'].map(kind=>{
    const rows=stops.filter(s=>s.kind===kind);
    return rows.length?kind+' '+rows.filter(s=>s.linked).length+'/'+rows.length:null;
  }).filter(Boolean).join(' · ');
  return {stops,history,coverage,checkedAt:payload.checkedAt,review:[...stops,...history].some(row=>row.action)};
}
