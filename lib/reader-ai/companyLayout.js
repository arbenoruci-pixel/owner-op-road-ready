// Import the same form recognizer used by the company Rate Con importer.
// The only application data in the read-only lookup is an opaque layout key.
// Values are computed again from this scan. None are written or confirmed.
import {rateLayoutIndex,applyRateRules} from '../../app/operator/rateLayoutMemory.js';
import {parseCompanyRatePages} from '../../app/operator/companyRateReader.js';

const mapping={loadNumber:'loadNumber',broker:'broker',gross:'totalRate',pickupWindow:'pickupDate',deliveryWindow:'deliveryDate'};
const norm=v=>String(v??'').trim().toUpperCase();

export async function companyLayoutHints(result,{client,accountId,active,signal}){
  const group=result?.documents?.[0];
  if(!accountId||!client||!active()||signal?.aborted||!group||result.documents.length!==1||
    group.boundaryReview||!['rate_confirmation','unknown'].includes(group.kind)||group.identityStatus==='conflicting'||
    result.pageCount!==result.pages.length||result.pages.length!==group.pageIds.length||
    result.pages.some(p=>p.incomplete||!group.pageIds.includes(p.id))||result.unreadablePageIds?.length)return [];
  const pages=result.pages.map(p=>{
    const views=p.observations.filter(o=>['pdf-text-layer','existing-phone-ocr'].includes(o.source)&&o.lines?.length);
    // RoadReady may retain both flat text and native cells from the same
    // PDF layer. MyLoad keys the positioned copy once per page.
    const positioned=views.some(o=>o.source==='pdf-text-layer'&&o.lines.some(l=>l.box));
    const observations=positioned?views.filter(o=>o.source!=='pdf-text-layer'||o.lines.some(l=>l.box)):views;
    return {...p,observations};
  });
  if(pages.some(p=>!p.observations.length))return [];
  const index=await rateLayoutIndex(pages);
  if(!index||signal?.aborted)return [];
  const reading=parseCompanyRatePages(pages);
  if(!reading.identifiedRate||reading.invalidDocument||reading.extraStops?.length||
    reading.warnings.some(w=>/different .+ values|conflict|printed order|stop numbers|review every .+ stop/i.test(w)))return [];
  // Neither a manual edit nor a different printed broker/ID may be
  // displaced by a template. Mixed imports have no common identity.
  for(const {field,value} of index.cells){
    if(!['broker','loadNumber'].includes(field))continue;
    const local=group.fields[field];
    if([local?.value,local?.correction?.value,reading[field]].some(v=>v&&norm(v)!==norm(value)))return [];
  }
  const sameSession=async()=>{
    const {data,error}=await client.auth.getSession();
    return !error&&data?.session?.user?.id===accountId&&active()&&!signal?.aborted;
  };
  if(!await sameSession())return [];
  const {data,error}=await client.rpc('rr_company_rate_layout',{p_layout_key:index.key}).abortSignal(signal);
  if(error||!Array.isArray(data)||!data.length||!await sameSession())return [];
  const fields=applyRateRules(index,data,{identifiedRate:true,warnings:reading.warnings});
  const hints=[];
  for(const [name,key] of Object.entries(mapping)){
    const value=fields[name],local=group.fields[key];
    if(!value||local?.correction||local?.value!=null||local?.candidates?.length||
      name==='gross'&&reading.uncertainTotal||reading[name]&&norm(reading[name])!==norm(value))continue;
    hints.push({key,value});
  }
  return hints;
}
