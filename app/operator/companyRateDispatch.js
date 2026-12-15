import {arrivalContact} from './arrivalContact.js';
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';
import {base64Bytes} from './dotCache.js';
import {sha256} from './driverRecordUpload.js';
import {checkInInstants,localCheckInValue} from './detentionReminder.js';

const value=(f,k)=>String(f.get(k)??'').trim();
const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
export const terms={tracking:'Tracking',detention:'Detention',layover:'Layover',lumper:'Lumper',podDeadline:'POD deadline'};
export const zones={'America/New_York':'Eastern','America/Chicago':'Central','America/Denver':'Mountain',
  'America/Los_Angeles':'Pacific','America/Phoenix':'Arizona','America/Detroit':'Detroit',
  'America/Indiana/Indianapolis':'Indianapolis','America/Toronto':'Toronto','America/Vancouver':'Vancouver','UTC':'UTC'};
export const dispatchDrivers=(operators,ownerId)=>operators.filter(o=>o.carrier_user_id===ownerId&&!o.company_archived_at&&
  (o.workspace_kind==='carrier'||(o.workspace_kind==='leased'&&o.driver_user_id)));
export async function checkRateFile(file) {
  if(!file?.size||file.size>12582912||file.name.length>255||/[\/\\\u0000-\u001f\u007f]/.test(file.name)||!/^.+\.pdf$/i.test(file.name))
    throw Error('Choose one rate confirmation PDF up to 12 MB.');
  const text=new TextDecoder();
  if(text.decode(await file.slice(0,5).arrayBuffer())!=='%PDF-'||
    !text.decode(await file.slice(-1024).arrayBuffer()).replace(/[\s\0]+$/g,'').endsWith('%%EOF'))
    throw Error('Choose a complete PDF. This copy appears incomplete.');
  return file.type==='application/pdf'?file:new File([file],file.name,{type:'application/pdf'});
}
export function stopFromReading(data,kind) {
  const at=data[kind+'At'],zone=data[kind+'Tz']||'';
  let wall='';
  if(at&&zone&&Number.isFinite(Date.parse(at)))try{wall=localCheckInValue(at,zone);}catch{}
  return {kind,address:data[kind],reference:data[kind==='pickup'?'pu':'del'],place:data[kind+'Place'],
    schedule:data[kind+'Window']||(!wall?at:''),detail:data[kind+'Instructions'],wall,zone};
}
function stop(form,prefix,kind,number){
  const address=value(form,prefix),place=value(form,prefix+'Place'),schedule=value(form,prefix+'Window');
  const label=(kind==='pickup'?'Pickup ':'Delivery ')+number;
  const arrivalNotifyEmail=arrivalContact(form.get(prefix+'ArrivalNotifyEmail'),label);
  const reference=value(form,prefix==='pickup'?'pu':prefix==='delivery'?'del':prefix+'Ref');
  const zone=value(form,prefix+'Tz'),wall=value(form,prefix+'At');
  if(!address||address.length>1000)throw Error('Check the address for '+label+'.');
  let at=null;
  if(wall){
    if(!zone)throw Error('Choose the local time zone for '+label+'.');
    const instants=checkInInstants(wall,zone);
    if(instants.length!==1)throw Error('Check the clock change for '+label+'. Enter the printed window if the time is ambiguous.');
    at=instants[0];
  }
  return {kind,title:label,address,place,schedule,reference,at,zone:zone||null,
    ...(arrivalNotifyEmail?{arrivalNotifyEmail}:{}),detail:value(form,prefix+'Instructions')||address};
}
export function dispatchDraft(f,operators,ownerId,extraStops=[]){
  const operatorId=value(f,'operatorId'),driver=dispatchDrivers(operators,ownerId).find(o=>o.id===operatorId);
  if(!driver)throw Error('Choose a driver from this company.');
  const broker=value(f,'broker'),loadNumber=value(f,'loadNumber');
  if(!broker||!loadNumber)throw Error('Check the broker and load number on the PDF.');
  let gross;
  try{gross=parseUSDCents(value(f,'gross'));}catch{}
  if(!(gross>0))throw Error('Enter the total carrier rate in US dollars.');
  const pickup=stop(f,'pickup','pickup',1),numbers={pickup:1,delivery:0};
  const route=[pickup];
  for(const {key,kind} of extraStops){
    if(!['pickup','delivery'].includes(kind))throw Error('Choose pickup or delivery for each intermediate stop.');
    route.push(stop(f,key,kind,++numbers[kind]));
  }
  const delivery=stop(f,'delivery','delivery',++numbers.delivery);
  route.push(delivery);
  const booked=route.filter(s=>s.at);
  if(booked.some((s,i)=>i&&booked[i-1].at>s.at))throw Error('Check the appointment times and stop order.');
  const steps=[...route],brokerEmail=value(f,'brokerEmail'),brokerPhone=value(f,'brokerPhone');
  if(value(f,'steps'))steps.push({title:'Dispatch instructions',detail:value(f,'steps')});
  if(brokerEmail||brokerPhone)steps.push({title:'Broker contact',detail:[brokerEmail,brokerPhone].filter(Boolean).join(' · '),
    ...(brokerEmail?{brokerEmail}:{}),...(brokerPhone?{brokerPhone}:{})});
  const rules=Object.fromEntries(Object.keys(terms).map(k=>[k,value(f,k)]).filter(([,v])=>v));
  if(steps.length>50||steps.some(s=>s.detail.length>2000)||Object.values(rules).some(s=>s.length>2000))
    throw Error('Check the dispatch notes. Each field supports up to 2,000 characters.');
  const fields={gross_cents:gross,pickup_address:pickup.address,delivery_address:delivery.address,
    pickup_number:pickup.reference||null,delivery_number:delivery.reference||null,pickup_at:pickup.at,delivery_at:delivery.at,
    pickup_timezone:pickup.zone,delivery_timezone:delivery.zone,reefer_instructions:value(f,'reeferInstructions')||null,
    steps,broker_rules:rules,accessorials:Object.fromEntries(['detention','layover','lumper'].map(k=>[k,f.has(k+'Clause')]))};
  return {operatorId,driverName:driver.driver_name||driver.company_name,broker,loadNumber,fields};
}

