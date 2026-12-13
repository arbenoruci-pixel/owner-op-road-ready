import {prepareOperationalRows,applyApprovedPatterns,template,digestPayload,validCategories} from './broker-operational.js';
import {brokerScope} from './broker-identity.js';

// Background job: bounded, fail-safe, no sending and no driver/load mutations.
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
      batch.push({item,rows:await prepareOperationalRows(scope,body)});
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
  const unknown=[];
  const seen=new Set();
  for(const b of batch)for(const row of b.rows){
    if(row.category||seen.has(row.key)||unknown.length>=12)continue;
    seen.add(row.key);unknown.push(row);
  }
  if(unknown.length&&memoryOk){
    try{
      const clauses=unknown.map((r,id)=>({id,text:template(r.quote)}));
      const payload=JSON.stringify(clauses);
      const ticket=await call('rr_broker_operational_ai_issue',{p_lease:lease,p_hash:await digestPayload(payload)});
      if(typeof ticket==='string'&&/^[a-f0-9]{64}$/.test(ticket)){
        const response=await request(portal+'/api/broker-watch-ai',{method:'POST',redirect:'error',
          headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket,clauses}),signal:AbortSignal.timeout(20000)});
        if(response.ok){
          const result=await response.json(),suggestions=result?.suggestions;
          if(suggestions&&typeof suggestions==='object'&&!Array.isArray(suggestions)&&Object.keys(suggestions).every(k=>/^(?:0|[1-9][0-9]*)$/.test(k)&&Number(k)<unknown.length&&validCategories.has(suggestions[k]))){
            const byKey=Object.fromEntries(unknown.map((r,i)=>[r.key,suggestions[i]]));
            for(const b of batch)b.rows=b.rows.map(r=>!r.category&&validCategories.has(byKey[r.key])?{...r,category:byKey[r.key],origin:'ai'}:r);
          }
        }
      }
    }catch{/* Provider, quota or preview deployment unavailable: retain unknown evidence for review. */}
  }
  for(const b of batch){
    const saved=await call('rr_broker_operational_record',{p_lease:lease,p_load_id:b.item.loadId,p_message_id:b.item.messageId,p_items:b.rows,p_error:null});
    if(saved!==true)throw Error('operational_record');
  }
}
