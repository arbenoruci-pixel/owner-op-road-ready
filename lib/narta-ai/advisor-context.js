// Shared by the browser and API so a displayed result belongs to exactly the
// current source context. No credentials, provider calls or mutable state.
import {ADVISOR_POLICY_VERSION} from './advisor-policy.js';
export const isActiveAdviceEvidence=x=>x&&x.archived===false&&['assigned','picked_up'].includes(x.loadStatus);
export function quoteForAdvice(x){
  return {category:String(x.category||'').slice(0,80),quote:String(x.quote||'').slice(0,1500),receivedAt:String(x.receivedAt||'').slice(0,80)};
}
function newestEvidence(a,b){
  const time=x=>{const value=Date.parse(x.receivedAt);return Number.isFinite(value)?value:-Infinity;};
  const at=time(a),bt=time(b);
  if(at!==bt)return at>bt?-1:1;
  const identity=x=>JSON.stringify([x.memoId,x.messageId,x.category,x.quote,x.receivedAt]);
  const ak=identity(a),bk=identity(b);return ak<bk?-1:ak>bk?1:0;
}
export function relatedAdviceEvidence(item,rows){
  return (Array.isArray(rows)?rows:[]).filter(x=>x&&
    !(x.memoId===item.memoId&&x.messageId===item.messageId&&x.loadId===item.loadId)&&
    x.loadId===item.loadId&&x.operatorId===item.operatorId&&isActiveAdviceEvidence(x))
    .sort(newestEvidence).slice(0,6);
}
export function adviceContextPayload(item,related){
  const source=x=>({loadId:x.loadId,operatorId:x.operatorId,memoId:x.memoId,messageId:x.messageId,
    loadStatus:x.loadStatus,...quoteForAdvice(x)});
  return {policy:ADVISOR_POLICY_VERSION,selected:source(item),related:related.map(source)};
}
export const adviceContextIdentity=(item,related)=>JSON.stringify(adviceContextPayload(item,related));
