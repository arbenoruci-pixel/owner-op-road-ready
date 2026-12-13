import {allRows,loadOriginal} from './portalData.js';
import {chicagoDay} from './financials.js';
import {isTestLoad} from './loadIdentity.js';
import {fetchRecordOriginal} from './quarterExport.js';
import {ChunkedZip,inspectBlob,sha256} from '../../scripts/v110431/chunkedZip.js';
import {validDay,dayShift} from './complianceCore.js';
import {vehicleLinkVersionsInScope} from './complianceFleetCore.js';
import {auditRange,dateRelation,planPacket,ucrReceiptRelation} from './compliancePacketCore.js';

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

const fleetOptions={
 equipment:['asset_registration','asset_annual'],
 accident_register:['event_accident_report'],
 roadside_register:['event_roadside_report','event_roadside_cert','event_roadside_return'],
 dvir_register:['event_dvir','event_dvir_cert','event_dvir_review']
};
const eventGroup={accident:'accident_register',roadside:'roadside_register',dvir:'dvir_register'};
const fleetEvidenceKeys=new Set(Object.values(fleetOptions).flat());
async function fleetPacketMetadata(client,operator,selected,start,end){
 if(operator.workspace_kind!=='carrier'||![...selected].some(k=>fleetEvidenceKeys.has(k)||Object.hasOwn(fleetOptions,k)||k==='maintenance'))return null;
 const read=(table,fields)=>all(client,table,fields,operator.id);
 const [assets,releases,services,events]=await Promise.all([
 read('rr_compliance_assets','id,kind,serial_number,unit_number,make,model_year,owned,furnished_by,control_start'),
 read('rr_compliance_asset_releases','asset_id,control_end'),
 read('rr_compliance_asset_services','id,asset_id,record_kind,record_date,nature,due_on,completes_schedule_id,source_record_id'),
 read('rr_compliance_fleet_events','id,kind,event_date,asset_id,second_asset_id,driver_name,reference,city,state,injuries,fatalities,hazmat_released,reports_required,return_requested,safety_defect,description')
 ]);
 const eventMap=new Map(events.map(e=>[e.id,e]));
 const assetMap=new Map(assets.map(a=>[a.id,{...a,control_end:releases.find(r=>r.asset_id===a.id)?.control_end||null}]));
 const inAssets=[...assetMap.values()].filter(a=>!validDay(a.control_start)||a.control_start<=end&&(!a.control_end||a.control_end>=start));
 const inAssetIds=new Set(inAssets.map(a=>a.id));
 const inEvents=events.filter(e=>dateRelation([e.event_date],start,end)!=='outside');
 const serviceRows=services.filter(s=>inAssetIds.has(s.asset_id)&&(s.record_kind==='schedule'?s.record_date<=end:dateRelation([s.record_date],start,end)!=='outside'));
 return {assetMap,eventMap,inAssets,inEvents,serviceRows,selected,sourceRecordIds:[...new Set(serviceRows.map(s=>s.source_record_id).filter(Boolean))]};
}

