import {authenticatedClient,readBounded} from '../../../../lib/rr-lease/operator-api.js';
import {reviewMailRequest} from '../../../operator/stopDocumentReview.js';
import {deliveryPacket,submitDeliveryPacket} from '../../../operator/deliveryWizard.js';
import {pickupBatchIssue,pickupFiles,pickupMailStatus,pickupReceiptCoverage,submitPickup} from '../../../operator/pickupWizard.js';
import {isArrivalPhoto} from '../../../operator/arrivalTemperature.js';

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const field=value=>typeof value==='string'&&!!value.trim()&&value.length<=320&&!/[\x00-\x1f]/.test(value);
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().toLowerCase()===b.trim().toLowerCase();
const review={status:'review'},retry={status:'retry'};
const result=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
function valid(p){
  return p && ['pickup','delivery'].includes(p.purpose) &&
    [p.userId,p.operatorId,p.loadId,p.requestId].every(uuid) &&
    [p.stopKey,p.recipient,p.driverVersion,p.routeVersion,p.occurredAt].every(field) &&
    (p.purpose!=='pickup'||(field(p.cc)&&field(p.loadNumber))) &&
    Number.isFinite(Date.parse(p.occurredAt))&&Date.parse(p.occurredAt)<=Date.now()+60000 &&
    Array.isArray(p.files)&&p.files.length>0&&p.files.length<=(p.purpose==='delivery'?29:25)&&
    p.files.every(f=>uuid(f?.id)&&(!f.sha256||/^[a-f0-9]{64}$/i.test(f.sha256)))&&
    new Set(p.files.map(f=>f.id)).size===p.files.length;
}

async function read(query){
  const {data,error}=await query;
  if(error)throw Error('Stop verification pending');
  return Array.isArray(data)?data:[];
}

