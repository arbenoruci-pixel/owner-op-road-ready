import {loadOriginal} from './portalData.js';
import {deliveryState,readBillingIds} from './companyBilling.js';
import {invoiceDraftConnectUrl,safeInvoiceDraftLink} from './invoiceEmailHandoff.js';

export const savedInvoiceRecipient='ffg@firstlinefundinggroup.com';
const documentFields='id,load_id,kind,file_name,storage_path,storage_backend,byte_size,mime_type,chunk_count,is_ready,sha256,revision,is_current';
const identity=doc=>[doc.id,doc.load_id,doc.kind,doc.sha256,doc.byte_size,doc.mime_type,doc.is_ready,doc.is_current];
const billingIdentity=row=>[row.load_id,row.status,row.revision,row.invoice_number,row.invoice_total_cents,
  deliveryState(row),row.can_edit,row.canConfirmDelivery];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function canEmailSavedInvoice(billing,loadId,owner=false){
  if(!owner||!billing||billing.load_id!==loadId)return false;
  if(billing.status==='none')return billing.can_edit===true;
  return billing.status==='invoiced'&&
    (billing.can_edit===true||billing.canConfirmDelivery===true);
}

export async function savedInvoiceOwner(client,loadId){
  const {data,error}=await client.rpc('rr_company_packet_status',{p_load_id:loadId});
  if(error||!['none','retry','sending','accepted','review','denied'].includes(data?.status))
    throw Error('Could not check invoice access. Refresh the invoice.');
  return data.owner===true;
}

export async function savedInvoiceDraftReady(client,load,doc,billing,now=Date.now()){
  if(billing?.status!=='invoiced'||billing.source!=='outlook')return null;
  try{
    const {data,error}=await client.rpc('rr_company_invoice_resend_ready',{p_load_ids:[load.id]});
    if(error||!Array.isArray(data)||data.length!==1)return null;
    const row=data[0];
    if(row.load_id!==load.id||row.documentId!==doc.id||row.sha256!==doc.sha256||
      row.revision!==billing.revision||row.invoice_number!==billing.invoice_number)return null;
    if(row.status!=='ready')return ['preparing','review'].includes(row.status)?{status:row.status}:null;
    const checked=Date.parse(row.checkedAt),webLink=safeInvoiceDraftLink(row.webLink);
    if(!webLink||row.attachmentCount!==1||!Number.isFinite(checked)||checked>now+30000||now-checked>300000)return null;
    return {status:'ready',webLink,attachmentCount:1,checkedAt:row.checkedAt};
  }catch{return null;}
}

async function currentInvoice(client,load,doc){
  if(!load?.id||doc?.load_id!==load.id||doc.kind!=='invoice'||!doc.is_current||!doc.is_ready||
    doc.mime_type!=='application/pdf')throw Error('Choose the current saved invoice PDF.');
  const {data:current,error}=await client.from('rr_lease_documents').select(documentFields)
    .eq('id',doc.id).eq('load_id',load.id).single();
  if(error||!current||!same(identity(current),identity(doc)))throw Error('The saved invoice changed. Refresh this load.');
  return current;
}

async function currentEmailAccess(client,load,billing){
  const [[fresh],owner]=await Promise.all([readBillingIds(client,[load.id]),savedInvoiceOwner(client,load.id)]);
  if(!canEmailSavedInvoice(fresh,load.id,owner)||!same(billingIdentity(fresh),billingIdentity(billing)))
    throw Error('Invoice status or access changed. Refresh before resending.');
}

export async function checkSavedInvoiceForEmail(client,load,doc,billing){
  await currentInvoice(client,load,doc);
  await currentEmailAccess(client,load,billing);
}

// Always read the filed original. Reopening an invoice never recalculates its
// charges, generates a replacement, or changes submission/payment evidence.
export async function readSavedInvoice(client,load,doc,{forEmail=false,billing}={}){
  const current=await currentInvoice(client,load,doc);
  const blob=await loadOriginal(client,current);
  if(forEmail)await currentEmailAccess(client,load,billing);
  return new File([blob],current.file_name||'Invoice.pdf',{type:'application/pdf'});
}

// The server selects the archived original, recipient and invoice amounts.
// A draft is an unsent copy; its creation cannot change delivery or payment.
export async function createSavedInvoiceDraft(client,load,doc,billing,{previousClaimId,timeoutMs=20000}={}){
  const body={mode:'resend',loadId:load.id,documentId:doc.id,revision:billing.revision,sha256:doc.sha256,approved:true};
  if(previousClaimId)body.previousClaimId=previousClaimId;
  let timer,response;
  try{
    const request=client.functions.invoke('rr-company-invoice-draft',{body}).then(async({data,error})=>error?await error.context?.json?.():data);
    response=await Promise.race([request,new Promise(resolve=>{timer=setTimeout(()=>resolve({status:'review'}),timeoutMs);})]);
  }catch{return {status:'review'};}
  finally{clearTimeout(timer);}
  if(response?.status==='ready'){
    const webLink=safeInvoiceDraftLink(response.webLink);
    return webLink&&response.attachmentCount===1?{status:'ready',webLink,attachmentCount:1}:{status:'review'};
  }
  if(response?.status==='needs_connection')return {status:'needs_connection',connectUrl:invoiceDraftConnectUrl};
  if(response?.status==='previous_sent'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(response.previousClaimId||''))
    return {status:'previous_sent',previousClaimId:response.previousClaimId};
  if(['preparing','review','stale','denied','unavailable','invalid','retry','too_large'].includes(response?.status))return {status:response.status};
  return {status:'review'};
}
