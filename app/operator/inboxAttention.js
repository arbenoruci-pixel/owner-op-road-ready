// A dispatch check is tied to a stop. Load review is tied to the same load.
// Never join by a broker's load number, which can recur for another driver.
const priority={urgent:0,warning:1,info:2};
const key=(operator,id)=>JSON.stringify([operator,id]);

export function attentionDecisions(decisions,operators,report,dispatch){
  const roster=new Map(operators.map(o=>[o.id,o.driver_name||o.company_name]));
  const checks=new Map();
  for(const row of report?.rows||[]){
    if(row.group!=='review'||!roster.has(row.operatorId))continue;
    const docs=row.rules.some(code=>['bol_unlinked','pod_unlinked','ratecon_missing'].includes(code));
    const email=['missing','review','unverified'].includes(row.dispatch.route)||row.dispatch.holds;
    const paperwork=['paid','manual_paid'].includes(row.money.payment)&&docs&&
      row.actions.every(a=>['Link the pickup BOL','Link the signed POD to the delivery','Attach the current rate confirmation'].includes(a));
    const focus=email?'load':docs?'documents':row.money.payment==='review'?'billing':'load';
    checks.set(key(row.operatorId,row.id),{
      id:row.id+':load-review',kind:'load-review',operatorId:row.operatorId,driverName:row.driver||roster.get(row.operatorId),
      loadId:row.id,loadNumber:row.number,title:row.actions[0]||'Check this load',tone:paperwork?'info':'warning',
      detail:paperwork?'Paid · paperwork only':row.broker,action:row.actions.slice(1).join(' · ')||
        (email?'Check Reply All':docs?'Open documents':focus==='billing'?'Open billing':'Open load'),
      focus,issue:email?'broker-hold':undefined,
    });
  }
  for(const alert of dispatch?.alerts||[]){
    if(!roster.has(alert.operator)||!['action','review'].includes(alert.level))continue;
    // dispatchChecks emits load UUID + ":" + stop key. The key may itself contain ":".
    const divider=alert.id.indexOf(':');
    if(divider<=0)continue;
    const loadId=alert.id.slice(0,divider),id=key(alert.operator,loadId);
    const item=checks.get(id)||{id:loadId+':dispatch-check',kind:'dispatch-check',operatorId:alert.operator,
      driverName:roster.get(alert.operator),loadId,loadNumber:alert.number,tone:'warning',
      title:'Check dispatch documents',focus:'stop',stopKey:alert.id.slice(divider+1)};
    if(alert.level==='action')item.tone='urgent';
    item.dispatch=true;
    item.detail=[item.detail,alert.label+' · '+alert.message].filter(Boolean).join(' · ');
    item.action ||= 'Check this stop';
    checks.set(id,item);
  }
  // Preserve every existing action and its own reminder / resolution controls.
  return [...decisions,...checks.values()].sort((a,b)=>priority[a.tone]-priority[b.tone]);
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
