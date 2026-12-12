// A routing hint can place a file in the review tray. Only verified office
// coverage can turn a delivery green or qualify the file for an invoice.
export function invoiceSteps(draft,route=[]){
  const status=draft.deliveries||{};
  const drops=route.filter(s=>s.kind==='delivery');
  const validRoute=drops.length>0&&drops.every((s,i)=>s.number===i+1);
  const count=Number.isInteger(status.total)&&status.total>0&&status.total<=100?status.total:null;
  const total=count||(validRoute?drops.length:0);
  const conflict=Boolean(count&&drops.length&&(count!==drops.length||!validRoute));
  const verified=new Map(),files=new Map(),groups=[];
  for(let delivery=1;delivery<=total;delivery++){
    const stop=drops.find(s=>s.number===delivery);
    const row={delivery,place:stop?.place||'',files:[],verified:false,final:delivery===total};
    files.set(delivery,row);groups.push(row);
  }
  for(const link of status.covered||[]){
    const row=files.get(link.delivery);
    if(row&&link.document_id){
      row.verified=true;
      verified.set(link.document_id,[...(verified.get(link.document_id)||[]),link.delivery]);
    }
  }
  const loose=[];
  for(const doc of draft.notifications||[]){
    const assigned=verified.get(doc.document_id);
    const linked=drops.filter(s=>s.pods?.some(p=>p.id===doc.document_id));
    const hinted=Number(doc.file_name?.match(/(?:^|[ _-])delivery[ _-]*(\d{1,3})(?=\D|$)/i)?.[1]);
    const number=assigned?.[0]||(linked.length===1?linked[0].number:total===1?1:hinted);
    const group=files.get(number);
    const entry={...doc,assigned,linked:linked.length===1,number:group?number:null};
    if(group)group.files.push(entry);
    else loose.push(entry);
  }
  if(loose.length)groups.push({delivery:null,files:loose,place:'',verified:false});
  const verifiedCount=groups.filter(g=>g.verified).length;
  const needsReview=d=>!d.addendum&&d.review_status==='PENDING';
  const pending=(draft.notifications||[]).filter(needsReview).length;
  const nextGroup=groups.find(g=>!g.verified&&g.delivery&&g.files.some(needsReview));
  // Verified coverage does not approve a second upload. Keep pending copies
  // and unassigned files reachable through the same next-action shortcut.
  const nextFile=nextGroup?.files.find(needsReview)||groups.flatMap(g=>g.files).find(needsReview);
  const missing=groups.find(g=>!g.verified&&!g.files.length)?.delivery;
  const reasons=draft.blocking_reasons||[];
  const finalNeeded=reasons.includes('Confirm all delivery stops and the actual delivery date');
  const rate=Number(draft.gross_cents)>0&&!reasons.some(x=>/verify the current rate|confirm the broker gross/i.test(x));
  const hint=conflict?'Delivery count changed. Check the route.':!rate?'Check the rate confirmation':
    nextGroup?'Review delivery '+nextGroup.delivery:nextFile?'Review remaining POD '+(pending===1?'file':'files'):
    missing?'Add POD for delivery '+missing:pending?'Review remaining POD files':
    finalNeeded?'Confirm delivery date':reasons[0]||'';
  return {total,conflict,groups,verifiedCount,pending,rate,finalNeeded,hint,validRoute,nextFile};
}
function dayAt(instant,timeZone){
  const parts=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',day:'2-digit',timeZone}).formatToParts(instant);
  const fields=Object.fromEntries(parts.map(({type,value})=>[type,value]));
  return fields.year+'-'+fields.month+'-'+fields.day;
}

export function invoiceDay(){
  return dayAt(new Date(),'America/Chicago');
}

// The actual final stop, in receiver time. Never infer a delivery from an
// appointment, the time a scan arrived, or the device's local calendar.
export function completedDeliveryDay(route,now=new Date()){
  const drops=route.filter(s=>s.kind==='delivery');
  const last=drops.at(-1);
  if(!last?.zone||!drops.every((s,i)=>s.number===i+1&&s.doneAt)||
     route.some(s=>s.terminalWorkflow&&!s.doneAt))return '';
  if(!drops.every(s=>typeof s.doneAt==='string'&&/(Z|[+-]\d{2}:\d{2})$/i.test(s.doneAt)&&
     Number.isFinite(Date.parse(s.doneAt))&&Date.parse(s.doneAt)<=now.getTime()))return '';
  try{return dayAt(new Date(last.doneAt),last.zone);}catch{return '';}
}

export function finalProofsMatch(draft,load,route){
  const model=invoiceSteps(draft,route);
  return model.validRoute&&!model.conflict&&model.finalNeeded&&!model.pending&&
    model.verifiedCount===model.total&&draft.deliveries?.covered?.length===model.total&&
    Boolean(load.final_pod_id)&&draft.deliveries.covered.some(s=>s.delivery===model.total&&s.document_id===load.final_pod_id)&&
    !route.some(s=>s.terminalWorkflow&&!s.doneAt);
}

/**
 * A simple owner-reviewed one-delivery invoice may be approved directly
 * inside the verified original viewer. Missing delivery completion, extra
 * pending files or conflicting stop counts always retain the full review.
 */
export function oneTapInvoiceReady(model,confirmedDay){
  return Boolean(model?.total===1&&!model?.conflict&&model?.rate&&
    model?.finalNeeded&&model?.pending===1&&model?.verifiedCount===0&&
    model?.nextFile?.number===1&&model?.nextFile?.review_status==='PENDING'&&
    /^\d{4}-\d{2}-\d{2}$/.test(confirmedDay||''));
}


/**
 * Return an explicit one-POD-per-delivery plan only when every remaining
 * delivery has exactly one current, pending, route-linked signed original.
 * Ambiguous duplicate pages, loose PODs, earlier pending uploads, unfinished
 * stops, or an unverified rate must stay in the individual review workflow.
 * This is a UI plan only; each decision is revalidated on the server.
 */
export function batchPodApprovalPlan(model,confirmedDay){
  if(!model?.validRoute||model.conflict||!model.rate||!model.finalNeeded||
    model.total<2||!/^\d{4}-\d{2}-\d{2}$/.test(confirmedDay||''))return [];
  const waiting=model.groups.filter(group=>group.delivery&&!group.verified);
  if(waiting.length<2||model.pending!==waiting.length||model.groups.filter(group=>group.delivery).length!==model.total)return [];
  const ids=new Set(),plan=[];
  for(const group of waiting){
    const candidates=group.files.filter(doc=>doc.review_status==='PENDING'&&!doc.addendum);
    if(candidates.length!==1)return [];
    const [doc]=candidates;
    if(!doc.linked||doc.number!==group.delivery||
      !/^[a-f0-9-]{36}$/i.test(doc.document_id||'')||
      !/^[a-f0-9]{64}$/.test(doc.sha256||'')||ids.has(doc.document_id))return [];
    ids.add(doc.document_id);
    plan.push({delivery:group.delivery,id:doc.document_id,sha256:doc.sha256,file_name:doc.file_name});
  }
  return plan.sort((a,b)=>a.delivery-b.delivery);
}
