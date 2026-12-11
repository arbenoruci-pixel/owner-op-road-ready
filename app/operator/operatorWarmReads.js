import {isAccessDenied} from './operatorRead.js';

// These fields and query chains match the normal Load card, Pay inbox,
// WalletEntries and Truck history. Warming uses the personal cached client;
// no send, claim, mutation or inspection endpoint is part of this plan.
const DOCUMENT_FIELDS='id,load_id,kind,file_name,storage_path,storage_backend,byte_size,mime_type,chunk_count,is_ready,sha256,revision,is_current';
const WALLET_FIELDS='id,operator_id,slot_key,category,title,file_name,mime_type,byte_size,sha256,chunk_count,is_ready,is_current,revision,issued_on,expires_on';
const PAY_PDF_FIELDS='id,operator_id,title,category,slot_key,issued_on,expires_on,is_current,revision,file_name,mime_type,byte_size,sha256,chunk_count,is_ready';
const ORIGINAL_KINDS=new Set(['ratecon','bol','pod','supporting']);
const PAGE_SIZE=200;
const MAX_FILE=16*1024*1024;
const ORIGINAL_BUDGET=48*1024*1024;
const connection=()=>typeof navigator==='undefined'||navigator.onLine!==false;

export function warmOperatorReads(client,operator,loads,{signal,driverPreview=false,concurrency=2}={}){
  const controller=new AbortController(),local=client?.operatorLocalFirst,scope=local?.scope;
  const jobs=[],seen=new Set(),originals=new Set();
  const counts={completed:0,failed:0,originals:0,cancelled:false};
  let sequence=0,originalBytes=0;
  const cancelled=()=>controller.signal.aborted||!connection();
  const cancel=()=>controller.abort();
  if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
  const finish=()=>{signal?.removeEventListener('abort',cancel);return {...counts,cancelled:cancelled()};};
  if(!local||scope?.operatorId!==operator?.id||!scope.userId||
      ![operator.carrier_user_id,operator.driver_user_id].includes(scope.userId)||cancelled()){
    return {done:Promise.resolve().then(finish),cancel,signal:controller.signal};
  }
  const operatorId=operator.id;
  const add=(key,run,priority=2)=>{if(!seen.has(key)){seen.add(key);jobs.push({run,priority,sequence:sequence++});}};
  const attached=make=>make().abortSignal(controller.signal);
  async function read(make){
    if(cancelled())return null;
    let result=await attached(make);
    if(result?.error)throw result.error;
    // A cached read may start background revalidation. Waiting for it keeps
    // this warmer bounded even after the first launch, then uses fresh keys.
    if(local.waitForRefresh){
      await local.waitForRefresh();
      if(cancelled())return null;
      result=await attached(make);
      if(result?.error)throw result.error;
    }
    return result?.data;
  }
  function one(key,make,after,priority=2){add(key,async()=>{const value=await read(make);if(!cancelled())await after?.(value);},priority);}
  function pages(key,make,after,priority=2){
    add(key,async()=>{
      const rows=[];
      for(let start=0;!cancelled();start+=PAGE_SIZE){
        const part=await read(()=>make().range(start,start+PAGE_SIZE-1));
        if(cancelled())return;
        if(!Array.isArray(part))throw Error('Saved list unavailable');
        rows.push(...part);if(part.length<PAGE_SIZE)break;
      }
      if(!cancelled())await after?.(rows);
    },priority);
  }
  // Abort database-chunk transfers with this warmer. loadOriginal retains its
  // exact-byte size/hash checks and captured account epoch before saving.
  const transferClient=new Proxy(client,{get(target,key){
    if(key==='rpc')return (name,args)=>target.rpc(name,args).abortSignal(controller.signal);
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  function prepareOriginal(loadId,document){
    if(!document?.id||originals.has(document.id)||document.load_id!==loadId||document.is_ready!==true||
        !ORIGINAL_KINDS.has(document.kind)||!Number.isSafeInteger(document.byte_size)||document.byte_size<1||document.byte_size>MAX_FILE||
        !/^[a-f0-9]{64}$/i.test(document.sha256||'')||originals.size>=48||originalBytes+document.byte_size>ORIGINAL_BUDGET)return;
    originals.add(document.id);originalBytes+=document.byte_size;
    add('original:'+document.id,async()=>{
      if(cancelled()||!await local.ownsLoad(loadId))return;
      const {loadOriginal}=await import('./portalData.js');
      if(cancelled())return;
      await loadOriginal(transferClient,document);
      if(!cancelled())counts.originals++;
    },4);
  }
  function sharedDocuments(){
    return driverPreview?client.from('rr_lease_documents')
      .select(DOCUMENT_FIELDS+',rr_lease_loads!rr_lease_documents_load_id_fkey!inner(status)')
      .eq('is_ready',true).eq('operator_visible',true).neq('rr_lease_loads.status','staging'):
      client.from('rr_lease_documents').select(DOCUMENT_FIELDS).eq('is_ready',true);
  }
  const relevant=(Array.isArray(loads)?loads:[]).filter(load=>load?.operator_id===operatorId&&
    load.load_type==='FREIGHT'&&['assigned','picked_up','delivered'].includes(load.status));
  for(const load of relevant){
    one('route:'+load.id,()=>client.rpc('rr_lease_driver_route',{p_load_id:load.id}),route=>{
      if(!Array.isArray(route))return;
      for(const stop of route){
        if(!stop?.key)continue;
        if(stop.kind==='delivery'){
          one('delivery-outcomes:'+load.id+':'+stop.key,
            ()=>client.rpc('rr_pod_delivery_outcomes',{p_load_id:load.id,p_stop_key:stop.key}),null,1);
          continue;
        }
        if(stop.kind!=='pickup')continue;
        const args={p_load_id:load.id,p_stop_key:stop.key};
        // The status RPC returns verified broker + driver CC even before
        // arrival, with unavailable/Confirm loading first preserved as-is.
        one('pickup-mail:'+load.id+':'+stop.key,()=>client.rpc('rr_pickup_mail_status',args),null,0);
        one('pickup-files:'+load.id+':'+stop.key,()=>client.rpc('rr_pickup_attachments',args),files=>{
          for(const doc of Array.isArray(files)?files:[])prepareOriginal(load.id,doc);
        },0);
        one('pickup-bol:'+load.id+':'+stop.key,()=>client.rpc('rr_pickup_bol_list',args),null,1);
      }
    },0);
    one('load-files:'+load.id,()=>sharedDocuments().eq('load_id',load.id).order('is_current',{ascending:false}).order('id'),docs=>{
      for(const doc of Array.isArray(docs)?docs:[]){
        prepareOriginal(load.id,doc);
        if(doc?.id&&doc.load_id===load.id&&doc.is_ready===true){
          one('load-file-metadata:'+doc.id,()=>{
            const query=driverPreview?client.from('rr_lease_documents')
              .select(DOCUMENT_FIELDS+',rr_lease_loads!rr_lease_documents_load_id_fkey!inner(status)')
              .eq('is_ready',true).eq('operator_visible',true).neq('rr_lease_loads.status','staging'):
              client.from('rr_lease_documents').select(DOCUMENT_FIELDS);
            return query.eq('id',doc.id).eq('is_ready',true).single();
          },null,3);
        }
      }
    },1);
    one('stop-mail:'+load.id,()=>client.rpc('rr_driver_stop_mail_receipts',{p_load_id:load.id}),null,1);
    one('detention:'+load.id,()=>client.rpc('rr_driver_detention_stops',{p_load_id:load.id}),null,1);
  }

  pages('wallet',()=>client.from('rr_lease_wallet_documents').select(WALLET_FIELDS)
    .eq('operator_id',operatorId).eq('is_ready',true).not('category','in','(fuel_receipt,expense_receipt)')
    .order('slot_key').order('revision',{ascending:false}).order('id'));
  pages('wallet-requirements',()=>client.from('rr_lease_wallet_requirements').select('slot_key,title,expiry_required')
    .eq('operator_id',operatorId).eq('active',true).order('slot_key'));
  pages('truck',()=>client.rpc('rr_lease_maintenance_receipt_history',{p_operator_id:operatorId}));
  one('notices',()=>client.rpc('rr_driver_notices',{p_operator:operatorId,p_page:0}));
  pages('relay-inbox',()=>client.from('rr_lease_wallet_documents')
    .select('id,title,slot_key,revision,file_name').eq('operator_id',operatorId).eq('category','other')
    .or('slot_key.like.relay.statement.%,slot_key.like.settlement.%').eq('is_current',true).eq('is_ready',true)
    .eq('mime_type','application/pdf').order('issued_on',{ascending:false}).order('id'),docs=>{
      // Metadata makes previously saved statement originals open through the
      // normal viewer. This task does not fetch wallet/inspection originals.
      for(const doc of docs.slice(0,12))if(doc?.id)one('pay-file:'+doc.id,()=>client.from('rr_lease_wallet_documents').select(PAY_PDF_FIELDS)
        .eq('operator_id',operatorId).eq('id',doc.id).eq('is_ready',true).eq('is_current',true).eq('category','other')
        .eq('mime_type','application/pdf').or('slot_key.like.relay.statement.%,slot_key.like.settlement.%').maybeSingle(),null,3);
    });
  if(operator.workspace_kind==='carrier'){
    pages('own-pay',()=>client.rpc('rr_lease_own_pay_weeks',{p_operator_id:operatorId}).order('week_start',{ascending:false}));
  }else{
    pages('driver-pay',()=>client.from('rr_lease_settlement_totals').select('*').eq('operator_id',operatorId)
      .order('week_start',{ascending:false}).order('settlement_id'),statements=>{
        for(const statement of statements.slice(0,6)){
          const id=statement.settlement_id;if(!id)continue;
          pages('ledger:'+id,()=>client.from('v_driver_ledger_entries').select('*').eq('operator_id',operatorId)
            .eq('settlement_id',id).order('created_at').order('id'),null,3);
          pages('settlement-loads:'+id,()=>{
            const query=client.from('rr_lease_loads').select('id,load_number,broker_name,pickup_address,delivery_address,actual_delivery_date')
              .eq('operator_id',operatorId).eq('settlement_id',id);
            return (driverPreview?query.neq('status','staging'):query).order('id');
          },null,3);
          pages('payment:'+id,()=>client.from('rr_lease_settlements').select('id,status,paid_at,payment_reference,payment_amount_cents,expected_pay_date')
            .eq('operator_id',operatorId).eq('id',id).order('id'),null,3);
          pages('cost-review:'+id,()=>client.from('rr_lease_cost_reviews').select('kind,outcome').eq('settlement_id',id).order('kind'),null,3);
        }
      });
    pages('paid-settlements',()=>client.from('rr_lease_settlements').select('id,status,paid_at,payment_reference,payment_amount_cents')
      .eq('operator_id',operatorId).eq('status','paid').order('id'));
    pages('transfers',()=>client.from('rr_lease_wallet_documents').select('id,title,issued_on').eq('operator_id',operatorId)
      .eq('category','expense_receipt').like('slot_key','payment.%').eq('is_current',true).eq('is_ready',true)
      .order('issued_on',{ascending:false}).order('id'));
    pages('taxes',()=>client.from('rr_lease_adjustments').select('id,description,amount_cents,intake_status,wallet_document_id')
      .eq('operator_id',operatorId).eq('paid_by','operator').order('id'));
    pages('work-weeks',()=>client.from('rr_lease_loads').select('id,actual_delivery_date').eq('operator_id',operatorId)
      .eq('load_type','FREIGHT').in('status',['delivered','closed']).not('actual_delivery_date','is',null).order('id'));
    pages('fuel-weeks',()=>client.from('rr_lease_wallet_documents').select('id,issued_on').eq('operator_id',operatorId)
      .eq('category','fuel_receipt').eq('is_current',true).eq('is_ready',true).not('issued_on','is',null).order('id'));
  }
  async function worker(){
    while(jobs.length&&!cancelled()){
      jobs.sort((a,b)=>a.priority-b.priority||a.sequence-b.sequence);
      const job=jobs.shift();
      try{await job.run();if(!cancelled())counts.completed++;}
      catch(error){if(!cancelled())counts.failed++;if(isAccessDenied(error))cancel();}
    }
  }
  const workers=Math.max(1,Math.min(2,Number.isFinite(concurrency)?Math.floor(concurrency):2));
  const done=Promise.all(Array.from({length:workers},()=>Promise.resolve().then(worker))).then(finish,finish);
  return {done,cancel,signal:controller.signal};
}
