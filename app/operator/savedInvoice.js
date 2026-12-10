import {loadOriginal} from './portalData.js';
import {deliveryState,readBillingIds} from './companyBilling.js';

export const savedInvoiceRecipient='ffg@firstlinefundinggroup.com';
const documentFields='id,load_id,kind,file_name,storage_path,storage_backend,byte_size,mime_type,chunk_count,is_ready,sha256,revision,is_current';
const identity=doc=>[doc.id,doc.load_id,doc.kind,doc.sha256,doc.byte_size,doc.mime_type,doc.is_ready,doc.is_current];
const billingIdentity=row=>[row.load_id,row.status,row.revision,row.invoice_number,row.invoice_total_cents,
  deliveryState(row),row.can_edit,row.canConfirmDelivery];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function canEmailSavedInvoice(billing,loadId){
  if(!billing||billing.load_id!==loadId)return false;
  if(billing.status==='none')return billing.can_edit===true;
  return billing.status==='invoiced'&&deliveryState(billing)==='failed'&&
    (billing.can_edit===true||billing.canConfirmDelivery===true);
}

// Always read the filed original. Reopening an invoice never recalculates its
// charges, generates a replacement, or changes submission/payment evidence.
export async function readSavedInvoice(client,load,doc,{forEmail=false,billing}={}){
  if(!load?.id||doc?.load_id!==load.id||doc.kind!=='invoice'||!doc.is_current||!doc.is_ready||
    doc.mime_type!=='application/pdf')throw Error('Choose the current saved invoice PDF.');
  const {data:current,error}=await client.from('rr_lease_documents').select(documentFields)
    .eq('id',doc.id).eq('load_id',load.id).single();
  if(error||!current||!same(identity(current),identity(doc)))throw Error('The saved invoice changed. Refresh this load.');
  const blob=await loadOriginal(client,current);
  if(forEmail){
    const [fresh]=await readBillingIds(client,[load.id]);
    if(!canEmailSavedInvoice(fresh,load.id)||!same(billingIdentity(fresh),billingIdentity(billing)))
      throw Error('FirstLine status changed. Refresh the invoice before sending.');
  }
  return new File([blob],current.file_name||'Invoice.pdf',{type:'application/pdf'});
}
