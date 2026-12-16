import {prepareOperationalRows,applyApprovedPatterns,template,digestPayload,validCategories} from './broker-operational.js';
import {dispatchDocumentFollowup} from './broker-document-followup.js';
import {brokerScope} from './broker-identity.js';

// Background job: bounded, fail-safe, save evidence before guarded follow-up.
// Save original evidence; model results can only assign approved enum categories.
export async function analyzeBrokerWatch({call,lease,matches,adapter,request,portal}){
  const pending=await call('rr_broker_operational_queue',{p_lease:lease,p_matches:matches});
  if(!Array.isArray(pending))throw Error('operational_queue');
  const batch=[];
  for(const item of pending.slice(0,8)){
    try{
      const body=await adapter.operationalSource(item);
      const scope=brokerScope(item.brokerEmail);
      if(!scope)throw Error('operational_scope');
      batch.push({item,body,rows:await prepareOperationalRows(scope,body)});
    }catch(error){
      await call('rr_broker_operational_record',{p_lease:lease,p_load_id:item.loadId,p_message_id:item.messageId,p_items:[],p_error:/^[a-z0-9_]{1,60}$/.test(error.message)?error.message:'operational_read'});
    }
  }
  const keys=[...new Set(batch.flatMap(b=>b.rows.map(r=>r.key)))].slice(0,120);
  const memory=keys.length?await call('rr_broker_operational_memory',{p_lease:lease,p_keys:keys}):{};
  // If approved memory is unavailable, preserve candidates for manual review
  // and avoid calling the paid provider.
  const memoryOk=memory&&typeof memory==='object'&&!Array.isArray(memory);
  for(const b of batch)b.rows=applyApprovedPatterns(b.rows,memoryOk?memory:{});
  for(const b of batch){
    const saved=await call('rr_broker_operational_record',{p_lease:lease,p_load_id:b.item.loadId,p_message_id:b.item.messageId,p_items:b.rows,p_error:null,p_body:b.body});
    if(saved!==true)throw Error('operational_record');
    try{await dispatchDocumentFollowup({call,lease,item:b.item,body:b.body,request,verify:adapter.verifyFollowup});}catch{/* Keep evidence; an uncertain send is never retried automatically. */}
  }
}


// Run after preserving the original evidence. Old unknowns are replayed when
// approved memory changes; paid pattern attempts are reserved persistently.
export async function revisitBrokerWatch({call,lease,request,portal}){
  await call('rr_broker_pattern_replay',{p_lease:lease});
  const rows=await call('rr_broker_pattern_candidates',{p_lease:lease});
  if(!Array.isArray(rows)||!rows.length)return;
  const list=rows.slice(0,12);
  if(list.some(r=>!r||!/^[a-f0-9]{64}$/.test(r.key||'')||typeof r.quote!=='string'||r.quote.length>500)||new Set(list.map(r=>r.key)).size!==list.length)throw Error('pattern_candidates');
  const clauses=list.map((r,id)=>({id,text:template(r.quote)}));
  const payload=JSON.stringify(clauses);
  const claim=await call('rr_broker_pattern_claim',{p_lease:lease,p_keys:list.map(r=>r.key),p_hash:await digestPayload(payload)});
  if(!claim||!/^[a-f0-9]{64}$/.test(claim.ticket||'')||!/^[a-f0-9-]{36}$/.test(claim.batchId||''))return;
  // A failed/uncertain result deliberately retains the durable attempt. The
  // office can review it manually; it will not trigger repeated paid calls.
  try{
    const response=await request(portal+'/api/broker-watch-ai',{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:claim.ticket,clauses}),signal:AbortSignal.timeout(20000)});
    if(!response.ok)return;
    const result=await response.json(),suggestions=result?.suggestions;
    if(!suggestions||typeof suggestions!=='object'||Array.isArray(suggestions)||!Object.keys(suggestions).every(k=>/^(?:0|[1-9][0-9]*)$/.test(k)&&Number(k)<list.length&&validCategories.has(suggestions[k])))return;
    const mapped=Object.fromEntries(Object.entries(suggestions).map(([id,category])=>[list[Number(id)].key,category]));
    if(await call('rr_broker_pattern_finish',{p_lease:lease,p_batch:claim.batchId,p_suggestions:mapped})!==true)throw Error('pattern_finish');
  }catch{/* Preserve the attempted pattern and current evidence. */}
}
