// A dispatch check is tied to a stop. Load review is tied to the same load.
// Never join by a broker's load number, which can recur for another driver.
const priority={urgent:0,warning:1,info:2};
const key=(operator,id)=>JSON.stringify([operator,id]);

const routing=new Set(['Review held broker email before sending','Review broker mail on hold',
  'Check prior broker mail before retrying','Check the broker thread and team',
  'Confirm the booking email thread','Verify Reply All recipients']);
const sameTask=new Map([
  ['Link the pickup BOL','missing-bol'],['Link the signed POD to the delivery','missing-pod'],
  ['Compare the BOL and rate confirmation','bol-rate'],['Check FirstLine receipt','firstline-receipt'],
  ['Check invoice readiness','invoice'],['Check the delivery date','delivery-reconcile'],
  ['Check the appointment and arrival','appointment'],
]);
const guidance=new Map([
  ['Confirm the booking email thread','Find the booking in Outlook. Verify the broker and Reply All recipients before sending.'],
  ['Check the broker thread and team','Open the latest broker email in Outlook. Check the To and CC list before replying.'],
  ['Verify Reply All recipients','Compare To and CC with the latest booking email in Outlook.'],
  ['Check prior broker mail before retrying','Open Sent in Outlook and look for this load number before retrying.'],
  ['Review held broker email before sending','Check Sent and the original broker thread in Outlook before replying.'],
  ['Verify prior document delivery before a retry','Check Sent and confirm which files the broker received.'],
  ['Confirm detention notice with the broker','Check the wait time and broker terms. Record any notice already sent.'],
  ['Review the broker’s detention response','Open Emails and compare the latest reply with the requested amount.'],
  ['Link the pickup BOL','Open Documents and match the BOL to the pickup.'],
  ['Link the signed POD to the delivery','Open Documents and match each signed POD to its delivery.'],
  ['Attach the current rate confirmation','Open Documents and add the latest signed rate confirmation.'],
  ['Check FirstLine receipt','Look for the FirstLine reply in Outlook and match it to the invoice.'],
  ['Check invoice readiness','Check the POD and amount in Billing before submitting.'],
  ['Verify stop completion','Check the stop with the driver before confirming Finish.'],
  ['Verify broker clearance','Confirm release with the broker before the driver leaves.'],
  ['Reconcile funding and invoice','Compare the payment and invoice in Billing. Check deductions before marking it paid.'],
  ['Check driver pay','Open Driver pay and match the settlement to the payment.'],
  ['Verify PO numbers','Compare the PO list with every BOL page before the driver leaves.'],
  ['Verify the temperature instructions','Compare the rate confirmation with the latest broker instructions before setting the unit.'],
  ['Check the delivery date','Check the final signed POD and save the delivery date.'],
  ['Check the remaining stop','Ask the driver which stop is still open and verify Finish.'],
  ['Check the driver payment deadline','Open Driver pay and check the unpaid settlement and due date.'],
  ['Compare the BOL and rate confirmation','Open Documents and verify any differences before departure.'],
  ['Review the document correction','Open Documents and check the corrected pages against the current invoice.'],
  ['Verify lumper reimbursement and revised rate','Compare the lumper receipt with the latest rate confirmation.'],
  ['Resolve the return before invoicing','Open the return hold and check the receipt before releasing the invoice.'],
  ['Check return against the existing invoice','Check the return documents against Billing before making any adjustment.'],
]);

export function partitionMailHolds(holds,report,context){
  const reviews=new Map((report?.rows||[]).map(row=>[key(row.operatorId,row.id),row]));
  const active=[],history=[],unverified=[];
  for(const h of holds){
    if(h.event!=='delivery_arrival'||!h.jobId){active.push(h);continue;}
    const row=reviews.get(key(h.operatorId,h.loadId));
    const driver=context?.today?.drivers.find(d=>d.operatorId===h.operatorId);
    const load=driver?.loads.find(l=>l.id===h.loadId&&l.operator_id===h.operatorId);
    const current=load&&(!['closed','delivered'].includes(load.status)||
      driver.tripStates?.[h.loadId]?.completed===false);
    // New activity overrides an older report. Only the verified, exact job
    // can carry a "POD handled" label. Missing evidence never resolves a hold.
    if(current){active.push(h);continue;}
    if(row?.priorArrivalJob===h.jobId){history.push(h);continue;}
    if(!row&&context&&(!load||!load.pod_received_at||
       Date.parse(h.createdAt)<=Date.parse(load.pod_received_at))){
      unverified.push(h);
    }else active.push(h);
  }
  return {active,history,unverified};
}

