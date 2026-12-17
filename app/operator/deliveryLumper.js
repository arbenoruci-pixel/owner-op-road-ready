import {invoiceCents,decimal} from './invoiceWizard.js';
import {base64Bytes} from './dotCache.js';
import {sha256} from './driverRecordUpload.js';
import {bolMime} from './pickupBol.js';
import {requestWithDeadline} from './operatorRequestDeadline.js';

export function deliveryLumperReady(form){
  if(form?.payer==='none'||form?.payer==='broker')return true;
  return form?.payer==='carrier'&&Boolean(invoiceCents(form.amount))&&Boolean(form.file?.size);
}
const validPayer=payer=>['none','broker','carrier'].includes(payer);
export async function readDeliveryLumpers(client,loadId){
  const {data,error,status}=await (client.networkClient||client).rpc('rr_driver_delivery_lumpers',{p_load_id:loadId});
  if(error)throw Object.assign(Error('Could not check the saved lumper report.'),{code:error.code,status:error.status??status,cause:error});
  if(!Array.isArray(data)||data.some(r=>r.load_id!==loadId||!r.stop_key||!validPayer(r.payer)))throw Error('Could not check the saved lumper report.');
  return data;
}
export async function saveDeliveryLumper(client,loadId,stopKey,form){
  if(!deliveryLumperReady(form))throw Error('Confirm lumper payment and attach the receipt.');
  // Broker payment records a decision only. Never upload an old draft
  // image (or a previous carrier selection) as a new charge.
  const paid=form.payer==='carrier';
  const bytes=paid?new Uint8Array(await form.file.arrayBuffer()):null;
  const digest=bytes?await sha256(bytes):null;
  const {data,error,status}=await requestWithDeadline(signal=>{
    const query=(client.networkClient||client).rpc('rr_driver_delivery_lumper_save',{
      p_load_id:loadId,p_stop_key:stopKey,p_payer:form.payer,p_amount_cents:paid?invoiceCents(form.amount):0,
      p_file_name:paid?form.file.name.slice(-230):null,p_mime:paid?bolMime(form.file):null,
      p_base64:bytes?base64Bytes(bytes):null,p_sha256:digest,
    });
    return typeof query.abortSignal==='function'?query.abortSignal(signal):query;
  },{timeoutMs:45000,message:'Lumper save is not confirmed. Retry with the same receipt.'});
  if(error)throw Object.assign(Error(error.message||'Lumper save is not confirmed.'),{code:error.code,status:error.status??status,cause:error});
  if(data?.load_id!==loadId||data.stop_key!==stopKey||data.payer!==form.payer||
     (!paid&&(data.amount_cents!==0||data.document_id!==null))||
     (paid&&(!data.document_id||data.sha256!==digest||data.amount_cents!==invoiceCents(form.amount))))
    throw Error(error?.message||'Lumper save is not confirmed. Your receipt stays on this phone.');
  return data;
}
export function driverLumperPrefill(reports,documents,total){
  if(new Set(reports.map(r=>r.stop_key)).size!==reports.length)throw Error('Duplicate delivery report.');
  const rows=reports.filter(r=>r.payer!=='none'&&
    !(r.payer==='broker'&&r.document_id===null&&r.amount_cents===0)).map(r=>{
    const doc=documents.find(d=>d.id===r.document_id&&d.sha256===r.sha256&&d.kind==='supporting'&&d.is_ready&&d.is_current);
    if(!doc||!r.receipt_current||!Number.isSafeInteger(r.amount_cents)||r.amount_cents<=0||
       !Number.isSafeInteger(r.scan_revision)||r.scan_revision<0)throw Error('A driver receipt changed. Refresh the delivery.');
    return {doc,amount:decimal(r.amount_cents),payer:r.payer,included:false,reference:'',reported:r.payer,
      read:{source:'driver',cents:r.amount_cents,revision:r.scan_revision}};
  });
  const complete=Number(total)>0&&reports.length===Number(total);
  const decision=rows.some(r=>r.payer==='carrier')?'carrier':reports.some(r=>r.payer==='broker')?'broker':complete?'none':'';
  return {rows,decision,complete};
}
