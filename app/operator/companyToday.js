import {driverItinerary,stopActivity} from './driverItinerary.js';
import {currentWeek,formatDay} from './financials.js';
import {companyTripStatus,companyTripStops} from './companyTripStatus.js';
import {receiptsCoverWeek} from './companyPayOverview.js';
import {deliveryState,isBilled,readCompanyBilling} from './companyBilling.js';
import {isTestLoad} from './loadIdentity.js';
import {stopStillOpen} from './stopGuide.js';
import {loadMileageIndex,needsMileageIndex,previousDeliveries,ratePerMile,tripMileage} from './tripMileage.js';
import {originForLoad} from './emptyFrom.js';
import {deriveStopWorkflow} from './stopWorkflow.js';
import {stopEmailCoverage} from './stopEmailCoverage.js';
import {createInboxQueue,retryInboxRead} from './inboxRead.js';

const fields='id,operator_id,load_number,broker_name,status,load_type,billing_channel,pickup_at,pickup_timezone,pickup_address,delivery_at,delivery_timezone,delivery_address,updated_at,actual_delivery_date,pod_received_at,final_pod_id,gross_cents,broker_rules,steps,cancelled_at';
const active=['assigned','picked_up'];
const history=['delivered','closed'];
const array=value=>Array.isArray(value)?value:[];
const unique=values=>[...new Set(values.filter(Boolean))];
const byPickup=(a,b)=>(Date.parse(a.pickup_at)||Infinity)-(Date.parse(b.pickup_at)||Infinity);
const freight=load=>load?.id && load.load_type==='FREIGHT' && !load.cancelled_at&&!isTestLoad(load);
// Older snapshots may only include the invoice record. An explicit tracking
// state always wins, including a corrected or still-unsent invoice.
const recorded=draft=>draft?.status==='factoring_recorded'||
  (draft?.status==='correction_review'&&Boolean(draft.invoice_number?.trim()));

// Poll only the owner's saved results. Opening the inbox never initiates an AI read.
export async function readBolRateAlerts(client,ownerId,viewerId,signal){
  if(!ownerId||ownerId!==viewerId)return null;
  const {data,error}=await retryInboxRead(()=>client.rpc('rr_bol_rate_alerts',{}),{signal,timeoutMs:9000,deferTimeout:true});
  if(error||!Array.isArray(data))throw Object.assign(Error('BOL alerts could not be refreshed.'),{code:error?.code,status:error?.status});
  return {ownerId,rows:data};
}

const bolFields={
  pickup:'Pickup location',delivery:'Delivery location',shipper:'Shipper',consignee:'Receiver',
  load_number:'Load number',po_number:'PO number',bol_number:'BOL number',commodity:'Commodity',
  delivery_date:'Delivery date',pallets_handwritten:'Verify handwritten pallet count',weight_check:'Verify weight units',
  weight:'Weight',pallets:'Pallet count',ship_date:'Ship date',equipment:'Equipment',document_type:'Document type',
};
const bolReasons={
  unavailable:'The automatic check could not finish.',
  missing_rate:'No matching rate confirmation was available.',
  budget:'The AI budget was too low to complete this check.',
  unclear:'The printed details could not be verified.',
};
const bolText=value=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,180):'';
const bolPage=n=>Number.isInteger(n)&&n>0?' p. '+n:'';
const needsVerification=item=>item?.field==='pallets_handwritten'||item?.field==='weight_check';
function bolNextAction(row){
  if(row.status==='missing_rate')return 'Locate the rate confirmation and check the BOL';
  const fields=new Set(array(row.issues).map(item=>item?.field));
  const tasks=[];
  if(fields.has('pallets_handwritten')||fields.has('pallets'))tasks.push('Check the signed pallet count against the total for all stops');
  if(fields.has('weight_check')||fields.has('weight'))tasks.push('Compare net and gross weights in the same units');
  if(fields.has('delivery_date')||fields.has('ship_date'))tasks.push('Check the appointment against the latest broker confirmation');
  if(fields.has('pickup')||fields.has('delivery'))tasks.push('Verify the stop address and appointment before dispatch');
  return tasks.length?tasks.join('. ')+'.':'Open both originals and verify the shipment';
}