export async function prepareAuditPacket({client,operator,data,start,end,chosen,today=chicagoDay()}){
 if(!data?.office)throw Error('Owner access required.');
 if(!auditRange(start,end,today)||!chosen.length)throw Error('Choose a valid requested range (up to 366 days) and document categories.');
 const selected=new Set(chosen),inputs=[],records={};
 for(const k of chosen)for(const rule of fleetOptions[k]||[])selected.add(rule);
 const fleet=await fleetPacketMetadata(client,operator,selected,start,end);
 const scope={operator:operator.driver_name,requested_from:start,requested_through:end,requested_categories:[...chosen]};
 if(selected.has('vehicle_history')){
  const workspaces=await allRows(()=>client.from('rr_lease_operators').select('id,driver_name,workspace_kind').eq('carrier_user_id',operator.carrier_user_id).order('id'));
  const carrier=workspaces.find(o=>o.workspace_kind==='carrier');
  if(!carrier)throw Error('Company vehicle history unavailable.');
  const [links,assets]=await Promise.all([all(client,'rr_compliance_vehicle_links','id,driver_operator_id,asset_id,start_on,end_on,evidence_reference,supersedes_id,created_at',carrier.id),all(client,'rr_compliance_assets','id,kind,serial_number,unit_number,make,model_year',carrier.id)]);
  records.vehicle_history=vehicleLinkVersionsInScope(links,start,end,operator.workspace_kind==='carrier'?null:operator.id).map(r=>({...r,driver_name:workspaces.find(d=>d.id===r.driver_operator_id)?.driver_name||null,vehicle:assets.find(a=>a.id===r.asset_id)||null}));
 }
 const walletById=new Map(data.wallet.map(w=>[w.id,w]));
 const limitations=[
  'This package contains selected available RoadReady originals and record extracts. It is not a certification of compliance or a complete response to every DOT request.',
  'Include official original logbooks, ELD transfer files and supporting records held outside this workspace when requested. An ELD cab packet or manual does not prove log coverage.',
  'Records with unconfirmed dates are included where relevant so they can be reviewed before disclosure. Confirm the exact scope with the request.',
  'Document versions are retained regardless of internal review status. Internal compliance observations and review notes are not automatically included; supply them if legally required.'
 ];
 const add=(source,row,cats,relation,refs)=>inputs.push(rowItem(source,row,cats,relation,refs));
 if(fleet){
  const selectedEquipment=selected.has('equipment')||selected.has('maintenance')||fleetOptions.equipment.some(k=>selected.has(k));
  if(selectedEquipment){records.equipment=fleet.inAssets;records.maintenance_register=fleet.serviceRows;
   if(fleet.sourceRecordIds.length){
    const ops=await allRows(()=>client.from('rr_lease_operators').select('id').eq('carrier_user_id',operator.carrier_user_id).order('id'));
    const owned=new Set(ops.map(o=>o.id));
    const sourceRows=await batched(fleet.sourceRecordIds,ids=>client.from('rr_driver_tool_records').select('id,operator_id,record_date,kind,unit,description,vendor,odometer,next_service_odometer,next_service_date,file_name,mime_type,byte_size,sha256').eq('kind','maintenance').in('id',ids));
    const linked=sourceRows.filter(s=>owned.has(s.operator_id));
    records.linked_maintenance_records=linked;
    for(const row of linked.filter(r=>r.file_name))add('maintenance',row,['equipment','maintenance'],'service_reference',fleet.serviceRows.filter(s=>s.source_record_id===row.id).map(s=>s.asset_id));
    if(fleet.sourceRecordIds.some(id=>!linked.some(r=>r.id===id)))limitations.push('A linked maintenance source is unavailable; obtain its original before responding.');
   }
  }
  const kinds=Object.keys(eventGroup).filter(k=>selected.has(eventGroup[k])||fleetOptions[eventGroup[k]].some(rule=>selected.has(rule)));
  if(kinds.length)records.fleet_events=fleet.inEvents.filter(e=>kinds.includes(e.kind));
 }

 for(const e of data.entries){
  if(!selected.has(e.requirement)||!e.uploaded)continue;
  let relation=e.requirement==='hos_archive'?(e.decision==='verified'?dateRelation([e.coverage_start,e.coverage_end],start,end):'unconfirmed'):e.requirement==='owner_snapshot'?'unconfirmed':'qualification';
  if(e.event_id){const ev=fleet?.eventMap.get(e.event_id);relation=ev?dateRelation([ev.event_date],start,end):'unconfirmed';}
  if(e.asset_id){const asset=fleet?.assetMap.get(e.asset_id);relation=asset?(asset.control_start>end||(asset.control_end&&asset.control_end<start)?'outside':'overlap'):'unconfirmed';}
  if(relation==='outside')continue;
  const refs=[e.id,...[e.asset_id,e.event_id].filter(Boolean)];
  if(e.wallet_document_id){const w=walletById.get(e.wallet_document_id);if(!w)throw Error('A linked wallet original is unavailable.');add('wallet',w,[e.requirement],relation,refs);}
  else add('compliance',e,[e.requirement],relation,refs);
 }
 // Explicit UCR requests must include available year-specific originals even
 // before the office links them. Do not filter on an internal review decision.
 if(operator.workspace_kind==='carrier'&&selected.has('company_ucr')){
  for(const w of data.wallet||[]){const relation=ucrReceiptRelation(w,operator.id,start,end);if(relation&&relation!=='outside')add('wallet',w,['company_ucr'],relation,[w.slot_key]);}
 }
 if(selected.has('freight')||selected.has('invoices')){
  const loadFields='id,load_number,broker_name,status,pickup_at,delivery_at,pickup_timezone,delivery_timezone,pickup_address,delivery_address,pickup_number,delivery_number,actual_delivery_date,steps,settlement_id,broker_rules,cancelled_at';
  const allLoads=await all(client,'rr_lease_loads',loadFields,operator.id);
  const candidates=allLoads.filter(l=>!isTestLoad(l)&&l.status!=='staging').map(l=>({l,relation:dateRelation([stampDay(l.pickup_at),stampDay(l.delivery_at),l.actual_delivery_date,stampDay(l.cancelled_at)],start,end)})).filter(x=>x.relation!=='outside');
  const relationById=new Map(candidates.map(x=>[x.l.id,x.relation]));
  if(selected.has('freight')){const {data:arrivals,error:arrivalError}=await client.rpc('rr_compliance_arrivals',{p_operator_id:operator.id,p_start:start,p_end:end});if(arrivalError)throw Error('Existing arrival records unavailable: '+arrivalError.message);records.arrivals=(arrivals||[]).map(({owner_reported,...a})=>a);}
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
