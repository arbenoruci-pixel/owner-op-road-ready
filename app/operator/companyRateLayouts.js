// Layouts are optional. A failed lookup or save must never trigger a second
// assignment, start an AI request or prevent review of the original reading.
import {rateLayoutIndex,learnRateRules,applyRateRules} from './rateLayoutMemory.js';
import {verifyRate} from './companyRateDispatch.js';

async function layoutRpc(client,name,params,signal){
  signal?.throwIfAborted();
  const request=new AbortController(),abort=()=>request.abort();
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,2500);
  try{
    const {data,error}=await client.rpc(name,params).abortSignal(request.signal);
    return error||request.signal.aborted?null:data;
  }catch{return null;}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}

export async function reviewWithLayout(client,pages,reading,signal){
  signal?.throwIfAborted();
  if(!reading.identifiedRate||reading.invalidDocument||!pages?.length||reading.extraStops?.length||
    pages.some(p=>p.incomplete||!p.observations.some(o=>o.lines.length))||
    reading.warnings.some(w=>/different .+ values|conflict|printed order|stop numbers|review every .+ stop/i.test(w)))return reading;
  try{
    const index=await rateLayoutIndex(pages);
    if(!index)return reading;
    const rules=await layoutRpc(client,'rr_company_rate_layout',{p_layout_key:index.key},signal);
    signal?.throwIfAborted();
    const patch=applyRateRules(index,rules,reading);
    if(reading.uncertainTotal)delete patch.gross;
    return {...reading,...patch,layoutIndex:index,layoutFields:Object.keys(patch)};
  }catch{signal?.throwIfAborted();return reading;}
}

// Use the final form, whether the operator typed a correction or used a
// second opinion. Retain only opaque rules while assignment is verified.
export function reviewedLayout(reading,form,extra){
  if(!reading.layoutIndex||extra.length)return null;
  try{
    const identity=v=>String(v||'').toLowerCase().replace(/[.,]/g,'').replace(/\s+(inc|llc|ltd|corp)$/,'').trim();
    const printed=reading.layoutIndex.cells.find(c=>c.field==='broker')?.value;
    if(printed&&identity(printed)!==identity(form.get('broker')))return null;
    const rules=learnRateRules(reading.layoutIndex,form).filter(r=>r.field!=='gross'||!reading.uncertainTotal);
    return rules.length?{key:reading.layoutIndex.key,rules}:null;
  }catch{return null;}
}

export async function confirmAssignment(client,saved,signal){
  if(!await verifyRate(client,saved,signal))throw Error('Verification incomplete');
  signal.throwIfAborted();
  const {loadId,documentId,layout}=saved;
  const learned=layout?await layoutRpc(client,'rr_company_learn_rate_layout',{
    p_load_id:loadId,p_document_id:documentId,p_layout_key:layout.key,p_rules:layout.rules,
  },signal):null;
  signal.throwIfAborted();
  return {loadNumber:saved.loadNumber,driverName:saved.driverName,learned:layout?learned===true:null};
}