export function attentionDecisions(decisions,operators,report,dispatch,holds=[]){
  const roster=new Map(operators.map(o=>[o.id,o.driver_name||o.company_name]));
  const checks=new Map(),known=new Map();
  for(const d of decisions){
    const id=key(d.operatorId,d.loadId);
    if(!known.has(id))known.set(id,new Set());
    known.get(id).add(d.kind);
  }
  // Preserve separate confirmation controls for distinct jobs on the same trip.
  for(const h of holds){
    const id=key(h.operatorId,h.loadId);
    if(!checks.has(id))checks.set(id,{
      id:h.loadId+':broker-holds',kind:'broker-holds',tone:'urgent',operatorId:h.operatorId,
      driverName:roster.get(h.operatorId),loadId:h.loadId,loadNumber:h.loadNumber,holds:[],
      focus:'load',issue:'broker-hold',title:'Broker email on hold',
      action:'Check Sent in Outlook. If still needed, use Reply All on the original thread.',
    });
    const item=checks.get(id);
    if(!item.holds.some(x=>x.jobId===h.jobId&&x.event===h.event))item.holds.push(h);
    item.detail=item.holds.map(x=>x.label).join(' · ');
  }
  for(const row of report?.rows||[]){
    if(row.group!=='review'||!roster.has(row.operatorId))continue;
    const id=key(row.operatorId,row.id),held=checks.get(id);
    const tasks=known.get(id)||new Set();
    const labels=row.actions.filter(a=>!(sameTask.has(a)&&tasks.has(sameTask.get(a)))&&!(held&&routing.has(a)));
    if(!labels.length)continue;
    const mail=labels.find(a=>routing.has(a));
    const other=labels.filter(a=>!routing.has(a));
    const actions=mail?[mail,...other]:other;
    const detention='Confirm detention notice with the broker';
    if(actions.includes(detention))actions.unshift(...actions.splice(actions.indexOf(detention),1));
    const [first,...more]=actions;
    const docs=first==='Link the pickup BOL'||first==='Link the signed POD to the delivery'||first==='Attach the current rate confirmation';
    const focus=docs?'documents':row.money.payment==='review'&&!mail?'billing':'load';
    const due=first===detention&&Number.isFinite(Date.parse(row.dispatch.detentionAt))?
      new Date(row.dispatch.detentionAt).toLocaleTimeString('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit'})+' CT':null;
    const title=first===detention?'Check detention'+(due?' · '+due:''):first;
    const instruction=first==='Confirm the booking email thread'?
      'Search Outlook for #'+row.number+'. Check To and CC before using Reply All.':guidance.get(first);
    const action=[instruction||'Open the load to check the details.',...more].join(' · ');
    const item={id:row.id+':load-review',kind:'load-review',operatorId:row.operatorId,driverName:row.driver||roster.get(row.operatorId),
      loadId:row.id,loadNumber:row.number,title,tone:first===detention?'urgent':'warning',
      detail:row.broker,action,focus,issue:mail?'broker-hold':undefined};
    if(held)held.additional=item;
    else checks.set(id,item);
  }
  for(const alert of dispatch?.alerts||[]){
    if(!roster.has(alert.operator)||!['action','review'].includes(alert.level))continue;
    const divider=alert.id.indexOf(':');
    if(divider<=0)continue;
    const loadId=alert.id.slice(0,divider),id=key(alert.operator,loadId),stopKey=alert.id.slice(divider+1);
    if(known.get(id)?.has('stop-workflow:'+stopKey)&&alert.level!=='action')continue;
    const item=checks.get(id)||{id:loadId+':dispatch-check',kind:'dispatch-check',operatorId:alert.operator,
      driverName:roster.get(alert.operator),loadId,loadNumber:alert.number,tone:'warning',
      title:'Check dispatch documents',focus:'stop',stopKey};
    if(alert.level==='action')item.tone='urgent';
    item.dispatch=true;
    if(!item.stopKeys)item.stopKeys=[];
    if(item.stopKeys.includes(stopKey))continue;
    item.stopKeys.push(stopKey);
    item.detail=[item.detail,alert.label+' · '+alert.message].filter(Boolean).join(' · ');
    item.action ||= 'Open the stop and verify the documents in Outlook Sent.';
    checks.set(id,item);
  }
  const items=[...decisions];
  for(const {additional,...item} of checks.values()){
    items.push(item);
    if(additional)items.push(additional);
  }
  return items.sort((a,b)=>priority[a.tone]-priority[b.tone]);
}

export function attentionGroups(items){
  const grouped=new Map();
  for(const item of items){
    const id=item.loadId?key(item.operatorId,item.loadId):item.id;
    if(!grouped.has(id))grouped.set(id,{id,items:[]});
    grouped.get(id).items.push(item);
  }
  return [...grouped.values()];
}

// Missing or failed checks can never establish an empty inbox.
export function attentionStatus({waiting,error,warnings,review,dispatch,bolPending,bolError,brokerError}){
  if(error||warnings||review.error||review.report?.truncated||dispatch?.error||bolError||brokerError)return 'partial';
  if(waiting||review.pending||dispatch===null||bolPending)return 'checking';
  return 'ready';
}