function bolRateIssues(load,name,stops,rows){
  if(load.status==='staging')return [];
  const result=[],seen=new Set();
  for(const row of array(rows)){
    if(!row||row.loadId!==load.id||!bolText(row.id)||seen.has(row.id)||!bolText(row.stopKey))continue;
    const review=row.status==='review';
    if(!review&&!Object.hasOwn(bolReasons,row.status))continue;
    const stop=stops.find(s=>s.key===row.stopKey);
    if(stops.length&&stop?.kind!=='pickup')continue;
    seen.add(row.id);
    const heading=stop?.number?'Pickup '+stop.number+' · ':'';
    if(row.poCheck&&['missing','unclear'].includes(row.poCheck.status)){
      const check=row.poCheck,expected=array(check.expected),found=new Set(array(check.found));
      const count=expected.filter(id=>found.has(id)).length;
      const missing=array(check.missing),extra=array(check.extra);
      result.push({id:load.id+':bol-rate:'+row.id,kind:'bol-rate',target:'documents',tone:'urgent',
        operatorId:load.operator_id,driverName:name,loadId:load.id,loadNumber:load.load_number,stopKey:row.stopKey,
        title:check.status==='missing'?'Pickup PO missing from BOL':'Verify pickup POs before departure',
        detail:heading+[expected.length?count+'/'+expected.length+' matched':'Manual PO check needed',
          missing.length?(check.status==='missing'?'Not found on BOL: ':'Verify on original: ')+missing.join(', '):'',
          extra.length?'Additional on BOL: '+extra.join(', '):''].filter(Boolean).join(' · '),
        receivedAt:Number.isFinite(Date.parse(row.createdAt))?row.createdAt:null,
        action:'Compare the full BOL with the rate confirmation and contact the driver before departure.'});
      continue;
    }
    const differences=unique(array(row.issues).map(item=>{
      if(!item||!Object.hasOwn(bolFields,item.field))return null;
      const bol=bolText(item.bol),rate=bolText(item.rate);
      const manual=needsVerification(item);
      if(!bol||!rate||(!manual&&bol===rate))return null;
      if(item.field==='delivery_date')
        return bolFields[item.field]+' · BOL'+bolPage(item.bolPage)+' requested “'+bol+'” vs. rate con'+bolPage(item.ratePage)+' scheduled “'+rate+'”';
      if(manual)
        return bolFields[item.field]+' · BOL'+bolPage(item.bolPage)+(bol==='?'?' unclear':' “'+bol+'”')+' · rate con'+bolPage(item.ratePage)+' “'+rate+'”';
      return bolFields[item.field]+' · BOL'+bolPage(item.bolPage)+' “'+bol+'” vs. rate con'+bolPage(item.ratePage)+' “'+rate+'”';
    }));
    const detail=review?(differences.join(' · ')||'Check the BOL against the rate confirmation.'):bolReasons[row.status];
    result.push({
      id:load.id+':bol-rate:'+row.id,kind:'bol-rate',target:'documents',tone:review&&(!differences.length||!row.issues.every(needsVerification))?'urgent':'warning',
      operatorId:load.operator_id,driverName:name,loadId:load.id,loadNumber:load.load_number,stopKey:row.stopKey,
      title:!review?'BOL check incomplete':differences.length&&row.issues.every(needsVerification)?'Verify BOL details':'Possible BOL mismatch',
      detail:heading+detail,receivedAt:Number.isFinite(Date.parse(row.createdAt))?row.createdAt:null,
      summary:review&&differences.length>1&&!row.issues.every(needsVerification)?heading+differences[0]+' · '+(differences.length-1)+' more':null,
      action:bolNextAction(row),
    });
  }
  return result;
}

