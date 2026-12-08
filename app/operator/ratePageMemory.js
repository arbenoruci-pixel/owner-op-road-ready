// One review per exact PDF page within an authorized office. A layout match alone
// can never authorize replay of a previous shipment's suggestions.
import {deviceRateChecks} from './rateCheckStore.js';
import {sha256} from './driverRecordUpload.js';
import {AI_EXTRACTION_VERSION,isRateClause} from '../../lib/reader-ai/extraction.js';
import {AI_READER_LIMITS,withAiAbort} from '../../lib/reader-ai/diagnostics.js';

// The order is part of the stored format. Bump the key version if it changes.
export const ratePageLabels=Object.freeze({
  stopDetail:'Stop details',specialInstructions:'Special instructions',feeTerms:'Fee terms',
  loadNumber:'Load number',poNumber:'Purchase order',pickupDate:'Pickup date',deliveryDate:'Delivery date',
  shipper:'Shipper',consignee:'Consignee',carrier:'Carrier',totalRate:'Total rate',
});
const fields=Object.keys(ratePageLabels);
const digest=text=>sha256(new TextEncoder().encode(text));
const files=new WeakMap();
async function pageKeys(client,ownerId,file,pageNumber){
  const {data,error}=await client.auth.getSession();
  const userId=data?.session?.user?.id;
  if(error||!data?.session?.access_token||!userId||!ownerId)throw Error('Missing account');
  if(!files.has(file))files.set(file,file.arrayBuffer().then(sha256).catch(error=>{files.delete(file);throw error;}));
  const original=await files.get(file);
  // Preserve the previous per-user key. Supabase also enforces company access
  // independently of the office digest supplied by this client.
  return Promise.all([
    digest(JSON.stringify(['company-rate-page-v1',AI_EXTRACTION_VERSION,ownerId,userId,original,pageNumber])),
    digest(JSON.stringify(['company-rate-office-v1',AI_EXTRACTION_VERSION,ownerId,original,pageNumber])),
  ]);
}

// Save positions only. Rebuild even a saved review from this copy's own text.
// Different OCR after reopening suppresses replay AND another model call.
function unpack(record,text,textHash){
  if(record?.textHash!==textHash||typeof record.omitted!=='boolean'||
    !Array.isArray(record.spans)||record.spans.length>8)return null;
  const suggestions=[],seen=new Set();
  for(const span of record.spans){
    if(!Array.isArray(span)||span.length!==5||!span.every(Number.isSafeInteger))return null;
    const [index,start,length,relative,size]=span,key=fields[index];
    if(!key||start<0||start>1_000_000||length<1||length>240||start+length>text.length||
       relative<0||size<1||size>180||relative+size>length)return null;
    const quote=text.slice(start,start+length),value=quote.slice(relative,relative+size);
    if(!value.trim()||/[\r\n]/.test(quote)||seen.has(key+'\0'+value)||
      (isRateClause(key)&&(quote!==value||quote.trim()!==quote||/[\u2028\u2029]/.test(quote))))return null;
    seen.add(key+'\0'+value);
    suggestions.push({key,label:ratePageLabels[key],value,quote});
  }
  return suggestions;
}
function pack(review,text,textHash){
  const spans=review.suggestions.map(({key,quote,value})=>
    [fields.indexOf(key),text.indexOf(quote),quote.length,quote.indexOf(value),value.length]);
  const record={spans,textHash,omitted:!!review.omitted};
  if(!unpack(record,text,textHash))throw Error('Invalid page evidence');
  return record;
}

async function bounded(work,signal){
  const controller=new AbortController(),abort=()=>controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,4000);
  try{
    return await withAiAbort(()=>work(controller.signal),controller.signal);
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}

