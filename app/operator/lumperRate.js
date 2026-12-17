import {invoiceCents} from './invoiceWizard.js';
import {sha256} from './driverRecordUpload.js';
import {base64Bytes} from './dotCache.js';
export const requestText={pending:'Request pending',sending:'Submitting request…',accepted:'Revised RateCon requested',retry:'Request needs retry',review:'Office must check email status',needs_contact:'Broker email missing',missing:'Request not found',denied:'Office access required',unavailable:'Request status unavailable'};
export async function requestLumperRate(client,loadId,stopKey){
  try{
    const {data,error}=await (client.networkClient||client).functions.invoke('rr-lumper-rate-request',{body:{loadId,stopKey}});
    return !error&&Object.hasOwn(requestText,data?.status)?data.status:'unavailable';
  }catch{return 'unavailable';}
}
export async function readLumperRate(client,loadId){
  const {data,error}=await (client.networkClient||client).rpc('rr_lumper_rate_status',{p_load_id:loadId});
  if(error||data?.load_id!==loadId||!Array.isArray(data.requests)||!Number.isSafeInteger(data.paid_cents)||data.paid_cents<0)throw Error('Could not check revised rate status.');
  return data;
}
export function revisedMode(total,base,paid,other=0){
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(base)||!Number.isSafeInteger(paid)||!Number.isSafeInteger(other)||other<0||paid<=0||base<=0)return null;
  return total===base+paid+other?'added':other===0&&total===base?'included':null;
}
export async function saveRevisedRate(client,loadId,file,amount,mode,otherReceipts=[]){
  const total=invoiceCents(amount);
  if(!total||!['added','included'].includes(mode)||!file?.size||file.size>12*1024*1024)throw Error('Check the broker total and revised PDF.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const {data,error}=await (client.networkClient||client).rpc('rr_lumper_revised_rate_save',{
    p_load_id:loadId,p_total_cents:total,p_included:mode==='included',p_file_name:file.name.slice(-230),p_sha256:await sha256(bytes),p_base64:base64Bytes(bytes),p_other_receipts:otherReceipts});
  if(error||data?.load_id!==loadId||data.approval?.total_cents!==total)throw Error(error?.message||'Could not confirm the revised rate. Refresh this load.');
  return data;
}