// A bounded operational snapshot. Load history and document bytes stay in
// their existing detail screens. Only request routes for a small working set.
export async function readCompanyToday(client,operators,{signal,queue=createInboxQueue()}={}){
  const ids=unique(operators.map(o=>o.id));
  const result={operators,loads:[],drafts:[],billing:[],settlements:[],routes:{},stopWorkflows:{},documents:[],warnings:[]};
  if(!ids.length)return result;
  // Each phase shares the same budget. Return partial sections with their warnings
  // before the inbox deadline, even when several different routes are slow.
  const until=Date.now()+24000;
  const check=start=>queue(()=>retryInboxRead(start,{timeoutMs:8500,until,signal,deferTimeout:true}),signal);
  const warn=message=>{if(!result.warnings.includes(message))result.warnings.push(message);};
  async function read(request,warning){
    try{
      const {data,error}=await check(request);
      if(!error&&Array.isArray(data))return data;
    }catch{ /* Respect partial access and retain the sections that loaded. */ }
    warn(warning);
    return null;
  }
  const loads=()=>client.from('rr_lease_loads').select(fields).in('operator_id',ids);
  const group=(statuses,n)=>read(()=>loads().in('status',statuses).order('updated_at',{ascending:false}).order('id').limit(n+1),
    'Some load details could not be checked.');
  const [open,recent,inbox,settlements,receipts]=await Promise.all([
    group([...active,'staging'],60),group(history,24),
    read(()=>client.rpc('rr_lease_pod_invoice_drafts',{p_after_load_id:null,p_limit:100,p_load_id:null}),
      'POD and invoice review is unavailable.'),
    read(()=>client.from('rr_lease_settlements').select('id,operator_id,week_start,status,paid_at,payment_reference,payment_amount_cents')
      .in('operator_id',ids).order('week_start',{ascending:false}).limit(100),
      'Some settlements could not be checked.'),
    read(()=>client.from('rr_lease_freight_payments').select('operator_id,week_start,paid_at,payment_amount_cents')
      .in('operator_id',ids).order('week_start',{ascending:false}).limit(100),
      'Some recorded payments could not be checked.'),
  ]);
  // A paid freight week can still have an accounting draft. Keep the two
  // sources in one snapshot and don't suggest reviewing drafts on a failed check.
  result.receipts=receipts?.filter(r=>ids.includes(r.operator_id))??null;
  result.payStatements=settlements?.filter(s=>ids.includes(s.operator_id))??null;
  const paid=new Set(array(result.receipts).map(r=>r.operator_id+'/'+r.week_start));
  result.settlements=array(result.payStatements).filter(s=>s.status==='draft'&&receiptsCoverWeek(receipts,s.week_start)
    &&!paid.has(s.operator_id+'/'+s.week_start));
  if(settlements?.length===100||receipts?.length===100)warn('Payment history is limited. Check older weeks in Driver pay.');
  result.activeUnavailable=open===null;
  result.activeLimited=open?.length>60;
  result.recentUnavailable=recent===null;
  result.recentLimited=recent?.length>24;
  if(open?.length>60)warn('Showing the 60 most recently updated open loads.');
  if(inbox?.length===100)warn('More invoice drafts may be available in Office tools.');
  const catalog=new Map();
  function add(rows,statuses){
    for(const load of array(rows)){
      if(freight(load)&&ids.includes(load.operator_id)&&statuses.includes(load.status)&&!catalog.has(load.id))catalog.set(load.id,load);
    }
  }
  add(open?.slice(0,60),[...active,'staging']);
  add(recent?.slice(0,24),history);
  const unresolved=unique(array(inbox).map(d=>d.load_id)).filter(id=>!catalog.has(id));
  if(unresolved.length){
    const extra=await read(()=>loads().in('id',unresolved).limit(100),'Some invoice loads are unavailable.');
    add(extra,[...active,...history]);
  }
  result.loads=[...catalog.values()];
  result.drafts=array(inbox).filter(d=>catalog.has(d.load_id));
  // One lookup for all 60 open, 24 recent and at most 100 draft-linked loads,
  // including historical invoices that no longer need route checks.
  async function getBilling(){
    try{result.billing=await readCompanyBilling(client,result.loads,check);}
    catch{
      result.billingUnavailable=true;
      warn('Invoice and payment status is unavailable.');
    }
  }
  const billing=getBilling();
  const pending=new Set(result.drafts.filter(d=>d.status==='pending_review').map(d=>d.load_id));
  // Spread route requests across drivers before loading extra trips for any one driver.
  const queues=ids.map(id=>result.loads.filter(l=>l.operator_id===id&&active.includes(l.status))
    .sort((a,b)=>Number(b.status==='picked_up')-Number(a.status==='picked_up')||byPickup(a,b)));
  const live=queues.flatMap(q=>q.slice(0,1)).concat(queues.flatMap(q=>q.slice(1)));
  const delivered=result.loads.filter(l=>l.status==='delivered'&&(pending.has(l.id)||!l.final_pod_id));
  // A driver can still be working an open terminal after a final POD upload.
  const latest=ids.map(id=>result.loads.find(l=>l.operator_id===id&&l.status==='delivered')).filter(Boolean);
  const candidates=unique([...live,...latest,...delivered]);
  const selected=candidates.slice(0,12);
  if(candidates.length>selected.length)warn('Stop checks cover the first 12 active or unfinished trips. Open a load for all stops.');
  const selectedIds=selected.map(l=>l.id);
  if(!selectedIds.length){await billing;return result;}
  const origins=read(()=>client.rpc('rr_load_empty_from_zips',{p_load_ids:selectedIds}),
    'Starting ZIPs could not be refreshed. Mileage may use previous deliveries.');
  const docs=read(()=>client.from('rr_lease_documents').select('id,load_id,kind,is_current,is_ready')
    .in('load_id',selectedIds).in('kind',['bol','pod']).eq('is_current',true).eq('is_ready',true).limit(301),
    'Document checks are incomplete.');
  const work=selected.slice();
  async function stopStatus(load,stops){
    const stop=stops.find(s=>s.terminalWorkflow&&!s.doneAt&&stopStillOpen(s,stops,load.status));
    if(!stop?.terminalProgress?.handledAt)return;
    const context={kind:stop.kind,office:true,checkedIn:stop.terminalProgress.checkedInAt,handled:stop.terminalProgress.handledAt,
      done:false,fileState:'ready',pendingFiles:0,step:4,needsClearance:Boolean(stop.terminalRules?.awaitBrokerOk&&!stop.terminalProgress.brokerOkAt)};
    try{
      if(stop.kind==='pickup'){
        const [saved,receipt]=await Promise.all([
          check(()=>client.rpc('rr_pickup_attachments',{p_load_id:load.id,p_stop_key:stop.key})),
          check(()=>client.rpc('rr_pickup_mail_status',{p_load_id:load.id,p_stop_key:stop.key})),
        ]);
        if(saved.error||!Array.isArray(saved.data)||receipt.error||!receipt.data?.status)throw Error();
        const files=saved.data.filter(d=>d.load_id===load.id&&d.is_ready===true);
        const mail=receipt.data,ids=new Set(mail.documentIds||[]);
        Object.assign(context,{fileCount:files.length,hasRequiredFile:files.some(d=>d.kind==='bol'),
          mailStatus:mail.status==='accepted'&&mail.source==='manual'?'manual':mail.status,reviewed:mail.status==='accepted',
          unsentExtras:mail.status==='accepted'&&ids.size?files.filter(d=>!ids.has(d.id)).length:0,
          receiptAt:mail.sentAt,needsClearance:context.needsClearance||Boolean(mail.awaitBrokerOk&&!stop.terminalProgress.brokerOkAt)});
      }else{
        const files=array(stop.pods).filter(p=>p.original!==false&&!p.rejected);
        const response=await check(()=>client.rpc('rr_pod_delivery_outcomes',{p_load_id:load.id,p_stop_key:stop.key}));
        if(response.error||!Array.isArray(response.data))throw Error();
        const {returned,complete,receiptAt}=stopEmailCoverage(files.map(d=>d.id),response.data);
        const manual=stop.terminalProgress.manuallySentAt&&files.length===1&&stop.terminalProgress.manuallySentDocumentId===files[0].id;
        Object.assign(context,{fileCount:files.length,hasRequiredFile:files.length>0,
          mailStatus:returned.length?'returned':complete?'accepted':manual?'manual':'ready',reviewed:complete||Boolean(manual),receiptAt});
      }
      result.stopWorkflows[load.id]={[stop.key]:context};
    }catch{warn('Some stop paperwork and email checks are incomplete.');}
  }
  async function routes(){
    while(work.length&&!signal?.aborted){
      const load=work.shift();
      const stops=await read(()=>client.rpc('rr_lease_driver_route',{p_load_id:load.id}),'Some stops could not be checked.');
      if(stops?.length){result.routes[load.id]=stops;await stopStatus(load,stops);}
      else warn('Some stops could not be checked.');
    }
  }
  await Promise.all(Array.from({length:Math.min(2,work.length)},routes));
  const [documents,,zipRows]=await Promise.all([docs,billing,origins]);
  result.origins=array(zipRows);
  result.documents=array(documents).filter(d=>selectedIds.includes(d.load_id));
  result.filesUnavailable=!documents||documents.length>300;
  if(documents?.length>300)warn('Document checks are incomplete.');
  const previous=tripOrigins(result.loads,result.origins);
  if(selected.some(l=>needsMileageIndex(l,result.routes[l.id],previous.get(l.id)))){
    try{result.places=await retryInboxRead(loadMileageIndex,{timeoutMs:1800,attempts:1,until:until+1800,signal});}
    catch{warn('Mileage estimates could not be refreshed.');}
  }
  return result;
}

