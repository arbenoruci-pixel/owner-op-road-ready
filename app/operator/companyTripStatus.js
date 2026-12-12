import {driverLoadProgress,pickupCompleteForTransit} from './driverLoadProgress.js';
import {stopStillOpen} from './stopGuide.js';

const list=value=>Array.isArray(value)?value:[];
const labels={active:'Active',completed:'Completed','up-next':'Up next',planned:'Planned',
  cancelled:'Cancelled',assigned:'Assigned',review:'Review'};
const state=(key,stage,canRequestInvoice=false)=>({
  key,label:labels[key],stage,completed:key==='completed',canRequestInvoice,
});

// A load-wide receipt can identify a stop only on a single-drop route.
function evidence(load,stops,{docs,draft}){
  const route=list(stops);
  const drops=route.filter(s=>s.kind==='delivery');
  const belongs=item=>!item.load_id||item.load_id===load.id;
  if(draft&&!belongs(draft))draft=null;
  const files=list(docs).filter(belongs);
  const originals=files.filter(d=>d.kind==='pod');
  const notices=list(draft?.notifications).filter(belongs);
  const links=list(draft?.deliveries?.covered);
  const blocked=new Set(),pending=new Set();
  for(const item of [...originals,...notices,...drops.flatMap(s=>list(s.pods))]){
    const id=item.document_id||item.id;
    if(item.rejected||item.is_current===false||item.is_ready===false||item.addendum||
      ['REJECTED','CORRECTION_REVIEW'].includes(item.review_status))blocked.add(id);
    if(item.review_status==='PENDING')pending.add(id);
  }
  // Pending billing review does not undo a receipt filed at a particular
  // delivery. Never use that pending receipt for a different or inferred stop.
  const linked=id=>Boolean(id&&!blocked.has(id));
  const valid=id=>linked(id)&&!pending.has(id);
  const total=draft?.deliveries?.total;
  const conflict=Boolean(total&&drops.length&&total!==drops.length);
  const coverage=new Map(links.filter(c=>valid(c.document_id)&&Number.isInteger(c.delivery)&&
    c.delivery>0&&c.delivery<=drops.length).map(c=>[c.delivery,c.document_id]));
  const approved=notices.find(n=>valid(n.document_id)&&(n.review_status==='APPROVED'||n.verified_for_billing));
  const legacy=originals.find(d=>valid(d.id)&&d.is_ready&&d.is_current);
  const single=drops.length===1&&[load.final_pod_id,approved?.document_id,legacy?.id].find(valid);
  const checked=route.map(stop=>{
    if(stop.kind!=='delivery')return stop;
    const pods=list(stop.pods).filter(p=>belongs(p)&&linked(p.id));
    const confirmed=coverage.get(stop.number)||single;
    if(!conflict&&confirmed&&!pods.length)pods.push({id:confirmed});
    return {...stop,pods};
  });
  const proof=drops.length>0&&!conflict&&checked.filter(s=>s.kind==='delivery').every(s=>s.pods.length>0);
  return {checked,proof,conflict,draft,files,hasReceipts:Boolean(blocked.size||pending.size||originals.length)};
}

// Use this projection for progress only. The original route keeps all files
// available to the office, including receipts that still need correction.
export function companyTripStops(load,stops,options={}){
  return evidence(load,stops,options).checked;
}

// Keep trip completion independent of invoice readiness.
export function companyTripStatus(load,stops,{driver,...options}={}){
  if(load.cancelled_at||load.status==='cancelled')return state('cancelled','Cancelled');
  if(load.status==='staging')return state('planned','Planned');
  if(load.load_type!=='FREIGHT')return state('review','Check load type');
  const {checked,proof,conflict,draft,files,hasReceipts}=evidence(load,stops,options);
  const openTerminal=checked.some(s=>s.terminalWorkflow&&!s.doneAt);
  // A saved final signed POD with an actual delivery date is authoritative
  // for physical trip completion. An unfinished mail/terminal UI checklist
  // remains independently reviewable; it cannot reopen delivered freight.
  const confirmedDelivery=Boolean(load.actual_delivery_date&&load.final_pod_id&&proof&&!conflict);
  const delivered=['delivered','closed'].includes(load.status)&&(!openTerminal||confirmedDelivery);
  // Raw receipt timestamps and rejected final documents cannot close a trip.
  const progress=driverLoadProgress({...load,pod_received_at:null,final_pod_id:null},checked);
  if(delivered||(!conflict&&progress.finished)){
    const invoiced=draft?.status==='factoring_recorded'||draft?.status==='correction_review'||
      Boolean(draft?.invoice_number?.trim())||list(driver?.invoicedLoads).some(l=>l.id===load.id)||
      files.some(d=>d.kind==='invoice'&&d.is_current!==false&&d.is_ready!==false);
    return state('completed',proof?'POD received':'Delivered',
      load.billing_channel==='FIRSTLINE_FACTORED'&&proof&&!invoiced);
  }
  const next=checked.find(s=>stopStillOpen(s,checked,load.status));
  const pickedUp=pickupCompleteForTransit(load,checked);
  const stage=next?.arrivedAt||next?.terminalProgress?.checkedInAt?'At '+next.kind:
    pickedUp?'In transit':openTerminal&&load.status==='delivered'?'At delivery':'Assigned';
  if(driver?.active?.id===load.id||(!driver&&pickedUp))return state('active',stage);
  if(driver?.next?.id===load.id)return state('up-next',stage);
  if(conflict||load.status!=='assigned'||hasReceipts||load.pod_received_at||load.final_pod_id)
    return state('review','Check delivery');
  return state('assigned',stage);
}
