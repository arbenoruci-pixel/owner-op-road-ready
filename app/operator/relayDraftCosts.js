export const relayExtraKinds={other:'Deduction',eld:'ELD setup',drug_test:'Drug test',advance:'Advance',credit:'Credit'};
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const amount=value=>Number.isSafeInteger(value) && Math.abs(value)<=Number.MAX_SAFE_INTEGER;
const reference=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');

export function extraAmount(value){
  const match=/^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value||'').trim());
  if(!match)return null;
  const cents=Number(match[1])*100+Number((match[2]||'').padEnd(2,'0'));
  return Number.isSafeInteger(cents) && cents>0 && cents<=100000000?cents:null;
}

export function extraRows(extras){
  return extras.map(row=>({...row,amount:(row.amountCents/100).toFixed(2)}));
}

export function reviewedExtras(rows){
  if(!Array.isArray(rows) || rows.length>20)throw Error('Use up to 20 additional items in one draft.');
  const ids=new Set(),references=new Set();
  return rows.map((row,index)=>{
    const amountCents=extraAmount(row.amount),description=String(row.description||'').trim(),ref=String(row.reference||'').trim().replace(/\s+/g,' ');
    if(!uuid(row.id) || ids.has(row.id) || !Object.hasOwn(relayExtraKinds,row.kind))throw Error('Check item '+(index+1)+'.');
    if(!description || description.length>160)throw Error('Add a description for item '+(index+1)+'.');
    if(amountCents===null)throw Error('Enter a positive amount with up to two decimal places for item '+(index+1)+'.');
    if(ref.length>120)throw Error('Shorten the reference for item '+(index+1)+'.');
    if(ref && references.has(reference(ref)))throw Error('That reference is already in this draft.');
    ids.add(row.id);if(ref)references.add(reference(ref));
    return {id:row.id,kind:row.kind,description,amountCents,reference:ref};
  });
}

export function extraTotals(base,extras){
  let deductions=0,credits=0;
  for(const row of extras){
    if(!Object.hasOwn(relayExtraKinds,row.kind) || !amount(row.amountCents) || row.amountCents<=0)throw Error('Check additional item amounts.');
    if(row.kind==='credit')credits+=row.amountCents;else deductions+=row.amountCents;
  }
  const net=base.netCents-deductions+credits;
  if(![deductions,credits,net].every(amount))throw Error('Check the revised total.');
  return {deductions,credits,net};
}

export function verifyDraftCosts(value,operatorId,reportId){
  if(value?.editable===false)return {editable:false,reason:typeof value.reason==='string'?value.reason:'This settlement is available for viewing only.'};
  if(value?.editable!==true || value.operatorId!==operatorId || value.reportId!==reportId || !uuid(value.draftId) ||
      !Number.isSafeInteger(value.revision) || value.revision<0 || !/^[a-f0-9]{64}$/i.test(value.stamp||'') ||
      !value.base || !Array.isArray(value.extras) || value.extras.length>20)throw Error('Could not verify this draft. Refresh and try again.');
  const base=value.base;
  if(!['grossCents','feeCents','insuranceCents','eldCents','recoveryCents','netCents'].every(key=>amount(base[key])) ||
      ['grossCents','feeCents','insuranceCents','eldCents','recoveryCents'].some(key=>base[key]<0) ||
      base.grossCents-base.feeCents-base.insuranceCents-base.eldCents-base.recoveryCents!==base.netCents)
    throw Error('The saved draft amounts need review.');
  const extras=reviewedExtras(extraRows(value.extras));
  if(extraTotals(base,extras).net!==value.netCents)throw Error('The saved draft total needs review.');
  return {...value,extras};
}

export function sameExtras(first,second){
  const clean=rows=>rows.map(row=>({id:row.id,kind:row.kind,description:row.description,amountCents:row.amountCents,reference:row.reference||''}));
  return JSON.stringify(clean(first))===JSON.stringify(clean(second));
}

// Rebase only this tab's changes. Another editor's new or independently changed
// items stay in the draft; competing edits to the same item require review.
export function mergeDraftExtras(original,entered,current){
  const before=new Map(original.map(row=>[row.id,row]));
  const mine=new Map(entered.map(row=>[row.id,row]));
  const next=new Map(current.map(row=>[row.id,row]));
  const same=(a,b)=>a && b?sameExtras([a],[b]):a===b;
  for(const [id,prior] of before){
    const edit=mine.get(id),saved=next.get(id);
    if(same(edit,prior) || same(edit,saved))continue;
    if(!same(saved,prior))throw Error('Another editor changed “'+prior.description+'”. Review the saved items before replacing that item.');
    if(edit)next.set(id,edit);else next.delete(id);
  }
  for(const row of entered){
    if(before.has(row.id))continue;
    const saved=next.get(row.id);
    if(saved && !same(saved,row))throw Error('A newly entered item also changed in the saved draft. Review the saved items.');
    if(!saved)next.set(row.id,row);
  }
  return reviewedExtras(extraRows([...next.values()]));
}

export function draftCostAttempt(model,extras,previous,makeId=()=>crypto.randomUUID()){
  const body={operatorId:model.operatorId,reportId:model.reportId,draftId:model.draftId,revision:model.revision,stamp:model.stamp,extras};
  const signature=JSON.stringify(body);
  return previous?.signature===signature?previous:{signature,body:{...body,requestId:makeId()}};
}

export async function requestDraftCosts(client,operatorId,reportId,body){
  const {data,error}=await client.auth.getSession();
  const token=data?.session?.access_token;
  if(error || !token)throw Error('Sign in again before editing draft costs.');
  const query=body?'':'?'+new URLSearchParams({operatorId,reportId});
  const response=await fetch('/api/operator/relay-draft-costs'+query,{
    method:body?'POST':'GET',cache:'no-store',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),
  });
  const result=await response.json();
  if(!response.ok){
    const failure=Error(result?.error || 'Could not confirm the draft. Try again.');
    failure.code=result?.code;failure.status=response.status;throw failure;
  }
  const model=verifyDraftCosts(result,operatorId,reportId);
  if(body && (!model.editable || !['saved','existing'].includes(result.status))){
    const failure=Error('Save could not be confirmed. Check the saved draft before trying another change.');
    failure.code='unknown';throw failure;
  }
  return model;
}
