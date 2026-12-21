'use client';
import React,{useEffect,useMemo,useState} from 'react';
import {DEVICE_EVENT,deviceSessionStatus} from '../../../../lib/owner-op-cloud/deviceSessionV110463.js';
import {auditAccountId} from '../smart-import/truckAuditData.js';
import {compareConfirmedLoadContext} from '../../../../packages/smart-reader-core/src/loadContext.js';
import {learningState} from '../../../../lib/reader-ai/backgroundLearning.js';
import {learnFreightLayout,freightLayoutHints,mergeFreightLayouts} from '../../../../packages/smart-reader-core/src/freightLayout.js';
import styles from './CompactReadingV1104101.module.css';

const names={totalRate:'Carrier pay',loadNumber:'Load #',bolNumber:'BOL #',poNumber:'PO #',broker:'Broker',pickupDate:'Pickup',deliveryDate:'Delivery',
  trailerNumber:'Trailer',sealNumber:'Seal',bol:'BOL',pod:'POD',rate_confirmation:'Rate Con'};
function active(){
  const account=auditAccountId(),device=deviceSessionStatus();
  return account && device?.active && !device.receive && account===device.uid && device.sid &&
    Number.isSafeInteger(device.generation) ? JSON.stringify([account,device.sid,device.generation]) : '';
}
function Checks({comparison,source}){
  if(!comparison)return null;
  return <div>
    <b>{source} · {comparison.documentKinds.map(k=>names[k]).join(' / ')}</b>
    {comparison.checks.map(({key,status,expected})=><p key={key} role={status==='different'?'alert':undefined}>
      {status==='different'?<strong>Different · Check original · </strong>:status==='match'?'Matches · ':'Reference only · '}
      {names[key]} {expected}
    </p>)}
  </div>;
}
function Hints({result,group,session,documents,selectedLoad,assignment,stopSequence,currentId,disabled}){
  const [rate,setRate]=useState(null),[notice,setNotice]=useState('');
  const accountId=auditAccountId(),key='roadready-freight-layouts-v1:'+accountId;
  const [templates,setTemplates]=useState(()=>{
    try{return mergeFreightLayouts(JSON.parse(localStorage.getItem(key)),[]);}catch{return [];}
  });
  const learned=useMemo(()=>learnFreightLayout(result),[result]);
  const hints=useMemo(()=>freightLayoutHints(result,mergeFreightLayouts(learningState(accountId).templates,templates)),[result,accountId,templates]);
  const scoped=group.kind!=='unknown' && assignment==='driver_selected' && selectedLoad?.loadNo && selectedLoad.broker &&
    !selectedLoad.shipmentFiling && !selectedLoad.ambiguous && !selectedLoad.referenceOnly;
  const context={accountId,group,selectedLoad,assignment};
  const local=scoped&&compareConfirmedLoadContext({...context,device:deviceSessionStatus(),documents,stopSequence,currentId,currentDocumentId:result.documentId});
  // MyLoad verifies and saves the field positions during its own import.
  // A read-only lookup on each new form sees newly learned company rules.
  useEffect(()=>{
    if(!['rate_confirmation','unknown'].includes(group.kind)||navigator.onLine===false)return;
    const request=new AbortController(),signal=request.signal;
    const timer=setTimeout(()=>request.abort(),3500);
    (async()=>{
      const [{companyLayoutHints},{cloudClient}]=await Promise.all([
        import('../../../../lib/reader-ai/companyLayout.js'),import('../../../../lib/owner-op-cloud/client.js')]);
      if(signal.aborted||active()!==session)return;
      const items=await companyLayoutHints(result,{client:await cloudClient(),accountId,active:()=>active()===session,signal});
      if(!signal.aborted&&active()===session)setRate({result,items});
    })().catch(()=>{}).finally(()=>clearTimeout(timer));
    return ()=>{clearTimeout(timer);request.abort();};
  },[session,result,group.kind,accountId]);
  const company=rate?.result===result?rate.items:[];
  function remember(forget){
    if(active()!==session||disabled)return;
    try{
      const next=forget?[]:mergeFreightLayouts(templates,learned);
      if(forget)localStorage.removeItem(key);
      else localStorage.setItem(key,JSON.stringify(next));
      setTemplates(next);setNotice(forget?'Saved layouts removed.':'Field positions saved on this phone.');
    }catch{setNotice('Could not update layouts on this phone.');}
  }
  if(!local&&!company.length&&!templates.length&&!learned.length&&!hints.length)return null;
  return <section className={styles.card} aria-label="Freight checks">
    {local&&<Checks comparison={local} source="Checked in RoadReady"/>}
    {company.length>0&&<>
      <b>MyLoad · Rate Con layout</b>
      <p>Check these details on the new original.</p>
      {company.map(({key,value})=><p key={key}>{names[key]} <strong>{key==='totalRate'?'$':''}{value}</strong></p>)}
    </>}
    {hints.map(h=><p key={h.field}>Check page {h.pageNumber} · {names[h.field]} may be <b>{h.value}</b>. Verify on the original.</p>)}
    {learned.length||templates.length?<details><summary>Remember layout</summary>
      <p>Only field positions stay on this phone. Future scans use their own numbers.</p>
      {learned.length>0&&<button type="button" disabled={disabled} onClick={()=>remember(false)}>Remember {learned.map(t=>names[t.field]).join(', ')} position</button>}
      {templates.length>0&&<button type="button" disabled={disabled} onClick={()=>remember(true)}>Forget manually saved layouts</button>}
      {notice&&<p role="status">{notice}</p>}
    </details>:null}
  </section>;
}
export default function FreightHints({snapshot,result,selectedType,...props}){
  const [session,setSession]=useState(active);
  useEffect(()=>{
    const refresh=()=>setSession(previous=>previous===active()?previous:'');
    const events=[DEVICE_EVENT,'storage','pageshow'];
    events.forEach(e=>window.addEventListener(e,refresh));
    return ()=>events.forEach(e=>window.removeEventListener(e,refresh));
  },[]);
  const group=snapshot?.groups?.[0],current=result?.documents?.[0];
  if(!session||active()!==session||!current||result.documents.length!==1||snapshot?.mixed!==false||
    snapshot.documentId!==result.documentId||snapshot.revision!==result.reviewRevision||snapshot.groups?.length!==1||
    group?.id!==current.id||group.kind!==current.kind||current.boundaryReview)return null;
  const possibleRate=current.kind==='unknown'&&['unknown','other','rate_confirmation'].includes(selectedType);
  if(!possibleRate&&(current.kind!==selectedType||!['supported','confirmed'].includes(current.identityStatus)||
    !['bol','pod','rate_confirmation'].includes(selectedType)))return null;
  const load=props.selectedLoad;
  return <Hints key={JSON.stringify([session,result.documentId,group.id,selectedType,props.assignment,load?.id,load?.loadNo,load?.broker,props.stopSequence])}
    session={session} result={result} group={group} {...props}/>;
}