function paperwork(load,stops,draft,files,unavailable){
  const drops=stops.filter(s=>s.kind==='delivery'),pickups=stops.filter(s=>s.kind==='pickup');
  const total=draft?.deliveries?.total||drops.length||null;
  const conflict=Boolean(drops.length&&total!==drops.length);
  const covered=new Set(array(draft?.deliveries?.covered).filter(c=>c.document_id&&Number.isInteger(c.delivery)
    &&c.delivery>0&&c.delivery<=total).map(c=>c.delivery));
  const assigned=drops.flatMap(s=>array(s.pods).map(p=>p.id));
  const notified=array(draft?.notifications).filter(p=>!p.addendum);
  const originals=unique([...assigned,...files.filter(f=>f.kind==='pod').map(f=>f.id),
    ...notified.map(p=>p.document_id),...array(draft?.deliveries?.covered).map(c=>c.document_id),load.final_pod_id]);
  const tagged=new Set([...assigned,...array(draft?.deliveries?.covered).map(c=>c.document_id)]);
  const unplaced=originals.some(id=>!tagged.has(id))||(!originals.length&&load.pod_received_at);
  const rejected=new Set(notified.filter(p=>p.review_status==='REJECTED').map(p=>p.document_id));
  const missing=[],corrections=[];
  let unverified=false;
  for(const stop of drops){
    if(conflict||covered.has(stop.number))continue;
    const pods=array(stop.pods);
    if(pods.length){
      if(pods.every(p=>p.rejected||rejected.has(p.id)))corrections.push(stop.number);
      else unverified=true;
    }else if(!unavailable&&!unplaced&&(stop.doneAt||(!stop.terminalWorkflow&&history.includes(load.status)&&load.actual_delivery_date))){
      missing.push(stop.number);
    }
  }
  const bolIds=files.filter(f=>f.kind==='bol').map(f=>f.id);
  const hasBol=pickups.some(s=>s.bolFiles?.length)||bolIds.length>0;
  const bol=hasBol?true:unavailable||!pickups.length?null:false;
  const unassignedBol=bolIds.some(id=>!pickups.some(p=>p.bolFiles?.some(b=>b.id===id)));
  const missingPickup=pickups.find(s=>!s.bolFiles?.length&&!unavailable&&!unassignedBol&&
    !stopStillOpen(s,stops,load.status)&&(s.terminalRules?.sendDocument||load.billing_channel==='FIRSTLINE_FACTORED'));
  return {total,verified:covered.size,files:originals.length,missing,corrections,bol,missingPickup,conflict,unplaced,unverified};
}

