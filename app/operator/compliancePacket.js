import {allRows,loadOriginal} from './portalData.js';
import {chicagoDay} from './financials.js';
import {isTestLoad} from './loadIdentity.js';
import {fetchRecordOriginal} from './quarterExport.js';
import {ChunkedZip,inspectBlob,sha256} from '../../scripts/v110431/chunkedZip.js';
import {validDay,dayShift} from './complianceCore.js';
import {auditRange,dateRelation,planPacket} from './compliancePacketCore.js';

export const SOURCE_OPTIONS=[
 ['freight','MyLoad BOL / POD / dispatch documents'],
 ['receipts','Fuel and expense originals'],
 ['settlements','Settlement records'],
 ['maintenance','Maintenance records and originals'],
 ['road','Existing road / equipment documents'],
 ['eld_reference','Existing ELD wallet files (not verified log coverage)'],
 ['invoices','Existing freight invoices (if requested)']
];
const docFields='id,file_name,mime_type,byte_size,sha256,chunk_count,is_ready,is_current,revision';
const walletFields=docFields+',operator_id,category,slot_key,title,issued_on,expires_on,created_at';
const all=(client,table,fields,operatorId)=>allRows(()=>client.from(table).select(fields).eq('operator_id',operatorId).order('id'));
const stampDay=v=>{if(!v)return null;const d=new Date(v);return Number.isNaN(+d)?null:chicagoDay(d);};
const realWallet=w=>!(/^test[.:_-]/i.test(w.slot_key||'')||/^TEST\s*[·:]/.test(w.title||''));
async function batched(ids,query){const out=[];for(let i=0;i<ids.length;i+=40)out.push(...await allRows(()=>query(ids.slice(i,i+40)).order('id')));return out;}
function rowItem(source,row,categories,date_scope,references=[]){
 return {source,id:row.id,file_name:row.file_name,mime_type:row.mime_type,byte_size:row.byte_size,sha256:row.sha256,categories,date_scope,references,row};
}
export async function prepareAuditPacket({client,operator,data,start,end,chosen,today=chicagoDay()}){
 if(!data?.office)throw Error('Owner access required.');
 if(!auditRange(start,end,today)||!chosen.length)throw Error('Choose a valid requested range (up to 366 days) and document categories.');
 const selected=new Set(chosen),inputs=[],records={};
 const scope={operator:operator.driver_name,requested_from:start,requested_through:end,requested_categories:[...selected]};
 const walletById=new Map(data.wallet.map(w=>[w.id,w]));
 const limitations=[
  'This package contains selected available RoadReady originals and record extracts. It is not a certification of compliance or a complete response to every DOT request.',
  'Include official original logbooks, ELD transfer files and supporting records held outside this workspace when requested. An ELD cab packet or manual does not prove log coverage.',
  'Records with unconfirmed dates are included where relevant so they can be reviewed before disclosure. Confirm the exact scope with the request.',
  'Document versions are retained regardless of internal review status. Internal compliance observations and review notes are not automatically included; supply them if legally required.'
 ];
 const add=(source,row,cats,relation,refs)=>inputs.push(rowItem(source,row,cats,relation,refs));
 for(const e of data.entries){
  if(!selected.has(e.requirement)||!e.uploaded)continue;
  const relation=e.requirement==='hos_archive'?(e.decision==='verified'?dateRelation([e.coverage_start,e.coverage_end],start,end):'unconfirmed'):e.requirement==='owner_snapshot'?'unconfirmed':'qualification';
  if(relation==='outside')continue;
  if(e.wallet_document_id){const w=walletById.get(e.wallet_document_id);if(!w)throw Error('A linked wallet original is unavailable.');add('wallet',w,[e.requirement],relation,[e.id]);}
  else add('compliance',e,[e.requirement],relation,[e.id]);
 }
 if(selected.has('freight')||selected.has('invoices')){
  const loadFields='id,load_number,broker_name,status,pickup_at,delivery_at,pickup_timezone,delivery_timezone,pickup_address,delivery_address,pickup_number,delivery_number,actual_delivery_date,steps,settlement_id,broker_rules,cancelled_at';
  const allLoads=await all(client,'rr_lease_loads',loadFields,operator.id);
  const candidates=allLoads.filter(l=>!isTestLoad(l)&&l.status!=='staging').map(l=>({l,relation:dateRelation([stampDay(l.pickup_at),stampDay(l.delivery_at),l.actual_delivery_date,stampDay(l.cancelled_at)],start,end)})).filter(x=>x.relation!=='outside');
  const relationById=new Map(candidates.map(x=>[x.l.id,x.relation]));
  if(selected.has('freight'))records.dispatch=candidates.map(({l,relation})=>({id:l.id,load_number:l.load_number,broker_name:l.broker_name,status:l.status,pickup_at:l.pickup_at,delivery_at:l.delivery_at,pickup_timezone:l.pickup_timezone,delivery_timezone:l.delivery_timezone,pickup_address:l.pickup_address,delivery_address:l.delivery_address,pickup_number:l.pickup_number,delivery_number:l.delivery_number,actual_delivery_date:l.actual_delivery_date,cancelled_at:l.cancelled_at,date_scope:relation,steps:l.steps}));
  const kinds=[...(selected.has('freight')?['bol','pod','ratecon','supporting']:[]),...(selected.has('invoices')?['invoice']:[])];
  const docs=await batched(candidates.map(x=>x.l.id),ids=>client.from('rr_lease_documents').select(docFields+',load_id,kind,storage_backend,storage_path').in('load_id',ids).in('kind',kinds).eq('is_ready',true));
  for(const row of docs)add('freight',row,[row.kind==='invoice'?'invoices':'freight'],relationById.get(row.load_id),[row.load_id]);
 }
 if(selected.has('receipts')||selected.has('road')||selected.has('eld_reference')){
  const kinds=[...(selected.has('receipts')?['fuel_receipt','expense_receipt']:[]),...(selected.has('road')?['registration','inspection','insurance','permit','lease','carrier_document']:[]),...(selected.has('eld_reference')?['eld']:[])];
  const wallet=await allRows(()=>client.from('rr_lease_wallet_documents').select(walletFields).eq('operator_id',operator.id).eq('is_ready',true).in('category',kinds).order('id'));
  for(const row of wallet.filter(realWallet)){
   const cat=row.category==='eld'?'eld_reference':['fuel_receipt','expense_receipt'].includes(row.category)?'receipts':'road';
   // Upload/issue date is not a proven fuel-purchase date. Preserve uncertain receipts for scope review.
   const relation=cat==='receipts'?'unconfirmed':cat==='eld_reference'?'unconfirmed':!validDay(row.issued_on)||!validDay(row.expires_on)?'unconfirmed':dateRelation([row.issued_on,row.expires_on],start,end);
   if(relation!=='outside')add('wallet',row,[cat],relation,[row.slot_key]);
  }
 }
 if(selected.has('maintenance')){
  const rows=await allRows(()=>client.from('rr_driver_tool_records').select('id,operator_id,record_date,kind,unit,description,vendor,odometer,next_service_odometer,next_service_date,file_name,mime_type,byte_size,sha256').eq('operator_id',operator.id).eq('kind','maintenance').order('id'));
  const scoped=rows.filter(r=>dateRelation([r.record_date],start,end)!=='outside');
  records.maintenance=scoped.map(({operator_id,...r})=>r);
  for(const row of scoped.filter(r=>r.file_name))add('maintenance',row,['maintenance'],dateRelation([row.record_date],start,end),[row.unit]);
 }
 if(selected.has('settlements')){
  const rows=await all(client,'rr_lease_settlements','id,week_start,status,currency,expected_pay_date,paid_at,payment_amount_cents,payment_reference',operator.id);
  const scoped=rows.filter(r=>dateRelation([r.week_start,validDay(r.week_start)?dayShift(r.week_start,6):null],start,end)!=='outside');
  records.settlements=scoped;
  records.adjustments=await batched(scoped.map(r=>r.id),ids=>client.from('rr_lease_adjustments').select('id,settlement_id,kind,paid_by,amount_cents,settlement_effect_cents,description,evidence_reference,wallet_document_id,intake_status').eq('operator_id',operator.id).in('settlement_id',ids));
  const proofIds=[...new Set(records.adjustments.map(a=>a.wallet_document_id).filter(Boolean))];
  const proofs=await batched(proofIds,ids=>client.from('rr_lease_wallet_documents').select(walletFields).eq('operator_id',operator.id).eq('is_ready',true).in('id',ids));
  for(const row of proofs)add('wallet',row,['settlements'],'settlement_reference',records.adjustments.filter(a=>a.wallet_document_id===row.id).map(a=>a.id));
  if(proofIds.some(id=>!proofs.some(p=>p.id===id)))limitations.push('At least one settlement proof reference is unavailable; obtain the original before responding.');
 }
 const plan=planPacket(inputs);
 return {...plan,scope,records,limitations};
}
export async function packetOriginal(client,item,signal){
 signal?.throwIfAborted();const row=item.row;let blob;
 if(item.source==='wallet')blob=await loadOriginal(client,{...row,storage_backend:'database'},'rr_lease_wallet_download_chunk');
 else if(item.source==='freight')blob=await loadOriginal(client,row);
 else if(item.source==='maintenance')blob=await fetchRecordOriginal(client,row,signal);
 else if(item.source==='compliance'){const {data,error}=await client.storage.from('rr-compliance-private').download(row.object_path);if(error||!data)throw Error('Compliance original unavailable.');blob=data;}
 else throw Error('Unknown source type.');
 signal?.throwIfAborted();
 if(blob.size!==item.byte_size||await sha256(await blob.arrayBuffer())!==item.sha256.toLowerCase())throw Error('Original checksum differs: '+item.file_name);
 return blob;
}
export async function buildAuditPart(client,plan,number,signal,onProgress=()=>{}){
 const part=plan.parts[number-1];if(!part)throw Error('Select a valid part.');
 const zip=new ChunkedZip();
 await zip.text('document-index.json',JSON.stringify({scope:plan.scope,part:number,total_parts:plan.parts.length,documents:plan.manifest,limitations:plan.limitations},null,2),{signal});
 if(number===1)await zip.text('record-extracts.json',JSON.stringify(plan.records,null,2),{signal});
 for(const [i,item] of part.files.entries()){
  signal?.throwIfAborted();onProgress(i+1,part.files.length);
  const blob=await packetOriginal(client,item,signal);
  zip.add(item.path,blob,await inspectBlob(blob,{signal}));
 }
 signal?.throwIfAborted();
 return zip.file('RoadReady-DOT-'+plan.scope.requested_from+'-'+plan.scope.requested_through+'-part-'+number+'-of-'+plan.parts.length+'.zip');
}
