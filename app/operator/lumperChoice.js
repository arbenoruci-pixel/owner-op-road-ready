// An absent separate receipt never implies that there was no lumper.
// Broker-paid fees may be documented inside the signed POD, without a separate amount.
export function lumperChoiceReady(decision, count, allReviewed){
  if(!Number.isSafeInteger(count)||count<0||!allReviewed)return false;
  if(decision==='none')return count===0;
  if(decision==='broker')return true;
  return decision==='carrier'&&count>0;
}