// Only an explicit instant identifies how close an appointment is. Keep
// free-form windows and local-only times on the driver card without guessing.
function appointment(stop,now){
  // The beginning of a first-come window is not a missed appointment.
  if (/\b(?:FCFS|first[ -]come[ ,/-]+first[ -]served)\b/i.test(stop?.schedule||'')) return;
  if(!stop?.at||stop.arrivedAt||stop.terminalProgress?.checkedInAt||!/(Z|[+-]\d\d:?\d\d)$/i.test(stop.at))return;
  const delta=Date.parse(stop.at)-now;
  if(!Number.isFinite(delta)||delta>3600000||delta< -86400000)return;
  const kind=stop.kind==='pickup'?'Pickup':'Delivery';
  const label=delta<0?'Check '+kind.toLowerCase():delta===0?kind+' due now':kind+' in '+Math.ceil(delta/60000)+' min';
  const options={hour:'numeric',minute:'2-digit',timeZoneName:'short',timeZone:stop.zone||'UTC'};
  let time;
  try{time=new Intl.DateTimeFormat('en-US',options).format(new Date(stop.at));}
  catch{time=new Intl.DateTimeFormat('en-US',{...options,timeZone:'UTC'}).format(new Date(stop.at));}
  return {title:label,detail:[stop.place||stop.address,time].filter(Boolean).join(' · '),tone:delta<0?'urgent':'warning'};
}