export async function sendRate(client,draft,file,signal){
  const bytes=new Uint8Array(await file.arrayBuffer()),hash=await sha256(bytes);
  signal.throwIfAborted();
  const {data,error}=await client.rpc('rr_company_assign_ratecon',{p_operator_id:draft.operatorId,p_broker:draft.broker,
    p_load_number:draft.loadNumber,p_fields:draft.fields,p_file_name:file.name,p_sha256:hash,p_base64:base64Bytes(bytes)}).abortSignal(signal);
  if(error?.code==='42501')throw Error('Check company access and choose an active driver.');
  if(error?.code==='23505')throw Error('This load or PDF is already on file. Check Intake and the driver’s loads before assigning it again.');
  if(error?.code==='22023')throw Error(error.message);
  if(error||!data||!uuid.test(data.loadId)||!uuid.test(data.documentId)||data.operatorId!==draft.operatorId||
     data.sha256!==hash||data.loadNumber!==draft.loadNumber||data.status!=='assigned')
    throw Error('Assignment unconfirmed. Check the driver’s loads before trying again.');
  return {...data,driverName:draft.driverName,broker:draft.broker,bytes:bytes.length,gross:draft.fields.gross_cents};
}
export async function verifyRate(client,receipt,signal){
  const [trip,doc]=await Promise.all([
    client.from('rr_lease_loads').select('id,operator_id,load_number,broker_name,gross_cents,status')
      .eq('id',receipt.loadId).eq('operator_id',receipt.operatorId).abortSignal(signal).single(),
    client.from('rr_lease_documents').select('id,load_id,sha256,byte_size,is_current,is_ready,operator_visible,kind')
      .eq('id',receipt.documentId).eq('load_id',receipt.loadId).abortSignal(signal).single()
  ]);
  const l=trip.data,d=doc.data;
  return !trip.error&&!doc.error&&l?.id===receipt.loadId&&l.operator_id===receipt.operatorId&&l.status==='assigned'&&
    l.load_number===receipt.loadNumber&&l.broker_name===receipt.broker&&l.gross_cents===receipt.gross&&
    d?.id===receipt.documentId&&d.load_id===receipt.loadId&&d.kind==='ratecon'&&d.byte_size===receipt.bytes&&
    d.is_current===true&&d.is_ready===true&&d.operator_visible===true&&d.sha256===receipt.sha256;
}