// The API receives references after upload. Use only live, assigned originals
// and the existing recipient-checked, idempotent mail endpoints.
async function packet(client,p){
  const {loadId,operatorId,stopKey,purpose,recipient,cc,requestId,occurredAt,routeVersion,driverVersion}=p;
  const ids=p.files.map(f=>f.id),pickup=purpose==='pickup';
  const [loads,route]=await Promise.all([
    read(client.from('rr_lease_loads').select('id,operator_id,load_number,status,cancelled_at').eq('id',loadId).eq('operator_id',operatorId)),
    read(client.rpc('rr_lease_driver_route',{p_load_id:loadId})),
  ]);
  const stops=route.filter(s=>s.key===stopKey&&s.kind===purpose),stop=stops[0],load=loads[0];
  if(loads.length!==1||load.id!==loadId||load.operator_id!==operatorId||load.cancelled_at||
    stops.length!==1||stop.arrivalNeedsReview||stop.pickupReopened||stop.terminalRules?.awaitBrokerOk||
    !stop.terminalProgress?.handledAt||Date.parse(stop.terminalProgress.handledAt)>Date.parse(occurredAt)||
    (stop.workflowRouteVersion||'initial')!==routeVersion||(stop.workflowDriverVersion||'initial')!==driverVersion||
    (p.loadNumber&&String(load.load_number)!==String(p.loadNumber)))return review;
  // A lost HTTP response may be retried after the entire load has closed.
  // In that case, only reconcile this exact receipt. Never send again.
  const readOnly=!!stop.doneAt||!['assigned','picked_up'].includes(load.status);
  const args={p_load_id:loadId,p_stop_key:stopKey};
  const available=pickup?pickupFiles(loadId,await read(client.rpc('rr_pickup_attachments',args))).filter(f=>!isArrivalPhoto(f)):
    await read(client.from('rr_lease_documents').select('id,load_id,kind,byte_size,sha256,is_ready,is_current,operator_visible')
      .eq('load_id',loadId).eq('kind','pod').eq('is_ready',true).eq('is_current',true).eq('operator_visible',true).in('id',ids));
  const files=p.files.map(f=>available.find(d=>d.id===f.id&&d.load_id===loadId&&(!f.sha256||f.sha256===d.sha256)));
  if(files.some(d=>!d||d.is_ready!==true||!Number.isSafeInteger(d.byte_size)||d.byte_size<=0))return review;
  let receipt;
  if(pickup){
    if(!files.some(f=>f.kind==='bol')||pickupBatchIssue(files))return review;
    const current=await pickupMailStatus(client,loadId,stopKey);
    if(['unknown','checking','preparing','sending'].includes(current.status))return retry;
    if(!equal(current.recipient,recipient)||!equal(current.cc,cc)||current.awaitBrokerOk||
       (current.loadNumber&&current.loadNumber!==p.loadNumber))return review;
    if(current.status==='accepted')receipt=current;
    else if(!readOnly&&['ready','retry'].includes(current.status)&&!current.sentParts)
      receipt=await submitPickup(client,loadId,stopKey,current,files);
    else return review;
    if(receipt.status==='accepted'&&(!pickupReceiptCoverage(files,receipt).complete||
      receipt.documentIds?.length!==ids.length||!ids.every((id,i)=>receipt.documentIds[i]===id)||
      !equal(receipt.recipient,recipient)||!equal(receipt.cc,cc)))return review;
  }else{
    if(deliveryPacket(files).issue||files.some(d=>d.kind!=='pod'||!d.is_current||!d.operator_visible||
       !stop.pods?.some(f=>f.id===d.id&&f.original===true&&f.rejected===false)))return review;
    const reports=await read(client.rpc('rr_driver_delivery_lumpers',{p_load_id:loadId}));
    if(!reports.some(r=>r.stop_key===stopKey&&r.load_id===loadId&&
      (r.payer==='broker'||r.payer==='none'||(r.payer==='carrier'&&r.document_id&&r.receipt_current===true&&r.amount_cents>0))))return review;
    receipt=await submitDeliveryPacket(files,(group,statusOnly)=>readOnly&&!statusOnly?'review':
      reviewMailRequest({client,loadId,stop,recipient,statusOnly,allowOfficeHold:true,files:group.map(({id})=>({id,stopKey}))}));
  }
  const complete=()=>client.rpc('rr_driver_workflow_apply',{p_operator_id:operatorId,p_load_id:loadId,p_stop_key:stopKey,
    p_action:'complete',p_request_id:requestId,p_occurred_at:occurredAt,p_payload:{routeVersion,driverVersion}});
  if(!pickup && receipt.status==='office_hold' && receipt.parts===1 && receipt.sentParts===0 &&
     stop.terminalRules?.sendDocument===false && stop.terminalRules?.awaitBrokerOk===false){
    if(readOnly && !stop.doneAt)return review;
    // Replaying the same command recovers a lost response. This never
    // records broker acceptance or clears the office's outstanding alert.
    const {data,error}=await complete();
    if(error)return ['22023','42501','23505','P0001'].includes(error.code)?review:retry;
    if(data?.requestId!==requestId||data.action!=='complete'||data.status!=='applied'||
       data.stop?.key!==stopKey||!Number.isFinite(Date.parse(data.stop.doneAt)))return retry;
    return {status:'office_hold',requestId,stopKey,doneAt:data.stop.doneAt,documentIds:ids,parts:1,sentParts:0,recipient};
  }
  if(receipt.status!=='accepted')return ['stale','review','attachment_limit','unavailable'].includes(receipt.status)?review:retry;
  if(receipt.parts!==1||receipt.sentParts!==1)return review;
  // A mail receipt is not a completion receipt. Both clients use the same
  // immutable request ID. A retry reads the original workflow result.
  const mail={status:'accepted',requestId,documentIds:ids,parts:1,sentParts:1,recipient,
    ...(pickup&&{cc,count:ids.length,source:receipt.source||'app',sentAt:receipt.sentAt})};
  if(!readOnly){
    try{
      await complete();
    }catch{/* The phone will reconcile this ID without resubmitting mail. */}
  }
  return mail;
}

export async function finishPacketRequest(request,config){
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return result(review,415);
  try{
    const {token,client}=authenticatedClient(request,config);
    const {data,error}=await client.auth.getUser(token);
    if(error||!data?.user?.id||data.user.is_anonymous===true||!data.user.email_confirmed_at)
      return result({error:'authentication_required'},401);
    const body=JSON.parse((await readBounded(request,16384)).toString('utf8'));
    if(!valid(body)||body.userId!==data.user.id)return result(review);
    return result(await packet(client,body));
  }catch(e){
    if(e?.status===401)return result({error:'authentication_required'},401);
    if(e instanceof SyntaxError||[400,413].includes(e?.status))return result(review);
    return result(retry);
  }
}