function loadIssues(load,name,stops,draft,coverage,nextStop,completed,now,workflowChecks={}){
  if(load.status==='staging')return [];
  const out=[];
  function add(kind,title,detail,tone,target='load',stop=null){
    out.push({id:load.id+':'+kind,operatorId:load.operator_id,driverName:name,loadId:load.id,loadNumber:load.load_number,
      stopKey:stop?.key||null,kind,title,detail,tone,target,at:stop?.at||null,zone:stop?.zone||null});
  }
  const due=load.status!=='closed'&&appointment(nextStop,now);
  if(due)add('appointment',due.title,due.detail,due.tone,'load',nextStop);
  for(const stop of stops){
    const input=workflowChecks[stop.key];
    if(!input||stop.doneAt||!input.handled)continue;
    const workflow=deriveStopWorkflow(input);
    const manual=input.mailStatus==='manual';
    const summary=[stop.place||stop.address,input.fileCount+' saved '+(input.fileCount===1?'document':'documents'),
      input.mailStatus==='accepted'?'Email accepted for sending':manual?'Email marked sent by driver':null].filter(Boolean).join(' · ');
    add('stop-workflow:'+stop.key,workflow.title,summary,workflow.tone==='attention'?'urgent':'warning','load',stop);
    Object.assign(out.at(-1),{action:workflow.next,owner:workflow.owner,lastConfirmedAt:input.receiptAt||input.handled});
  }
  const {missing,missingPickup,corrections,verified,total,files}=coverage;
  const fileLabel=files+' file'+(files===1?'':'s');
  const ratio=total?verified+'/'+total+' deliveries verified':'Check delivery count';
  const needs=load.billing_channel==='FIRSTLINE_FACTORED';
  const billed=isBilled(load.billing);
  const firstGap=corrections[0]||missing[0];
  const drop=stops.find(s=>s.kind==='delivery'&&s.number===firstGap);
  if(billed&&deliveryState(load.billing)==='failed'){
    add('invoice-delivery','Invoice delivery failed','Email not delivered · '+load.broker_name,'urgent','invoice');
  }else if(draft?.status==='correction_review'){
    add('review-pod','Review POD correction','Check the existing invoice and packet','warning','invoice');
  }else if(draft?.status==='ready'&&!billed){
    add('invoice','Ready to invoice','Review invoice draft · '+load.broker_name,'info','invoice');
  }else if(billed||(draft?.status!=='factoring_recorded'&&load.status!=='closed')){
    if(needs&&firstGap){
      const correction=corrections.length>0;
      const gaps=correction?corrections:missing;
      const label=gaps.length===1?'Delivery '+firstGap:'Deliveries '+gaps.join(', ');
      add('missing-pod',correction?'POD correction needed':'Missing POD',
        label+' · '+fileLabel+' · '+ratio,'urgent','load',drop);
    }else if(billed){
      // A superseded upload can stay in the original office notification.
      // Keep real coverage exceptions, without asking to invoice it again.
      if(coverage.conflict)add('review-pod','Check delivery count',fileLabel+' · '+ratio,'warning','invoice');
    }else if(draft?.status==='pending_review'){
      const pending=array(draft.notifications).some(d=>d.review_status==='PENDING'&&!d.addendum);
      const allDone=history.includes(load.status)||stops.length&&stops.every(s=>!stopStillOpen(s,stops,load.status));
      if(pending||coverage.conflict||coverage.unplaced||allDone||coverage.unverified){
        add('review-pod',coverage.conflict?'Check delivery count':pending?'Review POD':'Review paperwork',
          fileLabel+' · '+ratio,'warning','invoice');
      }
    }else if(needs&&coverage.unplaced&&!load.final_pod_id){
      add('review-pod','Check POD assignment',fileLabel+' · Confirm delivery','warning');
    }
    // A signed delivery can complete the trip before dispatch updates its raw status.
    if(!completed&&missingPickup&&active.includes(load.status)&&(!billed||missingPickup.terminalRules?.sendDocument))add('missing-bol','Missing BOL',
      'Pickup '+missingPickup.number+' · '+(missingPickup.place||missingPickup.address||'Check documents'),'warning','load',missingPickup);
  }
  if(billed&&active.includes(load.status)&&!load.actual_delivery_date&&load.pod_received_at){
    add('delivery-reconcile','Delivery date missing',load.broker_name,'warning','load');
    out.at(-1).action='Check the final POD and save the date';
  }
  return out;
}