function officeHistory(client,officeKey,device,text,textHash){
  async function call(name,params,signal){
    const {data,error}=await client.rpc(name,{p_key:officeKey,...params}).abortSignal(signal);
    if(error||data==null)throw Error('Company history unavailable');
    return data;
  }
  const reserve=(claim,signal)=>call('rr_company_rate_check',{p_claim:claim},signal);
  const save=(token,result,signal)=>call('rr_company_finish_rate_check',{p_token:token,p_result:result},signal);
  async function remember(key,result){
    const local=await device.check(key,true);
    if(local.state==='claimed')await device.finish(key,local.token,result);
  }
  return {
    async check(key,claim,signal){
      const local=await device.check(key,false).catch(()=>null);
      signal.throwIfAborted();
      if(local?.state==='busy')return local;
      if(local?.state==='ready'){
        // A pre-upgrade or previously unsynced read can seed the company
        // record. Rebuild the allowlisted spans before sending anything.
        const suggestions=unpack(local.result,text,textHash);
        if(!suggestions)return local;
        try{
          const row=await reserve(true,signal);
          if(row.state==='ready')return row;
          if(row.state==='claimed'&&row.token){
            const record=pack({suggestions,omitted:local.result.omitted},text,textHash);
            if(await save(row.token,record,signal)===true)return local;
          }
        }catch{signal.throwIfAborted();}
        return {...local,localOnly:true};
      }
      // Do not call the provider on a miss unless Supabase has granted this
      // office member the unique reservation for this exact original page.
      const row=await reserve(claim,signal);
      if(row.state==='ready'&&unpack(row.result,text,textHash))
        await remember(key,row.result).catch(()=>{});
      return row;
    },
    async finish(key,token,result,signal){
      const local=result?remember(key,result).catch(()=>{}):Promise.resolve();
      const [saved]=await Promise.all([save(token,result,signal),local]);
      return saved;
    },
  };
}

export function createRatePageMemory(readPage,{device=deviceRateChecks,shared=true}={}){
  return async function check(input){
    const {client,ownerId,file,pageNumber,text,signal,lookupOnly=false}=input;
    signal?.throwIfAborted();
    const empty={model:null,pageNumber,suggestions:[],completed:false};
    if(!file?.size||file.type!=='application/pdf'||!Number.isInteger(pageNumber)||pageNumber<1||
        pageNumber>AI_READER_LIMITS.maxPageNumber||typeof text!=='string'||!text.trim()||text.startsWith('[Unreadable page.'))
      return lookupOnly?null:{...empty,message:'No readable page text to compare. Check the original PDF.'};
    let key,officeKey,textHash,entry,store;
    try{
      [[key,officeKey],textHash]=await bounded(()=>Promise.all([pageKeys(client,ownerId,file,pageNumber),digest(text)]),signal);
      store=shared?officeHistory(client,officeKey,device,text,textHash):device;
      entry=await bounded(deadline=>store.check(key,!lookupOnly,shared?deadline:undefined),signal);
    }catch{signal?.throwIfAborted();}
    signal?.throwIfAborted();
    if(entry?.state==='ready'){
      const suggestions=unpack(entry.result,text,textHash);
      let message='Saved page check reused. No new AI request.';
      if(!suggestions)message='Already checked. The saved evidence could not be matched on this device. Review the original PDF.';
      else if(!suggestions.length)message+=' No suggestions matched the page text. Review the original PDF.';
      else if(entry.result.omitted)message+=' Unmatched suggestions were omitted.';
      if(entry.localOnly)message+=' Available on this device. Office sharing is pending.';
      return {...empty,completed:true,reused:true,suggestions:suggestions||[],message};
    }
    if(entry?.state==='busy')return {...empty,busy:true,message:'Another check is in progress. Check for the saved result shortly.'};
    if(lookupOnly)return null;
    // Fail closed if the check cannot be reserved. A manual review
    // and the existing assignment flow remain available without a paid call.
    if(entry?.state!=='claimed'||!entry.token)
      return {...empty,message:'Could not check company history. No AI request was sent. Try again or review the PDF.'};
    const finish=result=>bounded(deadline=>store.finish(key,entry.token,result,shared?deadline:undefined));
    let review;
    try{
      review=await readPage(input);
      if(!review.completed)return review;
      // A completed read with zero admissible suggestions is still a read.
      const saved=await finish(pack(review,text,textHash)).catch(()=>false);
      if(saved!==true)return {...review,message:[review.message,'Check completed. Office sharing could not be confirmed.'].filter(Boolean).join(' ')};
      return review;
    }finally{
      // A cancelled request may still be in flight. Keep its short lease
      // until expiry instead of immediately enabling a second charge.
      if(!review?.completed&&!review?.timedOut&&!signal?.aborted)await finish(null).catch(()=>{});
    }
  };
}