function tripOrigins(loads,rows){
  const previous=previousDeliveries(loads);
  const index=new Map(array(rows).map(row=>[row.load_id,row]));
  for(const load of loads){
    const zip=originForLoad(index,load);
    if(zip)previous.set(load.id,zip);
  }
  return previous;
}

export function companyToday(data,nowMs=Date.now(),bolAlerts=null){
  const issues=[],drivers=[];
  const drafts=new Map(array(data.drafts).map(d=>[d.load_id,d]));
  const billing=new Map(array(data.billing).map(row=>[row.load_id,row]));
  const loads=array(data.loads).filter(freight).map(l=>l.billing_channel==='FIRSTLINE_FACTORED'&&billing.has(l.id)?
    {...l,billing:billing.get(l.id)}:l);
  const previous=tripOrigins(loads,data.origins);
  const seen=new Set();
  for(const operator of data.operators){
    if(!operator?.id||seen.has(operator.id))continue;
    seen.add(operator.id);
    const name=operator.driver_name||operator.company_name||'Driver';
    const own=loads.filter(l=>l.operator_id===operator.id&&[...active,...history,'staging'].includes(l.status));
    const reports={},trips=new Map();
    for(const load of own){
      const stops=array(data.routes?.[load.id]),draft=drafts.get(load.id);
      const files=array(data.documents).filter(d=>d.load_id===load.id&&d.is_ready!==false&&d.is_current!==false);
      const coverage=paperwork(load,stops,draft,files,data.filesUnavailable);
      const {completed}=companyTripStatus(load,stops,{draft,docs:files});
      const openTerminal=stops.some(s=>s.terminalWorkflow&&!s.doneAt);
      const checked=completed?[]:companyTripStops(load,stops,{draft,docs:files});
      const nextStop=checked.find(s=>stopStillOpen(s,checked,load.status)&&
        (active.includes(load.status)||s.terminalWorkflow))||null;
      reports[load.id]={revision:load.updated_at||load,finished:completed,activity:stopActivity(stops),openTerminal};
      trips.set(load.id,{stops,coverage,nextStop,draft,docs:files});
      issues.push(...loadIssues(load,name,stops,draft,coverage,nextStop,completed,nowMs,data.stopWorkflows?.[load.id]));
      if(bolAlerts?.ownerId&&operator.carrier_user_id===bolAlerts.ownerId)
        issues.push(...bolRateIssues(load,name,stops,bolAlerts.rows));
    }
    const {current,upcoming,planned}=driverItinerary(own,reports,{now:nowMs});
    // A second picked-up trip needs review. Keep the next assignment visible.
    const next=upcoming.find(l=>l.status==='assigned')||planned[0]||null;
    // A future assignment stays in the driver’s load list until its pickup day.
    const shown=current;
    const {stops=[],coverage=null,nextStop=null}=trips.get(shown?.id)||{};
    const metrics=shown?tripMileage(shown,stops,previous.get(shown.id),data.places):{};
    const miles=metrics.total??metrics.loaded??null;
    const mileage={...metrics,miles,basis:metrics.total==null?'loaded':'all',rate:ratePerMile(shown?.gross_cents,miles)};
    const sorted=own.slice().sort((a,b)=>(Date.parse(b.updated_at)||0)-(Date.parse(a.updated_at)||0));
    const last=sorted.find(l=>reports[l.id].finished)||null;
    const invoicedLoads=sorted.filter(l=>l.billing?isBilled(l.billing):!data.billingUnavailable&&recorded(drafts.get(l.id))).map(l=>{
      const invoice=l.billing||drafts.get(l.id);
      return {...l,invoice_number:invoice.invoice_number,invoice_status:invoice.status};
    });
    const driver={active:current,next,invoicedLoads};
    const routeEndpoints={};
    const tripStates=Object.fromEntries(own.map(load=>{
      const {stops,docs,draft}=trips.get(load.id);
      // Reuse the same route as the driver card, including window-only stops.
      if(stops.length)routeEndpoints[load.id]={
        pickup:stops.find(s=>s.kind==='pickup'),delivery:stops.findLast(s=>s.kind==='delivery'),
      };
      return [load.id,companyTripStatus(load,stops,{driver,docs,draft})];
    }));
    const status=current?tripStates[current.id].stage:(data.activeUnavailable?'Check loads':'No active load');
    drivers.push({operator,operatorId:operator.id,name,active:current,next,nextStop,status,mileage,coverage,tripStates,routeEndpoints,updatedAt:shown?.updated_at||null,
      loads:sorted,last,activeCount:Number(Boolean(current))+upcoming.length,
      invoiced:invoicedLoads.length>0,invoicedCount:invoicedLoads.length,invoicedLoads});
  }
  const priority={urgent:0,warning:1,info:2};
  issues.sort((a,b)=>priority[a.tone]-priority[b.tone]||(Date.parse(a.at)||Infinity)-(Date.parse(b.at)||Infinity)||a.id.localeCompare(b.id));
  // Driver statements are independent of load billing. Keep the current
  // Chicago week open and put prior drafts after every time-sensitive task.
  const cutoff=currentWeek(new Date(nowMs));
  const byOperator=new Map(drivers.map(d=>[d.operatorId,d]));
  const reported=new Set();
  for(const s of array(data.settlements)){
    const driver=byOperator.get(s?.operator_id),week=s?.week_start;
    if(!driver||!s.id||reported.has(s.id)||s.status!=='draft'||!/^\d{4}-\d{2}-\d{2}$/.test(week)||week>=cutoff)continue;
    const date=new Date(week+'T12:00:00Z');
    if(date.getUTCDay()!==1||date.toISOString().slice(0,10)!==week)continue;
    reported.add(s.id);
    issues.push({id:'settlement:'+s.id,kind:'settlement',target:'settlement',tone:'info',operatorId:driver.operatorId,
      driverName:driver.name,settlementId:s.id,weekStart:week,title:'Review settlement',detail:'Week of '+formatDay(week)+' · Draft'});
  }
  drivers.sort((a,b)=>a.name.localeCompare(b.name));
  return {drivers,issues,warnings:array(data.warnings)};
}
